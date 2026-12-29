/**
 * The made-up crawler: what the app's own crawler (crawler/app.py) would answer, for the made-up websites. It reads
 * their pages from the services that make them (read.ts), so everything agrees with those sites. It has no browser, and never runs
 * a page's code or a user's, or opens an address on the network.
 *
 * The app only uses it when CRAWL_SERVICE_URL is CRAWLER_URL. It's never on this computer, so the app doesn't send the crawler's own token.
 */
import type { SampleRequest, SampleService } from "../../types";
import { json } from "../../reply";
import { auditStatus, startAudit, type AuditRequest } from "./audit";
import { brand } from "./brand";
import type { Check } from "./checks";
import { markdown, rendered, snapshot, visibleWords, words, type Fetched } from "./html";
import { HOST, notText, refused, visit } from "./read";
import { search } from "./search";

export const CRAWLER_URL = `https://${HOST}`;

type Body = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const within = (v: unknown, usual: number, least: number, most: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(least, Math.min(most, Math.round(v))) : usual);
/** The crawler's reply when a field it needs is missing. */
const missing = (field: string): Response => json({ detail: [{ type: "missing", loc: ["body", field], msg: "Field required", input: {} }] }, 422);

/* ───────────────────────────── one page ───────────────────────────── */

const shortSnapshot = (page: Fetched) => {
  const s = snapshot(page, { depth: 0, inSitemap: false, domain: new URL(page.url).host.replace("www.", ""), compare: false });
  return {
    statusCode: s.statusCode, ok: s.statusCode >= 200 && s.statusCode < 300, finalUrl: s.finalUrl, title: s.title, metaDescription: s.metaDescription, h1: s.h1[0] ?? "", canonical: s.canonical,
    robotsMeta: s.metaRobots, hasNoindex: s.metaRobots.includes("noindex"), wordCount: s.wordCount, excerpt: `${s.title} ${s.h1.join(" ")}`.replace(/\s+/g, " ").trim().slice(0, 600),
  };
};

/** One page for indexing reports and, with `html`, for the internal links map. */
async function crawl(url: string, withHtml: boolean, signal?: AbortSignal | null): Promise<object> {
  const r = await visit(url, { signal });
  if ("error" in r) return { statusCode: 0, ok: false, finalUrl: url, title: "", metaDescription: "", h1: "", canonical: "", robotsMeta: "", hasNoindex: false, wordCount: 0, excerpt: "", error: r.error, ...(withHtml ? { html: "", finalStatusCode: 0, renderer: /^refused/.test(r.error) ? "" : "crawl4ai" } : {}) };
  return { ...shortSnapshot(r.page), ...(withHtml ? { html: rendered(r.page.html).slice(0, 4 * 1024 * 1024), finalStatusCode: r.page.finalStatus, renderer: "crawl4ai" } : {}) };
}

/** One page's main text, for the Knowledge Base, research and reading links. */
async function extract(url: string, signal?: AbortSignal | null): Promise<object> {
  const failed = (error: string) => ({ url, statusCode: 0, ok: false, title: "", markdown: "", wordCount: 0, pageWordCount: 0, etag: null, lastModified: null, hasNoindex: false, renderer: "crawl4ai", markdownSource: "", error });
  const r = await visit(url, { signal });
  if ("error" in r) return failed(r.error);
  const type = notText(r.page.headers);
  if (type) return failed(`unsupported content type: ${type}`);
  const s = shortSnapshot({ ...r.page, status: r.page.finalStatus }), md = markdown(r.page.html, r.page.final).slice(0, 200_000);
  return { url: s.finalUrl, statusCode: s.statusCode, ok: s.ok, title: s.title, markdown: md, wordCount: words(md), pageWordCount: visibleWords(r.page.html), etag: r.page.headers.etag ?? null, lastModified: r.page.headers["last-modified"] ?? null, hasNoindex: s.hasNoindex, renderer: "crawl4ai", markdownSource: "fit", error: null };
}

/**
 * Real pages take a while to read. A small list, such as the pages "Compare with cited pages" reads, is read one page at
 * a time with a short wait before each, so people can follow it and press Stop. Bigger lists, single pages and audits have no
 * wait. Tests set `wait` to 0, except the one that checks it.
 */
export const PACE = { wait: 600, most: 12 };
/** Waits, or stops at once when the request is cancelled. */
const pause = (ms: number, signal?: AbortSignal | null): Promise<void> => new Promise((done, stop) => {
  const stopped = () => { clearTimeout(timer); stop(signal?.reason ?? new DOMException("This operation was aborted", "AbortError")); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stopped); done(); }, ms);
  if (signal?.aborted) stopped(); else signal?.addEventListener("abort", stopped, { once: true });
});

