// The text llms-full.txt gets for each page (lib/llms/crawl), by both paths: pages read here, and
// pages the crawl4ai crawler read. The crawler used to send no text at all, so with it on
// llms-full.txt held little but descriptions.
//
// The same made-up pages go through both, and each must give the one excerpt written here. The site
// and the crawler are local servers. These always run, with the crawler's answer written here too.
//
// The last tests check that the crawler's real extract_snapshot() (crawler/extract.py, parsing only:
// no crawler, browser or network) gives those answers. They need a python3 that has BeautifulSoup and
// lxml. Without them these tests are skipped, and both the skip and the log say the Python half
// wasn't checked. Even then, one test still compares the lists in the two files, by reading them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-llms-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["CRAWL_SERVICE_URL", "CRAWL_SERVICE_TOKEN"]) delete process.env[key];

const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const { startRemoteCrawl } = await import("../../audit/crawl");
const { mainText } = await import("../../html/page");
const { buildLlmsDoc } = await import("../build");
const { collectPages } = await import("../crawl");
const { buildLlmsFullTxt, buildLlmsTxt } = await import("../text");
type PageMeta = import("../types").PageMeta;

const MENU = `<header><a href="/">Logo</a><nav><a href="/boots">Menu boots</a><a href="/coats">Menu coats</a></nav></header>`;
const FOOTER = `<footer><p>Footer address</p><a href="/privacy">Privacy</a></footer>`;
const doc = (body: string, title = "Boots") => `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="The year's best boots."></head><body>${body}</body></html>`;
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `word${i + 1}`).join(" ");

/** name → [body, the excerpt both paths must give]. */
const PAGES: Record<string, [string, string]> = {
  "main only, without the menu and footer": [`${MENU}<main><h1>Winter boots</h1><p>Warm and dry.</p></main>${FOOTER}`, "Winter boots Warm and dry."],
  "a menu, sidebar and footer inside main": [`<main><nav>Breadcrumbs</nav><h1>Boots</h1><aside>Related</aside><p>Warm.</p><footer>Tags</footer></main>`, "Boots Warm."],
  "an article's header, with its heading, stays": [`${MENU}<article><header><h1>How to lace boots</h1><p>By Ana</p></header><p>Start low.</p></article>${FOOTER}`, "How to lace boots By Ana Start low."],
  "main before article": [`<article>Teaser</article><main><p>The page.</p></main>`, "The page."],
  "every article, when there is no main": [`<p>Welcome</p><article>First post.</article><article>Second post.</article>${FOOTER}`, "First post. Second post."],
  "an empty main is passed over": [`<main> &nbsp; </main><article>The post.</article>`, "The post."],
  "neither: the page, with its header but not its menu or footer": [`${MENU}<div><h1>Plain page</h1><p>Some text.</p></div>${FOOTER}`, "Logo Plain page Some text."],
  "parts marked by role": [
    `<div role="banner">Logo</div><div role="navigation"><div>Menu</div><div>More menu</div></div><div ROLE=" Search ">Find</div><p>Welcome.</p><div role="main"><div>The text.</div></div><div role=complementary>Side</div><div role='contentinfo'>Foot</div>`,
    "The text.",
  ],
  "parts marked by role, with no main": [
    `<div role="banner">Logo</div><div role="navigation"><div>Menu</div><div>More menu</div></div><div ROLE=" Search ">Find</div><div>The text.</div><div role=complementary>Side</div><div role='contentinfo'>Foot</div>`,
    "The text.",
  ],
  "entities, once; spaces and line breaks as one space": [
    `<main><p>Tom &amp; Jerry&#39;s\n\n   &quot;best&quot;&nbsp;boots &lt;5&gt; &euro;10</p><p>Write &amp;amp; for &amp;</p></main>`,
    `Tom & Jerry's "best" boots <5> €10 Write &amp; for &`,
  ],
  "words in separate tags are separate": [`<main>One<b>two</b>three<br>four<p>five</p>six</main>`, "One two three four five six"],
  "comments, scripts, styles, noscript and templates are not text": [
    `<main>Seen<!-- <p>comment > text</p> --><script>var s = "<p>script</p>";</script><style>p{}</style><noscript>Turn on JavaScript</noscript><template>Template</template><iframe src="/x">Frame</iframe> only.</main>`,
    "Seen only.",
  ],
  "icons are not text, and a self-closed one doesn't swallow what follows": [`<main><svg><title>Icon</title><path d="M0 0"/></svg>Boots<svg class="i"/><p>Warm.</p></main>`, "Boots Warm."],
  "a > or a quote in a tag doesn't end it": [`<nav title="a > b" data-x='"'>Menu</nav><main data-y="it's > that"><p>Text.</p></main>`, "Text."],
  "a menu left open ends with what holds it": [`<div><nav><a>Menu</a></div><p>Text after.</p>`, "Text after."],
  "exactly 400 words": [`<main><p>${numbered(400)}</p></main>`, numbered(400)],
  "no more than 400, across tags": [`${MENU}<main>${numbered(950).replace(/(word\d+ word\d+ word\d+) /g, "<p>$1</p>")}</main>${FOOTER}`, numbered(400)],
  "no more than 400 of a page with no main": [`<div>${numbered(401)}</div>`, numbered(400)],
  "a page that is all menu and footer has no text": [`${MENU.replace("Logo", "")}${FOOTER}`, ""],
  "a page a script has yet to fill has no text": [`<div id="root"></div><script>render()</script><noscript>Turn on JavaScript</noscript>`, ""],
  "an empty body has no text": [``, ""],
};
const names = Object.keys(PAGES);
const html = (name: string) => doc(PAGES[name][0]);

