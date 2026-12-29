/**
 * Live web search for the chat `web_search` tool (and the Flow writer).
 *
 * Two sources, tried in order:
 *  1. the bundled crawl4ai sidecar (CRAWL_SERVICE_URL → POST /search) — free, no quota
 *  2. DataForSEO's Google SERP, via the same service the SERP Analyzer page uses
 *
 * The fallback fires when the sidecar returns FEWER THAN TWO usable results, not zero:
 * a single result is usually the sidecar half-failing, and answering a "what's the
 * latest…" question off one link is worse than spending a SERP credit.
 *
 * That credit is the user's, so the fallback is not taken on its own:
 *  - with no DataForSEO login there is no fallback at all. The SERP service would answer
 *    with its sample page, whose made-up URLs are not sources (and were opened as if they were);
 *  - a caller that passes `confirmPaid` (AI chat's web_search) is asked first, and a no
 *    means the search answers with what the free search found — `paidSkipped` says why it
 *    stopped there. The Flow pages pass none: the user started that research themselves.
 *
 * The top `read` results are then actually opened, so the model gets real page text
 * rather than a SERP snippet. Opening one is a fetch of an address a search result named,
 * so it goes only to the public web (lib/http/publicUrl): the sidecar is handed only an
 * address whose name resolves to public addresses, and its answer is dropped when it landed
 * somewhere that is not. The sidecar's own browser still follows a redirect before that
 * answer comes back. `asOf` is handed to the
 * model verbatim to stop it dating results from its training cutoff.
 *
 * Stop: every request ends at its own timeout, the caller's `signal`, or the AI chat run's
 * Stop (lib/ai/agent/signal), whichever comes first, and nothing new starts after it.
 *
 * Server-only.
 */

import { anySignal, signalWith } from "@/lib/ai/agent/signal";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { envValue } from "@/lib/env-file";
import { firstElement, replaceBlocks, replaceTags } from "@/lib/html/cut";
import { OUR_AGENT } from "@/lib/http/agent";
import { checkPublicUrl } from "@/lib/http/publicUrl";
import { fetchSite } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import { analyzeSerp } from "@/lib/serp/service";

const SEARCH_TIMEOUT_MS = 25_000;
const CRAWL_TIMEOUT_MS = 20_000;
const DIRECT_TIMEOUT_MS = 8_000;
/** Bytes of a result page read directly: its title and opening text are all we keep. */
const DIRECT_MAX_BYTES = 1024 * 1024;
/** Max characters of page text we keep per result. */
const EXCERPT_LIMIT = 600;

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  /** Page text, present only for the results we actually opened. */
  excerpt?: string;
}

export interface WebSearchResponse {
  query: string;
  /** ISO date (YYYY-MM-DD) the search ran — quoted to the model as "today". */
  asOf: string;
  source: "crawl4ai" | "dataforseo" | "none";
  results: WebSearchResult[];
  /**
   * Why the paid Google search did not run although the free one found fewer than two results:
   * no DataForSEO login is set up, or `confirmPaid` said no. Absent when it ran or was not needed.
   */
  paidSkipped?: "no_login" | "declined";
}

export interface WebSearchOptions {
  /** How many results to request. Default 5. */
  num?: number;
  /** How many of those to open and read. Default 2. */
  read?: number;
  /** Ends the search early; the AI chat run's Stop is added on its own. */
  signal?: AbortSignal;
  /**
   * Asked before the paid fallback (one DataForSEO SERP call) runs; false keeps it from being
   * made. Absent: it runs without asking — so every caller passes one: AI chat's web_search asks
   * the user on a card, and the pages that never tell the user about the spend (Flow's
   * writer, research and fact-check, X Master's composer) pass `async () => false`.
   */
  confirmPaid?: () => Promise<boolean>;
}