/** Up to 25 pages, five at a time, or one at a time for a small list. With `stream`, each one is a line of JSON, sent as soon as it's read. */
function extractMany(urls: string[], stream: boolean, signal?: AbortSignal | null): Response | Promise<Response> {
  const read = new Map<string, Promise<object>>();
  let running: Promise<unknown>[] = [];
  const slow = PACE.wait > 0 && urls.length > 1 && urls.length <= PACE.most, atOnce = slow ? 1 : 5;
  const one = (url: string): Promise<object> => {
    if (!read.has(url)) {
      const before = running.length >= atOnce ? running[running.length - atOnce] : Promise.resolve();
      const job = before.then(() => (slow ? pause(PACE.wait, signal) : undefined)).then(() => extract(url, signal));
      running = [...running, job.catch(() => undefined)];
      read.set(url, job);
    }
    return read.get(url)!;
  };
  if (!stream) return Promise.all(urls.map(one)).then((results) => json({ results }));
  const encoder = new TextEncoder();
  let stopped = false;
  return new Response(new ReadableStream<Uint8Array>({
    async start(out) {
      const stop = () => { if (stopped) return; stopped = true; out.error(signal?.reason ?? new DOMException("This operation was aborted", "AbortError")); };
      signal?.addEventListener("abort", stop, { once: true });
      try {
        await Promise.all(urls.map(async (url, index) => { const page = await one(url); if (!stopped) out.enqueue(encoder.encode(`${JSON.stringify({ index, ...page })}\n`)); }));
        if (!stopped) { stopped = true; out.close(); }
      } catch { stop(); } finally { signal?.removeEventListener("abort", stop); }
    },
    cancel() { stopped = true; },
  }), { headers: { "content-type": "application/x-ndjson" } });
}

/* ───────────────────────────── the service ───────────────────────────── */

async function handle(req: SampleRequest): Promise<Response | undefined> {
  const path = req.url.pathname;
  // The app only sends its crawler token to this computer. If one ever came here, it would be real, so it's refused and never read.
  if (req.headers.has("x-sidecar-token")) return json({ error: "unauthorized" }, 401);
  if (req.method === "GET") {
    if (path === "/health") return json({ ok: true, auth: true, features: ["crawl-html", "robots"] });
    const id = /^\/audit\/crawl\/([0-9a-f]{32})$/.exec(path)?.[1];
    return id ? json(auditStatus(id)) : path.startsWith("/audit/crawl/") ? json(auditStatus("")) : undefined;
  }
  if (req.method !== "POST") return undefined;

  let body: Body;
  try { body = await req.json<Body>(); } catch { return json({ detail: [{ type: "json_invalid", loc: ["body", 0], msg: "JSON decode error", input: {} }] }, 422); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ detail: [{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary", input: null }] }, 422);
  if (/sample error/i.test(`${text(body.query)} ${text(body.url)} ${text(body.domain)} ${list(body.urls).join(" ")}`)) return json({ detail: "Internal Server Error" }, 500);

  const url = text(body.url);
  switch (path) {
    case "/crawl": return url ? json(await crawl(url, body.html === true, req.signal)) : missing("url");
    case "/extract": return url ? json(await extract(url, req.signal)) : missing("url");
    case "/extract_many": {
      const urls = list(body.urls);
      return urls.length > 25 ? json({ detail: [{ type: "too_long", loc: ["body", "urls"], msg: "List should have at most 25 items after validation", input: [] }] }, 422) : extractMany(urls, body.stream === true, req.signal);
    }
    case "/brand/extract": {
      if (!url) return missing("url");
      const r = await visit(url, { signal: req.signal });
      if ("page" in r) return json(await brand(url, r.page));
      // Only a refused address gets a reply. For any other failure, the app reads the page itself.
      return /^refused/.test(r.error) ? json({ url, finalUrl: url, statusCode: 0, ok: false, source: "refused", error: r.error }) : json({ detail: "Internal Server Error" }, 500);
    }
    case "/search": return text(body.query) ? json({ query: body.query, results: await search(text(body.query), Number(body.max ?? 6)) }) : missing("query");
    case "/audit/crawl": {
      const domain = text(body.domain).trim().toLowerCase(), why = domain ? refused(`https://${domain}/`) : "";
      if (!domain) return missing("domain");
      if (why) return json({ job_id: null, error: `refused: ${why}` });
      const o: AuditRequest = {
        domain, seeds: list(body.seeds).slice(0, 5000), max_pages: within(body.max_pages, 150, 1, 5000), max_depth: within(body.max_depth, 3, 0, 20), concurrency: within(body.concurrency, 6, 1, 20), delay_ms: within(body.delay_ms, 0, 0, 10_000),
        user_agent: text(body.user_agent) || undefined, include_subdomains: body.include_subdomains === true, excerpt: body.excerpt === true, include_patterns: list(body.include_patterns), exclude_patterns: list(body.exclude_patterns),
        respect_robots: body.respect_robots !== false,
        snippets: Array.isArray(body.snippets) ? (body.snippets.filter((s) => s && typeof s === "object") as Check[]) : [],
      };
      return json({ job_id: startAudit(o) });
    }
    default: return undefined;
  }
}

export const services: SampleService[] = [{ name: "Crawler", match: (host) => host === HOST, handle }];
