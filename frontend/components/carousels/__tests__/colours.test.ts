// The colour controls in Carousels and Thumb AI never show another site's brand colours, even while the
// new site's are still loading. Also, a site that's refused when a carousel starts is reported to the
// header, which checks its list again.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import type { EditorDoc } from "@/lib/carousels/useCarousels";
import { all, button, contexts, page, press, restore, text } from "./harness";

const { useCarousels } = await import("@/lib/carousels/useCarousels");
const { SITE_REFUSED_EVENT } = await import("@/lib/siteData");
const { ColorControl } = await import("../ColorControl");
const { BrandColors } = await import("../../thumbs/Controls");

const doc = (property: string | null) =>
  ({ id: "c1", presetId: "", property, brand: { source: "none", colors: [] }, source: { kind: "topic", topic: "" }, slides: [] }) as unknown as EditorDoc;

const brand = (hex: string) => ({ brain: { colors: { brand: [{ hex }], neutrals: [] } } });
/** Every colour it offers, wherever it is. */
const offers = (tree: unknown, hex: string) => JSON.stringify(all(tree, () => true).map((e) => [e.props.hex, e.props.colors])).toLowerCase().includes(hex);

/** Answers each site's colours in turn, and the second site's only when the test says. */
function sites(second: unknown) {
  let release!: () => void;
  const held = new Promise((go) => (release = () => go(second)));
  page("/ai/carousels", (request) => (request.includes("first.com") ? brand("#aabb01") : request.includes("second.com") ? held : {}));
  return () => release();
}

afterEach(restore);

describe("another site's brand colours are never shown", () => {
  it("in the carousel editor", async () => {
    const answer = sites(brand("#ccdd02"));
    const h = mount(ColorControl, { doc: doc("sc-domain:first.com"), onChange() {} }, contexts());
    await h.settle();
    press(button(h.result, /^Colors/));
    await h.settle();
    assert.equal(offers(h.result, "#aabb01"), true);

    h.rerender({ doc: doc("sc-domain:second.com"), onChange() {} });
    await h.settle();
    assert.equal(offers(h.result, "#aabb01"), false, "while the new site's are still loading");
    answer();
    await h.settle();
    assert.deepEqual([offers(h.result, "#aabb01"), offers(h.result, "#ccdd02")], [false, true]);

    h.rerender({ doc: doc(null), onChange() {} });
    await h.settle();
    assert.equal(offers(h.result, "#ccdd02"), false, "or when the next carousel has no site");
    h.unmount();
  });

  it("nor what was wrong with them", async () => {
    page("/ai/carousels", (request) => (request.includes("first.com") ? { error: "unknown_property", message: "First site's problem." } : new Promise(() => {})));
    const h = mount(ColorControl, { doc: doc("sc-domain:first.com"), onChange() {} }, contexts());
    await h.settle();
    press(button(h.result, /^Colors/));
    await h.settle();
    assert.match(text(h.result), /First site's problem/);
    h.rerender({ doc: doc("sc-domain:second.com"), onChange() {} });
    await h.settle();
    assert.doesNotMatch(text(h.result), /First site's problem/);
    h.unmount();
  });

  it("in Thumb AI", async () => {
    const answer = sites({ brain: { colors: { brand: [] } } });
    const props = (property: string | null) => ({ colors: [], property, onChange() {} });
    const h = mount(BrandColors, props("sc-domain:first.com"), contexts());
    await h.settle();
    assert.equal(offers(h.result, "#aabb01"), true);
    h.rerender(props("sc-domain:second.com"));
    await h.settle();
    assert.equal(offers(h.result, "#aabb01"), false, "while the new site's are still loading");
    answer();
    await h.settle();
    assert.equal(offers(h.result, "#aabb01"), false, "or when it has none");
    h.unmount();
  });
});

describe("a site that's refused when a carousel starts", () => {
  it("is reported to the header", async () => {
    page("/ai/carousels", (request) => (request === "POST /api/carousels/job" ? { error: "unknown_property", message: "Not yours." } : {}));
    const sent: unknown[] = [];
    (globalThis.window as unknown as { dispatchEvent: (e: CustomEvent) => void }).dispatchEvent = (e) => void sent.push([e.type, e.detail]);
    const h = mount(useCarousels as () => ReturnType<typeof useCarousels>, undefined);
    await h.result.generate({ property: "sc-domain:gone.com" } as never);
    await h.settle();
    assert.deepEqual(sent, [[SITE_REFUSED_EVENT, "sc-domain:gone.com"]]);
    assert.equal(h.result.refusal, "Not yours.");
    h.unmount();
  });
});
