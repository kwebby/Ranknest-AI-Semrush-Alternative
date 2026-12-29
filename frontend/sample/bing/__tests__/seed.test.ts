// Demo mode's Bing setup: the made-up key in setup.ts, and the one imported AI Performance set that
// sample/bing/seed.ts adds once (in the scratch data folder this runner sets).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { bingImportPath } from "@/lib/gsc/store";
import { readAiPerformance } from "@/lib/bing/store";
import { removeAiKind } from "@/lib/bing/service";
import { AI_SAMPLE_PROPERTY } from "../ai";
import { bingClock } from "../data";
import { SEEDED_MARKER, sampleImportFile, seedBingAi } from "../seed";

const folder = process.env.SEOFY_DATA_DIR!;

describe("demo mode's Bing setup", () => {
  it("setup.ts saves the made-up key and adds the import", () => {
    const setup = readFileSync(path.resolve(process.cwd(), "sample/setup.ts"), "utf8");
    const keys = /const KEYS: Record<string, string> = \{([\s\S]*?)\};/.exec(setup)?.[1] ?? "";
    assert.match(keys, /BING_WEBMASTER_API_KEY: `\$\{SAMPLE_KEY\}-bing`/);
    assert.match(setup, /seedBingAi\(folder\)/);
  });

  it("the seed's files are where the store looks for them", () => {
    for (const kind of ["overview", "pages", "queries"]) assert.equal(sampleImportFile(folder, AI_SAMPLE_PROPERTY, kind), bingImportPath(AI_SAMPLE_PROPERTY, kind));
  });

  it("adds 90 days, 15 pages and 30 grounding queries for example.com, once", async () => {
    assert.equal(seedBingAi(folder), true);
    assert.ok(existsSync(path.join(folder, "seofy-data", "bing-ai", SEEDED_MARKER)));
    const ai = (await readAiPerformance(AI_SAMPLE_PROPERTY))!;
    assert.equal(ai.overview?.rows.length, 90);
    assert.equal(ai.overview?.range?.endDate, bingClock(new Date(), 0).last);
    assert.equal(ai.pages?.rows.length, 15);
    assert.equal(ai.queries?.rows.length, 30);
    assert.deepEqual(ai.pages?.range, ai.overview?.range, "the pages and queries cover the same 90 days");
    assert.ok(ai.summary.citations! > 3000);
    assert.equal(await readAiPerformance("https://shop.example.com/"), null, "only example.com has one");
    assert.equal(seedBingAi(folder), false);
  });

  it("an import the user removes is never put back", async () => {
    await removeAiKind(AI_SAMPLE_PROPERTY, "pages");
    assert.equal(seedBingAi(folder), false);
    assert.equal((await readAiPerformance(AI_SAMPLE_PROPERTY))?.pages, null);
  });
});
