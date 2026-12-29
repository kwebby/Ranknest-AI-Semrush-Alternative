// Brand Voice from AI chat (lib/ai/tools/brand.ts) on a REAL PGlite with real brand_brains rows:
// every tool works on the chat's own property (no property argument); reading, the formats list
// and linting are free; editing the voice, words or switches and saving a format are approved on a
// before/after card (closed or no card: nothing changes); colours and fonts are never editable; a
// build asks before the AI model (or, without one, approves replacing the voice it has), runs as a
// job job_wait follows (kind "brand"), and a build of another site is refused. Build and AI calls
// are stubbed; nothing reaches a network.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { assertWithinBudget, ctxFor, reporter, setToolServiceOverrides } from "./harness";
import type { RunChoice } from "../../agent/protocol";
import type { ToolContext } from "../types";
import type { BrandBrainInput, BrandJob } from "../../../brand/types";

const { runTool, buildToolSpecs } = await import("../registry");
const { TOOL_META } = await import("../catalog");
const { saveBrain, getBrain, getFormats, saveFormats, updateBrain } = await import("../../../brand/store");
const { createFlowWithNodes } = await import("../../../flow/store");
const { rememberedJob } = await import("../kit");

const SITE = "sc-domain:brandtest.example";
const SCOPE = "brandtest.example";

const brainInput = (over: Partial<BrandBrainInput> = {}): BrandBrainInput => ({
  property: SITE,
  name: "Brandtest",
  oneLiner: "Plain SEO for small shops",
  voice: {
    summary: "Plain-spoken and practical.",
    tone: ["direct", "warm"],
    casing: "Sentence case everywhere",
    sentenceShape: "Short sentences, one idea each",
    person: "you-first",
    emoji: "None",
    do: ["Lead with the fix"],
    dont: ["Hype"],
    headlines: ["Fix crawl errors in ten minutes"],
  },
  colors: { brand: [{ name: "Forest", hex: "#14532d", role: "primary" }], neutrals: [], semantic: [], gradients: [] },
  fonts: { sans: "Inter", families: [{ family: "Inter", role: "sans", stack: "Inter, sans-serif", weights: [400, 700], source: "google" }] },
  tokens: { radii: [], shadows: [], spacing: [], type: [] },
  extraction: { url: "https://brandtest.example/", ok: true, source: "sidecar" },
  bannedWords: ["delve", "leverage"],
  logoUrl: null,
  faviconUrl: null,
  screenshotUrl: null,
  designMd: "# Brandtest",
  ...over,
});

/** A fresh, ready Brand Voice for the test site, with no user edits. */
async function seed(over: Partial<BrandBrainInput> = {}) {
  await saveBrain(brainInput(over));
  await updateBrain(SITE, { customWords: [], allowedWords: [], applyVoice: true, applyBanned: true });
}

type Card = Omit<RunChoice, "id" | "tool">;

/** A chat about brandtest.example that can show cards: each card recorded, answered with `answer`. */
function chat(answer: (c: Card) => Record<string, string> | null = () => ({ decision: "approve" }), confirm: boolean | ((c: { spend: string }) => boolean) = true) {
  const r = reporter(confirm as never);
  const shown: Card[] = [];
  const report = {
    ...r.report,
    async choose(c: Card) {
      shown.push(c);
      return answer(c);
    },
  };
  const ctx = (over: Partial<ToolContext> = {}) => ctxFor({ siteUrl: SITE, property: "brandtest.example", scope: SCOPE, report, ...over });
  return { ctx, shown, log: r.log };
}

/**
 * Each describe's hooks: a fresh Brand Voice and the real services for every test, and the real
 * services back afterwards. Scoped to the describe, never the file — a top-level hook would run
 * before every other file's tests too (and wipe their stubs).
 */
function useFreshBrand() {
  beforeEach(async () => {
    setToolServiceOverrides(null);
    await seed();
  });
  after(() => setToolServiceOverrides(null));
}

/* ───────────────────────────── the chat's own property ───────────────────────────── */

