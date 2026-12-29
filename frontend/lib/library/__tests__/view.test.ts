// The Library pages' pure helpers (components/library/format): which tab lists which kinds,
// the API URL a tab asks for, how an item is labelled, opened, downloaded and deleted, sizes
// and dates, and the preview readers that must survive whatever a producer wrote. No database,
// no network: `node lib/library/__tests__/run.mjs view`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const f = await import("../../../components/library/format");
type Item = import("../types").LibraryItem;

const base: Item = {
  key: "library:11111111-2222-4333-8444-555555555555",
  source: "library",
  id: "11111111-2222-4333-8444-555555555555",
  seq: 12,
  scope: "kelmio.example",
  property: "sc-domain:kelmio.example",
  kind: "pdf",
  title: "Kelmio audit",
  origin: "audit",
  sourceKind: "audit",
  sourceId: "h1",
  fileName: `${"a".repeat(64)}.pdf`,
  mime: "application/pdf",
  bytes: 95613,
  url: `/api/library/file?name=2026-10%2F${"a".repeat(64)}.pdf&id=11111111-2222-4333-8444-555555555555`,
  href: null,
  cover: null,
  preview: {},
  meta: {},
  status: "ready",
  pinned: false,
  createdAt: "2026-10-06T10:00:00.000Z",
  updatedAt: "2026-10-06T10:00:00.000Z",
};
const item = (over: Partial<Item>): Item => ({ ...base, ...over });

describe("tabs", () => {
  it("each tab is its own route, in tab order, with the kinds it asks the API for", () => {
    assert.deepEqual(
      f.LIBRARY_SECTIONS.map((s) => [s.key, s.href, s.kinds.join(","), s.sources.join(","), s.origins.join(",")]),
      [
        ["all", "/library", "", "", ""],
        ["docs", "/library/docs", "doc,md,html", "", ""],
        ["pdfs", "/library/pdfs", "pdf", "", ""],
        ["spreadsheets", "/library/spreadsheets", "csv,zip", "", ""],
        ["images", "/library/images", "image", "", ""],
        // The decks and the LinkedIn PDFs printed from them: whatever the carousel maker made.
        ["carousels", "/library/carousels", "image,pdf", "", "carousel"],
      ],
    );
  });

  it("files every kind under exactly one kind tab (All aside), and carousels under Carousels", () => {
    const kinds = ["pdf", "csv", "zip", "image", "doc", "md", "html"] as const;
    for (const kind of kinds) {
      const holders = f.LIBRARY_SECTIONS.filter((s) => s.key !== "all" && s.key !== "carousels" && s.kinds.includes(kind));
      assert.equal(holders.length, 1, kind);
      assert.equal(f.sectionForItem({ kind, source: "library" }).key, holders[0].key, kind);
    }
    assert.equal(f.sectionForItem({ kind: "image", source: "carousel" }).key, "carousels");
    assert.equal(f.sectionForItem({ kind: "image", source: "thumbnail" }).key, "images");
    assert.equal(f.sectionForItem({ kind: "doc", source: "flow" }).key, "docs");
  });

  it("an unknown key falls back to All", () => {
    assert.equal(f.sectionByKey("nope").key, "all");
  });

  it("builds the list URL from the tab, the search, the cursor and the property", () => {
    const pdfs = f.sectionByKey("pdfs");
    assert.equal(f.listUrl(f.sectionByKey("all")), "/api/library");
    assert.equal(f.listUrl(pdfs, { q: "  ", limit: 24 }), "/api/library?kind=pdf&limit=24");
    const url = new URL(
      f.listUrl(f.sectionByKey("carousels"), { q: " Kelmio & co ", cursor: "abc_-", siteUrl: "sc-domain:kelmio.example", limit: 24 }),
      "http://x",
    );
    assert.equal(url.pathname, "/api/library");
    assert.equal(url.searchParams.get("kind"), "image,pdf");
    assert.equal(url.searchParams.get("source"), null);
    assert.equal(url.searchParams.get("origin"), "carousel");
    assert.equal(url.searchParams.get("q"), "Kelmio & co");
    assert.equal(url.searchParams.get("cursor"), "abc_-");
    assert.equal(url.searchParams.get("siteUrl"), "sc-domain:kelmio.example");
    // The API reads 200 characters of a search; the page never sends more.
    assert.equal(new URL(f.listUrl(pdfs, { q: "x".repeat(500) }), "http://x").searchParams.get("q")?.length, 200);
  });

  it("tab links carry the search, encoded", () => {
    assert.equal(f.sectionHref(f.sectionByKey("pdfs"), ""), "/library/pdfs");
    assert.equal(f.sectionHref(f.sectionByKey("pdfs"), " q3 & a/b "), "/library/pdfs?q=q3%20%26%20a%2Fb");
  });

  it("item URLs encode the id and carry the property", () => {
    assert.equal(f.itemUrl("12"), "/api/library/12");
    assert.equal(f.itemUrl("12", "https://kelmio.example/"), "/api/library/12?siteUrl=https%3A%2F%2Fkelmio.example%2F");
    assert.equal(f.itemUrl("../x"), "/api/library/..%2Fx");
  });

  it("counts say what the tab holds, with + while pages are left", () => {
    const pdfs = f.sectionByKey("pdfs");
    assert.equal(f.countLabel(pdfs, 1, false), "1 PDF");
    assert.equal(f.countLabel(pdfs, 0, false), "0 PDFs");
    assert.equal(f.countLabel(pdfs, 24, true), "24+ PDFs");
    assert.equal(f.countLabel(f.sectionByKey("all"), 1, true), "1+ items");
    assert.equal(f.countLabel(f.sectionByKey("all"), 1200, false), "1,200 items");
  });
});

