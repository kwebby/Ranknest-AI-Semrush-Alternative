// A thumbnail is never paid for twice, and no paid image is lost (../paint.ts, through Thumb AI's real
// routes), on a REAL PGlite and real files. Only the provider is made up
// (lib/carousels/__tests__/provider.ts). Every paid call is counted, and stays open until the test
// answers it, so requests really overlap.
// `node lib/thumbs/__tests__/run.mjs paint`.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server";
import { db } from "../../ai/tools/__tests__/harness";
import { answerLinks, imageProvider } from "../../carousels/__tests__/provider";
import { SITE, data, filesIn, generate, kept, keptFiles, later, onQuery, project, projectCount, putBack, read, regenerate, restart, savedFiles, savesFail, spec, status, suite, waiting, VARIANT_SAVE, type Answer } from "./app";
import { header } from "./cookies";

const { paidImagesDir } = await import("../../ai/paid-images");
const { deleteProject, saveProject } = await import("../projects-store");
const { makeThumbs } = await import("../paint");
const generateRoute = await import("../../../app/api/thumbs/generate/route");

type Paid = ReturnType<typeof imageProvider>;
/** Finishes the next `n` paid calls. */
async function finish(paid: Paid, from: number, n: number, run: Promise<unknown>): Promise<void> {
  for (let i = from; i < from + n; i++) (await paid.call(i, run)).finish();
}

/** A project with `count` variations made the usual way. */
async function made(paid: Paid, count = 2) {
  const p = await project();
  const run = generate({ id: p.id, spec: p.spec, count });
  await finish(paid, paid.calls.length + 1, count, run);
  const { json } = await run;
  return json.project!;
}

/** A project with one image that was paid for, but couldn't be saved. */
async function unsaved(paid: Paid): Promise<{ id: string; token: string; answer: Answer }> {
  const p = await project();
  savesFail();
  const run = generate({ id: p.id, spec: p.spec, count: 3 });
  await finish(paid, paid.calls.length + 1, 1, run);
  const answer = await run;
  putBack();
  return { id: p.id, token: (await waiting(p.id))[0].token, answer };
}

/* ───────────────────────────── one run ───────────────────────────── */