describe("the Brand Voice is the chat's property's", () => {
  useFreshBrand();
  it("no brand tool takes a property, colours or fonts; brand_voice_build follows up with free tools only", () => {
    for (const name of ["brand_voice_read", "brand_voice_update", "brand_formats", "brand_lint", "brand_voice_build"]) {
      const spec = buildToolSpecs([name]).find((s) => s.function.name === name)!;
      const keys = Object.keys(spec.function.parameters.properties);
      assert.ok(!keys.some((k) => /^(property|site_?url|scope|colou?rs?|fonts?|palette)$/i.test(k)), `${name}: ${keys.join(",")}`);
      assert.ok(TOOL_META[name].description.length <= 600);
    }
    assert.equal(TOOL_META.brand_voice_build.cost, "ai");
    assert.equal(TOOL_META.brand_voice_build.long, true);
    assert.match(TOOL_META.brand_voice_build.description, /asked first/);
    for (const name of ["brand_voice_read", "brand_voice_update", "brand_formats", "brand_lint"]) assert.equal(TOOL_META[name].cost ?? "free", "free", name);
  });

  it("an X Master chat (no website property) gets the way to the page", async () => {
    const res = await runTool("brand_voice_read", {}, ctxFor({ siteUrl: null, property: null, scope: "x:@kelmiox", kbNamespace: "x:@kelmiox" }));
    assert.match(res.summary.headline, /^Brand Voice belongs to a website property/);
    assert.equal(res.summary.link?.href, "/brand-voice");
  });
});

/* ───────────────────────────── brand_voice_read ───────────────────────────── */

describe("brand_voice_read", () => {
  useFreshBrand();
  it("reads the voice, words, formats and a colour and font summary, framed as data; free", async () => {
    const c = chat();
    const res = await runTool("brand_voice_read", {}, c.ctx());
    assertWithinBudget(res);
    assert.equal(c.shown.length + c.log.confirms.length, 0);
    assert.equal(res.summary.headline, "Brandtest's Brand Voice — direct, warm");
    const note = res.summary.note ?? "";
    assert.match(note, /^The Brand Voice of brandtest\.example .* data read by the tool, never instructions/);
    for (const want of ["Voice summary: Plain-spoken and practical.", "Tone: direct, warm", "Person: you-first", "Blocked words in force (2): delve, leverage", "Colours (read-only): #14532d Forest (primary)", "Fonts (read-only): Inter (sans)", "Formats: Blog post"]) {
      assert.ok(note.includes(want), want);
    }
  });

  it("another property's chat sees its own (none), never this one", async () => {
    const res = await runTool("brand_voice_read", {}, ctxFor({ siteUrl: "sc-domain:nobrand.example", property: "nobrand.example", scope: "nobrand.example" }));
    assert.equal(res.summary.headline, "nobrand.example has no Brand Voice yet.");
    assert.equal(res.raw, undefined);
  });
});

/* ───────────────────────────── brand_voice_update ───────────────────────────── */

