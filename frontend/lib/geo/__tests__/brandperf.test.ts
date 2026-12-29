// The real Brand Performance report, with DataForSEO's answers and the AI model's made up: the user's
// Share of Voice, rank and sentiment must never be another brand's, however similar the names are.
// This file uses nothing the old code didn't have, so it can also be run on that code.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { brandPerformance } from "@/lib/geo/brandperf";
import { setAi } from "./stubs/provider";

const refuse = (async (input: RequestInfo | URL) => {
  throw new Error(`unexpected request: ${String(input)}`);
}) as typeof fetch;

type Score = { brand: string; sentiment: number; drivers?: { name: string; frequency: number }[] };

interface World {
  /** Mentions per name asked about, on Google (ChatGPT has none). A name that isn't here gets no row. */
  mentions: Record<string, number>;
  /** The brands ChatGPT names beside the user's, most mentioned first. */
  found?: string[];
  /** The scores the AI model gives the competitors. Without them, no AI model is set up. */
  scores?: Score[];
}

/** Makes DataForSEO and the AI model answer as `world` says, and runs the real report. */
async function report(brand: string, world: World, competitors?: string[]) {
  const asked: string[][] = [];
  let brief = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const [body] = JSON.parse(String(init?.body)) as Record<string, unknown>[];
    const target = (body.target as { keyword?: string }[] | undefined)?.[0];
    let result: unknown;
    if (url.endsWith("/llm_mentions/cross_aggregated_metrics/live")) {
      const names = (body.targets as { aggregation_key: string }[]).map((t) => t.aggregation_key);
      asked.push(names);
      result = {
        items: names
          .filter((name) => name in world.mentions)
          .map((key) => ({ key, platform: [{ mentions: body.platform === "google" ? world.mentions[key] : 0, ai_search_volume: 10 }] })),
      };
    } else if (url.endsWith("/llm_mentions/aggregated_metrics/live")) {
      result = { total: target?.keyword ? { brand_entities_title: (world.found ?? []).map((key) => ({ key, mentions: 5 })) } : {} };
    } else if (url.endsWith("/llm_mentions/search/live")) {
      result = { items: target?.keyword ? [{ platform: "google", question: `About ${target.keyword}`, answer: `${target.keyword} is a brand.` }] : [] };
    } else if (/\/(llm_mentions\/top_domains|content_analysis\/(summary|phrase_trends))\/live$/.test(url)) {
      result = {};
    } else throw new Error(`unexpected request: ${url}`);
    return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [result] }] }), { status: 200 });
  }) as typeof fetch;

  const { scores } = world;
  if (scores)
    setAi((system, user) => {
      if (system.includes("brand perception analyst"))
        return { sentiment: { positive: 70, neutral: 20, negative: 10 }, score: 75, drivers: [{ name: "Price", sentiment: "positive", frequency: 60 }] };
      if (system.includes("competitive brand analyst")) return { competitors: scores };
      brief = user;
      return { opportunities: [], insight: "" };
    });

  const result = await brandPerformance({ domain: "member.test", brand, competitors });
  assert.equal(result.demo, false);
  return {
    result,
    asked: asked[0],
    brief,
    you: result.competitors.filter((row) => row.isYou).map((row) => row.brand),
    row: (name: string) => result.competitors.find((row) => row.brand === name),
  };
}

const drivers = (frequency: number) => [{ name: "Price", frequency }];

