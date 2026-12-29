// create_thumbnail against a REAL PGlite (./harness): Thumb AI's own project store saves, files and
// finishes the project, and only the renderer, the model catalogue and the Brain hand-off are
// stubbed. The setup card comes first (template, brand, colours, the headline's words with *starred*
// emphasis, a subtitle, how many), then the render card — the builder's look options as chips
// (quality, style, text position, effect, case, size) on a card that is also the image spend,
// naming the model and its price — then one variation per render with Stop between them, each
// saved the moment it exists, the property claimed, the status always set, and a card that opens
// the project. No image key: a hint to Settings, before anything is asked.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertWithinBudget, ctxFor, db, setToolServiceOverrides } from "./harness";
import type { ImageModel } from "../../../ai/image-models";
import type { ThumbSpec } from "../../../thumbs/types";
import type { RunArtifact, RunChoice, RunChoiceField, RunConfirm } from "../../agent/protocol";

const { runTool } = await import("../registry");
const { thumbModel } = await import("../thumbnail");
const { saveThumbTemplate } = await import("../../../thumbs/templates-store");
const { getProject } = await import("../../../thumbs/projects-store");
const { VARIANT_HINTS } = await import("../../../thumbs/prompt");
const { chipField } = await import("../../../../components/aichat/ChoiceCard");

const KELMIO = "sc-domain:kelmio.example";
// Not carousel.test.ts's client: every test file seeds before any test runs, in one database.
const CLIENT = "sc-domain:thumb-client.example";

async function seedBrain(property: string, name: string, brand: string[], neutral: string, font: string) {
  await db.query(
    `INSERT INTO brand_brains (property, name, status, one_liner, colors, fonts, built_at)
     VALUES ($1,$2,'ready','',$3::jsonb,$4::jsonb, now())
     ON CONFLICT (property) DO UPDATE SET name=EXCLUDED.name, status='ready', colors=EXCLUDED.colors, fonts=EXCLUDED.fonts`,
    [
      property,
      name,
      JSON.stringify({ brand: brand.map((hex) => ({ hex, name: hex })), neutrals: [{ hex: neutral, name: "n" }], semantic: [], gradients: [] }),
      JSON.stringify({ sans: font, families: [{ family: font, role: "body" }] }),
    ],
  );
}
await seedBrain(KELMIO, "Kelmio", ["#14532d", "#22c55e"], "#f5f5f4", "Inter");
await seedBrain(CLIENT, "Client Co", ["#1d4ed8", "#f97316", "#0f172a", "#e11d48", "#a3e635"], "#fafafa", "Poppins");

const TEMPLATE = await saveThumbTemplate({
  sourceKey: "yt-abc123",
  origin: "youtube",
  name: "Big red arrow",
  channel: "Some Channel",
  topic: "SEO tips",
  colors: ["#ff0000", "#111111"],
  cover: "/api/thumbs/file?name=youtube%2Fabc123.jpg",
});
assert.ok(TEMPLATE, "the template is saved in PGlite");

const GPT: ImageModel = {
  id: "gpt-image-2",
  provider: "openai",
  name: "GPT Image 2",
  maxReferences: 16,
  maxN: 10,
  wide: true,
  pricePerImage: 0.19,
  priceUnit: "image",
  priceRaw: 0.19,
  qualities: ["auto", "low", "medium", "high"],
  resolutions: [],
};
const orModel = (id: string, name: string, price: number | null, over: Partial<ImageModel> = {}): ImageModel => ({
  id,
  provider: "openrouter",
  name,
  maxReferences: 4,
  maxN: 1,
  wide: true,
  pricePerImage: price,
  priceUnit: "token",
  priceRaw: price,
  qualities: [],
  resolutions: [],
  ...over,
});
const OR_MODELS = [orModel("black-forest-labs/flux-cheap", "Flux cheap", 0.01), orModel("google/gemini-2.5-flash-image", "Nano Banana", 0.039), orModel("no/refs", "No refs", 0.001, { maxReferences: 0 })];

