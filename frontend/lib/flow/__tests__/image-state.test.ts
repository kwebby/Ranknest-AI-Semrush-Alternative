// What happens to a post's image when the canvas that asked for it goes away, and what it carries
// into exports — on a REAL PGlite in the scratch data folder (./setup), nothing reaching a model.
//  - the server writes the outcome onto the saved post (attachImageToPost / notePostImageFailure),
//    bumping data.ver, so a canvas's older copy saved meanwhile cannot drop it, and the canvas's own
//    merge (components/flow/live planReload) keeps what the user typed meanwhile;
//  - queued/running states are never saved; a canvas opening settles what an older one left;
//  - a replaced image's file is deleted only when nothing refers to it;
//  - Word gets the image as an MHTML part with width/height; a model's JPEG kept as made is labelled
//    and exported as what it is; padded bands continue the picture; the pure-JS fit lets the event
//    loop run; the image route takes only real ids.
// `node lib/flow/__tests__/run.mjs image-state`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import "./setup";

const store = await import("../store");
const node = await import("../postImageNode");
const si = await import("../socialImages");
const raster = await import("../raster");
const exportLib = await import("../export");
const { embeddedImage, readPostImageFile } = await import("../exportImage");
const { createPostImage } = await import("../postImage");
const { planReload } = await import("../../../components/flow/live");
const flowRoute = await import("../../../app/api/flow/route");
const imageRoute = await import("../../../app/api/flow/image/route");
const { saveThumbFile, thumbFilesDir } = await import("../../thumbs/files");

const ORIGIN = "http://127.0.0.1:7171";
const HEADERS = { host: "127.0.0.1:7171", "content-type": "application/json", "sec-fetch-site": "same-origin", origin: ORIGIN };
type Node = { id: string; type?: string; position: { x: number; y: number }; data: Record<string, unknown> };

const png = (w: number, h: number, rgb: [number, number, number] = [40, 90, 160]) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
  return Buffer.from(raster.encodePng({ width: w, height: h, data }));
};

async function postImage(seed: [number, number, number] = [40, 90, 160]): Promise<import("../socialImages").PostImage> {
  const saved = await saveThumbFile(png(54, 67, seed), { fileName: "p.png", type: "image/png", subdir: "flow" });
  return { url: saved.url, w: 54, h: 67, ratio: "4:5", specId: "x_portrait", platform: "x", mime: "image/png", bytes: 100, fit: "exact", model: "gpt-image-2", modelName: "GPT Image 2", provider: "openai", prompt: "p", brand: "none", style: "editorial", libraryId: null, createdAt: "2026-10-29T10:00:00.000Z" };
}

async function canvasWithPost(): Promise<{ id: string; nodes: Node[] }> {
  const nodes: Node[] = [
    { id: "n_doc", type: "content", position: { x: 0, y: 0 }, data: { kind: "content", title: "Doc", markdown: "# Doc\n\nWords." } },
    { id: "n_post", type: "social", position: { x: 480, y: 0 }, data: { kind: "social", title: "X post", markdown: "# X post\n\nOld words.", platform: "x", formatId: "x_post", status: "ready" } },
  ];
  const flow = (await store.createFlowWithNodes("sc-domain:kelmio.example", "Doc", nodes))!;
  return { id: flow.id, nodes: flow.nodes as Node[] };
}

const put = async (body: Record<string, unknown>) => {
  const res = await flowRoute.PUT(new NextRequest(`${ORIGIN}/api/flow`, { method: "PUT", headers: HEADERS, body: JSON.stringify(body) }));
  return (await res.json()) as { ok?: boolean; kept?: { id: string; ver: number }[] };
};
const stored = async (id: string) => (await store.getFlow(id))!.nodes as Node[];
const post = (nodes: Node[]) => nodes.find((n) => n.id === "n_post")!;

