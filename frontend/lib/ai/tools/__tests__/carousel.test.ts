// create_carousel against a REAL PGlite (./harness) with the carousel job, the slide painter, the
// script reviser and the PDF print stubbed: the setup card comes first (template, brand, colours,
// size, slide count — before any spend card), its answers reach the job as the Carousels page sends
// them (a user template, another property's Brand Voice, a custom palette), the script is shown
// for approval before any image (approve / edit read back / revise / cancel), slides are painted
// only after that yes, the LinkedIn PDF comes out as a "pdf" card (or a print-view card without the
// browser to print with), and Stop ends the painting. Plus the Markdown script round trip, resolveBrand
// reading the picked brand.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertWithinBudget, ctxFor, db, setToolServiceOverrides } from "./harness";
import type { CarouselJobInput } from "../../../carousels/jobs";
import type { CarouselPdfResult } from "../../../carousels/pdf";
import type { CarouselDoc } from "../../../carousels/types";
import type { RunArtifact, RunChoice, RunConfirm } from "../../agent/protocol";

const { runTool } = await import("../registry");
const { MAX_REVISIONS, parseScriptMarkdown, scriptMarkdown } = await import("../carousel");
const { saveTemplate } = await import("../../../carousels/templates-store");
const { resolveBrand } = await import("../../../carousels/jobs");
const { CAROUSEL_TEMPLATES, builtInTemplate } = await import("../../../carousels/templates");

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/* ───────────────────────────── fixtures ───────────────────────────── */

const KELMIO = "sc-domain:kelmio.example";
const CLIENT = "sc-domain:client.com";

async function seedBrain(property: string, over: { name: string; status?: string; brand: string[]; neutral?: string; font: string; logo: string | null; oneLiner: string }) {
  await db.query(
    `INSERT INTO brand_brains (property, name, status, one_liner, colors, fonts, logo_url, built_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7, now())
     ON CONFLICT (property) DO UPDATE SET name=EXCLUDED.name, status=EXCLUDED.status, one_liner=EXCLUDED.one_liner,
       colors=EXCLUDED.colors, fonts=EXCLUDED.fonts, logo_url=EXCLUDED.logo_url`,
    [
      property,
      over.name,
      over.status ?? "ready",
      over.oneLiner,
      JSON.stringify({ brand: over.brand.map((hex) => ({ hex, name: hex })), neutrals: over.neutral ? [{ hex: over.neutral, name: "n" }] : [], semantic: [], gradients: [] }),
      JSON.stringify({ sans: over.font, families: [{ family: over.font, role: "body" }] }),
      over.logo,
    ],
  );
}

await seedBrain(KELMIO, { name: "Kelmio", brand: ["#14532d", "#22c55e"], neutral: "#f5f5f4", font: "Inter", logo: "/api/brand/logo?site=kelmio.example", oneLiner: "Plain-spoken SEO tips" });
await seedBrain(CLIENT, { name: "Client Co", brand: ["#1d4ed8"], neutral: "#fafafa", font: "Poppins", logo: "https://cdn.client.example/logo.png", oneLiner: "A client's brand" });
await seedBrain("sc-domain:draft.com", { name: "Half built", status: "building", brand: ["#ff0000"], font: "Arial", logo: null, oneLiner: "" });

const OWN = await saveTemplate({
  id: "u-abcd1234",
  name: "My agency style",
  topic: "Agency tips",
  hook: "Stop doing this",
  style: "cream paper with black serif",
  colors: ["#F3EEE2", "#111111"],
  slides: 5,
  cover: "/api/carousels/file?name=u-abcd1234%2F1.png",
  imagePrompt: "Cream paper texture, black serif headline, one red underline.",
  bodyPrompt: "Cream paper, numbered list in black serif.",
  preset: "magazine-serif",
});
assert.ok(OWN, "the user template is saved in PGlite");

const BOLD = builtInTemplate("bold-editorial-notes")!;
const DOC_ID = "c0ffee00-0000-4000-8000-000000000001";

function docFor(input: CarouselJobInput): CarouselDoc {
  const n = input.slideCount;
  return {
    id: DOC_ID,
    seq: 7,
    property: input.property,
    title: input.title || "Site audits in slides",
    presetId: input.presetId,
    ratio: input.ratio,
    slideCount: n,
    quality: input.quality,
    source: input.source,
    brand: input.brand,
    credit: input.credit,
    slides: Array.from({ length: n }, (_, i) => ({
      id: `s${i}`,
      index: i,
      role: i === 0 ? "hook" : i === n - 1 ? "cta" : "body",
      headline: `Slide ${i + 1} headline`,
      body: i === 0 ? "" : `Point ${i + 1} / a second line`,
      visual: "bold type",
      imagePrompt: "",
      imageUrl: null,
      status: "draft",
    })),
  };
}

const PDF_OK: CarouselPdfResult = {
  ok: true,
  libraryId: "lib-pdf-1",
  librarySeq: 12,
  title: "Site audits in slides — LinkedIn PDF",
  fileName: "site-audits-in-slides-linkedin.pdf",
  pages: 6,
  bytes: 4096,
  downloadHref: "/api/library/file?id=lib-pdf-1&download=1",
  viewHref: "/library/item/12",
  skipped: [],
  reused: false,
};

