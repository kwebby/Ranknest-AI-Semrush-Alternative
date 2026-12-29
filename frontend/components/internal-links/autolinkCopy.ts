/**
 * What the AI Auto-Link tab tells the user when a run adds nothing — or less than it could. One
 * place for both modes ("Add links to an article", "Link to a page"), so a missing knowledge base or
 * a failing model reads the same wherever it shows, and always says what to do next.
 *
 * Pure (no React, no server code): components/internal-links/__tests__ covers it.
 */

import type { AutolinkReason } from "@/lib/internal-links/autolink";

export interface AutolinkNotice {
  /** "info" says how things run (keyword search only), not that something went wrong. */
  tone: "ok" | "info" | "warn" | "error";
  text: string;
  action?: { href: string; label: string };
}

const KB = { href: "/kb", label: "Open Knowledge Base" };
const KEYS = { href: "/settings/keys", label: "Open API keys & models" };

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** No embeddings key: the knowledge base still works, by keywords alone. Said, never blocking. */
export const KEYWORD_ONLY = "Keyword search only — add an OpenAI or OpenRouter key for meaning-based search.";
export const keywordNotice = (): AutolinkNotice => ({ tone: "info", text: KEYWORD_ONLY, action: KEYS });
/** A key that is set but refused is not a missing key: it needs checking, not adding. */
export const KEY_REFUSED = "Your embeddings key was refused — searched by keywords only. Check it in Settings → API keys.";

/**
 * A site the account doesn't have. The routes answer it as "no_property" with a `detail`
 * (lib/internal-links/readiness autolinkRefusal); with no site named there's no detail.
 */
export const siteRefused = (reason: AutolinkReason | undefined, detail: string | undefined): boolean => reason === "no_property" && !!detail;

/** The demo report's pages aren't any site's, so nothing in a Knowledge Base can be linked to them. */
export const DEMO_NOTICE: AutolinkNotice = {
  tone: "warn",
  text: "The demo report's pages are sample data, so AI Auto-Link doesn't use them. Open one of your own crawls under Properties, or start a New audit.",
};

/** The notice for one reason. `site` names the property ("example.com"). */
export function reasonNotice(reason: AutolinkReason, opts: { site?: string; detail?: string; proposed?: number; read?: number } = {}): AutolinkNotice {
  const site = opts.site || "this site";
  switch (reason) {
    case "no_property":
      if (siteRefused(reason, opts.detail))
        return {
          tone: "error",
          text: `${site} isn't connected to this Google account any more, so nothing was linked or spent. Pick another property at the top left, or reconnect it under Properties.`,
        };
      return { tone: "warn", text: "Pick a property at the top left first — Auto-link links to pages in that site's Knowledge Base." };
    case "no_kb_pages":
      return { tone: "warn", text: `Your Knowledge Base has no pages for ${site} yet — sync it first, then run Auto-link again.`, action: KB };
    case "kb_error":
      // The sites couldn't be checked (autolinkRefusal).
      if (opts.detail?.startsWith("RanknestAI couldn't check which sites"))
        return { tone: "error", text: "RanknestAI couldn't check which sites your Google account has, so nothing was linked or spent. Try again, or reconnect Google under Properties." };
      return { tone: "error", text: `Your Knowledge Base couldn't be searched just now${opts.detail ? ` (${opts.detail})` : ""}. Nothing was spent on your AI model. Try again in a moment.` };
    case "no_candidates":
      return {
        tone: "warn",
        text: `No other page in your Knowledge Base matches this text. If you published related pages recently, sync the Knowledge Base and try again.`,
        action: KB,
      };
    case "no_ai":
      return { tone: "warn", text: "No AI model is ready. Pick one — or sign in to your ChatGPT or Claude plan — in Settings, then try again.", action: KEYS };
    case "ai_failed":
      return { tone: "error", text: `Your AI model didn't answer${opts.detail ? `: ${opts.detail}` : ""}. Nothing was added.` };
    case "no_match": {
      const read = opts.read ? `read ${plural(opts.read, "paragraph")} but ` : "";
      const dropped = opts.proposed
        ? ` It suggested ${plural(opts.proposed, "link")} whose words weren't in the text, so ${opts.proposed === 1 ? "it was" : "they were"} left out.`
        : "";
      return { tone: "warn", text: `Your AI model ${read}found no natural place for a link.${dropped}` };
    }
    case "too_short":
      return { tone: "warn", text: "That paragraph is too short to link." };
    case "bad_target":
      return {
        tone: "warn",
        text: `That page isn't on ${site}, the property selected at the top left, so its Knowledge Base can't link to it. Pick its property there first.`,
      };
  }
}