let site: Server;
let sidecar: Server;
let siteUrl = "";
let sidecarUrl = "";
/** What the stand-in crawler answers a finished crawl with, and the crawls it was asked for. */
let snapshots: Record<string, unknown>[] = [];
const asked: Record<string, unknown>[] = [];
const listen = (server: Server) =>
  new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

before(async () => {
  site = createServer((req, res) => {
    const i = Number(/^\/p(\d+)$/.exec(req.url ?? "")?.[1] ?? -1);
    const locs = req.url === "/sitemap.xml" ? names.map((_, n) => `/p${n}`) : req.url === "/gone.xml" ? ["/gone"] : null;
    res.writeHead(locs || names[i] ? 200 : 404, { "content-type": locs ? "application/xml" : "text/html; charset=utf-8" });
    res.end(locs ? `<urlset>${locs.map((loc) => `<url><loc>${siteUrl}${loc}</loc></url>`).join("")}</urlset>` : names[i] ? html(names[i]) : doc("<main>Not found</main>"));
  });
  sidecar = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (json: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (req.url === "/health") return send({ ok: true });
      if (req.method === "GET") return send({ status: "done", done: snapshots.length, total: snapshots.length, pages: snapshots });
      asked.push({ path: req.url, ...(JSON.parse(body) as object) });
      send({ job_id: "job1" });
    });
  });
  siteUrl = await listen(site);
  sidecarUrl = await listen(sidecar);
  setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
});
after(() => {
  delete process.env.CRAWL_SERVICE_URL;
  setPublicUrlTestHooks(null);
  for (const server of [site, sidecar]) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(scratch, { recursive: true, force: true });
});

const direct = async () => (await collectPages({ source: "sitemap", domain: "shop.test", sitemapUrl: `${siteUrl}/sitemap.xml`, maxPages: 100 })).metas;
async function crawled(pages: Record<string, unknown>[]): Promise<PageMeta[]> {
  snapshots = pages;
  process.env.CRAWL_SERVICE_URL = sidecarUrl;
  try {
    return (await collectPages({ source: "crawl", domain: "shop.test", maxPages: 100 })).metas;
  } finally {
    delete process.env.CRAWL_SERVICE_URL;
  }
}