interface Calls {
  started: CarouselJobInput[];
  rendered: number[];
  updated: CarouselDoc["slides"][];
  revised: { notes: string; headlines: string[] }[];
  pdf: { id: string; scope: unknown }[];
  /** How many slides had been painted when each approval card went up. */
  renderedAtApproval: number[];
}

function carouselStubs(opts: { image?: boolean; pdf?: CarouselPdfResult; onRender?: (i: number) => void; revise?: "ok" | "fail" } = {}) {
  const calls: Calls = { started: [], rendered: [], updated: [], revised: [], pdf: [], renderedAtApproval: [] };
  let doc: CarouselDoc | null = null;
  const state = { id: "job-c1", status: "running" as "running" | "done" | "error", phase: "Writing slide scripts", done: 1, total: 3, startedAt: Date.now(), doc: undefined as CarouselDoc | undefined };
  setToolServiceOverrides({
    aiConfigured: async () => true,
    imageConfigured: async () => opts.image ?? true,
    pollMs: 1,
    sleep: async () => {
      Object.assign(state, { status: "done", phase: "Ready", done: 3, doc });
    },
    startCarouselJob: (input) => {
      calls.started.push(input);
      doc = docFor(input);
      return "c0ffee00-0000-4000-8000-0000000000aa";
    },
    getCarouselJob: () => state as never,
    getCarousel: async () => doc,
    updateCarousel: async (_id, patch) => {
      if (patch.slides) calls.updated.push(patch.slides);
      doc = { ...doc!, ...patch } as CarouselDoc;
      return doc;
    },
    reviseCarouselSlides: async (input) => {
      calls.revised.push({ notes: input.notes, headlines: input.slides.map((s) => s.headline) });
      if (opts.revise === "fail") return null;
      return input.slides.map((_, i) => ({ headline: `Revised ${i + 1} (round ${calls.revised.length})`, body: "Tighter copy", visual: "new visual" }));
    },
    renderCarouselSlide: async (_id, i) => {
      calls.rendered.push(i);
      opts.onRender?.(i);
      const slides = doc!.slides.slice();
      slides[i] = { ...slides[i], imageUrl: `/api/carousels/img?name=${i}.png`, status: "ready" };
      doc = { ...doc!, slides };
      return { url: slides[i].imageUrl!, slide: slides[i], doc };
    },
    exportCarouselPdf: async (id, o) => {
      calls.pdf.push({ id, scope: o.scope });
      return opts.pdf ?? PDF_OK;
    },
  });
  return calls;
}

/* ───────────────────────────── a run that shows cards ───────────────────────────── */

type Card = Omit<RunChoice, "id" | "tool">;
type Answer = Record<string, string> | null | ((card: Card) => Record<string, string> | null);

/**
 * A reporter that can show choice cards as well as confirms: each card is answered from `answers`
 * in turn (none left = every field's default). Like the server, an answer that leaves a key out
 * keeps that field's default.
 */
function cards(answers: Answer[] = [], opts: { confirm?: (c: Omit<RunConfirm, "id" | "tool">) => boolean; onCard?: (card: Card) => void } = {}) {
  const queue = [...answers];
  const log = {
    order: [] as string[],
    choices: [] as Card[],
    confirms: [] as Omit<RunConfirm, "id" | "tool">[],
    artifacts: [] as (Omit<RunArtifact, "id"> & { id?: string })[],
    statuses: [] as { text: string; done?: number; total?: number }[],
  };
  const report = {
    status(text: string, done?: number, total?: number) {
      log.statuses.push({ text, done, total });
    },
    artifact(a: Omit<RunArtifact, "id"> & { id?: string }) {
      log.artifacts.push(a);
    },
    async confirm(c: Omit<RunConfirm, "id" | "tool">) {
      log.order.push(`confirm:${c.spend}`);
      log.confirms.push(c);
      return opts.confirm ? opts.confirm(c) : true;
    },
    async choose(c: Card) {
      log.order.push(c.preview ? "approval" : `choice:${c.title}`);
      log.choices.push(c);
      opts.onCard?.(c);
      const next = queue.length ? queue.shift() : undefined;
      const answer = typeof next === "function" ? next(c) : next;
      if (answer === null) return null;
      return { ...Object.fromEntries(c.fields.map((f) => [f.key, f.default])), ...(answer ?? {}) };
    },
  };
  return { report, log };
}

/** The cards the chat shows: one per id, the latest announcement of each (runState / turn.ts keep them by id). */
const shown = (log: { artifacts: (Omit<RunArtifact, "id"> & { id?: string })[] }) => [...new Map(log.artifacts.map((a) => [a.id, a])).values()];

const field = (card: Card, key: string) => {
  const f = card.fields.find((x) => x.key === key);
  assert.ok(f, `the card has a ${key} field`);
  return f!;
};

const SETUP_DEFAULTS = {};
const APPROVE = { decision: "approve" };

/* ───────────────────────────── the setup card ───────────────────────────── */

