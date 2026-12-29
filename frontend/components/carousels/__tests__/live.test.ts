// An open carousel editor following AI chat (components/carousels/live.ts):
//  - a creative tool's card becomes "carousel:changed" { id, slides } — only on the carousels page;
//  - reading the carousel again takes the slides AI chat changed (a repaint's image shows), keeps
//    the user's unsaved edit of ANOTHER slide, and turns an edit of the SAME slide's copy into a
//    conflict: the user's version stays on screen, the autosave sends the saved one for it;
//  - a conflict stays open across later reads until the user chooses (or both sides agree);
//  - AI chat adding, removing or moving slides wins when the user did not; both doing it is a
//    conflict on the list, and nothing is saved until the user chooses;
//  - a replayed event changes nothing.
// The server side (PUT ifUpdatedAt → 409) is tested on a real PGlite in lib/carousels/__tests__.
// No browser: `node components/carousels/__tests__/run.mjs live`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const live = await import("../live");
type SlideLike = import("../live").SlideLike;
type CarouselLike = import("../live").CarouselLike;

const ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const slide = (n: number, extra: Partial<SlideLike> = {}): SlideLike => ({
  id: `s${n}`,
  index: n - 1,
  role: n === 1 ? "hook" : n === 5 ? "cta" : "body",
  headline: `Headline ${n}`,
  body: `Body ${n}`,
  visual: `visual ${n}`,
  imagePrompt: `prompt ${n}`,
  imageUrl: n <= 2 ? `/api/carousels/img?name=${n}.png` : null,
  status: n <= 2 ? "ready" : "draft",
  error: null,
  ...extra,
});

const deck = (slides: SlideLike[], extra: Partial<CarouselLike> = {}): CarouselLike => ({
  id: ID,
  title: "Five audit mistakes",
  presetId: "bold-editorial",
  ratio: "4:5",
  quality: "medium",
  brand: { source: "none", colors: [] },
  credit: { handle: "", website: "", showOnAll: true },
  slides,
  updatedAt: "2026-10-12T10:00:00.000Z",
  ...extra,
});

const BASE = deck([1, 2, 3, 4, 5].map((n) => slide(n)));
const withSlide = (d: CarouselLike, n: number, patch: Partial<SlideLike>, extra: Partial<CarouselLike> = {}): CarouselLike =>
  deck(d.slides.map((s) => (s.id === `s${n}` ? { ...s, ...patch } : s)), { ...extra });

describe("what an image was made from", () => {
  const from = (headline: string) => ({ headline, body: "Body 2", visual: "visual 2", request: headline });
  const art = (n: number) => ({ imageUrl: `/api/carousels/img?name=art-${n}.png`, madeFrom: from(`Words ${n}`), status: "ready" as const });

  it("always goes with its image, and never mixes one side's image with the other's text", () => {
    const base = withSlide(BASE, 2, art(1));
    // A new image is saved elsewhere, while the user writes a new headline here.
    const local = withSlide(base, 2, { headline: "Typed here" });
    const m = live.mergeCarousel(base, local, withSlide(base, 2, art(2)));
    const two = m.doc.slides[1];
    assert.deepEqual([two.imageUrl, two.madeFrom, two.headline], [art(2).imageUrl, art(2).madeFrom, "Typed here"]);
    assert.deepEqual(m.conflicts.slides, []);

    // Both sides have a new image. The user's stays on screen with what it was made from.
    const both = live.mergeCarousel(base, withSlide(base, 2, art(3)), withSlide(base, 2, art(4)));
    assert.deepEqual([both.doc.slides[1].imageUrl, both.doc.slides[1].madeFrom], [art(3).imageUrl, art(3).madeFrom]);
    assert.deepEqual(both.conflicts.slides, ["s2"]);

    // An image that replaces one that had a record takes that record with it.
    const { madeFrom: _, ...bare } = art(5);
    const replaced = live.mergeCarousel(base, local, withSlide(base, 2, { ...bare, madeFrom: null }));
    assert.deepEqual([replaced.doc.slides[1].imageUrl, replaced.doc.slides[1].madeFrom], [art(5).imageUrl, null]);
  });
});

