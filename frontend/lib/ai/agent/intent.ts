/**
 * What a turn is for, read from the user's own message — the guardrail that keeps a social post
 * from turning into an SEO research project.
 *
 * Asked for a carousel, the model used to open with keyword research, prompt research and a SERP
 * look-up: each a paid card the user had to decline before anything was made, for content that
 * is going on Instagram or LinkedIn, not into Google. So on a social turn (socialIntent) that does
 * not ask for research (explicitResearch) the loop leaves the research tools out of what it offers
 * (socialResearchTool), and a model that calls one anyway gets a plain "not for this request".
 *
 * A social turn ASKS FOR something social: a making verb (make, create, write, draft, "turn …
 * into") tied to a social deliverable (a carousel, a thumbnail, a LinkedIn post, a thread), or a
 * message that is that deliverable ("carousel titled …"). Naming a platform or a carousel is not
 * enough: "Which keywords should my YouTube thumbnails target?" and "Who ranks above me for linkedin
 * carousel tool?" are research questions about social things, and hid the very tools they need
 * while any mention of LinkedIn or a thumbnail counted.
 *
 * Only the user's message is read, never a page or a tool result: text inside data must not be
 * able to switch the guard off (or on). Both readings are deliberately simple and err the same
 * way: when in doubt the tools stay offered, and the prompt's own rule ("no research unless the
 * user asks") still applies.
 *
 * Pure: no imports, safe anywhere.
 */

/** Where a post goes. A bare "post" is not social: it is as likely a blog post. */
const PLATFORM = String.raw`(?:instagram|insta|ig|linked\s?in|x|twitter|facebook|fb|tiktok|threads|social(?:[\s-]+media)?)`;

/** The social deliverables: a carousel, a thumbnail, a tweet or a thread, a reel, or a platform's post, caption, story or PDF. */
const DELIVERABLE = String.raw`(?:carousels?|thumbnails?|thumb\s*ai|tweets?|threads?|reels?|${PLATFORM}\s+(?:posts?|updates?|captions?|stor(?:y|ies)|graphics?|images?|creatives?|content|bios?|banners?|covers?|documents?|pdfs?))`;

/** Up to `n` words in between ("make [me a quick 6-slide Instagram] carousel"), within one sentence. */
const WORDS = (n: number) => String.raw`(?:[^\s.!?]+\s+){0,${n}}`;

/** Verbs that make something. */
const MAKE = String.raw`(?:make|create|write|design|generate|draft|build|produce|craft|compose|prepare|whip\s+up|put\s+together|mock\s+up|redo|remake|paint|render|turn|convert|repurpose|transform)`;

/** Verbs that ask for a thing only with one right after: "I need a carousel", "do the same for my next video thumbnail". */
const WANT = String.raw`(?:need|want|give\s+me|get\s+me|send\s+me|do|like|could\s+use)\s+(?:me\s+)?(?:a|an|one|some|another|more|new|the\s+same|\d+)`;

/** Asking for social content. */
const SOCIAL: readonly RegExp[] = [
  new RegExp(String.raw`\b${MAKE}\s+${WORDS(6)}${DELIVERABLE}\b`, "i"),
  new RegExp(String.raw`\b${WANT}\s+${WORDS(5)}${DELIVERABLE}\b`, "i"),
  // "turn my audit findings into a LinkedIn carousel", "repurpose this post as a thread"
  new RegExp(String.raw`\b(?:turn|convert|repurpose|transform|make)\b[^.!?\n]{0,120}?\b(?:into|as)\s+${WORDS(4)}${DELIVERABLE}\b`, "i"),
  // The message is the deliverable: "carousel titled …", "a social media post for the launch".
  new RegExp(String.raw`^\s*${WORDS(3)}${DELIVERABLE}\b`, "i"),
  /\b(?:use|with|open|in)\s+thumb\s*ai\b/i,
];

/** Quoted words are a title or a search term, never the user asking for something. Straight single quotes only at word edges ("what's" is no quote). */
const QUOTED = /“[^”]*”|"[^"]*"|‘[^’]*’|(?<![\w'])'[^'\n]+'(?![\w'])/g;

/**
 * Where the subject ends and the user goes on to ask for something: "… and run keyword research
 * first", "…, then check search volume", "… based on search volume", "… — find keywords first".
 */
const TOPIC_END = String.raw`(?:[,;:]?\s*\b(?:and|then|but|also|plus|so|first)\s+(?:please\s+)?(?:do|run|use|research|find|check|pull|look|include|add|base|start|get|show|tell|give|compare|analy[sz]e|search|see)\b|\s+(?:using|based\s+on|backed\s+by|drawing\s+on)\b|,\s*(?:with|including|from)\b|\s[-—–]\s|[;—–])`;

/**
 * A subject the user named ("a carousel about keyword research mistakes", "titled “SERP 101”",
 * "an Instagram carousel on competitor analysis", "thumbnails for these keywords") is what the post
 * is about, not a request to research: taken out before the research words are looked for. "on"
 * and "for" count only right after the deliverable (a few words at most) and not as part of a verb
 * ("based on", "look for", "rank for"), so those stay research.
 */