describe("labels", () => {
  it("names what it is — Canvas for a Flow, Slides for a carousel — never repeating the origin", () => {
    assert.equal(f.kindLabel(item({ kind: "pdf" })), "PDF");
    assert.equal(f.kindLabel(item({ kind: "md" })), "Markdown");
    assert.equal(f.kindLabel(item({ kind: "doc", source: "flow" })), "Canvas");
    assert.equal(f.kindLabel(item({ kind: "image", source: "carousel" })), "Slides");
    assert.equal(f.kindLabel(item({ kind: "image", source: "thumbnail" })), "Image");
    assert.equal(f.kindLabel(item({ kind: "image", source: "x-asset" })), "Image");
    for (const source of ["library", "carousel", "thumbnail", "flow", "x-asset"] as const) {
      for (const kind of ["pdf", "csv", "zip", "image", "doc", "md", "html"] as const) {
        const it = item({ source, kind, origin: source === "library" ? "audit" : "upload" });
        assert.notEqual(f.kindLabel(it).toLowerCase(), f.originLabel(it).toLowerCase(), `${source}/${kind}`);
      }
    }
  });

  it("names the origin: the source table first, then what made the file", () => {
    assert.equal(f.originLabel(item({ origin: "audit" })), "From a Site Audit");
    assert.equal(f.originLabel(item({ origin: "chat" })), "From AI chat");
    assert.equal(f.originLabel(item({ origin: "export" })), "Saved from a report");
    assert.equal(f.originLabel(item({ origin: "upload" })), "Uploaded");
    assert.equal(f.originLabel(item({ origin: "flow" })), "From AI Flow");
    assert.equal(f.originLabel(item({ source: "carousel", origin: "carousel" })), "Carousel");
    assert.equal(f.originLabel(item({ source: "flow", origin: "flow" })), "AI Flow");
    // X Master files come through as uploads; where they live is the useful word.
    assert.equal(f.originLabel(item({ source: "x-asset", origin: "upload" })), "X Master");
    assert.equal(f.originLabel(item({ origin: "something-new" as Item["origin"] })), "Uploaded");
  });

  it("says where the live views are managed, and nothing for registered files", () => {
    assert.equal(f.managedNote(item({})), null);
    for (const source of ["carousel", "thumbnail", "flow", "x-asset"] as const) assert.ok(f.managedNote(item({ source })));
  });

  it("shows a title without the characters that would make it read as something else", () => {
    // RLO before "gnp.exe" draws it as "exe.png"; the isolates and marks draw nothing.
    assert.equal(f.displayTitle("invoice\u202egnp.exe"), "invoicegnp.exe");
    assert.equal(f.displayTitle("\u2066Q4\u2069 \u202aplan\u202c\u200b \u200f\ufeffreport\u00ad"), "Q4 plan report");
    for (let c = 0x202a; c <= 0x202e; c++) assert.equal(f.displayTitle(`a${String.fromCharCode(c)}b`), "ab", c.toString(16));
    for (let c = 0x2066; c <= 0x2069; c++) assert.equal(f.displayTitle(`a${String.fromCharCode(c)}b`), "ab", c.toString(16));
    // Joiners are spelling, not tricks: a family emoji and a Persian half-space survive.
    assert.equal(f.displayTitle("Team 👨\u200d👩\u200d👧"), "Team 👨\u200d👩\u200d👧");
    assert.equal(f.displayTitle("می\u200cخواهم"), "می\u200cخواهم");
    assert.equal(f.displayTitle("\u202e\u200b"), "Untitled file");
    assert.equal(f.displayTitle(null), "Untitled file");
  });

  it("hands back the same item when its title is already clean, a copy when it is not", () => {
    const clean = item({});
    assert.equal(f.displayItem(clean), clean);
    const tricked = item({ title: "report\u202efdp.exe" });
    const shown = f.displayItem(tricked);
    assert.notEqual(shown, tricked);
    assert.equal(shown.title, "reportfdp.exe");
    assert.equal(tricked.title, "report\u202efdp.exe", "the original is not changed");
    assert.equal(shown.id, tricked.id);
  });

  it("upper-cases a stored extension for a glyph", () => {
    assert.equal(f.extLabel(`${"b".repeat(64)}.docx`), "DOCX");
    assert.equal(f.extLabel(null), "");
    assert.equal(f.extLabel("noext"), "");
  });
});