suite("the same thumbnail is only paid for once", () => {
  it("two identical requests for a new one, at the same moment: one project, one set of images, and both get them", async () => {
    const paid = imageProvider();
    const wanted = spec();
    // The same settings in another order are the same request.
    const other = Object.fromEntries(Object.entries(wanted).reverse()) as typeof wanted;
    const both = [generate({ spec: wanted, count: 2 }), generate({ spec: other, count: 2 })];
    await paid.call(1);
    await paid.only(1, new Promise((go) => setTimeout(go, 50)));
    paid.calls[0].finish();
    (await paid.call(2)).finish();
    const [a, b] = await paid.only(2, Promise.all(both));
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(a.json.project?.id, b.json.project?.id);
    assert.deepEqual([a.json.joined, b.json.joined].filter(Boolean).length, 1, "and one of them says that it joined");
    assert.equal(a.json.project?.variants.length, 2);
    assert.equal(await projectCount(wanted.title), 1);
  });

  it("the same for a saved one. A different request for it is refused, and says which one to look at", async () => {
    const paid = imageProvider();
    const p = await project();
    const first = generate({ id: p.id, spec: p.spec, count: 1 });
    await paid.call(1);
    assert.equal((await status(p.id)).making, true);
    const same = generate({ id: p.id, spec: p.spec, count: 1 });
    for (const body of [
      { id: p.id, spec: p.spec, count: 2 },
      { id: p.id, spec: { ...p.spec, quality: "high" }, count: 1 },
      { id: p.id, spec: spec(), count: 1 },
      { id: p.id.toUpperCase(), spec: spec(), count: 1 },
    ]) {
      const refused = await paid.only(1, generate(body));
      assert.deepEqual([refused.status, refused.json.error, refused.json.projectId], [409, "already_generating", p.id]);
      assert.equal(refused.json.message, `This thumbnail is already being made (#${p.seq}), so a second one wasn't started or charged. Its images are saved as they're made.`);
    }
    assert.equal((await read(p.id)).spec.quality, p.spec.quality, "and nothing about it was changed");
    paid.calls[0].finish();
    const ends = await paid.only(1, Promise.all([first, same]));
    assert.deepEqual(ends.map((e) => [e.status, e.json.project?.variants.length]), [[200, 1], [200, 1]]);
    assert.equal((await status(p.id)).making, false);

    const again = generate({ id: p.id, spec: p.spec, count: 1 });
    (await paid.call(2, again)).finish();
    assert.deepEqual((await again).json.project?.variants.map((v) => v.idx), [0, 1], "once it's done, asking for more makes more");
  });

  it("the same words in another project are refused too, unless the site, the template or the words are different", async () => {
    const paid = imageProvider();
    header.selected = SITE;
    const words = { title: "  Same   WORDS ", textStyle: { ...spec().textStyle, subtitle: "Second line" } };
    const p = await project({ ...words });
    const first = generate({ id: p.id, spec: p.spec, count: 1 });
    await paid.call(1);
    const alike = spec({ ...words, title: "same words", quality: "high" });
    const other = await project(alike);
    for (const body of [{ spec: alike }, { id: other.id, spec: alike }]) {
      const refused = await paid.only(1, generate({ ...body, count: 1 }));
      assert.deepEqual([refused.status, refused.json.error, refused.json.projectId], [409, "already_generating", p.id]);
    }
    const different = [
      generate({ spec: spec({ ...words, title: "other words" }), count: 1 }),
      generate({ spec: spec({ ...words, title: "same words", templateId: "11111111-1111-4111-8111-111111111111" }), count: 1 }),
      generate({ spec: spec({ ...words, title: "same words", textStyle: { ...words.textStyle, subtitle: "" } }), count: 1 }),
    ];
    await paid.call(4, Promise.all(different));
    header.selected = "sc-domain:another-client.example";
    const elsewhere = generate({ spec: p.spec, count: 1 });
    await paid.call(5, elsewhere);
    for (const call of paid.calls) call.finish();
    const ends = await paid.only(5, Promise.all([first, ...different, elsewhere]));
    assert.ok(ends.every((e) => e.status === 200 && !e.json.joined));
    const { rows } = await db.query<{ property: string }>("SELECT property FROM thumb_projects WHERE id = ANY($1::uuid[])", [[ends[0].json.project!.id, ends[4].json.project!.id]]);
    assert.deepEqual(rows.map((r) => r.property).sort(), ["sc-domain:another-client.example", SITE], "another client's is its own, with the same words");
  });

  it("two with no words on them are only the same when everything is", async () => {
    const paid = imageProvider();
    const a = generate({ spec: spec({ title: "", background: { prompt: "a beach" } }), count: 1 });
    await paid.call(1);
    const b = generate({ spec: spec({ title: "", background: { prompt: "a forest" } }), count: 1 });
    await paid.call(2, b);
    for (const call of paid.calls) call.finish();
    const ends = await paid.only(2, Promise.all([a, b]));
    assert.notEqual(ends[0].json.project?.id, ends[1].json.project?.id);
  });

  it("a request that arrives during a run, but only gets here after it has ended, gets its result", async () => {
    const paid = imageProvider();
    const p = await project();
    const first = generate({ id: p.id, spec: p.spec, count: 1 });
    await paid.call(1);

    // Its body takes a while to arrive. By then, the first one has ended.
    let send!: () => void;
    const body = new ReadableStream({
      start(c) {
        send = () => {
          c.enqueue(new TextEncoder().encode(JSON.stringify({ id: p.id, spec: p.spec, count: 1, approved: { images: 1, model: p.spec.modelId } })));
          c.close();
        };
      },
    });
    const late = generateRoute.POST(
      new NextRequest("http://127.0.0.1:7085/api/thumbs/generate", { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as never),
    );
    paid.calls[0].finish();
    await first;
    send();
    const res = await paid.only(1, late);
    assert.deepEqual([res.status, ((await res.json()) as Answer["json"]).joined], [200, true]);
    assert.equal((await read(p.id)).variants.length, 1);
  });

  it("by another copy of this code, as Next.js can give each route", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const jiti = createJiti(import.meta.url, { alias: { "next/headers": path.join(here, "cookies.ts"), "@": path.resolve(here, "../../..") }, moduleCache: false, fsCache: false });
    const copy = await jiti.import<typeof import("../paint")>(path.join(here, "../paint.ts"));
    assert.notEqual(copy.makeThumbs, makeThumbs);
    const paid = imageProvider();
    const p = await project();
    const first = generate({ id: p.id, spec: p.spec, count: 1 });
    await paid.call(1);
    assert.equal(copy.makeThumbs({ projectId: p.id, site: null, spec: p.spec, count: 1, by: "chat" }).joined, true);
    assert.throws(() => copy.makeThumbs({ projectId: p.id, site: null, spec: p.spec, count: 2, by: "chat" }), { code: "already_generating" });
    paid.calls[0].finish();
    await paid.only(1, first);
  });

  it("making one variation again shares the same lock", async () => {
    const paid = imageProvider();
    const p = await made(paid, 2);
    const body = { projectId: p.id, variantId: p.variants[0].id, spec: p.spec, hint: "A", direction: "bigger", references: [] };
    const first = regenerate(body);
    await paid.call(3, first);
    const same = regenerate(body);
    for (const refused of [
      regenerate({ ...body, direction: "smaller" }),
      regenerate({ ...body, variantId: p.variants[1].id }),
      regenerate({ ...body, projectId: p.id.toUpperCase(), direction: "smaller" }),
      generate({ id: p.id, spec: p.spec, count: 1 }),
    ]) {
      const { status: code, json } = await paid.only(3, refused);
      assert.deepEqual([code, json.error], [409, "already_generating"]);
    }
    paid.calls[2].finish();
    const ends = await paid.only(3, Promise.all([first, same]));
    assert.deepEqual(ends.map((e) => [e.status, e.json.joined]), [[200, undefined], [200, true]]);
    const now = await read(p.id);
    assert.deepEqual([now.variants.length, now.variants[0].parentId, now.variants[1].imageUrl], [2, p.variants[0].id, p.variants[1].imageUrl]);
    assert.notEqual(now.variants[0].imageUrl, p.variants[0].imageUrl);
  });
});

