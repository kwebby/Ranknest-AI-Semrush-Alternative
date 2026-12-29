/**
 * Turns whatever the user pointed at — a topic, a URL, a YouTube video, a PDF — into
 * one markdown `digest` plus a citation list, which is what the copywriter prompt is
 * grounded in.
 *
 * Everything here is best-effort by design: each reader is wrapped so a dead link, a
 * video with no captions, or an unconfigured DataForSEO account degrades the digest
 * instead of failing the carousel job. The caller only ever sees a resolved source.
 *
 * Server-only.
 */

import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fetchPage } from "@/lib/kb/fetch";
import { dfsPost } from "@/lib/dataforseo/client";
import { llmModels, llmResponse } from "@/lib/dataforseo/llm";
import { readCarouselFile } from "./files";
import type { CarouselSource, SourceLink } from "./types";

const truncate = (text: string, max: number) => (text.length > max ? text.slice(0, max) + "…" : text);

/** Every YouTube URL shape the app accepts; the id is always 11 chars. */
function youTubeId(url: string): string | null {
  const m =
    url.match(/[?&]v=([\w-]{11})/) ||
    url.match(/youtu\.be\/([\w-]{11})/) ||
    url.match(/\/shorts\/([\w-]{11})/) ||
    url.match(/\/embed\/([\w-]{11})/);
  return m ? m[1] : null;
}

/**
 * DataForSEO's subtitle payload has no stable schema, so instead of pinning a shape we
 * walk it and collect every string under a plausibly-textual key. Bounded to depth 6 and
 * 12k characters so a pathological response can't run away.
 */
function collectText(node: unknown, out: string[], depth = 0): void {
  if (depth > 6 || out.join(" ").length > 12_000) return;
  if (typeof node === "string") {
    if (node.length > 2) out.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out, depth + 1);
    return;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (/text|subtitle|transcript|title|description|snippet|content/i.test(key)) {
        collectText(value, out, depth + 1);
      }
    }
  }
}

/** Title + transcript for a video. Falls back to crawling the watch page when captions are thin. */
async function readYouTube(url: string): Promise<{ title: string; text: string }> {
  const videoId = youTubeId(url);
  let title = "";
  let text = "";

  if (videoId) {
    try {
      const info = (await dfsPost(
        "/serp/youtube/video_info/live/advanced",
        { video_id: videoId },
        { timeoutMs: 45_000 },
      )) as { items?: { title?: string; description?: string }[]; title?: string };
      const items = info.items ?? [];
      title = String(items[0]?.title ?? info.title ?? "");
      const description = String(items[0]?.description ?? "");
      if (description) text += description + "\n\n";
    } catch {
      /* no info — the transcript or the page crawl may still carry it */
    }
    try {
      const subs = (await dfsPost(
        "/serp/youtube/video_subtitles/live/advanced",
        { video_id: videoId },
        { timeoutMs: 60_000 },
      )) as { items?: unknown };
      const chunks: string[] = [];
      collectText(subs.items ?? subs, chunks);
      const transcript = chunks.join(" ").replace(/\s+/g, " ").trim();
      if (transcript.length > 80) text += transcript;
    } catch {
      /* no captions */
    }
  }

  if (text.trim().length < 120) {
    const page = await fetchPage(url).catch(() => null);
    if (page) {
      title = title || page.title;
      text = (text + "\n\n" + page.markdown).trim();
    }
  }
  return { title: title.trim(), text: truncate(text.trim(), 8000) };
}

/**
 * The bytes behind a PDF source's `fileUrl`: a stored upload ("/api/carousels/file?name=…", what
 * POST /api/carousels/upload returns and AI chat's Library PDF is copied to), or a file under public/,
 * never outside it. Null when there is none.
 */
