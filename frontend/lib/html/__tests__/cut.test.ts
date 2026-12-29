// The helpers that turn a page into text (../cut) must give exactly what their regexes gave, because
// the Knowledge Base tells from that text whether a page has changed. If it looked changed, the page
// would be embedded again, which can cost money. So the regexes are kept here, as the app had them,
// and compared on made-up text: every short mix of awkward pieces, and thousands of longer random
// ones (the same ones every run). hostile.test.ts checks that the helpers are quick.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { firstBlock, firstElement, markdownLinks, replaceBlocks, replaceElements, replaceMarkdownLinks, replaceTags } from "../cut";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-cut-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
after(() => rmSync(scratch, { recursive: true, force: true }));

const { htmlToMarkdown } = await import("../../kb/fetch");
const { extractTitleAndText } = await import("../../internal-links/crawl");

/* ── the regexes, as the app had them ── */

function oldStripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function oldMarkdown(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(nav|footer|aside|noscript)\b[\s\S]*?<\/\1>/gi, " ");
  const body = (stripped.match(/<(?:main|article)\b[\s\S]*?<\/(?:main|article)>/i)?.[0] ?? stripped)
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_m, inner: string) => `\n\n# ${oldStripTags(inner)}\n`)
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_m, inner: string) => `\n\n## ${oldStripTags(inner)}\n`)
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_m, inner: string) => `\n\n### ${oldStripTags(inner)}\n`)
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, (_m, inner: string) => `\n\n#### ${oldStripTags(inner)}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n- ${oldStripTags(inner)}`)
    .replace(/<\/(p|div|section|article|tr|h[1-6])>/gi, "\n\n");
  return oldStripTags(body);
}
const oldDecode = (text: string): string =>
  text.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
function oldTitleAndText(html: string): { title: string; text: string } {
  const title = oldDecode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim());
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(nav|header|footer|aside|form|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ");
  const body = stripped.match(/<(?:main|article)\b[\s\S]*?<\/(?:main|article)>/i)?.[0] ?? stripped;
  return { title, text: oldDecode(body.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() };
}

/* ── the pages ── */

const EMPHASIS = ["<", ">", "</", "a", " ", "$&", "ſ", "<b", "<b>", "<B x>", "<b ", "<br>", "<b-c>", "</b>", "</B>", "</b >", "<strong", "<strong>", "<strongly>", "</strong>", "</ſtrong>", "<em x>", "</EM>", "<i>", "</i>", "<img>"];
const MARKDOWN = ["[", "]", "(", ")", "](", "![", "!", "a", " ", "\n", "\t", "\u00a0", "$1", "- ", "**", "·", "share", "Share this post", " on", ":", "copy link", "https://twitter.com/share?u=1", "[x](https://twitter.com/share?u=1)", '[y](https://a.test/ "t")', "[z]()", "[w]( v)", "![p](q r)"];

/** Each helper, the regex it must match, and the pieces to try them on (PIECES if not given). */
const PAIRS: [string, (html: string) => unknown, (html: string) => unknown, string[]?][] = [
  ["replaceTags", (h) => replaceTags(h, " "), (h) => h.replace(/<[^>]+>/g, " ")],
  ["replaceBlocks", (h) => replaceBlocks(h, ["nav", "aside"], " "), (h) => h.replace(/<(nav|aside)\b[\s\S]*?<\/\1>/gi, " ")],
  ["replaceBlocks, the name not ending there", (h) => replaceBlocks(h, ["script"], " ", { wordEnd: false }), (h) => h.replace(/<script[\s\S]*?<\/script>/gi, " ")],
  ["firstBlock", (h) => firstBlock(h, ["main", "article"]), (h) => h.match(/<(?:main|article)\b[\s\S]*?<\/(?:main|article)>/i)?.[0] ?? null],
  ["replaceElements", (h) => replaceElements(h, "li", (inner) => `[${inner}]`), (h) => h.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `[${inner}]`)],
  ["firstElement", (h) => firstElement(h, "title"), (h) => h.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""],
  [
    "replaceElements, several names that have to end there",
    (h) => replaceElements(h, ["strong", "b"], (inner) => `[${inner}]`, { wordEnd: true }),
    (h) => h.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _name, inner: string) => `[${inner}]`),
    EMPHASIS,
  ],
  ["replaceMarkdownLinks", (m) => replaceMarkdownLinks(m, "[", (words) => `<${words}>`), (m) => m.replace(/\[([^\]]*)\]\([^)]*\)/g, (_m, words: string) => `<${words}>`), MARKDOWN],
  ["replaceMarkdownLinks, images", (m) => replaceMarkdownLinks(m, "![", (words) => `<${words}>`), (m) => m.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, words: string) => `<${words}>`), MARKDOWN],
  [
    "markdownLinks, with an address",
    (m) => [...markdownLinks(m, { address: true })].map((link) => [link.start, link.end, link.words, link.target]),
    (m) => [...m.matchAll(/\[([^\]]*)\]\(([^)\s]+[^)]*)\)/g)].map((x) => [x.index, x.index + x[0].length, x[1], x[2]]),
    MARKDOWN,
  ],
];

