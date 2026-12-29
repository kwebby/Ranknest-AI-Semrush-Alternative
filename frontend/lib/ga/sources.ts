/**
 * Classifying a GA4 `sessionSource` string as an AI assistant or a social network.
 *
 * As of 2026-05-13 GA4 DOES have an AI Assistant channel: when a referrer matches
 * Google's own list it rewrites `sessionMedium` to "ai-assistant", sets the campaign to
 * "(ai-assistant)", and files the session under the "AI Assistant" default channel.
 * We still do our own bucketing, and report the union of both, for three reasons:
 *
 *   - Google has never published the list behind "matches a list of AI Assistants".
 *     Every assistant it names is hedged with "sources like". Of the ones we detect,
 *     only ChatGPT, Gemini, Claude, Copilot, Deepseek and Grok appear in any Google
 *     doc; Perplexity shows up only in a build-your-own-regex example, and you.com,
 *     poe.com, mistral and meta.ai appear nowhere at all.
 *   - Whether the label was backfilled is undocumented, so any window straddling
 *     2026-05-13 would be classified inconsistently if we trusted it alone.
 *   - Google's AI Overviews and AI Mode are deliberately EXCLUDED from this channel and
 *     counted as Organic Search instead, so "AI Assistant" is not "all AI traffic" and
 *     no GA4 dimension separates AI Overview clicks from ordinary organic ones.
 *
 * Three representations are needed:
 *
 *  - `sourceBrand()` normalises a raw source ("l.facebook.com", "chatgpt.com",
 *    "openai") to a stable brand key, used AFTER rows come back so we can group and
 *    label them.
 *  - AI_SOURCE_PATTERN / SOCIAL_SOURCE_PATTERN are RE2 strings sent TO the Data API in
 *    a PARTIAL_REGEXP dimensionFilter, so the landing-page breakdowns only pull the
 *    rows we care about instead of the whole (very long) source list.
 *
 * The two must stay in sync — patterns decide what the API returns, sourceBrand()
 * decides how it is labelled.
 */

export type SourceBrand =
  | "chatgpt"
  | "claude"
  | "perplexity"
  | "gemini"
  | "copilot"
  | "deepseek"
  | "grok"
  | "metaai"
  | "mistral"
  | "googleai"
  | "facebook"
  | "x"
  | "linkedin"
  | "instagram"
  | "reddit"
  | "pinterest"
  | "youtube"
  | "tiktok"
  | "whatsapp"
  | "telegram"
  | "quora"
  | "discord"
  | "medium";

const AI_BRANDS: SourceBrand[] = [
  "chatgpt",
  "claude",
  "perplexity",
  "gemini",
  "copilot",
  "deepseek",
  "grok",
  "metaai",
  "mistral",
  "googleai",
];

const SOCIAL_BRANDS: SourceBrand[] = [
  "facebook",
  "x",
  "linkedin",
  "instagram",
  "reddit",
  "pinterest",
  "youtube",
  "tiktok",
  "whatsapp",
  "telegram",
  "quora",
  "discord",
  "medium",
];

// Order matters: the first match wins, so narrower AI patterns come before the
// social ones (meta.ai must not be swallowed by /facebook/).
// Short names must match a whole host: "t.co" is also inside reddit.com, pinterest.com and microsoft.com,
// and "t.me" is inside about.me.
const BRAND_PATTERNS: [RegExp, SourceBrand][] = [
  [/chatgpt|openai/, "chatgpt"],
  [/perplexity/, "perplexity"],
  [/gemini|bard/, "gemini"],
  [/claude|anthropic/, "claude"],
  [/copilot/, "copilot"],
  [/deepseek/, "deepseek"],
  [/grok/, "grok"],
  [/meta\.ai/, "metaai"],
  [/mistral/, "mistral"],
  [/facebook|fb\.com|\bfb\b|lm\.facebook|l\.facebook/, "facebook"],
  [/instagram|l\.instagram/, "instagram"],
  [/linkedin|lnkd\.in/, "linkedin"],
  [/(^|[./])(x\.com|t\.co)($|[/:])|twitter/, "x"],
  [/reddit/, "reddit"],
  [/pinterest|pin\.it/, "pinterest"],
  [/youtube|youtu\.be/, "youtube"],
  [/tiktok/, "tiktok"],
  [/whatsapp|whatsapp\.com|wa\.me/, "whatsapp"],
  [/telegram|(^|[./])t\.me($|[/:])/, "telegram"],
  [/quora/, "quora"],
  [/discord/, "discord"],
  [/medium\.com/, "medium"],
];

/** Normalise a GA4 sessionSource to a brand key, or null when it's neither AI nor social. */
export function sourceBrand(source: string): SourceBrand | null {
  const lower = source.toLowerCase();
  for (const [pattern, brand] of BRAND_PATTERNS) {
    if (pattern.test(lower)) return brand;
  }
  return null;
}

export function isAiSource(source: string): boolean {
  const brand = sourceBrand(source);
  return brand != null && AI_BRANDS.includes(brand);
}

export function isSocialSource(source: string): boolean {
  const brand = sourceBrand(source);
  return brand != null && SOCIAL_BRANDS.includes(brand);
}

/** RE2 source patterns for the GA4 Data API (PARTIAL_REGEXP on sessionSource). */
export const AI_SOURCE_PATTERN =
  "(^|\\.)(chatgpt|openai\\.com|perplexity|gemini\\.google|bard\\.google|claude\\.ai|anthropic|copilot|deepseek|grok|x\\.ai|meta\\.ai|you\\.com|poe\\.com|mistral)";

export const SOCIAL_SOURCE_PATTERN =
  "(^|\\.)(facebook|instagram|linkedin|lnkd\\.in|t\\.co|twitter|x\\.com|reddit|pinterest|pin\\.it|youtube|youtu\\.be|tiktok|whatsapp|wa\\.me|telegram|t\\.me|quora|discord|medium\\.com)";

/**
 * GA4's own marker for AI-assistant traffic, set on `sessionMedium` since 2026-05-13.
 *
 * We filter on the medium rather than on `sessionDefaultChannelGroup == "AI Assistant"`
 * because the medium is the upstream signal Google's own channel rule reads, and it is a
 * free-form string with no enumeration to fall out of date. (`sessionPrimaryChannelGroup`
 * would be worse still — a property owner can repoint it at a custom channel group, after
 * which "AI Assistant" may not be one of its values at all.)
 */
export const AI_ASSISTANT_MEDIUM = "ai-assistant";

/**
 * Where an AI source row came from. Shown in the UI — never collapse these.
 *
 * "unknown" is not a fourth kind of detection; it means we never got an answer out of
 * GA4 (a 429, a 500, an expired token mid-report). Without it a failed call is
 * indistinguishable from Google looking and finding nothing, and the row would claim
 * "GA4 did not tag this" — a statement about Google's data that we never actually read.
 * Reports are cached for 24h, so that false claim would persist for a day.
 */
export type AiDetection = "google" | "ranknest" | "both" | "unknown";

export function mergeDetection(google: boolean, ranknest: boolean): AiDetection {
  return google && ranknest ? "both" : google ? "google" : "ranknest";
}
