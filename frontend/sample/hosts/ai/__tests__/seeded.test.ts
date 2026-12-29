/**
 * Fact-checks, with the app's own code, every article the filler adds to AI Flow, and new ones written with the app's
 * own steps. If this fails after a seeded article changes, add its new wording to ../field-notes.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { before, describe, it } from "node:test";
import { crawlerOn, frontend, missed, scratch } from "./setup";
import { atDaysAgo } from "../../../asof";
import { all, parse, textOf } from "../../crawler/html";
import { open } from "../../crawler/read";
import { factFor, noteFor, notesAbout, saysIt } from "../facts";
import { FIELD_NOTES } from "../field-notes";
import { passages } from "../replies-content";
import { sentencesOf } from "../writing";
import { runFactCheck } from "@/lib/flow/factcheck";
import { pickWritingFormat, runBrandOutline, runGenerate, runOutlineDraft, writingFormats } from "@/lib/flow/generate";
import { runResearch } from "@/lib/flow/research";
import type { FactReport } from "@/lib/flow/types";

interface Doc { canvas: string; title: string; markdown: string; brief: boolean }
const SEED = path.join(frontend, "sample/seed");

/** Every document on the filler's canvases. */
async function seeded(): Promise<Doc[]> {
  const { FLOWS, canvas } = (await import(pathToFileURL(path.join(SEED, "content.mjs")).href)) as { FLOWS: { key: string }[]; canvas: (flow: object) => { nodes: { data: Record<string, string> }[] } };
  return FLOWS.flatMap((flow) => canvas(flow).nodes.filter((n) => n.data.markdown).map((n) => ({ canvas: flow.key, title: n.data.title, markdown: n.data.markdown, brief: n.data.contentType === "brief" })));
}

/** The supported and contradicted claims whose source opens, isn't the user's own site, and really says so. */
async function backed(report: FactReport): Promise<string[]> {
  const out: string[] = [];
  for (const c of report.claims.filter((x) => x.verdict !== "unverified" && x.source)) {
    const fact = factFor(c.claim), r = await open(c.source!), page = "page" in r && r.page.finalStatus === 200 ? textOf(all(parse(r.page.html), "main")[0]) : "";
    if (fact && !/(^|\.)example\.com$/.test(new URL(c.source!).hostname) && saysIt(page, c.verdict === "contradicted" ? fact.instead! : fact.says)) out.push(c.claim);
  }
  return out;
}