describe("create_carousel: the setup card", () => {
  it("comes first — before any spend card or job — with templates, brands, colours, size and slides", async () => {
    const calls = carouselStubs();
    let startedAtSetup = -1;
    let confirmsAtSetup = -1;
    const { report, log } = cards([SETUP_DEFAULTS, APPROVE], {
      onCard: (c) => {
        if (c.preview) return;
        startedAtSetup = calls.started.length;
        confirmsAtSetup = log.confirms.length;
      },
    });
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assertWithinBudget(res);
    assert.deepEqual(log.order, ["choice:Set up your carousel", "confirm:ai", "approval"]);
    assert.equal(startedAtSetup, 0, "nothing was written before the user set it up");
    assert.equal(confirmsAtSetup, 0, "no spend card before the setup card");

    const setup = log.choices[0];
    assert.match(setup.detail ?? "", /site audits/);
    assert.deepEqual(setup.fields.map((f) => [f.key, f.kind]), [
      ["template", "gallery"],
      ["brand", "brand"],
      ["colors", "palette"],
      ["size", "single"],
      ["slides", "single"],
      ["credit", "text"],
    ]);

    const template = field(setup, "template");
    assert.equal(template.default, "none");
    assert.deepEqual(template.options.map((o) => o.id), ["none", "u-abcd1234", ...CAROUSEL_TEMPLATES.map((t) => t.id)], "the user's own first, then the ones that come with the app");
    const mine = template.options.find((o) => o.id === "u-abcd1234")!;
    assert.equal(mine.imageUrl, "/api/carousels/file?name=u-abcd1234%2F1.png");
    assert.deepEqual(mine.colors, ["#f3eee2", "#111111"]);
    const bold = template.options.find((o) => o.id === BOLD.id)!;
    assert.deepEqual([bold.label, bold.imageUrl], [BOLD.name, "/carousel-refs/bold-editorial-notes/cover.webp"]);

    const brand = field(setup, "brand");
    assert.equal(brand.default, `brand:${KELMIO}`, "this chat's property's Brand Voice is preselected");
    const brandIds = brand.options.map((o) => o.id);
    for (const id of [`brand:${KELMIO}`, `brand:${CLIENT}`, "none"]) assert.ok(brandIds.includes(id), id);
    assert.ok(!brandIds.includes("brand:sc-domain:draft.com"), "ready brands only: the half-built one is left out");
    assert.equal(brandIds.at(-1), "none");
    const kelmio = brand.options.find((o) => o.id === `brand:${KELMIO}`)!;
    assert.deepEqual(kelmio.colors, ["#14532d", "#22c55e"]);
    assert.equal(kelmio.imageUrl, "/api/brand/logo?site=kelmio.example");
    assert.equal(kelmio.detail, "Plain-spoken SEO tips");
    assert.equal(brand.options.find((o) => o.id === `brand:${CLIENT}`)!.imageUrl, undefined, "a logo on another host is never put on the card");

    const colors = field(setup, "colors");
    assert.equal(colors.default, "brand");
    assert.equal(colors.allowCustom, true);
    assert.equal(colors.options.find((o) => o.id === "brand")!.colorsFrom, "brand");
    assert.equal(colors.options.find((o) => o.id === "template")!.colorsFrom, "template");
    const curated = colors.options.filter((o) => o.id.startsWith("palette:"));
    assert.ok(curated.length >= 4 && curated.length <= 6, `${curated.length} curated palettes`);
    for (const p of curated) assert.ok(p.colors!.every((c) => /^#[0-9a-f]{6}$/.test(c)));

    assert.equal(field(setup, "size").default, "4:5");
    assert.match(field(setup, "size").options[0].label, /LinkedIn & Instagram/);
    assert.equal(field(setup, "slides").default, "6");
    assert.deepEqual(field(setup, "slides").options.map((o) => o.id), ["5", "6", "8", "10"]);

    // The defaults: the chat's Brand Voice and its colours, no template.
    const started = calls.started[0];
    assert.equal(started.property, KELMIO);
    assert.equal(started.presetId, "");
    assert.deepEqual(started.brand, { source: "brand-brain", colors: [], property: KELMIO });
    assert.match(res.summary.note ?? "", /template: none \(the style default\); brand: Kelmio; colours: Kelmio's brand colours; 4:5 portrait/);
  });

  it("a user template, another property's brand and a custom palette reach the job as the page sends them", async () => {
    const calls = carouselStubs();
    const { report } = cards([{ template: "u-abcd1234", brand: `brand:${CLIENT}`, colors: "custom:#111111,#ff3b30", size: "1:1", slides: "8" }, APPROVE]);
    const res = await runTool("create_carousel", { topic: "site audits", preset_id: "u-abcd1234" }, ctxFor({ report }));
    const started = calls.started[0];
    assert.equal(started.presetId, "u-abcd1234", "a user template is kept");
    assert.equal(started.source.styleOverride, "Cream paper texture, black serif headline, one red underline.");
    assert.equal(started.source.bodyStyleOverride, "Cream paper, numbered list in black serif.");
    assert.deepEqual(started.source.templateColors, ["#F3EEE2", "#111111"]);
    // The user picked another of their properties' brands: its voice, fonts and logo, their colours.
    assert.deepEqual(started.brand, { source: "brand-brain", colors: ["#111111", "#ff3b30"], property: CLIENT });
    assert.equal(started.property, KELMIO, "the carousel still belongs to this chat's property");
    assert.equal(started.ratio, "1:1");
    assert.equal(started.slideCount, 8);
    assert.match(res.summary.note ?? "", /template: My agency style; brand: Client Co; colours: your colours \(#111111, #ff3b30\); 1:1 square/);
  });

  it("maps every colours choice: the brand's, a curated palette, the template's, and the template's with no template", async () => {
    const cases: { values: Record<string, string>; brand: Record<string, unknown>; presetId: string }[] = [
      {
        values: { template: BOLD.id, brand: `brand:${KELMIO}`, colors: "brand" },
        brand: { source: "brand-brain", colors: [], property: KELMIO },
        presetId: BOLD.id,
      },
      { values: { template: "none", brand: "none", colors: "palette:mono" }, brand: { source: "custom", colors: ["#111111", "#ffffff", "#9ca3af"] }, presetId: "" },
      {
        values: { template: BOLD.id, brand: `brand:${KELMIO}`, colors: "template" },
        brand: { source: "brand-brain", colors: BOLD.colors.map((c) => c.toLowerCase()), property: KELMIO },
        presetId: BOLD.id,
      },
      { values: { template: "quiet-mono", brand: "none", colors: "brand" }, brand: { source: "none", colors: [] }, presetId: "quiet-mono" },
      // No template and "template colours" with a brand: still the Brand Voice (its voice writes the
      // copy, its fonts and logo reach the slides), with the colours left as chosen: none.
      {
        values: { template: "none", brand: `brand:${CLIENT}`, colors: "template" },
        brand: { source: "brand-brain", colors: [], property: CLIENT, colorsChosen: true },
        presetId: "",
      },
    ];
    for (const c of cases) {
      const calls = carouselStubs();
      await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report: cards([c.values, APPROVE]).report }));
      assert.deepEqual(calls.started[0].brand, c.brand, JSON.stringify(c.values));
      assert.equal(calls.started[0].presetId, c.presetId);
      if (c.presetId === BOLD.id) {
        assert.equal(calls.started[0].source.styleOverride, BOLD.imagePrompt, "a built-in sends its style like the page");
        assert.equal(calls.started[0].source.bodyStyleOverride, BOLD.bodyPrompt);
        assert.deepEqual(calls.started[0].source.templateColors, BOLD.colors);
      }
    }
  });

  it("a brand with the style default's colours keeps the brand's voice, fonts and logo — and paints no palette of its own", async () => {
    const calls = carouselStubs();
    const res = await runTool(
      "create_carousel",
      { topic: "site audits" },
      ctxFor({ report: cards([{ template: "none", brand: `brand:${CLIENT}`, colors: "template" }, APPROVE]).report }),
    );
    const sent = calls.started[0].brand;
    // What the job does with it (lib/carousels/jobs.ts runJob): the voice block reads brand-brain +
    // property; resolveBrand fills fonts, logo and name but leaves the chosen (empty) colours.
    const resolved = await resolveBrand(sent, KELMIO);
    assert.equal(resolved.source, "brand-brain");
    assert.equal(resolved.property, CLIENT);
    assert.deepEqual(resolved.colors, [], "no brand palette was picked, so none is painted");
    assert.equal(resolved.fontHeading, "Poppins");
    assert.equal(resolved.logoUrl, "https://cdn.client.example/logo.png");
    assert.equal(resolved.brandName, "Client Co");
    assert.match(res.summary.note ?? "", /template: none \(the style default\); brand: Client Co; colours: the style default's colours;/);
    // "Brand colours" with no brand says what happens instead.
    carouselStubs();
    const noBrand = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report: cards([{ template: "none", brand: "none", colors: "brand" }, APPROVE]).report }));
    assert.match(noBrand.summary.note ?? "", /colours: the style default's colours \(Brand colours was picked with no brand\);/);
  });

  it("nobody chose (Cancel, timeout): nothing is written or spent", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([null]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.match(res.summary.headline, /^Not started: Set up your carousel/);
    assert.equal(log.confirms.length, 0);
    assert.equal(calls.started.length, 0);
  });

  it("declining the script's AI spend writes nothing", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([SETUP_DEFAULTS], { confirm: () => false });
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.match(res.summary.headline, /^Skipped: Write a 6-slide carousel/);
    assert.deepEqual(log.order, ["choice:Set up your carousel", "confirm:ai"]);
    assert.equal(calls.started.length, 0);
  });
});

