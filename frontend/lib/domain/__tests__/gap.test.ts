// The keyword gap keeps 300 keywords, most searched first. Each competitor's keywords arrive whenever
// DataForSEO answers for it, so when volumes tied, the order and which keywords made the cut used to
// depend on which answer came back first. Ties now go by keyword, so the same data always gives the
// same list.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { keywordGap } from "../service";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const pad = (n: number) => String(n).padStart(4, "0");

/** 400 keywords with the same volume, in the order that competitor's answer lists them. */
const tied = (reverse: boolean) => {
  const list = Array.from({ length: 400 }, (_, i) => ({ keyword: `tied ${pad(i)}`, volume: 500 }));
  return reverse ? list.reverse() : list;
};

/**
 * Answers as DataForSEO would. Both competitors rank for the same keywords, and list them in opposite
 * orders. `first` is the one whose answer comes back first.
 */
function answer(first: string): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(input);
    const [payload] = JSON.parse(init?.body ?? "[{}]") as Record<string, unknown>[];
    asked.push(url.replace("https://api.dataforseo.com/v3", ""));
    const reply = (items: unknown[]) => Response.json({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] });
    if (!url.endsWith("/domain_intersection/live")) return reply([]);
    const competitor = String(payload.target1);
    await new Promise((resolve) => setTimeout(resolve, competitor === first ? 0 : 25));
    const words = [{ keyword: "zebra trail", volume: 9000 }, { keyword: "alpine tent", volume: 700 }, ...tied(competitor === "a.example"), { keyword: "rare", volume: 20 }];
    return reply(
      words.map((w, i) => ({
        keyword_data: { keyword: w.keyword, keyword_info: { search_volume: w.volume } },
        first_domain_serp_element: { rank_group: (i % 90) + 1, url: `https://${competitor}/${i}` },
      })),
    );
  }) as typeof fetch;
  return asked;
}

const gap = () => keywordGap({ you: "me.example", competitors: ["a.example", "b.example"], quadrant: "missing" });

describe("the keyword gap", () => {
  // Every test file in a folder shares one process, so the login is only there while these run.
  const LOGIN = ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"] as const;
  before(() => {
    for (const key of LOGIN) process.env[key] = "made-up";
  });
  after(() => {
    for (const key of LOGIN) delete process.env[key];
  });

  it("gives the same keywords in the same order, whichever competitor's answer comes first", async () => {
    answer("a.example");
    const one = (await gap()).rows.map((r) => r.keyword);
    answer("b.example");
    const two = (await gap()).rows.map((r) => r.keyword);
    assert.equal(one.length, 300);
    assert.deepEqual(one, two);
  });

  it("puts the most searched first, sorts ties by keyword, and cuts the list there", async () => {
    answer("a.example");
    const { rows } = await gap();
    assert.deepEqual(rows.slice(0, 4).map((r) => r.keyword), ["zebra trail", "alpine tent", "tied 0000", "tied 0001"]);
    assert.equal(rows[299].keyword, "tied 0297");
    assert.ok(!rows.some((r) => r.keyword === "rare"));
    // Sorting only changes the order: each row still has both competitors' positions.
    for (const row of rows) assert.deepEqual(Object.keys(row.positions).sort(), ["a.example", "b.example"]);
  });

  it("still makes one request for each competitor, and one for the footprint", async () => {
    const asked = answer("a.example");
    await gap();
    assert.deepEqual(asked.sort(), [
      "/dataforseo_labs/google/bulk_traffic_estimation/live",
      "/dataforseo_labs/google/domain_intersection/live",
      "/dataforseo_labs/google/domain_intersection/live",
    ]);
  });
});
