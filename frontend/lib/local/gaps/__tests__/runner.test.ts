// The paid half of a gap check: the Labs payloads (competitor first, intersections false; your 11–100),
// reading DataForSEO's documented items, the price card, and the run: written before anything is sent,
// each answer saved as it arrives with the cost DataForSEO reported, a failed call noted (and its cost
// kept), the summary set, and an identical second click joining the first instead of paying twice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { intersectionPayload, intersectionRows, LABS_PATHS, rankedPayload, rankedRows, type LabsAnswer } from "../labs";
import { cleanCompetitors, gapQuote, runGaps, startGaps, type GapOrder } from "../runner";
import type { GapRunData } from "../types";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A domain_intersection item as DataForSEO's docs describe it (intersections false: no second element). */
const intersectionItem = (keyword: string, volume: number, rank: number) => ({
  se_type: "google",
  keyword_data: {
    se_type: "google", keyword, location_code: 2840, language_code: "en",
    keyword_info: { se_type: "google", search_volume: volume, cpc: 4.2, competition_level: "HIGH", search_volume_trend: { monthly: 5, quarterly: 10, yearly: 20 } },
    keyword_properties: { se_type: "google", keyword_difficulty: 35, detected_language: "en" },
    search_intent_info: { se_type: "google", main_intent: "commercial", foreign_intent: null },
  },
  first_domain_serp_element: { se_type: "google", type: "organic", rank_group: rank, rank_absolute: rank + 2, domain: "lonestarsmiles.example", url: `https://lonestarsmiles.example/${keyword.replace(/ /g, "-")}`, etv: 12.5 },
  second_domain_serp_element: null,
});

describe("the Labs calls", () => {
  it("asks for the competitor's keywords you don't have, and yours past page 1, most searched first", () => {
    const a = intersectionPayload("lonestarsmiles.example", "brightsmiledental.example", "United States", "en");
    assert.equal(a.target1, "lonestarsmiles.example");
    assert.equal(a.target2, "brightsmiledental.example");
    assert.equal(a.intersections, false);
    assert.equal(a.location_name, "United States");
    assert.deepEqual(a.order_by, ["keyword_data.keyword_info.search_volume,desc"]);
    const b = rankedPayload("brightsmiledental.example", "United States", "en");
    assert.deepEqual(b.filters, [["ranked_serp_element.serp_item.rank_group", ">", 10], "and", ["keyword_data.keyword_info.search_volume", ">", 10]]);
  });

  it("reads domain_intersection items: the competitor's position is the first element's", () => {
    const rows = intersectionRows({ total_count: 2, items: [intersectionItem("emergency dentist austin", 880, 3), null, { keyword_data: {} }, intersectionItem("dentist 78704", 210, 14)] });
    assert.deepEqual(rows[0], { keyword: "emergency dentist austin", volume: 880, kd: 35, intent: "commercial", cpc: 4.2, position: 3, url: "https://lonestarsmiles.example/emergency-dentist-austin" });
    assert.equal(rows.length, 2);
  });

  it("reads ranked_keywords items", () => {
    const sample = JSON.parse(readFileSync(path.join(here, "../../../geo/visibility/__tests__/fixtures/labs-ranked-keywords-live.sample.json"), "utf8"));
    const rows = rankedRows(sample.response.tasks[0].result[0]);
    assert.ok(rows.length > 0);
    assert.equal(rows[0].keyword, "car range");
    assert.equal(rows[0].volume, 140);
    assert.equal(rows[0].kd, 7);
    assert.ok(typeof rows[0].position === "number" && rows[0].position > 0);
  });
});

describe("the price card", () => {
  it("quotes every call at its most: the task and every item it may return", () => {
    const q = gapQuote("brightsmiledental.example", ["a.com", "b.com"]);
    // Two intersections of up to 300 items and your list of up to 500: 3 × $0.012 + 1,100 × $0.00012.
    assert.equal(q.price, 0.168);
    assert.equal(q.lines.length, 3);
  });

  it("compares real websites only, never yours, at most five", () => {
    assert.deepEqual(cleanCompetitors(["https://www.A.com/x", "a.com", "me.com", "not a site", 7, "b.com", "c.com", "d.com", "e.com", "f.com"], "me.com"), ["a.com", "b.com", "c.com", "d.com", "e.com"]);
  });
});

type Saved = { data?: GapRunData; cost?: number | null; status?: string; note?: string | null; summary?: Record<string, unknown> | null };

function memoryStore(running: { id: string; businessId: string; kind: string; status: string }[] = []) {
  const writes: Saved[] = [];
  let n = 0;
  return {
    writes,
    runningRuns: async (kind: string) => running.filter((r) => r.kind === kind && r.status === "running") as never,
    startRun: async <T,>(businessId: string, kind: string, label: string, data: T) => {
      writes.push({ data: JSON.parse(JSON.stringify(data)), status: "running" });
      return { id: `run-${++n}`, businessId, kind, label, status: "running", cost: null, data, note: null, createdAt: "", finishedAt: null } as never;
    },
    updateRun: async <T,>(_id: string, patch: { data?: T } & Omit<Saved, "data">) => {
      writes.push(JSON.parse(JSON.stringify(patch)));
      return null as never;
    },
  };
}