/* ───────────────────────────── approving the script ───────────────────────────── */

describe("create_carousel: the script is approved before any image", () => {
  it("shows the script as Markdown on the image-spend card, and paints only after Approve", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([SETUP_DEFAULTS, APPROVE], { onCard: (c) => c.preview && calls.renderedAtApproval.push(calls.rendered.length) });
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assertWithinBudget(res);
    assert.deepEqual(calls.renderedAtApproval, [0], "no slide was painted before the approval");
    assert.deepEqual(calls.rendered, [0, 1, 2, 3, 4, 5]);
    assert.ok(!log.confirms.some((c) => c.spend === "image"), "the approval IS the image spend: no second card");

    const approval = log.choices[1];
    assert.equal(approval.title, "Slides for “Site audits in slides”");
    assert.equal(approval.spend, "image");
    assert.equal(approval.submitLabel, "Approve & paint 6 slides");
    assert.equal(approval.preview!.href, `/ai/carousels/${DOC_ID}`);
    assert.match(approval.preview!.markdown, /^## Slide 1 · Cover\n\n\*\*Slide 1 headline\*\*\n\n## Slide 2\n\n\*\*Slide 2 headline\*\*\n\nPoint 2\n\na second line/);
    assert.match(approval.preview!.markdown, /## Slide 6 · Call to action/);
    assert.ok(approval.fields.some((f) => f.key === "edited" && f.editsPreview), "editable in place");

    assert.match(res.summary.headline, /^Made the carousel “Site audits in slides” — 6 slides, 6 of 6 painted$/);
    assert.ok(log.statuses.some((s) => s.text === "Painting slide 3 of 6" && s.done === 2 && s.total === 6));
  });

  it("an edited script is read back into the slides (same count, same roles) and saved before painting", async () => {
    const calls = carouselStubs();
    const edit = (c: Card) => {
      const md = c.preview!.markdown.replace("**Slide 2 headline**", "**Crawl first, fix second**").replace("Point 2\n\na second line", "- Start with the crawl\n- Then fix what blocks indexing");
      return { decision: "approve", edited: md };
    };
    const { report, log } = cards([SETUP_DEFAULTS, edit], { onCard: (c) => c.preview && calls.renderedAtApproval.push(calls.rendered.length) });
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.equal(log.choices.filter((c) => c.preview).length, 1, "a clean edit is painted straight away");
    assert.equal(calls.updated.length, 1);
    const saved = calls.updated[0];
    assert.equal(saved.length, 6);
    assert.deepEqual(saved.map((s) => s.role), ["hook", "body", "body", "body", "body", "cta"]);
    assert.deepEqual(saved.map((s) => s.id), ["s0", "s1", "s2", "s3", "s4", "s5"]);
    assert.equal(saved[1].headline, "Crawl first, fix second");
    assert.equal(saved[1].body, "Start with the crawl / Then fix what blocks indexing");
    assert.equal(saved[2].headline, "Slide 3 headline", "untouched slides keep their copy");
    assert.match(saved[1].imagePrompt, /HEADLINE: "Crawl first, fix second"/, "the stored prompt follows the new copy");
    assert.deepEqual(calls.rendered, [0, 1, 2, 3, 4, 5]);
    assert.match(res.summary.note ?? "", /edited the script before approving/);
  });

  it("a malformed edit is repaired, said, and shown again before anything is painted", async () => {
    const calls = carouselStubs();
    const broken = (c: Card) => ({ decision: "approve", edited: c.preview!.markdown.split("## Slide 5")[0] + "## Slide 9\n\n**One more**\n\n## Extra\n\nStray text" });
    const { report, log } = cards([SETUP_DEFAULTS, broken, APPROVE], { onCard: (c) => c.preview && calls.renderedAtApproval.push(calls.rendered.length) });
    await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    const approvals = log.choices.filter((c) => c.preview);
    assert.equal(approvals.length, 2);
    assert.deepEqual(calls.renderedAtApproval, [0, 0], "nothing painted until the repaired script was approved");
    // "## Slide 9" (out of range) and "## Extra" fill slides 5 and 6 in order; nothing was dropped.
    assert.match(approvals[1].detail ?? "", /Your edit was saved with changes/);
    assert.equal(calls.updated[0][4].headline, "One more");
    assert.equal(calls.updated[0][5].headline, "Stray text");
    assert.deepEqual(calls.rendered, [0, 1, 2, 3, 4, 5]);
  });

  it("Ask for changes rewrites the script with the notes, at most three times", async () => {
    const calls = carouselStubs();
    const revise = { decision: "revise", notes: "Shorter hook, more numbers" };
    const { report, log } = cards([SETUP_DEFAULTS, revise, revise, revise, APPROVE]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.equal(MAX_REVISIONS, 3);
    assert.equal(calls.revised.length, 3);
    assert.equal(calls.revised[0].notes, "Shorter hook, more numbers");
    assert.deepEqual(calls.revised[1].headlines.slice(0, 2), ["Revised 1 (round 1)", "Revised 2 (round 1)"], "each rewrite starts from the last one");
    const approvals = log.choices.filter((c) => c.preview);
    assert.equal(approvals.length, 4);
    assert.match(approvals[1].preview!.markdown, /\*\*Revised 1 \(round 1\)\*\*/, "the next card shows the rewrite");
    const decision = (c: Card) => field(c, "decision").options.map((o) => o.id);
    assert.deepEqual(decision(approvals[2]), ["approve", "revise"]);
    assert.deepEqual(decision(approvals[3]), ["approve"], "after three rewrites only Approve (or Cancel) is left");
    assert.equal(calls.updated.at(-1)![0].headline, "Revised 1 (round 3)");
    assert.deepEqual(calls.rendered, [0, 1, 2, 3, 4, 5]);
    assert.match(res.summary.note ?? "", /rewritten 3 times/);
  });

  it("a rewrite that fails keeps the script and says so on the next card", async () => {
    const calls = carouselStubs({ revise: "fail" });
    const { report, log } = cards([SETUP_DEFAULTS, { decision: "revise", notes: "x" }, APPROVE]);
    await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    const approvals = log.choices.filter((c) => c.preview);
    assert.match(approvals[1].detail ?? "", /rewrite did not work/);
    assert.equal(calls.updated.length, 0);
    assert.equal(calls.rendered.length, 6);
  });

  it("Cancel keeps the unpainted carousel and says how to paint it later", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([SETUP_DEFAULTS, null]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assertWithinBudget(res);
    assert.equal(calls.rendered.length, 0);
    assert.equal(calls.pdf.length, 0);
    assert.match(res.summary.headline, /6 slides, script only — the slides were not approved for painting$/);
    assert.match(res.summary.note ?? "", /no image credits were used.*paint it on its page/);
    assert.deepEqual(shown(log).map((a) => a.kind), ["carousel"], "the saved carousel still gets its card");
  });

  it("no image model: the script is saved with no approval card, and the summary says why", async () => {
    const calls = carouselStubs({ image: false });
    const { report, log } = cards([SETUP_DEFAULTS]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.deepEqual(log.order, ["choice:Set up your carousel", "confirm:ai"]);
    assert.equal(calls.rendered.length, 0);
    assert.match(res.summary.headline, /script only — no image model is set up/);
  });
});

/* ───────────────────────────── the LinkedIn PDF and Stop ───────────────────────────── */

describe("create_carousel: the LinkedIn PDF and Stop", () => {
  it("after painting, files the LinkedIn PDF in the chat's Library and puts it up as a pdf card", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([SETUP_DEFAULTS, APPROVE]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.deepEqual(calls.pdf, [{ id: DOC_ID, scope: "kelmio.example" }]);
    // The carousel's card went up with its script, then again with its painted cover (same id: replaced).
    assert.deepEqual(log.artifacts.map((a) => [a.kind, a.id]), [["carousel", `carousel:${DOC_ID}`], ["carousel", `carousel:${DOC_ID}`], ["pdf", "library:lib-pdf-1"]]);
    assert.equal(log.artifacts[0].preview?.imageUrl, undefined);
    assert.equal(log.artifacts[1].preview?.imageUrl, "/api/carousels/img?name=0.png");
    assert.deepEqual(shown(log).map((a) => a.kind), ["carousel", "pdf"]);
    assert.deepEqual(shown(log)[1], {
      id: "library:lib-pdf-1",
      kind: "pdf",
      title: "Site audits in slides — LinkedIn PDF",
      href: "/library/item/12",
      libraryId: "lib-pdf-1",
      librarySeq: 12,
      preview: { pages: 6, imageUrl: "/api/carousels/img?name=0.png" },
    });
    assert.match(res.summary.note ?? "", /LinkedIn PDF: 6 pages, saved in the Library \(#12\)/);
  });

  it("without a browser to print with, a print-view card stands in: it mints a fresh link per click, so no one-time link is written into the answer", async () => {
    carouselStubs({ pdf: { ok: false, reason: "pdf_unavailable", message: "PDF export needs Chrome, Edge, Brave or Chromium on this computer.", renderUrl: "/api/reports/render/doc1?t=tok" } });
    const { report, log } = cards([SETUP_DEFAULTS, APPROVE]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assertWithinBudget(res);
    assert.deepEqual(shown(log).map((a) => a.kind), ["carousel", "pdf"]);
    assert.deepEqual(shown(log)[1], {
      id: `carousel-pdf:${DOC_ID}`,
      kind: "pdf",
      title: "Site audits in slides — LinkedIn PDF (print view)",
      href: `/ai/carousels/${DOC_ID}`,
      printCarouselId: DOC_ID,
      preview: { pages: 6, imageUrl: "/api/carousels/img?name=0.png" },
    });
    assert.match(res.summary.note ?? "", /needs Chrome, Edge, Brave or Chromium on this computer\. The PDF card below has Print view/);
    assert.doesNotMatch(JSON.stringify(res.summary), /\/api\/reports\/render|t=tok/, "the single-use link is not handed to the model to repeat");
  });

  it("a Stop between slides paints no further slide and makes no PDF", async () => {
    const controller = new AbortController();
    const calls = carouselStubs({ onRender: (i) => i === 1 && controller.abort() });
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report: cards([SETUP_DEFAULTS, APPROVE]).report, signal: controller.signal }));
    assert.equal(res.summary.headline, "Stopped.");
    await tick();
    await tick();
    assert.deepEqual(calls.rendered, [0, 1]);
    assert.equal(calls.pdf.length, 0);
  });

  it("Stop while the approval card is up paints nothing — and the saved carousel's card is already under the reply", async () => {
    const controller = new AbortController();
    const calls = carouselStubs();
    let cardsAtApproval = -1;
    const { report, log } = cards([SETUP_DEFAULTS, () => (controller.abort(), null)], {
      onCard: (c) => c.preview && (cardsAtApproval = log.artifacts.length),
    });
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report, signal: controller.signal }));
    // A Stop settles the call at once (registry runTool); what the user has is the card that went
    // up with the saved script, before the approval card.
    assert.equal(res.summary.headline, "Stopped.");
    assert.equal(cardsAtApproval, 1, "the carousel's card was up before the approval card");
    assert.deepEqual(shown(log).map((a) => [a.kind, a.title, a.href]), [["carousel", "Site audits in slides", `/ai/carousels/${DOC_ID}`]]);
    await tick();
    assert.equal(calls.rendered.length, 0);
  });

  it("an emptied script approved is not painted: the original nobody saw last is never painted", async () => {
    const calls = carouselStubs();
    const { report } = cards([SETUP_DEFAULTS, { decision: "approve", edited: "  \n " }]);
    const res = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report }));
    assert.equal(calls.rendered.length, 0, "nothing painted");
    assert.equal(calls.updated.length, 0, "the saved script is not touched");
    assert.match(res.summary.headline, /6 slides, script only — the slides were not approved for painting$/);
  });
});

