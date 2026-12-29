// What Carousels may spend, and what it may load. Writing a script, painting a slide and
// analyzing a template cost money, so each one starts only from its own button. Opening a
// page, changing the view, picking a style or a slide, and coming back to a tab never do. A slide's
// address is saved data that AI chat can change, so it's never loaded, linked or exported as written.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { docStyle } from "@/lib/carousels/preset-style";
import type { EditorDoc, EditorSlide } from "@/lib/carousels/useCarousels";
import { BAD, address, addresses, all, button, contexts, page, paid, part, press, restore, text } from "./harness";

const { OpenCarousel } = await import("../CarouselsView");
const { SetupPanel } = await import("../SetupPanel");
const { CarouselEditor } = await import("../CarouselEditor");
const { CarouselsRecent } = await import("../CarouselsRecent");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const PRICE = "One request to gpt-made-up on your OpenAI key writes the slides. OpenAI bills it at that model's rate.";
const { CanvasView, ScriptView, SwipeView } = await import("../EditorViews");
const { TemplateCard, TemplateRow } = await import("../TemplateCard");
const { StepBar, Steps } = await import("../parts");
const { PageTools } = await import("@/components/v2/PageTools");
const { Segmented } = await import("@/components/v2/Segmented");
const { Cover } = await import("../Cover");
const { SlideFrame } = await import("../SlideFrame");
const { downloadZip } = await import("../zip");
const { follow, idIn } = await import("../useOpened");

afterEach(restore);

const GOOD = "/api/carousels/img?name=a.png";
const slide = (over: Partial<EditorSlide> = {}): EditorSlide => ({
  id: "s1",
  index: 0,
  role: "body",
  headline: "Seal the seams",
  body: "",
  visual: "",
  imagePrompt: "A tent",
  imageUrl: null,
  status: "draft",
  ...over,
});
const doc = (slides: EditorSlide[]): EditorDoc =>
  ({
    id: "c1",
    seq: 1,
    property: null,
    title: "Tents",
    presetId: "",
    ratio: "4:5",
    slideCount: slides.length,
    quality: "medium",
    source: { kind: "topic", topic: "Tents" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: false },
    slides,
  }) as unknown as EditorDoc;
const four = () =>
  doc([slide({ id: "a", role: "hook", imageUrl: GOOD }), slide({ id: "b" }), slide({ id: "c" }), slide({ id: "d", role: "cta" })].map((s, index) => ({ ...s, index })));

const ref = { id: "u-abc", name: "Mine", slides: 3, topic: "t", hook: "Hook", style: "bold", colors: ["#111111"], imagePrompt: "p", cover: GOOD };
const refs = (request: string) => {
  if (request === "GET /api/carousels/templates") return { templates: [{ ...ref, custom: true }] };
  if (request === "GET /api/carousels/templates/u-abc") return { slides: [GOOD, GOOD] };
  return {};
};