/** Checks that hold for any fact-check. */
async function makesSense(report: FactReport, what: string) {
  assert.ok(report.claims.length <= 8 && new Set(report.claims.map((c) => c.claim)).size === report.claims.length, what);
  for (const c of report.claims) {
    assert.match(c.claim, /^[\p{Lu}\d].*[.!]$/u, `${what}: ${c.claim}`);
    assert.doesNotMatch(c.claim, /^\[|^(?:downside|best for)\b|\|/i, `${what}: ${c.claim}`);
    // It only says there are no sources when there really aren't any, and links to a page when there is one.
    assert.equal(/No sources were found/.test(c.evidence), !c.source, `${what}: ${c.claim}`);
    if (c.source) { const r = await open(c.source); assert.ok("page" in r && r.page.finalStatus === 200, `${c.source} doesn't open`); }
  }
}
const counts = (reports: FactReport[]) => Object.fromEntries((["supported", "contradicted", "unverified"] as const).map((v) => [v, reports.flatMap((r) => r.claims).filter((c) => c.verdict === v).length]));

before(() => crawlerOn());

describe("the seeded articles", () => {
  it("each have at least two claims with sources, and all three verdicts between them", async () => {
    const docs = (await seeded()).filter((d) => !d.brief), reports: FactReport[] = [], mixes = new Set<string>(), short: string[] = [];
    assert.ok(docs.length >= 9 && new Set(docs.map((d) => d.canvas)).size >= 8, `${docs.length} articles`);
    for (const d of docs) {
      const report = await runFactCheck(d.markdown), good = await backed(report);
      await makesSense(report, d.title);
      if (good.length < 2) short.push(`“${d.title}” (${d.canvas}) has ${good.length}. Its claims are ${JSON.stringify(report.claims.map((c) => [c.verdict, c.claim]))}`);
      reports.push(report);
      mixes.add(JSON.stringify(counts([report])));
    }
    assert.deepEqual(short, [], "Each of these needs two claims with sources. Add its wording to ai/field-notes.ts.");
    const total = counts(reports);
    console.log(`  ${docs.length} seeded articles: ${JSON.stringify(total)}`);
    assert.ok(total.supported > total.contradicted && total.contradicted >= 5 && total.unverified >= 4 && mixes.size >= 4, JSON.stringify(total));
    // Unverified claims from our own guides always have related pages.
    for (const c of reports.flatMap((r) => r.claims).filter((x) => x.verdict === "unverified" && factFor(x.claim))) assert.ok(c.source, c.claim);
  });
  it("would fail if a seeded article had no claims with sources", async () => {
    const changed = (await seeded()).find((d) => d.canvas === "trail-shoes" && !d.brief)!.markdown.replace(/Most pairs/g, "Most Kelmio pairs").replace(/\b(\d)/g, "9$1").replace(/Roads wear|Feet swell/g, "Kelmio says");
    assert.ok((await backed(await runFactCheck(changed))).length < 2);
  });
  it("get the same results every time and on any day", async () => {
    for (const d of (await seeded()).filter((x) => !x.brief).slice(0, 3)) {
      const first = JSON.stringify(await runFactCheck(d.markdown));
      for (const n of [0, 7, 60]) assert.equal(JSON.stringify(await atDaysAgo(n, () => runFactCheck(d.markdown))), first, `${d.title}, ${n} days ago`);
    }
  });
  it("have briefs whose notes to the writer aren't treated as facts", async () => {
    for (const d of (await seeded()).filter((x) => x.brief)) assert.deepEqual((await runFactCheck(d.markdown)).claims.map((c) => c.claim), [], d.title);
  });
  it("use every field note, and no other seed file adds articles", async () => {
    const found = new Set<string>();
    for (const d of await seeded()) {
      const title = /^#\s+(.+)$/m.exec(d.markdown)?.[1] ?? sentencesOf(d.markdown)[0], notes = notesAbout(title);
      for (const { text, row } of passages(d.markdown)) {
        const list = row ? [text] : sentencesOf(text);
        for (let i = 0; i < list.length; i += 1) for (const n of [1, 2, 3]) { const fact = noteFor(notes, list.slice(i, i + n).join(" ")); if (fact) found.add(fact.says); }
      }
    }
    const unused = Object.entries(FIELD_NOTES).filter(([kind]) => !/^(trip|project)$/.test(kind)).flatMap(([, notes]) => notes.map((n) => n.says)).filter((says) => !found.has(says));
    assert.deepEqual(unused, [], "No seeded article says these any more.");
    const others = fs.readdirSync(SEED).filter((f) => f.endsWith(".mjs") && f !== "content.mjs" && /contentType/.test(fs.readFileSync(path.join(SEED, f), "utf8")));
    assert.deepEqual(others, [], "Articles are in these seed files too, so this test needs to read them.");
  });
});

describe("new articles", () => {
  it("fact-check well when they're written with the app's own steps", async () => {
    const property = "sc-domain:example.com", formats = await writingFormats(property), reports: FactReport[] = [];
    for (const topic of ["winter tents", "how to choose a hammock", "hiking with a dog", "email marketing for cafes", "how to start a book club"]) {
      const request = `Write an article about ${topic}`, digest = await runResearch(topic, "full", undefined, { paid: true });
      assert.ok(digest.sources.length >= 10 && digest.aiTakes.length >= 4, topic);
      // Both ways AI Flow writes: straight from a request, and from an approved outline.
      const direct = await runGenerate({ request, topic, property, digest }), input = { property, request, topic, format: pickWritingFormat(formats, request), digest };
      const outline = await runBrandOutline(input), draft = await runOutlineDraft({ ...input, outline: outline.markdown });
      for (const [how, doc] of [["request", direct.markdown], ["outline", draft.markdown]]) {
        const report = await runFactCheck(doc), total = counts([report]);
        await makesSense(report, `${topic}, from the ${how}`);
        assert.ok((await backed(report)).length >= 2 && total.supported && total.contradicted && total.unverified, `${topic}, from the ${how}: ${JSON.stringify(report.claims)}`);
        assert.doesNotMatch(JSON.stringify(report), /must-include|comprehensive, accurate/i);
        reports.push(report);
      }
    }
    console.log(`  ${reports.length} new articles: ${JSON.stringify(counts(reports))}`);
  });
  it("had an answer for every request the app made", () => assert.deepEqual(missed(), []));
});
