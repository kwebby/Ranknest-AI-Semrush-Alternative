// What Thumb AI may spend, and what it may load. Painting images and searching YouTube cost money, so
// each starts only from its own button, one at a time. Opening a page, changing the step or the view,
// picking a template or a variation, and coming back to a tab never do.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mount, type Mounted } from "@/components/dashboard/__tests__/hookRunner";
import { BAD, address, addresses, all, button, contexts, page, paid, part, press, restore, text, type El } from "@/components/carousels/__tests__/harness";
import { emptySpec, type ThumbProject, type ThumbVariant } from "@/lib/thumbs/types";

const { Builder } = await import("../ThumbBuilder");
const { ThumbsView } = await import("../ThumbsView");
const { ThumbHistory } = await import("../ThumbHistory");
const { DiscoverThumbs } = await import("../DiscoverThumbs");
const { LayoutPlan } = await import("../LayoutPlan");
const { GeneratingRow, Made, RegenerateButton, VariantRow, NO_REFINE } = await import("../VariantRow");
const { Compare, ContactSheet, SmallSizes, VariantDetails, VARIANT_VIEWS } = await import("../VariantViews");
const { Steps, StepBar } = await import("@/components/carousels/parts");
const { Segmented } = await import("@/components/v2/Segmented");
const { PageTools } = await import("@/components/v2/PageTools");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");

afterEach(restore);

const GOOD = "/api/thumbs/file?name=a.png";
const variant = (idx: number, imageUrl = GOOD): ThumbVariant => ({ id: `v${idx}`, projectId: "p1", idx, imageUrl, prompt: "", meta: {}, createdAt: "" });
const project = (n: number): ThumbProject => ({
  id: "p1",
  title: "MY TENT LEAKED",
  spec: { ...emptySpec(), title: "MY TENT LEAKED", templateId: "t1", variationCount: 3 },
  status: "ready",
  variants: Array.from({ length: n }, (_, i) => variant(i)),
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
});
const template = { id: "t1", sourceKey: "k", origin: "youtube", name: "Tent", channel: "Sample Trails", topic: "tents", colors: [], cover: GOOD, views: 1200, imagePrompt: "", createdAt: "" };

/** A save answers with the project it saved. A paid request waits until the test lets it go. */
function answers(saved: ThumbProject) {
  const held: ((value: unknown) => void)[] = [];
  const answer = (r: string): unknown => {
    if (/^POST \/api\/thumbs\/(generate|variant)$/.test(r)) return new Promise((go) => held.push(go));
    if (r === "GET /api/thumbs/templates") return { templates: [template] };
    if (r.startsWith("GET /api/thumbs/generate?")) return { making: false, waiting: [], price: "3 images with GPT Image 2 on your OpenAI key: at most $0.57 for 3." };
    if (r.startsWith("GET /api/thumbs/projects?")) return { projects: [saved], total: 1, pageCount: 1 };
    if (r.includes("/api/thumbs/projects")) return { project: saved };
    return {};
  };
  return { answer, release: (value: unknown) => held.shift()?.(value) };
}

/** The open price question: its title, what it says, and its button. */
const priceAsked = (h: Mounted<never, unknown>): string[] => {
  const [ask] = all(h.result, (e) => e.type === ConfirmDialog);
  return ask ? [ask.props.title, ask.props.detail, ask.props.confirmLabel].map(String) : [];
};
const yes = (h: Mounted<never, unknown>) => (all(h.result, (e) => e.type === ConfirmDialog)[0].props.onConfirm as () => void)();
const no = (h: Mounted<never, unknown>) => (all(h.result, (e) => e.type === ConfirmDialog)[0].props.onCancel as () => void)();

const step = (h: Mounted<never, unknown>, i: number) => (part(h.result, Steps).props.onStep as (n: number) => void)(i);
const look = (h: Mounted<never, unknown>, view: string) =>
  (all(h.result, (e) => e.type === Segmented && (e.props.options as { value: string }[]).some((o) => o.value === view))[0].props.onChange as (v: string) => void)(view);
const open = (id: string | null, adopt: (id: string) => void = () => {}) => mount(Builder, { id, adopt }, contexts()) as unknown as Mounted<never, unknown>;