const PIECES = [
  ...["<", ">", "<>", "</", "a", " ", "\n", "\n\n\n", "\t", "$&", "&amp;", "&lt;", "é", "ſ"],
  ...["<nav", "<nav>", "<NAV a='>'>", "<navy>", "</nav>", "</Nav>", "</nav >", "<aside>", "</aside>", "<footer>", "</footer>", "<header>", "</header>"],
  ...["<script", "<scripts>", "</script>", "</SCRIPT>", "<style>", "</style>", "<svg>", "</svg>", "<form>", "</form>"],
  ...["<main>", "</main>", "<mainly>", "<article x>", "</ARTICLE>", "<li", "<li>", "<link>", "</li>", "<LI class=a>", "</LI>"],
  ...["<title", "<title>", "</title>", "<h1>", "<h1 ", "</h1>", "<h2>", "</h2>", "<h3>", "</h3>", "<h4>", "</h4>", "</p>", "</div>"],
];

/** Random, but the same every run (mulberry32). */
function randomPages(count: number, longest: number, from = PIECES): string[] {
  let seed = 85;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * longest) }, () => from[Math.floor(random() * from.length)]).join(""));
}

const REAL_PAGE = `<!doctype html><html><head><title>Tom &amp; Jerry&#39;s
 boots</title><script>if (a < b) document.write("<nav>")</script><style>li > a {}</style></head><body>
<header><h1>Winter <em>boots</em></h1></header><nav><ul><li><a href="/">Home</a></li></ul></nav>
<main class="a"><h2 id=x>Why &quot;warm&quot;?</h2><p>They're warm &amp; dry.</p><ul><li>Wool<li>Down</li><li class="b"><b>Grip</b></li></ul>
<h3>Sizes</h3><table><tr><td>1 < 2</td></tr></table><h4></h4></main><aside>Offers</aside><footer>&nbsp;Footer</footer></body></html>`;

const firstDifference = (pages: Iterable<string>, now: (html: string) => unknown, before: (html: string) => unknown) => {
  for (const html of pages) assert.deepEqual(now(html), before(html), `for ${JSON.stringify(html)}`);
};

describe("each helper gives exactly what its regex gives", () => {
  for (const [name, now, before, pieces = PIECES] of PAIRS) {
    it(`${name}: every mix of up to three pieces`, () => {
      firstDifference(
        (function* () {
          for (const a of pieces) {
            yield a;
            for (const b of pieces) {
              yield a + b;
              for (const c of pieces) yield a + b + c;
            }
          }
        })(),
        now,
        before,
      );
    });
    it(`${name}: 20,000 longer random pages, and a real one`, () => firstDifference([...randomPages(20_000, 14, pieces), REAL_PAGE, ""], now, before));
  }
});

describe("the text of a page hasn't changed", () => {
  it("in the Knowledge Base, so no page looks changed", () => {
    firstDifference([...randomPages(20_000, 30), REAL_PAGE, ""], (h) => htmlToMarkdown(h).markdown, oldMarkdown);
    assert.match(htmlToMarkdown(REAL_PAGE).markdown, /^## Why "warm"\?[\s\S]*\n- Wool/);
  });

  it("in the internal-link map, title included", () => {
    firstDifference([...randomPages(20_000, 30), REAL_PAGE, ""], extractTitleAndText, oldTitleAndText);
    assert.equal(extractTitleAndText(REAL_PAGE).title, "Tom & Jerry's boots");
  });
});