interface RenderCall {
  spec: ThumbSpec;
  count?: number;
  startIdx?: number;
  hints?: string[];
  templateCover?: string | null;
  /** Variants already saved in the database when this render started. */
  savedBefore: number;
}

function thumbStubs(opts: { openai?: boolean; openrouter?: boolean; fail?: number[]; onRender?: (i: number) => void } = {}) {
  const calls = { renders: [] as RenderCall[], recorded: [] as { variants: number; scope: string; property: string | null | undefined }[] };
  setToolServiceOverrides({
    listImageModels: async () => ({ models: [GPT, ...OR_MODELS], openaiConfigured: opts.openai ?? true, openrouterConfigured: opts.openrouter ?? false, stale: false }),
    renderThumbVariants: async (o) => {
      const i = o.startIdx ?? 0;
      const projectId = String((await db.query<{ id: string }>("SELECT id FROM thumb_projects ORDER BY created_at DESC LIMIT 1")).rows[0]?.id);
      const saved = (await getProject(projectId))?.variants.length ?? -1;
      calls.renders.push({ spec: o.spec, count: o.count, startIdx: o.startIdx, hints: o.hints, templateCover: o.templateCover, savedBefore: saved });
      opts.onRender?.(i);
      if (opts.fail?.includes(i)) return { results: [], errors: [`Variation ${i + 1}: refused by the model`], provider: "openai", model: o.spec.modelId };
      return {
        results: [{ idx: i, imageUrl: `/api/thumbs/file?name=generated%2Fv${i}.png`, prompt: `prompt ${i}`, meta: { model: o.spec.modelId } }],
        errors: [],
        provider: "openai",
        model: o.spec.modelId,
      };
    },
    recordThumb: async (project, scope, property) => {
      calls.recorded.push({ variants: project?.variants ?? 0, scope, property });
    },
  });
  return calls;
}

type Card = Omit<RunChoice, "id" | "tool">;

/**
 * A reporter that answers every choice card with `answer` (plus each field's default, as the server
 * does) and every confirm with `approve`. The render card is the image spend (`spend`), so
 * `approve` false cancels it — the user's no on that card.
 */
function cards(answer: Record<string, string> | null = {}, approve = true) {
  const log = { order: [] as string[], choices: [] as Card[], confirms: [] as Omit<RunConfirm, "id" | "tool">[], artifacts: [] as (Omit<RunArtifact, "id"> & { id?: string })[], statuses: [] as string[] };
  const report = {
    status(text: string) {
      log.statuses.push(text);
    },
    artifact(a: Omit<RunArtifact, "id"> & { id?: string }) {
      log.artifacts.push(a);
    },
    async confirm(c: Omit<RunConfirm, "id" | "tool">) {
      log.order.push(`confirm:${c.spend}`);
      log.confirms.push(c);
      return approve;
    },
    async choose(c: Card) {
      log.order.push(c.spend ? `render:${c.spend}` : `choice:${c.title}`);
      log.choices.push(c);
      if (answer === null || (c.spend && !approve)) return null;
      const keys = new Set(c.fields.map((f) => f.key));
      return { ...Object.fromEntries(c.fields.map((f) => [f.key, f.default])), ...Object.fromEntries(Object.entries(answer).filter(([k]) => keys.has(k))) };
    },
  };
  return { report, log };
}

const field = (card: Card, key: string) => {
  const f = card.fields.find((x) => x.key === key);
  assert.ok(f, `the card has a ${key} field`);
  return f!;
};

const projectRow = async (id: string) =>
  (await db.query<{ status: string; property: string | null; error: string | null }>("SELECT status, property, error FROM thumb_projects WHERE id=$1", [id])).rows[0];