/* ───────────────────────────── the pieces ───────────────────────────── */

describe("the script as Markdown", () => {
  const slides = [
    { role: "hook" as const, headline: "Audits **lie**", body: "" },
    { role: "body" as const, headline: "Crawl first", body: "Start with the crawl / # not a heading" },
    { role: "cta" as const, headline: "Follow", body: "Save this" },
  ];

  it("round-trips: what the card shows reads back as the same copy, with no problems", () => {
    const md = scriptMarkdown(slides);
    assert.equal(md, "## Slide 1 · Cover\n\n**Audits lie**\n\n## Slide 2\n\n**Crawl first**\n\nStart with the crawl\n\nnot a heading\n\n## Slide 3 · Call to action\n\n**Follow**\n\nSave this");
    const back = parseScriptMarkdown(md, slides);
    assert.deepEqual(back.problems, []);
    assert.deepEqual(back.slides, [
      { headline: "Audits lie", body: "" },
      { headline: "Crawl first", body: "Start with the crawl / not a heading" },
      { headline: "Follow", body: "Save this" },
    ]);
  });

  it("repairs what it can and says what it did", () => {
    const back = parseScriptMarkdown("Intro text\n## Slide 3\n**Last**\n## Slide 1\n\n## Slide 2\nNo bold here\nsecond line\n## Slide 7\n**Extra**", slides);
    assert.deepEqual(back.slides, [
      { headline: "Audits **lie**", body: "" }, // empty section: keeps its own
      { headline: "No bold here", body: "second line" }, // first line is the headline
      { headline: "Last", body: "" },
    ]);
    assert.match(back.problems.join("; "), /text above the first/);
    assert.match(back.problems.join("; "), /slide 1 had no text in your edit/);
    assert.match(back.problems.join("; "), /one extra section was left out — the carousel keeps its 3 slides/);
  });

  it("over-long copy is shortened, and said", () => {
    const back = parseScriptMarkdown(`## Slide 1\n**${"word ".repeat(60)}**\n## Slide 2\n**ok**\n## Slide 3\n**ok**`, slides);
    assert.ok(back.slides[0].headline.length <= 160);
    assert.match(back.problems.join(";"), /slide 1 was shortened/);
  });
});

