/** Checking what a website sent as its icon, by its bytes. Pure functions, with no network or disk. */

export type IconType = "image/png" | "image/x-icon" | "image/jpeg" | "image/webp" | "image/gif" | "image/svg+xml";
export const MAX_ICON_BYTES = 200_000;

/** The image type the bytes really are, whatever the website called them, or null when it isn't an icon we show. */
export function iconType(buf: Buffer): IconType | null {
  if (buf.length < 16 || buf.length > MAX_ICON_BYTES) return null;
  const hex = buf.subarray(0, 12).toString("hex");
  if (hex.startsWith("89504e470d0a1a0a")) return "image/png";
  if (hex.startsWith("00000100")) return "image/x-icon";
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("47494638")) return "image/gif";
  if (hex.startsWith("52494646") && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  // An SVG may open with a byte order mark, an XML declaration, comments or a doctype. Anything else
  // first (an HTML page that happens to contain an <svg>, for one) isn't an icon.
  const head = buf.subarray(0, 4096).toString("utf8").replace(/^﻿/, "").trimStart()
    .replace(/^<\?xml[^>]*\?>\s*/i, "").replace(/^(?:<!--[\s\S]*?-->\s*)+/, "").replace(/^<!doctype svg[^>]*>\s*/i, "").replace(/^(?:<!--[\s\S]*?-->\s*)+/, "");
  return /^<svg[\s>]/i.test(head) ? "image/svg+xml" : null;
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").replace(/&amp;/g, "&").trim() : null;
};

/** The icons a page's HTML names, best first, as full addresses. Then /favicon.ico, the traditional place. */
export function iconLinks(html: string, pageUrl: string): string[] {
  const found: { url: string; score: number }[] = [];
  let base = pageUrl;
  // A tag can't contain "<" or be very long here, so a page of unfinished tags can't make this slow.
  const head = html.slice(0, 200_000).split(/<\/head\s*>|<body[\s>]/i)[0];
  try { const b = attr(/<base\s[^<>]{1,2000}>/i.exec(head)?.[0] ?? "", "href"); if (b) base = new URL(b, pageUrl).toString(); } catch { /* keep the page's own address */ }
  for (const [tag] of head.matchAll(/<link\s[^<>]{1,2000}>/gi)) {
    const rel = (attr(tag, "rel") ?? "").toLowerCase().split(/\s+/), href = attr(tag, "href");
    if (!href || !(rel.includes("icon") || rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed"))) continue;
    let url: URL;
    try { url = new URL(href, base); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    const size = Number(/(\d+)x\d+/.exec(attr(tag, "sizes") ?? "")?.[1] ?? 0);
    // About 32 to 96 px is sharp at the sizes shown without being a large download.
    const fit = size >= 32 && size <= 96 ? 40 : size > 96 ? 24 : size > 0 ? 12 : 18;
    found.push({ url: url.toString(), score: fit + (rel.includes("icon") ? 10 : 0) });
  }
  const list = found.sort((a, b) => b.score - a.score).map((f) => f.url);
  try { list.push(new URL("/favicon.ico", pageUrl).toString()); } catch { /* no page address */ }
  return [...new Set(list)].slice(0, 4);
}
