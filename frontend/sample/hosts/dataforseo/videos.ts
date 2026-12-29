/**
 * The ids, watch pages and thumbnails of made-up YouTube videos. The app expects ids of exactly 11 characters: X Master
 * and carousels cut longer ones short, and AI Chat's Thumb AI tool refuses them.
 *
 * SAFETY: no real video can have one of these ids. YouTube's 11th character is always one of AEIMQUYcgkosw048, and
 * these end in "z". This only answers for ids it made. Any other id goes on to ../feeds.ts.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SampleRequest, SampleService } from "../../types";
import { seeded } from "../../world";
import { SITE_TOPICS, capitalise, topicFor, type Topic } from "../ai/topics";

/** Where a video is listed. The same title in two places is two videos, so it gets two ids. */
export type From = "search" | "trends";
interface Video { title: string; from: From }

const MADE = /^SMPL[0-9A-Za-z]{6}z$/, LETTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz", MOST = 5000;
/** The ids of the videos in ../feeds.ts, which say what each video is about. */
const FEED = /^SAMPLE-not-a-real-video-[a-z0-9-]{1,60}$/;

/**
 * Titles by id. An id always comes from its title, but can't be turned back into one, so titles are saved in the demo's data folder.
 * That way a saved video's page still opens after a restart.
 */
const g = globalThis as { __rnSampleVideos?: { folder: string; titles: Map<string, Video> } };
const file = (): string => path.join(process.env.SEOFY_DATA_DIR ?? "", "sample-videos.json");
function titles(): Map<string, Video> {
  const folder = process.env.SEOFY_DATA_DIR ?? "";
  if (g.__rnSampleVideos?.folder === folder) return g.__rnSampleVideos.titles;
  let saved: [string, Video][] = [];
  try { if (folder) saved = JSON.parse(fs.readFileSync(file(), "utf8")); } catch { /* None are saved yet. */ }
  // Only titles whose id still matches are used, so a changed file can't give a video the wrong title.
  const list = (Array.isArray(saved) ? saved : []).filter((x) => Array.isArray(x) && typeof x[1]?.title === "string" && idFor(x[1].title, x[1].from) === x[0]);
  g.__rnSampleVideos = { folder, titles: new Map(list) };
  return g.__rnSampleVideos.titles;
}

function idFor(title: string, from: From): string {
  const bytes = createHash("sha256").update(`${from}|${title}`).digest();
  return `SMPL${Array.from({ length: 6 }, (_, i) => LETTERS[bytes[i] % LETTERS.length]).join("")}z`;
}

/** A video's id. It's always the same for the same title and list. */
export function videoId(title: string, from: From = "search"): string {
  const id = idFor(title, from), all = titles();
  if (!all.has(id)) {
    all.set(id, { title, from });
    if (all.size > MOST) all.delete(all.keys().next().value!);
    try { if (process.env.SEOFY_DATA_DIR) fs.writeFileSync(file(), JSON.stringify([...all])); } catch { /* It still works until the app restarts. */ }
  }
  return id;
}
/** The title of a video with one of these ids, or undefined when nothing has listed it. */
export const videoTitle = (id: string, from?: From): string | undefined => { const v = MADE.test(id) ? titles().get(id) : undefined; return v && (!from || v.from === from) ? v.title : undefined; };

/** Any id the app can send. It includes real-looking ids of 11 characters that someone pastes. */
export const isVideoId = (id: string): boolean => /^[A-Za-z0-9_-]{11}$/.test(id) || FEED.test(id);
/** One of those that the app cut to 11 characters. It no longer says which video it was. */
export const cutShort = (id: string): boolean => "SAMPLE-not-a-real-video-".startsWith(id);

/** What a video is about. An id that nothing has listed always gets the same sample subject. */
export function aboutVideo(id: string): { topic: Topic; title: string } {
  const title = videoTitle(id) ?? (FEED.test(id) && /[a-z]/.test(id.slice(24)) ? capitalise(id.slice(24).replace(/-/g, " ")) : undefined);
  // "Part 2" and similar words are only for the title.
  const topic = title ? topicFor(title.toLowerCase().replace(/[:,]? ?\(?part \d+\)?$/, "").replace(/: (?:5 things to check|your questions answered)$| for beginners$| in 10 minutes$/, "").replace(/^common mistakes with /, "")) : SITE_TOPICS[Math.floor(seeded(`about|${id}`) * SITE_TOPICS.length)];
  return { topic, title: title ?? `Sample video: ${topic.title}` };
}
/** What's said in a video, line by line. Its captions and its watch page both use this. */
export function transcript(id: string): string[] {
  const { topic } = aboutVideo(id);
  return [topic.short, ...topic.sections.flatMap((s) => [`${s.heading}.`, ...s.text])];
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const idIn = (url: URL): string => (url.hostname === "i.ytimg.com" ? (/^\/vi\/([^/]+)\/[a-z0-9]+\.jpg$/.exec(url.pathname)?.[1] ?? "") : url.pathname === "/watch" ? (url.searchParams.get("v") ?? "") : "");

function watchPage(req: SampleRequest): Response | undefined {
  if (req.method !== "GET" && req.method !== "HEAD") return undefined;
  const id = idIn(req.url), { topic, title } = aboutVideo(id), lines = transcript(id);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} - YouTube</title><meta name="description" content="${esc(topic.short)}"></head><body><main>
<h1>${esc(title)}</h1><h2>Description</h2><p>${esc(topic.short)}</p><p>In this video: ${esc(topic.sections.map((s) => s.heading.charAt(0).toLowerCase() + s.heading.slice(1)).join(", "))}.</p>
<h2>Transcript</h2>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}</main></body></html>`;
  return new Response(req.method === "HEAD" ? null : html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function thumbnail(req: SampleRequest): Promise<Response | undefined> {
  if (req.method !== "GET" && req.method !== "HEAD") return undefined;
  const { title } = aboutVideo(idIn(req.url)), { picture } = await import("../ai/images");
  const png = await picture({ prompt: title, headline: title.split(" ").slice(0, 6).join(" "), width: 1280, height: 720 });
  return new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
}

/** Each one only matches a search video's own id, so any other request goes on to ../feeds.ts. */
export const services: SampleService[] = [
  { name: "Sample video pages", match: (host, url) => host === "www.youtube.com" && !!videoTitle(idIn(url), "search"), handle: watchPage },
  { name: "Sample video thumbnails", match: (host, url) => host === "i.ytimg.com" && !!videoTitle(idIn(url), "search"), handle: thumbnail },
];