describe("a paid image always lands on its post", () => {
  it("the server puts it on the saved post; the open canvas's older copy (mid-edit, mid-job) cannot drop it, and its merge keeps the user's words", async () => {
    const flow = await canvasWithPost();
    const loaded = flow.nodes.map((n) => structuredClone(n));
    // The canvas, mid-run: the user is typing into the post while its image is being made.
    const local = loaded.map((n) => (n.id === "n_post" ? { ...n, data: { ...n.data, markdown: "# X post\n\nNew words.", imageJob: { status: "running", specId: "x_portrait" } } } : n));

    const image = await postImage();
    const placed = await node.attachImageToPost(flow.id, "n_post", image);
    assert.deepEqual([placed.attached, placed.replaced, placed.ver], [true, null, 1]);

    // The canvas autosaves its older copy (transient state stripped, as FlowApp sends it).
    const res = await put({ id: flow.id, nodes: si.withoutTransientImageStates(local), edges: [], known: { n_doc: 0, n_post: 0 } });
    assert.deepEqual(res.kept, [{ id: "n_post", ver: 1 }], "the server's newer post is kept and the canvas told to read again");
    const after = post(await stored(flow.id));
    assert.equal((after.data.image as { url: string }).url, image.url, "the image is still on the post");
    assert.equal(after.data.imageJob, null, "no queued/running state was saved");

    // The canvas reads again and merges field by field: the image comes in, the user's words stay.
    const plan = planReload({ local, localEdges: [], base: new Map(loaded.map((n) => [n.id, n])), server: await stored(flow.id), serverEdges: [] });
    assert.equal(plan.conflicts.size, 0, "nothing for the user to choose between");
    const mergedData = plan.update.get("n_post") as Record<string, unknown>;
    assert.equal(mergedData.markdown, "# X post\n\nNew words.");
    assert.equal((mergedData.image as { url: string }).url, image.url);
    assert.equal(mergedData.ver, 1);
    const merged = { ...post(local), data: mergedData };
    // Its next save (at the server's version) keeps both.
    await put({ id: flow.id, nodes: si.withoutTransientImageStates(local.map((n) => (n.id === "n_post" ? merged : n))), edges: [], known: { n_doc: 0, n_post: 1 } });
    const final = post(await stored(flow.id));
    assert.equal(final.data.markdown, "# X post\n\nNew words.");
    assert.equal((final.data.image as { url: string }).url, image.url);
  });

  it("a failure is written onto the post with the reason; a gone post or flow is left alone", async () => {
    const flow = await canvasWithPost();
    assert.equal(await node.notePostImageFailure(flow.id, "n_post", "HTTP 400: rejected by the safety system", "x_portrait"), true);
    assert.deepEqual(post(await stored(flow.id)).data.imageJob, { status: "error", error: "HTTP 400: rejected by the safety system", specId: "x_portrait" });
    assert.equal((await node.attachImageToPost(flow.id, "n_gone", await postImage())).attached, false);
    assert.equal((await node.attachImageToPost(flow.id, "n_doc", await postImage())).attached, false, "only a post takes an image");
    assert.equal((await node.attachImageToPost("00000000-0000-0000-0000-000000000000", "n_post", await postImage())).attached, false);
    assert.equal((await node.attachImageToPost("../../x", "n_post", await postImage())).attached, false);
  });

  it("Redo: the replaced file is deleted once nothing refers to it, kept while something does", async () => {
    const flow = await canvasWithPost();
    const first = await postImage([10, 20, 30]);
    await node.attachImageToPost(flow.id, "n_post", first);
    const second = await postImage([30, 20, 10]);
    const placed = await node.attachImageToPost(flow.id, "n_post", second);
    assert.equal(placed.replaced, first.url);
    // A duplicate of the post on another canvas still shows the first image: kept.
    await store.createFlowWithNodes("sc-domain:kelmio.example", "Copy", [{ id: "n_copy", type: "social", position: { x: 0, y: 0 }, data: { kind: "social", image: first } }]);
    assert.equal(await node.dropUnusedPostImage(first.url), false);
    const fileOf = (url: string) => path.join(thumbFilesDir(), decodeURIComponent(url.split("name=")[1]));
    assert.ok(existsSync(fileOf(first.url)));
    // Once nothing refers to it, it goes; the current image stays.
    const third = await postImage([90, 90, 90]);
    await node.attachImageToPost(flow.id, "n_post", third);
    assert.equal(await node.dropUnusedPostImage(second.url), true);
    assert.ok(!existsSync(fileOf(second.url)));
    assert.equal(await node.dropUnusedPostImage("/api/thumbs/file?name=generated%2Fx.png"), false, "only Flow's own post images");
  });
});