/* ───────────────────────────── the price question ───────────────────────────── */

suite("nothing is paid for without a yes to its price", () => {
  it("the page's requests need the yes for exactly that job, and nothing is saved or paid for without it", async () => {
    const paid = imageProvider();
    const p = await made(paid, 2);
    const before = await read(p.id);
    for (const approved of [undefined, null, true, {}, { images: 1, model: p.spec.modelId }, { images: 3, model: "another-model" }, { images: "3", model: p.spec.modelId }]) {
      const { status: code, json } = await paid.only(2, generate({ id: p.id, spec: { ...p.spec, title: "Changed" }, count: 3, approved }));
      assert.deepEqual([code, json.error], [409, "not_approved"], JSON.stringify(approved));
      assert.equal(json.message, "Nothing was started or paid for, because the price for this wasn't approved. Press the button again to see the price.");
    }
    for (const approved of [undefined, { images: 2, model: p.spec.modelId }]) {
      const { json } = await paid.only(2, regenerate({ projectId: p.id, variantId: p.variants[0].id, spec: p.spec, approved }));
      assert.equal(json.error, "not_approved");
    }
    assert.deepEqual(await read(p.id), before, "and nothing was changed");
    const yes = generate({ id: p.id, spec: p.spec, count: 1 });
    (await paid.call(3, yes)).finish();
    assert.equal((await paid.only(3, yes)).status, 200);
  });

  it("the price is free to ask, worded as AI chat's image cards word it, and says when the model's price isn't listed", async () => {
    const res = await status("");
    assert.deepEqual(res, { making: false, waiting: [] });
    const { GET } = await import("../../../app/api/thumbs/generate/route");
    const ask = async (query: string) => (await (await GET(new NextRequest(`http://127.0.0.1:7085/api/thumbs/generate?${query}`))).json()) as { price?: string };
    assert.equal((await ask("price=3&model=not-a-listed-model&quality=high")).price, "3 images with not-a-listed-model. Its price isn't listed, so RanknestAI can't say what it costs.");
    assert.equal((await ask("price=0&model=x")).price, undefined);
    assert.equal((await ask("price=7&model=x")).price, undefined);
  });

  it("the YouTube search needs its yes too", async () => {
    const { GET } = await import("../../../app/api/thumbs/discover/route");
    const res = await GET(new NextRequest("http://127.0.0.1:7085/api/thumbs/discover?q=tents"));
    assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [409, "not_approved"]);
  });
});

