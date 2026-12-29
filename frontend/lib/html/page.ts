/**
 * What a page says about itself (title, meta tags, canonical, hreflang, language, headings…) and the text on
 * it: the one reader behind the site audit, llms.txt, the Indexation Report, the Knowledge Base and
 * Brand Voice. Each used to carry its own copy of the same regexes, with the same faults
 * (lib/html/scan says which).
 *
 * The rules follow crawler/extract.py (BeautifulSoup), so a page reads the same with the crawler
 * running or not: the FIRST meta tag of a name counts, even with no content; values are trimmed and
 * keep their inner line breaks; tags are read anywhere on the page, never in a comment or a script.
 * One deliberate difference: names match in any case (`<meta name="ROBOTS">`), as HTML says. The
 * crawler matches "robots" and "description" exactly as spelled here and misses the others.
 *
 * Pure: safe on client and server.
 */

import { attr, decodeEntities, hasWord, scanHtml, type HtmlOpenTag, type HtmlToken } from "./scan";

export interface PageFacts {
  /** The first <title>, on one line. "" when there is none, or it is never closed. */
  title: string;
  /** <html lang>. */
  lang: string;
  /** <meta charset>, else the one in <meta http-equiv="Content-Type">; null when neither is there. */
  charset: string | null;
  /** The first rel="canonical" link's href, as written. */
  canonical: string;
  /** rel="alternate" links that name a language. */
  hreflang: { lang: string; href: string }[];
  /** The first icon link's href. */
  icon: string;
  /** Headings with text in them, in page order. */
  h1: string[];
  h2: string[];
  h3: string[];
  /** Contents of the <meta name> and <meta property> tags, by lower-case key, in page order. */
  names: Map<string, string[]>;
  properties: Map<string, string[]>;
}

/** Text on one line: entities decoded, whitespace (non-breaking spaces too) collapsed. */
export const oneLine = (text: string): string => decodeEntities(text).replace(/\s+/g, " ").trim();

/** The first meta tag's content under a key; "" when it is missing or empty. */
export const firstMeta = (metas: Map<string, string[]>, key: string): string => metas.get(key)?.[0] ?? "";

/** Is any key in this family there ("og:", "twitter:")? */
export function hasMetaPrefix(metas: Map<string, string[]>, prefix: string): boolean {
  for (const key of metas.keys()) if (key.startsWith(prefix)) return true;
  return false;
}

const HEADING = /^h[1-6]$/;

/**
 * Collects a page's facts from the tokens of one scan, for a reader that walks the page anyway.
 * `see` every token in order; `page` is complete after the last.
 */
export function pageReader(html: string): { page: PageFacts; see: (token: HtmlToken) => void } {
  const page: PageFacts = {
    title: "",
    lang: "",
    charset: null,
    canonical: "",
    hreflang: [],
    icon: "",
    h1: [],
    h2: [],
    h3: [],
    names: new Map(),
    properties: new Map(),
  };
  const found = { title: false, lang: false, charset: false, contentType: false, canonical: false };
  /** The title's content starts here: set by its opening tag, until the first title is read. */
  let titleAt = -1;
  let heading: { name: string; text: string[] } | null = null;

  // Any heading tag ends the heading before it, as in a browser. One that nothing ends is dropped:
  // its text would be the rest of the page.
  const endHeading = () => {
    if (!heading) return;
    const { name, text } = heading;
    const line = oneLine(text.join(" "));
    if (line && (name === "h1" || name === "h2" || name === "h3")) page[name].push(line);
    heading = null;
  };

  const meta = (tag: HtmlOpenTag) => {
    const content = (attr(tag, "content") ?? "").trim();
    for (const [key, metas] of [["name", page.names], ["property", page.properties]] as const) {
      const name = attr(tag, key)?.toLowerCase();
      if (!name) continue;
      const seen = metas.get(name);
      if (seen) seen.push(content);
      else metas.set(name, [content]);
    }

    const charset = attr(tag, "charset");
    if (charset !== null && !found.charset) {
      found.charset = true;
      page.charset = charset.trim() || null;
    } else if (!found.charset && !found.contentType && attr(tag, "http-equiv")?.toLowerCase().includes("content-type")) {
      found.contentType = true;
      const at = content.toLowerCase().lastIndexOf("charset=");
      if (at >= 0) page.charset = content.slice(at + "charset=".length).trim() || null;
    }
  };

  const link = (tag: HtmlOpenTag) => {
    const rel = attr(tag, "rel");
    if (!rel) return;
    const href = attr(tag, "href") ?? "";
    if (!found.canonical && hasWord(rel, "canonical")) {
      found.canonical = true;
      page.canonical = href.trim();
    }
    const lang = attr(tag, "hreflang");
    if (lang && hasWord(rel, "alternate")) page.hreflang.push({ lang, href });
    if (!page.icon && rel.toLowerCase().includes("icon")) page.icon = href.trim();
  };

  const see = (token: HtmlToken) => {
    if (token.type === "text") heading?.text.push(html.slice(token.start, token.end));
    else if (token.type === "open") {
      if (HEADING.test(token.name)) {
        endHeading();
        heading = { name: token.name, text: [] };
      } else if (token.name === "meta") meta(token);
      else if (token.name === "link") link(token);
      else if (token.name === "title" && !found.title) titleAt = token.end;
      else if (token.name === "html" && !found.lang) {
        // A second <html> only adds what the first one lacks.
        const lang = attr(token, "lang");
        if (lang !== null) {
          found.lang = true;
          page.lang = lang.trim();
        }
      }
    } else if (token.type === "close") {
      if (HEADING.test(token.name)) endHeading();
      else if (token.name === "title" && titleAt >= 0 && !found.title) {
        found.title = true;
        page.title = oneLine(html.slice(titleAt, token.start));
      }
    }
  };
  return { page, see };
}

