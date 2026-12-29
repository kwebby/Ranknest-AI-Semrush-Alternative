/**
 * Writing from AI chat: a finished piece (write_content) or a content brief (content_brief),
 * each saved as an AI Flow document the user opens, edits and repurposes like any other.
 *
 * write_content goes step by step, and the user approves each step that leads to the next:
 *   1. research (long-form only): the top 20 Google results (DataForSEO, when connected; the free
 *      web search otherwise — never its paid fallback), every page read with crawl4ai when the
 *      sidecar runs, and what ChatGPT, Gemini, Claude and Perplexity say a piece should cover
 *      (DataForSEO only). Asked first: one DataForSEO card with the real call count, then one card
 *      for the AI model;
 *   2. an outline from the Brand Voice (tone, audience, rules), the format's structure, the research
 *      and the request — APPROVED on a card (editable; "ask for changes" rewrites it, up to three
 *      times). Cancelled, stopped, or the AI model failing: the research and the outline (whatever
 *      of them exists) are saved as a Flow document, so nothing paid for is lost;
 *   3. the piece, written from the approved outline (the user's edit of it word for word), with
 *      no internal links yet, saved at once as a draft Flow document — APPROVED on a card the same
 *      way. Cancelled, stopped or failed: the draft stays saved (failed before there was one: the
 *      research and the approved outline are);
 *   4. internal links from the property's knowledge base, woven in without rewording (checked:
 *      lib/flow/generate runInternalLinks), and the same document marked ready.
 * Social formats (a LinkedIn post, an X thread…) skip the research and the links: one AI card, the
 * draft, its approval, delivered.
 *
 * A model or provider error part-way never ends in a bare "Write content failed": the step that
 * failed is named, what was made so far is saved and named, and the user is told how to go on.
 *
 * Both tools run the engines AI Flow's canvas runs (lib/flow/generate, lib/flow/research)
 * in-process, under the chat's property. The document is filed under that property, so it shows in
 * AI Flow's list, the Library and the Brain like one made on the canvas.
 *
 * Research reads other sites: what it found reaches the models inside <research>, framed as data,
 * and reaches the chat model through asData. The user's notes on a card are their own words.
 *
 * Research with no DataForSEO login goes through the free web search only. Should a search service
 * answer with its sample page, sample "top pages" are never saved as research (sampleResearch): a
 * brief built on them is refused, and a piece is planned without them.
 *
 * Server-only.
 */

import type { ContentFormat } from "@/lib/brand/types";
import { pickWritingFormat, topicOfRequest, type LinkTargets, type WrittenDoc } from "@/lib/flow/generate";
import { detectPlatform } from "@/lib/flow/platform";
import { RESEARCH_PAGES, researchCostLine, researchQuote } from "@/lib/flow/research";
import type { FlowRecord, ResearchDigest, UsedLink } from "@/lib/flow/types";
import { newDocumentNode } from "@/lib/planner/store";
import { demoSerpReport } from "@/lib/serp/mappers";
import {
  artifact,
  askApproval,
  askToSpend,
  asData,
  clean,
  define,
  fitLines,
  hint,
  int,
  isToolResult,
  pickEnum,
  status,
  stopped,
  str,
  type Approval,
} from "./kit";
import { services } from "./services";
import type { ToolContext, ToolParameterSchema, ToolResult } from "./types";

const NO_AI = "Writing needs an AI model — add one in Settings → AI (a key, or your ChatGPT or Claude plan).";

/** Where the user sets up the advanced crawler (crawl4ai), and where a site's knowledge base is built. */
const CRAWLER_SETUP = "Settings → System status → Advanced crawler (/settings/system)";
const KB_SETUP = "Knowledge Base (/kb): add the site there and sync it";

/** "Ask for changes" rounds per card; after that the card offers only approve or cancel. */
const MAX_REVISIONS = 3;
/** What an approval card shows (and lets the user edit) of a document. */
const PREVIEW_MAX = 20_000;

type Services = ReturnType<typeof services>;