/* ───────────────────────────── nothing is paid ───────────────────────────── */

suite("nothing is paid when there's nowhere safe to put it", () => {
  it("when the thumbnail, or the variation, isn't there", async () => {
    const paid = imageProvider();
    const p = await project();
    const gone = "00000000-0000-4000-8000-000000000000";
    const missing = await paid.only(0, regenerate({ projectId: p.id, variantId: gone, spec: p.spec }));
    assert.deepEqual([missing.status, missing.json.error], [404, "variant_not_found"]);
    assert.match(missing.json.message!, /nothing was made or paid for/);
    assert.equal((await paid.only(0, regenerate({ projectId: gone, variantId: gone, spec: p.spec }))).json.error, "not_found");
    assert.equal((await paid.only(0, generate({ id: gone, spec: spec(), count: 1 }))).json.error, "not_saved");
  });

  it("when the database can't save it, find its template, or say who it belongs to", async () => {
    const paid = imageProvider();
    onQuery(/^\s*INSERT INTO thumb_projects/, () => Promise.reject(new Error("the database isn't available")));
    assert.deepEqual((await paid.only(0, generate({ spec: spec(), count: 1 }))).json.error, "db_unavailable");
    putBack();

    onQuery(/FROM thumb_templates/, () => Promise.reject(new Error("the database isn't available")));
    const p = await project({ templateId: "11111111-1111-4111-8111-111111111111" });
    assert.equal((await paid.only(0, generate({ id: p.id, spec: p.spec, count: 1 }))).status, 502);
    assert.equal((await read(p.id)).status, "error", "and it isn't left as being made");
    putBack();

    onQuery(/^SELECT property FROM thumb_projects/, () => Promise.reject(new Error("the database isn't available")));
    assert.equal((await paid.only(0, regenerate({ projectId: p.id, variantId: p.id, spec: p.spec }))).status, 502);
  });

  it("when its record can't be written, or what's kept can't be read", async () => {
    const paid = imageProvider();
    const p = await project();
    for (const [mode, code] of [[0o500, "cannot_keep"], [0o000, "cannot_check"]] as const) {
      fs.mkdirSync(paidImagesDir(), { recursive: true });
      fs.chmodSync(paidImagesDir(), mode);
      later(() => fs.chmodSync(paidImagesDir(), 0o700));
      const refused = await paid.only(0, generate({ id: p.id, spec: p.spec, count: 3 }));
      assert.equal(refused.json.error, code);
      assert.match(refused.json.message!, /nothing was started or paid for/i);
      putBack();
    }
    const run = generate({ id: p.id, spec: p.spec, count: 1 });
    await finish(paid, 1, 1, run);
    assert.equal((await run).status, 200, "and it isn't stuck");
  });

  it("when a Stop comes before the request is sent, or between images", async () => {
    const paid = imageProvider();
    const p = await project();
    const early = new AbortController();
    const stopped = makeThumbs({ projectId: p.id, site: null, spec: p.spec, count: 2, by: "chat", signal: early.signal, onProgress: () => early.abort() });
    const result = await paid.only(0, stopped.run.done);
    assert.deepEqual([result.stoppedAt, result.made.length, result.problem], [0, 0, null]);
    assert.deepEqual(keptFiles(p.id), []);

    const stop = new AbortController();
    const run = makeThumbs({ projectId: p.id, site: null, spec: p.spec, count: 3, by: "chat", signal: stop.signal }).run.done;
    await paid.call(1, run);
    stop.abort();
    paid.calls[0].finish();
    const after = await paid.only(1, run);
    assert.deepEqual([after.stoppedAt, after.made.length], [1, 1], "the one being made is saved, and no other starts");
    assert.equal((await read(p.id)).status, "ready");
  });
});

