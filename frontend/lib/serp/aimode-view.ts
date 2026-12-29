/**
 * Small client-safe helpers for showing a Google AI Mode answer (lib/serp/aimode-types): the key two
 * citations of one page share, the answer's inline citation numbers turned into its source numbers,
 * a product price as Google printed it. Shared by the parser (lib/serp/aimode) and the views.
 */

import type { AiModePrice, AiModeReference } from "./aimode-types";

const bareHost = (host: string): string => host.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");

/**
 * The key two links share when they are the same page: no "#:~:text=" highlight (Google adds a
 * different one per paragraph), no trailing slash, the host without "www.".
 */
export function aiModePageKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return `${bareHost(u.hostname)}${u.pathname.replace(/\/+$/, "")}${u.search}`.toLowerCase();
  } catch {
    return String(url ?? "").trim().toLowerCase();
  }
}

/**
 * A paragraph's Markdown with its `[[n]](url)` citations renumbered to the answer's source list:
 * Google numbers them per paragraph ([[1]] is the paragraph's first source), and the view lists the
 * sources once for the whole answer, so a chip has to carry that list's number to be followed.
 * A citation whose page is not among `references` keeps its own number.
 */
export function renumberCitations(markdown: string, references: AiModeReference[]): string {
  if (!markdown || !references.length) return markdown;
  const byKey = new Map(references.map((r) => [aiModePageKey(r.url), r.position]));
  return markdown.replace(/\[\[(\d+)\]\]\(([^)\s]+)\)/g, (whole, _n: string, href: string) => {
    const position = byKey.get(aiModePageKey(href));
    return position ? `[[${position}]](${href})` : whole;
  });
}

/** "£699.00" as Google printed it, else the number with its currency, else "". */
export function priceText(price: AiModePrice | null | undefined): string {
  if (!price) return "";
  if (price.displayed) return price.displayed;
  if (price.current == null) return "";
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: price.currency || "USD" }).format(price.current);
  } catch {
    return `${price.currency ? `${price.currency} ` : "$"}${price.current}`;
  }
}

/**
 * A product rating as Google means it: "Percents" is a share (92 → "92%", no star), "CustomMax" is out of
 * its own maximum ("8/10"), stars otherwise ("4.6"). `star`: whether a star belongs beside it.
 */
export function ratingText(rating: { value: number | null; max: number | null; type?: string } | null | undefined): { text: string; star: boolean } | null {
  if (!rating || rating.value == null) return null;
  const type = String(rating.type ?? "").toLowerCase();
  if (type === "percents") return { text: `${rating.value}%`, star: false };
  if (type === "custommax" && rating.max) return { text: `${rating.value}/${rating.max}`, star: false };
  return { text: String(rating.value), star: true };
}

/**
 * The answer's "Open in Google" link, only when it really is Google (https, a google.* host): it comes
 * from the payload, and a link the user is told opens Google must not open anything else.
 */
export function googleCheckUrl(url: string | null | undefined): string {
  const u = String(url ?? "").trim();
  if (!/^https:\/\//i.test(u)) return "";
  try {
    // The whole host must end in Google's own domain (google.com, google.co.uk, google.de …), so
    // google.com.evil.example is not taken for it.
    return /^([a-z0-9-]+\.)*google\.(com|[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/i.test(new URL(u).hostname) ? u : "";
  } catch {
    return "";
  }
}

/**
 * DataForSEO's own reason out of an error the server passed on ("dataforseo task 40501: Invalid Field:
 * 'language_code'." → "Invalid Field: 'language_code'. (40501)"), so a failed answer says why instead
 * of "couldn't load". "" when the message is not one of DataForSEO's.
 */
export function dataForSeoReason(message: string | null | undefined): string {
  const m = /dataforseo(?: task)? (\d{3,5}):\s*([\s\S]*)$/i.exec(String(message ?? "").trim());
  if (!m) return "";
  const reason = m[2].replace(/\s+/g, " ").trim().slice(0, 160);
  return reason ? `${reason} (${m[1]})` : `error ${m[1]}`;
}