describe("create_thumbnail", () => {
  it("asks the setup first, then the look on the spend card with the model and its price, then renders one variation at a time", async () => {
    const calls = thumbStubs();
    const { report, log } = cards({ template: TEMPLATE!.id });
    const res = await runTool("create_thumbnail", { title: "Fix your SEO in 10 minutes", topic: "a fast technical SEO checklist" }, ctxFor({ report }));
    assertWithinBudget(res);
    assert.deepEqual(log.order, ["choice:Set up your thumbnail", "render:image"]);
    assert.equal(log.confirms.length, 0, "the render card IS the spend: no second card");

    const setup = log.choices[0];
    assert.deepEqual(setup.fields.map((f) => [f.key, f.kind]), [
      ["template", "gallery"],
      ["brand", "brand"],
      ["colors", "palette"],
      ["headline", "text"],
      ["subtitle", "text"],
      ["variations", "single"],
    ]);
    const template = field(setup, "template");
    assert.equal(template.default, "none");
    const tile = template.options.find((o) => o.id === TEMPLATE!.id)!;
    assert.equal(tile.imageUrl, "/api/thumbs/file?name=youtube%2Fabc123.jpg");
    assert.equal(tile.label, "Big red arrow");
    assert.equal(field(setup, "brand").default, `brand:${KELMIO}`);
    assert.equal(field(setup, "colors").default, "brand");
    assert.equal(field(setup, "colors").allowCustom, true);
    const headline = field(setup, "headline");
    assert.equal(headline.default, "Fix your SEO in 10 minutes");
    assert.equal(headline.maxLength, 88, "80 for the line, room for the stars");
    assert.match(headline.hint ?? "", /Up to ~6 words reads best\. Put \*stars\* around a word to make it pop/);
    assert.equal(field(setup, "subtitle").default, "");
    assert.equal(field(setup, "variations").default, "3");
    assert.deepEqual(field(setup, "variations").options.map((o) => o.id), ["1", "2", "3", "4"]);

    // The render card: the builder's look options with its defaults, every one a row of chips, and
    // the spend — the real model and what it costs.
    const look = log.choices[1];
    assert.equal(look.spend, "image");
    assert.match(look.title, /^Render 3 thumbnail variations for “Fix your SEO in 10 minutes”$/);
    assert.match(look.detail ?? "", /^3 images with GPT Image 2 on your OpenAI key: about \$0\.57 for 3 \(\$0\.19 an image at high quality\), less at medium or low quality\./);
    assert.equal(look.submitLabel, "Render 3 variations");
    assert.deepEqual(look.fields.map((f) => [f.key, f.default]), [
      ["quality", "medium"],
      ["style", "photoreal"],
      ["position", "center-left"],
      ["effect", "outline"],
      ["case", "upper"],
      ["size", "16:9"],
    ]);
    for (const f of [...look.fields, field(setup, "variations")]) assert.ok(chipField(f as RunChoiceField), `${f.key} is drawn as chips`);
    assert.deepEqual(field(look, "quality").options.map((o) => o.id), ["low", "medium", "high"], "gpt-image-2's own, without auto");
    assert.deepEqual(field(look, "style").options.map((o) => o.id), ["photoreal", "3d", "hypersaturated", "minimal", "gaming", "documentary", "cartoon"]);
    assert.ok(!field(look, "position").options.some((o) => o.id === "bottom-right"), "YouTube's duration badge sits there");
    assert.equal(field(look, "position").options.length, 8);
    assert.ok(!field(look, "effect").options.some((o) => o.id === "none"), "Plain paints as the outline anyway");
    assert.deepEqual(field(look, "case").options.map((o) => o.label), ["ALL CAPS", "Title Case", "Sentence case", "lowercase"]);
    // The size is on the card, 16:9 unless the model suggested another.
    assert.deepEqual(field(look, "size").options.map((o) => [o.id, o.label]), [
      ["16:9", "16:9 YouTube"],
      ["9:16", "9:16 Shorts / Reels"],
      ["1:1", "1:1 square"],
    ]);

    // One render per variation, each with its own composition, each saved before the next starts.
    assert.deepEqual(calls.renders.map((r) => [r.count, r.startIdx, r.savedBefore]), [[1, 0, 0], [1, 1, 1], [1, 2, 2]]);
    assert.deepEqual(calls.renders.map((r) => r.hints), [[VARIANT_HINTS[0]], [VARIANT_HINTS[1]], [VARIANT_HINTS[2]]]);
    assert.equal(calls.renders[0].templateCover, "/api/thumbs/file?name=youtube%2Fabc123.jpg");
    const spec = calls.renders[0].spec;
    assert.deepEqual(spec.persons, [], "no invented person: chat has no photo");
    assert.equal(spec.title, "Fix your SEO in 10 minutes");
    assert.equal(spec.templateId, TEMPLATE!.id);
    assert.deepEqual(spec.textStyle.colors, ["#14532d", "#22c55e", "#f5f5f4"], "the brand's colours");
    assert.equal(spec.textStyle.font, "Inter", "the brand's font, as free text");
    assert.equal(spec.matchTemplate.colors, false);
    assert.equal(spec.modelId, "gpt-image-2");
    assert.equal(spec.provider, "openai");
    assert.equal(spec.aspectRatio, "16:9");
    assert.match(spec.background.prompt, /a fast technical SEO checklist/);
    // The builder's defaults, as the card preselected them.
    assert.equal(spec.extras.stylePreset, "photoreal");
    assert.equal(spec.textStyle.position, "center-left");
    assert.equal(spec.textStyle.effect, "outline");
    assert.equal(spec.textStyle.textCase, "upper");
    assert.equal(spec.textStyle.subtitle, "");
    assert.deepEqual(spec.textStyle.emphasis, []);
    assert.equal(spec.quality, "medium");

    // Saved, filed under the chat's property, finished, recorded, and put up as a card.
    const projectId = String((res.raw as { projectId: string }).projectId);
    const row = await projectRow(projectId);
    assert.equal(row.status, "ready");
    assert.equal(row.property, KELMIO);
    assert.equal((await getProject(projectId))!.variants.length, 3);
    assert.deepEqual(calls.recorded, [{ variants: 3, scope: "kelmio.example", property: KELMIO }]);
    assert.deepEqual(log.artifacts, [
      {
        id: `thumbnail:${projectId}`,
        kind: "image",
        title: "Fix your SEO in 10 minutes",
        href: `/ai/thumbnails/${projectId}`,
        preview: { imageUrl: "/api/thumbs/file?name=generated%2Fv0.png" },
      },
    ]);
    assert.match(res.summary.headline, /^Made 3 thumbnail variations for “Fix your SEO in 10 minutes”$/);
    assert.match(res.summary.note ?? "", /template: Big red arrow; brand: Kelmio; colours: Kelmio's brand colours; 16:9 \(YouTube\); GPT Image 2 at medium quality/);
    assert.match(res.summary.note ?? "", /Look: Photoreal; text centre left, thick outline, ALL CAPS/);
    assert.deepEqual(log.statuses, ["Rendering variation 1 of 3", "Rendering variation 2 of 3", "Rendering variation 3 of 3"]);
  });

  it("maps another property's brand, a custom palette capped at four colours, the edited headline and the count", async () => {
    const calls = thumbStubs();
    const { report, log } = cards({ brand: `brand:${CLIENT}`, colors: "custom:#111111,#222222,#333333,#444444,#555555", headline: "SEO in 10 min", variations: "2" });
    const res = await runTool("create_thumbnail", { title: "Fix your SEO", ratio: "9:16" }, ctxFor({ report }));
    assert.match(log.choices[1].title, /^Render 2 thumbnail variations for “SEO in 10 min”$/);
    assert.equal(calls.renders.length, 2);
    const spec = calls.renders[0].spec;
    assert.deepEqual(spec.textStyle.colors, ["#111111", "#222222", "#333333", "#444444"]);
    assert.equal(spec.textStyle.font, "Poppins", "the picked brand's font");
    assert.equal(spec.title, "SEO in 10 min");
    assert.equal(spec.aspectRatio, "9:16");
    assert.equal(spec.templateId, null);
    assert.match(res.summary.note ?? "", /brand: Client Co; colours: your colours/);
  });

  it("the size: the model's suggestion is preselected, the user's pick is what renders", async () => {
    let calls = thumbStubs();
    let got = cards({});
    await runTool("create_thumbnail", { title: "Fix your SEO", ratio: "9:16" }, ctxFor({ report: got.report }));
    assert.equal(field(got.log.choices[1], "size").default, "9:16");
    assert.equal(calls.renders[0].spec.aspectRatio, "9:16");
    calls = thumbStubs();
    got = cards({ size: "1:1" });
    const res = await runTool("create_thumbnail", { title: "Fix your SEO", ratio: "9:16" }, ctxFor({ report: got.report }));
    assert.equal(calls.renders[0].spec.aspectRatio, "1:1", "the user's pick wins over the model's");
    assert.match(res.summary.note ?? "", /; 1:1 \(square\); /);
    // An odd suggestion falls back to 16:9 on the card.
    calls = thumbStubs();
    got = cards({});
    await runTool("create_thumbnail", { title: "Fix your SEO", ratio: "4:3" }, ctxFor({ report: got.report }));
    assert.equal(field(got.log.choices[1], "size").default, "16:9");
  });

  it("says what the colours really are when Brand colours could not be used", async () => {
    thumbStubs();
    const noBrand = await runTool("create_thumbnail", { title: "Big wins" }, ctxFor({ report: cards({ template: TEMPLATE!.id, brand: "none", colors: "brand" }).report }));
    assert.match(noBrand.summary.note ?? "", /colours: the template's colours \(Brand colours was picked with no brand\);/);
    thumbStubs();
    const neither = await runTool("create_thumbnail", { title: "Big wins" }, ctxFor({ report: cards({ brand: "none", colors: "brand" }).report }));
    assert.match(neither.summary.note ?? "", /colours: the image model's own pick \(Brand colours was picked with no brand\);/);
  });

  it("template colours copy the template's palette; with the brand's colours the cap is four", async () => {
    let calls = thumbStubs();
    await runTool("create_thumbnail", { title: "Big wins" }, ctxFor({ report: cards({ template: TEMPLATE!.id, brand: "none", colors: "template" }).report }));
    assert.equal(calls.renders[0].spec.matchTemplate.colors, true);
    assert.deepEqual(calls.renders[0].spec.textStyle.colors, []);
    assert.equal(calls.renders[0].spec.textStyle.font, "bold");
    calls = thumbStubs();
    await runTool("create_thumbnail", { title: "Big wins" }, ctxFor({ report: cards({ brand: `brand:${CLIENT}`, colors: "brand" }).report }));
    assert.deepEqual(calls.renders[0].spec.textStyle.colors, ["#1d4ed8", "#f97316", "#0f172a", "#e11d48"]);
  });

  it("Stop between variations renders no further one, keeps what was made, and never leaves the project generating", async () => {
    const controller = new AbortController();
    const calls = thumbStubs({ onRender: (i) => i === 1 && controller.abort() });
    const res = await runTool("create_thumbnail", { title: "Stop me" }, ctxFor({ report: cards({ variations: "4" }).report, signal: controller.signal }));
    assert.equal(res.summary.headline, "Stopped.");
    // runTool answers at once on Stop; the tool notices before the next render and finishes up.
    for (let i = 0; i < 50 && (await db.query("SELECT 1 FROM thumb_projects WHERE title='Stop me' AND status='generating'")).rows.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(calls.renders.length, 2);
    const id = (await db.query<{ id: string }>("SELECT id FROM thumb_projects WHERE title='Stop me'")).rows[0].id;
    assert.equal((await projectRow(id)).status, "ready");
    assert.equal((await getProject(id))!.variants.length, 2, "both variations already paid for are saved");
  });

  it("two failures in a row end it; with nothing made the project is marked error and the user told", async () => {
    const calls = thumbStubs({ fail: [0, 1, 2] });
    const res = await runTool("create_thumbnail", { title: "Never works" }, ctxFor({ report: cards({}).report }));
    assert.equal(calls.renders.length, 2);
    assert.match(res.summary.headline, /^No thumbnail variation could be rendered: Variation 1: refused by the model/);
    const id = (await db.query<{ id: string }>("SELECT id FROM thumb_projects WHERE title='Never works'")).rows[0].id;
    const row = await projectRow(id);
    assert.equal(row.status, "error");
    assert.match(row.error ?? "", /refused by the model/);
    assert.equal(calls.recorded.length, 0, "nothing for the Brain when nothing was made");
  });

  it("no image key: a hint to Settings before any card", async () => {
    const calls = thumbStubs({ openai: false, openrouter: false });
    const { report, log } = cards({});
    const res = await runTool("create_thumbnail", { title: "Anything" }, ctxFor({ report }));
    assert.match(res.summary.headline, /^A thumbnail needs an image model — add an OpenAI API key \(or an OpenRouter key\) in Settings/);
    assert.equal(res.summary.link?.href, "/settings");
    assert.deepEqual(log.order, []);
    assert.equal(calls.renders.length, 0);
  });

  it("declining the spend saves nothing and renders nothing", async () => {
    const calls = thumbStubs();
    const before = Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM thumb_projects")).rows[0].n);
    const res = await runTool("create_thumbnail", { title: "Declined" }, ctxFor({ report: cards({}, false).report }));
    assert.match(res.summary.headline, /^Skipped: Render 3 thumbnail variations/);
    assert.equal(calls.renders.length, 0);
    assert.equal(Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM thumb_projects")).rows[0].n), before);
  });

  it("with only an OpenRouter key it picks a wide model that takes references, and says so on the card", async () => {
    assert.equal(thumbModel({ models: [GPT, ...OR_MODELS], openaiConfigured: false, openrouterConfigured: true })!.id, "google/gemini-2.5-flash-image");
    assert.equal(thumbModel({ models: [GPT, OR_MODELS[0]], openaiConfigured: false, openrouterConfigured: true })!.id, "black-forest-labs/flux-cheap");
    assert.equal(thumbModel({ models: [GPT, ...OR_MODELS], openaiConfigured: true, openrouterConfigured: true })!.id, "gpt-image-2");
    assert.equal(thumbModel({ models: [GPT, ...OR_MODELS], openaiConfigured: false, openrouterConfigured: false }), null);
    const calls = thumbStubs({ openai: false, openrouter: true });
    const { report, log } = cards({ variations: "1" });
    await runTool("create_thumbnail", { title: "Cheap and wide" }, ctxFor({ report }));
    assert.match(log.choices[1].detail ?? "", /^1 image with Nano Banana through OpenRouter: about ≈\$0\.039 for 1 \(≈\$0\.039 an image\)\./);
    assert.ok(!log.choices[1].fields.some((f) => f.key === "quality"), "a model that takes no quality gets no quality chips");
    assert.equal(calls.renders[0].spec.provider, "openrouter");
    assert.equal(calls.renders[0].spec.modelId, "google/gemini-2.5-flash-image");
  });

  it("nobody chose: nothing saved, nothing spent", async () => {
    const calls = thumbStubs();
    const { report, log } = cards(null);
    const res = await runTool("create_thumbnail", { title: "Ghost" }, ctxFor({ report }));
    assert.match(res.summary.headline, /^Not started: Set up your thumbnail/);
    assert.deepEqual(log.order, ["choice:Set up your thumbnail"]);
    assert.equal(calls.renders.length, 0);
  });
});

describe("create_thumbnail: the builder's options", async () => {
  const { starredWords, starWords, styleOf, positionOf, effectOf, caseOf, qualityOptions } = await import("../thumbnail");

  it("the model's options preselect the cards; the user's picks — look, text, quality, subtitle, starred words — reach the ThumbSpec", async () => {
    let calls = thumbStubs();
    let got = cards({});
    await runTool(
      "create_thumbnail",
      { title: "Fix your SEO in 10 minutes", emphasis: ["SEO"], subtitle: "A checklist", style: "3d", text_position: "top-right", effect: "neon", case: "title", quality: "high" },
      ctxFor({ report: got.report }),
    );
    assert.equal(field(got.log.choices[0], "headline").default, "Fix your *SEO* in 10 minutes", "the emphasis is starred in the headline");
    assert.equal(field(got.log.choices[0], "subtitle").default, "A checklist");
    assert.deepEqual(got.log.choices[1].fields.map((f) => [f.key, f.default]), [
      ["quality", "high"],
      ["style", "3d"],
      ["position", "top-right"],
      ["effect", "neon"],
      ["case", "title"],
      ["size", "16:9"],
    ]);
    // The defaults taken as they stand: the starred word is the headline's highlight.
    let spec = calls.renders[0].spec;
    assert.equal(spec.title, "Fix your SEO in 10 minutes", "no stars on the image");
    assert.deepEqual(spec.textStyle.emphasis, [{ id: "h1", target: "headline", text: "SEO", treatment: "highlight", color: "" }]);
    assert.equal(spec.quality, "high");

    calls = thumbStubs();
    got = cards({ headline: "Fix *your* SEO *fast*", subtitle: "In *10* minutes", style: "cartoon", position: "bottom-center", effect: "3d", case: "sentence", quality: "low", size: "1:1" });
    const res = await runTool("create_thumbnail", { title: "Fix your SEO in 10 minutes" }, ctxFor({ report: got.report }));
    spec = calls.renders[0].spec;
    assert.equal(spec.title, "Fix your SEO fast");
    assert.equal(spec.textStyle.subtitle, "In 10 minutes");
    assert.deepEqual(
      spec.textStyle.emphasis.map((e) => [e.target, e.text, e.treatment]),
      [
        ["headline", "your", "highlight"],
        ["headline", "fast", "highlight"],
        ["subtitle", "10", "highlight"],
      ],
    );
    assert.equal(spec.extras.stylePreset, "cartoon");
    assert.equal(spec.textStyle.position, "bottom-center");
    assert.equal(spec.textStyle.effect, "3d");
    assert.equal(spec.textStyle.textCase, "sentence");
    assert.equal(spec.textStyle.subtitleFont, "condensed");
    assert.equal(spec.quality, "low");
    assert.equal(spec.aspectRatio, "1:1");
    assert.match(res.summary.note ?? "", /GPT Image 2 at low quality/);
    assert.match(res.summary.note ?? "", /Look: Cartoon; text bottom centre, extruded 3d, Sentence case/);
    assert.match(res.summary.note ?? "", /Headline on the image: “Fix your SEO fast”, subtitle “In 10 minutes”; highlighted: “your”, “fast”, “10”/);
  });

  it("bottom right is offered only when it was asked for; Plain is the outline; aliases map to the builder's ids", async () => {
    thumbStubs();
    const got = cards({});
    await runTool("create_thumbnail", { title: "Corner text", text_position: "bottom right", effect: "plain", style: "illustration", case: "ALL CAPS" }, ctxFor({ report: got.report }));
    const look = got.log.choices[1];
    assert.equal(field(look, "position").default, "bottom-right");
    assert.equal(field(look, "position").options.length, 9);
    assert.equal(field(look, "effect").default, "outline");
    assert.equal(field(look, "style").default, "cartoon");
    assert.equal(field(look, "case").default, "upper");

    assert.equal(styleOf("3D render"), "3d");
    assert.equal(styleOf("Minimal editorial"), "minimal");
    assert.equal(styleOf("nonsense"), "photoreal");
    assert.equal(positionOf("top"), "top-center");
    assert.equal(positionOf("left"), "center-left");
    assert.equal(positionOf("middle centre"), "center");
    assert.equal(positionOf("somewhere"), "center-left");
    assert.equal(effectOf("Neon tube"), "neon");
    assert.equal(effectOf("drop shadow"), "shadow");
    assert.equal(caseOf("lowercase"), "lower");
    assert.deepEqual(qualityOptions({ qualities: ["auto", "low", "medium", "high"] }), ["low", "medium", "high"]);
    assert.deepEqual(qualityOptions({ qualities: ["low", "medium"] }), ["low", "medium"]);
    assert.deepEqual(qualityOptions({ qualities: [] }), []);
  });

  it("starred words: stars come off the image, stray ones are dropped, at most four, and the model's words are starred once", () => {
    assert.deepEqual(starredWords("Fix *SEO* **fast** now", 80), { text: "Fix SEO fast now", words: ["SEO", "fast"] });
    assert.deepEqual(starredWords("Only * one stray", 80), { text: "Only one stray", words: [] });
    assert.deepEqual(starredWords("*a* *b* *c* *d* *e*", 80).words, ["a", "b", "c", "d"]);
    assert.equal(starWords("Fix your SEO in 10 minutes", ["seo", "minutes", "absent"]), "Fix your *SEO* in 10 *minutes*");
    assert.equal(starWords("Fix your SEO", ["Fix your", "your"]), "*Fix your* SEO", "a word inside a starred stretch is not starred again");
  });

  it("where no choice card can be shown: a plain confirm card stands in for the render card, and a refusal spends nothing", async () => {
    // A reporter that can confirm but not show choice cards (a legacy surface): the defaults stand,
    // and the spend is still asked.
    let calls = thumbStubs();
    const confirms: string[] = [];
    const legacy = {
      status() {},
      artifact() {},
      async confirm(c: Omit<RunConfirm, "id" | "tool">) {
        confirms.push(`${c.spend}:${c.title}`);
        return true;
      },
    };
    const res = await runTool("create_thumbnail", { title: "Legacy surface", style: "gaming" }, ctxFor({ report: legacy }));
    assert.deepEqual(confirms, ["image:Render 3 thumbnail variations for “Legacy surface”"]);
    assert.equal(calls.renders.length, 3);
    assert.equal(calls.renders[0].spec.extras.stylePreset, "gaming", "the model's option stands as the default");
    assert.match(res.summary.headline, /^Made 3 thumbnail variations/);

    // canAsk false: nobody can answer, so nothing is spent and it says so (not "declined").
    calls = thumbStubs();
    const unaskable = { ...legacy, canAsk: false, async confirm() { return false; } };
    const no = await runTool("create_thumbnail", { title: "Nobody to ask" }, ctxFor({ report: unaskable }));
    assert.match(no.summary.headline, /^Not run: Render 3 thumbnail variations for “Nobody to ask” — it uses image generation and this chat cannot ask the user first/);
    assert.equal(calls.renders.length, 0);

    // Past the answer's limit of paid calls the render card is not shown: "the limit", not "declined".
    calls = thumbStubs();
    const limited = {
      ...legacy,
      overSpendLimit: () => true,
      async choose(c: Card) {
        return c.spend ? null : Object.fromEntries(c.fields.map((f) => [f.key, f.default]));
      },
    };
    const limit = await runTool("create_thumbnail", { title: "Over the limit" }, ctxFor({ report: limited }));
    assert.match(limit.summary.headline, /^Not run: Render 3 thumbnail variations .* as many calls that spend credits as one answer may/);
    assert.equal(calls.renders.length, 0);
  });
});
