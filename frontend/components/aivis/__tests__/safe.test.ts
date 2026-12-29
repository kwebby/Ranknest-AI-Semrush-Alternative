// Icons never contact a site that only an AI's words, a keyword or a question names: those show an icon
// only if the app has it already. Also, no page loads anything from another site, or has a picture or
// frame whose address came from a result.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Fiber, Page } from "./pageRunner";
import { NAMED, unknown } from "./server";
import { ADDRESSES, open } from "./pages";

/** Every icon on the page: its site, and whether the app may fetch it ("any") or not ("saved"). */
const icons = (page: Page) =>
  page.all().filter((f) => f.props["data-site-icon"]).map((f) => ({ mode: String(f.props["data-site-icon"]), src: String(page.all(f).find((c) => c.type === "img")?.props.src ?? "") }));

function check(page: Page, what: string): number {
  let named = 0;
  for (const icon of icons(page)) {
    assert.ok(icon.src === "" || icon.src.startsWith("/api/site-icon?d="), `${what}: ${icon.src}`);
    if (!icon.src.includes(encodeURIComponent(NAMED))) continue;
    named += 1;
    assert.equal(icon.mode, "saved", `${what}: the app would contact a site that only a result named`);
    assert.match(icon.src, /&cached=1/, what);
  }
  for (const f of page.all() as Fiber[]) {
    assert.ok(!["iframe", "object", "embed", "script"].includes(String(f.type)), `${what}: <${String(f.type)}>`);
    assert.equal(f.props.dangerouslySetInnerHTML, undefined, what);
    if (f.type === "img") assert.match(String(f.props.src), /^\/(brand-icons|api\/site-icon)/, what);
    if (f.type === "a" && f.props.target === "_blank") assert.match(String(f.props.rel), /noopener|noreferrer/, `${what}: ${page.name(f)}`);
    if (f.type === "a") assert.match(String(f.props.href), /^(\/|https?:\/\/)/, `${what}: ${page.name(f)}`);
  }
  return named;
}

describe("sites named in text", () => {
  it("never have their icons fetched, on any page or in any view", async () => {
    let named = 0;
    for (const at of ADDRESSES) named += check(await open(at), at || "Overview");
    assert.ok(named > 20, `only ${named} were found, so this checked too little`);
    assert.deepEqual(unknown, []);
  });

  it("nor in the drawers", async () => {
    let page = await open("/results");
    await page.press(page.button(`${NAMED} reviews`, page.all().find((f) => f.type === "table")!));
    assert.ok(page.all().some((f) => f.props["aria-label"] === "Keyword details" && f.props.role === "dialog"));
    assert.ok(check(page, "a keyword's answers") > 4);

    page = await open("/mentions?tab=prompts");
    await page.press(page.button(/^Is named-in-text/));
    assert.ok(page.all().some((f) => f.props["aria-label"] === "Mention details"));
    assert.ok(check(page, "a mention") > 4);
  });
});