describe("actions", () => {
  it("opens registered files on their Library page — by #seq, by uuid while pending — and live views on their own page", () => {
    assert.deepEqual(f.openTarget(item({})), { type: "detail", href: "/library/item/12" });
    assert.deepEqual(f.openTarget(item({ seq: null })), { type: "detail", href: `/library/item/${base.id}` });
    assert.deepEqual(f.openTarget(item({ source: "carousel", href: "/ai/carousels/4", url: null })), {
      type: "page",
      href: "/ai/carousels/4",
    });
    assert.deepEqual(f.openTarget(item({ source: "flow", kind: "doc", href: "/flow/7", url: null })), { type: "page", href: "/flow/7" });
  });

  it("opens an X Master image as the file, and has nothing to open for its PDF", () => {
    const url = `/api/library/file?name=x%2F${"c".repeat(64)}.png`;
    assert.deepEqual(f.openTarget(item({ source: "x-asset", kind: "image", url })), { type: "file", href: url });
    assert.equal(f.openTarget(item({ source: "x-asset", kind: "pdf", url })), null);
  });

  it("never opens an href that is not an app path", () => {
    assert.equal(f.openTarget(item({ source: "flow", href: "https://evil.example/", url: null })), null);
    assert.equal(f.openTarget(item({ source: "flow", href: "javascript:alert(1)", url: null })), null);
    // Protocol-relative: one slash too many is another site, and so is a backslash after the first.
    assert.equal(f.openTarget(item({ source: "flow", href: "//evil.example/flow/7", url: null })), null);
    assert.equal(f.openTarget(item({ source: "carousel", href: "/\\evil.example/x", url: null })), null);
    assert.equal(f.openTarget(item({ source: "x-asset", kind: "image", href: null, url: "//evil.example/a.png" })), null);
    assert.equal(f.isAppPath("/flow/7"), true);
    assert.equal(f.isAppPath("/"), true);
    for (const bad of ["//x", "/\\x", "/\t/x", "/\n/x", "", "flow/7", null, undefined, 7]) assert.equal(f.isAppPath(bad), false, String(bad));
    assert.equal(f.openTarget(item({ source: "flow", href: "/\t/evil.example/x", url: null })), null);
  });

  it("downloads through the file route with download=1", () => {
    assert.equal(f.downloadHref(item({})), `${base.url}&download=1`);
    assert.equal(f.downloadHref(item({ url: "/api/x" })), "/api/x?download=1");
    assert.equal(f.downloadHref(item({ url: null })), null);
  });

  it("deletes registered files only", () => {
    assert.equal(f.canDelete(item({})), true);
    for (const source of ["carousel", "thumbnail", "flow", "x-asset"] as const) assert.equal(f.canDelete(item({ source })), false);
  });
});

