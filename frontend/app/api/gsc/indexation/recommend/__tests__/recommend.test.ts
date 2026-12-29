// The Indexation report's "Why?" for a page: opening it must never spend, and the AI call runs only
// after the user approves its price, once per approval, for the page, site and model shown.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { withoutSpend } from "@/lib/ai/no-spend";
import { MINE, OTHER, fake } from "./fakes";

const route = await import("../route");
const PAGE = "https://mine.example/boots";

async function post(body: Record<string, unknown>) {
  const res = await route.POST(
    new NextRequest("http://localhost:7171/api/gsc/indexation/recommend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const quote = async (url = PAGE, property = MINE) => (await post({ property, url, quote: true })).json.quote;

describe("the price question for a page's diagnosis", () => {
  beforeEach(() => fake.reset());

  it("asking the price spends nothing, and names the model and its size", async () => {
    const q = await quote();
    assert.equal(fake.diagnoses.length, 0);
    assert.match(q.price, /^1 AI call \(OpenAI · gpt-4o, billed to your key\) · about 5,000 tokens, at most 4,000 of them written$/);
    assert.equal(typeof q.card, "string");
  });

  it("without an approval nothing is spent", async () => {
    const { status, json } = await post({ property: MINE, url: PAGE });
    assert.equal(status, 409);
    assert.equal(json.error, "approval_required");
    assert.equal(fake.diagnoses.length, 0);
  });

  it("an approval pays for one diagnosis: the same one again is refused", async () => {
    const { card } = await quote();
    const first = await post({ property: MINE, url: PAGE, card });
    assert.equal(first.status, 200);
    assert.equal(first.json.page.url, PAGE);
    const again = await post({ property: MINE, url: PAGE, card });
    assert.equal(again.json.error, "approval_required");
    assert.deepEqual(fake.diagnoses, [`${MINE} ${PAGE}`]);
    assert.equal(fake.recorded, 1, "the Brain learns it once");
  });

  it("an approval is only for the page, site and model it was shown for", async () => {
    const { card } = await quote();
    assert.equal((await post({ property: MINE, url: `${PAGE}/other`, card })).json.error, "approval_required");
    assert.equal((await post({ property: OTHER, url: PAGE, card })).status, 403);
    fake.ai = { provider: "openai", model: "o3", kind: "api" };
    assert.equal((await post({ property: MINE, url: PAGE, card })).json.error, "approval_required");
    assert.equal((await post({ property: MINE, url: PAGE, card: "made-up" })).json.error, "approval_required");
    assert.equal(fake.diagnoses.length, 0);
  });

  it("two requests at the same moment start one diagnosis, and the second says it joined", async () => {
    fake.hold = true;
    // A held diagnosis goes on after a second, so code that starts more than one fails here instead of waiting.
    const unstick = setInterval(() => fake.release(), 1000);
    try {
      const { card } = await quote();
      const both = Promise.all([post({ property: MINE, url: PAGE, card }), post({ property: MINE, url: PAGE, card }), post({ property: MINE, url: PAGE })]);
      await new Promise((r) => setImmediate(r));
      assert.equal((await quote()).running, true, "the price question says it's running");
      fake.release();
      const answers = await both;
      assert.deepEqual(answers.map((a) => a.status), [200, 200, 200]);
      assert.deepEqual(answers.map((a) => !!a.json.joined), [false, true, true]);
      assert.equal(fake.diagnoses.length, 1);
      assert.equal(fake.recorded, 1);
    } finally {
      clearInterval(unstick);
    }
  });

  it("with no AI model the built-in rules answer: free, so nothing to approve", async () => {
    fake.ai = null;
    const q = await quote();
    assert.equal(q.card, undefined);
    assert.match(q.price, /^Free: no AI model is set up/);
    assert.equal((await post({ property: MINE, url: PAGE })).status, 200);
    assert.equal(fake.diagnoses.length, 1);
  });

  it("when the AI settings can't be read, nothing is spent", async () => {
    const { card } = await quote();
    fake.ai = "throws";
    const { status, json } = await post({ property: MINE, url: PAGE, card });
    assert.equal(status, 503);
    assert.equal(json.error, "ai_unknown");
    assert.equal(fake.diagnoses.length, 0);
  });

  it("nothing paid runs unattended, even with an approval", async () => {
    const { card } = await quote();
    const { json } = await withoutSpend(() => post({ property: MINE, url: PAGE, card }));
    assert.equal(json.error, "held");
    assert.equal(fake.diagnoses.length, 0);
  });

  it("a site the account doesn't have gets no price and no diagnosis", async () => {
    assert.equal((await post({ property: OTHER, url: PAGE, quote: true })).status, 403);
    assert.equal(fake.diagnoses.length, 0);
  });
});
