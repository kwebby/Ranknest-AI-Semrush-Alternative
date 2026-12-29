// The templates that come with the app: each has its pictures at the right size, a design they're drawn from, and a
// description that names nobody. A carousel saved with a template that no longer exists still opens and paints.
// `node lib/carousels/__tests__/run.mjs templates`.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { pg } from "@/lib/db/pg";
import { pictureUrl } from "@/lib/pictures/url";
import { saveCarouselFile, templateSlides } from "../files";
import { docStyle, presetStyle } from "../preset-style";
import { slideRequest } from "../render";
import { createCarousel, getCarousel } from "../store";
import { CAROUSEL_PRESETS, CAROUSEL_TEMPLATES, builtInSlides, builtInTemplate } from "../templates";
import { deleteTemplate, listTemplates, saveTemplate } from "../templates-store";

const templateRoute = await import("../../../app/api/carousels/templates/[id]/route");

/** What the page checks before it loads a picture (ownPicture in components/carousels/parts). */
const ownPicture = (address: string) => pictureUrl(address, { untrusted: true });

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const folder = path.join(frontend, "public/carousel-refs");
const designs = path.join(frontend, "scripts/carousel-templates/designs");
const ids = CAROUSEL_TEMPLATES.map((t) => t.id).sort();

/** A WebP's width and height, from its header. */
function webpSize(file: Buffer): [number, number] {
  assert.equal(file.toString("latin1", 0, 4) + file.toString("latin1", 8, 12), "RIFFWEBP");
  const kind = file.toString("latin1", 12, 16);
  if (kind === "VP8 ") return [file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8L") return [(file.readUInt32LE(21) & 0x3fff) + 1, ((file.readUInt32LE(21) >> 14) & 0x3fff) + 1];
  assert.equal(kind, "VP8X");
  return [file.readUIntLE(24, 3) + 1, file.readUIntLE(27, 3) + 1];
}

const namesIn = (text: string) => text.match(/(?<![.?!:]["”]? )(?<!^)\b(?!(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b)[A-Z][a-z]+/g) ?? [];

describe("the templates that come with the app", () => {
  it("have ids, names and preset ids of their own, and every preset has at least one", () => {
    assert.ok(ids.length >= 18, `${ids.length} templates`);
    assert.equal(new Set(ids).size, ids.length, "no id twice");
    assert.equal(new Set(CAROUSEL_TEMPLATES.map((t) => t.name.toLowerCase())).size, ids.length, "no name twice");
    for (const id of ids) assert.match(id, /^[a-z]+(-[a-z]+)+$/);
    assert.deepEqual([...new Set(CAROUSEL_TEMPLATES.map((t) => t.preset))].sort(), [...CAROUSEL_PRESETS].sort());
  });

  it("have a cover and two to four inner slides, 720 x 900 and 40 KB at most, and nothing else is in the folder", () => {
    assert.deepEqual(readdirSync(folder).filter((f) => !f.startsWith(".")).sort(), ids);
    for (const t of CAROUSEL_TEMPLATES) {
      const slides = builtInSlides(t.id)!;
      assert.equal(slides.length, t.slides, t.id);
      assert.ok(t.slides >= 3 && t.slides <= 5, t.id);
      assert.equal(slides[0], t.cover);
      assert.deepEqual(readdirSync(path.join(folder, t.id)).sort(), slides.map((s) => path.basename(s)).sort(), t.id);
      for (const address of slides) {
        assert.equal(ownPicture(address), address, "the page may load it");
        const file = readFileSync(path.join(frontend, "public", address));
        assert.deepEqual(webpSize(file), [720, 900], address);
        assert.ok(file.length <= 40 * 1024, `${address} is ${file.length} bytes`);
      }
    }
  });

  it("each have a design to draw the pictures from, with as many slides", async () => {
    assert.deepEqual(readdirSync(designs).map((f) => f.replace(/\.mjs$/, "")).sort(), ids);
    for (const t of CAROUSEL_TEMPLATES) {
      const design = ((await import(path.join(designs, `${t.id}.mjs`))) as { default: { css: string; slides: string[] } }).default;
      assert.equal(design.slides.length, t.slides, t.id);
      const outside = (design.css + design.slides.join("")).replaceAll("http://www.w3.org/", "").match(/https?:|url\((?!["']?(#|data:))|<img|<image|@import/i);
      assert.equal(outside, null, `${t.id} is drawn from its own source only`);
    }
  });

  it("describe a look from scratch: no person, account, brand or link, and nobody's style", () => {
    for (const t of CAROUSEL_TEMPLATES) {
      for (const text of [t.name, t.topic, t.hook, t.style, t.imagePrompt, t.bodyPrompt!]) {
        assert.ok(text.trim(), t.id);
        assert.doesNotMatch(text, /@|https?:|www\.|\.com\b|instagram|in the style of|inspired by|\bà la\b/i, t.id);
        // A name would be a capital letter in the middle of a sentence. The days have one too.
        assert.deepEqual(namesIn(text), [], `${t.id}: ${text}`);
      }
      assert.ok(t.imagePrompt.length > 200 && t.bodyPrompt!.length > 200, `${t.id} says enough to paint from`);
      assert.ok(t.colors.length >= 2, t.id);
      for (const c of t.colors) assert.match(c, /^#[0-9A-F]{6}$/, t.id);
    }
  });

  it("a name in a description would be found", () => {
    assert.deepEqual(namesIn("Big type. A poster like Alex Morgan makes on Monday"), ["Alex", "Morgan"]);
  });

  it("have draft slides you can read: the background is the template's first colour", () => {
    for (const t of CAROUSEL_TEMPLATES) assert.equal(presetStyle(t.id).bg.toLowerCase(), t.colors[0].toLowerCase(), t.id);
  });
});

describe("a carousel saved with a template that no longer exists", () => {
  it("has no built-in template, whatever its id is", () => {
    for (const id of ["Ab1Cd2Ef3Gh", "u-1a2b3c4d", "", null, undefined, "constructor", "__proto__"]) assert.equal(builtInTemplate(id), null, String(id));
    assert.equal(builtInSlides("Ab1Cd2Ef3Gh"), null);
  });

  it("opens with the look it was made in, and can still be painted", async () => {
    const saved = await createCarousel({
      property: null,
      title: "Made earlier",
      presetId: "Ab1Cd2Ef3Gh",
      ratio: "4:5",
      quality: "low",
      // `inspiration` is what earlier versions saved beside the id.
      source: { kind: "topic", topic: "tents", styleOverride: "Blue paper", templateColors: ["#112233", "#ffffff"], inspiration: "Ab1Cd2Ef3Gh" } as Parameters<typeof createCarousel>[0]["source"],
      brand: { source: "none", colors: [] },
      credit: { handle: "", website: "", showOnAll: true },
      slides: [{ id: "s1", index: 0, role: "hook", headline: "Hello", body: "", visual: "", imagePrompt: "", imageUrl: null, status: "draft", error: null }],
    });
    const doc = (await getCarousel(saved!.id))!;
    assert.equal(doc.presetId, "Ab1Cd2Ef3Gh");
    assert.equal(docStyle(doc).bg, "#112233");
    assert.match(slideRequest(doc, 0).prompt, /^Blue paper/);
  });
});

describe("a template you added", () => {
  const input = { id: "u-1a2b3c4d", name: "Mine", topic: "t", hook: "h", style: "s", colors: ["#111111"], slides: 11, cover: null, imagePrompt: "p", bodyPrompt: "b", preset: "minimal-mono" };

  it("is saved once however often it's analyzed, keeps its id, and is deleted by it", async () => {
    await saveTemplate(input);
    await saveTemplate({ ...input, name: "Mine again" });
    const mine = (await listTemplates()).filter((t) => t.id === input.id);
    assert.deepEqual(mine.map((t) => [t.id, t.name, t.custom, t.slides]), [["u-1a2b3c4d", "Mine again", true, 11]]);
    await deleteTemplate(input.id);
    assert.equal((await listTemplates()).some((t) => t.id === input.id), false);
  });

  it("still has a name when an earlier version saved it with a handle only", async () => {
    const db = (await pg())!;
    await db.query("INSERT INTO carousel_templates (shortcode, name, handle, topic) VALUES ('Ab1Cd2Ef3Gh', NULL, 'example', 'tents')");
    assert.equal((await listTemplates()).find((t) => t.id === "Ab1Cd2Ef3Gh")?.name, "example");
    await deleteTemplate("Ab1Cd2Ef3Gh");
  });

  it("lists its slides in number order, and nothing outside its own folder", async () => {
    for (const index of [10, 2, 1]) await saveCarouselFile(Buffer.from("x"), { type: "image/png", subdir: "u-slides", index });
    await saveCarouselFile(Buffer.from("x"), { type: "application/pdf", fileName: "a.pdf", subdir: "u-slides", index: 3 });
    const want = ["1", "2", "10"].map((n) => `/api/carousels/file?name=${encodeURIComponent(`u-slides/${n}.png`)}`);
    assert.deepEqual(await templateSlides("u-slides"), want);
    for (const slide of want) assert.equal(ownPicture(slide), slide);
    const res = await templateRoute.GET(new NextRequest("http://127.0.0.1:7171/api/carousels/templates/u-slides"), { params: Promise.resolve({ id: "u-slides" }) });
    assert.deepEqual(await res.json(), { slides: want });
    for (const id of ["", ".", "..", "../u-slides", "u-slides/..", "no-such-template"]) assert.deepEqual(await templateSlides(id), [], id);
    assert.ok(existsSync(folder));
  });
});
