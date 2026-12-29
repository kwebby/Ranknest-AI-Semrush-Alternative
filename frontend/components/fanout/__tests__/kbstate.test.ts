// The Knowledge Base on Opportunities. When the site's was built under another form of its property in
// Search Console (https://www. for sc-domain:), the page searches that one and says so. When there is none,
// it says so for this site, links to the Knowledge Base page open on this site's, and looks again when the
// user comes back to the window (after building it somewhere else), with no reload.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { API, HOME, OTHER_FORM, calls, world } from "./server";
import { open } from "./pages";

const reads = () => calls.filter((c) => c.method === "GET" && c.path === `${API}/opportunities`).length;

describe("the Knowledge Base on Opportunities", () => {
  it("says which one it searched when it was built under another form of the site", async () => {
    const page = await open("/opportunities", { kb: "other" });
    const text = page.text();
    assert.match(text, /Searched in the knowledge base of .*https:\/\/www\.example\.com\/ — 412 pages\. It was built under that form of this site in Search Console\./);
    assert.ok(text.includes(`Last searched`) && text.includes(`in 412 pages of ${OTHER_FORM}`), "the last search names it too");
    assert.ok(!text.includes("No Knowledge Base for"), "never the empty state");
    const mark = page.all().find((f) => f.props["data-kb-used"] !== undefined);
    assert.equal(mark?.props["data-kb-used"], OTHER_FORM);
  });

  it("says nothing more when it's the property's own", async () => {
    const page = await open("/opportunities");
    assert.ok(!page.text().includes("Searched in the knowledge base of"));
    assert.ok(!page.text().includes(" pages of "));
  });

  it("with none: names this site, links to building its own, and looks again when the user comes back", async () => {
    const page = await open("/opportunities", { kb: "none" });
    assert.ok(page.text().includes("No Knowledge Base for example.com yet"));
    assert.match(page.text(), /none has pages for .*sc-domain:example\.com yet, under this property or another form of it/);
    const link = page.all().find((f) => f.type === "a" && /^Build the Knowledge Base for example\.com$/.test(page.name(f)));
    assert.ok(link, "a link to build it");
    assert.equal(link.props.href, `/kb?kb=${encodeURIComponent(HOME)}`, "the Knowledge Base page opens on this site's");

    // Built in another window: coming back to this one shows it, with no reload and nothing to press.
    const before = reads();
    world.kb = "own";
    window.dispatchEvent({ type: "focus" } as Event);
    await page.settle();
    assert.equal(reads(), before + 1, "it asked again");
    assert.ok(!page.text().includes("No Knowledge Base for"), "the empty state is gone");
    assert.ok(page.text().includes("Search again"), "the steps show");
    // With a Knowledge Base it doesn't keep asking.
    window.dispatchEvent({ type: "visibilitychange" } as Event);
    await page.settle();
    assert.equal(reads(), before + 1);
  });
});