describe("opening Carousels", () => {
  it("only reads the saved list on the page for a new one", async () => {
    const asked = page("/ai/carousels", () => ({ carousels: [] }));
    const h = mount(OpenCarousel, { id: null, adopt() {} }, contexts());
    await h.settle();
    assert.deepEqual(asked, ["GET /api/carousels/job"]);
    h.unmount();
  });

  it("only reads the carousel when it's opened by its address, however often", async () => {
    const asked = page("/ai/carousels/c1", () => ({ doc: four() }));
    const took: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const h = mount(OpenCarousel, { id: "c1", adopt: (id: string) => took.push(id) }, contexts());
      await h.settle();
      part(h.result, CarouselEditor);
      h.unmount();
    }
    // The second one asks which slides are being painted now. It's free.
    assert.deepEqual(asked, Array(3).fill(["GET /api/carousels/c1", "GET /api/carousels/image?id=c1"]).flat());
    assert.deepEqual(paid(asked), []);
    assert.deepEqual(took, [], "its address is already right");
  });

  it("says so when it can't be opened, and offers nothing that spends", async () => {
    const asked = page("/ai/carousels/gone", () => ({ error: "not_found" }));
    const h = mount(OpenCarousel, { id: "gone", adopt() {} }, contexts());
    await h.settle();
    assert.equal(all(h.result, (e) => e.props.title === "This carousel couldn't be opened").length, 1);
    assert.equal(all(h.result, (e) => e.type === SetupPanel).length, 0);
    assert.deepEqual(paid(asked), []);
    h.unmount();
  });

  it("asks the price first: Cancel writes and pays for nothing", async () => {
    const asked = page("/ai/carousels", (r) => (r.startsWith("GET /api/carousels/job?price") ? { price: PRICE } : r.startsWith("POST") ? { jobId: "j" } : { carousels: [] }));
    const h = mount(OpenCarousel, { id: null, adopt() {} }, contexts());
    await h.settle();
    (part(h.result, SetupPanel).props.onGenerate as (p: object) => void)({ source: { kind: "youtube", url: "https://www.youtube.com/watch?v=x" } });
    await h.settle();
    assert.deepEqual(paid(asked), []);
    const dialog = part(h.result, ConfirmDialog);
    assert.deepEqual([dialog.props.title, dialog.props.detail, dialog.props.confirmLabel], ["Generate this carousel?", PRICE, "Generate"]);
    assert.ok(asked.includes("GET /api/carousels/job?price=1&kind=youtube&research=0"), asked.join(", "));
    (dialog.props.onCancel as () => void)();
    await h.settle();
    assert.deepEqual([paid(asked), all(h.result, (e) => e.type === ConfirmDialog).length], [[], 0]);
    h.unmount();
  });

  it("writes once when asked and the price is approved, then takes the new one's address", async () => {
    const took: string[] = [];
    const asked = page("/ai/carousels", (r) => (r.startsWith("GET /api/carousels/job?price") ? { price: PRICE } : r.startsWith("POST") ? { jobId: "j" } : r.includes("status") ? { status: "done", doc: four() } : { carousels: [] }));
    const h = mount(OpenCarousel, { id: null, adopt: (id: string) => took.push(id) }, contexts());
    await h.settle();
    (part(h.result, SetupPanel).props.onGenerate as (p: object) => void)({});
    await h.settle();
    assert.deepEqual(paid(asked), []);
    (part(h.result, ConfirmDialog).props.onConfirm as () => void)();
    await new Promise((r) => setTimeout(r, 1600));
    await h.settle();
    assert.deepEqual(paid(asked), ["POST /api/carousels/job"]);
    assert.deepEqual(took, ["c1"]);
    h.unmount();
  });
});

describe("which one is open", () => {
  const at = (path: string) => idIn(path, "/ai/carousels", "/ai/carousels", ["recent"]);

  it("reads the address, and leaves every other page alone", () => {
    assert.equal(at("/ai/carousels"), null);
    assert.equal(at("/ai/carousels/"), null);
    assert.equal(at("/ai/carousels/7"), "7");
    for (const other of ["/ai/carousels/recent", "/ai/carousels/7/x", "/dashboard", "/ai/carouselsx", ""]) assert.equal(at(other), undefined, other);
  });

  it("keeps what's on screen when it takes its own address, and starts again for any other", () => {
    const fresh = { id: null as string | null, session: 0, seen: null as string | null | undefined };
    const written = follow({ ...fresh, id: "c1" }, "c1");
    assert.equal(written.session, 0, "the address we asked for isn't a new one");
    const left = follow(written, null);
    assert.deepEqual([left.id, left.session], [null, 1], "its tool's tab opens an empty page, with nothing from before still waiting");
    assert.deepEqual([follow(left, "c1").id, follow(left, "c1").session], ["c1", 2]);
    assert.equal(follow(written, undefined), written, "a page that's closing changes nothing");
    assert.equal(follow(written, "c1"), written, "nor does the same address again");
  });
});