describe("the Brand Performance report", () => {
  // Only while these run: every file here shares one process, and a login could let another test ask for real.
  const LOGIN = { DATAFORSEO_USERNAME: "made-up", DATAFORSEO_PASSWORD: "made-up" };
  before(() => void Object.assign(process.env, LOGIN));
  afterEach(() => {
    setAi(null);
    globalThis.fetch = refuse;
  });
  after(() => {
    for (const key of Object.keys(LOGIN)) delete process.env[key];
  });

  describe("a bigger competitor with a similar name", () => {
    const world: World = {
      mentions: { Trail: 20, "Trail Review": 80 },
      scores: [{ brand: "Trail Review", sentiment: 40, drivers: drivers(33) }],
    };

    it("doesn't give the user its Share of Voice or rank", async () => {
      const { result } = await report("Trail", world, ["Trail Review"]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank, mentions: result.mentions }, { sov: 20, rank: 2, mentions: 20 });
    });

    it("isn't marked as the user, and keeps its own sentiment", async () => {
      const { you, row } = await report("Trail", world, ["Trail Review"]);
      assert.deepEqual(you, ["Trail"]);
      assert.deepEqual([row("Trail")!.sentiment, row("Trail Review")!.sentiment], [75, 40]);
    });

    it("is a competitor in what the AI reads for the advice, beside the user's own numbers", async () => {
      const { brief } = await report("Trail", world, ["Trail Review"]);
      assert.match(brief, /AI Share of Voice: 20% \(rank 2 of 2\)/);
      assert.match(brief, /Trail Review 80%\/40/);
    });

    it("is still left out when it's over 5 times the user's size, as any giant is", async () => {
      const { result } = await report("Trail", { mentions: { Trail: 10, "Trail Review": 60, "Hill Runner": 30 } }, ["Trail Review", "Hill Runner"]);
      assert.deepEqual(result.competitors.map((c) => c.brand), ["Hill Runner", "Trail"]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank }, { sov: 25, rank: 2 });
    });

    it("works the other way round too: the user's is the longer name", async () => {
      const { result, you } = await report("Trail Review", { mentions: { "Trail Review": 20, Trail: 80 } }, ["Trail"]);
      assert.deepEqual(you, ["Trail Review"]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank }, { sov: 20, rank: 2 });
    });
  });

  describe("On, against Salomon and Amazon", () => {
    const world: World = {
      mentions: { On: 30, Salomon: 50, Amazon: 120 },
      found: ["On", "Salomon", "Amazon"],
      scores: [
        { brand: "Amazon", sentiment: 61, drivers: drivers(11) },
        { brand: "Salomon", sentiment: 82, drivers: drivers(22) },
      ],
    };

    it("marks only On as the user, with its own numbers", async () => {
      const { result, you, row } = await report("On", world, ["Salomon", "Amazon"]);
      assert.deepEqual(you, ["On"]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank }, { sov: 15, rank: 3 });
      assert.deepEqual(["On", "Salomon", "Amazon"].map((name) => [name, row(name)!.sov, row(name)!.sentiment]), [["On", 15, 75], ["Salomon", 25, 82], ["Amazon", 60, 61]]);
    });

    it("finds both as competitors", async () => {
      const { asked } = await report("On", world);
      assert.deepEqual(asked, ["On", "Salomon", "Amazon"]);
    });
  });

  describe("finding competitors", () => {
    it("ignores the user's brand however it's written, and nothing else", async () => {
      const { asked } = await report("Example Com", {
        mentions: {},
        found: ["example", "Lane", "Example Eyewear", "example.com", "Exam", "EXAMPLE COM", "Lumeno"],
      });
      assert.deepEqual(asked, ["Example Com", "Lane", "Exam", "Lumeno"]);
    });

    it("asks about four at most, each once", async () => {
      const { asked } = await report("Trail", { mentions: {}, found: ["Trail Review", "trail review", "A1", "B2", "C3", "D4"] });
      assert.deepEqual(asked, ["Trail", "Trail Review", "A1", "B2", "C3"]);
    });
  });

  describe("competitors the user types", () => {
    it("never include the user's own brand or the same name twice, which would count mentions twice", async () => {
      const { result, asked, you } = await report("Trail", { mentions: { Trail: 20, "Hill Runner": 60 } }, [" trail ", "Trail", "Hill Runner", "hill runner"]);
      assert.deepEqual(asked, ["Trail", "Hill Runner"]);
      assert.deepEqual(you, ["Trail"]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank, mentions: result.mentions }, { sov: 25, rank: 2, mentions: 20 });
    });
  });

  describe("a competitor the user types whose name is a variant of theirs", () => {
    it("is a competitor, not the user", async () => {
      const { result, you, row } = await report("Acme", { mentions: { Acme: 20, "Acme Inc": 80 }, scores: [{ brand: "Acme Inc", sentiment: 40 }] }, ["Acme Inc"]);
      assert.deepEqual(you, ["Acme"]);
      assert.deepEqual([row("Acme")!.sentiment, row("Acme Inc")!.sentiment], [75, 40]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank }, { sov: 20, rank: 2 });
    });

    it("is left out when it's over 5 times the user's size, like any other", async () => {
      const { result } = await report("Acme", { mentions: { Acme: 10, "Acme Inc": 60, "Hill Runner": 30 } }, ["Acme Inc", "Hill Runner"]);
      assert.deepEqual(result.competitors.map((c) => [c.brand, c.sov]), [["Hill Runner", 75], ["Acme", 25]]);
    });
  });

  describe("the names the AI writes", () => {
    const LONG = "The Very Long Outdoor Equipment Brand Name Of Somewhere";

    it("gives each competitor only its own sentiment and drivers", async () => {
      const { result, row } = await report(
        "Hill Runner",
        {
          mentions: { "Hill Runner": 50, Trail: 40, "Trail Review": 30 },
          scores: [
            { brand: "Trail Review", sentiment: 91, drivers: drivers(90) },
            { brand: "trail", sentiment: 35, drivers: drivers(10) },
          ],
        },
        ["Trail", "Trail Review"],
      );
      assert.deepEqual([row("Trail")!.sentiment, row("Trail Review")!.sentiment], [35, 91]);
      const price = result.heatmap.rows.find((r) => r.driver === "Price")!;
      assert.deepEqual(Object.fromEntries(price.values.map((v) => [v.brand, v.frequency])), { "Hill Runner": 60, Trail: 10, "Trail Review": 90 });
    });

    it("leaves out a name that fits no competitor, or more than one", async () => {
      const { result, row } = await report(
        "Hill Runner",
        {
          mentions: { "Hill Runner": 50, "Trail Review": 30, "Acme Inc": 20, "Acme Store": 10 },
          scores: [
            { brand: "Trail", sentiment: 99, drivers: drivers(99) },
            { brand: "Acme", sentiment: 88, drivers: drivers(88) },
          ],
        },
        ["Trail Review", "Acme Inc", "Acme Store"],
      );
      assert.deepEqual(["Trail Review", "Acme Inc", "Acme Store"].map((name) => row(name)!.sentiment), [0, 0, 0]);
      assert.deepEqual(result.heatmap.brands, ["Hill Runner"]);
    });

    it("matches a competitor's name that was cut at 40 letters, in the table and the heatmap", async () => {
      const { result, row } = await report(
        "Hill Runner",
        { mentions: { "Hill Runner": 50, [LONG]: 30 }, scores: [{ brand: LONG, sentiment: 64, drivers: drivers(44) }] },
        [LONG],
      );
      assert.equal(row(LONG)!.sentiment, 64);
      assert.deepEqual(result.heatmap.brands, ["Hill Runner", LONG]);
    });
  });

  describe("a user DataForSEO gives no row", () => {
    it("is last with 0%, not first", async () => {
      const { result, you } = await report("Trail", { mentions: { "Trail Review": 80, "Hill Runner": 20 } }, ["Trail Review", "Hill Runner"]);
      assert.deepEqual(you, ["Trail"]);
      assert.deepEqual({ sov: result.sov, rank: result.sovRank, of: result.competitors.length }, { sov: 0, rank: 3, of: 3 });
    });
  });
});