describe("a thumbnail", () => {
  it("spends nothing when it's opened by its address, in any step, view or selection", async () => {
    const { answer } = answers(project(3));
    const asked = page("/ai/thumbnails/p1", answer);
    const took: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const h = open("p1", (id) => took.push(id));
      await h.settle();
      for (const { value } of VARIANT_VIEWS) {
        look(h, value);
        await h.settle();
        for (const el of all(h.result, (e) => typeof e.props.onPick === "function")) (el.props.onPick as (id: string) => void)("v1");
        for (const el of all(h.result, (e) => e.type === Compare)) (el.props.onPair as (p: string[]) => void)(["v2", "v0"]);
        for (const el of all(h.result, (e) => typeof e.props.onRefine === "function")) (el.props.onRefine as (p: object) => void)({ direction: "Bigger text" });
        await h.settle();
      }
      for (const s of [1, 0, 2]) {
        step(h, s);
        await h.settle();
      }
      h.unmount();
    }
    assert.deepEqual(paid(asked), []);
    assert.deepEqual(took, [], "its address is already right");
  });

  it("keeps what was typed about a variation when the view changes", async () => {
    page("/ai/thumbnails/p1", answers(project(2)).answer);
    const h = open("p1");
    await h.settle();
    (part(h.result, VariantRow).props.onRefine as (p: object) => void)({ direction: "Bigger text", useSelf: false });
    await h.settle();
    look(h, "sheet");
    await h.settle();
    assert.deepEqual(part(h.result, VariantDetails).props.refine, { direction: "Bigger text", useSelf: false });
    h.unmount();
  });

  it("takes its address from its first save, and uses a chosen template once", async () => {
    const took: string[] = [];
    const { answer } = answers(project(0));
    const asked = page("/ai/thumbnails/new?template=t1", answer);
    let h = open(null, (id) => took.push(id));
    await h.settle();
    assert.equal(address.pathname + address.search, "/ai/thumbnails/new", "a template left here would start another draft on every visit");
    await new Promise((r) => setTimeout(r, 800));
    await h.settle();
    assert.equal(asked.filter((a) => a === "POST /api/thumbs/projects").length, 1);
    assert.deepEqual(took, ["p1"]);
    h.unmount();

    // Its tab opens the address it was left on.
    const again = page(address.pathname + address.search, answer);
    h = open(null);
    await new Promise((r) => setTimeout(r, 800));
    await h.settle();
    assert.deepEqual(again.filter((a) => !a.startsWith("GET ")), []);
    assert.deepEqual([...paid(asked), ...paid(again)], []);
    h.unmount();
  });

  it("picking a template only goes on to Details", async () => {
    const { answer } = answers(project(0));
    const asked = page("/ai/thumbnails/new", answer);
    const h = open(null);
    await h.settle();
    press(button(h.result, /^Tent/));
    await h.settle();
    assert.equal(part(h.result, Steps).props.current, 1);
    assert.deepEqual(paid(asked), []);
    h.unmount();
  });

  it("isn't painted until Generate is pressed and its price is approved, then asks once for that many", async () => {
    const { answer, release } = answers(project(0));
    const asked = page("/ai/thumbnails/p1", answer);
    const h = open("p1");
    await h.settle();
    step(h, 2);
    await h.settle();
    assert.deepEqual(paid(asked), []);
    press(button(h.result, "Generate 3"));
    await h.settle();
    assert.deepEqual(paid(asked), [], "the price is asked first");
    assert.deepEqual(priceAsked(h), ["Make 3 thumbnail variations?", "3 images with GPT Image 2 on your OpenAI key: at most $0.57 for 3. They're saved in this thumbnail.", "Make 3"]);
    assert.ok(asked.includes("GET /api/thumbs/generate?price=3&model=gpt-image-2&quality=medium&id=p1"), "for exactly that job");
    yes(h);
    await h.settle();
    assert.deepEqual(paid(asked), ["POST /api/thumbs/generate"]);
    assert.equal(all(h.result, (e) => e.type === GeneratingRow).length, 3);
    assert.equal(all(h.result, (e) => e.type === "button" && /^Generate/.test(text(e.props.children))).length, 0, "nothing to press twice");
    release({ project: project(3) });
    await h.settle();
    assert.equal(all(h.result, (e) => e.type === VariantRow).length, 3);
    h.unmount();
  });

  it("makes one more when asked for one, and nothing else can start meanwhile", async () => {
    const { answer, release } = answers(project(2));
    const asked = page("/ai/thumbnails/p1", answer);
    const h = open("p1");
    await h.settle();
    press(button(h.result, /^1 more$/));
    await h.settle();
    assert.equal(priceAsked(h)[0], "Make 1 more variation?");
    yes(h);
    await h.settle();
    assert.equal(all(h.result, (e) => e.type === GeneratingRow).length, 1, "one is on its way, not three");
    for (const name of [/^1 more$/, /^3 more$/]) assert.equal(button(h.result, name).props.disabled, true, String(name));
    for (const row of all(h.result, (e) => e.type === VariantRow)) assert.equal(row.props.locked, true);
    release({ project: project(3) });
    await h.settle();
    assert.equal(button(h.result, /^1 more$/).props.disabled, false);
    assert.deepEqual(paid(asked), ["POST /api/thumbs/generate"]);
    h.unmount();
  });

  it("redoes one variation when asked, and nothing else can start meanwhile", async () => {
    const { answer, release } = answers(project(2));
    const asked = page("/ai/thumbnails/p1", answer);
    const h = open("p1");
    await h.settle();
    (part(h.result, VariantRow).props.onRegenerate as () => void)();
    await h.settle();
    assert.deepEqual([priceAsked(h)[0], paid(asked)], ["Make variation 1 again?", []]);
    yes(h);
    await h.settle();
    for (const name of [/^1 more$/, /^3 more$/]) assert.equal(button(h.result, name).props.disabled, true, String(name));
    const rows = all(h.result, (e) => e.type === VariantRow);
    assert.deepEqual(rows.map((r) => [r.props.busy, r.props.locked]), [[true, true], [false, true]]);
    for (const row of rows) assert.match(renderToStaticMarkup(createElement(RegenerateButton, row.props as never)), /disabled=""/);
    release({ project: project(2) });
    await h.settle();
    assert.deepEqual(paid(asked), ["POST /api/thumbs/variant"]);
    h.unmount();
  });

  it("a no to the price, or a price that can't be worked out, pays for nothing; images being made already are joined with no price", async () => {
    const { answer } = answers(project(2));
    let reply: unknown = { making: false, waiting: [], price: "1 image: about $0.19." };
    const asked = page("/ai/thumbnails/p1", (r) => (r.startsWith("GET /api/thumbs/generate?") ? reply : answer(r)));
    const h = open("p1");
    await h.settle();
    press(button(h.result, /^1 more$/));
    await h.settle();
    no(h);
    await h.settle();
    reply = { making: false, waiting: [] };
    press(button(h.result, /^1 more$/));
    await h.settle();
    assert.deepEqual(priceAsked(h), []);
    assert.match(text(h.result), /couldn't work out the price, so nothing was started or paid for/);
    reply = { making: true, waiting: [], price: "1 image: about $0.19." };
    press(button(h.result, /^1 more$/));
    await h.settle();
    assert.deepEqual(priceAsked(h), [], "it joins what's being made, so there's no price to ask");
    assert.match(text(h.result), /already being made, so nothing new was started or charged/);
    assert.deepEqual(paid(asked), []);
    h.unmount();
  });

  it("shows no steps until it has loaded, so nothing can be saved as a second draft", async () => {
    let load: (value: unknown) => void = () => {};
    const asked = page("/ai/thumbnails/p1", (r) => {
      if (r.includes("projects/")) return new Promise((go) => (load = go));
      return r === "GET /api/thumbs/templates" ? { templates: [template] } : {};
    });
    const h = open("p1");
    await h.settle();
    assert.match(text(h.result), /Opening the thumbnail…/);
    assert.equal(all(h.result, (e) => e.type === Steps || e.type === StepBar).length, 0);
    load({ project: project(2) });
    await h.settle();
    assert.equal(all(h.result, (e) => e.type === Steps).length, 1);
    assert.deepEqual(paid(asked), []);
    h.unmount();
  });

  it("says so when the request fails, and offers nothing that spends", async () => {
    const asked = page("/ai/thumbnails/p1", (r) => (r.includes("projects/") ? Promise.reject(new Error("offline")) : {}));
    const h = open("p1");
    await h.settle();
    assert.equal(all(h.result, (e) => e.props.title === "This thumbnail couldn't be opened").length, 1);
    assert.equal(all(h.result, (e) => e.type === Steps || e.type === StepBar).length, 0);
    assert.deepEqual(asked.filter((a) => !a.startsWith("GET")), []);
    h.unmount();
  });

  it("says so when it can't be opened, and offers nothing that spends", async () => {
    const asked = page("/ai/thumbnails/gone", (r) => (r.includes("projects/") ? { error: "not_found" } : {}));
    const h = open("gone");
    await h.settle();
    assert.equal(all(h.result, (e) => e.props.title === "This thumbnail couldn't be opened").length, 1);
    assert.equal(all(h.result, (e) => e.type === StepBar).length, 0);
    assert.deepEqual(paid(asked), []);
    h.unmount();
  });
});

