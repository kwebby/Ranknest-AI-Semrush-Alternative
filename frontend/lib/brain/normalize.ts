/**
 * Canonical keys for the Brain.
 *
 * The whole graph hinges on ONE property: the same real-world thing seen by two tools must
 * produce the same node id. "AI SEO", "ai seo " and "ai  seo." typed into Keyword Research, the
 * SERP Analyzer and a chat are one keyword; "https://www.Kelmio.example/x/?utm_source=t#top" and
 * "https://kelmio.example/x" are one page. Everything in here exists to make those collapse, and it
 * is deliberately conservative — a key that over-normalises (stemming, stripping paths) merges
 * things the user thinks of as different, which is worse than a duplicate.
 *
 * Pure functions only: no I/O, no Node APIs, safe to import anywhere.
 */

import type { BrainNodeKind } from "./types";
import { scopedId } from "./scope";

const MAX_TERM = 80;

/**
 * A keyword/phrase key: lower-case, single-spaced, without wrapping punctuation or quotes.
 * Returns null for anything that would make a useless hub — one letter, bare numbers, empties.
 */
export const normTerm = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const term = raw
    .toLowerCase()
    // A bracketed qualifier is detail, not identity: "slow html load (>1.5s)" and
    // "title too long (>60 chars)" are the issues "slow html load" and "title too long".
    // Stripping only the trailing ")" used to leave "slow html load (>1.5s".
    .replace(/\s*[([{][^)\]}]*[)\]}]/g, " ")
    .replace(/\s*[([{][^)\]}]*$/, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Only the ends: "c++" and "node.js" keep their inner punctuation.
    .replace(/^[\s"'`“”‘’()[\]{}<>.,;:!?¿¡*_~#|/\\-]+/, "")
    .replace(/[\s"'`“”‘’()[\]{}<>.,;:!?¿¡*_~#|/\\-]+$/, "")
    .slice(0, MAX_TERM)
    .trim();
  if (term.length < 2) return null;
  if (/^[\d\s.,%$€£+-]+$/.test(term)) return null;
  return term;
};

/** Parse loosely: bare hosts ("kelmio.example/x") are accepted by assuming https. */
const parseUrl = (raw: string): URL | null => {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
};

/**
 * The registrable-ish host of a URL or bare domain, lower-case, without `www.`.
 * Null for anything that is not plausibly a public host (no dot, localhost, garbage).
 */
export const hostOf = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const url = parseUrl(raw);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!host.includes(".") || host.length > 253) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (/^[\d.]+$/.test(host)) return null;
  return host;
};

const TRACKING_PARAM = /^(utm_[a-z_]+|gclid|fbclid|msclkid|dclid|yclid|mc_cid|mc_eid|_ga|ref_src)$/i;

/**
 * A page key: https/http only, host lower-cased without `www.`, hash and tracking params
 * dropped, trailing slash removed except on the root. Null when it is not a web URL.
 */
export const normUrl = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const url = parseUrl(raw);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  const host = hostOf(url.href);
  if (!host) return null;
  url.hash = "";
  url.hostname = host;
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }
  if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.toString().slice(0, 500);
};

/**
 * Deterministic node id inside a Brain. The kind prefix keeps "term:apple" and "brand:apple"
 * apart on purpose — a keyword and a brand are different hubs even when they are spelt alike —
 * and the scope keeps one site's "apple" apart from another's (see ./scope). Without a scope
 * this is the General Brain's id.
 */
export const nodeIdFor = (kind: BrainNodeKind, key: string, scope = ""): string => scopedId(scope, kind, key);

/** An X handle key: "@Kelmio", "kelmio", "https://x.com/kelmio" → "kelmio". */
export const normHandle = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const handle = raw
    .trim()
    .replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, "")
    .replace(/^@/, "")
    .split(/[/?#\s]/)[0]
    ?.toLowerCase();
  return handle && /^[a-z0-9_]{1,15}$/.test(handle) ? handle : null;
};

/** A prompt key: prompts are sentences, so they get more room than a term but the same folding. */
export const normPrompt = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const prompt = raw.toLowerCase().replace(/\s+/g, " ").trim().replace(/[\s?.!]+$/, "").slice(0, 160).trim();
  return prompt.length >= 4 ? prompt : null;
};

