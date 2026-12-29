/**
 * Grounding → "Compare with the cited pages": the server side. Server-only.
 *
 *   plan    every URL an AI cited for the keyword (stored checks + on-demand answers, ≤ 15, the
 *           user's own left out) and OUR page: the one AI cited or read, else the best Knowledge
 *           Base match, else the page Search Console shows for the query, else the ranking URL.
 *   read    free: every page through the crawl4ai sidecar (lib/kb/fetch fetchPages — the sidecar
 *           renders a few at a time, a page it cannot read is read directly, public addresses
 *           only), then each page's raw HTML for its schema, dates and author (fetchSite, three
 *           at a time). A job with progress the page polls; Stop aborts every read.
 *   report  ONE call to the user's AI model, only on an explicit, approved request (never
 *           unattended: spendHeld refuses), with every page's text framed as data and clipped.
 *
 * A reading is saved per Brain and keyword (grounding_compares, newest few kept) and reopened on
 * load; the report is added to it.
 */

import { randomUUID } from "node:crypto";
import { activeConfig, complete as aiComplete, type ChatMessage } from "@/lib/ai/provider";
import { spendHeld } from "@/lib/ai/no-spend";
import { pg, type Pg } from "@/lib/db/pg";
import { listFanoutAnswers } from "@/lib/geo/fanout/store";
import type { FanoutAnswer } from "@/lib/geo/fanout/types";
import { readDataset } from "@/lib/gsc/store";
import { publicHttpUrl } from "@/lib/http/publicUrl";
import { fetchSite } from "@/lib/http/robots";
import { aiFailureMessage, aiLabel } from "@/lib/internal-links/readiness";
import { fetchPages } from "@/lib/kb/fetch";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import type { FetchedPage } from "@/lib/kb/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { cleanUrl } from "@/lib/geo/visibility/parse";
import type { VisSet } from "@/lib/geo/visibility/types";
import {
  approxCallTokens,
  citedUrlsOf,
  fanOutOf,
  htmlMeta,
  oursFromAnswers,
  pageFacts,
  parseReport,
  readError,
  reportMessages,
  REPORT_MAX_TOKENS,
  type ComparePlan,
  type CompareUrl,
  type Comparison,
  type OursFrom,
  type PageRead,
} from "./compare";
import { loadChecks } from "./server";

/** Comparisons kept per Brain and keyword, and per Brain in all (oldest go first). */
export const COMPARES_KEPT = 5;
export const COMPARES_PER_BRAIN = 200;
/** The page text a comparison keeps for the AI report. */
const TEXT_KEPT = 8_000;
const HTML_MAX_BYTES = 1_500_000;
const HTML_TIMEOUT_MS = 12_000;
const HTML_AT_ONCE = 3;

/** What the reading and the report call out to: the defaults in the app, stubs in tests. */
export interface CompareDeps {
  readPages: (urls: string[], opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void }) => Promise<(FetchedPage | null)[]>;
  readHtml: (url: string, signal?: AbortSignal) => Promise<string | null>;
  complete: (messages: ChatMessage[], opts: { maxTokens: number; temperature: number; signal?: AbortSignal }) => Promise<string | null>;
  aiConfig: () => Promise<{ provider: string; model: string; kind: "api" | "plan" } | null>;
}