describe("queued and running states live on the open canvas only", () => {
  it("the save drops them; anything else is sent as it is", () => {
    const nodes = [
      { id: "a", data: { kind: "social", imageJob: { status: "queued" } } },
      { id: "b", data: { kind: "social", imageJob: { status: "running" }, markdown: "x" } },
      { id: "c", data: { kind: "social", imageJob: { status: "error", error: "why" } } },
      { id: "d", data: { kind: "content" } },
    ];
    const out = si.withoutTransientImageStates(nodes);
    assert.deepEqual(out.map((n) => n.data), [{ kind: "social" }, { kind: "social", markdown: "x" }, { kind: "social", imageJob: { status: "error", error: "why" } }, { kind: "content" }]);
    assert.equal(out[2], nodes[2], "untouched nodes are the same objects");
  });

  it("a canvas opening settles what was left: picked up, still coming, or stopped", () => {
    const img = { url: "/api/thumbs/file?name=flow%2Fnew.png", w: 1, h: 1 };
    const rec = { startedAt: 1_000_000, specId: "x_portrait", previousUrl: "/api/thumbs/file?name=flow%2Fold.png" };
    // A request was out when the canvas went away:
    assert.equal(si.settleImageJob({ image: img }, rec, rec.startedAt + 5000), "clear", "the server already put the new image on the post");
    assert.equal(si.settleImageJob({ image: { ...img, url: rec.previousUrl } }, rec, rec.startedAt + 5000), "resume", "still the old image: it may yet land");
    assert.equal(si.settleImageJob({}, rec, rec.startedAt + 5000), "resume");
    assert.equal(si.settleImageJob({ imageJob: { status: "error", error: "x" } }, rec, rec.startedAt + 5000), "keep", "the server said why it failed");
    assert.equal(si.settleImageJob({}, rec, rec.startedAt + si.IN_FLIGHT_MS + 1), "stopped", "too long ago to still land");
    // A state an older canvas saved:
    assert.equal(si.settleImageJob({ imageJob: { status: "queued" } }, null, 0), "stopped");
    assert.equal(si.settleImageJob({ imageJob: { status: "running" } }, null, 0), "stopped");
    assert.equal(si.settleImageJob({ imageJob: { status: "running" }, image: img }, null, 0), "clear");
    assert.equal(si.settleImageJob({ imageJob: { status: "error" } }, null, 0), "keep");
    assert.equal(si.settleImageJob({}, null, 0), "keep");
  });
});

describe("the image route takes only real ids", () => {
  it("POST refuses a model or size that is not one, and treats a path-like flow/node id as none", async () => {
    const send = (body: Record<string, unknown>) => imageRoute.POST(new NextRequest(`${ORIGIN}/api/flow/image`, { method: "POST", headers: HEADERS, body: JSON.stringify(body) }));
    for (const bad of ["../../etc", "a//b", "x/../y", "gpt image"]) {
      const res = await send({ platform: "x", specId: "x_portrait", modelId: bad, prompt: "p" });
      assert.equal(res.status, 400, `model ${bad}`);
    }
    assert.equal((await send({ platform: "x", specId: "../x_portrait", modelId: "gpt-image-2", prompt: "p" })).status, 400);
    assert.equal((await send({ platform: "x", specId: "pinterest_pin", modelId: "gpt-image-2", prompt: "p" })).status, 400, "another platform's size");
  });

  it("GET reads a saved post's image and job for a canvas watching it; bad ids are refused", async () => {
    const flow = await canvasWithPost();
    const image = await postImage();
    await node.attachImageToPost(flow.id, "n_post", image);
    const get = (q: string) => imageRoute.GET(new NextRequest(`${ORIGIN}/api/flow/image?${q}`, { headers: HEADERS }));
    const ok = await get(`flowId=${flow.id}&nodeId=n_post`);
    assert.deepEqual(((await ok.json()) as { image: { url: string } }).image.url, image.url);
    assert.equal(((await (await get(`flowId=${flow.id}&nodeId=n_post`)).json()) as { inFlight: boolean }).inFlight, false);
    // While the server is making an image for the post, the read says so; a reloaded canvas waits only then.
    const done = node.markImageInFlight(flow.id, "n_post");
    const again = node.markImageInFlight(flow.id, "n_post");
    assert.equal(((await (await get(`flowId=${flow.id}&nodeId=n_post`)).json()) as { inFlight: boolean }).inFlight, true);
    done();
    done();
    assert.equal(node.imageInFlight(flow.id, "n_post"), true, "a second request for the post is still out");
    again();
    assert.equal(node.imageInFlight(flow.id, "n_post"), false);
    assert.equal((await get(`flowId=${flow.id}&nodeId=n_none`)).status, 404);
    assert.equal((await get(`flowId=${flow.id}&nodeId=..%2F..`)).status, 400);
    assert.equal((await get("flowId=not-a-uuid&nodeId=n_post")).status, 400);
  });
});

