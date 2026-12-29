/**
 * The shape of one Google AI Mode answer, as lib/serp/aimode parseAiMode reads it out of DataForSEO's
 * `/serp/google/ai_mode/*` payload. Types only, so client components (the SERP Analyzer's answer
 * view, AI Responses' card) can import them; the parser and the requests live in ./aimode, which is
 * server-only.
 *
 * Every field the payload can leave out or send as null is either optional here or has an empty
 * default ("" / [] / null) after parsing, so a renderer never has to guard against undefined.
 */

/** One page the answer was written from. `position` is its 1-based place in the answer's flat list. */
export interface AiModeReference {
  position: number;
  /** The site's name as Google shows it ("MoneySuperMarket"). */
  source: string;
  /** Host without "www.". */
  domain: string;
  url: string;
  title: string;
  /** The snippet of that page the answer used. */
  text: string;
}

export interface AiModeLink {
  title: string;
  url: string;
  domain: string;
  description: string;
}

export interface AiModeImage {
  /** What the image links to, when anything. */
  url: string;
  imageUrl: string;
  alt: string;
}

export interface AiModePrice {
  current: number | null;
  regular: number | null;
  max: number | null;
  currency: string;
  /** The price as Google printed it ("£699.00"). */
  displayed: string;
  isRange: boolean;
}

export interface AiModeRating {
  value: number | null;
  votes: number | null;
  max: number | null;
  /** DataForSEO's rating_type: "Max5" (stars), "Percents" (92 = 92%), "CustomMax" (of `max`); "" when absent (runs saved before it was kept). */
  type?: string;
}

export interface AiModeProduct {
  title: string;
  url: string;
  domain: string;
  seller: string;
  marketplace: string;
  imageUrl: string;
  snippet: string;
  price: AiModePrice | null;
  rating: AiModeRating | null;
}

/**
 * An ad inside the answer. `url` is what DataForSEO calls the landing page; its own announcement says it
 * holds the advertiser's homepage, so the view shows it as the advertiser's site, never as a citation.
 */
export interface AiModeAd {
  title: string;
  url: string;
  domain: string;
  websiteName: string;
  breadcrumb: string;
  snippet: string;
  imageUrl: string;
}

/** A sub-section of an expandable block. */
export interface AiModeComponent {
  title: string;
  text: string;
  markdown: string;
  references: AiModeReference[];
  links: AiModeLink[];
  images: AiModeImage[];
}

/** The answer's blocks, in the order Google shows them. */
export type AiModePart =
  | {
      kind: "text";
      title: string;
      text: string;
      markdown: string;
      /** The pages this paragraph cites, with their place in the flat list. */
      references: AiModeReference[];
      links: AiModeLink[];
      images: AiModeImage[];
    }
  | { kind: "table"; markdown: string; header: string[]; rows: string[][]; references: AiModeReference[] }
  | { kind: "video"; title: string; url: string; domain: string; source: string; snippet: string; imageUrl: string; date: string }
  | { kind: "shopping"; title: string; markdown: string; products: AiModeProduct[] }
  | { kind: "ads"; text: string; markdown: string; ads: AiModeAd[] }
  | { kind: "code"; language: string; code: string }
  | { kind: "expanded"; title: string; text: string; components: AiModeComponent[] };

export type AiModePartKind = AiModePart["kind"];

/** One of Google's follow-up suggestions (refinement chips). `query` is what a click searches for. */
export interface AiModeFollowUp {
  title: string;
  query: string;
  url: string;
}

export interface AiModeAnswer {
  keyword: string;
  locationCode: number | null;
  languageCode: string;
  /** The same search on google.com, to check the answer by eye. "" when absent. */
  checkUrl: string;
  /** When DataForSEO read the answer ("2026-02-24 14:38:25 +00:00"). "" when absent. */
  datetime: string;
  /** Google's autocorrection, when it answered a corrected query. */
  spell: { keyword: string; type: string } | null;
  /** The whole answer as Markdown. */
  markdown: string;
  parts: AiModePart[];
  /** Every page the answer cites, deduped by URL, in order (the sources panel first, then inline ones). */
  references: AiModeReference[];
  followUps: AiModeFollowUp[];
  /** No text, no parts and no sources: AI Mode gave no answer for this query. */
  empty: boolean;
  /** Item types the parser does not know (kept as text when they carry any), for spotting payload drift. */
  unknownTypes: string[];
}

/** A cited site: its first place among the sources, and every page of it cited. */
export interface AiModeCitation {
  domain: string;
  position: number;
  url: string;
  title: string;
  urls: string[];
}

export type AiModeDevice = "desktop" | "mobile";
export type AiModeOs = "windows" | "macos" | "android" | "ios";

/** The outcome of checkAiModeLanguage: the code to send, or why AI Mode can't answer in it. */
export type AiModeLanguageCheck =
  | { ok: true; code: string; name: string }
  | { ok: false; code: string; name: string; message: string; supported: string[] };