describe("sizes", () => {
  it("formats bytes the way a file list reads", () => {
    const cases: [number | null | undefined, string][] = [
      [null, ""],
      [undefined, ""],
      [Number.NaN, ""],
      [-1, ""],
      [0, "0 B"],
      [812, "812 B"],
      [1023, "1023 B"],
      [1024, "1 KB"],
      [4300, "4.2 KB"],
      [10_188, "9.9 KB"],
      [10_200, "10 KB"],
      [95_613, "93 KB"],
      [1024 * 1024 - 1, "1024 KB"],
      [1024 * 1024, "1 MB"],
      [1.45 * 1024 * 1024, "1.5 MB"],
      [250 * 1024 * 1024, "250 MB"],
      [3 * 1024 ** 3, "3 GB"],
      [5 * 1024 ** 5, "5120 TB"],
    ];
    for (const [bytes, want] of cases) assert.equal(f.formatSize(bytes), want, String(bytes));
  });

  it("never prints 10.0", () => {
    assert.equal(f.formatSize(10_220), "10 KB");
    assert.equal(f.formatSize(9.97 * 1024 * 1024), "10 MB");
  });
});

describe("dates", () => {
  const now = new Date(2026, 9, 6, 14, 5, 0).getTime(); // 6 Oct 2026, 14:05 local
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("reads relative to now", () => {
    assert.equal(f.timeAgo(ago(10_000), now), "just now");
    assert.equal(f.timeAgo(ago(5 * MIN), now), "5 min ago");
    assert.equal(f.timeAgo(ago(59 * MIN), now), "59 min ago");
    assert.equal(f.timeAgo(ago(3 * HOUR), now), "3 hr ago");
    assert.equal(f.timeAgo(ago(DAY + HOUR), now), "yesterday");
    assert.equal(f.timeAgo(ago(4 * DAY), now), "4 days ago");
    assert.equal(f.timeAgo(ago(29 * DAY), now), "29 days ago");
  });

  it("past a month, shows the date — with the year only when it is another year", () => {
    assert.equal(f.timeAgo(new Date(2026, 7, 12, 9, 0).toISOString(), now), "12 Aug");
    assert.equal(f.timeAgo(new Date(2025, 11, 31, 23, 0).toISOString(), now), "31 Dec 2025");
  });

  it("a future date (a clock set wrong) is just now, and garbage is empty", () => {
    assert.equal(f.timeAgo(new Date(now + 3 * MIN).toISOString(), now), "just now");
    assert.equal(f.timeAgo("not a date", now), "");
    assert.equal(f.timeAgo(null, now), "");
    assert.equal(f.timeAgo("", now), "");
  });

  it("gives the absolute time for the title, in the local clock", () => {
    assert.equal(f.absoluteDate(new Date(2026, 9, 6, 9, 3).toISOString()), "6 Oct 2026, 09:03");
    assert.equal(f.absoluteDate("nope"), "");
    assert.equal(f.absoluteDate(undefined), "");
  });
});

