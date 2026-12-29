// The Carousels page asks the price first, and the routes check it: without a yes for this carousel's
// model and quality, or for this source, nothing is painted, started or paid for. Paid image calls are
// counted (./provider), first, so a wrong count fails rather than cancels. `node lib/carousels/__tests__/run.mjs price`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { createCarousel, getCarousel } from "../store";
import type { CarouselDoc, CarouselSlide } from "../types";
import { imageProvider, useProvider } from "./provider";

const imageRoute = await import("../../../app/api/carousels/image/route");
const jobRoute = await import("../../../app/api/carousels/job/route");

const HOST = "127.0.0.1:7085";

async function post(route: { POST: (req: NextRequest) => Promise<Response> }, path: string, body: object): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await route.POST(new NextRequest(`http://${HOST}${path}`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const slide = (n: number): CarouselSlide => ({ id: `s${n}`, index: n - 1, role: "body", headline: `Headline ${n}`, body: `Body ${n}`, visual: `visual ${n}`, imagePrompt: "", imageUrl: null, status: "draft", error: null });

const seed = async (): Promise<CarouselDoc> => {
  const doc = await createCarousel({
    property: null,
    title: "Priced first",
    presetId: "bold-editorial",
    ratio: "4:5",
    quality: "low",
    source: { kind: "topic", topic: "audits" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides: [1, 2].map(slide),
  });
  assert.ok(doc);
  return doc;
};

describe("nothing on the Carousels page is paid for without a yes to its price", () => {
  useProvider();

  it("a slide's image: no yes, or a yes to another quality or model, paints nothing; the yes it was asked with paints it", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const none = await paid.only(0, post(imageRoute, "/api/carousels/image", { id: doc.id, slideIndex: 0, slideId: "s1" }), "no yes to the price");
    const quality = await paid.only(0, post(imageRoute, "/api/carousels/image", { id: doc.id, slideIndex: 0, slideId: "s1", approved: { model: "gpt-image-2", quality: "high" } }), "a yes to another quality");
    const model = await paid.only(0, post(imageRoute, "/api/carousels/image", { id: String(doc.seq), slideIndex: 0, approved: { model: "made-up/painter", quality: "low" } }), "a yes to another model");
    assert.deepEqual([none.status, quality.status, model.status], [409, 409, 409]);
    assert.deepEqual(none.json, { error: "not_approved", message: "Nothing was started or paid for, because the price for this wasn't approved. Press the button again to see the price." });
    assert.equal((await getCarousel(doc.id))!.slides[0].imageUrl, null);

    const yes = post(imageRoute, "/api/carousels/image", { id: doc.id, slideIndex: 0, slideId: "s1", approved: { model: "gpt-image-2", quality: "low" } });
    (await paid.call(1)).finish();
    const done = await yes;
    assert.equal(paid.calls.length, 1);
    assert.equal(done.status, 200);
    assert.equal((await getCarousel(doc.id))!.slides[0].imageUrl, done.json.url);
  });

  it("Generate carousel: no yes, or a yes for another source, starts nothing", async () => {
    const topic = await post(jobRoute, "/api/carousels/job", { source: { kind: "topic", topic: "boots" } });
    const other = await post(jobRoute, "/api/carousels/job", { source: { kind: "topic", topic: "boots", research: true }, approved: { kind: "topic", research: false } });
    const video = await post(jobRoute, "/api/carousels/job", { source: { kind: "youtube", url: "https://www.youtube.com/watch?v=x" }, approved: { kind: "topic", research: false } });
    assert.deepEqual(
      [topic, other, video].map((r) => [r.status, r.json.error, r.json.jobId]),
      [409, 409, 409].map((s) => [s, "not_approved", undefined]),
    );
  });

  it("a template's analysis: no yes, or a yes to more than one, uploads, analyzes and pays for nothing; the yes starts one", async () => {
    const templatesRoute = await import("../../../app/api/carousels/templates/route");
    const { getTemplateJob } = await import("../template-jobs");
    // Every request the analysis could make is counted here, and none leaves the test.
    const sent: string[] = [];
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      sent.push(String(input));
      return Response.json({ choices: [{ message: { content: "{}" } }] });
    }) as typeof fetch;
    try {
      const send = async (approved?: string) => {
        const form = new FormData();
        form.append("name", "Priced");
        form.append("files", new File([Buffer.from("not really a png")], "1.png", { type: "image/png" }));
        if (approved !== undefined) form.append("approved", approved);
        const res = await templatesRoute.POST(new NextRequest(`http://${HOST}/api/carousels/templates`, { method: "POST", headers: { host: HOST }, body: form }));
        return { status: res.status, json: (await res.json()) as { jobId?: string; error?: string } };
      };
      const none = await send();
      const two = await send("2");
      await new Promise((r) => setTimeout(r, 300));
      const started = [none, two].filter((r) => r.json.jobId).length;
      const asked = sent.filter((u) => /\/chat\/completions|\/responses|\/messages/.test(u));
      assert.deepEqual([started, asked.length], [0, 0], `nothing started or sent to an AI without a yes to one analysis: ${JSON.stringify(sent)}`);
      assert.deepEqual([none.status, none.json.error, two.status], [409, "not_approved", 409]);

      const yes = await send("1");
      assert.equal(yes.status, 200);
      assert.ok(yes.json.jobId);
      for (let i = 0; i < 100 && getTemplateJob(yes.json.jobId!)?.status === "running"; i++) await new Promise((r) => setTimeout(r, 50));
      assert.notEqual(getTemplateJob(yes.json.jobId!)?.status, "running");
    } finally {
      globalThis.fetch = before;
    }
  });
});
