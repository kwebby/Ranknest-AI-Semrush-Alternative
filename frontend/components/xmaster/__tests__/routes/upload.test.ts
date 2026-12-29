// The composer's Upload, on the real box, routes and files: the picture is saved where it's loaded
// from, and nothing is described, indexed or billed, as the box says.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { answers, asked, blocked, call, db, group, open, PROPERTY, type Opened } from "./harness";

const { ImageBox } = await import("../../composer/ImageBox");
const { PostPicture, postPicture } = await import("../../pictures");
const { saveAssetFile } = await import("@/lib/x/assets");

/** A 1x1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function box(value: string | null, onChange: (url: string | null) => void) {
  return open(ImageBox, {
    property: PROPERTY, text: "Words", models: [], value, onChange, onMade() {}, onEnd() {}, place: "picture w p 1",
    defaults: { aspect: "4:5", quality: "medium", model: null, provider: "openai" as const },
  });
}

/** Where the box's picture is loaded from. */
const loadedFrom = (p: Opened) => postPicture(p.first((el) => el.type === PostPicture).url as string);

async function upload(file: File): Promise<{ url: string | null; text: string }> {
  let url: string | null = null;
  const b = await box(null, (u) => { url = u; });
  (b.first((el) => el.props.label === "Image source").onChange as (v: string) => void)("custom");
  await b.settle();
  assert.match(b.text(), /Nothing is generated and nothing is billed/);
  (b.first((el) => el.type === "input" && el.props.type === "file").onChange as (e: object) => void)({ target: { files: [file] } });
  await b.settle();
  return { url, text: b.text() };
}

group("uploading a picture in the composer", () => {
  it("gives back an address that loads the same picture", async () => {
    const { url } = await upload(new File([PNG], "My tent (1).PNG", { type: "image/png" }));
    assert.ok(url, "no picture came back");
    const res = await call("GET", url);
    assert.equal(res.status, 200, `${url} doesn't load`);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);

    const shown = await box(url, () => undefined);
    assert.equal(loadedFrom(shown), url);
  });

  it("only stores it: no AI is asked, even with a key saved, and nothing is indexed", async () => {
    // A made-up key. 0.6.2 sends the picture to OpenAI here, and the test refuses the request.
    process.env.AI_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "made-up-key-for-an-offline-test";
    try {
      await upload(new File([PNG], "tent.png", { type: "image/png" }));
    } finally {
      delete process.env.AI_PROVIDER;
      delete process.env.OPENAI_API_KEY;
    }
    assert.deepEqual(blocked, [], "the picture was sent to an AI");
    assert.deepEqual(asked.map((a) => a.line), ["POST /api/thumbs/upload"]);
    const d = await db();
    for (const table of ["x_assets", "kb_pages", "kb_chunks", "thumb_templates"]) {
      const { rows } = await d.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      assert.equal(rows[0].n, 0, `something was added to ${table}`);
    }
    assert.equal(existsSync(path.join(process.env.SEOFY_DATA_DIR!, "x-master", "assets")), false, "it went to the folder for index files");
  });

  it("says so when the file can't be used, or the app doesn't answer", async () => {
    const bad = await upload(new File(["not a picture"], "notes.txt", { type: "text/plain" }));
    assert.equal(bad.url, null);
    assert.match(bad.text, /That file can't be used\. Choose an image of up to 25 MB\./);
    for (const route of ["POST /api/thumbs/upload", "POST /api/x/assets"]) answers.set(route, () => { throw new TypeError("fetch failed"); });
    const none = await upload(new File([PNG], "tent.png", { type: "image/png" }));
    assert.equal(none.url, null);
    assert.match(none.text, /fetch failed/);
  });
});

group("a picture uploaded by 0.6.2", () => {
  it("loads again from where it was saved", async () => {
    const { fileName } = await saveAssetFile(PNG, "old tent.png");
    const saved = `/api/thumbs/file?name=${fileName}`; // what 0.6.2 put in the draft
    assert.equal((await call("GET", saved)).status, 404, "this is why it never showed");
    const b = await box(saved, () => undefined);
    const src = String(loadedFrom(b));
    const res = await call("GET", src);
    assert.equal(res.status, 200, `${src} doesn't load`);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  });
});