async function rawHtml(url: string, signal?: AbortSignal): Promise<string | null> {
  const res = await fetchSite(url, { maxBytes: HTML_MAX_BYTES, timeoutMs: HTML_TIMEOUT_MS, signal, truncate: true, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" });
  if (!res || res.status < 200 || res.status >= 300) return null;
  return res.buf.toString("utf8");
}

export const DEFAULT_DEPS: CompareDeps = {
  // Politely: the sidecar renders a few at a time; direct reads (sidecar down) three at a time.
  readPages: (urls, opts) => fetchPages(urls, { ...opts, concurrency: 3 }),
  readHtml: rawHtml,
  complete: (messages, opts) => aiComplete(messages, opts),
  aiConfig: () => activeConfig(),
};

/* ───────────────────────────── the plan ───────────────────────────── */

/** The Search Console page with the most impressions for exactly this query (the cached dataset; no Google call). */
async function gscPageFor(property: string | null, key: string): Promise<string | null> {
  if (!property) return null;
  const stored = await readDataset(property).catch(() => null);
  let best: { page: string; impressions: number } | null = null;
  for (const r of stored?.dataset?.current ?? []) {
    if (!r.page || keywordKey(r.query) !== key) continue;
    if (!best || r.impressions > best.impressions) best = { page: r.page, impressions: r.impressions };
  }
  return best?.page ?? null;
}

export async function comparePlan(input: { scope: string; target: string; property: string | null; set: VisSet | null; keyword: string }): Promise<ComparePlan> {
  const keyword = input.keyword.replace(/\s+/g, " ").trim().slice(0, 300);
  const key = keywordKey(keyword);
  const loaded = input.set ? await loadChecks(input.set) : null;
  const checks = (loaded?.checks ?? []).filter((c) => c.key === key && c.facts.a);
  const answers: FanoutAnswer[] = await listFanoutAnswers(input.scope, keyword).catch(() => []);
  // An address that is not a public web page (a private IP, localhost, not http) is never offered for reading.
  const cited = citedUrlsOf({ checks, answers, target: input.target }).filter((c) => publicHttpUrl(c.url));
  let ours: { url: string; from: OursFrom } | null = oursFromAnswers({ checks, answers, target: input.target });
  if (!ours && input.property) {
    const hit = (await searchKnowledgeBase(input.property, keyword, { k: 1, queryVector: null }).catch(() => []))[0];
    if (hit?.url) ours = { url: hit.url, from: "kb" };
  }
  if (!ours) {
    const page = await gscPageFor(input.property, key);
    if (page) ours = { url: page, from: "gsc" };
  }
  if (!ours) {
    const ranking = checks.find((c) => c.facts.ru)?.facts.ru ?? loaded?.keywords.get(key)?.url ?? null;
    if (ranking) ours = { url: ranking, from: "ranking" };
  }
  return { keyword: loaded?.keywords.get(key)?.keyword ?? keyword, key, cited, ours, fanOut: fanOutOf({ checks, answers, keyword }) };
}

/* ───────────────────────────── storage ───────────────────────────── */

async function db(): Promise<Pg> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  return client;
}

const json = <T>(v: unknown): T | null => {
  if (v == null) return null;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }
  return v as T;
};

