/**
 * Reads a page the way the real crawler does (crawler/extract.py and app.py), with a small HTML reader of its own.
 * It never runs any code from a page.
 */
export interface El { tag: string; attrs: Record<string, string>; children: (El | string)[]; parent: El | null }

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
/** Nothing inside these is read as tags. */
const RAW = new Set(["script", "style", "textarea", "title", "template"]);
/** These aren't text that anyone reads. */
const UNSEEN = new Set(["script", "style", "template"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const point = (n: number): string => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "");
export const decode = (s: string): string => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e: string) => (e[0] !== "#" ? (ENTITIES[e.toLowerCase()] ?? all) : point(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)))));

/** The page as a tree. It copes with missing closing tags, and ignores stray ones. */
export function parse(html: string): El {
  const root: El = { tag: "#page", attrs: {}, children: [], parent: null };
  let at: El = root, i = 0;
  const add = (text: string) => { if (text) at.children.push(text); };
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open < 0) { add(decode(html.slice(i))); break; }
    add(decode(html.slice(i, open)));
    if (html.startsWith("<!--", open)) { const end = html.indexOf("-->", open + 4); i = end < 0 ? html.length : end + 3; continue; }
    if (html[open + 1] === "!" || html[open + 1] === "?") { const end = html.indexOf(">", open); i = end < 0 ? html.length : end + 1; continue; }
    const tag = /^<(\/?)([a-z][a-z0-9-]*)((?:[^"'>]|"[^"]*"|'[^']*')*)>/i.exec(html.slice(open, open + 8000));
    if (!tag) { add("<"); i = open + 1; continue; }
    i = open + tag[0].length;
    const name = tag[2].toLowerCase();
    if (tag[1]) {
      let up: El | null = at;
      while (up && up.tag !== name) up = up.parent;
      if (up?.parent) at = up.parent;
      continue;
    }
    if ((name === "li" || name === "p") && at.tag === name && at.parent) at = at.parent;
    const attrs: Record<string, string> = {};
    for (const m of tag[3].matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[m[1].toLowerCase()] ??= decode(m[2] ?? m[3] ?? m[4] ?? "");
    const el: El = { tag: name, attrs, children: [], parent: at };
    at.children.push(el);
    if (RAW.has(name)) {
      const closing = new RegExp(`</${name}`, "gi");
      closing.lastIndex = i;
      const end = closing.exec(html)?.index ?? -1, text = html.slice(i, end < 0 ? html.length : end);
      if (text) el.children.push(name === "title" || name === "textarea" ? decode(text) : text);
      const close = end < 0 ? -1 : html.indexOf(">", end);
      i = close < 0 ? html.length : close + 1;
    } else if (!VOID.has(name) && !tag[3].trimEnd().endsWith("/")) at = el;
  }
  return root;
}

const isEl = (n: El | string): n is El => typeof n !== "string";
/** Every element that matches, in the order they're on the page. */
export function all(root: El, match: string | ((el: El) => boolean)): El[] {
  const ok = typeof match === "string" ? (el: El) => el.tag === match : match, out: El[] = [];
  const walk = (el: El) => { for (const c of el.children) if (isEl(c)) { if (ok(c)) out.push(c); walk(c); } };
  walk(root);
  return out;
}
const first = (root: El, match: string | ((el: El) => boolean)): El | undefined => all(root, match)[0];

/** What someone would read in an element, on one line. */
export function textOf(el: El | undefined): string {
  if (!el) return "";
  const parts: string[] = [], walk = (n: El) => { for (const c of n.children) if (!isEl(c)) parts.push(c); else if (!UNSEEN.has(c.tag)) walk(c); };
  walk(el);
  return parts.map((p) => p.trim()).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}
/** Everything inside an element as it was written, such as JSON in a script. */
export const rawText = (el: El): string => el.children.map((c) => (isEl(c) ? rawText(c) : c)).join("");
export const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
export const metaOf = (root: El, name: string, attr = "name"): string => (first(root, (e) => e.tag === "meta" && e.attrs[attr] === name)?.attrs.content ?? "").trim();
const linkWith = (root: El, rel: string) => all(root, (e) => e.tag === "link" && (e.attrs.rel ?? "").toLowerCase().split(/\s+/).includes(rel));
/** Where a link leads, or null when it isn't a real address. */
export const resolve = (href: string, base: string): string | null => { try { return new URL(href, base).toString(); } catch { return null; } };

/**
 * The page after its scripts have run. No script is ever run. A page can show what a script would add with
 * <script type="text/plain" data-sample-into="some-id">HTML</script>, and that HTML goes into the element with
 * that id, as it would in a browser. Reading the page without a browser still doesn't show it.
 */
export function rendered(html: string): string {
  let out = html;
  for (const [, id, body] of html.matchAll(/<script type="text\/plain" data-sample-into="([a-z][a-z0-9-]{0,40})">([\s\S]*?)<\/script>/g)) {
    out = out.replace(new RegExp(`(<([a-z0-9]+)\\b[^>]*\\bid="${id}"[^>]*>)`, "i"), (tag) => `${tag}${body}`);
  }
  return out;
}

/** Where on the page a link is, from its closest landmark. */
function positionOf(a: El): string {
  for (let up = a.parent; up; up = up.parent) {
    if (up.tag === "nav") return "navigation";
    if (up.tag === "header" || up.tag === "footer") return up.tag;
    if (up.tag === "main" || up.tag === "article") return "content";
  }
  return "content";
}

function typesIn(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((v): string[] => {
    if (!v || typeof v !== "object") return [];
    const o = v as Record<string, unknown>;
    return [...(Array.isArray(o["@type"]) ? o["@type"].map(String) : o["@type"] ? [String(o["@type"])] : []), ...(Array.isArray(o["@graph"]) ? o["@graph"].flatMap(typesIn) : [])];
  });
}

export interface Fetched {
  url: string;
  /** Where it ended up after any redirects. */
  final: string;
  /** The first answer's status, and the last one's. They differ when the address redirects. */
  status: number;
  finalStatus: number;
  headers: Record<string, string>;
  /** The page as it was sent. */
  html: string;
  ms: number;
}
export type Snapshot = Record<string, unknown> & { url: string; finalUrl: string; statusCode: number; title: string; h1: string[]; metaDescription: string; metaRobots: string; canonical: string; wordCount: number; crawlDepth: number; internalLinks: { href: string }[]; schemaTypes: string[]; jsonLd: unknown[]; hreflang: unknown[] };

/**
 * Everything the audit needs from one page, with the same names as PageSnapshot in lib/audit/types.ts. It
 * measures the rendered page, then compares it with the page as it was sent.
 */
export function snapshot(page: Fetched, o: { depth: number; inSitemap: boolean; domain: string; compare: boolean }): Snapshot {
  const html = rendered(page.html), root = parse(html), low = html.toLowerCase(), https = page.url.startsWith("https://"), text = textOf(root);
  const heads = (r: El, tag: string) => all(r, tag).map((e) => textOf(e)).filter(Boolean);
  const canonicalIn = (r: El) => (linkWith(r, "canonical")[0]?.attrs.href ?? "").trim();
  const title = textOf(first(root, "title")), h1 = heads(root, "h1"), h2 = heads(root, "h2"), h3 = heads(root, "h3"), canonical = canonicalIn(root), wordCount = words(text);
  const internal: { href: string; anchor: string; nofollow: boolean; position: string }[] = [], external: typeof internal = [];
  for (const a of all(root, (e) => e.tag === "a" && "href" in e.attrs)) {
    const href = a.attrs.href;
    if (/^(mailto:|tel:|javascript:|#)/.test(href)) continue;
    const to = resolve(href, page.url) ?? href;
    let host = "";
    try { host = new URL(to).host; } catch { /* listed as a link to another site */ }
    (host.includes(o.domain) ? internal : external).push({ href: to, anchor: textOf(a).slice(0, 120), nofollow: /nofollow/i.test(a.attrs.rel ?? ""), position: positionOf(a) });
  }
  const jsonLd: unknown[] = [];
  for (const s of all(root, (e) => e.tag === "script" && e.attrs.type === "application/ld+json")) { try { jsonLd.push(JSON.parse(rawText(s))); } catch { /* it isn't valid */ } }
  const dateIn = (key: string) => new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`, "i").exec(html)?.[1] ?? null;
  const out: Snapshot = {
    url: page.url, finalUrl: page.final, statusCode: page.status, redirectChain: [], contentType: page.headers["content-type"] ?? "text/html", contentEncoding: page.headers["content-encoding"] ?? null,
    cacheControl: page.headers["cache-control"] ?? null, xRobotsTag: page.headers["x-robots-tag"] ?? null, lastModified: page.headers["last-modified"] ?? null, hsts: !!page.headers["strict-transport-security"], https,
    mixedContent: https && /<(img|script|link)[^>]+(src|href)=["']http:\/\//i.test(html), title, metaDescription: metaOf(root, "description"), metaRobots: metaOf(root, "robots").toLowerCase(), canonical,
    hreflang: linkWith(root, "alternate").filter((l) => l.attrs.hreflang).map((l) => ({ lang: l.attrs.hreflang, href: l.attrs.href ?? "" })), lang: first(root, "html")?.attrs.lang ?? "", h1, h2, h3, wordCount,
    textRatio: html ? Math.min(1, text.length / html.length) : 0, htmlSize: html.length, loadMs: page.ms, lcp: null, cls: null, images: all(root, "img").map((i) => ({ src: i.attrs.src ?? "", alt: i.attrs.alt ?? null })),
    internalLinks: internal, externalLinks: external, jsonLd, schemaTypes: [...new Set(jsonLd.flatMap(typesIn))].sort(), hasOpenGraph: !!first(root, (e) => e.tag === "meta" && /^og:/.test(e.attrs.property ?? "")),
    hasTwitterCard: !!first(root, (e) => e.tag === "meta" && /^twitter:/.test(e.attrs.name ?? "")), viewport: !!first(root, (e) => e.tag === "meta" && e.attrs.name === "viewport"), doctype: low.includes("<!doctype html"),
    charset: first(root, (e) => e.tag === "meta" && "charset" in e.attrs)?.attrs.charset ?? null, contentOnlyInJs: false, renderedTitleDiff: false, renderedH1Diff: false, renderedCanonicalDiff: false,
    hasSemanticMain: !!first(root, (e) => e.tag === "main" || e.tag === "article"), questionHeadings: [...h2, ...h3].filter((x) => /^(how|what|why|which|who|when|where|can|does|is|are|should|will)\b/i.test(x)).length,
    hasSummaryBlock: /(tl;dr|key takeaways|in summary|summary:)/i.test(low), hasTables: !!first(root, "table"), hasLists: !!first(root, (e) => e.tag === "ul" || e.tag === "ol"),
    // "100%" isn't counted. It isn't in the real crawler either, which needs a letter or number after the unit.
    statsCount: (text.match(/\b\d+(\.\d+)?\s?(%|percent|million|billion|x)\b/gi) ?? []).length, author: metaOf(root, "author") || (/"@type"\s*:\s*"Person"/i.test(html) ? "author" : null),
    publishedDate: metaOf(root, "article:published_time", "property") || dateIn("datePublished"), modifiedDate: metaOf(root, "article:modified_time", "property") || dateIn("dateModified"), crawlDepth: o.depth, inSitemap: o.inSitemap,
  };
  if (o.compare) {
    const sent = parse(page.html);
    out.renderedTitleDiff = !!title && title !== textOf(first(sent, "title"));
    out.renderedH1Diff = JSON.stringify(h1) !== JSON.stringify(heads(sent, "h1"));
    out.renderedCanonicalDiff = canonical !== canonicalIn(sent);
    // More than 40% of the words only appear once scripts have run.
    out.contentOnlyInJs = wordCount > 0 && words(textOf(sent)) < wordCount * 0.6;
  }
  return out;
}

/* ───────────────────────────── the main text ───────────────────────────── */

const LEFT_OUT = new Set(["nav", "footer", "aside", "noscript", "script", "style", "template", "svg"]);

/**
 * A page's main text as Markdown, with its links but without menus, footers and lists of links. Pictures are left out, so
 * nothing that shows this text can load one from another site.
 */
export function markdown(html: string, base: string): string {
  const root = parse(rendered(html)), start = first(root, (e) => e.tag === "main" || e.tag === "article") ?? first(root, "body") ?? root, out: string[] = [];
  const inline = (el: El): string => el.children.map((c): string => {
    if (!isEl(c)) return c.replace(/\s+/g, " ");
    if (LEFT_OUT.has(c.tag) || c.tag === "img") return "";
    const text = inline(c);
    if (c.tag === "a" && c.attrs.href && text.trim()) { const to = resolve(c.attrs.href, base); return to && /^https?:/.test(to) ? `[${text.trim()}](${to})` : text; }
    if (c.tag === "strong" || c.tag === "b") return text.trim() ? `**${text.trim()}**` : "";
    return c.tag === "br" ? " " : text;
  }).join("");
  const line = (el: El) => inline(el).replace(/\s+/g, " ").trim();
  const block = (el: El): void => {
    for (const c of el.children) {
      if (!isEl(c)) { if (c.trim()) out.push(c.replace(/\s+/g, " ").trim()); continue; }
      if (LEFT_OUT.has(c.tag)) continue;
      if (/^h[1-6]$/.test(c.tag)) out.push(`${"#".repeat(Number(c.tag[1]))} ${line(c)}`);
      else if (c.tag === "p" || c.tag === "blockquote" || c.tag === "pre") out.push(`${c.tag === "blockquote" ? "> " : ""}${line(c)}`);
      else if (c.tag === "ul" || c.tag === "ol") out.push(c.children.filter(isEl).map((li) => `- ${line(li)}`).join("\n"));
      else if (c.tag === "table") {
        const rows = all(c, "tr").map((r) => r.children.filter(isEl).map((x) => line(x).replace(/\|/g, "/")));
        if (rows.length) out.push([`| ${rows[0].join(" | ")} |`, `| ${rows[0].map(() => "---").join(" | ")} |`, ...rows.slice(1).map((r) => `| ${r.join(" | ")} |`)].join("\n"));
      } else if (/^(div|section|main|article|header|form|figure)$/.test(c.tag)) block(c);
      else if (c.tag !== "img" && line(c)) out.push(line(c));
    }
  };
  block(start);
  return dropLinkRuns(out.filter((x) => x.replace(/^(#+|>|-)\s*/, "").trim()).join("\n\n"));
}

/** Leaves out any run of three or more lines that are only links, because that's a menu and not part of the article. */
function dropLinkRuns(md: string): string {
  const lines = md.split("\n"), only = (l: string) => /^\s*(?:[-*+]\s+)?\[[^\]]*\]\([^)]*\)\s*$/.test(l), keep = lines.map(() => true);
  for (let i = 0; i < lines.length; i += 1) {
    if (!only(lines[i])) continue;
    const run: number[] = [];
    let j = i;
    for (; j < lines.length && (only(lines[j]) || !lines[j].trim()); j += 1) if (lines[j].trim()) run.push(j);
    if (run.length >= 3) for (const k of run) keep[k] = false;
    i = j - 1;
  }
  return lines.filter((_, i) => keep[i]).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** How many words someone sees on the page, menus included. */
export function visibleWords(html: string): number { const root = parse(rendered(html)); return words(textOf(first(root, "body") ?? root)); }
