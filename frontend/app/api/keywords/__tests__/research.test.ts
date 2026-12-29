// Keyword Research asks its price before every paid lookup: for that one lookup, on the site shown. A
// saved one answers free and says so. Paid lookups are counted (fake.lookups).
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { withoutSpend } from "@/lib/ai/no-spend";
import { MINE, OTHER, fake, report } from "./fakes";

const route = await import("../research/route");
const LOOKUP = { seed: "trail shoes", source: "google", locationName: "United States", languageCode: "en", property: MINE };

async function post(body: Record<string, unknown>) {
  const res = await route.POST(
    new NextRequest("http://localhost:7171/api/keywords/research", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const quote = async (extra: Record<string, unknown> = {}) => (await post({ ...LOOKUP, ...extra, quote: true })).json;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const savedRow = (over: Record<string, unknown> = {}) => ({
  query: "trail shoes", engine: "google", location: "United States", language: "en", scope: MINE, createdAt: daysAgo(2), meta: null, data: report("trail shoes"), ...over,
});

describe("Keyword Research's price question", () => {
  beforeEach(() => fake.reset());

  it("asking the price spends nothing, and shows it for the site", async () => {
    const { quote: q } = await quote();
    assert.equal(fake.lookups.length, 0);
    assert.equal(q.site, MINE);
    assert.equal(q.high, 0.168);
    assert.match(q.lines[0], /^DataForSEO Labs: keyword suggestions and question ideas, up to \$0\.168 /);
    assert.equal(typeof q.card, "string");
  });

  it("without an approval nothing is spent", async () => {
    const { status, json } = await post(LOOKUP);
    assert.equal(status, 409);
    assert.equal(json.error, "approval_required");
    assert.equal(fake.lookups.length, 0);
  });

  it("an approval pays for one lookup: the same one again is refused", async () => {
    const { card } = (await quote()).quote;
    const first = await post({ ...LOOKUP, card, fresh: true });
    assert.equal(first.status, 200);
    assert.equal(first.json.seed, "trail shoes");
    assert.equal((await post({ ...LOOKUP, card, fresh: true })).json.error, "approval_required");
    assert.equal(fake.lookups.length, 1);
    assert.equal(fake.saved.length, 1, "saved once, under the site");
    assert.equal(fake.saved[0].scope, MINE);
  });

  it("an approval is only for the lookup and site it was shown for", async () => {
    const { card } = (await quote()).quote;
    for (const other of [{ seed: "road shoes" }, { source: "bing" }, { locationName: "Canada" }, { languageCode: "fr" }, { property: OTHER }, { card: "made-up" }]) {
      assert.equal((await post({ ...LOOKUP, card, ...other })).json.error, "approval_required", JSON.stringify(other));
    }
    assert.equal(fake.lookups.length, 0);
  });

  it("the AI source names the AI model, and a different model needs asking again", async () => {
    const { quote: q } = await quote({ source: "ai" });
    assert.equal(q.high, null);
    assert.match(q.lines.join(" "), /no list price for this call/);
    assert.match(q.lines.join(" "), /Your AI model suggests the keywords: 1 AI call \(OpenAI · gpt-4o, billed to your key\)/);
    fake.ai = { provider: "openai", model: "o3", kind: "api" };
    assert.equal((await post({ ...LOOKUP, source: "ai", card: q.card })).json.error, "approval_required");
    assert.equal(fake.lookups.length, 0);
  });

  it("two requests at the same moment start one lookup, and the others say they joined", async () => {
    fake.hold = true;
    const unstick = setInterval(() => fake.release(), 1000);
    try {
      const { card } = (await quote()).quote;
      const all = Promise.all([post({ ...LOOKUP, card }), post({ ...LOOKUP, card }), post(LOOKUP)]);
      await new Promise((r) => setImmediate(r));
      assert.equal((await quote()).quote.running, true);
      fake.release();
      const answers = await all;
      assert.deepEqual(answers.map((a) => a.status), [200, 200, 200]);
      assert.deepEqual(answers.map((a) => !!a.json.joined), [false, true, true]);
      assert.equal(fake.lookups.length, 1);
    } finally {
      clearInterval(unstick);
    }
  });

  it("a saved lookup for the same site answers free and says when it was made", async () => {
    fake.saved.push(savedRow());
    const { status, json } = await post({ ...LOOKUP, quote: true });
    assert.equal(status, 200);
    assert.equal(json.quote, undefined, "nothing is asked");
    assert.equal(json.seed, "trail shoes");
    assert.equal(typeof json.saved.at, "string");
    assert.equal(fake.lookups.length, 0);
  });

  it("a saved lookup is never another site's, another market's, too old, or asked past", async () => {
    fake.saved.push(savedRow({ scope: OTHER }), savedRow({ location: "Canada" }), savedRow({ createdAt: daysAgo(8) }));
    assert.ok((await quote()).quote.card, "another site's or market's, or an old one, isn't offered");
    fake.saved.push(savedRow());
    assert.ok((await quote({ fresh: true })).quote.card, "Run again asks");
    assert.equal(fake.lookups.length, 0);
  });

  it("the AI source's saved run is only reused in a Brand Voice this site may use", async () => {
    fake.saved.push(savedRow({ engine: "ai", meta: { brandSite: OTHER } }));
    assert.ok((await quote({ source: "ai" })).quote.card);
    // Newer: only the newest saved run of a lookup is looked at.
    fake.saved.push(savedRow({ engine: "ai", meta: { brandSite: MINE }, createdAt: daysAgo(1) }));
    assert.ok((await quote({ source: "ai" })).saved);
  });

  it("when the saved runs can't be read, nothing is spent", async () => {
    const { card } = (await quote()).quote;
    fake.history = false;
    for (const body of [{ ...LOOKUP, quote: true }, { ...LOOKUP, card }]) {
      const { status, json } = await post(body);
      assert.equal(status, 503);
      assert.equal(json.error, "history_unknown");
    }
    assert.equal(fake.lookups.length, 0);
  });

  it("when it can't tell whether DataForSEO is set up, nothing is spent", async () => {
    fake.dfs = "throws";
    const { status, json } = await post(LOOKUP);
    assert.equal(status, 503);
    assert.equal(json.error, "spend_unknown");
    assert.equal(fake.lookups.length, 0);
  });

  it("with no DataForSEO login it's sample data: free, nothing to ask", async () => {
    fake.dfs = false;
    const { status, json } = await post(LOOKUP);
    assert.equal(status, 200);
    assert.equal(json.demo, true);
    assert.equal(fake.lookups.length, 0);
  });

  it("nothing paid runs unattended, even with an approval", async () => {
    const { card } = (await quote()).quote;
    assert.equal((await withoutSpend(() => post({ ...LOOKUP, card }))).json.error, "held");
    assert.equal(fake.lookups.length, 0);
  });
});