describe("the layout plan", () => {
  it("changes the form's own positions, and asks for nothing", () => {
    const asked = page("/ai/thumbnails/new", () => ({}));
    let spec = { ...emptySpec(), title: "MY TENT LEAKED" };
    const props = () => ({ spec, onChange: (change: (s: typeof spec) => typeof spec) => void (spec = change(spec)) });
    const h = mount(LayoutPlan, props(), contexts());
    press(button(h.result, "Bottom right"));
    assert.equal(spec.textStyle.position, "bottom-right");
    (part(h.result, Segmented).props.onChange as (v: string) => void)(spec.persons[0].id);
    h.rerender(props());
    press(button(h.result, "Top left"));
    assert.equal(spec.persons[0].position, "top-left");
    assert.equal(spec.textStyle.position, "bottom-right", "only the part that's picked moves");
    assert.deepEqual(asked, []);
    h.unmount();
  });
});

describe("finding videos", () => {
  const props = (isOpen: boolean) => ({ open: isOpen, onClose() {}, onAdded() {} });
  const field = (node: unknown): El => all(node, (e) => e.type === "input")[0];

  it("never searches when it opens, opens again, or as you type", async () => {
    const asked = page("/ai/thumbnails", () => ({ candidates: [] }));
    const h = mount(DiscoverThumbs, props(false), contexts());
    for (const isOpen of [true, false, true]) {
      h.rerender(props(isOpen));
      await h.settle();
    }
    (field(h.result).props.onChange as (e: object) => void)({ target: { value: "tents" } });
    (field(h.result).props.onKeyDown as (e: object) => void)({ key: "t" });
    await h.settle();
    assert.deepEqual(asked, []);
    h.unmount();
  });

  it("searches once for each press, needs a topic, and waits for the answer", async () => {
    let finish = (_: unknown) => {};
    const asked = page("/ai/thumbnails", () => new Promise((go) => (finish = go)));
    const h = mount(DiscoverThumbs, props(true), contexts());
    const enter = () => (field(h.result).props.onKeyDown as (e: object) => void)({ key: "Enter" });
    enter();
    await h.settle();
    assert.deepEqual(asked, [], "no topic yet");
    (field(h.result).props.onChange as (e: object) => void)({ target: { value: "tents" } });
    await h.settle();
    press(button(h.result, "Search"));
    await h.settle();
    assert.deepEqual(asked, [], "its price is asked first");
    const [ask] = all(h.result, (e) => e.type === ConfirmDialog);
    assert.deepEqual([ask.props.title, ask.props.confirmLabel], ["Search YouTube for “tents”?", "Search"]);
    assert.match(String(ask.props.detail), /^One DataForSEO YouTube search, billed to your DataForSEO account\. RanknestAI doesn't list its price\./);
    (ask.props.onCancel as () => void)();
    await h.settle();
    assert.deepEqual([asked, all(h.result, (e) => e.type === ConfirmDialog).length], [[], 0], "no searches nothing");
    press(button(h.result, "Search"));
    await h.settle();
    (all(h.result, (e) => e.type === ConfirmDialog)[0].props.onConfirm as () => void)();
    await h.settle();
    enter();
    press(button(h.result, "Searching…"));
    await h.settle();
    assert.deepEqual(asked, ["GET /api/thumbs/discover?q=tents&approved=1"]);
    assert.equal(button(h.result, "Searching…").props.disabled, true);
    finish({ candidates: [{ videoId: "x", title: "A tent", thumbnail: "https://i.ytimg.com/vi/x/hq720.jpg" }] });
    await h.settle();
    press(button(h.result, /^A tent/));
    await h.settle();
    assert.equal(asked.length, 1, "picking a video searches for nothing");
    h.unmount();
  });
});

describe("the library and the history", () => {
  it("only read their own lists, in every view", async () => {
    for (const [Page, path, views, list] of [
      [ThumbsView, "/ai/thumbnails", ["sheet", "views", "library"], /^GET \/api\/thumbs\/templates$/],
      [ThumbHistory, "/ai/thumbnails/history", ["sheet", "runs"], /^GET \/api\/thumbs\/projects\?/],
    ] as const) {
      for (const view of ["", ...views]) {
        const asked = page(view ? `${path}?view=${view}` : path, answers(project(2)).answer);
        const h = mount(Page as () => unknown, {} as never, contexts());
        await h.settle();
        for (const v of views) (part(h.result, PageTools).props.onView as (v: string) => void)(v);
        await h.settle();
        assert.ok(asked.length > 0 && asked.every((a) => list.test(a)), `${path} ${view}: ${asked.join(", ")}`);
        h.unmount();
      }
    }
  });

  it("ask before they remove or delete anything", async () => {
    for (const [Page, path, name, ask, sent] of [
      [ThumbsView, "/ai/thumbnails", "Remove Tent from your library", "Remove “Tent” from your library?", "DELETE /api/thumbs/templates/t1"],
      [ThumbHistory, "/ai/thumbnails/history", "Delete MY TENT LEAKED", "Delete “MY TENT LEAKED” and its 2 image(s)?", "DELETE /api/thumbs/projects/p1"],
    ] as const) {
      const asked = page(path, answers(project(2)).answer);
      const h = mount(Page as () => unknown, {} as never, contexts());
      await h.settle();
      press(button(h.result, name));
      await h.settle();
      assert.deepEqual(asked.filter((a) => a.startsWith("DELETE")), [], "not yet");
      const [dialog] = all(h.result, (e) => typeof e.props.onConfirm === "function");
      assert.equal(dialog.props.title, ask);
      (dialog.props.onConfirm as () => void)();
      await h.settle();
      assert.deepEqual(asked.filter((a) => a.startsWith("DELETE")), [sent]);
      h.unmount();
    }
  });
});

describe("saved addresses", () => {
  it("never reach a picture or a download, whichever way a variation is drawn", () => {
    page("/ai/thumbnails/p1", () => ({}));
    const draw = (url: string) => {
      const variants = [variant(0, url), variant(1, url)];
      const views = { variants, sel: "v0", onPick() {}, redoing: null };
      const one = { variant: variants[0], title: "T", refine: NO_REFINE, onRefine() {}, busy: false, locked: false, onRegenerate() {}, onZoom() {} };
      return [
        createElement(VariantRow, one),
        createElement(VariantDetails, { ...one, total: 2 }),
        createElement(ContactSheet, { ...views, waiting: 0 }),
        createElement(SmallSizes, views),
        createElement(Compare, { ...views, pair: ["v0", "v1"] as [string, string], onPair() {} }),
      ]
        .map((el) => renderToStaticMarkup(el))
        .join("");
    };
    for (const bad of BAD) assert.deepEqual(addresses(draw(bad)), [], bad);
    const real = draw(GOOD);
    assert.deepEqual([...new Set(addresses(real))], [GOOD]);
    assert.match(real, /download="t-1\.png"/, "with the file name it has always had");
  });

  it("never reach the pictures that were sent as references", () => {
    page("/ai/thumbnails/p1", () => ({}));
    for (const bad of BAD) {
      const h = mount(Made, { variant: { ...variant(0), meta: { model: "m", references: [bad] } } }, contexts());
      press(all(h.result, (e) => e.type === "button")[0]);
      h.rerender({ variant: { ...variant(0), meta: { model: "m", references: [bad] } } });
      assert.deepEqual(addresses(renderToStaticMarkup(h.result as never)), [], bad);
      h.unmount();
    }
  });
});
