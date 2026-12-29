import { type NextRequest, NextResponse } from "next/server";
import { siteToChange } from "@/lib/gsc/requestSite";
import { KbSearchError, searchKnowledgeBase } from "@/lib/kb/retrieve";
import { getKbStats } from "@/lib/kb/store";
import { activeConfig, complete, isReasoningModel } from "@/lib/ai/provider";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import {
  AUTOLINK_CALL_TIMEOUT_MS,
  AUTOLINK_MIN_TEXT,
  autolinkMaxTokens,
  findAutolinkCandidates,
  runAutolinks,
  type AutolinkReason,
  type AutolinkSuggestion,
  type ExistingLink,
} from "@/lib/internal-links/autolink";
import type { KbSearchReport } from "@/lib/kb/types";
import { aiFailureMessage, autolinkReadiness, autolinkRefusal } from "@/lib/internal-links/readiness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/internal-links/autolink?property=… → AutolinkReadiness
 *
 * Free (no model, no embeddings call): what the page checks before it asks the user to spend —
 * whether the property's knowledge base has pages, how it is searched (by keywords alone without an
 * embeddings key), and which AI the run uses.
 */
export async function GET(req: NextRequest) {
  return NextResponse.json(await autolinkReadiness(req.nextUrl.searchParams.get("property")));
}

type Answer = {
  links: AutolinkSuggestion[];
  reason?: AutolinkReason;
  detail?: string;
  candidates?: number;
  proposed?: number;
  /** "keyword" when the knowledge base was searched without meaning (no embeddings key, or it was refused). */
  search?: "hybrid" | "keyword";
  /**
   * The embeddings key is set but was refused (status only in `keyRefusal`): the page says so — not
   * "add a key" — and sends `keywordOnly` for the rest of the scan instead of asking it again.
   */
  keyRefused?: boolean;
  keyRefusal?: string;
};

interface Body {
  text?: string;
  property?: string;
  exclude?: string;
  /** The links already in this paragraph: [start, end) of their words in `text`, and where they point. */
  links?: unknown;
  /** Every page the article links to now: none is ever offered again (one link per page per article). */
  articleLinks?: unknown;
  /** The article's title (imported page title, or its H1): a knowledge-base page titled so is the article. */
  title?: unknown;
  /** The key was refused earlier in this scan: search by keywords without trying it again. */
  keywordOnly?: unknown;
}

/** The paragraph's own links, as sent: in range, in order, at most 20. Anything malformed is dropped. */
function existingLinks(raw: unknown, text: string): ExistingLink[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 20)
    .map((l) => l as { start?: unknown; end?: unknown; url?: unknown })
    .filter((l) => Number.isInteger(l.start) && Number.isInteger(l.end) && (l.start as number) >= 0 && (l.end as number) > (l.start as number) && (l.end as number) <= text.length)
    .map((l) => ({ start: l.start as number, end: l.end as number, url: String(l.url ?? "").slice(0, 2000) }));
}

/**
 * POST /api/internal-links/autolink { text, property, exclude?, links?, articleLinks?, title? } →
 *   { links: [{ anchor, url, title, start, reason? }], reason?, detail?, candidates?, proposed?, search? }
 *
 * Suggests up to two internal links for ONE paragraph of the article in the editor. Candidates
 * come from the Knowledge Base (same-site pages only, so it can never propose an external link),
 * never the article itself (`exclude`, its address when it was imported; or the page whose text
 * holds the paragraph), the model picks the spots, and every pick is then re-verified: the anchor
 * must be words of the paragraph and the URL one we offered. That guard
 * (lib/internal-links/autolink.ts, shared with AI chat's internal_links_autolink) is what makes the
 * output safe to splice straight into the editor.
 *
 * A paragraph that already has a link (`links`) is read too: it gets at most ONE more link,
 * only when the model judges a page clearly
 * relevant and says why (`reason`), never on or right next to an existing link. For every paragraph,
 * a page the article already links to (`articleLinks`: its own links and the ones this scan added)
 * is never offered again — one link per page per article — and `title` lets pasted text's own page
 * be recognised and left out.
 *
 * Every answer is a 200 — the page walks an article paragraph by paragraph and one failed paragraph
 * must not stop it — but an empty `links` always says WHY (`reason`, see AutolinkReason): a scan
 * with no knowledge base or a failing model must not look like "nothing to link".
 *
 * `property` has to name one of the account's: this spends. One that's refused has a `reason` too.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => ({}))) as Body;
  const { property, refusal } = await siteToChange(body.property);
  // Leading spaces are kept: the existing links' positions are counted in the paragraph as sent.
  // A NUL makes Postgres refuse the statement; a space keeps every position the same.
  const text = String(body.text ?? "").replace(/\u0000/g, " ").replace(/\s+$/, "").slice(0, 4000);
  const existing = existingLinks(body.links, text);
  const report: KbSearchReport = {};
  const answer = (a: Answer) =>
    NextResponse.json({
      ...a,
      ...(report.mode ? { search: report.mode } : {}),
      ...(report.embedError ? { keyRefused: true, keyRefusal: report.embedError } : {}),
    });
  if (refusal) return answer({ links: [], ...autolinkRefusal(refusal) });
  if (text.trim().length < AUTOLINK_MIN_TEXT) return answer({ links: [], reason: "too_short" });

  // One rule for every paragraph: never the article itself, never a page the article links to
  // already (its own links, and the ones this scan added) — a page is linked once per article.
  const exclude = [
    ...(typeof body.exclude === "string" ? [body.exclude] : []),
    ...existing.map((l) => l.url),
    ...(Array.isArray(body.articleLinks) ? body.articleLinks.slice(0, 500).map((u) => String(u ?? "").slice(0, 2000)) : []),
  ];
  let candidates;
  try {
    // No embeddings key: the search runs on keywords alone, and the model still judges every page.
    candidates = await findAutolinkCandidates(searchKnowledgeBase, property, text, {
      exclude,
      titles: typeof body.title === "string" ? [body.title.slice(0, 300)] : [],
      keywordOnly: body.keywordOnly === true,
      strict: true,
      report,
    });
  } catch (err) {
    const down = err instanceof KbSearchError && /database/.test(err.message);
    return answer({ links: [], reason: "kb_error", detail: down ? "the app's database is not available" : "the search failed" });
  }
  if (!candidates.length) {
    const stats = await getKbStats(property);
    return answer({ links: [], reason: stats.pages ? "no_candidates" : "no_kb_pages" });
  }

  let outcome;
  try {
    const cfg = await activeConfig().catch(() => null);
    // Stop on the page aborts the request: the model call ends with it (and never runs past a minute).
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(AUTOLINK_CALL_TIMEOUT_MS)]);
    outcome = await runAutolinks(text, candidates, (messages, o) => complete(messages, { ...o, signal }), undefined, {
      maxTokens: autolinkMaxTokens(!!cfg && isReasoningModel(cfg.model)),
      existing,
    });
  } catch (err) {
    if (req.signal.aborted) return answer({ links: [], reason: "ai_failed", detail: "stopped" });
    return answer({ links: [], reason: "ai_failed", detail: aiFailureMessage(err), candidates: candidates.length });
  }
  if (!outcome) return answer({ links: [], reason: "no_ai" });
  if (!outcome.readable) return answer({ links: [], reason: "ai_failed", detail: "its answer was empty or not readable", candidates: candidates.length });
  if (!outcome.links.length) return answer({ links: [], reason: "no_match", candidates: candidates.length, proposed: outcome.proposed });
  return answer({ links: outcome.links, candidates: candidates.length, proposed: outcome.proposed });
}
