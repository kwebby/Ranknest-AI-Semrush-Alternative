/**
 * The only links Grounding renders or stores are web pages. A cited "URL" comes from an AI answer or
 * a DataForSEO payload, so a `javascript:` or `data:` one is possible: it is dropped here, and a bare
 * domain is linked only when it is a host name. Pure; safe on client and server.
 */

import { cleanUrl } from "@/lib/geo/visibility/parse";

/** The URL cleaned (utm and #:~:text= gone) when it is http(s), else "". */
export function webUrl(raw: unknown): string {
  const url = cleanUrl(String(raw ?? ""));
  return /^https?:\/\/[^\s/]/i.test(url) ? url : "";
}

/** Letters, digits, dots and hyphens, with a dot: a host name, not "javascript:alert(1)". */
export const isHost = (domain: unknown): boolean => typeof domain === "string" && domain.length <= 253 && domain.includes(".") && /^[\p{L}\p{N}.-]+$/u.test(domain);

/** What an <a href> may point at for a page or, without one, its domain; null = render no link. */
export function hrefOf(url: string | null | undefined, domain?: string | null): string | null {
  const u = webUrl(url);
  if (u) return u;
  return domain && isHost(domain) ? `https://${domain}` : null;
}