describe("choosing a style", () => {
  it("spends nothing: not opening, searching, changing the view, hovering, picking or going on", async () => {
    const asked = page("/ai/carousels", refs);
    let generated = 0;
    const h = mount(SetupPanel, { onGenerate: () => (generated += 1), busy: false }, contexts());
    await h.settle();
    const search = all(h.result, (e) => e.type === "input" && String(e.props.placeholder).startsWith("Search styles"))[0];
    (search.props.onChange as (e: object) => void)({ target: { value: "bold" } });
    await h.settle();

    const tile = part(h.result, TemplateCard);
    const card = mount(TemplateCard as (p: object) => unknown, tile.props, contexts());
    const face = all(card.result, (e) => e.type === "button" && "aria-pressed" in e.props)[0];
    for (const move of ["onMouseEnter", "onMouseLeave", "onFocus", "onBlur"]) (face.props[move] as () => void)();
    await card.settle();
    press(face);
    card.unmount();
    await h.settle();

    (part(h.result, Segmented).props.onChange as (v: string) => void)("slides");
    await h.settle();
    const row = part(h.result, TemplateRow);
    const list = mount(TemplateRow as (p: object) => unknown, row.props, contexts());
    await list.settle();
    list.unmount();
    (row.props.onOpen as () => void)();
    await h.settle();

    assert.ok(all(h.result, (e) => e.props.title === "What's it about?").length, "it went on to Details");
    assert.deepEqual(asked.filter((a) => !a.startsWith("GET ")), []);
    assert.deepEqual(paid(asked), []);
    assert.equal(generated, 0);
    h.unmount();
  });

  it("doesn't write without a topic, or twice", async () => {
    page("/ai/carousels", refs);
    const sent: Record<string, unknown>[] = [];
    const onGenerate = (p: object) => sent.push(p as Record<string, unknown>);
    const h = mount(SetupPanel, { onGenerate, busy: false }, contexts());
    await h.settle();
    (part(h.result, TemplateCard).props.onOpen as () => void)();
    await h.settle();

    const go = () => button(h.result, /^Generat/);
    assert.equal(go().props.disabled, true);
    press(go());
    assert.equal(sent.length, 0, "even if the button could be pressed");

    const topic = all(h.result, (e) => e.type === "input" && String(e.props.placeholder).startsWith("e.g. 7 ChatGPT"))[0];
    (topic.props.onChange as (e: object) => void)({ target: { value: "Tents" } });
    await h.settle();
    press(go());
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].slideCount, sent[0].ratio, sent[0].quality, sent[0].modelId], [7, "4:5", "medium", "gpt-image-2"]);

    h.rerender({ onGenerate, busy: true });
    assert.equal(go().props.disabled, true);
    press(go());
    assert.equal(sent.length, 1);
    h.unmount();
  });
});

