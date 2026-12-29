// A web page as the Markdown the article editor opens (POST /api/internal-links/article).
import { firstBlock, firstElement, markdownLinks, replaceBlocks, replaceElements, replaceMarkdownLinks, replaceTags } from "@/lib/html/cut";
import { attr, scanHtml, type HtmlOpenTag } from "@/lib/html/scan";

/** The typographic entities WordPress writes (&#8217; &rsquo; …), beside the basic five. */
const NAMED: Record<string, string> = {
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201D",
  ldquo: "\u201C",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  bull: "\u2022",
  raquo: "\u00BB",
  laquo: "\u00AB",
};
const codePoint = (n: number): string => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : "");

const dec = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex: string) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_m, num: string) => codePoint(Number(num)))
    .replace(/&([a-z]+);/gi, (m, name: string) => NAMED[name.toLowerCase()] ?? m)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');
const clean = (s: string) => dec(replaceTags(s, " ")).replace(/\s+/g, " ").trim();

/** The page's <title>, as text. */
export const pageTitle = (html: string): string => dec(firstElement(html, "title").replace(/\s+/g, " ").trim());

/**
 * The address an <img> shows. A lazy-loaded image keeps the real one in data-src, with nothing or a
 * placeholder (a data: URI) in src until the reader scrolls to it.
 */
function imageSrc(tag: HtmlOpenTag): string {
  const src = (attr(tag, "src") ?? "").trim();
  return src && !/^data:/i.test(src) ? src : (attr(tag, "data-src") ?? "").trim() || src;
}

/**
 * The HTML with its images and links already Markdown, read tag by tag (lib/html/scan): attributes
 * in any order, and an apostrophe in an alt text or an address doesn't end it. All other markup,
 * an <a> that links nowhere included, stays for the steps after this one.
 */
function inlineLinksAndImages(html: string, abs: (u: string) => string): string {
  const parts: string[] = [];
  let at = 0;
  // Everything in `parts` from `from` on is inside this link.
  let link: { href: string; from: number } | null = null;
  const endLink = () => {
    if (!link) return;
    const text = clean(parts.splice(link.from).join(""));
    if (text) parts.push(`[${text}](${abs(link.href)})`);
    link = null;
  };

  for (const token of scanHtml(html)) {
    if (token.type === "open" && token.name === "img") {
      const src = imageSrc(token);
      if (!src) continue;
      parts.push(html.slice(at, token.start), `\n\n![${clean(token.attrs.get("alt") ?? "")}](${abs(src)})\n\n`);
      at = token.end;
    } else if ((token.type === "open" || token.type === "close") && token.name === "a") {
      const raw = token.type === "open" ? (attr(token, "href") ?? "").trim() : "";
      const href = raw.startsWith("#") ? "" : raw;
      if (!link && !href) continue;
      parts.push(html.slice(at, token.start));
      at = token.end;
      endLink();
      if (href) link = { href, from: parts.length };
    }
  }
  // A link nothing closes is left as plain text: it would take the rest of the article with it.
  parts.push(html.slice(at));
  return parts.join("");
}

/**
 * Convert a blog's HTML into RICH markdown that BlockNote parses into real formatting:
 * headings (##), bullet lists (-), links [text](url) and HOTLINKED images ![alt](url)
 * with absolute URLs. Nav/header/footer/script/style are stripped; <main>/<article> preferred.
 * The page can come from any site, so its tags are read with lib/html/cut: a regex that looks for a
 * closing tag from every opening one was still running after 30 seconds on a hostile page.
 */
export function htmlToRichMarkdown(html: string, base: string): string {
  const abs = (u: string) => {
    try {
      return new URL(u, base).toString();
    } catch {
      return u;
    }
  };
  let stripped = replaceBlocks(html, ["script"], " ", { wordEnd: false });
  stripped = replaceBlocks(stripped, ["style"], " ", { wordEnd: false });
  stripped = replaceBlocks(stripped, ["nav", "header", "footer", "aside", "form", "noscript", "svg"], " ");

  // images → ![alt](abs), keeping the blog's own image URL (hotlinked); links → [text](abs)
  let md = inlineLinksAndImages(firstBlock(stripped, ["main", "article"]) ?? stripped, abs);
  for (const level of [1, 2, 3, 4]) md = replaceElements(md, `h${level}`, (t) => `\n\n${"#".repeat(level)} ${clean(t)}\n\n`);
  md = replaceElements(md, ["strong", "b"], (t) => `**${clean(t)}**`, { wordEnd: true });
  md = replaceElements(md, ["em", "i"], (t) => `*${clean(t)}*`, { wordEnd: true });
  md = replaceElements(md, "li", (t) => `\n- ${clean(t)}`)
    // block/line breaks
    .replace(/<\/(p|div|section|h[1-6]|ul|ol|tr|blockquote)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n");

  return dec(replaceTags(md, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Addresses of share buttons: a link to one is page chrome, never part of the article. */
const SHARE_URL =
  /^(?:https?:\/\/(?:www\.)?(?:(?:twitter|x)\.com\/(?:share|intent)|facebook\.com\/(?:sharer|share|dialog\/share)|linkedin\.com\/(?:share|shareArticle|sharing)|pinterest\.[a-z.]+\/pin\/create|reddit\.com\/submit|wa\.me\/|api\.whatsapp\.com\/send|(?:telegram|t)\.me\/share|mastodonshare\.com|tumblr\.com\/(?:share|widgets\/share)|buffer\.com\/add|getpocket\.com\/save|news\.ycombinator\.com\/submitlink)|mailto:\?)/i;
/**
 * A line that only labels the share buttons: "Share", "Share this post:", "Share on". For a trimmed
 * line: with another `\s*` at the end, "share" and 200,000 no-break spaces took over 30 seconds.
 */
const SHARE_LABEL = /^(?:[-*+]\s+)?share(?:\s+this(?:\s+(?:post|article|page|story))?)?(?:\s+(?:on|via))?\s*:?$/i;
/** A line that is a button's label, not the article's text: "Copy to clipboard", "Copy link", "Print". */
const UI_LABEL = /^\s*(?:copy(?:\s+(?:to\s+clipboard|link|url|code))?|copied!?|click\s+to\s+copy|print(?:\s+this(?:\s+(?:page|article|post))?)?)\s*$/i;
/** Emphasis markers left alone on a line once the words between them were stripped ("**"); "***" is a divider, kept. */
const ORPHAN_MARKS = /^\s*(?:\*{1,2}|_{1,2})\s*$/;

/**
 * Share buttons out of the article: a line whose every link is a share button ("[Share on X](https://
 * twitter.com/share?…)"), and the "Share this post" label beside them — and the other page chrome a
 * direct read leaves: a "Copy to clipboard" button's label, a lone "**" from emptied emphasis. They read as paragraphs with
 * links to the auto-linker and are copied back with the article otherwise.
 */
export function dropShareLinks(markdown: string): string {
  const kept = markdown.split("\n").filter((line) => {
    if (SHARE_LABEL.test(line.trim()) || UI_LABEL.test(line) || ORPHAN_MARKS.test(line)) return false;
    const links = [...markdownLinks(line, { address: true })].map((link) => link.target.split(/\s/, 1)[0]);
    if (!links.length || !links.every((u) => SHARE_URL.test(u))) return true;
    // Nothing but those links (and list markers or separators) on the line: drop it.
    return !!replaceMarkdownLinks(line, "[", () => "").replace(/[\s\-*+|·•,]/g, "");
  });
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