/** One article scan, tallied by the tab as it walks the paragraphs. */
export interface ScanStats {
  /** Paragraphs that could take a link: 40+ characters (with a link already or not). */
  eligible: number;
  /** Of those, the ones that already had a link: one more at most, only when clearly relevant. */
  linkedEligible: number;
  /** Of those, answered by the server before the scan ended. */
  read: number;
  added: number;
  /** Of the links added, the ones that went into a paragraph that already had a link. */
  addedInLinked: number;
  /** Paragraphs under 40 characters, left alone. */
  shortSkipped: number;
  /** How often each reason came back for a paragraph that got no link. */
  reasons: Partial<Record<AutolinkReason, number>>;
  /** Picks the model made that the guard dropped, over the whole scan. */
  dropped: number;
  /** A reason that ended the scan early (every other paragraph would fail the same way). */
  fatal?: { reason: AutolinkReason; detail?: string };
  stopped: boolean;
}

export const emptyScan = (): ScanStats => ({
  eligible: 0,
  linkedEligible: 0,
  read: 0,
  added: 0,
  addedInLinked: 0,
  shortSkipped: 0,
  reasons: {},
  dropped: 0,
  stopped: false,
});

/** " 2 paragraphs were too short." — or "". */
function skippedNote(s: ScanStats): string {
  return s.shortSkipped ? ` ${plural(s.shortSkipped, "paragraph")} ${s.shortSkipped === 1 ? "was" : "were"} too short.` : "";
}

/** " 2 of them went into paragraphs that already had a link, …" — or "". */
function linkedNote(s: ScanStats): string {
  if (!s.addedInLinked) return "";
  const lead = s.addedInLinked === s.added ? (s.added === 1 ? "It" : "They all") : `${s.addedInLinked} of them`;
  return ` ${lead} went into ${s.addedInLinked === 1 ? "a paragraph that already had a link" : "paragraphs that already had a link"}, where your AI model judged one more clearly relevant — its reason is shown with each.`;
}

/** The line shown when a scan ends. */
export function scanNotice(s: ScanStats, site?: string): AutolinkNotice {
  if (s.fatal) return reasonNotice(s.fatal.reason, { site, detail: s.fatal.detail });
  const stopped = s.stopped ? `Stopped after ${s.read} of ${plural(s.eligible, "paragraph")}. ` : "";
  if (!s.eligible) {
    return { tone: "warn", text: `Nothing to link: no paragraph has 40 or more characters.${skippedNote(s)}` };
  }
  if (s.added) {
    return {
      tone: "ok",
      text: `${stopped}Added ${plural(s.added, "link")} — review ${s.added === 1 ? "it" : "them"} in the editor and the list, then copy the article.${linkedNote(s)}${skippedNote(s)}`,
    };
  }
  if (s.stopped) return { tone: "warn", text: `${stopped}No link was added.` };
  const r = s.reasons;
  if (r.ai_failed) return reasonNotice("ai_failed", { detail: "it failed on some paragraphs and found nothing on the rest" });
  // Nothing matched anywhere: the knowledge base has no page about this article's topics.
  if ((r.no_candidates ?? 0) >= s.read) return { ...reasonNotice("no_candidates", { site }), text: `${reasonNotice("no_candidates", { site }).text}${skippedNote(s)}` };
  const n = reasonNotice("no_match", { read: (r.no_match ?? 0) || s.read, proposed: s.dropped });
  return { ...n, text: `${n.text}${skippedNote(s)}` };
}