describe("resolveBrand", () => {
  it("reads the Brand Voice the config names (another property's), and keeps colours the user picked", async () => {
    const own = await resolveBrand({ source: "brand-brain", colors: [], property: CLIENT }, KELMIO);
    assert.deepEqual(own.colors, ["#1d4ed8", "#fafafa"], "the picked brand's palette, not the carousel property's");
    assert.equal(own.fontHeading, "Poppins");
    assert.equal(own.brandName, "Client Co");
    const picked = await resolveBrand({ source: "brand-brain", colors: ["#000000"], property: CLIENT }, KELMIO);
    assert.deepEqual(picked.colors, ["#000000"]);
    assert.equal(picked.logoUrl, "https://cdn.client.example/logo.png");
    const fallback = await resolveBrand({ source: "brand-brain", colors: [], property: null }, KELMIO);
    assert.deepEqual(fallback.colors, ["#14532d", "#22c55e", "#f5f5f4"], "no brand named: the carousel's own property");
    const none = await resolveBrand({ source: "custom", colors: ["#123456"] }, KELMIO);
    assert.deepEqual(none, { source: "custom", colors: ["#123456"] });
    // colorsChosen: no colours is the choice; everything else still comes from the Brand Voice.
    const chosen = await resolveBrand({ source: "brand-brain", colors: [], property: CLIENT, colorsChosen: true }, KELMIO);
    assert.deepEqual(chosen.colors, []);
    assert.equal(chosen.fontHeading, "Poppins");
    assert.equal(chosen.brandName, "Client Co");
  });
});