/* ───────────────────────────── saving ───────────────────────────── */

suite("each paid image is saved as soon as it arrives", () => {
  it("before the next one is paid for, with its own composition", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 3 });
    for (let i = 1; i <= 3; i++) {
      const call = await paid.call(i, run);
      assert.equal((await read(p.id)).variants.length, i - 1, `${i - 1} saved when image ${i} is asked for`);
      assert.match(call.prompt, new RegExp(`Composition ${"ABC"[i - 1]}`));
      call.finish();
    }
    const { json } = await run;
    assert.deepEqual(json.project?.variants.map((v) => v.idx), [0, 1, 2]);
    assert.deepEqual([json.project?.status, await waiting(p.id), keptFiles(p.id)], ["ready", [], []]);
    for (const v of json.project!.variants) assert.equal(savedFiles(v.id).length, 1, "each variation's file has its id");
  });

  it("one that can't be saved is kept, the run stops there, and nothing more is paid until it's saved, for free, once", async () => {
    const paid = imageProvider();
    const { id, token, answer } = await unsaved(paid);
    assert.deepEqual([answer.status, answer.json.error, paid.calls.length], [502, "save_failed", 1]);
    assert.match(answer.json.message!, /It's been kept, so you can save it again for free/);
    restart();

    const p = await read(id);
    for (const refused of [generate({ id, spec: p.spec, count: 1 }), generate({ id, spec: { ...p.spec, quality: "high" }, count: 1 })]) {
      const { status: code, json } = await paid.only(1, refused);
      assert.deepEqual([code, json.error], [409, "images_waiting"]);
      assert.match(json.message!, /^An image you've already paid for is waiting to be saved here, so nothing new was started or paid for\. Save it first, which is free, or delete it\.$/);
    }
    assert.equal((await read(id)).status, p.status);

    const both = await paid.only(1, Promise.all([kept(id, token, "save"), kept(id, token, "save")]));
    assert.deepEqual(both.map((b) => [b.status, b.json.project?.variants.map((v) => v.id)]), [[200, [token]], [200, [token]]]);
    assert.deepEqual([(await kept(id, token, "save")).json.error, await waiting(id), keptFiles(id), savedFiles(token).length], ["not_kept", [], [], 1]);

    const run = generate({ id, spec: p.spec, count: 1 });
    await finish(paid, 2, 1, run);
    assert.deepEqual((await run).json.project?.variants.map((v) => v.idx), [0, 1]);
  });

  it("only once, when nobody knows whether an earlier save worked", async () => {
    const paid = imageProvider();
    const p = await project();
    onQuery(VARIANT_SAVE, async (run) => {
      await run();
      throw new Error("the answer was lost");
    });
    const run = generate({ id: p.id, spec: p.spec, count: 1 });
    await finish(paid, 1, 1, run);
    assert.equal((await run).json.error, "save_failed");
    putBack();
    assert.equal((await read(p.id)).variants.length, 1, "it really was saved");
    restart();
    const [{ token }] = await waiting(p.id);
    assert.deepEqual((await kept(p.id, token, "save")).json.project?.variants.map((v) => v.id), [token], "still only one");
    assert.equal(paid.calls.length, 1);
  });

  it("a remade variation takes its own place, unless that has a newer image or has gone", async () => {
    const paid = imageProvider();
    for (const change of ["nothing", "a newer image", "removed", "saved, but the answer was lost"]) {
      const p = await made(paid, 2);
      const [target, other] = p.variants;
      const run = regenerate({ projectId: p.id, variantId: target.id, spec: p.spec, hint: change, references: [] });
      const call = await paid.call(paid.calls.length + 1, run);
      if (change === "a newer image") await db.query("UPDATE thumb_variants SET image_url='/newer.png' WHERE id=$1", [target.id]);
      if (change === "removed") await db.query("DELETE FROM thumb_variants WHERE id=$1", [target.id]);
      if (change.startsWith("saved")) {
        onQuery(VARIANT_SAVE, async (save) => {
          await save();
          throw new Error("the answer was lost");
        });
      }
      call.finish();
      const { json } = await run;
      if (change.startsWith("saved")) {
        putBack();
        assert.equal(json.error, "save_failed");
        assert.equal((await kept(p.id, (await waiting(p.id))[0].token, "save")).status, 200);
      }
      const now = await read(p.id);
      const urls = now.variants.map((v) => v.imageUrl);
      const fresh = now.variants.find((v) => ![target.imageUrl, other.imageUrl, "/newer.png"].includes(v.imageUrl));
      assert.ok(fresh, `${change}: the image that was paid for is there`);
      assert.equal(now.variants.length, change === "a newer image" ? 3 : 2, change);
      assert.equal(urls.includes("/newer.png"), change === "a newer image");
      assert.ok(urls.includes(other.imageUrl), "and the other one is never touched");
      assert.equal(new Set(now.variants.map((v) => v.idx)).size, now.variants.length, "each has its own number");
    }
  });

  it("one whose thumbnail was deleted meanwhile says so, and leaves nothing kept", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 3 });
    await paid.call(1, run);
    await deleteProject(p.id);
    paid.calls[0].finish();
    const { status: code, json } = await paid.only(1, run);
    assert.deepEqual([code, json.error], [502, "not_added"]);
    assert.match(json.message!, /its thumbnail was deleted in the meantime.*The image file has been kept/);
    assert.deepEqual(keptFiles(p.id), []);
  });

  it("deleting a thumbnail deletes what's kept for it, and nothing else's", async () => {
    const paid = imageProvider();
    const [a, b] = [await unsaved(paid), await unsaved(paid)];
    assert.ok(keptFiles(a.id).length && keptFiles(b.id).length);
    await deleteProject(a.id.toUpperCase());
    assert.deepEqual([keptFiles(a.id), (await waiting(b.id)).length], [[], 1]);
  });

  it("only its own thumbnail and site can save or delete it", async () => {
    const paid = imageProvider();
    const { id, token } = await unsaved(paid);
    const other = await project();
    for (const action of ["save", "delete"] as const) {
      assert.equal((await kept(other.id, token, action)).json.error, "not_kept");
      assert.equal((await kept("../../x", token, action)).json.error, "not_found");
      assert.equal((await kept(id, "../../x", action)).json.error, "not_kept");
    }
    await db.query("UPDATE thumb_projects SET property=$1 WHERE id=$2", [SITE, id]);
    assert.equal((await waiting(id)).length, 1);
    // It was made with no site, so it can be saved whichever one has claimed it since.
    assert.equal((await kept(id, token, "save")).status, 200);

    header.selected = SITE;
    const mine = await unsaved(paid);
    await db.query("UPDATE thumb_projects SET property='sc-domain:another-client.example' WHERE id=$1", [mine.id]);
    assert.deepEqual([(await kept(mine.id, mine.token, "save")).json.error, (await kept(mine.id, mine.token, "delete")).json.error], ["wrong_site", "wrong_site"]);
    assert.equal((await waiting(mine.id)).length, 1);
    assert.equal(paid.calls.length, 2);
  });

  it("is kept in memory when the disk is full, says what that means, and is asked about if the app closes first", async () => {
    const paid = imageProvider();
    const real = fs.writeFileSync;
    fs.writeFileSync = ((file: number, content: unknown) => {
      if (Buffer.isBuffer(content)) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      return real(file, content as string);
    }) as typeof fs.writeFileSync;
    later(() => {
      fs.writeFileSync = real;
    });
    const p = await project();
    savesFail();
    const run = generate({ id: p.id, spec: p.spec, count: 1 });
    await finish(paid, 1, 1, run);
    assert.match((await run).json.message!, /only in memory.*lost when RanknestAI closes\. You can save it again for free before then/);
    assert.equal((await kept(p.id, "x", "save")).json.error, "not_kept");
    restart();
    putBack();
    const refused = await paid.only(1, generate({ id: p.id, spec: p.spec, count: 1 }));
    assert.deepEqual([refused.status, refused.json.error], [409, "image_lost"]);
    const yes = generate({ id: p.id, spec: p.spec, count: 1, tryAgain: refused.json.token });
    await finish(paid, 2, 1, yes);
    assert.equal((await yes).status, 200);
  });
});