describe("the editor", () => {
  const actions = () => {
    const calls: string[] = [];
    const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.filter((a) => typeof a !== "object")].join(" "));
    return {
      calls,
      props: {
        genIdx: null as number | null,
        genAll: false,
        onUpdateSlide() {},
        onPatchDoc() {},
        onGenerateOne: note("one"),
        onGenerateAll: note("all"),
        onStop: note("stop"),
      },
    };
  };

  it("paints nothing when it opens, in any view, or when a slide is picked", async () => {
    for (const [view, component] of [["", null], ["?view=canvas", CanvasView], ["?view=swipe", SwipeView], ["?view=script", ScriptView]] as const) {
      const asked = page(`/ai/carousels/c1${view}`, () => ({}));
      const { calls, props } = actions();
      const h = mount(CarouselEditor, { doc: four(), ...props }, contexts());
      await h.settle();
      if (component) {
        const inner = part(h.result, component);
        for (const i of [3, 1, 2]) (inner.props.onPick as (n: number) => void)(i);
      } else {
        press(button(h.result, "Next slide"));
      }
      for (const v of ["canvas", "swipe", "script", "editor"]) (part(h.result, PageTools).props.onView as (v: string) => void)(v);
      await h.settle();
      assert.deepEqual(calls, [], view || "editor");
      assert.deepEqual(asked, [], view || "editor");
      h.unmount();
    }
  });

  it("paints one slide, all of them, or with the exact prompt, each from its own button", async () => {
    page("/ai/carousels/c1", () => ({}));
    const { calls, props } = actions();
    const h = mount(CarouselEditor, { doc: four(), ...props }, contexts());
    await h.settle();
    press(button(h.result, "Regenerate"));
    press(button(h.result, "Generate missing"));
    press(button(h.result, "Generate with this exact prompt"));
    assert.deepEqual(calls, ["one 0", "all false", "one 0"]);
    h.unmount();
  });

  it("offers Stop during a run. Nothing else can start, and the slides can't move", async () => {
    page("/ai/carousels/c1", () => ({}));
    const { calls, props } = actions();
    const h = mount(CarouselEditor, { doc: four(), ...props, genAll: true, genIdx: 2 }, contexts());
    await h.settle();
    for (const name of ["Regenerate", "Generate with this exact prompt", "Add slide"]) assert.equal(button(h.result, name).props.disabled, true, name);
    assert.equal(all(h.result, (e) => e.type === "button" && /Generate (missing|all)/.test(text(e.props.children))).length, 0);
    press(button(h.result, "Next slide"));
    await h.settle();
    assert.equal(button(h.result, "Remove").props.disabled, true, "or the image would land on the wrong slide");
    press(button(h.result, "Stop"));
    assert.deepEqual(calls, ["stop"]);
    h.unmount();
  });

  it("gives its added views no way to paint", async () => {
    page("/ai/carousels/c1", () => ({}));
    for (const view of ["canvas", "swipe", "script"]) {
      page(`/ai/carousels/c1?view=${view}`, () => ({}));
      const { props } = actions();
      const h = mount(CarouselEditor, { doc: four(), ...props }, contexts());
      const inner = part(h.result, { canvas: CanvasView, swipe: SwipeView, script: ScriptView }[view]);
      assert.equal(Object.values(inner.props).some((v) => v === props.onGenerateOne || v === props.onGenerateAll), false, view);
      h.unmount();
    }
  });
});

describe("recent carousels", () => {
  it("only reads saved carousels, one at a time, and only in the view that shows their slides", async () => {
    const list = ["a", "b"].map((id) => ({ id, seq: 1, title: id, property: null, presetId: "", ratio: "4:5", slideCount: 4, cover: GOOD, updatedAt: "" }));
    const answer = (r: string) => (r.endsWith("/job") ? { carousels: list } : { doc: four() });

    let asked = page("/ai/carousels/recent", answer);
    let h = mount(CarouselsRecent, {}, contexts());
    await h.settle();
    assert.deepEqual(asked, ["GET /api/carousels/job"]);
    h.unmount();

    asked = page("/ai/carousels/recent?view=slides", answer);
    h = mount(CarouselsRecent, {}, contexts());
    await h.settle();
    assert.deepEqual(asked, ["GET /api/carousels/job", "GET /api/carousels/a", "GET /api/carousels/b"]);
    h.unmount();
  });

  it("asks before it deletes", async () => {
    const list = [{ id: "a", seq: 1, title: "Tents", property: null, presetId: "", ratio: "4:5", slideCount: 4, cover: GOOD, updatedAt: "" }];
    const asked = page("/ai/carousels/recent", () => ({ carousels: list }));
    const h = mount(CarouselsRecent, {}, contexts());
    await h.settle();
    press(button(h.result, "Delete Tents"));
    await h.settle();
    assert.deepEqual(asked.filter((a) => a.startsWith("DELETE")), [], "not yet");
    const [dialog] = all(h.result, (e) => typeof e.props.onConfirm === "function");
    assert.equal(dialog.props.title, "Delete this carousel? This can't be undone.");
    assert.equal(dialog.props.detail, "Tents");
    (dialog.props.onConfirm as () => void)();
    await h.settle();
    assert.deepEqual(asked.filter((a) => a.startsWith("DELETE")), ["DELETE /api/carousels/a"]);
    h.unmount();
  });
});