describe("followCarouselChange", () => {
  it("dispatches carousel:changed on the carousels page only, for a real id", () => {
    const sent: [string, unknown][] = [];
    const deps = (path: string) => ({ dispatch: (name: string, detail: unknown) => sent.push([name, detail]), path: () => path });
    live.followCarouselChange({ id: ID, slides: ["s3", "s3"] }, deps(`/ai/carousels/${ID}`));
    live.followCarouselChange({ id: ID }, deps("/ai/chat"));
    live.followCarouselChange({ id: "7" }, deps("/ai/carousels/7"));
    live.followCarouselChange(null, deps("/ai/carousels"));
    assert.deepEqual(sent, [[live.CAROUSEL_CHANGED, { id: ID, slides: ["s3"] }]]);
    assert.equal(live.CAROUSEL_CHANGED, "carousel:changed");
  });
});

describe("mergeCarousel", () => {
  it("other slide kept: chat's slide 4 edit is taken, the user's unsaved slide 2 edit stays", () => {
    const local = withSlide(BASE, 2, { headline: "User's headline" });
    const server = withSlide(BASE, 4, { headline: "Chat's headline" }, { updatedAt: "2026-10-12T10:00:05.000Z" });
    const m = live.mergeCarousel(BASE, local, server);
    assert.ok(live.noConflicts(m.conflicts));
    assert.ok(m.incoming);
    assert.equal(m.doc.slides[1].headline, "User's headline");
    assert.equal(m.doc.slides[3].headline, "Chat's headline");
    assert.equal(m.doc.updatedAt, "2026-10-12T10:00:05.000Z");
    // The autosave then sends both: the user's slide and chat's.
    const payload = live.savePayload(m.doc, server, m.conflicts)!;
    assert.equal(payload.slides[1].headline, "User's headline");
    assert.equal(payload.slides[3].headline, "Chat's headline");
  });

  it("a repaint shows: chat's new image lands next to the user's new headline on the same slide", () => {
    const local = withSlide(BASE, 3, { headline: "User retitled it" });
    const server = withSlide(BASE, 3, { imageUrl: "/api/carousels/img?name=new-3.png", imagePrompt: "painted prompt", status: "ready" });
    const m = live.mergeCarousel(BASE, local, server);
    assert.ok(live.noConflicts(m.conflicts));
    assert.equal(m.doc.slides[2].imageUrl, "/api/carousels/img?name=new-3.png");
    assert.equal(m.doc.slides[2].status, "ready");
    assert.equal(m.doc.slides[2].headline, "User retitled it");
  });

  it("same slide conflict: both rewrote slide 2's copy — the user's stays, the saved one is what the autosave sends", () => {
    const local = withSlide(BASE, 2, { body: "User's body" });
    const server = withSlide(BASE, 2, { headline: "Chat's headline" });
    const m = live.mergeCarousel(BASE, local, server);
    assert.deepEqual(m.conflicts, { slides: ["s2"], fields: [], structure: false });
    assert.equal(m.doc.slides[1].body, "User's body");
    assert.equal(m.doc.slides[1].headline, "Headline 2", "not a mix of the two");
    const payload = live.savePayload(m.doc, server, m.conflicts)!;
    assert.equal(payload.slides[1].headline, "Chat's headline", "chat's version stays saved");
    assert.equal(payload.slides[1].body, "Body 2");

    // A later read (chat changed slide 5): base is now the server's copy, the conflict stays open.
    const later = withSlide(server, 5, { headline: "New CTA" });
    const m2 = live.mergeCarousel(server, m.doc, later, m.conflicts);
    assert.deepEqual(m2.conflicts.slides, ["s2"]);
    assert.equal(m2.doc.slides[1].body, "User's body");
    assert.equal(m2.doc.slides[4].headline, "New CTA");

    // "Reload" shows chat's version; "Keep mine" would save the user's (no conflicts left to substitute).
    assert.equal(live.takeSaved(m2.doc, later, m2.conflicts).slides[1].headline, "Chat's headline");
    assert.equal(live.savePayload(m2.doc, later, null)!.slides[1].body, "User's body");
  });

  it("settings: chat's change taken when the user left it, a conflict when both changed it", () => {
    const local = deck(BASE.slides, { title: "User's title" });
    const server = deck(BASE.slides, { ratio: "1:1" });
    const m = live.mergeCarousel(BASE, local, server);
    assert.ok(live.noConflicts(m.conflicts));
    assert.equal(m.doc.title, "User's title");
    assert.equal(m.doc.ratio, "1:1");
    const both = live.mergeCarousel(BASE, local, deck(BASE.slides, { title: "Chat's title" }));
    assert.deepEqual(both.conflicts.fields, ["title"]);
    assert.equal(live.savePayload(both.doc, deck(BASE.slides, { title: "Chat's title" }), both.conflicts)!.title, "Chat's title");
  });

  it("chat's new slide order wins when the user only edited text; both restructuring is a conflict that saves nothing", () => {
    const local = withSlide(BASE, 2, { headline: "User's" });
    const added = slide(6, { id: "new", role: "body", headline: "Bonus tip" });
    const chatList = deck([BASE.slides[0], BASE.slides[1], BASE.slides[3], BASE.slides[2], added, BASE.slides[4]]);
    const m = live.mergeCarousel(BASE, local, chatList);
    assert.ok(live.noConflicts(m.conflicts));
    assert.deepEqual(m.doc.slides.map((s) => s.id), ["s1", "s2", "s4", "s3", "new", "s5"]);
    assert.deepEqual(m.doc.slides.map((s) => s.index), [0, 1, 2, 3, 4, 5]);
    assert.equal(m.doc.slides[1].headline, "User's");

    const memberList = deck([BASE.slides[0], BASE.slides[1], BASE.slides[2], BASE.slides[4]]);
    const both = live.mergeCarousel(BASE, memberList, chatList);
    assert.equal(both.conflicts.structure, true);
    assert.deepEqual(both.doc.slides.map((s) => s.id), ["s1", "s2", "s3", "s5"], "the user's list stays on screen");
    assert.equal(live.savePayload(both.doc, chatList, both.conflicts), null, "nothing is saved until they choose");
    assert.deepEqual(live.takeSaved(both.doc, chatList, both.conflicts).slides.map((s) => s.id), ["s1", "s2", "s4", "s3", "new", "s5"]);
  });

  it("a slide chat removed that the user changed meanwhile is not dropped", () => {
    const local = withSlide(BASE, 3, { body: "User kept working on this" });
    const server = deck(BASE.slides.filter((s) => s.id !== "s3"));
    const m = live.mergeCarousel(BASE, local, server);
    assert.equal(m.conflicts.structure, true);
    assert.ok(m.doc.slides.some((s) => s.id === "s3"));
  });

  it("replays change nothing; a slide still painting here keeps its spinner and is not saved as 'generating'", () => {
    const m = live.mergeCarousel(BASE, BASE, BASE);
    assert.equal(m.incoming, false);
    assert.ok(live.noConflicts(m.conflicts));
    assert.deepEqual(m.doc.slides, BASE.slides);

    const painting = withSlide(BASE, 3, { status: "generating" });
    const server = withSlide(BASE, 4, { headline: "Chat" });
    const m2 = live.mergeCarousel(BASE, painting, server);
    assert.ok(live.noConflicts(m2.conflicts), "the transient status is nobody's edit");
    assert.equal(m2.doc.slides[2].status, "generating");
    assert.equal(live.savePayload(m2.doc, server, null)!.slides[2].status, "draft");
  });
});