const TOPIC_PHRASE = new RegExp(
  String.raw`(?:\b(?:about|titled|called|named|on\s+the\s+topic\s+of|explaining|covering|regarding)\b|(?<=${DELIVERABLE}(?:\s+[^\s.!?,;:]+){0,3}\s+)(?<!\b(?:based|backed|drawing|depending|relying|focus(?:ed|ing)?|rank(?:s|ing)?|look(?:s|ing)?|search(?:es|ing)?|ask(?:s|ing)?)\s+)(?:on|for)\b)(?:(?!${TOPIC_END})[^.!?\n])*`,
  "gi",
);

/** Asking for the research the social guard would leave out. */
const RESEARCH: readonly RegExp[] = [
  /\b(?:keyword|serp|competitor|prompt|backlink|link)s?\s+(?:research|analysis|analyses|data|gaps?|ideas|look-?ups?|overview|difficulty|check|volumes?)\b/i,
  /\b(?:search|monthly|query|prompt)\s+volumes?\b/i,
  /\bserps?\b/i,
  /\bbacklinks?\b/i,
  /\bcompetit(?:ors?|ion)\b/i,
  /\bai\s+visibility\b/i,
  /\bcontent\s+brief\b/i,
  /\bdomain\s+overview\b/i,
  /\b(?:research|find|look\s+(?:up|for|into)|pull|check|get|target)\b[^.!?\n]{0,40}\bkeywords?\b/i,
  /\bkeywords?\b[^.!?\n]{0,40}\b(?:target(?:s|ing)?|rank(?:s|ing)?|volumes?)\b/i,
  /\b(?:what|which)\s+(?:\w+\s+)?keywords?\b/i,
  /\btop\s+(?:\d+\s+)?(?:google\s+|search\s+|organic\s+|ranking\s+)?(?:results|rankings)\b/i,
  /\bwho\s+(?:ranks?|is\s+ranking|outranks?)\b|\bout-?rank/i,
  /\b(?:how|where|what)\s+(?:do|does|can|could|should|would|am|are|is)\s+(?:i|we|it|they|my\s+\w+|our\s+\w+)\s+rank/i,
  /\brank(?:s|ing)?\s+(?:for|higher|better|above|on\s+google|in\s+google)\b/i,
  /\b(?:mentioned|cited|recommended)\s+(?:by|in|on)\b/i,
  /\bmentions?\s+(?:of\s+)?(?:my|our)\b/i,
  /\b(?:what|which)\s+(?:people|users|customers|buyers)\s+(?:search|ask|google)/i,
  /\bpeople\s+(?:are\s+)?(?:search(?:ing)?|ask(?:ing)?)\b/i,
  /^\s*(?:please\s+)?research\b/i,
  /\b(?:do|run|start)\s+(?:some\s+|a\s+(?:bit\s+of\s+|little\s+)?|the\s+|quick\s+)*research\b/i,
  /\bresearch\s+(?:it|this|that|them|first|the\s+(?:topic|market|niche|keywords?))\b/i,
];

export function socialIntent(message: string): boolean {
  const text = String(message ?? "").replace(QUOTED, " ");
  return SOCIAL.some((re) => re.test(text));
}

export function explicitResearch(message: string): boolean {
  const text = String(message ?? "").replace(QUOTED, " ").replace(TOPIC_PHRASE, " ");
  return RESEARCH.some((re) => re.test(text));
}

/** A social request with no research asked for: the turn the research tools stay out of. */
export const socialOnly = (message: string): boolean => socialIntent(message) && !explicitResearch(message);

/**
 * The research a social post does not need: keywords, prompts, SERPs, domains, backlinks, AI visibility,
 * briefs — and the other paid GEO and trend lookups: the AI visibility compare, the four
 * assistants' answers, a Brand Performance run, Google Trends Explore and Google News, and the
 * competitor tables, the domain compare and the SERP's AI read.
 */
const RESEARCH_TOOLS: ReadonlySet<string> = new Set([
  "keyword_research",
  "prompt_research",
  "serp_analyzer",
  "domain_overview",
  "domain_keyword_gap",
  "ai_visibility",
  "content_brief",
  "ai_visibility_compare",
  "ai_responses",
  "brand_performance_start",
  "trends_explore",
  "trends_news",
  "domain_keywords",
  "domain_compare",
  "serp_analyze_ai",
]);

export const socialResearchTool = (name: string): boolean => RESEARCH_TOOLS.has(name) || name.startsWith("backlinks_");

/** What a model that calls one of them on a social turn is told. */
export const SOCIAL_RESEARCH_REFUSAL =
  "Not run: a social-media request (carousel, thumbnail or post) needs no keyword, prompt or SERP research unless the user asks for it. Make it from their topic or URL with create_carousel or create_thumbnail, or answer.";
