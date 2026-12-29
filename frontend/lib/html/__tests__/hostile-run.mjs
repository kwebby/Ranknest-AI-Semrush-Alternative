// Run by hostile.test.ts in a process of its own, so a reader that hangs is stopped and fails the
// test instead of hanging it. Reads pages built to be slow, each `argv[2]` MB, with everything that
// reads whole pages; prints one JSON line per page: { page, ms, heapMb }. `ms` is processor time, which
// other work on the computer hardly changes.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, fsCache: false, ...swapped(frontend) });
const { parsePage } = await jiti.import(path.join(frontend, "lib/audit/crawl.ts"));
const { extractLinks, extractTitleAndText } = await jiti.import(path.join(frontend, "lib/internal-links/crawl.ts"));
const { htmlToMarkdown } = await jiti.import(path.join(frontend, "lib/kb/fetch.ts"));
const { mainText, readPage, visibleText } = await jiti.import(path.join(frontend, "lib/html/page.ts"));
const { pageExcerpt } = await jiti.import(path.join(frontend, "lib/ai/web-search.ts"));
const { dropShareLinks, htmlToRichMarkdown } = await jiti.import(path.join(frontend, "lib/internal-links/article-markdown.ts"));

const bytes = Number(process.argv[2]) * 1024 * 1024;
const fill = (unit, before = "", after = "") => before + unit.repeat(Math.floor((bytes - before.length - after.length) / unit.length)) + after;

const pages = {
  "<meta, never closed": fill("<meta "),
  "half a description, over and over": fill('<meta name="description" '),
  "whole descriptions": fill('<meta name="description" content="x">'),
  "half an hreflang link": fill('<link rel="alternate" '),
  "half an hreflang link with a language": fill('<link rel="alternate" hreflang="en" '),
  "a quote that never closes": fill("x ", '<meta name="description" content="'),
  "alternating quotes": fill(`<meta name="description" content='a">`),
  "one tag, a million attributes": fill('a="1" ', "<meta ", ">"),
  "one tag, distinct attributes": "<meta " + Array.from({ length: Math.floor(bytes / 10) }, (_, i) => `a${i}=1`).join(" ") + ">",
  "only <": fill("<"),
  "only </": fill("</"),
  "only <!": fill("<!"),
  "only <!--": fill("<!--"),
  "dashes in an open comment": fill("-", "<!--"),
  "titles, never closed": fill("<title>"),
  "scripts, never closed": fill("<script>"),
  "a script full of comment marks": fill("<!--<script>", "<script>"),
  "near misses of </script>": fill("</scrip", "<script>"),
  "headings, never closed": fill("<h1>"),
  "links, never closed": fill('<a href="/x">'),
  "links and text": fill('<a href="/x">word '),
  "images": fill("<img src=a alt=b>"),
  "open landmarks": fill("<nav>"),
  "ampersands": fill("&"),
  "half entities": fill("&#x1F600"),
  "one endless entity": fill("1", "<p>&#"),
  "one endless number": fill("1", "<p>"),
  "one endless space": fill(" ", "<p>a", "b"),
  "spaces in a tag": fill(" ", "<meta name", '="description">'),
  "JSON-LD dates cut short": fill('"datePublished" : "'),
  "svg, never closed": fill("<svg><title/>"),
  "open tags, then end tags that close none of them": "<b>".repeat(bytes / 8) + "</i>".repeat(bytes / 8),
  "open tags, then all their end tags": "<b>".repeat(bytes / 8) + "</b>".repeat(bytes / 8),
  "roles and text": fill('<p role="x">word '),
  "half a script, over and over": fill("<script "),
  "styles, never closed": fill("<style>"),
  "every part a page's text leaves out, never closed": fill("<nav><header><footer><aside><form><noscript><svg>"),
  "articles and mains, never closed": fill("<article><main>"),
  "list items, never closed": fill("<li>"),
  "half a list item": fill("<li "),
  "list items inside one that never closes": fill("<li><h2>x</h2>"),
  "only <>": fill("<>"),
  "emphasis, never closed": fill("<strong><b><em><i>"),
  "half of some emphasis": fill("<b "),
  "emphasis and the wrong end tags": fill("<b></strong>"),
  "only [": fill("["),
  "link text that never ends": fill("[a"),
  "half a Markdown link": fill("[a]("),
  "half a Markdown link with a long address": fill("a", "[a]("),
  "Markdown links with no address": fill("[a]( ", "", ")"),
  "a share label and odd spaces": fill("\u00a0", "share", "x"),
};
/** AI chat's web search reads only this much of a page. */
const SEARCH_BYTES = 1024 * 1024;

for (const [page, html] of Object.entries(pages)) {
  const start = process.cpuUsage();
  parsePage("https://x.test/page", 200, new Headers(), html, 0, false, 0, "x.test");
  extractLinks("https://x.test/page", html);
  readPage(html);
  visibleText(html);
  mainText(html, 400);
  htmlToMarkdown(html);
  extractTitleAndText(html);
  pageExcerpt(html.slice(0, SEARCH_BYTES));
  dropShareLinks(htmlToRichMarkdown(html, "https://x.test/page"));
  const { user, system } = process.cpuUsage(start);
  console.log(JSON.stringify({ page, ms: Math.round((user + system) / 1000), heapMb: Math.round(process.memoryUsage().heapUsed / 1048576) }));
}
