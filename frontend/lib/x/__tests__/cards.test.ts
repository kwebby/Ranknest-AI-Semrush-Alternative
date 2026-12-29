// AI chat's way into X Master's writing (lib/ai/tools/xdrafts.ts, x_ideas generate): its two cards say the
// price before anything is paid for, as the Ideas page does (lib/x/jobs/price). AI chat's own tool harness,
// with every service stubbed: nothing is generated, read from X, or sent anywhere.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { ctxFor, reporter, setToolServiceOverrides } from "../../ai/tools/__tests__/harness";
import { fakeProvider } from "./fakeProvider";

const { runTool } = await import("../../ai/tools/registry");
const { saveProfile } = await import("../profiles");

const X = "x:@pricedx";
await saveProfile(X, { name: "Priced", handle: "pricedx" });

describe("AI chat's cards for writing X ideas", () => {
  const KEYS = { AI_PROVIDER: "openai", AI_MODEL: "gpt-card", OPENAI_API_KEY: "test-openai-key" };
  after(() => {
    setToolServiceOverrides(null);
    for (const name of Object.keys(KEYS)) delete process.env[name];
  });

  it("say the price: the AI's, then the live posts' for each tracker", async () => {
    Object.assign(process.env, KEYS);
    let generated = 0;
    const tracker = (id: string, target: string) => ({ id, property: X, kind: "topic", target, enabled: true, intervalMinutes: 1440, lastRunAt: null, createdAt: "2026-12-01T00:00:00Z" });
    setToolServiceOverrides({
      aiConfigured: async () => true,
      xData: async () => fakeProvider,
      liveXTrackers: async () => [tracker("t1", "boots"), tracker("t2", "tents")] as never,
      generateXIdeas: (async () => {
        generated += 1;
        return { ideas: [], generated: 0, signalsUsed: 0, usd: 0, population: "sub25k", trackersRead: 0, shared: false };
      }) as never,
    });
    // Yes to the AI, no to reading X.
    const r = reporter((c) => c.spend === "ai");
    await runTool("x_ideas", { action: "generate" }, ctxFor({ siteUrl: null, property: null, scope: X, kbNamespace: X, conversationId: "priced-chat", report: r.report }));
    const [ai, x] = r.log.confirms;
    assert.equal(ai.spend, "ai");
    assert.match(ai.detail, /^One request to gpt-card on your OpenAI key, using up to about 4,000 tokens in and 2,400 out\. OpenAI bills it at that model's rate\. Before that, one search of your brain, a small embeddings request on your OpenAI key\. It's grounded in @pricedx's indexed writing/);
    assert.equal(x.spend, "x");
    assert.match(x.detail, /^“boots”, “tents”: 10 posts each through Test X data, for up to \$0\.006 in all\./);
    assert.equal(generated, 1, "the ideas are only written after the yes");
  });
});