async function crawlServiceUrl(): Promise<string> {
  return (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(
    /\/$/,
    "",
  );
}

/** A request's own timeout, ended early by the caller or by Stop. */
const within = (ms: number, signal?: AbortSignal): AbortSignal => anySignal(AbortSignal.timeout(ms), signal)!;

async function searchViaCrawler(query: string, max: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
  const base = await crawlServiceUrl();
  if (!base) return [];
  try {
    const res = await fetch(`${base}/search`, {
      method: "POST",
      headers: sidecarHeaders(base),
      body: JSON.stringify({ query, max }),
      signal: within(SEARCH_TIMEOUT_MS, signal),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: WebSearchResult[] };
    return (json.results ?? []).filter((r) => r.url && r.title);
  } catch {
    return [];
  }
}

/** The DataForSEO SERP's organic results. Only called with a login set up (see webSearch). */
async function searchViaSerp(query: string, max: number): Promise<WebSearchResult[]> {
  try {
    const report = await analyzeSerp({ engine: "google", keyword: query });
    // The service's sample page, should the login have gone between the check and the call.
    if (report.demo) return [];
    return report.rows
      .filter((row) => row.type === "organic" && row.url)
      .slice(0, max)
      .map((row) => ({
        title: row.title || row.domain,
        url: row.url as string,
        snippet: row.description || "",
      }));
  } catch {
    return [];
  }
}

/**
 * A page's title and the start of its text. Any site can be a search result, so this uses
 * lib/html/cut: a regex that looks for a closing tag from every opening one was still running after
 * 30 seconds on a hostile page. Exported for lib/html's tests.
 */
export function pageExcerpt(html: string): string {
  const text = replaceBlocks(replaceBlocks(html, ["script"], " ", { wordEnd: false }), ["style"], " ", { wordEnd: false });
  return [firstElement(html, "title").trim(), replaceTags(text, " ").replace(/\s+/g, " ").trim().slice(0, 500)]
    .filter(Boolean)
    .join(" — ")
    .slice(0, EXCERPT_LIMIT);
}

/** Read one result page: sidecar first (renders JS), then a plain fetch + tag strip. */
async function readExcerpt(url: string, signal?: AbortSignal): Promise<string> {
  // A search result names the address; it is read only when it is on the public web.
  if (signal?.aborted || !(await checkPublicUrl(url))) return "";
  const base = await crawlServiceUrl();
  if (base) {
    try {
      const res = await fetch(`${base}/crawl`, {
        method: "POST",
        headers: sidecarHeaders(base),
        body: JSON.stringify({ url }),
        signal: within(CRAWL_TIMEOUT_MS, signal),
      });
      if (res.ok) {
        const page = (await res.json()) as {
          finalUrl?: string;
          title?: string;
          metaDescription?: string;
          excerpt?: string;
          error?: string | null;
        };
        // Refused: not public as the sidecar sees it, or its site keeps us out. Not read directly either.
        if (/^refused\b/i.test(String(page.error ?? ""))) return "";
        const text = [page.title, page.metaDescription, page.excerpt].filter(Boolean).join(" — ");
        // The sidecar follows redirects in its own browser: where it landed is checked like the
        // address it was given, and a page from somewhere that is not the public web is not read
        // out (lib/kb/fetch drops it the same way). The direct read below checks every hop itself.
        const landed = page.finalUrl || url;
        if (text && (landed === url || (await checkPublicUrl(landed)))) return text.slice(0, EXCERPT_LIMIT);
      }
    } catch {
      // fall through to the direct fetch
    }
  }

  if (signal?.aborted) return "";
  const res = await fetchSite(url, {
    maxBytes: DIRECT_MAX_BYTES,
    timeoutMs: DIRECT_TIMEOUT_MS,
    signal,
    truncate: true,
    userAgent: OUR_AGENT,
    accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
  });
  if (!res || res.status < 200 || res.status >= 300) return "";

  return pageExcerpt(res.buf.toString("utf8"));
}

export async function webSearch(
  query: string,
  opts: WebSearchOptions = {},
): Promise<WebSearchResponse> {
  const num = opts.num ?? 5;
  const read = opts.read ?? 2;
  const asOf = new Date().toISOString().slice(0, 10);
  const signal = signalWith(opts.signal);

  let source: WebSearchResponse["source"] = "crawl4ai";
  let paidSkipped: WebSearchResponse["paidSkipped"];
  let results = await searchViaCrawler(query, num, signal);

  // One lone hit means the sidecar half-failed — a SERP call instead, if there is a login to
  // pay with and the caller agrees to spend it.
  if (results.length < 2 && !signal?.aborted) {
    if (!(await hasDataForSeoCredentials().catch(() => false))) {
      paidSkipped = "no_login";
    } else if (opts.confirmPaid && !(await opts.confirmPaid().catch(() => false))) {
      paidSkipped = "declined";
    } else if (!signal?.aborted) {
      const fallback = await searchViaSerp(query, num);
      if (fallback.length) {
        results = fallback;
        source = "dataforseo";
      }
    }
  }

  if (!results.length) return { query, asOf, source: "none", results: [], ...(paidSkipped ? { paidSkipped } : {}) };

  const toRead = signal?.aborted ? [] : results.slice(0, read);
  const excerpts = await Promise.all(toRead.map((r) => readExcerpt(r.url, signal).catch(() => "")));
  toRead.forEach((result, i) => {
    if (excerpts[i]) result.excerpt = excerpts[i];
  });

  return { query, asOf, source, results, ...(paidSkipped ? { paidSkipped } : {}) };
}