describe("excerpts", () => {
  it("drops Markdown marks and keeps link text", () => {
    assert.equal(
      f.readableExcerpt("# Q4 content plan Three clusters. ## 1. Technical SEO **checklist** see [the audit](https://kelmio.example/a) and `code` > quoted"),
      "Q4 content plan Three clusters.\n\n1. Technical SEO checklist see the audit and code quoted",
    );
  });

  it("drops emphasis and code marks only where they wrap words", () => {
    assert.equal(f.readableExcerpt("Read **the whole guide** and __this part__ first"), "Read the whole guide and this part first");
    assert.equal(f.readableExcerpt("(**Note:** check it), **a**,**b**"), "(Note: check it), a,b");
    assert.equal(f.readableExcerpt("Run `npm test` or ``a`b`` now"), "Run npm test or a`b now");
    // Marks that are part of the text stay: a dunder, a property, a power, a lone tick or pair.
    assert.equal(f.readableExcerpt("Set window.__xss in __init__ and __main__.py"), "Set window.__xss in __init__ and __main__.py");
    assert.equal(f.readableExcerpt("2**10 is 1024, x**2 too"), "2**10 is 1024, x**2 too");
    assert.equal(f.readableExcerpt("don`t touch snake__case or ** alone"), "don`t touch snake__case or ** alone");
    assert.equal(f.readableExcerpt("Ends with an open **bold"), "Ends with an open **bold");
  });

  it("reads an excerpt full of marks in one quick pass", () => {
    for (const body of ["**".repeat(300), "__a ".repeat(150), "`".repeat(600), "**a ".repeat(150) + "b"]) {
      const t0 = Date.now();
      f.readableExcerpt(body);
      assert.ok(Date.now() - t0 < 200, `${body.slice(0, 8)}…: ${Date.now() - t0} ms`);
    }
  });

  it("puts back a blank line before each heading and a collapsed numbered list's lines", () => {
    // The seeded AI chat brief, as the store keeps it (whitespace collapsed).
    const brief =
      "# On-page brief: trail running shoes **Target keyword:** wide feet. Link to the [size guide](https://kelmio.example/size). " +
      "## Outline 1. Who wide-fit shoes are for 2. The five we tested 3. How to measure your foot at home";
    assert.equal(
      f.readableExcerpt(brief, "On-page brief: trail running shoes"),
      "Target keyword: wide feet. Link to the size guide.\n\nOutline\n1. Who wide-fit shoes are for\n2. The five we tested\n3. How to measure your foot at home",
    );
    // A list opening the text, and a second list after it.
    assert.equal(f.readableExcerpt("1. One 2. Two then 1) Again 2) More"), "1. One\n2. Two then\n1) Again\n2) More");
  });

  it("leaves numbers that are not a list on their line", () => {
    // One item is no list; a count that skips 1 is none either.
    assert.equal(f.readableExcerpt("We tested 1. Then we stopped."), "We tested 1. Then we stopped.");
    assert.equal(f.readableExcerpt("Scores rose 2. Then 3. Then 4. Done"), "Scores rose 2. Then 3. Then 4. Done");
    // A number that belongs to the word before it.
    assert.equal(f.readableExcerpt("Step 1. Crawl the site. Step 2. Fix the 404s."), "Step 1. Crawl the site. Step 2. Fix the 404s.");
    assert.equal(f.readableExcerpt("See page 1. and page 2. of the PDF"), "See page 1. and page 2. of the PDF");
    // Years and long numbers are not item numbers.
    assert.equal(f.readableExcerpt("Since 2025. In 2026. Up 12.5% now"), "Since 2025. In 2026. Up 12.5% now");
  });

  it("takes the title off the front, once or twice (an HTML <title> then its <h1>)", () => {
    const t = "On-page brief: trail running shoes";
    assert.equal(f.readableExcerpt(`Brief ${t} Target keyword: trail`, t), "Target keyword: trail");
    assert.equal(f.readableExcerpt(`${t} ${t} — Target`, t), "Target");
    assert.equal(f.readableExcerpt("# Q4 content plan Three clusters", "Q4 content plan"), "Three clusters");
  });

  it("leaves a title found later in the text alone, and never returns nothing", () => {
    const long = `${"x".repeat(60)} Q4 content plan`;
    assert.equal(f.readableExcerpt(long, "Q4 content plan"), long);
    assert.equal(f.readableExcerpt("Q4 content plan", "Q4 content plan"), "Q4 content plan");
    assert.equal(f.readableExcerpt("## ", null), "##");
    assert.equal(f.readableExcerpt("Short", "abc"), "Short");
  });

  it("shows URLs in a tile cell without their scheme", () => {
    assert.equal(f.compactCell("https://www.kelmio.example/blog/a"), "kelmio.example/blog/a");
    assert.equal(f.compactCell("http://kelmio.example/"), "kelmio.example/");
    assert.equal(f.compactCell("Indexable"), "Indexable");
    assert.equal(f.compactCell("see https://kelmio.example"), "see https://kelmio.example");
  });
});