/** crawler/extract.py's snapshot of every page, with and without its excerpt; null when python3 can't run it. */
const PYTHON = `
import json, sys
sys.path.insert(0, sys.argv[1])
try:
    import bs4, lxml
except ImportError as e:
    print(json.dumps({"missing": str(e)})); sys.exit()
from extract import extract_snapshot, EXCERPT_WORDS
def snap(url, html, **kw): return extract_snapshot(url, html, 200, {"content-type": "text/html"}, 0, False, 0, "127.0.0.1", **kw)
pages = json.load(sys.stdin)
print(json.dumps({"words": EXCERPT_WORDS, "with": [snap(u, h, with_excerpt=True) for u, h in pages], "plain": [snap(u, h) for u, h in pages]}))
`;
type Extracted = { words: number; with: Record<string, unknown>[]; plain: Record<string, unknown>[] };
const here = path.dirname(fileURLToPath(import.meta.url));
const crawler = path.resolve(here, "../../../../crawler");
function runExtract(): Extracted | string {
  const input = JSON.stringify(names.map((name, i) => [`${siteUrl}/p${i}`, html(name)]));
  // -B: no __pycache__ in the crawler's folder, which ships with the app.
  const run = spawnSync("python3", ["-B", "-c", PYTHON, crawler], { input, encoding: "utf8", timeout: 60_000 });
  if (run.error) return `python3 did not start: ${run.error.message}`;
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout) as Extracted & { missing?: string };
  return out.missing ?? out;
}

describe("pages read here", () => {
  it("every page gives its excerpt, its description and its whole word count", async () => {
    const metas = await direct();
    assert.equal(metas.length, names.length);
    names.forEach((name, i) => {
      assert.equal(metas[i].excerpt, PAGES[name][1], name);
      assert.equal(metas[i].description, "The year's best boots.", name);
    });
    // Menus count as words on the page, as before; only the excerpt leaves them out.
    assert.equal(metas[0].wordCount, "Boots Logo Menu boots Menu coats Winter boots Warm and dry. Footer address Privacy".split(" ").length);
  });

  it("an error page's text is not an excerpt", async () => {
    const { metas } = await collectPages({ source: "sitemap", domain: "shop.test", sitemapUrl: `${siteUrl}/gone.xml`, maxPages: 5 });
    assert.deepEqual(metas.map((m) => [m.status, m.title, m.excerpt]), [[404, "", ""]]);
  });
});

/** What llms-full.txt says about each page, whatever order they're in. */
const bodies = (metas: PageMeta[]) =>
  buildLlmsFullTxt(buildLlmsDoc({ domain: "shop.test", source: "crawl", metas, totalUrls: metas.length }))
    .split("---")
    .slice(1)
    .sort();

describe("pages the crawler read", () => {
  it("every page gives the same excerpt, and the same words go into llms-full.txt", async () => {
    const readHere = await direct();
    // What crawler/extract.py must send for these pages (the last tests check that it does).
    const readThere = await crawled(
      readHere.map((m, i) => ({ url: m.url, statusCode: 200, title: m.title, metaDescription: m.description, wordCount: m.wordCount, excerpt: PAGES[names[i]][1] })),
    );
    names.forEach((name, i) => {
      assert.equal(readThere[i].excerpt, PAGES[name][1], name);
      assert.ok(readThere[i].excerpt.split(" ").length <= 400, name);
    });
    assert.deepEqual(bodies(readThere), bodies(readHere));
  });

  it("is asked for the text by llms.txt alone, never by an audit", async () => {
    asked.length = 0;
    await crawled([]);
    assert.deepEqual([asked.length, asked[0].path, asked[0].excerpt], [1, "/audit/crawl", true]);
    process.env.CRAWL_SERVICE_URL = sidecarUrl;
    try {
      assert.equal(await startRemoteCrawl({ domain: "shop.test", seeds: [], maxPages: 5, config: {} }), "job1");
    } finally {
      delete process.env.CRAWL_SERVICE_URL;
    }
    assert.ok(asked[1] && !("excerpt" in asked[1]), "an audit asked for the text");
  });

  it("the two files leave out the same tags and roles, and keep as many words (read, not run)", () => {
    const python = readFileSync(path.join(crawler, "extract.py"), "utf8");
    const page = readFileSync(path.resolve(here, "../../html/page.ts"), "utf8");
    const scan = readFileSync(path.resolve(here, "../../html/scan.ts"), "utf8");
    const list = (source: string, start: string, end: string) => {
      const from = source.indexOf(start);
      assert.ok(from >= 0, `there's no ${start}`);
      const names = source.slice(from + start.length, source.indexOf(end, from)).match(/"([a-z]+)"/g) ?? [];
      assert.ok(names.length > 4, `${start} has names in it`);
      return names.map((name) => name.slice(1, -1)).sort();
    };
    // Scripts, styles and the rest of RAW are never text in TypeScript, so only Python has to name them.
    const left = [...list(page, "const CHROME = new Set([", "]"), ...list(scan, "const RAW = new Set([", "]")].sort();
    assert.deepEqual(left, list(python, "_CHROME_TAGS = {", "}"));
    assert.deepEqual(list(page, "const CHROME_ROLES = new Set([", "]"), list(python, "_CHROME_ROLES = {", "}"));
    assert.equal(/^EXCERPT_WORDS = (\d+)$/m.exec(python)?.[1], "400");
    assert.match(readFileSync(path.resolve(here, "../crawl.ts"), "utf8"), /^const EXCERPT_WORDS = 400;$/m);
  });
});