/** A property key: GSC ids ("sc-domain:x", "https://x/") and namespaces are kept verbatim, just folded. */
export const normProperty = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const prop = raw.trim().toLowerCase().slice(0, 200);
  return prop.length >= 3 ? prop : null;
};

/**
 * The canonical key of an entity of a given kind — the ONE place that decides whether two
 * labels are the same node. Null means "not a usable entity; drop it".
 */
export const entityKey = (kind: BrainNodeKind, label: unknown): string | null => {
  switch (kind) {
    case "site":
      return hostOf(label);
    case "page":
      return normUrl(label);
    case "prompt":
      return normPrompt(label);
    case "property":
      return normProperty(label);
    case "account":
      return normHandle(label);
    default:
      return normTerm(label);
  }
};

/**
 * The host a property filter should also match: "sc-domain:kelmio.example" and
 * "https://www.kelmio.example/" both mean the site kelmio.example, which is what site-centric runs
 * record as their property.
 */
export const propertyHost = (property: string): string | null =>
  hostOf(property.replace(/^sc-domain:/i, ""));

/**
 * The run key for a history lookup — the same fields history's own dedupe uses, so a re-run
 * lands on the node the previous run created.
 */
export const runKey = (
  query: string,
  engine?: string | null,
  location?: string | null,
  language?: string | null,
): string =>
  [query, engine, location, language]
    .map((part) => String(part ?? "").toLowerCase().replace(/\s+/g, " ").trim())
    .join("|")
    .slice(0, 400);

/* ------------------------------------------------------------------ keyphrases */

export const STOPWORDS = new Set(
  (
    "a about above after again against all also am an and any are aren't as at be because been before being " +
    "below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down " +
    "during each even ever every few for from further get gets getting give go goes going got had hadn't has " +
    "hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how how's i " +
    "i'd i'll i'm i've if in into is isn't it it's its itself just know let let's like make makes many me " +
    "might more most much must mustn't my myself need no nor not now of off often on once one only or other " +
    "ought our ours ourselves out over own please put really right same say says see seem shall shan't she " +
    "she'd she'll she's should shouldn't show so some something such take tell than thank thanks that that's " +
    "the their theirs them themselves then there there's these they they'd they'll they're they've thing " +
    "things think this those though through to too two under until up upon us use used using very via want " +
    "was wasn't way we we'd we'll we're we've well were weren't what what's whats when when's where where's " +
    "whether which while who who's whom why why's will with within without won't would wouldn't yes yet you " +
    "you'd you'll you're you've your yours yourself yourselves hi hello hey ok okay sure also etc eg ie vs " +
    "new best top good great give me tell list find check help explain write create generate " +
    "needs worth includes including based related regarding versus"
  ).split(/\s+/),
);

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'+.&-]*[\p{L}\p{N}+]|[\p{L}\p{N}]/gu;

/**
 * Words that may sit INSIDE a topic but never at its edges. Chat messages are instructions, so
 * the raw n-grams are full of them: "forget linking", "add schema", "improve internal",
 * "rank higher", "recipe page". None of those is something a user researched; each would
 * become a hub node that connects unrelated runs by accident.
 */
const LEAD_VERBS = new Set(
  (
    "add adding added improve improving forget remove removing fix fixing update updating change changing " +
    "compare comparing study point try start stop keep read send ask answer draft rewrite summarize summarise " +
    "analyze analyse suggest recommend run click open share build create generate write explain list find " +
    "check review rank boost increase reduce avoid include replace convert turn"
  ).split(/\s+/),
);
const GENERIC_TAIL = new Set(
  (
    "page pages post posts site sites website websites thing things stuff way ways tip tips idea ideas " +
    "question questions answer answers higher lower better faster more less lot lots bit part parts section " +
    "sections example examples today tomorrow yesterday time times one ones kind kinds type types please " +
    "different similar same possible available important useful work works working matter matters help helps " +
    "needed required wrong correct right enough"
  ).split(/\s+/),
);