export function readPage(html: string): PageFacts {
  const reader = pageReader(html);
  for (const token of scanHtml(html)) reader.see(token);
  return reader.page;
}

/** The text on the page, on one line: no tags, comments, scripts or styles; entities decoded. */
export function visibleText(html: string): string {
  const parts: string[] = [];
  for (const token of scanHtml(html)) if (token.type === "text") parts.push(html.slice(token.start, token.end));
  return oneLine(parts.join(" "));
}

/** Elements that hold no content, so nothing closes them. */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** What a page's main text leaves out (with scripts and styles, which scanHtml never gives as text)… */
const CHROME = new Set(["nav", "footer", "aside", "noscript", "svg", "template", "title"]);
/** …and the same parts marked up with a role instead of a tag. */
const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search"]);
/** Where an open element puts the text inside it. */
const IN_CHROME = 1;
const IN_MAIN = 2;
const IN_ARTICLE = 4;

/**
 * The first `max` words of what the page is about, without its menus, sidebars and footers: the text
 * in its <main> (or role="main"), else in its <article>s, else in the rest of the page. "" when there
 * is none. A <header> stays: an article's H1 is often inside one.
 *
 * crawler/extract.py main_text() is this same rule for the crawl4ai crawl. Change them together
 * (lib/llms/__tests__/excerpt.test.ts runs both on the same pages).
 */
export function mainText(html: string, max: number): string {
  const body: string[] = [];
  const article: string[] = [];
  const main: string[] = [];
  // The elements open around the current token. The counts say whether an end tag has anything to
  // close without looking through them all, however deep a hostile page nests.
  const names: string[] = [];
  const kinds: number[] = [];
  const openByName = new Map<string, number>();
  const depth = { chrome: 0, main: 0, article: 0 };
  const shift = (kind: number, by: number) => {
    if (kind & IN_CHROME) depth.chrome += by;
    if (kind & IN_MAIN) depth.main += by;
    if (kind & IN_ARTICLE) depth.article += by;
  };

  for (const token of scanHtml(html)) {
    if (token.type === "text") {
      if (depth.chrome) continue;
      const short = [body, ...(depth.article ? [article] : []), ...(depth.main ? [main] : [])].filter((list) => list.length < max);
      if (!short.length) continue;
      const line = oneLine(html.slice(token.start, token.end));
      if (!line) continue;
      const words = line.split(" ", max);
      for (const list of short) list.push(...words.slice(0, max - list.length));
      if (main.length >= max) break;
    } else if (token.type === "open") {
      const { name } = token;
      if (token.empty || VOID.has(name)) continue;
      const role = token.attrs.has("role") ? (attr(token, "role") ?? "").trim().toLowerCase() : "";
      const kind =
        (CHROME.has(name) || CHROME_ROLES.has(role) ? IN_CHROME : 0) |
        (name === "main" || role === "main" ? IN_MAIN : 0) |
        (name === "article" ? IN_ARTICLE : 0);
      names.push(name);
      kinds.push(kind);
      openByName.set(name, (openByName.get(name) ?? 0) + 1);
      shift(kind, 1);
    } else if (token.type === "close" && openByName.get(token.name)) {
      // It closes whatever was left open inside it too; an end tag with nothing to close is ignored.
      for (let name = ""; name !== token.name; ) {
        name = names.pop()!;
        openByName.set(name, openByName.get(name)! - 1);
        shift(kinds.pop()!, -1);
      }
    }
  }
  return (main.length ? main : article.length ? article : body).join(" ");
}

/** How many words one line of text has (oneLine, visibleText). */
export const countWords = (line: string): number => (line ? line.split(" ").length : 0);

/** Its first `max` words. */
export const firstWords = (line: string, max: number): string => line.split(" ", max).join(" ");
