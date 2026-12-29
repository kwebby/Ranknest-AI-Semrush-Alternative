// What people are told when a request is refused (refusal.ts) in Carousels and Thumb AI: the server's own
// sentence, with a link to where it's put right, and everything they typed kept. The replies are made up.
// llms.txt has its own tests (components/llms/__tests__/spend.test.ts).
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import type { EditorDoc } from "@/lib/carousels/useCarousels";
import { all, button, contexts, page, paid, part, press, restore, text } from "./harness";

const { fixFor, refusalText } = await import("../refusal");
const { OpenCarousel } = await import("../CarouselsView");
const { SetupPanel } = await import("../SetupPanel");
const { ColorControl } = await import("../ColorControl");
const { FixLink } = await import("../parts");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { BrandColors } = await import("@/components/thumbs/Controls");

afterEach(restore);

/** The codes the routes answer with when a site is refused, and where each is put right. */
const SITES = [
  ["no_property", "sites"],
  ["unknown_property", "sites"],
  ["sites_unavailable", "sites"],
  ["site_mismatch", null],
] as const;
const links = (node: unknown) => all(node, (e) => e.type === FixLink).map((e) => e.props.fix);

describe("a refusal", () => {
  it("is the server's sentence, then ours for a code we know, then nothing", () => {
    assert.equal(refusalText({ error: "site_mismatch", message: "  The carousel and its brand are for different sites.  " }), "The carousel and its brand are for different sites.");
    for (const [code, fix] of SITES) {
      assert.match(refusalText({ error: code }) ?? "", /^[A-Z].*\.$/, code);
      assert.doesNotMatch(refusalText({ error: code }) ?? "", /API key|_/, code);
      assert.equal(fixFor(code), fix, code);
    }
    assert.equal(fixFor("openai_key_missing"), "keys");
    for (const answer of [null, undefined, {}, { error: "start_failed" }, { error: "constructor" }, { error: 404 }, { message: "  " }, { message: { text: "x" } }]) {
      assert.equal(refusalText(answer), null, JSON.stringify(answer));
    }
    for (const code of ["start_failed", "toString", null, 404]) assert.equal(fixFor(code), null, String(code));
    assert.equal(refusalText({ message: "x".repeat(5000) })?.length, 400);
  });
});

describe("writing a carousel", () => {
  async function refuse(reply: object) {
    const asked = page("/ai/carousels", (r) =>
      r === "POST /api/carousels/job" ? reply : r.startsWith("GET /api/carousels/job?price") ? { price: "Its price." } : r.startsWith("GET /api/carousels/status") ? { status: "error", ...reply } : { carousels: [] },
    );
    const h = mount(OpenCarousel, { id: null, adopt() {} }, contexts());
    await h.settle();
    const panel = part(h.result, SetupPanel);
    (panel.props.onGenerate as (p: object) => void)({ title: "x" });
    await h.settle();
    // The user says yes to the price question first.
    (part(h.result, ConfirmDialog).props.onConfirm as () => void)();
    await h.settle();
    return { h, asked, panel };
  }

  it("says why, links to the right place, and keeps the form", async () => {
    for (const [code, fix] of SITES) {
      const { h, asked } = await refuse({ error: code, message: `The reason for ${code}.` });
      const says = text(h.result);
      assert.ok(says.includes(`Couldn't generate this carousel. The reason for ${code}.`), says);
      assert.ok(!says.includes("API keys") && !says.includes(`(${code})`), says);
      assert.deepEqual(links(h.result), fix ? [fix] : []);
      const form = part(h.result, SetupPanel);
      assert.deepEqual([form.key ?? null, form.props.busy], [null, false], "the same form, ready to try again, with what was typed");
      assert.equal(paid(asked).length, 1);
      h.unmount();
    }
  });

  it("says what it always has about anything else", async () => {
    const { h } = await refuse({ error: "start_failed" });
    assert.ok(text(h.result).includes("Couldn't generate this carousel (start_failed). Check your API keys in Settings and try again."));
    assert.deepEqual(links(h.result), ["keys"]);
    h.unmount();
  });

  it("has a sentence for a known code that comes without one", async () => {
    const { h } = await refuse({ error: "unknown_property" });
    assert.ok(text(h.result).includes("Couldn't generate this carousel. Your Google account doesn't have that site. Nothing was started."));
    h.unmount();
  });
});

describe("the brand's colours", () => {
  const doc = {
    id: "c1",
    property: "sc-domain:gone.example",
    presetId: "",
    source: { kind: "topic", topic: "x", templateColors: ["#111111"] },
    brand: { source: "none", colors: [] },
  } as unknown as EditorDoc;

  it("the carousel's colours menu says why there are none, and still has the template's", async () => {
    for (const [reply, says, fix] of [
      [{ error: "unknown_property", message: "This Google account doesn't have that site." }, "This Google account doesn't have that site.", ["sites"]],
      [{ error: "sites_unavailable" }, "couldn't check which sites", ["sites"]],
      [{ error: "odd" }, "Your brand colors couldn't be loaded.", []],
    ] as const) {
      page("/ai/carousels/c1", () => reply);
      const h = mount(ColorControl, { doc, onChange() {} }, contexts());
      await h.settle();
      press(button(h.result, /^Colors/));
      await h.settle();
      const shown = text(h.result);
      assert.ok(shown.includes(says), shown);
      assert.ok(!shown.includes("No brand colors found"), "that isn't why");
      assert.deepEqual(links(h.result), fix);
      assert.equal(all(h.result, (e) => e.props.title === "Template colors").length, 1);
      h.unmount();
    }
  });

  it("and it still says when there's no Brand Voice yet", async () => {
    page("/ai/carousels/c1", () => ({ property: "x", brain: null }));
    const h = mount(ColorControl, { doc, onChange() {} }, contexts());
    await h.settle();
    press(button(h.result, /^Colors/));
    await h.settle();
    assert.ok(text(h.result).includes("No brand colors found for this property."));
    h.unmount();
  });

  it("Thumb AI says why, keeps its palette, and forgets it when the property changes", async () => {
    let reply: object = { error: "unknown_property", message: "This Google account doesn't have that site." };
    page("/ai/thumbnails/new", () => reply);
    const props = { colors: ["#111827"], onChange() {}, property: "sc-domain:gone.example" };
    const h = mount(BrandColors, props, contexts());
    await h.settle();
    assert.ok(text(h.result).includes("This Google account doesn't have that site."));
    assert.deepEqual(links(h.result), ["sites"]);
    assert.ok(text(h.result).includes("1 selected"), "what was picked is kept");
    reply = { brain: { colors: { brand: [{ hex: "#123456" }] } } };
    h.rerender({ ...props, property: "sc-domain:example.com" });
    await h.settle();
    assert.ok(!text(h.result).includes("doesn't have that site"));
    assert.ok(text(h.result).includes("From your Brand Voice"));
    h.unmount();
  });
});