describe("the crawler's own crawler/extract.py (these need Python)", () => {
  /** The real answers. Without Python, the test is skipped, and both the skip and the log say what that means. */
  const extractOrSkip = (t: TestContext): Extracted | null => {
    const extracted = runExtract();
    if (typeof extracted !== "string") return extracted;
    const message = `PYTHON HALF NOT CHECKED (${extracted}). Only the TypeScript half ran, so nothing here shows that crawler/extract.py gives these excerpts.`;
    t.diagnostic(message);
    t.skip(message);
    return null;
  };

  it("gives every page the same excerpt, and the same words go into llms-full.txt", async (t) => {
    const extracted = extractOrSkip(t);
    if (!extracted) return;
    assert.equal(extracted.words, 400);
    const readHere = await direct();
    const readThere = await crawled(extracted.with);
    names.forEach((name, i) => {
      assert.equal(extracted.with[i].excerpt, PAGES[name][1], `${name}: extract.py`);
      assert.equal(readThere[i].excerpt, PAGES[name][1], name);
    });
    assert.deepEqual(bodies(readThere), bodies(readHere));
  });

  it("gives an audit's pages no excerpt", (t) => {
    const extracted = extractOrSkip(t);
    if (!extracted) return;
    for (const snapshot of extracted.plain) assert.ok(!("excerpt" in snapshot));
  });
});

describe("what the crawler sends", () => {
  const page = (fields: Record<string, unknown> = {}) => ({ url: "https://shop.test/a", statusCode: 200, title: "Boots", metaDescription: "The year's best boots.", wordCount: 900, ...fields });
  const excerptOf = async (fields: Record<string, unknown>) => (await crawled([page(fields)]))[0].excerpt;

  it("no text (an older crawler, or a page without any): none is made up", async () => {
    for (const fields of [{}, { excerpt: "" }, { excerpt: " \n " }, { excerpt: null }, { excerpt: 5 }, { excerpt: ["a"] }]) {
      assert.equal(await excerptOf(fields), "", JSON.stringify(fields));
    }
    const doc = buildLlmsDoc({ domain: "shop.test", source: "crawl", metas: await crawled([page()]), totalUrls: 1 });
    assert.match(buildLlmsFullTxt(doc), /Source: https:\/\/shop\.test\/a\n\nThe year's best boots\.\n$/);
  });

  it("is kept to 400 words on one line, and not decoded a second time", async () => {
    assert.equal(await excerptOf({ excerpt: numbered(5000) }), numbered(400));
    assert.equal(await excerptOf({ excerpt: "  Write &amp; for\n\n &  " }), "Write &amp; for &");
  });

  it("goes into llms-full.txt; llms.txt keeps the description, or takes the first sentence when there is none", async () => {
    const metas = await crawled([
      page({ url: "https://shop.test/", excerpt: "Winter boots. Warm and dry." }),
      page({ url: "https://shop.test/b", title: "Coats", metaDescription: "", excerpt: "Long coats. For rain." }),
    ]);
    const doc = buildLlmsDoc({ domain: "shop.test", source: "crawl", metas, totalUrls: 2 });
    const full = buildLlmsFullTxt(doc);
    assert.ok(full.includes("Winter boots. Warm and dry.") && full.includes("Long coats. For rain."), full);
    const short = buildLlmsTxt(doc);
    assert.match(short, /\(https:\/\/shop\.test\/\): The year's best boots\./);
    assert.match(short, /\(https:\/\/shop\.test\/b\): Long coats\./);
  });
});

describe("mainText", () => {
  it("takes as many words as it is asked for", () => {
    const page = html("main only, without the menu and footer");
    assert.equal(mainText(page, 3), "Winter boots Warm");
    assert.equal(mainText(page, 1), "Winter");
  });
});
