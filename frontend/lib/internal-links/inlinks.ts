/**
 * "Link to a page" — the reverse of the auto-linker: for ONE page (an orphan, typically), find
 * paragraphs on the site's OTHER pages that talk about its topic, and have the model pick the words
 * in them to link to it. Behind POST /api/internal-links/inlinks; the matching, prompt and guard are
 * lib/internal-links/autolink.ts's (inlinkSources / runInlinks), shared with the auto-linker.
 *
 * The paragraphs come from the property's knowledge base (the pages' own text, chunked) and, for
 * pages it has not indexed, from the Internal Links crawl's own suggestions for this page (a
 * sentence of a page that mentions its topic). Everything here is the user's own site, read as
 * data: the model is told so, and its answer is only kept where the guard holds.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { brainScopeOf, scopeHost } from "@/lib/brain/scope";
import { KbSearchError, searchKnowledgeBase, urlVariants } from "@/lib/kb/retrieve";
import { complete, activeConfig, isReasoningModel } from "@/lib/ai/provider";
import {
  AUTOLINK_CALL_TIMEOUT_MS,
  autolinkMaxTokens,
  inlinkSources,
  runInlinks,
  type AutolinkReason,
  type InlinkSource,
  type InlinkSuggestion,
  type InlinkTarget,
} from "./autolink";
import { aiFailureMessage, autolinkReadiness, type AutolinkReadiness } from "./readiness";

/** Chunks searched for a target: enough for INLINK_MAX_SOURCES paragraphs from different pages. */
const INLINK_KB_POOL = 30;
const MAX_HINTS = 8;

export interface InlinkHint {
  sourceUrl: string;
  sourceTitle?: string;
  context: string;
}

export interface InlinkRequest {
  property?: string | null;
  target: string;
  title?: string;
  hints?: InlinkHint[];
  /** Spend: ask the model. Without it only the free part runs (which paragraphs would be offered). */
  run?: boolean;
  /** The request's own signal: the user leaving ends the model call. */
  signal?: AbortSignal;
}

export interface InlinkAnswer {
  target: { url: string; title: string } | null;
  /** The paragraphs the model is (or was) offered: what a run reads. */
  sources: Pick<InlinkSource, "url" | "title" | "text">[];
  suggestions: InlinkSuggestion[];
  ai: AutolinkReadiness["ai"];
  /** "keyword": the knowledge base is searched without meaning (no embeddings key). */
  search: AutolinkReadiness["search"];
  /** Why there is nothing to run or nothing came back. */
  reason?: AutolinkReason;
  detail?: string;
  /** With `run`: picks the model made before the guard. */
  proposed?: number;
}

/** Is `url` a page of the property's site (its host or a subdomain, any scheme, www or not)? */
export function onPropertySite(url: string, property: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const site = scopeHost(brainScopeOf(property));
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  return !!site && (host === site || host.endsWith(`.${site}`));
}

/** The target's own title and opening text from the knowledge base, when it is indexed. */
async function targetFromKb(property: string, url: string): Promise<{ title: string; summary: string } | null> {
  const db = await pg();
  if (!db) return null;
  try {
    const { rows } = await db.query<{ title: string | null; content: string }>(
      `SELECT p.title, c.content FROM kb_pages p JOIN kb_chunks c ON c.page_id = p.id
        WHERE p.property = $1 AND p.deleted_at IS NULL AND p.url = ANY($2::text[])
        ORDER BY c.chunk_index LIMIT 2`,
      [property, urlVariants(url)],
    );
    if (!rows.length) return null;
    return { title: rows[0].title ?? "", summary: rows.map((r) => r.content).join("\n\n").replace(/\s+/g, " ").slice(0, 800) };
  } catch {
    return null;
  }
}

const slugWords = (url: string): string => {
  try {
    return new URL(url).pathname.split("/").filter(Boolean).pop()?.replace(/[-_]+/g, " ").replace(/\.\w+$/, "") ?? "";
  } catch {
    return "";
  }
};

export async function inlinksFor(req: InlinkRequest): Promise<InlinkAnswer> {
  const readiness = await autolinkReadiness(req.property);
  const base = { target: null, sources: [], suggestions: [], ai: readiness.ai, search: readiness.search };
  const property = readiness.property;
  if (!property) return { ...base, reason: "no_property" };
  const url = String(req.target ?? "").trim();
  if (!onPropertySite(url, property)) return { ...base, reason: "bad_target" };

  const known = await targetFromKb(property, url);
  const title = String(req.title ?? "").trim().slice(0, 200) || known?.title || slugWords(url) || url;
  const target: InlinkTarget = { url, title, summary: known?.summary ?? "" };

  // The knowledge base first (free: one embeddings call at most, no model) — by keywords alone
  // when there is no embeddings key.
  let hits: Awaited<ReturnType<typeof searchKnowledgeBase>> = [];
  let kbReason: AutolinkReason | undefined;
  let detail: string | undefined;
  if (!readiness.kbPages) kbReason = "no_kb_pages";
  else {
    try {
      const query = `${title}\n${target.summary || slugWords(url)}`.slice(0, 1500);
      // The target's own chunks match its topic best: kept out of the pool, not just out of the answer.
      hits = await searchKnowledgeBase(property, query, { k: INLINK_KB_POOL, strict: true, excludeUrls: [url] });
    } catch (err) {
      kbReason = "kb_error";
      detail = err instanceof KbSearchError && /database/.test(err.message) ? "the app's database is not available" : "the search failed";
    }
  }
  // The crawl's own suggestions fill in for pages the knowledge base does not have.
  const hints = (Array.isArray(req.hints) ? req.hints : [])
    .filter((h) => h && typeof h.sourceUrl === "string" && typeof h.context === "string" && onPropertySite(h.sourceUrl, property))
    .slice(0, MAX_HINTS)
    .map((h) => ({ url: h.sourceUrl, title: String(h.sourceTitle ?? "").slice(0, 200), text: h.context.slice(0, 600) }));
  const sources = inlinkSources(hits, target, hints);
  const shown = sources.map(({ url: u, title: t, text }) => ({ url: u, title: t, text }));
  const head = { ...base, target: { url, title }, sources: shown };

  if (!sources.length) return { ...head, reason: kbReason ?? "no_candidates", ...(detail ? { detail } : {}) };
  if (!readiness.ai.ready) return { ...head, reason: "no_ai" };
  if (!req.run) return head;

  let outcome;
  try {
    const cfg = await activeConfig().catch(() => null);
    // Never longer than a minute, and over when the user leaves.
    const signal = AbortSignal.any([req.signal ?? new AbortController().signal, AbortSignal.timeout(AUTOLINK_CALL_TIMEOUT_MS)]);
    outcome = await runInlinks(target, sources, (messages, o) => complete(messages, { ...o, signal }), {
      maxTokens: autolinkMaxTokens(!!cfg && isReasoningModel(cfg.model)),
    });
  } catch (err) {
    return { ...head, reason: "ai_failed", detail: aiFailureMessage(err) };
  }
  if (!outcome) return { ...head, reason: "no_ai" };
  if (!outcome.readable) return { ...head, reason: "ai_failed", detail: "its answer was empty or not readable" };
  if (!outcome.links.length) return { ...head, reason: "no_match", proposed: outcome.proposed };
  return { ...head, suggestions: outcome.links, proposed: outcome.proposed };
}