describe("saved addresses", () => {
  it("never reach a picture, whichever way a slide or a cover is drawn", () => {
    page("/ai/carousels", () => ({}));
    const style = docStyle(four());
    const draw = (bad: string) =>
      [
        createElement(SlideFrame, { slide: slide({ imageUrl: bad }), style, ratio: "4:5" as const }),
        createElement(Cover, { carousel: { cover: bad, presetId: "" } }),
      ]
        .map((el) => renderToStaticMarkup(el))
        .join("");
    for (const bad of BAD) assert.deepEqual(addresses(draw(bad)), [], bad);
    // A large picture is preloaded too, so a real address can be there more than once.
    assert.deepEqual([...new Set(addresses(draw(GOOD)))], [GOOD], "and a real one still shows");
  });

  it("never reach a link in the editor", async () => {
    for (const bad of BAD) {
      page("/ai/carousels/c1", () => ({}));
      const h = mount(CarouselEditor, { doc: doc([slide({ role: "hook", imageUrl: bad, refImage: bad }), slide({ id: "b" }), slide({ id: "c", role: "cta" })]), genIdx: null, genAll: false, onUpdateSlide() {}, onPatchDoc() {}, onGenerateOne() {}, onGenerateAll() {}, onStop() {} }, contexts());
      await h.settle();
      assert.deepEqual(all(h.result, (e) => "download" in e.props || e.props.src === bad || e.props.href === bad), [], bad);
      h.unmount();
    }
  });

  it("never reach a ZIP, which holds each painted slide under its usual name", async () => {
    const asked = page("/ai/carousels/c1", () => ({}));
    const clicked: string[] = [];
    (globalThis as unknown as { document: object }).document = { createElement: () => ({ click() { clicked.push((this as unknown as { download: string }).download); } }) };
    const make = URL.createObjectURL;
    URL.createObjectURL = () => "blob:x";
    try {
      assert.equal(await downloadZip(doc(BAD.map((imageUrl, i) => slide({ id: String(i), imageUrl })))), 0);
      assert.deepEqual(asked, [], "nothing was asked for");
      assert.deepEqual(clicked, []);
      assert.equal(await downloadZip({ title: "5 Tent mistakes!", slides: [slide({ role: "hook", imageUrl: GOOD }), slide({ imageUrl: null }), slide({ role: "cta", imageUrl: GOOD })] }), 2);
      assert.deepEqual(asked, [`GET ${GOOD}`, `GET ${GOOD}`]);
      assert.deepEqual(clicked, ["5-tent-mistakes-.zip"]);
    } finally {
      URL.createObjectURL = make;
    }
  });
});

describe("the step bar", () => {
  it("keeps the corner buttons above itself, and gives them back when a details panel has the corner", () => {
    page("/ai/carousels", () => ({}));
    const corner = (panel: boolean) => {
      const h = mount(StepBar, { panel, children: null }, contexts());
      const { props } = part(h.result, PageTools);
      h.unmount();
      return [props.bar, props.corner];
    };
    assert.deepEqual(corner(false), [false, 74]);
    assert.deepEqual(corner(true), [false, undefined]);
  });

  it("names the steps, and won't open one that isn't ready", () => {
    const html = renderToStaticMarkup(createElement(Steps, { steps: [{ label: "Style", open: true }, { label: "Details", open: false }], current: 0, onStep() {} }));
    assert.match(html, /aria-pressed="true" aria-current="step"[^>]*>.*Style/);
    assert.match(html, /disabled=""[^>]*>.*Details/);
    assert.equal(address.pathname, "/ai/carousels");
  });
});