/* ───────────────────────────── the credit line and a Library PDF ───────────────────────────── */

describe("create_carousel: the credit line", () => {
  it("is a setup-card field with the page's default (this property's domain), read back as handle and website", async () => {
    let calls = carouselStubs();
    let got = cards([SETUP_DEFAULTS, APPROVE]);
    await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report: got.report }));
    const credit = field(got.log.choices[0], "credit");
    assert.equal(credit.default, "kelmio.example", "no handle given: the property's bare domain, as the Carousels page fills it");
    assert.equal(credit.maxLength, 120);
    assert.match(credit.hint ?? "", /on every slide/);
    assert.deepEqual(calls.started[0].credit, { handle: "", website: "kelmio.example", showOnAll: true });

    // The model's handle and "last slide only" preselect it; the user's edit is what the job gets.
    calls = carouselStubs();
    got = cards([{ credit: "@alex · https://Example.com/blog" }, APPROVE]);
    const res = await runTool("create_carousel", { topic: "site audits", credit_handle: "kelmio", credit_all_slides: false }, ctxFor({ report: got.report }));
    assert.equal(field(got.log.choices[0], "credit").default, "@kelmio · kelmio.example");
    assert.match(field(got.log.choices[0], "credit").hint ?? "", /on the last slide/);
    assert.deepEqual(calls.started[0].credit, { handle: "@alex", website: "example.com", showOnAll: false });
    assert.match(res.summary.note ?? "", /credit line: @alex · example\.com \(the last slide\)/);

    // Emptied: no credit line.
    calls = carouselStubs();
    const empty = await runTool("create_carousel", { topic: "site audits" }, ctxFor({ report: cards([{ credit: "" }, APPROVE]).report }));
    assert.deepEqual(calls.started[0].credit, { handle: "", website: "", showOnAll: true });
    assert.match(empty.summary.note ?? "", /credit line: none/);
  });

  it("creditOf reads the one box as the page's two", async () => {
    const { creditOf, creditText, bareDomain } = await import("../carousel");
    assert.deepEqual(creditOf("kelmio", true), { handle: "@kelmio", website: "", showOnAll: true });
    assert.deepEqual(creditOf("kelmio.example @kw", false), { handle: "@kw", website: "kelmio.example", showOnAll: false });
    assert.deepEqual(creditOf("@a.b | site.io, extra words", true), { handle: "@a.b", website: "site.io", showOnAll: true });
    assert.deepEqual(creditOf("  ", true), { handle: "", website: "", showOnAll: true });
    assert.equal(creditText("@@x y", "sc-domain:Kelmio.example"), "@xy · kelmio.example");
    assert.equal(bareDomain("https://www.kelmio.example/blog?x=1"), "www.kelmio.example");
  });
});