/** Words in a Markdown body, roughly as an editor counts them. */
const wordsIn = (markdown: string): number =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`[\]()-]/g, " ")
    .split(/\s+/)
    .filter((w) => /\w/.test(w)).length;

/**
 * Markdown read as plain words: no heading, list, quote or table markers, no emphasis or code
 * ticks, links and images reduced to their words, code blocks and HTML dropped. An excerpt showed
 * "## What a site audit checks" as is.
 */
export function plainText(markdown: string): string {
  let fence = "";
  const prose = markdown.split("\n").filter((line) => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker[0];
      else if (marker[0] === fence) fence = "";
      return false;
    }
    return !fence;
  });
  return prose
    .join("\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+|\s+#+\s*$/gm, "")
    .replace(/^\s{0,3}(?:=+|-{3,}|\*{3,}|_{3,})\s*$/gm, "")
    .replace(/^\s*\|?\s*:?-{3,}[-:| ]*$/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/\s*\|\s*/g, " ")
    .replace(/\*\*|__|~~|`+/g, "")
    .replace(/(^|[\s(])[*_](?=\S)|(?<=\S)[*_](?=[\s).,;:!?]|$)/gm, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** The body's start as plain words, without its title line, for a card and the model's note. */
function excerptOf(markdown: string, max: number): string {
  const body = plainText(markdown.replace(/^#\s+.*$/m, ""));
  return body.length > max ? `${body.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "").trim()}…` : body;
}

/** A model or provider error, in a few words the user can read. */
const errorText = (err: unknown): string => clean((err as Error)?.message ?? err, 140) || "no reason given";

/** A document's H1, or `fallback`. */
const titleOf = (markdown: string, fallback: string): string =>
  (markdown.match(/^#\s+(.+)$/m)?.[1] ?? fallback).replace(/[#*`]/g, "").trim().slice(0, 120).replace(/[\ud800-\udbff]$/, "") || fallback;

/** The H2 headings of a document. */
const sectionsOf = (markdown: string): string[] => [...markdown.matchAll(/^##\s+(.+)$/gm)].map((m) => clean(m[1], 90));

/**
 * What is being written, for the confirm card and the live line: the request read as an order
 * ("Write a short post about X" → "a short post about X") or the topic in quotes. Quoting the whole
 * request made the card say “Write “Write a short post…””.
 */
function pieceOf(topic: string, request: string): string {
  if (topic) return `“${clean(topic, 80)}”`;
  const order = request.match(/^(?:please\s+)?(?:write|draft|create|make)\s+(?:me\s+|us\s+)?(.+)$/is);
  return order ? clean(order[1], 90) : `“${clean(request, 80)}”`;
}

/**
 * Research whose every source is the sample SERP (lib/serp/mappers demoSerpReport, for the same
 * keyword web search sent): nothing in it came from the web. Only possible with no DataForSEO
 * login, which is when a search service could answer with the sample.
 */
export function sampleResearch(d: Pick<ResearchDigest, "topic" | "sources">, dataForSeo: boolean): boolean {
  if (dataForSeo || !d.sources.length || !d.topic.trim()) return false;
  const sample = new Set(demoSerpReport("google", d.topic.trim(), "United States", "en", "").rows.map((r) => r.url));
  return d.sources.every((src) => sample.has(src.url));
}

/** At least one top-ranking page was actually opened and read (its words or its headings). */
const readAny = (d: ResearchDigest): boolean => d.sources.some((src) => (src.wordCount ?? 0) > 0 || (src.headings?.length ?? 0) > 0);

/** Pages research opened and read, and how many of them crawl4ai rendered. */
function pagesRead(d: ResearchDigest | null): { read: number; rendered: number } {
  const read = (d?.sources ?? []).filter((src) => (src.wordCount ?? 0) > 0 || (src.headings?.length ?? 0) > 0);
  return { read: read.length, rendered: read.filter((src) => src.renderer === "crawl4ai").length };
}

/** "18 of 20 pages read with crawl4ai", "18 of 20 pages read without crawl4ai", "17 of 20 pages read (15 with crawl4ai)". */
function readerLine(d: ResearchDigest): string {
  const { read, rendered } = pagesRead(d);
  const of = `${read} of ${d.sources.length} page${d.sources.length === 1 ? "" : "s"} read`;
  if (!read) return `${of}`;
  if (rendered === read) return `${of} with crawl4ai`;
  if (!rendered) return `${of} without crawl4ai`;
  return `${of} (${rendered} with crawl4ai)`;
}

/**
 * The pages read, for a headline: "18 pages read with crawl4ai", "17 pages read (15 with crawl4ai)",
 * "no top page could be read" — what really read them, not what was meant to (a sidecar that is up
 * may still decline every page: refused addresses, PDFs, images).
 */
function readSummary(d: ResearchDigest): string {
  const { read, rendered } = pagesRead(d);
  if (!read) return "no top page could be read";
  const pages = `${read} page${read === 1 ? "" : "s"} read`;
  return rendered === read ? `${pages} with crawl4ai` : rendered ? `${pages} (${rendered} with crawl4ai)` : `${pages} without crawl4ai`;
}

/**
 * What the research was, in lines for the model's note: where the results came from, what read
 * them, which AI engines answered — and what was skipped and why, so the user is told.
 */
function researchNotes(digest: ResearchDigest | null, mode: ResearchMode, dfs: boolean): string[] {
  if (mode === "none") return ["Not researched: the user asked for no research."];
  const free = mode === "free" ? "the user chose free research" : "DataForSEO is not connected (Settings → API keys & models)";
  if (!digest || !digest.sources.length) {
    return [`Research found no top-ranking pages to read${dfs ? "" : ` (free web search only: ${free})`}, so the outline was planned from the Brand Voice and the request alone. Say so.`];
  }
  const lines = [
    `Research: ${digest.serp === "dataforseo" ? `the top ${digest.sources.length} Google results (DataForSEO)` : `${digest.sources.length} free web results`} · ${readerLine(digest)}.`,
  ];
  if (digest.aiTakes.length) lines.push(`AI engines asked: ${digest.aiTakes.map((t) => clean(t.engine, 30)).join(", ")}.`);
  else if (dfs) lines.push("No AI engine answered (DataForSEO returned nothing for them).");
  // Google AI Mode's sources: which top results it cites, and the pages it cites beyond them (read too).
  const citedTop = digest.sources.filter((src) => src.aiModePosition).length;
  if (citedTop || digest.aiModeSources?.length) {
    const beyond = digest.aiModeSources?.length ?? 0;
    lines.push(`Google AI Mode cites ${int(citedTop)} of the top results${beyond ? ` and ${int(beyond)} page${beyond === 1 ? "" : "s"} beyond them (read too)` : ""}.`);
  }
  const charged = researchCostLine(digest);
  if (charged) lines.push(`${charged} Say it if the user asks what it cost.`);
  else lines.push(`AI-engine answers were skipped: ${free}. Say so.`);
  if (digest.reader === "direct" && pagesRead(digest).read) {
    lines.push(`crawl4ai isn't running, so the pages were read without it (no JavaScript, more page clutter). Tell the user they can set up the advanced crawler in ${CRAWLER_SETUP}.`);
  }
  if (!pagesRead(digest).read) {
    lines.push("None of the top pages could be read (refused, failed, or not a web page), so the outline was planned from their titles and snippets, the AI engines and the Brand Voice. Say so.");
  }
  return lines;
}

/* ───────────────────────────── Flow documents ───────────────────────────── */

type FlowRef = { id: string; seq: number };

/**
 * The research node AI Flow's own Research makes, so "Write from research" works on the canvas. Its
 * `depth` is "deep": the canvas offers quick and deep, and re-running this node there reads ten.
 */
function researchNode(topic: string, digest: ResearchDigest, x: number) {
  return { id: newDocumentNode(topic).id, type: "research", position: { x, y: 0 }, data: { kind: "research", title: topic, topic, depth: "deep", status: "ready", digest } };
}

function outlineNode(title: string, markdown: string, approved: boolean, x: number) {
  const node = newDocumentNode(title);
  return {
    ...node,
    position: { x, y: 0 },
    data: { kind: "content", title: `Outline: ${title}`, markdown, status: approved ? "ready" : "draft", contentType: "outline", formatName: "Outline" },
  };
}

function pieceData(doc: WrittenDoc, format: ContentFormat, digest: ResearchDigest | null, status: "draft" | "ready", links: UsedLink[]) {
  const platform = detectPlatform({ formatName: format.name, contentType: format.type, formatId: format.id });
  return {
    kind: "content",
    title: doc.title,
    markdown: doc.markdown,
    status,
    formatId: format.id,
    formatName: format.name,
    contentType: format.type,
    ...(platform ? { platform } : {}),
    links,
    // On the piece as well: AI Flow's editor scores the text against these terms and questions.
    ...(digest ? { digest } : {}),
  };
}

/** Announce a saved document as the run's deliverable (once per run and id). */
function announce(ctx: ToolContext, flow: FlowRef, title: string, markdown: string): void {
  artifact(ctx, { id: `flow:${flow.id}`, kind: "flow", title, href: `/flow/${flow.seq}`, preview: { excerpt: excerptOf(markdown, 240) } });
}

/** A Flow document saved, announced, and summed up. Null flow = the database was down. */
function savedDoc(
  ctx: ToolContext,
  flow: FlowRef | null,
  title: string,
  markdown: string,
  extra: { headline: string; note: string[]; raw: Record<string, unknown> },
): ToolResult {
  if (!flow) {
    return hint(
      `Wrote “${clean(title, 80)}” but could not save it: the database is not available right now.`,
      "/flow",
      `The text was not kept. Opening: ${excerptOf(markdown, 600)}`,
    );
  }
  const href = `/flow/${flow.seq}`;
  announce(ctx, flow, title, markdown);
  return {
    raw: { flowId: flow.id, seq: flow.seq, ...extra.raw },
    summary: {
      headline: extra.headline,
      note: fitLines(extra.note),
      link: { href, label: "Open in AI Flow" },
    },
  };
}

/* ───────────────────────────── write_content ───────────────────────────── */

type ResearchMode = "full" | "free" | "none";

const writeParams: ToolParameterSchema = {
  type: "object",
  properties: {
    request: { type: "string", description: "What to write, in the user's words (topic, angle, audience, any URL to work from)." },
    topic: { type: "string", description: "The subject as a search keyword (e.g. \"technical seo for shopify\"): research searches Google for it. Pass it whenever it is clear." },
    format: { type: "string", description: "A Brand Voice format name or type (blog, landing page, LinkedIn post, X thread…). Default: worked out from the request." },
    research: {
      type: "string",
      enum: ["full", "free", "none"],
      description: "full (default): the top 20 Google results read with crawl4ai plus what AI engines say (DataForSEO when connected, else free web results); free: free web results only, no DataForSEO; none: no research. Social formats are never researched.",
    },
  },
  required: ["request"],
};

/** The research the user gets: older calls passing quick or deep get the full research. */
const researchMode = (value: unknown): ResearchMode => {
  const mode = pickEnum(value, ["full", "free", "none", "quick", "deep"] as const, "full");
  return mode === "quick" || mode === "deep" ? "full" : mode;
};

interface Plan {
  request: string;
  topic: string;
  /** What is being written, for cards and live lines ("a guide to site audits", “site audits”). */
  piece: string;
  format: ContentFormat;
  property: string | null;
}

/** The URLs a request names: the page being rewritten is never one of its own internal links. */
const urlsIn = (text: string): string[] => [...text.matchAll(/https?:\/\/[^\s)"'<>]+/g)].map((m) => m[0].replace(/[.,;:!?]+$/, ""));

/**
 * The approval loop for one document (the outline, the draft): shown on a card, rewritten with
 * the user's notes when they ask for changes (at most MAX_REVISIONS times), their edit taken
 * word for word. Returns the approved document; or the ToolResult askApproval gave when the card
 * was cancelled, timed out, could not be shown or the user pressed Stop; or the error a revision
 * failed with. With the latter two, `doc` is the newest version there is (a revision that came back
 * before Stop, the user's edit when the revision of it failed), already passed to `onChange`.
 * Also flow_edit's (./flowedit.ts): an edit of an existing document is approved the same way.
 */
export async function approveLoop(
  ctx: ToolContext,
  first: WrittenDoc,
  card: (doc: WrittenDoc, canRevise: boolean) => Parameters<typeof askApproval>[1],
  revise: (doc: WrittenDoc, answer: Approval) => Promise<WrittenDoc | null>,
  onChange?: (doc: WrittenDoc) => Promise<void>,
): Promise<{ doc: WrittenDoc } | { stop: ToolResult; doc: WrittenDoc } | { failed: unknown; doc: WrittenDoc }> {
  let doc = first;
  for (let round = 0; ; round++) {
    const answer = await askApproval(ctx, card(doc, round < MAX_REVISIONS));
    if (isToolResult(answer)) return { stop: answer, doc };
    const edited = answer.edited ? { title: titleOf(answer.edited, doc.title), markdown: answer.edited } : null;
    if (answer.decision === "approve") {
      if (edited) {
        doc = edited;
        await onChange?.(doc);
      }
      return { doc };
    }
    // An edit with no notes is the user's own revision: it becomes the document, no model call.
    let next = edited;
    if (answer.notes) {
      try {
        next = await revise(edited ?? doc, answer);
      } catch (err) {
        if (edited) {
          doc = edited;
          await onChange?.(doc);
        }
        return ctx.signal?.aborted ? { stop: stopped(), doc } : { failed: err, doc };
      }
    }
    // Kept before Stop is honoured: a revision that came back was paid for.
    if (next?.markdown.trim()) {
      doc = next;
      await onChange?.(doc);
    }
    if (ctx.signal?.aborted) return { stop: stopped(), doc };
  }
}

export const writeContentTool = define("write_content", writeParams, async (args, ctx) => {
  const s = services();
  const request = str(args.request, args.prompt, args.topic);
  if (!request) return hint("What should I write? Give me the topic or the request.");
  if (!(await s.aiConfigured().catch(() => false))) return hint(NO_AI, "/settings");
  const property = ctx.siteUrl ?? null;
  const formats = await s.writingFormats(property).catch(() => [] as ContentFormat[]);
  const format = pickWritingFormat(formats, request, str(args.format));
  const topicArg = str(args.topic);
  const plan: Plan = { request, topic: topicArg || topicOfRequest(request), piece: pieceOf(topicArg, request), format, property };

  // The outline and the draft are approved on cards. Where a card can be answered but this
  // reporter cannot show one, nothing starts: a spend approved here would buy an outline nobody
  // can approve. (No reporter, or a legacy stream without cards: the spend card below refuses.)
  if (ctx.report && ctx.report.canAsk !== false && !ctx.report.choose) {
    return hint(
      `Not run: Write ${plan.piece} — the user approves the outline and the draft on cards, and this chat cannot show them.`,
      undefined,
      "Nothing was spent. Tell the user to ask for it in AI chat, where each step can be approved.",
    );
  }
  return format.isSocial ? writeShort(ctx, s, plan) : writeLong(ctx, s, plan, researchMode(args.research));
});

/** A long-form piece: research → outline (approved) → draft (approved) → internal links → delivered. */
async function writeLong(ctx: ToolContext, s: Services, plan: Plan, mode: ResearchMode): Promise<ToolResult> {
  const label = clean(plan.topic, 80);
  const dfs = mode === "full" && (await s.hasDataForSeoCredentials().catch(() => false));
  const crawler = mode !== "none" && (await s.sidecarAvailable().catch(() => false));
  const pages = RESEARCH_PAGES.full.results;
  const spend = await researchQuote("full");
  const reading = crawler ? "reads them with crawl4ai" : "reads them (crawl4ai isn't running, so without it)";

  // DataForSEO first: it decides what the outline is built on. Either no ends it.
  const paid = await askToSpend(
    ctx,
    [
      dfs && {
        title: `Research “${label}” on Google and AI engines`,
        detail: `Gets the top ${pages} Google results, ${reading}, and ${spend.asks}: ${spend.calls}.`,
        spend: "dataforseo",
      },
    ],
    { alternative: 'If they want it written from free web results instead, call write_content again with research "free" — only if they ask.' },
  );
  if (paid) return paid;
  const research =
    mode === "none"
      ? "No research (the user asked for none): "
      : dfs
        ? ""
        : `Research uses free web results: the top ${pages}, ${crawler ? "read with crawl4ai" : "read without crawl4ai (it isn't running)"}${mode === "full" ? "; no AI-engine answers without DataForSEO" : ""}. `;
  const ai = await askToSpend(ctx, [
    {
      title: `Outline ${plan.piece}`,
      detail: `${research}Your AI model ${mode === "none" ? "drafts" : "distils the research and drafts"} an outline in the property's Brand Voice. You approve the outline before anything is written, and the draft before internal links are added and it is delivered.`,
      spend: "ai",
    },
  ]);
  if (ai) return ai;

  // 1. Research.
  let digest: ResearchDigest | null = null;
  if (mode !== "none") {
    status(ctx, `Researching “${label}”`);
    let found: ResearchDigest;
    try {
      found = await s.runResearch(plan.topic, "full", (phase, done, total) => status(ctx, phase, done, total), { paid: dfs });
    } catch (err) {
      if (ctx.signal?.aborted) return stopped("Stopped. Nothing was written.");
      return hint(
        `Not written: the research for “${label}” failed (${errorText(err)}).`,
        undefined,
        "Nothing was written, and no research came back to keep. Say so in one line; the user can try again. Do not call write_content again unless they ask.",
      );
    }
    // Sample search results are not research: neither kept on the document nor used.
    digest = sampleResearch(found, dfs) ? null : found;
  }
  const brief = digest && (digest.sources.length || digest.aiTakes.length) ? digest : null;
  const notes = researchNotes(digest, mode, dfs);
  if (ctx.signal?.aborted) return stoppedKeeping(ctx, s, plan, brief, null, false, "Stopped. Nothing was written");

  // 2. The outline, approved.
  status(ctx, `Outlining ${plan.piece}`);
  let first: WrittenDoc;
  try {
    first = await s.runBrandOutline({ property: plan.property, request: plan.request, topic: plan.topic, format: plan.format, digest: brief });
  } catch (err) {
    if (ctx.signal?.aborted) return stoppedKeeping(ctx, s, plan, brief, null, false, "Stopped. Nothing was written");
    return failedPlanning(ctx, s, plan, "while outlining", err, { digest: brief, outline: null }, notes);
  }
  if (ctx.signal?.aborted) return stoppedKeeping(ctx, s, plan, brief, first.markdown.trim() ? first : null, false, "Stopped. Nothing was written");
  if (!first.markdown.trim()) {
    const kept = brief ? await keepPlanning(ctx, s, plan, brief, null) : null;
    return hint(
      "The AI model returned no outline. Try again, or pick another model.",
      kept ? `/flow/${kept.seq}` : undefined,
      kept ? `The research is saved as AI Flow #${kept.seq}.` : undefined,
    );
  }
  const outlined = await approveLoop(
    ctx,
    first,
    (doc, canRevise) => ({
      title: `Outline for “${clean(doc.title, 80)}”`,
      detail: `Built from ${brief ? `${brief.sources.length} top-ranking pages${brief.aiTakes.length ? " and AI engines" : ""}, ` : ""}your Brand Voice and the ${plan.format.name} format. Approve it to write the piece${canRevise ? ", edit it in place, or ask for changes" : " or edit it in place"}.`,
      preview: { title: doc.title, markdown: doc.markdown.slice(0, PREVIEW_MAX) },
      spend: "ai",
      approveLabel: "Approve & write",
      editable: doc.markdown.length <= PREVIEW_MAX,
      allowRevise: canRevise,
    }),
    async (doc, answer) => {
      status(ctx, "Revising the outline");
      return s.runBrandOutline({ property: plan.property, request: plan.request, topic: plan.topic, format: plan.format, digest: brief, previous: doc.markdown, notes: answer.notes });
    },
  );
  if ("failed" in outlined) {
    return failedPlanning(ctx, s, plan, "while revising the outline", outlined.failed, { digest: brief, outline: outlined.doc }, notes);
  }
  if ("stop" in outlined) {
    // Stopped at the card: what was paid for is kept, as a cancel keeps it.
    if (ctx.signal?.aborted) return stoppedKeeping(ctx, s, plan, brief, outlined.doc, false, "Stopped. Nothing was written");
    // Cancelled (or left to time out): what was paid for is kept.
    const kept = await keepPlanning(ctx, s, plan, brief, outlined.doc);
    return {
      ...(kept ? { raw: { flowId: kept.id, seq: kept.seq, stage: "outline", title: outlined.doc.title } } : {}),
      summary: {
        headline: `Not written: the outline for “${clean(outlined.doc.title, 80)}” was not approved${kept ? ` — the ${brief ? "research and the outline are" : "outline is"} saved as AI Flow #${kept.seq}` : ""}`,
        note: fitLines([
          "The user did not approve the outline, so nothing was written. Say so in one line and point them to the saved document; do not call write_content again unless they ask.",
          ...notes,
        ]),
        ...(kept ? { link: { href: `/flow/${kept.seq}`, label: "Open in AI Flow" } } : {}),
      },
    };
  }
  const outline = outlined.doc;

  // 3. The draft, written from the approved outline and saved at once.
  status(ctx, `Writing ${plan.piece} from the approved outline`);
  const unwritten = "Stopped. The outline was approved but the piece was not written";
  let written: WrittenDoc;
  try {
    written = await s.runOutlineDraft({ property: plan.property, request: plan.request, topic: plan.topic, format: plan.format, digest: brief, outline: outline.markdown });
  } catch (err) {
    if (ctx.signal?.aborted) return stoppedKeeping(ctx, s, plan, brief, outline, true, unwritten);
    return failedPlanning(ctx, s, plan, "while writing the draft", err, { digest: brief, outline, approved: true }, notes);
  }
  if (ctx.signal?.aborted) {
    // A draft that came back before Stop landed was paid for: it is saved, unfinished.
    if (written.markdown.trim()) return stopped((await DraftDoc.create(s, plan, brief, outline, written)).stopLine());
    return stoppedKeeping(ctx, s, plan, brief, outline, true, unwritten);
  }
  if (!written.markdown.trim()) {
    const kept = await keepPlanning(ctx, s, plan, brief, outline, true);
    return hint(
      "The AI model returned nothing to save. Try again, or pick another model.",
      kept ? `/flow/${kept.seq}` : undefined,
      kept ? `The approved outline${brief ? " and the research are" : " is"} saved as AI Flow #${kept.seq}.` : undefined,
    );
  }
  const doc = await DraftDoc.create(s, plan, brief, outline, written);
  if (doc.flow) announce(ctx, doc.flow, written.title, written.markdown);

  // Where links will come from decides what approving the draft does, so it is known before the card.
  const linking: LinkTargets = plan.property
    ? await s.internalLinkTargets(plan.property, plan.topic, brief, urlsIn(plan.request)).catch(() => ({ targets: [], indexed: 0 }))
    : { targets: [], indexed: 0 };
  if (ctx.signal?.aborted) return stopped(doc.stopLine());
  const willLink = linking.targets.length > 0;

  const drafted = await approveLoop(
    ctx,
    written,
    (d, canRevise) => ({
      title: `Draft: “${clean(d.title, 80)}”`,
      detail: `${int(wordsIn(d.markdown))} words, saved as a draft${doc.flow ? ` in AI Flow #${doc.flow.seq}` : ""}. ${
        willLink ? `Approve it to add internal links from your knowledge base (${linking.targets.length} matching pages) and deliver it` : `Approve it to deliver it (no internal links: ${linking.indexed ? "no page in the knowledge base matches this topic" : "this property has no knowledge base yet"})`
      }${canRevise ? ", edit it, or ask for changes" : ", or edit it"}.${d.markdown.length > PREVIEW_MAX ? " It is longer than the card shows: open it in AI Flow to read or edit all of it." : ""}`,
      preview: { title: d.title, markdown: d.markdown.slice(0, PREVIEW_MAX), ...(doc.flow ? { href: `/flow/${doc.flow.seq}` } : {}) },
      spend: "ai",
      approveLabel: willLink ? "Approve & add internal links" : "Approve & deliver",
      editable: d.markdown.length <= PREVIEW_MAX,
      allowRevise: canRevise,
    }),
    async (d, answer) => {
      status(ctx, "Revising the draft");
      return s.runOutlineDraft({ property: plan.property, request: plan.request, topic: plan.topic, format: plan.format, digest: brief, outline: outline.markdown, previous: d.markdown, notes: answer.notes });
    },
    (d) => doc.update(d, "draft", []),
  );
  if ("failed" in drafted) return failedDraft(ctx, doc, drafted.doc, drafted.failed, notes);
  if ("stop" in drafted) {
    if (ctx.signal?.aborted) return stopped(doc.stopLine());
    return notApprovedDraft(ctx, doc, drafted.doc, notes);
  }
  const approved = drafted.doc;

  // 4. Internal links, without rewording, then delivered. The draft is approved: should the link
  // step fail, it is delivered as approved, and the note lists the pages to link by hand.
  let linked = { markdown: approved.markdown, links: [] as UsedLink[], method: "none" as "ai" | "phrases" | "none", reworded: false };
  let linkError: string | null = null;
  if (willLink) {
    status(ctx, "Adding internal links from the knowledge base");
    try {
      linked = await s.runInternalLinks(approved.markdown, linking.targets);
    } catch (err) {
      linkError = errorText(err);
    }
    if (ctx.signal?.aborted) return stopped(`${doc.stopLine()} Internal links were not added.`);
  }
  const final: WrittenDoc = { title: approved.title, markdown: linked.markdown };
  await doc.update(final, "ready", linked.links);
  if (!doc.flow) return savedDoc(ctx, null, final.title, final.markdown, { headline: "", note: [], raw: {} });

  const words = wordsIn(final.markdown);
  const sections = sectionsOf(final.markdown);
  return savedDoc(ctx, doc.flow, final.title, final.markdown, {
    headline: `Wrote “${clean(final.title, 90)}” — ${int(words)} words · ${sections.length} section${sections.length === 1 ? "" : "s"} · ${linked.links.length} internal link${linked.links.length === 1 ? "" : "s"}${brief ? ` · ${readSummary(brief)}` : ""} · AI Flow #${doc.flow.seq}`,
    raw: {
      title: final.title,
      words,
      sections: sections.length,
      format: plan.format.name,
      links: linked.links.length,
      linkMethod: linked.method,
      researched: !!brief?.sources.length,
      reader: brief?.reader ?? null,
    },
    note: [
      `Saved as an AI Flow document (#${doc.flow.seq}, ready) after the user approved the outline and the draft; they can edit, score, fact-check and repurpose it there. Point them to it rather than pasting the whole piece.`,
      ...notes,
      linkNote(linked, linking, linkError),
      ...(sections.length ? [`Sections: ${sections.join(" · ")}`] : []),
      `Opening: ${excerptOf(final.markdown, 500)}`,
    ],
  });
}

/** What the internal-link step did, for the model to relay. `failed`: the error it ended with. */
function linkNote(linked: { links: UsedLink[]; method: string; reworded: boolean }, linking: LinkTargets, failed: string | null = null): string {
  if (!linking.targets.length) {
    return linking.indexed
      ? "No internal links: no page in the property's knowledge base matches this topic."
      : `No internal links: this property has no knowledge base yet. Tell the user how to get them next time — ${KB_SETUP}.`;
  }
  if (!linked.links.length) {
    const pages = linking.targets
      .slice(0, 5)
      .map((t) => clean(t.url, 120))
      .join(", ");
    return failed
      ? `No internal links: the link step failed (${failed}), so the approved draft was delivered as it was. Pages worth linking by hand: ${pages}.`
      : `No natural place for an internal link was found without changing the wording. Pages worth linking by hand: ${pages}.`;
  }
  const how = linked.method === "ai" ? "woven into existing phrases by the AI model, wording unchanged" : `placed on each page's key phrase${linked.reworded ? " (the AI model's version changed the wording, so it was not used)" : ""}`;
  return `${linked.links.length} internal link${linked.links.length === 1 ? "" : "s"} from the knowledge base, ${how}: ${linked.links.map((l) => `“${clean(l.anchor, 50)}” → ${clean(l.url, 100)}`).join("; ")}.`;
}

/**
 * Save what a cancelled outline leaves: the research node and the outline as a document (not
 * approved), or just the research when there is no outline. Null when the database is down.
 */
async function keepPlanning(
  ctx: ToolContext,
  s: Services,
  plan: Plan,
  digest: ResearchDigest | null,
  outline: WrittenDoc | null,
  approved = false,
): Promise<FlowRef | null> {
  const nodes: Record<string, unknown>[] = [];
  if (digest) nodes.push(researchNode(plan.topic, digest, 0));
  if (outline) nodes.push(outlineNode(outline.title, outline.markdown, approved, nodes.length * 460));
  if (!nodes.length) return null;
  const name = outline ? `Outline: ${clean(outline.title, 100)}` : `Research: ${clean(plan.topic, 100)}`;
  const flow = await s.createFlowWithNodes(plan.property, name, nodes).catch(() => null);
  if (!flow) return null;
  s.recordFlow(flow);
  announce(ctx, flow, name, outline?.markdown ?? `# ${name}\n\nResearch for “${plan.topic}”.`);
  return flow;
}

/** What keepPlanning saved, as the subject of a sentence: "the research and the outline are". */
function savedWhat(digest: ResearchDigest | null, outline: WrittenDoc | null, approved = false): string {
  const o = approved ? "the approved outline" : "the outline";
  if (digest && outline) return `the research and ${o} are`;
  return digest ? "the research is" : `${o} is`;
}

/** Stop after something was paid for: it is kept, as a cancel keeps it, and the Stop line says where. */
async function stoppedKeeping(
  ctx: ToolContext,
  s: Services,
  plan: Plan,
  digest: ResearchDigest | null,
  outline: WrittenDoc | null,
  approved: boolean,
  lead: string,
): Promise<ToolResult> {
  const kept = await keepPlanning(ctx, s, plan, digest, outline, approved);
  return stopped(kept ? `${lead}; ${savedWhat(digest, outline, approved)} saved as AI Flow #${kept.seq}.` : `${lead}.`);
}

/**
 * The AI model failed part-way (an error, not an empty answer) before there was a draft: what was
 * made and paid for is saved (keepPlanning) and named, with how to go on — not a bare "Write content
 * failed" that loses the research and an approved outline.
 */
async function failedPlanning(
  ctx: ToolContext,
  s: Services,
  plan: Plan,
  step: string,
  err: unknown,
  kept: { digest: ResearchDigest | null; outline: WrittenDoc | null; approved?: boolean },
  notes: string[],
): Promise<ToolResult> {
  const flow = await keepPlanning(ctx, s, plan, kept.digest, kept.outline, kept.approved);
  const what = savedWhat(kept.digest, kept.outline, kept.approved);
  return {
    ...(flow ? { raw: { flowId: flow.id, seq: flow.seq, stage: kept.outline ? "outline" : "research", failed: true } } : {}),
    summary: {
      // The saved document before the error: a run's step line keeps the first 160 characters.
      headline: `Not written: the AI model failed ${step}${flow ? ` — ${what} saved as AI Flow #${flow.seq}` : ""} (${errorText(err)})`,
      note: fitLines([
        flow
          ? `Nothing paid for is lost: ${what} saved in AI Flow #${flow.seq}. Say so in one line and point the user to it. To go on, they can ask again here once their AI model answers (try again, or pick another model in Settings → AI), or open the document in AI Flow and write from it there. Do not call write_content again unless they ask.`
          : "Nothing was saved (there was nothing yet to keep). Say so in one line: they can try again, or pick another model in Settings → AI. Do not call write_content again unless they ask.",
        ...notes,
      ]),
      link: flow ? { href: `/flow/${flow.seq}`, label: "Open in AI Flow" } : { href: "/settings", label: "Open tool" },
    },
  };
}

/**
 * The piece's Flow document, saved as a draft the moment it is written and updated in place as the
 * user revises, edits, approves and links it. If the user deletes it while a card waits, the
 * next update saves it again as a new document.
 */
class DraftDoc {
  flow: FlowRef | null = null;
  private constructor(
    private s: Services,
    private plan: Plan,
    private digest: ResearchDigest | null,
    private nodeId: string,
  ) {}

  static async create(s: Services, plan: Plan, digest: ResearchDigest | null, outline: WrittenDoc | null, draft: WrittenDoc): Promise<DraftDoc> {
    const piece = newDocumentNode(draft.title);
    const doc = new DraftDoc(s, plan, digest, piece.id);
    const nodes: Record<string, unknown>[] = [];
    if (digest) nodes.push(researchNode(plan.topic, digest, 0));
    if (outline) nodes.push(outlineNode(outline.title, outline.markdown, true, nodes.length * 460));
    nodes.push({ ...piece, position: { x: nodes.length * 460, y: 0 }, data: pieceData(draft, plan.format, digest, "draft", []) });
    const flow = await s.createFlowWithNodes(plan.property, draft.title, nodes).catch(() => null);
    if (flow) {
      doc.flow = flow;
      s.recordFlow(flow);
    }
    return doc;
  }

  async update(d: WrittenDoc, status: "draft" | "ready", links: UsedLink[]): Promise<void> {
    const data = pieceData(d, this.plan.format, this.digest, status, links);
    let flow: FlowRecord | null = this.flow ? await this.s.patchFlowNode(this.flow.id, this.nodeId, data).catch(() => null) : null;
    if (!flow) {
      const piece = newDocumentNode(d.title);
      this.nodeId = piece.id;
      flow = await this.s.createFlowWithNodes(this.plan.property, d.title, [{ ...piece, data }]).catch(() => null);
    }
    if (flow) {
      this.flow = flow;
      this.s.recordFlow(flow);
    }
  }

  stopLine(): string {
    return this.flow ? `Stopped. The draft is saved in AI Flow #${this.flow.seq}, not finished.` : "Stopped. The draft could not be saved.";
  }
}

/** The draft card was cancelled (or left to time out): the draft stays saved, unfinished. */
function notApprovedDraft(ctx: ToolContext, doc: DraftDoc, draft: WrittenDoc, notes: string[]): ToolResult {
  if (!doc.flow) {
    return hint(`Not finished: the user did not approve the draft “${clean(draft.title, 80)}”, and it could not be saved (the database is not available).`);
  }
  announce(ctx, doc.flow, draft.title, draft.markdown);
  return {
    raw: { flowId: doc.flow.id, seq: doc.flow.seq, stage: "draft", title: draft.title, words: wordsIn(draft.markdown) },
    summary: {
      headline: `Not finished: the draft “${clean(draft.title, 80)}” was not approved — it is saved as a draft in AI Flow #${doc.flow.seq}`,
      note: fitLines([
        "The user did not approve the draft, so no internal links were added and it was not marked ready. It stays saved as a draft they can edit in AI Flow. Say so in one line; do not call write_content again unless they ask.",
        ...notes,
      ]),
      link: { href: `/flow/${doc.flow.seq}`, label: "Open in AI Flow" },
    },
  };
}

/** A revision of the draft failed (the model's error): the draft as it stood stays saved, unfinished. */
function failedDraft(ctx: ToolContext, doc: DraftDoc, draft: WrittenDoc, err: unknown, notes: string[]): ToolResult {
  if (!doc.flow) {
    return hint(
      `Not finished: the AI model failed while revising the draft “${clean(draft.title, 80)}” (${errorText(err)}), and the draft could not be saved (the database is not available).`,
      "/settings",
    );
  }
  announce(ctx, doc.flow, draft.title, draft.markdown);
  return {
    raw: { flowId: doc.flow.id, seq: doc.flow.seq, stage: "draft", title: draft.title, words: wordsIn(draft.markdown), failed: true },
    summary: {
      headline: `Not finished: the AI model failed while revising the draft — the draft as it stood is saved in AI Flow #${doc.flow.seq} (${errorText(err)})`,
      note: fitLines([
        "The revision failed, so the draft was not changed, linked or marked ready; it stays saved as a draft. Say so in one line and point the user to it: they can edit it in AI Flow, or ask again here once their AI model answers (try again, or pick another model in Settings → AI). Do not call write_content again unless they ask.",
        ...notes,
      ]),
      link: { href: `/flow/${doc.flow.seq}`, label: "Open in AI Flow" },
    },
  };
}

/** A social or short piece: one AI card, the draft (approved), delivered. No research, no links. */
async function writeShort(ctx: ToolContext, s: Services, plan: Plan): Promise<ToolResult> {
  const refused = await askToSpend(ctx, [
    {
      title: `Write ${plan.piece}`,
      detail: `Your AI model writes the ${plan.format.name} in the property's Brand Voice; you approve the draft before it is delivered as an AI Flow document.`,
      spend: "ai",
    },
  ]);
  if (refused) return refused;

  status(ctx, `Writing ${plan.piece}`);
  let written: WrittenDoc;
  try {
    written = await s.runOutlineDraft({ property: plan.property, request: plan.request, topic: plan.topic, format: plan.format, digest: null, outline: null });
  } catch (err) {
    if (ctx.signal?.aborted) return stopped("Stopped. Nothing was saved.");
    return hint(
      `Not written: the AI model failed while writing ${plan.piece} (${errorText(err)}).`,
      "/settings",
      "Nothing was saved (there was nothing yet to keep). Say so in one line: they can try again, or pick another model in Settings → AI. Do not call write_content again unless they ask.",
    );
  }
  if (ctx.signal?.aborted) {
    // A draft that came back before Stop landed was paid for: it is saved, unfinished.
    return stopped(written.markdown.trim() ? (await DraftDoc.create(s, plan, null, null, written)).stopLine() : "Stopped. Nothing was saved.");
  }
  if (!written.markdown.trim()) return hint("The AI model returned nothing to save. Try again, or pick another model.");
  const doc = await DraftDoc.create(s, plan, null, null, written);

  const drafted = await approveLoop(
    ctx,
    written,
    (d, canRevise) => ({
      title: `Draft: “${clean(d.title, 80)}”`,
      detail: `${plan.format.name}, ${int(wordsIn(d.markdown))} words${doc.flow ? `, saved as a draft in AI Flow #${doc.flow.seq}` : ""}. Approve it to deliver it${canRevise ? ", edit it, or ask for changes" : ", or edit it"}.`,
      preview: { title: d.title, markdown: d.markdown.slice(0, PREVIEW_MAX), ...(doc.flow ? { href: `/flow/${doc.flow.seq}` } : {}) },
      spend: "ai",
      approveLabel: "Approve",
      editable: d.markdown.length <= PREVIEW_MAX,
      allowRevise: canRevise,
    }),
    async (d, answer) => {
      status(ctx, "Revising the draft");
      return s.runOutlineDraft({ property: plan.property, request: plan.request, topic: plan.topic, format: plan.format, digest: null, outline: null, previous: d.markdown, notes: answer.notes });
    },
    (d) => doc.update(d, "draft", []),
  );
  if ("failed" in drafted) return failedDraft(ctx, doc, drafted.doc, drafted.failed, []);
  if ("stop" in drafted) {
    if (ctx.signal?.aborted) return stopped(doc.stopLine());
    return notApprovedDraft(ctx, doc, drafted.doc, []);
  }
  const final = drafted.doc;
  await doc.update(final, "ready", []);
  const words = wordsIn(final.markdown);
  return savedDoc(ctx, doc.flow, final.title, final.markdown, {
    headline: `Wrote “${clean(final.title, 90)}” — ${int(words)} words (${plan.format.name})${doc.flow ? ` · AI Flow #${doc.flow.seq}` : ""}`,
    raw: { title: final.title, words, format: plan.format.name, links: 0, researched: false },
    note: [
      `Saved as an AI Flow document${doc.flow ? ` (#${doc.flow.seq}, ready)` : ""} after the user approved the draft; they can edit and repurpose it there. Point them to it rather than pasting the whole piece.`,
      `Opening: ${excerptOf(final.markdown, 500)}`,
    ],
  });
}

/* ───────────────────────────── content_brief ───────────────────────────── */

/** A source's address as a Markdown link target, or "" (a malformed one would throw in encodeURI, after the research was paid for). */
function safeHref(url: unknown): string {
  try {
    return /^https?:\/\//i.test(String(url)) ? encodeURI(String(url)).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")) : "";
  } catch {
    return "";
  }
}

/** The brief as a document: what to write, how long, what to cover, what the leaders miss. */
export function briefMarkdown(d: ResearchDigest): string {
  const line = (v: unknown, max = 160) => clean(v, max);
  const out: string[] = [`# Content brief: ${line(d.topic, 120)}`, ""];
  const engines = d.aiTakes.map((t) => t.engine).join(", ");
  const { read, rendered } = pagesRead(d);
  const reader = !read ? "" : rendered === read ? " with crawl4ai" : rendered ? ` (${rendered} with crawl4ai)` : " without crawl4ai";
  out.push(
    `Researched ${d.asOf} · ${d.sources.length} top-ranking page${d.sources.length === 1 ? "" : "s"}${d.depth === "full" ? `, ${read} read${reader}` : " read"}${engines ? ` · AI engines asked: ${engines}` : ""}.`,
    "",
    "## Targets",
    `- Length: ${d.wordTarget ? `about ${int(d.wordTarget)} words` : "no clear benchmark"}${d.headingTarget ? `, ${d.headingTarget} sections` : ""} (the median of the top pages)`,
    "",
  );
  if (d.commonHeadings.length) out.push("## Outline: what the top pages cover", ...d.commonHeadings.map((h) => `- ${line(h, 120)}`), "");
  if (d.targetTerms.length) {
    out.push("## Terms to use", "| Term | Aim for |", "| --- | --- |", ...d.targetTerms.map((t) => `| ${line(t.term, 60).replace(/\|/g, "/")} | ${t.recommended}× |`), "");
  } else if (d.entities.length) {
    out.push("## Terms to use", ...d.entities.map((e) => `- ${line(e, 80)}`), "");
  }
  if (d.questions.length) out.push("## Questions to answer", ...d.questions.map((q) => `- ${line(q, 200)}`), "");
  if (d.gaps.length) out.push("## Angles competitors miss", ...d.gaps.map((g) => `- ${line(g, 240)}`), "");
  if (d.aiTakes.length) {
    out.push("## What AI engines emphasise");
    for (const t of d.aiTakes) out.push(`**${line(t.engine, 40)}:** ${line(t.summary, 700)}`, "");
  }
  // The pages Google's own AI answer cites that the top results don't include: worth reading, and worth being.
  if (d.aiModeSources?.length) {
    out.push(
      "## Pages Google AI Mode cites",
      ...d.aiModeSources.map((src) => {
        const name = line(src.title || src.url, 120).replace(/[[\]]/g, "");
        const href = safeHref(src.url);
        return `- ${href ? `[${name}](${href})` : name}${src.wordCount ? ` — ${int(src.wordCount)} words` : ""}`;
      }),
      "",
    );
  }
  if (d.sources.length) {
    out.push(
      "## Top-ranking pages",
      ...d.sources.map((src, i) => {
        const name = line(src.title || src.url, 120).replace(/[[\]]/g, "");
        const href = safeHref(src.url);
        return `${i + 1}. ${href ? `[${name}](${href})` : name}${src.wordCount ? ` — ${int(src.wordCount)} words` : ""}`;
      }),
      "",
    );
  }
  return out.join("\n").trim() + "\n";
}

const briefParams: ToolParameterSchema = {
  type: "object",
  properties: {
    topic: { type: "string", description: "The topic or target keyword." },
  },
  required: ["topic"],
};

export const contentBriefTool = define("content_brief", briefParams, async (args, ctx) => {
  const s = services();
  const topic = str(args.topic, args.keyword, args.request);
  if (!topic) return hint("What topic should the brief cover?");
  const [ai, dfs, crawler] = await Promise.all([
    s.aiConfigured().catch(() => false),
    s.hasDataForSeoCredentials().catch(() => false),
    s.sidecarAvailable().catch(() => false),
  ]);
  const label = clean(topic, 80);
  const pages = RESEARCH_PAGES.full.results;
  const spend = await researchQuote("full");
  const refused = await askToSpend(ctx, [
    ai && {
      title: `Write a content brief for “${label}”`,
      detail: `Your AI model turns the research (the top ${pages} ${dfs ? "Google" : "free web"} results${crawler ? ", read with crawl4ai" : ""}) into the brief (one completion); it is saved as an AI Flow document.`,
      spend: "ai",
    },
    dfs && {
      title: `Research “${label}” on Google and AI engines`,
      detail: `Gets the top ${pages} Google results, reads them ${crawler ? "with crawl4ai" : "(crawl4ai isn't running, so without it)"}, and ${spend.asks}: ${spend.calls}.`,
      spend: "dataforseo",
    },
  ]);
  if (refused) return refused;

  status(ctx, `Researching “${label}”`);
  let digest: ResearchDigest;
  try {
    digest = await s.runResearch(topic, "full", (phase, done, total) => status(ctx, phase, done, total), { paid: dfs });
  } catch (err) {
    if (ctx.signal?.aborted) return stopped("Stopped. Nothing was saved.");
    return hint(
      `No brief saved for “${label}”: the research failed (${errorText(err)}).`,
      undefined,
      "Nothing came back to save. Say so in one line; the user can try again. Do not call content_brief again unless they ask.",
    );
  }
  // Stopped once the research is in: it was paid for, so the brief is saved below as it would have
  // been — unless there is nothing in it worth a brief.
  if (ctx.signal?.aborted && (sampleResearch(digest, dfs) || (!readAny(digest) && !digest.commonHeadings.length && !digest.aiTakes.length))) {
    return stopped("Stopped. Nothing was saved: the research found nothing to build a brief on.");
  }
  if (sampleResearch(digest, dfs)) {
    return hint(
      `No brief saved for “${label}”: web search found no real results — only sample results came back, and DataForSEO is not connected.`,
      "/settings/keys",
      "Nothing was saved. Tell the user to connect DataForSEO in Settings → API keys & models (or try again later); do not present a brief written from memory as research.",
    );
  }
  // A brief needs something read: a top page opened, the headings research distilled, or what AI
  // engines said. Titles and snippets alone are a search result list, not research.
  if (!readAny(digest) && !digest.commonHeadings.length && !digest.aiTakes.length) {
    return hint(`Found nothing to build a brief on for “${label}”: no top-ranking page could be read. Try another wording.`);
  }

  const markdown = briefMarkdown(digest);
  const title = `Brief: ${clean(topic, 100)}`;
  const brief = newDocumentNode(title);
  const nodes = [
    researchNode(topic, digest, 0),
    { ...brief, position: { x: 460, y: 0 }, data: { kind: "content", title, markdown, status: "ready", contentType: "brief", formatName: "Content brief" } },
  ];
  const flow = await s.createFlowWithNodes(ctx.siteUrl ?? null, title, nodes).catch(() => null);
  if (flow) s.recordFlow(flow);
  if (ctx.signal?.aborted) return stopped(flow ? `Stopped. The research and the brief are saved as AI Flow #${flow.seq}.` : "Stopped. The brief could not be saved (the database is not available).");
  const terms = digest.targetTerms.length ? digest.targetTerms.map((t) => `${t.term} (${t.recommended}×)`) : digest.entities;
  return savedDoc(ctx, flow, title, markdown, {
    headline: `Content brief for “${clean(topic, 80)}” — ${digest.commonHeadings.length} subtopics · ${digest.questions.length} questions · target ${digest.wordTarget ? `${int(digest.wordTarget)} words` : "length unknown"}${flow ? ` · AI Flow #${flow.seq}` : ""}`,
    raw: { topic, depth: "full", sources: digest.sources.length, read: pagesRead(digest).read, reader: digest.reader ?? null, headings: digest.commonHeadings.length, questions: digest.questions.length },
    note: [
      `Saved as an AI Flow document${flow ? ` (#${flow.seq})` : ""} with its research node; write_content can write the piece from it.`,
      ...researchNotes(digest, "full", dfs),
      asData(
        `RESEARCH for "${clean(topic, 60)}" (from ${digest.sources.length} top-ranking pages${digest.aiTakes.length ? " and AI engines" : ""})`,
        [
          `Target: ${digest.wordTarget ? `${int(digest.wordTarget)} words` : "unknown"}${digest.headingTarget ? `, ${digest.headingTarget} sections` : ""}`,
          `Subtopics: ${digest.commonHeadings.map((h) => clean(h, 80)).join("; ") || "none"}`,
          `Terms: ${terms.slice(0, 20).map((t) => clean(t, 50)).join(", ") || "none"}`,
          `Questions: ${digest.questions.map((q) => clean(q, 120)).join("; ") || "none"}`,
          `Gaps: ${digest.gaps.map((g) => clean(g, 140)).join("; ") || "none"}`,
          `Top pages: ${digest.sources.slice(0, 5).map((src) => clean(src.url, 100)).join(", ")}`,
        ].join("\n"),
        2000,
      ),
    ],
  });
});

export const contentTools = [writeContentTool, contentBriefTool];