export async function saveComparison(c: Comparison): Promise<void> {
  const client = await db();
  await client.query(
    `INSERT INTO grounding_compares (id, scope, kw_key, keyword, data, created_at, updated_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6::timestamptz,$7::timestamptz)
     ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
    [c.id, c.scope, c.key, c.keyword, JSON.stringify(c), c.createdAt, c.updatedAt],
  );
  await client.query(
    "DELETE FROM grounding_compares WHERE scope=$1 AND kw_key=$2 AND id IN (SELECT id FROM grounding_compares WHERE scope=$1 AND kw_key=$2 ORDER BY created_at DESC OFFSET $3)",
    [c.scope, c.key, COMPARES_KEPT],
  );
  await client.query(
    "DELETE FROM grounding_compares WHERE scope=$1 AND id IN (SELECT id FROM grounding_compares WHERE scope=$1 ORDER BY created_at DESC OFFSET $2)",
    [c.scope, COMPARES_PER_BRAIN],
  );
}

export async function latestComparison(scope: string, keyword: string): Promise<Comparison | null> {
  const client = await db();
  const { rows } = await client.query("SELECT data FROM grounding_compares WHERE scope=$1 AND kw_key=$2 ORDER BY created_at DESC LIMIT 1", [scope, keywordKey(keyword)]);
  return json<Comparison>(rows[0]?.data);
}

export async function getComparison(scope: string, id: string): Promise<Comparison | null> {
  const client = await db();
  const { rows } = await client.query("SELECT data FROM grounding_compares WHERE scope=$1 AND id=$2", [scope, id]);
  return json<Comparison>(rows[0]?.data);
}

/** The keywords the user has compared before (newest first), for the picker. */
export async function comparedKeywords(scope: string): Promise<string[]> {
  const client = await db();
  const { rows } = await client.query<{ keyword: string }>("SELECT keyword FROM (SELECT DISTINCT ON (kw_key) kw_key, keyword, created_at FROM grounding_compares WHERE scope=$1 ORDER BY kw_key, created_at DESC) t ORDER BY created_at DESC LIMIT 200", [scope]);
  return rows.map((r) => String(r.keyword));
}

/* ───────────────────────────── reading (free) ───────────────────────────── */

export interface CompareJobView {
  id: string;
  keyword: string;
  status: "reading" | "done" | "cancelled" | "error";
  phase: "pages" | "details";
  done: number;
  total: number;
  comparisonId: string | null;
  error: string | null;
}

interface CompareJob extends CompareJobView {
  scope: string;
  controller: AbortController;
  finishedAt: number | null;
}

type G = typeof globalThis & { __rnGroundingJobs?: Map<string, CompareJob> };
const jobs = (): Map<string, CompareJob> => ((globalThis as G).__rnGroundingJobs ??= new Map());

const view = (j: CompareJob): CompareJobView => ({ id: j.id, keyword: j.keyword, status: j.status, phase: j.phase, done: j.done, total: j.total, comparisonId: j.comparisonId, error: j.error });

export function getCompareJob(scope: string, id: string): CompareJobView | null {
  const j = jobs().get(id);
  return j && j.scope === scope ? view(j) : null;
}

export function cancelCompareJob(scope: string, id: string): CompareJobView | null {
  const j = jobs().get(id);
  if (!j || j.scope !== scope) return null;
  if (j.status === "reading") {
    j.status = "cancelled";
    j.finishedAt = Date.now();
    j.controller.abort();
  }
  return view(j);
}

/** One reading per Brain and keyword at a time: a second Start returns the one already going. */
function runningFor(scope: string, key: string): CompareJob | null {
  for (const j of jobs().values()) if (j.scope === scope && keywordKey(j.keyword) === key && j.status === "reading") return j;
  return null;
}

function prune(): void {
  const map = jobs();
  if (map.size < 30) return;
  for (const j of [...map.values()].filter((x) => x.status !== "reading").sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0)).slice(0, map.size - 20)) map.delete(j.id);
}

/** Run `worker` over `items`, `limit` at a time. */
async function inPool<T>(items: T[], limit: number, worker: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
}

export interface ReadInput {
  scope: string;
  keyword: string;
  cited: CompareUrl[];
  ours: { url: string; from: OursFrom } | null;
  fanOut: string[];
}

/** Start reading the pages; returns at once with the job the page polls. */
export function startCompare(input: ReadInput, deps: CompareDeps = DEFAULT_DEPS): CompareJobView {
  const key = keywordKey(input.keyword);
  const running = runningFor(input.scope, key);
  if (running) return view(running);
  prune();
  const urls = [...(input.ours ? [input.ours.url] : []), ...input.cited.map((c) => c.url)];
  const job: CompareJob = {
    id: randomUUID(),
    scope: input.scope,
    keyword: input.keyword,
    status: "reading",
    phase: "pages",
    done: 0,
    total: urls.length,
    comparisonId: null,
    error: null,
    controller: new AbortController(),
    finishedAt: null,
  };
  jobs().set(job.id, job);
  void readAll(job, input, urls, deps).catch((err) => {
    if (job.status !== "reading") return;
    job.status = "error";
    job.error = String((err as Error)?.message ?? err).slice(0, 200);
    job.finishedAt = Date.now();
  });
  return view(job);
}

async function readAll(job: CompareJob, input: ReadInput, urls: string[], deps: CompareDeps): Promise<void> {
  const signal = job.controller.signal;
  const pages = await deps.readPages(urls, {
    signal,
    onProgress: (done) => {
      if (job.status === "reading" && job.phase === "pages") job.done = done;
    },
  });
  if (signal.aborted) return;
  job.phase = "details";
  job.done = 0;
  const okAt = pages.map((p, i) => (p && p.ok && p.markdown.trim() ? i : -1)).filter((i) => i >= 0);
  job.total = okAt.length;
  const html: (string | null)[] = urls.map(() => null);
  await inPool(okAt, HTML_AT_ONCE, async (i) => {
    if (signal.aborted) return;
    html[i] = await deps.readHtml(pages[i]!.finalUrl || urls[i], signal).catch(() => null);
    job.done++;
  });
  if (signal.aborted) return;

  // Each page's facts are worked out in turn with the event loop let go in between, so a reading of
  // 16 large pages never holds the app (every scan inside is linear and bounded: lib/geo/grounding/compare).
  const reads: PageRead[] = [];
  for (let i = 0; i < urls.length; i++) {
    if (signal.aborted) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    reads.push(readOf(i));
  }
  function readOf(i: number): PageRead {
    const url = urls[i];
    const page = pages[i];
    const ours = !!input.ours && i === 0;
    const cited = ours ? null : input.cited[input.ours ? i - 1 : i];
    const base = { url, ours, platforms: cited?.platforms ?? [], position: cited?.position ?? null };
    if (!page) return { ...base, ok: false, error: readError(publicHttpUrl(url) ? "failed" : "not_public"), renderer: null, title: "", facts: null, text: "" };
    if (!page.ok) return { ...base, ok: false, error: readError("status", page.statusCode), renderer: page.renderer, title: page.title, facts: null, text: "" };
    if (!page.markdown.trim()) return { ...base, ok: false, error: readError("empty"), renderer: page.renderer, title: page.title, facts: null, text: "" };
    const meta = html[i] ? htmlMeta(html[i]!) : null;
    return {
      ...base,
      ok: true,
      error: null,
      renderer: page.renderer,
      title: page.title.slice(0, 300),
      facts: pageFacts({ markdown: page.markdown, keyword: input.keyword, fanOut: input.fanOut, meta, lastModified: page.lastModified }),
      text: page.markdown.slice(0, TEXT_KEPT),
    };
  }
  const now = new Date().toISOString();
  // The last reading's report stays on show (with its date) until this reading gets one.
  const previous = await latestComparison(input.scope, input.keyword).catch(() => null);
  const earlier = previous?.report ? { report: previous.report, readAt: previous.createdAt } : (previous?.earlier ?? null);
  const comparison: Comparison = { id: randomUUID(), scope: input.scope, keyword: input.keyword, key: keywordKey(input.keyword), fanOut: input.fanOut, pages: reads, report: null, earlier, createdAt: now, updatedAt: now };
  await saveComparison(comparison);
  if (job.status !== "reading") return;
  job.comparisonId = comparison.id;
  job.status = "done";
  job.done = job.total;
  job.finishedAt = Date.now();
}

/** The user's URL or one of the plan's: anything else is not read (a request names only what the plan offered). */
export function readInputFrom(plan: ComparePlan, body: { urls?: unknown; ours?: unknown }, scope: string): ReadInput | { error: string } {
  const wanted = new Set((Array.isArray(body.urls) ? body.urls : []).filter((u): u is string => typeof u === "string").map((u) => cleanUrl(u)));
  const cited = plan.cited.filter((c) => wanted.has(c.url));
  let ours = plan.ours;
  if (typeof body.ours === "string") {
    const typed = body.ours.trim();
    if (!typed) ours = null;
    else {
      const u = publicHttpUrl(typed);
      if (!u) return { error: "That address is not a public web page (http or https, a real domain)." };
      const clean = cleanUrl(u.toString());
      ours = plan.ours && cleanUrl(plan.ours.url) === clean ? plan.ours : { url: clean, from: "typed" };
    }
  }
  if (!cited.length) return { error: "Choose at least one cited page to compare with." };
  return { scope, keyword: plan.keyword, cited, ours, fanOut: plan.fanOut };
}

/* ───────────────────────────── the AI report ───────────────────────────── */

export interface ReportAsk {
  ready: boolean;
  /** "OpenAI · gpt-4o-mini", "Claude plan". */
  label: string;
  plan: boolean;
  calls: number;
  /** Rough size of the call (input + the answer's cap), for an API key's bill. */
  tokens: number;
}

export async function reportAsk(c: Comparison | null, site: string, deps: CompareDeps = DEFAULT_DEPS): Promise<ReportAsk> {
  const cfg = await deps.aiConfig().catch(() => null);
  return { ready: !!cfg, label: aiLabel(cfg), plan: cfg?.kind === "plan", calls: 1, tokens: c ? approxCallTokens(reportMessages(c, site)) : REPORT_MAX_TOKENS };
}

export class ReportError extends Error {
  constructor(
    readonly code: "no_ai" | "held" | "not_found" | "no_pages" | "unusable" | "ai_failed",
    message: string,
  ) {
    super(message);
  }
}

/** Write the report: the one AI call, after the user approved it. */
export async function writeReport(input: { scope: string; id: string; site: string; signal?: AbortSignal }, deps: CompareDeps = DEFAULT_DEPS): Promise<Comparison> {
  if (spendHeld()) throw new ReportError("held", "Nothing paid runs unattended. Open the page and ask for the report.");
  const c = await getComparison(input.scope, input.id);
  if (!c) throw new ReportError("not_found", "That comparison is gone. Read the pages again.");
  if (!c.pages.some((p) => p.ok && !p.ours)) throw new ReportError("no_pages", "None of the cited pages could be read, so there is nothing to compare. Try again later, or pick other pages.");
  const cfg = await deps.aiConfig().catch(() => null);
  if (!cfg) throw new ReportError("no_ai", "No AI model is set up. Choose one in Settings → API keys & models.");
  let raw: string | null;
  try {
    raw = await deps.complete(reportMessages(c, input.site) as ChatMessage[], { maxTokens: REPORT_MAX_TOKENS, temperature: 0.3, signal: input.signal });
  } catch (err) {
    throw new ReportError("ai_failed", `The AI model didn't answer: ${aiFailureMessage(err).replace(/[.\s]+$/, "")}. Nothing was saved.`);
  }
  const report = parseReport(raw, aiLabel(cfg));
  if (!report) throw new ReportError("unusable", "The AI model's answer was not the report it was asked for. Nothing was saved; you can ask again.");
  const next: Comparison = { ...c, report, earlier: null, updatedAt: new Date().toISOString() };
  await saveComparison(next);
  return next;
}