/* ───────────────────────────── was it charged for? ───────────────────────────── */

suite("when nobody can tell whether it was charged for", () => {
  it("the run stops, keeps what it made, says exactly that, and pays for nothing more until there's a yes", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 3 });
    await finish(paid, 1, 1, run);
    (await paid.call(2, run)).drop(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    const { status: code, json } = await paid.only(2, run);
    assert.deepEqual([code, json.project?.variants.length, json.problem?.code, json.problem?.started], [200, 1, "maybe_charged", true]);
    assert.match(json.problem!.message, /^The image request timed out\. RanknestAI can't tell whether the provider charged for it, so it won't try again by itself\. If you try again, you could be charged twice\.$/);
    const token = json.problem!.token!;

    const target = json.project!.variants[0];
    for (const refused of [
      generate({ id: p.id, spec: p.spec, count: 1 }),
      generate({ id: p.id, spec: p.spec, count: 1, tryAgain: "another-token" }),
      regenerate({ projectId: p.id, variantId: target.id, spec: p.spec }),
    ]) {
      const { status: refusedWith, json: why } = await paid.only(2, refused);
      assert.deepEqual([refusedWith, why.error, why.token], [409, "maybe_charged", token]);
    }
    assert.equal((await read(p.id)).status, "ready", "and it's left as it was");

    const yes = generate({ id: p.id, spec: p.spec, count: 2, tryAgain: token });
    await finish(paid, 3, 2, yes);
    assert.deepEqual([(await yes).json.project?.variants.length, await waiting(p.id)], [3, []]);
  });

  it("two people saying yes at once make it once", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 1 });
    (await paid.call(1, run)).refuse(500, "broken");
    const { json } = await run;
    const both = [1, 2].map(() => generate({ id: p.id, spec: p.spec, count: 1, tryAgain: json.token }));
    (await paid.call(2)).finish();
    const ends = await paid.only(2, Promise.all(both));
    assert.deepEqual(ends.map((e) => e.status), [200, 200]);
  });

  it("the same after a restart in the middle of a run, which keeps what had been saved", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 3 });
    await finish(paid, 1, 1, run);
    await paid.call(2, run);
    restart();
    assert.equal((await read(p.id)).variants.length, 1);
    const [unsure] = await waiting(p.id);
    assert.match(unsure.message, /^RanknestAI closed before the answer came back\./);
    const refused = await paid.only(2, generate({ id: p.id, spec: p.spec, count: 1 }));
    assert.deepEqual([refused.status, refused.json.error, refused.json.token], [409, "maybe_charged", unsure.token]);
  });

  it("a certain refusal is free, so the others are still made", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 3 });
    (await paid.call(1, run)).refuse(429, "slow down");
    await finish(paid, 2, 2, run);
    const { status: code, json } = await run;
    assert.deepEqual([code, json.project?.variants.length, json.problem, json.partial?.length], [200, 2, undefined, 1]);
    assert.match(json.partial![0], /^Variation 1: .*HTTP 429.*slow down/);
    assert.deepEqual(await waiting(p.id), []);

    const failed = generate({ id: p.id, spec: p.spec, count: 2 });
    (await paid.call(4, failed)).refuse(401, "wrong key");
    (await paid.call(5, failed)).refuse(401, "wrong key");
    const end = await failed;
    assert.deepEqual([end.status, end.json.error, end.json.errors?.length], [502, "generation_failed", 2]);
  });

  it("a warning can be cleared, and then nothing is asked", async () => {
    const paid = imageProvider();
    const p = await project();
    const run = generate({ id: p.id, spec: p.spec, count: 1 });
    (await paid.call(1, run)).refuse(500, "broken");
    const { token } = (await run).json;
    assert.equal((await kept(p.id, token!, "save")).json.error, "maybe_charged", "there's nothing to save");
    assert.equal((await kept(p.id, token!, "delete")).status, 200);
    const next = generate({ id: p.id, spec: p.spec, count: 1 });
    await finish(paid, 2, 1, next);
    assert.equal((await next).status, 200);
  });
});