describe("exports carry whatever image the post has", () => {
  it("Word gets a web archive: the page and the image as parts, the <img> pointing at it with width and height", () => {
    const pic = png(1080, 1350);
    const doc = exportLib.buildFlowExport("# X post\n\nHello", "X post", "docx", { dataUri: `data:image/png;base64,${pic.toString("base64")}`, alt: "Image for “X post”", w: 1080, h: 1350 });
    assert.equal(doc.ext, "doc");
    const body = doc.body;
    assert.match(body, /^MIME-Version: 1\.0\r\nContent-Type: multipart\/related; boundary="([^"]+)"; type="text\/html"/);
    const boundary = /boundary="([^"]+)"/.exec(body)![1];
    const parts = body.split(`--${boundary}`).slice(1, -1).map((p) => {
      const [head, ...rest] = p.trim().split("\r\n\r\n");
      return { head, body: rest.join("\r\n\r\n").replace(/\r\n/g, "") };
    });
    assert.equal(parts.length, 2, "the page and the image");
    assert.equal(body.trimEnd().endsWith(`--${boundary}--`), true, "a closed archive");
    const html = Buffer.from(parts[0].body, "base64").toString("utf8");
    const imgLoc = /Content-Location: (\S+)/.exec(parts[1].head)![1];
    assert.match(parts[0].head, /Content-Type: text\/html; charset="utf-8"/);
    assert.match(parts[1].head, /Content-Type: image\/png/);
    assert.ok(html.includes(`<img src="${imgLoc}" alt="Image for “X post”" width="480" height="600"`), "points at the image part, 480 wide, shape kept");
    assert.deepEqual(Buffer.from(parts[1].body, "base64"), pic, "the image bytes, whole");
    assert.match(html, /^<html xmlns:o="urn:schemas-microsoft-com:office:office"/);
    // No image: the plain Word document, as before.
    assert.match(exportLib.buildFlowExport("# X\n\nHi", "X", "docx").body, /^<html xmlns:o=/);
    // HTML and print get the size too.
    assert.match(exportLib.buildFlowExport("# X post\n\nHi", "X post", "html", { dataUri: `data:image/png;base64,${pic.toString("base64")}`, alt: "a", w: 1080, h: 1350 }).body, /<img src="data:image\/png;base64,[^"]+" alt="a" width="480" height="600"/);
  });

  it("without sharp a JPEG reply is kept as made, labelled and filed as a JPEG, and exports carry it", async () => {
    raster.setSharpDisabled(true);
    try {
      // A tiny real JPEG (sharp writes it here; the code under test never loads sharp).
      const sharp = (await import("node:module")).createRequire(import.meta.url)("sharp");
      const jpeg: Buffer = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#3366cc" } }).jpeg().toBuffer();
      const OPENAI = { id: "gpt-image-2", name: "GPT Image 2", provider: "openai" as const, wide: true, maxReferences: 16, pricePerImage: 0.19, priceUnit: "image" as const, qualities: ["medium"] };
      const deps = {
        listImageModels: async () => ({ models: [OPENAI], openaiConfigured: true, openrouterConfigured: false }),
        // Saved under a .png name, as the OpenAI client names every file: the bytes are what count.
        generateOpenAI: async () => ({ urls: [(await saveThumbFile(jpeg, { fileName: "x.png", type: "image/png", subdir: "generated" })).url] }),
        generateOpenRouter: async () => ({ urls: [] }),
        readImage: async (ref: string) => (await import("../../carousels/files")).resolveImage(ref),
        saveFile: saveThumbFile,
        deleteFile: async (name: string) => (await import("../../thumbs/files")).deleteThumbFile(name),
        registerLibrary: async () => ({ id: "lib" }),
        brandLogo: async () => null,
        now: () => new Date(),
      };
      const { image } = await createPostImage({ property: null, title: "X post", platform: "x", formatId: "x_post", specId: "x_portrait", modelId: "gpt-image-2", quality: "medium", prompt: "p", brand: "none", style: "editorial", logo: false }, deps);
      assert.equal(image.fit, "native");
      assert.equal(image.mime, "image/jpeg");
      assert.match(image.url, /name=flow%2F[0-9a-f-]+\.jpg$/, "filed under flow/ with its real extension");
      assert.deepEqual([image.w, image.h], [64, 64]);
      assert.match(image.note ?? "", /Kept as the model made it: a JPEG at 64×64, not 1080×1350\. This computer could not resize that file/);
      const file = (await readPostImageFile(image.url))!;
      assert.ok(file, "exports can read it");
      const embedded = embeddedImage(file, "X post");
      assert.match(embedded.dataUri, /^data:image\/jpeg;base64,/);
      assert.deepEqual([embedded.w, embedded.h], [64, 64]);

      // Something that is not an image at all is refused, not filed.
      const garbage = { ...deps, generateOpenAI: async () => ({ urls: [(await saveThumbFile(Buffer.from("<html>502 Bad Gateway</html>"), { fileName: "x.png", type: "image/png", subdir: "generated" })).url] }) };
      await assert.rejects(createPostImage({ property: null, title: "X post", platform: "x", formatId: "x_post", specId: "x_portrait", modelId: "gpt-image-2", prompt: "p", brand: "none", style: "editorial", logo: false }, garbage), /not an image/);

      // An interlaced PNG is decoded and fitted here now (Adam7).
      const interlaced: Buffer = await sharp({ create: { width: 64, height: 80, channels: 3, background: "#22aa66" } }).png({ progressive: true }).toBuffer();
      const fitted = await raster.fitImage(interlaced, 1080, 1350);
      assert.deepEqual([fitted.fit, fitted.engine, fitted.width, fitted.height], ["exact", "js", 1080, 1350]);
    } finally {
      raster.setSharpDisabled(false);
    }
  });
});

