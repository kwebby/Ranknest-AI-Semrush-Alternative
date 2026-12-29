// An open carousel editor can no longer save its older copy over what AI chat just changed — on a
// REAL PGlite in the run's scratch data folder:
//  - PUT /api/carousels/<id> with `ifUpdatedAt` (the copy the editor holds) is refused with 409
//    `stale` and the stored carousel when anything saved it since (AI chat's carousel_edit, a slide
//    carousel_repaint painted); nothing is written;
//  - made from the current copy it saves, and answers the new `updatedAt` for the next save;
//  - every write moves `updated_at` on by at least a millisecond, so two quick writes never look
//    alike to that comparison; a PUT without `ifUpdatedAt` saves as before.
// `node lib/carousels/__tests__/run.mjs stale`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { StaleCarouselError, createCarousel, getCarousel, updateCarousel } from "../store";
import type { CarouselDoc, CarouselSlide } from "../types";

const route = await import("../../../app/api/carousels/[id]/route");

const ORIGIN = "http://127.0.0.1:7171";

const slide = (n: number): CarouselSlide => ({
  id: `s${n}`,
  index: n - 1,
  role: n === 1 ? "hook" : n === 4 ? "cta" : "body",
  headline: `Headline ${n}`,
  body: `Body ${n}`,
  visual: `visual ${n}`,
  imagePrompt: `prompt ${n}`,
  imageUrl: null,
  status: "draft",
  error: null,
});

async function seed(): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: "sc-domain:kelmio.example",
    title: "Stale saves",
    presetId: "bold-editorial",
    ratio: "4:5",
    quality: "medium",
    source: { kind: "topic", topic: "audits" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides: [1, 2, 3, 4].map(slide),
  });
  assert.ok(doc, "the database opens in the scratch folder");
  return doc;
}

async function put(id: string, body: Record<string, unknown>): Promise<{ status: number; json: { error?: string; doc?: CarouselDoc } }> {
  const res = await route.PUT(
    new NextRequest(`${ORIGIN}/api/carousels/${id}`, {
      method: "PUT",
      headers: { host: "127.0.0.1:7171", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, json: await res.json() };
}

describe("PUT /api/carousels/<id> refuses a stale write", () => {
  it("the editor's autosave made from before AI chat's edit is refused 409 with the stored carousel; nothing is written", async () => {
    const opened = await seed();
    // AI chat's carousel_edit (updateCarousel, the editor's own save path) while the editor is open.
    const chat = (await updateCarousel(opened.id, { slides: opened.slides.map((s, i) => (i === 2 ? { ...s, headline: "Chat's headline" } : s)) }))!;
    assert.ok(chat.updatedAt! > opened.updatedAt!);

    const editorCopy = opened.slides.map((s, i) => (i === 1 ? { ...s, body: "User's body" } : s));
    const res = await put(opened.id, { slides: editorCopy, title: opened.title, ifUpdatedAt: opened.updatedAt });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, "stale");
    assert.equal(res.json.doc?.slides[2].headline, "Chat's headline", "the editor gets what to merge");
    assert.equal(res.json.doc?.updatedAt, chat.updatedAt);
    const now = (await getCarousel(opened.id))!;
    assert.equal(now.slides[2].headline, "Chat's headline", "chat's edit was not overwritten");
    assert.equal(now.slides[1].body, "Body 2", "nothing of the stale copy was written");
    assert.equal(now.updatedAt, chat.updatedAt);

    // Merged (it now holds chat's copy), the editor saves the user's edit on top.
    const merged = chat.slides.map((s, i) => (i === 1 ? { ...s, body: "User's body" } : s));
    const ok = await put(opened.id, { slides: merged, ifUpdatedAt: chat.updatedAt });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.doc?.slides[1].body, "User's body");
    assert.equal(ok.json.doc?.slides[2].headline, "Chat's headline");
    assert.ok(ok.json.doc!.updatedAt! > chat.updatedAt!, "the answer carries the version for the next save");
  });

  it("a slide painted meanwhile (the repaint's write) also makes the older copy stale", async () => {
    const opened = await seed();
    const fresh = (await getCarousel(opened.id))!;
    await updateCarousel(opened.id, {
      slides: fresh.slides.map((s, i) => (i === 0 ? { ...s, imageUrl: "/api/carousels/img?name=new-1.png", status: "ready" as const } : s)),
    });
    const res = await put(opened.id, { title: "Renamed in the editor", ifUpdatedAt: opened.updatedAt });
    assert.equal(res.status, 409);
    assert.equal(res.json.doc?.slides[0].imageUrl, "/api/carousels/img?name=new-1.png");
    assert.equal((await getCarousel(opened.id))!.title, "Stale saves");
  });

  it("two writes in a row never share a millisecond; no ifUpdatedAt saves as before; 404s stay 404s", async () => {
    const doc = await seed();
    let last = doc.updatedAt!;
    for (let i = 0; i < 5; i++) {
      const next = (await updateCarousel(doc.id, { title: `Quick ${i}` }))!;
      assert.ok(next.updatedAt! > last, `${next.updatedAt} after ${last}`);
      last = next.updatedAt!;
    }
    await assert.rejects(updateCarousel(doc.id, { title: "x" }, { ifUpdatedAt: doc.updatedAt }), (err) => err instanceof StaleCarouselError);
    assert.equal((await put(doc.id, { title: "No precondition" })).status, 200);
    assert.equal((await put("00000000-0000-4000-8000-000000000000", { title: "x", ifUpdatedAt: doc.updatedAt })).status, 404);
  });
});