describe("previews", () => {
  it("reads a CSV preview, padding short rows and dropping junk", () => {
    const t = f.tablePreview({
      headers: ["URL", "Status", null, 5],
      rows: [["https://kelmio.example/", 200], "not a row", ["https://kelmio.example/a", 404, "x", "y", "extra"], [{ o: 1 }, true]],
      rowCount: 1240,
      columnCount: 15,
    });
    assert.ok(t);
    assert.deepEqual(t.headers, ["URL", "Status", "", "5"]);
    assert.deepEqual(t.rows, [
      ["https://kelmio.example/", "200", "", ""],
      ["https://kelmio.example/a", "404", "x", "y"],
      ["", "true", "", ""],
    ]);
    assert.equal(t.rowCount, 1240);
    assert.equal(t.columnCount, 15);
    assert.equal(f.tableSize(t), "1,240 rows · 15 columns");
    assert.equal(f.tableSize({ rowCount: 1, columnCount: 1 }), "1 row · 1 column");
  });

  it("falls back to what the preview holds when the counts are missing or wrong", () => {
    const t = f.tablePreview({ headers: ["A", "B"], rows: [["1", "2"]], rowCount: "lots", columnCount: 1 });
    assert.equal(t?.rowCount, 1);
    assert.equal(t?.columnCount, 2);
  });

  it("is no table without headers (a truncated preview, a ZIP with no sample)", () => {
    assert.equal(f.tablePreview({ truncated: true, rowCount: 10 }), null);
    assert.equal(f.tablePreview({ headers: [] }), null);
    assert.equal(f.tablePreview(null), null);
  });

  it("crops an image to the tile unless that would cut its edges off", () => {
    assert.deepEqual(f.imageFit(1080, 1350), { fit: "cover", top: false }); // a 4:5 slide
    assert.deepEqual(f.imageFit(1200, 900), { fit: "cover", top: false });
    assert.deepEqual(f.imageFit(1000, 700), { fit: "cover", top: false }); // a little wider than 4:3 loses little
    assert.deepEqual(f.imageFit(900, 600), { fit: "contain", top: false }); // a 3:2 screenshot would lose its left edge
    assert.deepEqual(f.imageFit(1280, 720), { fit: "contain", top: false }); // a 16:9 thumbnail
    assert.deepEqual(f.imageFit(1440, 6000), { fit: "cover", top: true }); // a full-page capture
    assert.deepEqual(f.imageFit(0, 0), { fit: "cover", top: false });
    assert.deepEqual(f.imageFit(Number.NaN, 10), { fit: "cover", top: false });
  });

  it("reads what a CSV pack holds, and says it in words", () => {
    assert.deepEqual(f.packOf({ file: "issues.csv", files: ["issues.csv", "pages.csv", "issues.csv", "", 7, "x".repeat(300)] }), {
      file: "issues.csv",
      files: ["issues.csv", "pages.csv"],
    });
    assert.deepEqual(f.packOf({ files: ["a.csv"] }), { file: null, files: ["a.csv"] });
    assert.equal(f.packOf({ headers: ["A"] }), null);
    assert.equal(f.packOf({ file: "  ", files: "issues.csv" }), null);
    assert.equal(f.packOf(null), null);
    assert.equal(f.packLabel(["issues.csv", "pages.csv"]), "2 CSV files");
    assert.equal(f.packLabel(["issues.csv"]), "1 CSV file");
    assert.equal(f.packLabel(["issues.csv", "readme.txt"]), "2 files");
    assert.equal(f.packLabel([]), "0 files");
  });

  it("reads PDF pages, excerpts and image collections defensively", () => {
    assert.equal(f.pdfPages({ pages: 4 }), 4);
    assert.equal(f.pdfPages({ pages: 0 }), null);
    assert.equal(f.pdfPages({ pages: "4" }), null);
    assert.equal(f.pagesLabel(1), "1 page");
    assert.equal(f.pagesLabel(12), "12 pages");
    assert.equal(f.excerptOf({ excerpt: "  Hello  " }), "Hello");
    assert.equal(f.excerptOf({ excerpt: "   " }), null);
    assert.equal(f.excerptOf({}), null);
    const c = f.collectionOf({
      images: ["/api/carousels/img?name=a.png", "data:image/png;base64,xx", 3, "https://x/y.png", "//x/y.png", "/\\x/y.png"],
      count: 8,
    });
    assert.deepEqual(c, { images: ["/api/carousels/img?name=a.png"], count: 8 });
    assert.equal(f.collectionOf({ images: [] }), null);
    assert.equal(f.collectionLabel({ source: "carousel" }, 8), "8 slides");
    assert.equal(f.collectionLabel({ source: "thumbnail" }, 1), "1 variant");
  });
});