describe("padding and pacing", () => {
  it("padded bands continue the picture's own edge: no seam where a gradient meets the band", () => {
    // A left-to-right gradient, padded top and bottom (1:1 into 9:16).
    const w = 200;
    const data = new Uint8Array(w * w * 4);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) data.set([Math.round((x / (w - 1)) * 255), 40, 255 - Math.round((x / (w - 1)) * 255), 255], (y * w + x) * 4);
    const out = raster.fitRaster({ width: w, height: w, data }, 180, 320, "pad");
    const at = (x: number, y: number) => [...out.data.subarray((y * 180 + x) * 4, (y * 180 + x) * 4 + 3)];
    const top = (320 - 180) / 2; // the picture's first row
    for (const x of [10, 90, 170]) {
      const seam = at(x, top - 1);
      const picture = at(x, top);
      assert.ok(seam.every((v, i) => Math.abs(v - picture[i]) <= 24), `x=${x}: band ${seam} meets picture ${picture}`);
    }
    assert.ok(at(10, top - 1)[0] < at(170, top - 1)[0], "the band follows the gradient across");
  });

  it("the pure-JS fit lets the event loop run while it works", async () => {
    raster.setSharpDisabled(true);
    try {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 2);
      const t0 = Date.now();
      await raster.fitImage(png(1024, 1536), 1080, 1920);
      const took = Date.now() - t0;
      clearInterval(timer);
      assert.ok(ticks >= Math.min(5, Math.floor(took / 40)), `${ticks} timer ticks in ${took} ms`);
      assert.ok(ticks >= 3, `${ticks} ticks`);
    } finally {
      raster.setSharpDisabled(false);
    }
  });
});