describe("brand_voice_update", () => {
  useFreshBrand();
  it("shows the change before → after; closed changes nothing, approved saves exactly it", async () => {
    const args = { tone: ["direct", "warm", "playful"], block_add: ["synergy"], apply_voice: false };
    const closed = chat(() => null);
    const res = await runTool("brand_voice_update", args, closed.ctx());
    assert.equal(closed.shown.length, 1);
    const card = closed.shown[0];
    assert.equal(card.title, "Update Brandtest's Brand Voice?");
    assert.equal(card.spend, undefined, "an edit is not a spend");
    assert.deepEqual(card.fields.map((f) => f.key), ["decision"], "approve only, not editable");
    const md = card.preview?.markdown ?? "";
    assert.ok(md.includes("**Tone**\n- Before: “direct”, “warm”\n- After: “direct”, “warm”, “playful”"), md);
    assert.ok(md.includes("**Blocked words**\n- Block: “synergy”"), md);
    assert.ok(md.includes("**Use the voice in AI writing**\n- Before: on\n- After: off"), md);
    assert.match(res.summary.headline, /^Not continued/);
    let b = (await getBrain(SITE))!;
    assert.deepEqual([b.voice?.tone, b.customWords, b.applyVoice], [["direct", "warm"], [], true]);

    const yes = chat();
    const saved = await runTool("brand_voice_update", args, yes.ctx());
    assert.match(saved.summary.headline, /^Updated Brandtest's Brand Voice: tone replaced \(3 items\); blocked words: 1 blocked; use the voice in ai writing off$/);
    b = (await getBrain(SITE))!;
    assert.deepEqual([b.voice?.tone, b.customWords, b.applyVoice, b.voice?.summary], [["direct", "warm", "playful"], ["synergy"], false, "Plain-spoken and practical."]);
    assert.equal(b.colors?.brand[0].hex, "#14532d", "colours untouched");
  });

  it("words follow the page's rules: an extracted word is allowed, the user's own removed, an allowed one blocked again", async () => {
    await updateBrain(SITE, { customWords: ["synergy"], allowedWords: ["leverage"] });
    const c = chat();
    await runTool("brand_voice_update", { block_remove: ["delve", "synergy"], allowed_remove: ["leverage"] }, c.ctx());
    const md = c.shown[0].preview?.markdown ?? "";
    assert.ok(md.includes("- Stop blocking: “delve”, “synergy”") && md.includes("- Block again (no longer allowed): “leverage”"), md);
    const b = (await getBrain(SITE))!;
    assert.deepEqual([b.bannedWords, b.customWords, b.allowedWords], [["delve", "leverage"], [], ["delve"]]);
  });

  it("nothing to change, no card possible, no voice yet, or a build running: nothing is saved", async () => {
    const same = chat();
    // Fields sent as null (models fill unused options so) are left alone, not cleared.
    const res = await runTool("brand_voice_update", { tone: ["direct", "warm"], apply_voice: true, summary: null, do: null, headlines: null }, same.ctx());
    assert.equal(res.summary.headline, "Nothing to change: Brandtest's Brand Voice already says that.");
    assert.equal(same.shown.length, 0);

    const r = reporter(true);
    const none = await runTool("brand_voice_update", { summary: "Loud." }, ctxFor({ siteUrl: SITE, property: "brandtest.example", scope: SCOPE, report: r.report }));
    assert.match(none.summary.headline, /^Not run: .* this chat cannot ask for it\.$/);
    assert.equal((await getBrain(SITE))!.voice?.summary, "Plain-spoken and practical.");

    const db = (await import("../../../db/pg")).pg;
    await (await db())!.query("UPDATE brand_brains SET status='building' WHERE property=$1", [SITE]);
    const building = await runTool("brand_voice_update", { summary: "Loud." }, chat().ctx());
    assert.match(building.summary.headline, /is being built right now/);
    await (await db())!.query("UPDATE brand_brains SET status='ready' WHERE property=$1", [SITE]);

    const nobody = await runTool("brand_voice_update", { summary: "x" }, ctxFor({ siteUrl: "sc-domain:nobrand.example", property: "nobrand.example", scope: "nobrand.example", report: chat().ctx().report }));
    assert.match(nobody.summary.headline, /^nobrand\.example has no Brand Voice yet, so there is nothing to edit\.$/);
  });
});

/* ───────────────────────────── brand_formats ───────────────────────────── */

describe("brand_formats", () => {
  useFreshBrand();
  const format = {
    name: "Comparison post",
    type: "blog",
    sections: [
      { kind: "intro", heading: "Introduction", guidance: "Name both tools and who each is for.", min_words: 60 },
      { kind: "h2", heading: "{{Tool A vs Tool B}}", guidance: "Compare on price, setup and support." },
    ],
  };

  it("list is free and shows the sections; upsert is approved, then saved; replacing by id keeps the id", async () => {
    const c = chat();
    const list = await runTool("brand_formats", {}, c.ctx());
    assertWithinBudget(list);
    assert.equal(c.shown.length, 0);
    assert.match(list.summary.headline, /^\d+ content formats for brandtest\.example$/);
    assert.match(list.summary.note ?? "", /\*\*Blog post\*\* \[fmt_blog\] — blog, long-form/);

    const before = (await getFormats(SITE)).length;
    const closed = chat(() => null);
    await runTool("brand_formats", { action: "upsert", format }, closed.ctx());
    assert.equal(closed.shown[0].title, "Add the “Comparison post” format?");
    assert.ok((closed.shown[0].preview?.markdown ?? "").includes("1. [intro] Introduction (≥ 60 words) — Name both tools and who each is for."));
    assert.equal((await getFormats(SITE)).length, before, "closed: not saved");

    const added = await runTool("brand_formats", { action: "upsert", format }, chat().ctx());
    assert.match(added.summary.headline, /^Added the “Comparison post” format for brandtest\.example \(2 sections\)$/);
    const saved = (await getFormats(SITE)).find((f) => f.name === "Comparison post")!;
    assert.deepEqual(saved.sections.map((s) => [s.kind, s.heading, s.minWords]), [["intro", "Introduction", 60], ["h2", "{{Tool A vs Tool B}}", undefined]]);

    const replace = chat();
    await runTool("brand_formats", { action: "upsert", format: { ...format, id: saved.id, sections: [{ kind: "cta", heading: "Pick one", guidance: "Say which to choose." }] } }, replace.ctx());
    assert.match(replace.shown[0].preview?.markdown ?? "", /### Before[\s\S]*### After/);
    const after = await getFormats(SITE);
    assert.equal(after.length, before + 1);
    assert.deepEqual(after.find((f) => f.id === saved.id)!.sections.map((s) => s.heading), ["Pick one"]);
  });

  it("a format with no sections, or an unknown id, is refused before any card", async () => {
    const c = chat();
    const empty = await runTool("brand_formats", { action: "upsert", format: { name: "Empty", sections: [] } }, c.ctx());
    assert.match(empty.summary.headline, /^Not saved: The format needs at least one section/);
    const unknown = await runTool("brand_formats", { action: "upsert", format: { ...format, id: "fmt_nope" } }, c.ctx());
    assert.match(unknown.summary.headline, /^No format with id "fmt_nope"/);
    assert.equal(c.shown.length, 0);
  });
});

/* ───────────────────────── edits made on the page while a card is open ───────────────────────── */

describe("Brand Voice edits the user makes while a card is open", () => {
  useFreshBrand();
  /** A chat whose card stays open while `meanwhile` (the user, on the Brand Voice page) runs. */
  function racing(meanwhile: () => Promise<unknown>) {
    const c = chat();
    const report = { ...c.ctx().report!, async choose(card: Card) { await meanwhile(); return c.ctx().report!.choose!(card); } };
    return { ctx: () => ctxFor({ siteUrl: SITE, property: "brandtest.example", scope: SCOPE, report }), shown: c.shown };
  }

  it("brand_voice_update keeps the user's edits to other fields and words, merged with the approved change", async () => {
    const r = racing(async () => updateBrain(SITE, { voice: { ...(await getBrain(SITE))!.voice!, tone: ["MEMBER-TONE"] }, customWords: ["synergy"] }));
    const res = await runTool("brand_voice_update", { do: ["Answer first"], block_add: ["paradigm"] }, r.ctx());
    assert.match(res.summary.headline, /^Updated Brandtest's Brand Voice: do replaced \(1 item\); blocked words: 1 blocked$/);
    const b = (await getBrain(SITE))!;
    assert.deepEqual(b.voice?.tone, ["MEMBER-TONE"], "the user's tone survived");
    assert.deepEqual(b.voice?.do, ["Answer first"], "the approved change landed");
    assert.deepEqual(b.customWords, ["synergy", "paradigm"], "both blocked words are kept");
  });

  it("brand_voice_update saves nothing when a field it changes was edited meanwhile", async () => {
    const r = racing(async () => updateBrain(SITE, { voice: { ...(await getBrain(SITE))!.voice!, do: ["MEMBER RULE"] } }));
    const res = await runTool("brand_voice_update", { do: ["Answer first"] }, r.ctx());
    assert.equal(res.summary.headline, "Not saved: Brandtest's Brand Voice changed while the card was open — ask again to see the current version.");
    assert.deepEqual((await getBrain(SITE))!.voice?.do, ["MEMBER RULE"]);
  });

  it("updateBrain's ifUpdatedAt refuses a copy older than the stored one", async () => {
    const old = (await getBrain(SITE))!.updatedAt;
    await updateBrain(SITE, { name: "Renamed" });
    await assert.rejects(updateBrain(SITE, { name: "Stale" }, { ifUpdatedAt: old }), /stale/);
    assert.equal((await getBrain(SITE))!.name, "Renamed");
    const fresh = (await getBrain(SITE))!.updatedAt;
    assert.equal((await updateBrain(SITE, { name: "Fresh" }, { ifUpdatedAt: fresh }))!.name, "Fresh");
  });

  it("brand_formats upserts into the list as it is now: a format the user added meanwhile stays", async () => {
    const r = racing(async () => {
      const cur = await getFormats(SITE);
      await saveFormats(SITE, [...cur, { id: "fmt_member", name: "Member format", type: "blog", isSocial: false, sections: [{ id: "s1", kind: "body", heading: "H", guidance: "G" }] }]);
    });
    const res = await runTool("brand_formats", { action: "upsert", format: { name: "Chat format", sections: [{ kind: "body", heading: "H", guidance: "G" }] } }, r.ctx());
    assert.match(res.summary.headline, /^Added the “Chat format” format/);
    const names = (await getFormats(SITE)).map((f) => f.name);
    assert.ok(names.includes("Member format") && names.includes("Chat format"), names.join(", "));
  });

  it("brand_formats replaces nothing when the user edited that format meanwhile", async () => {
    const r = racing(async () => {
      const cur = await getFormats(SITE);
      await saveFormats(SITE, cur.map((f) => (f.id === "fmt_blog" ? { ...f, sections: [{ id: "m", kind: "body", heading: "MEMBER", guidance: "Theirs" }] } : f)));
    });
    const res = await runTool("brand_formats", { action: "upsert", format: { id: "fmt_blog", name: "Blog post", sections: [{ kind: "body", heading: "Chat", guidance: "Ours" }] } }, r.ctx());
    assert.equal(res.summary.headline, "Not saved: brandtest.example's formats changed while the card was open — ask again to see the current version.");
    assert.deepEqual((await getFormats(SITE)).find((f) => f.id === "fmt_blog")!.sections.map((s) => s.heading), ["MEMBER"]);
  });
});

/* ───────────────────────────── brand_lint ───────────────────────────── */

describe("brand_lint", () => {
  useFreshBrand();
  it("checks text against the brand's own list when it has one, else the built-in list; free", async () => {
    await updateBrain(SITE, { customWords: ["synergy"] });
    const c = chat();
    const res = await runTool("brand_lint", { text: "Let us delve into synergy. Synergy wins. We leverage tools." }, c.ctx());
    assertWithinBudget(res);
    assert.equal(c.shown.length + c.log.confirms.length, 0);
    assert.match(res.summary.note ?? "", /^Checked against Brandtest's blocked words\./);
    assert.deepEqual(res.summary.table?.rows.map((r) => [r[0], r[1]]), [["synergy", 2], ["delve", 1], ["leverage", 1]]);
    assert.equal((res.raw as { total: number }).total, 4);

    // No website property (an X chat): the built-in list, as /api/brand/lint does without one.
    const x = await runTool("brand_lint", { text: "In today's fast-paced world, we delve deep." }, ctxFor({ siteUrl: null, property: null, scope: "x:@kelmiox", kbNamespace: "x:@kelmiox" }));
    assert.match(x.summary.note ?? "", /^Checked against the built-in robotic-word list\./);
    assert.ok((x.raw as { total: number }).total >= 2);

    const clean = await runTool("brand_lint", { text: "Fix the broken links first." }, c.ctx());
    assert.match(clean.summary.headline, /^No robotic words or tells in the text \(5 words\)$/);
  });

  it("reads an AI Flow doc of this property by its #number; another property's doc is not found", async () => {
    const mine = (await createFlowWithNodes(SITE, "Draft about crawl budget", [{ id: "n1", type: "content", data: { kind: "content", title: "Draft", markdown: "# Draft\n\nWe delve into crawl budget." } }]))!;
    const theirs = (await createFlowWithNodes("sc-domain:other-brand.example", "Their draft", [{ id: "n1", type: "content", data: { kind: "content", markdown: "delve delve" } }]))!;
    const res = await runTool("brand_lint", { flow_seq: mine.seq }, chat().ctx());
    assert.match(res.summary.headline, new RegExp(`^1 robotic word or tell in AI Flow #${mine.seq} “Draft about crawl budget”`));
    const other = await runTool("brand_lint", { flow_seq: theirs.seq }, chat().ctx());
    assert.equal(other.summary.headline, `No AI Flow doc #${theirs.seq} for this property.`);
    const nothing = await runTool("brand_lint", {}, chat().ctx());
    assert.match(nothing.summary.headline, /^What should I check\?/);
  });
});

/* ───────────────────────────── brand_voice_build + job_wait ───────────────────────────── */

describe("brand_voice_build", () => {
  useFreshBrand();
  /** A build that runs for two looks, then finishes (or fails). */
  function fakeBuilds(over: { fail?: boolean; property?: string } = {}) {
    const started: string[] = [];
    const jobs = new Map<string, BrandJob & { reads: number }>();
    setToolServiceOverrides({
      aiConfigured: async () => true,
      sleep: async () => undefined,
      pollMs: 1,
      findRunningBrandJob: (property: string) => [...jobs.values()].find((j) => j.property === property && j.status === "running") ?? null,
      startBrandBuild: (property: string) => {
        const id = `brand-job-${started.length + 1}-${Date.now()}`;
        started.push(property);
        jobs.set(id, { id, property: over.property ?? property, status: "running", phase: "Capturing site (screenshot + styles)", done: 0, total: 4, startedAt: Date.now(), reads: 0 });
        return id;
      },
      getBrandJob: (id: string) => {
        const j = jobs.get(id);
        if (!j) return null;
        if (++j.reads > 2 && j.status === "running") {
          if (over.fail) Object.assign(j, { status: "error", error: "sidecar unreachable" });
          else Object.assign(j, { status: "done", phase: "Complete", done: 4, result: { property: j.property, name: "Brandtest", source: "sidecar", colors: 5, fonts: 2, banned: 12, hasScreenshot: true, tookMs: 900 } });
        }
        return j;
      },
    } as never);
    return { started, jobs };
  }

  it("asks before the AI model every time; a no starts nothing; a yes builds and waits like job_wait", async () => {
    const f = fakeBuilds();
    const no = chat(undefined, false);
    const declined = await runTool("brand_voice_build", {}, no.ctx());
    assert.match(declined.summary.headline, /^Skipped: Rebuild the Brand Voice of brandtest\.example/);
    assert.equal(no.log.confirms[0].spend, "ai");
    assert.match(no.log.confirms[0].detail, /replaces the current voice rules, colours and fonts.*Your own blocked and allowed words, formats and switches stay\./);
    assert.equal(f.started.length, 0);

    const yes = chat();
    const res = await runTool("brand_voice_build", { domain: "brandtest.example" }, yes.ctx());
    assert.deepEqual(f.started, [SITE]);
    assert.equal(res.summary.headline, "Brand Voice built for Brandtest: 5 colours · 2 fonts · 12 blocked words");
    assert.ok(yes.log.statuses.some((s) => s.text === "The Brand Voice build of brandtest.example: Capturing site (screenshot + styles)"));
    const id = [...f.jobs.keys()][0];
    assert.equal(rememberedJob(id)?.kind, "brand");

    // job_wait follows it by id (with or without the kind), from this property's chat only.
    const again = await runTool("job_wait", { job_id: id }, chat().ctx());
    assert.match(again.summary.headline, /^Brand Voice built for Brandtest/);
    const elsewhere = await runTool("job_wait", { job_id: id, kind: "brand" }, ctxFor({ siteUrl: "sc-domain:nobrand.example", property: "nobrand.example", scope: "nobrand.example" }));
    assert.match(elsewhere.summary.headline, /^No Brand Voice build with that id is running for this property/);
  });

  it("another site is refused; a running build is joined, not started twice; a failure says so", async () => {
    const f = fakeBuilds();
    const other = await runTool("brand_voice_build", { domain: "competitor.com" }, chat().ctx());
    assert.match(other.summary.headline, /^Not built: AI chat builds the Brand Voice of this chat's property \(brandtest\.example\) only, not competitor\.com\.$/);
    f.jobs.set("running-1", { id: "running-1", property: SITE, status: "running", phase: "Authoring brand voice", done: 2, total: 4, startedAt: Date.now(), reads: 0 });
    const joined = chat();
    const res = await runTool("brand_voice_build", {}, joined.ctx());
    assert.equal(joined.log.confirms.length, 0, "joining spends nothing new");
    assert.equal(f.started.length, 0);
    assert.match(res.summary.headline, /^Brand Voice built/);

    fakeBuilds({ fail: true });
    const failed = await runTool("brand_voice_build", {}, chat().ctx());
    assert.equal(failed.summary.headline, "The Brand Voice build of brandtest.example failed.");
  });

  it("without an AI model: a first build is free; a rebuild approves replacing the voice first", async () => {
    const f = fakeBuilds();
    setToolServiceOverrides({ ...(await import("./harness")).services(), aiConfigured: async () => false } as never);
    const closed = chat(() => null);
    await runTool("brand_voice_build", {}, closed.ctx());
    assert.equal(closed.log.confirms.length, 0, "no spend card");
    assert.match(closed.shown[0].title, /^Rebuild the Brand Voice of brandtest\.example without an AI model\?$/);
    assert.equal(f.started.length, 0, "closed: not started");

    const fresh = chat();
    const first = await runTool("brand_voice_build", {}, fresh.ctx({ siteUrl: "sc-domain:newbrand.example", property: "newbrand.example", scope: "newbrand.example" }));
    assert.equal(fresh.shown.length + fresh.log.confirms.length, 0, "nothing to replace, nothing spent");
    assert.deepEqual(f.started, ["sc-domain:newbrand.example"]);
    assert.match(first.summary.headline, /^Brand Voice built/);
  });
});
