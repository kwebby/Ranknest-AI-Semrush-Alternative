// Text an AI or another website wrote is only ever text: it makes no links, pictures or markup, and it
// never makes the app fetch an icon. Addresses an AI chose only show icons the app already has. No page
// loads anything from another site, and no link can run code.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Fiber, Page } from "@/components/aivis/__tests__/pageRunner";
import { MARKUP, NAMED, unknown } from "./server";
import { ADDRESSES, open } from "./pages";

/** Every icon on the page: its site, and whether the app may fetch it ("any") or not ("saved"). */
const icons = (page: Page) =>
  page.all().filter((f) => f.props["data-site-icon"]).map((f) => ({ mode: String(f.props["data-site-icon"]), src: String(page.all(f).find((c) => c.type === "img")?.props.src ?? "") }));

function check(page: Page, what: string): { named: number; any: number } {
  const found = { named: 0, any: 0 };
  for (const icon of icons(page)) {
    assert.ok(icon.src === "" || icon.src.startsWith("/api/site-icon?d="), `${what}: ${icon.src}`);
    assert.ok(!icon.src.includes("evil.shop") || icon.mode === "saved", `${what}: a link's address inside text`);
    if (!icon.src.includes(encodeURIComponent(NAMED))) {
      if (icon.mode === "any") found.any += 1;
      continue;
    }
    found.named += 1;
    assert.equal(icon.mode, "saved", `${what}: the app would contact a site that only text named`);
    assert.match(icon.src, /&cached=1/, what);
  }
  for (const f of page.all() as Fiber[]) {
    assert.ok(!["iframe", "object", "embed", "script", "style"].includes(String(f.type)), `${what}: <${String(f.type)}>`);
    assert.equal(f.props.dangerouslySetInnerHTML, undefined, what);
    if (f.type === "img") assert.match(String(f.props.src), /^\/(brand-icons|api\/site-icon)/, what);
    if (f.type !== "a") continue;
    const href = String(f.props.href);
    if (f.props.href !== undefined) assert.match(href, /^(\/|https?:\/\/)/, `${what}: ${page.name(f)}`);
    assert.ok(!href.includes("evil.shop"), `${what}: a link made from text`);
    if (f.props.target === "_blank") assert.match(String(f.props.rel), /noopener|noreferrer/, `${what}: ${page.name(f)}`);
  }
  return found;
}

/** Where text from an AI or another website shows as it was written, markup and all. */
const asText = (page: Page) => page.text().split("<img src=x onerror=alert(1)> [a link](https://evil.shop)").length - 1;

/** The same in an answer, where the app takes a link's address out and leaves its words. */
const inAnswers = (page: Page) => page.text().split("<img src=x onerror=alert(1)> a link ").length - 1;

describe("text from elsewhere", () => {
  it("never fetches an icon, on any page or in any view", async () => {
    let named = 0;
    let any = 0;
    for (const at of ADDRESSES)
      for (const state of [{}, { compared: "earlier" }, { narrow: true }] as const) {
        const found = check(await open(at, state), `${at} ${JSON.stringify(state)}`);
        named += found.named;
        any += found.any;
      }
    assert.ok(named > 100, `only ${named} named sites were found, so this checked too little`);
    assert.ok(any > 100, `cited pages and your own still get their icons (${any})`);
    assert.deepEqual(unknown, []);
  });

  it("is plain text in the comparison and its report", async () => {
    for (const compared of ["report", "earlier"] as const) {
      const page = await open("/grounding/compare?keyword=tents", { compared });
      // Two passages with their headings (the selected one again in the details panel), two authors (and
      // the selected one again), and eight parts of the report.
      assert.ok(asText(page) >= 14, `${asText(page)}`);
      check(page, compared);
    }
  });

  it("is plain text in an answer, its sources and its details", async () => {
    let page = await open("/keyword?q=tents");
    assert.ok(asText(page) >= 3, "its sources' titles");
    const before = inAnswers(page);
    assert.equal(before, 3, "the three real answers");
    for (const name of [/^ChatGPT$/, /^Gemini$/]) {
      await page.press(page.button(name));
      assert.equal(inAnswers(page), before + 1, "the details panel has it too, as text");
      check(page, `${name}`);
    }
    for (const at of ["/keyword?q=tents&view=board", "/keyword?q=tents&view=map"]) {
      page = await open(at);
      await page.press(page.button(/^tent weight comparison/));
      assert.ok(page.text().includes(`A passage. ${MARKUP}`), at);
      check(page, at);
    }
  });

  it("is plain text in the grounding details, and links only go to web pages", async () => {
    const page = await open("/grounding");
    await page.press(page.button("Open details"));
    assert.ok(page.all().some((f) => f.props["aria-label"] === "Grounding details" && f.props.role === "dialog"));
    assert.ok(asText(page) >= 3, `${asText(page)}`);
    // The excerpt has no Markdown left in it, and nothing in it is more than text.
    const excerpt = page.all().find((f) => f.type === "blockquote")!;
    assert.equal(page.text(excerpt), `<img src=x onerror=alert(1)> a link ${NAMED}`);
    // Its one picture is the app's own icon for the site it names, and only one the app already has.
    const pictures = page.all(excerpt).filter((f) => f.type === "img").map((f) => String(f.props.src));
    assert.equal(pictures.length, 1);
    assert.match(pictures[0], /^\/api\/site-icon\?d=named-in-text\.shop&cached=1/);
    assert.deepEqual(page.all(excerpt).filter((f) => ["a", "button", "script"].includes(String(f.type)) || f.props.dangerouslySetInnerHTML).map((f) => f.type), []);
    assert.ok(check(page, "the details").named > 3);
  });

  it("can't make a link that runs code", async () => {
    const page = await open("/keyword?q=tents");
    assert.ok(page.text().includes("Bad"), "the citation with the javascript: address is listed");
    assert.ok(!page.all().some((f) => f.type === "a" && page.name(f).includes("Bad")), "but isn't a link");
  });
});

describe("an address an AI chose", () => {
  it("only shows an icon the app already has", async () => {
    for (const at of ["/opportunities", "/opportunities?view=board", "/opportunities?view=map"]) {
      const page = await open(at);
      await page.press(page.button(/^Add a weight table/));
      assert.ok(page.text().includes(`${NAMED}/made-up`), at);
      assert.ok(check(page, at).named >= 3, at);
    }
  });
});