const business = {
  id: "biz", property: "sc-domain:example.com", cid: "111", placeId: null, name: "Bright Smile Dental", category: "Dentist", categories: ["Dentist"], address: null, city: "Austin", region: "TX",
  countryCode: "US", lat: 30.27, lng: -97.74, rating: 4.8, reviews: 312, phone: null, url: null, domain: "brightsmiledental.example", claimed: true, photos: 10, priceLevel: null,
  openNow: null, locationName: "United States", keywords: ["dentist"], watched: [], prompts: [], createdAt: "", updatedAt: "",
};

const order = (domains: string[]): GapOrder => ({ business, you: "brightsmiledental.example", competitors: domains.map((d) => ({ domain: d, name: null, cid: null, from: "typed" as const })), locationName: "United States", languageCode: "en" });

describe("a check", () => {
  it("saves each answer as it arrives, with DataForSEO's cost, and keeps a failed call's cost", async () => {
    const store = memoryStore();
    const asked: string[] = [];
    const ask = async (p: string, payload: Record<string, unknown>): Promise<LabsAnswer> => {
      asked.push(`${p.split("/")[3]}:${String(payload.target1 ?? payload.target)}`);
      if (payload.target1 === "down.com") throw Object.assign(new Error("DataForSEO: Internal Error"), { cost: 0.012 });
      if (p === LABS_PATHS.ranked) return { rows: [{ keyword: "dentist austin", volume: 2400, kd: 40, intent: "commercial", cpc: 6, position: 18, url: "" }], total: 1, cost: 0.01212 };
      return { rows: intersectionRows({ items: [intersectionItem("emergency dentist austin", 880, 3)] }), total: 1, cost: 0.01212 };
    };
    const run = { id: "run-x", businessId: "biz", kind: "gaps" as const, label: "", status: "running" as const, cost: null, data: { you: "brightsmiledental.example", locationName: "United States", languageCode: "en", competitors: order(["a.com", "down.com"]).competitors, parts: {}, own: null }, note: null, createdAt: "", finishedAt: null };
    await runGaps(run, order(["a.com", "down.com"]), ask, store);
    assert.deepEqual(asked.sort(), ["domain_intersection:a.com", "domain_intersection:down.com", "ranked_keywords:brightsmiledental.example"]);
    // The first write marks every part running, before any answer.
    assert.equal(store.writes[0].data?.parts["a.com"].status, "running");
    // One write per answer as it arrives, then the last one with the status.
    assert.ok(store.writes.length >= 4);
    const last = store.writes.at(-1)!;
    assert.equal(last.status, "done");
    assert.equal(last.cost, 0.03624);
    assert.equal(last.data?.parts["down.com"].status, "failed");
    assert.equal(last.data?.parts["down.com"].cost, 0.012);
    assert.match(String(last.note), /1 of 3 calls failed: DataForSEO: Internal Error/);
    assert.deepEqual(last.summary, { gaps: 2, competitors: 1, keywords: 2 });
  });

  it("fails, saying so, when no competitor's keywords came back", async () => {
    const store = memoryStore();
    const ask = async (p: string): Promise<LabsAnswer> => {
      if (p === LABS_PATHS.ranked) return { rows: [], total: 0, cost: 0.012 };
      throw new Error("DataForSEO: You don't have enough funds");
    };
    const run = { id: "run-y", businessId: "biz", kind: "gaps" as const, label: "", status: "running" as const, cost: null, data: { you: "brightsmiledental.example", locationName: "United States", languageCode: "en", competitors: order(["a.com"]).competitors, parts: {}, own: null }, note: null, createdAt: "", finishedAt: null };
    await runGaps(run, order(["a.com"]), ask, store);
    assert.equal(store.writes.at(-1)!.status, "failed");
  });

  it("writes the run before anything is sent, and an identical second order joins the first", async () => {
    const store = memoryStore();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let works = 0;
    const work = async () => {
      works += 1;
      assert.equal(store.writes.length, 1, "the run is written first");
      await gate;
    };
    const first = startGaps(order(["a.com", "b.com"]), work, store);
    const second = startGaps(order(["b.com", "a.com"]), work, store);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.runId, "run-1");
    assert.equal(b.runId, "run-1");
    assert.equal(b.joined, true);
    release();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(works, 1);
    // Once it's finished, the same order is a new check.
    const third = await startGaps(order(["a.com", "b.com"]), async () => undefined, store);
    assert.equal(third.runId, "run-2");
    assert.equal(third.joined, false);
  });

  it("is refused while this business has a gap check running (after a restart `once` doesn't know it): nothing is bought", async () => {
    const store = memoryStore([{ id: "run-old", businessId: "biz", kind: "gaps", status: "running" }]);
    let works = 0;
    const r = await startGaps(order(["c.com"]), async () => void (works += 1), store);
    assert.deepEqual(r, { runId: null, joined: false, busy: "run-old" });
    assert.equal(store.writes.length, 0, "no run written");
    assert.equal(works, 0);
    // Another business's running check doesn't stop this one.
    const other = memoryStore([{ id: "run-x", businessId: "someone-else", kind: "gaps", status: "running" }]);
    assert.equal((await startGaps(order(["d.com"]), async () => undefined, other)).runId, "run-1");
  });
});