/**
 * The top keyphrases of a free text — 1-3 word runs containing no stopword at all, ranked by
 * frequency then length (a repeated three-word phrase says more than its single words).
 *
 * Selection is greedy with subsumption: a phrase is skipped when an already chosen, at least
 * as frequent phrase contains it ("generative engine" inside "generative engine optimization"),
 * or when it overlaps a chosen phrase of equal frequency by two words — otherwise a short text
 * returns every sliding window of the same sentence.
 */
export const keyphrases = (text: unknown, limit = 8): string[] => {
  if (typeof text !== "string" || !text.trim() || limit <= 0) return [];
  const source = text
    .slice(0, 20_000)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " . ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " . ")
    // Bare domains are sites, not words; left in they split into fragments like "com rank".
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\b/gi, " . ");

  const counts = new Map<string, number>();
  // Sentences and clauses are boundaries: a phrase never spans a full stop or a comma.
  for (const clause of source.toLowerCase().split(/[.!?;:,()\n\r[\]{}"“”|]+/)) {
    const words = clause.match(WORD_RE) ?? [];
    for (let i = 0; i < words.length; i++) {
      for (let n = 1; n <= 3 && i + n <= words.length; n++) {
        const gram = words.slice(i, i + n);
        if (gram.some((w) => STOPWORDS.has(w))) break;
        if (LEAD_VERBS.has(gram[0]) || GENERIC_TAIL.has(gram[gram.length - 1])) continue;
        const phrase = normTerm(gram.join(" "));
        if (!phrase || phrase.length < 3) continue;
        counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
      }
    }
  }

  // Longer phrases get a length bonus, so "backlink building" (x2) outranks "backlink" (x3).
  const words = (phrase: string) => phrase.split(" ").length;
  const score = (phrase: string, count: number) => count * (1 + 0.6 * (words(phrase) - 1));
  const ranked = [...counts.entries()].sort(
    (a, b) => score(b[0], b[1]) - score(a[0], a[1]) || b[0].length - a[0].length,
  );
  const bigrams = (phrase: string): string[] => {
    const w = phrase.split(" ");
    return w.slice(1).map((word, i) => `${w[i]} ${word}`);
  };
  const chosen: { phrase: string; count: number; grams: string[] }[] = [];
  for (const [phrase, count] of ranked) {
    if (chosen.length >= limit) break;
    // A lone word has to earn its place: said once, it is usually just vocabulary.
    if (words(phrase) === 1 && (count < 2 || phrase.length < 4)) continue;
    const padded = ` ${phrase} `;
    const grams = bigrams(phrase);
    const redundant = chosen.some((c) => {
      const inner = ` ${c.phrase} `;
      // A fragment of a chosen phrase that explains most of its occurrences.
      if (inner.includes(padded) && c.count * 2 >= count) return true;
      // A rarer extension of a chosen phrase.
      if (padded.includes(inner) && count < c.count) return true;
      // A sliding window over the same words.
      return c.count === count && grams.some((g) => c.grams.includes(g));
    });
    if (!redundant) chosen.push({ phrase, count, grams });
  }
  return chosen.map((c) => c.phrase);
};

/** Every http(s) URL in a text, trailing punctuation trimmed. */
export const urlsIn = (text: unknown, limit = 20): string[] => {
  if (typeof text !== "string") return [];
  const found = text.match(/https?:\/\/[^\s<>"'`)\]]+/g) ?? [];
  return [...new Set(found.map((u) => u.replace(/[.,;:!?]+$/, "")))].slice(0, limit);
};

/** Bare domains mentioned in prose ("check kelmio.example"). Conservative TLD shape only. */
export const domainsIn = (text: unknown, limit = 12): string[] => {
  if (typeof text !== "string") return [];
  const found = text.match(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|ai|co|app|dev|in|uk|de|fr|es|it|nl|au|ca|us|xyz|tech|info|biz|me|so|gg|tv)\b/gi) ?? [];
  const out = new Set<string>();
  for (const raw of found) {
    const host = hostOf(raw);
    if (host) out.add(host);
    if (out.size >= limit) break;
  }
  return [...out];
};

/** Trim text to `max` characters on a word boundary. */
export const clip = (text: unknown, max: number): string => {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
};