suite("an OpenRouter image that comes as a link", () => {
  it("is kept when it can't be downloaded, and saved later for free. Its link never leaves its record", async () => {
    const paid = imageProvider();
    const link = "https://files.example-provider.com/x.png?token=very-private";
    const p = await project({ provider: "openrouter", modelId: "made-up/painter" });
    let up = false;
    answerLinks((url) => (url === link ? Promise.resolve(up ? new Response("image", { headers: { "content-type": "image/webp" } }) : new Response("busy", { status: 503 })) : null));
    const run = generate({ id: p.id, spec: p.spec, count: 2 });
    const call = await paid.call(1, run);
    assert.equal(call.url, "https://openrouter.ai/api/v1/images");
    call.finishWithLink(link);
    const failed = await paid.only(1, run);
    assert.deepEqual([failed.status, failed.json.error], [502, "image_not_downloaded"]);
    assert.ok(filesIn(paidImagesDir()).some((f) => fs.readFileSync(f, "utf8").includes(link)));
    restart();
    const [{ token }] = await waiting(p.id);
    up = true;
    const saved = await paid.only(1, kept(p.id, token, "save"));
    assert.match(saved.json.project!.variants[0].imageUrl, new RegExp(`generated%2F${token}\\.webp$`));
    assert.ok(!JSON.stringify([failed, saved, await read(p.id), await waiting(p.id)]).includes("very-private"));
    assert.deepEqual(keptFiles(p.id), []);
  });
});

suite("the store", () => {
  it("doesn't take a missing answer for a deleted thumbnail", async () => {
    const { placeVariant, projectSite } = await import("../projects-store");
    const p = (await saveProject({ spec: spec() }))!;
    const image = { id: "00000000-0000-4000-8000-0000000000c1", idx: 0, imageUrl: "/a.png", prompt: "", meta: {}, replaces: null };
    onQuery(/thumb_projects|thumb_variants/, async () => ({ rows: [] }));
    assert.equal(await projectSite(p.id), null, "the database answered that there's none");
    putBack();
    onQuery(/thumb_projects|thumb_variants/, () => Promise.reject(new Error("the database isn't available")));
    await assert.rejects(placeVariant(p.id, image));
    await assert.rejects(projectSite(p.id));
    putBack();
    assert.equal((await placeVariant(p.id, image))?.id, image.id);
    assert.equal((await placeVariant(p.id, image))?.id, image.id);
    assert.equal((await read(p.id)).variants.length, 1);
    assert.ok(data);
  });
});
