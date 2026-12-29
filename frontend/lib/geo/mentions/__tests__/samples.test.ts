// Made-up search_mentions samples (ChatGPT, harborlane.example / "harborlane"): ./fixtures/*.sample.json.
// What these hold on to: two includes mean AND, every field the docs named is really there, and what a row
// matched only by "read" looks like. The ChatGPT ones were sent with search_scope ["any"]; the Google one with
// the payload plan.ts sends. Nothing here calls anything; the fixtures are read from disk.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import "./setup";
import { whoOf, withEntityNames } from "../../visibility/parse";
import { readableAnswer } from "../highlight";
import { parseSearch } from "../parse";
import { LLM_MENTIONS_PRICE, roundUsd } from "../../../dataforseo/prices";

type Env = { note: string; cost: number; payload: { target: { search_scope: string[] }[] }; result: Record<string, unknown>[] };
const here = path.dirname(fileURLToPath(import.meta.url));
const real = (name: string): Env => JSON.parse(readFileSync(path.join(here, "fixtures", `search-mentions-chatgpt-${name}.sample.json`), "utf8"));
const who = whoOf("harborlane.example", "harborlane");
const rows = (name: string) => parseSearch(real(name).result[0], "chat_gpt", who);
const NAMES = ["domain", "keyword", "both"];

describe("search_mentions samples", () => {
  it("are marked made up, and were sent with the scope they were", () => {
    for (const name of NAMES) {
      assert.match(real(name).note, /^Made-up sample/);
      for (const entity of real(name).payload.target) assert.deepEqual(entity.search_scope, ["any"]);
    }
  });

  it("two includes mean AND: why plan.ts runs two searches", () => {
    const [domain, keyword, both] = NAMES.map((n) => rows(n).total);
    assert.deepEqual([domain, keyword, both], [28_000, 100_000, 23_000]);
    assert.ok(both < domain && both < keyword);
  });

  it("the price is exact: one request and three rows", () => {
    for (const name of NAMES) {
      assert.equal(rows(name).got, 3);
      assert.equal(real(name).cost, roundUsd(LLM_MENTIONS_PRICE.perRequest + 3 * LLM_MENTIONS_PRICE.perRow));
    }
  });

  it("every field the docs named parses: dates, model, volume by month, answer, fan-out, sources", () => {
    for (const name of NAMES) {
      for (const r of rows(name).records) {
        assert.ok(r.question && r.answer, r.question);
        assert.equal(r.platform, "chat_gpt");
        assert.ok(r.model);
        assert.ok(Number.isFinite(Date.parse(String(r.firstResponseAt))) && Number.isFinite(Date.parse(String(r.lastResponseAt))));
        assert.ok((r.aiSearchVolume ?? 0) > 0);
        assert.ok(r.monthly.length > 0);
        assert.ok(r.fanOut.length >= 1);
      }
    }
  });

  it("URLs are cleaned of utm_source", () => {
    const urls = NAMES.flatMap((n) => rows(n).records.flatMap((r) => [...r.sources.map((s) => s.url), ...(r.citedUrl ? [r.citedUrl] : [])]));
    assert.ok(urls.length > 0);
    assert.ok(urls.every((u) => !/utm_source/i.test(u)), "no tracking left on a cited page");
  });

  it("brand_entities was empty on all 9 rows: the drawer has no brands section to show", () => {
    const records = NAMES.flatMap((n) => rows(n).records);
    assert.equal(records.length, 9);
    assert.ok(records.every((r) => r.brandEntities.length === 0));
  });

  it("with scope any, a row can match on what the model read alone: it keeps that label, cited and named stay false", () => {
    const records = rows("domain").records;
    const only = records.filter((r) => r.read && !r.citedUrl && !r.named);
    assert.deepEqual(only.map((r) => r.question), ["which harborlane shoes cost $1,000?", "why do rowers wear canvas shoes?"]);
    const cited = records.find((r) => r.citedUrl)!;
    assert.equal(cited.citedUrl, "https://www.harborlane.example/w/price-for-wet-streets/");
    assert.equal(cited.named, true);
  });

  it("ChatGPT's entity mark-up reaches nobody: the answer and the excerpt read the plain name, and it still counts as named", () => {
    const raw = real("keyword").result[0] as { items: { question: string; answer: string }[] };
    const item = raw.items.find((i) => i.question === "which running shoe is popular right now?")!;
    assert.match(item.answer, /\uE200entity\uE202\["brand","Kelmio Court"\]\uE201/, "the sample has it");
    const row = rows("keyword").records.find((r) => r.question === item.question)!;
    assert.match(row.answer, /Kelmio Court/);
    assert.doesNotMatch(`${row.answer} ${row.excerpt}`, /entity\[|[\uE200-\uE2FF]/);
    assert.equal(row.named, true);
    assert.equal(readableAnswer(item.answer).includes("entity"), false, "a row stored before this reads clean too");
  });

  it("the mark-up costs nothing to strip, and a plain mention of the word stays", () => {
    assert.equal(withEntityNames('see \uE200entity\uE202["brand","Kelmio",{"x":1}]\uE201 today'), "see Kelmio today");
    assert.equal(withEntityNames('see entity["brand","Kelmio"] today'), "see Kelmio today");
    assert.equal(withEntityNames("an entity in SEO [1]"), "an entity in SEO [1]");
    const started = Date.now();
    withEntityNames('entity["'.repeat(50_000));
    assert.ok(Date.now() - started < 500);
  });

  it("a keyword row names the brand without citing the site", () => {
    const row = rows("keyword").records.find((r) => r.question === "what is the most expensive running shoe?")!;
    assert.deepEqual([!!row.citedUrl, row.named, row.read], [false, true, false]);
  });
});

describe("a search_mentions sample on Google, with the domain search plan.ts sends", () => {
  const env = JSON.parse(readFileSync(path.join(here, "fixtures", "search-mentions-google-domain.sample.json"), "utf8")) as Env;
  const page = parseSearch(env.result[0], "google", who);

  it("was sent with search_scope sources, and every row it billed really cites the domain", () => {
    assert.match(env.note, /^Made-up sample/);
    assert.deepEqual(env.payload.target[0].search_scope, ["sources"]);
    assert.equal(page.total, 140_000);
    assert.equal(env.cost, roundUsd(LLM_MENTIONS_PRICE.perRequest + 3 * LLM_MENTIONS_PRICE.perRow));
    assert.equal(page.records.length, 3);
    for (const r of page.records) {
      assert.ok(r.citedUrl && /harborlane\.example/.test(r.citedUrl), r.question);
      assert.ok((r.citedRank ?? 0) >= 1);
    }
  });

  it("Google has no pool, brands or fan-out, and that reads as empty, not as a failure", () => {
    for (const r of page.records) {
      assert.equal(r.platform, "google");
      assert.equal(r.model, "google_ai_overview");
      assert.equal(r.read, false);
      assert.deepEqual(r.searchResults, []);
      assert.deepEqual(r.brandEntities, []);
      assert.deepEqual(r.fanOut, []);
      assert.equal(r.monthly.length, 12);
      assert.ok((r.aiSearchVolume ?? 0) > 0);
    }
  });
});