async function pdfBytes(fileUrl: string): Promise<Buffer | null> {
  const stored = fileUrl.match(/^\/api\/carousels\/file\?name=([^&]+)$/);
  if (stored) {
    let name: string;
    try {
      name = decodeURIComponent(stored[1]);
    } catch {
      return null;
    }
    return readCarouselFile(name);
  }
  const base = resolve(process.cwd(), "public");
  const abs = resolve(base, fileUrl.replace(/^\//, ""));
  if (!abs.startsWith(base + sep)) return null;
  return readFile(abs).catch(() => null);
}

/**
 * Extract a PDF's text with unpdf (dynamically imported — it pulls in pdfjs, which is
 * far too heavy to load on every request that touches this module).
 */
async function readPdf(fileUrl: string): Promise<string> {
  try {
    const bytes = await pdfBytes(fileUrl);
    if (!bytes) return "";
    const { extractText, getDocumentProxy } = await import("unpdf");
    const doc = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(doc, { mergePages: true });
    const merged = Array.isArray(text) ? text.join("\n") : String(text);
    return truncate(merged.replace(/\s+\n/g, "\n").trim(), 9000);
  } catch {
    return "";
  }
}

/** Both providers are queried in parallel and their answers concatenated. */
const RESEARCH_PROVIDERS = ["perplexity", "chat_gpt"];

/** Ask web-search-capable LLMs for grounding facts about the topic. */
async function webResearch(topic: string): Promise<{ digest: string; sources: SourceLink[] }> {
  const prompt = `Give the most useful, specific, up-to-date facts, statistics, surprising insights, common mistakes, and content angles about: "${topic}". Use bullet points. Be concrete (numbers, names, examples).`;
  const answers: string[] = [];
  const sources: SourceLink[] = [];

  await Promise.all(
    RESEARCH_PROVIDERS.map(async (provider) => {
      try {
        // prefer a model that can search the web; any model is better than none
        const models: { name: string; webSearch: boolean }[] = await llmModels(provider).catch(() => []);
        const model = (models.find((candidate) => candidate.webSearch) ?? models[0])?.name;
        if (!model) return;
        const res = await llmResponse(provider, {
          model,
          prompt,
          webSearch: true,
          maxOutputTokens: 900,
        });
        if (res.answer) {
          answers.push(`### From ${provider}
${res.answer}`);
        }
        for (const source of res.sources) {
          if (source.url && !sources.some((s) => s.url === source.url)) sources.push(source);
        }
      } catch {
        /* one provider failing is fine — the other may still answer */
      }
    }),
  );
  return { digest: answers.join("\n\n"), sources: sources.slice(0, 12) };
}

/**
 * Read the source material and return the source with `topic`, `digest` and `sources`
 * filled in. `onPhase` drives the job's progress label in the UI.
 */
export async function resolveSource(
  source: CarouselSource,
  onPhase?: (phase: string) => void,
): Promise<CarouselSource> {
  let topic = source.topic?.trim() ?? "";
  const blocks: string[] = [];
  const sources: SourceLink[] = [];

  if (source.kind === "url" && source.url) {
    onPhase?.("Reading page");
    const page = await fetchPage(source.url).catch(() => null);
    if (page) {
      if (!topic) topic = page.title;
      blocks.push(`# ${page.title}
${truncate(page.markdown, 8000)}`);
      sources.push({ title: page.title || source.url, url: source.url });
    }
  } else if (source.kind === "youtube" && source.url) {
    onPhase?.("Transcribing video");
    const video = await readYouTube(source.url);
    if (!topic) topic = video.title;
    if (video.text) {
      blocks.push(`# ${video.title}
${video.text}`);
    }
    sources.push({ title: video.title || "YouTube video", url: source.url });
  } else if (source.kind === "pdf" && source.fileUrl) {
    onPhase?.("Reading PDF");
    const text = await readPdf(source.fileUrl);
    if (text) {
      blocks.push(`# ${source.fileName ?? "Document"}
${text}`);
    }
    if (!topic) topic = source.fileName?.replace(/\.pdf$/i, "") ?? "";
  }

  if (source.research || source.kind === "research") {
    onPhase?.("Researching the web");
    const research = await webResearch(topic || source.topic || "");
    if (research.digest) {
      blocks.push(`# Web research
${research.digest}`);
    }
    for (const s of research.sources) {
      if (!sources.some((existing) => existing.url === s.url)) sources.push(s);
    }
  }

  if (!topic) topic = source.topic || "Untitled topic";
  return {
    ...source,
    topic,
    digest: truncate(blocks.join("\n\n---\n\n").trim(), 12_000),
    sources: sources.slice(0, 12),
  };
}