describe("create_carousel: a PDF from the Library as the source", async () => {
  const { registerLibraryFile, registerLibraryCsv } = await import("../../../library/store");
  const { resolveSource } = await import("../../../carousels/source");
  const { readCarouselFile } = await import("../../../carousels/files");

  /** A real one-page PDF with a text layer, built by hand (docs.test.ts's builder). */
  function makePdf(lines: string[]): Buffer {
    const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj T*`).join(" ")} ET`;
    const objs = [
      "",
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ];
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (let i = 1; i < objs.length; i++) {
      offsets[i] = out.length;
      out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
    }
    const xref = out.length;
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
  const mine = await registerLibraryFile({ buf: makePdf(["Quarterly SEO wins for Kelmio", "Fix broken links first"]), fileName: "q3.pdf", kind: "pdf", title: "Q3 SEO report", origin: "upload", scope: "kelmio.example", property: KELMIO });
  const theirs = await registerLibraryFile({ buf: makePdf(["OTHER-PROPERTY-SECRET"]), fileName: "x.pdf", kind: "pdf", title: "Other report", origin: "upload", scope: "client.com", property: CLIENT });
  const sheet = await registerLibraryCsv({ title: "Keywords", headers: ["K"], rows: [["seo"]], origin: "chat", scope: "kelmio.example", property: KELMIO });

  it("copies the PDF where the page's upload stores one, and the job reads its text (the source.ts fix)", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([SETUP_DEFAULTS, APPROVE]);
    const res = await runTool("create_carousel", { pdf: `#${mine.seq}` }, ctxFor({ report }));
    assert.deepEqual(log.order, ["choice:Set up your carousel", "confirm:ai", "approval"]);
    assert.match(log.choices[0].detail ?? "", new RegExp(`For “Q3 SEO report” \\(from the PDF #${mine.seq} in your Library\\)`));
    assert.match(log.confirms[0].detail, /reads the source and writes the slide script/);
    const source = calls.started[0].source;
    assert.equal(source.kind, "pdf");
    assert.equal(source.fileName, "Q3 SEO report.pdf");
    assert.equal(source.topic, "");
    const name = decodeURIComponent(String(source.fileUrl).match(/^\/api\/carousels\/file\?name=([^&]+)$/)![1]);
    assert.match(name, /^[0-9a-f-]{36}\.pdf$/);
    const stored = await readCarouselFile(name);
    assert.ok(stored && stored.subarray(0, 5).toString("latin1") === "%PDF-", "the bytes are in the carousel file store");
    // What the real job does with it: the PDF's text is in the digest, the title its topic.
    const resolved = await resolveSource(source);
    assert.match(resolved.digest ?? "", /Quarterly SEO wins for Kelmio[\s\S]*Fix broken links first/);
    assert.equal(resolved.topic, "Q3 SEO report");
    assert.match(res.summary.note ?? "", new RegExp(`source: the Library PDF “Q3 SEO report” \\(#${mine.seq}\\)`));
  });

  it("another property's PDF, a CSV, a missing # and two sources are refused before any card", async () => {
    const calls = carouselStubs();
    const { report, log } = cards([SETUP_DEFAULTS, APPROVE]);
    const other = await runTool("create_carousel", { pdf: String(theirs.seq) }, ctxFor({ report }));
    assert.equal(other.summary.headline, `No Library PDF #${theirs.seq} for this property.`);
    assert.ok(!JSON.stringify(other).includes("OTHER-PROPERTY-SECRET"));
    const csv = await runTool("create_carousel", { pdf: String(sheet.seq) }, ctxFor({ report }));
    assert.equal(csv.summary.headline, `Library #${sheet.seq} is a CSV file, not a PDF.`);
    const gone = await runTool("create_carousel", { pdf: "99999" }, ctxFor({ report }));
    assert.match(gone.summary.headline, /^No Library PDF #99999/);
    const both = await runTool("create_carousel", { pdf: String(mine.seq), url: "https://example.com/post" }, ctxFor({ report }));
    assert.match(both.summary.headline, /^One source at a time/);
    assert.deepEqual(log.order, [], "no card was shown");
    assert.equal(calls.started.length, 0);
  });
});
