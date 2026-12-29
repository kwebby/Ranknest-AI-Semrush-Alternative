// What the AI Responses page saves after a run: only real answers, and no comparison made with a sample.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { useAiResponses } from "@/components/airesponses/useAiResponses";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { demoAnalysis, demoAnswer, type ProviderId } from "@/lib/geo/ai-responses";

/** Between tests, every request is refused. The real fetch never comes back. */
const refuse = (async (input: RequestInfo | URL) => {
  throw new Error(`unexpected request: ${String(input)}`);
}) as typeof fetch;
after(() => void (globalThis.fetch = refuse));

const PROMPT = "best trail shoes";
const COMPARISON = { ...demoAnalysis(["chat_gpt"]), intent: "Real comparison", brands: [] };

type Kind = "real" | "sample" | "error" | "empty";
interface Call {
  path: string;
  body: Record<string, unknown>;
}
interface SavedBundle {
  prompt: string;
  answers: { provider: string; cost?: number | null }[];
  analysis: { intent: string } | null;
}

const realAnswer = (provider: ProviderId) => ({ ...demoAnswer(provider, PROMPT, "m"), answer: `${provider} really said this.`, sources: [], cost: 0.0312 });

/** Runs the page's own search, with each assistant answering as `kinds` says. */
async function search(kinds: Partial<Record<ProviderId, Kind>>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ path, body });
    const answer = (json: unknown) => new Response(JSON.stringify(json), { status: 200 });
    if (path === "/api/geo/ai-responses") {
      const provider = body.provider as ProviderId;
      const kind = kinds[provider];
      if (kind === "error") return answer({ error: "fetch_failed" });
      if (kind === "empty") return answer({ answer: { ...realAnswer(provider), answer: " " } });
      return kind === "sample" ? answer({ answer: demoAnswer(provider, PROMPT, "m"), demo: true }) : answer({ answer: realAnswer(provider) });
    }
    if (path === "/api/geo/ai-responses/analyze") return answer({ analysis: body.demo ? demoAnalysis(["chat_gpt"]) : COMPARISON });
    if (path === "/api/geo/ai-responses/save") return answer({ id: "run-new" });
    throw new Error(`unexpected request: ${path}`);
  }) as typeof fetch;

  let savedId: string | null = null;
  const page = mount(useAiResponses, (id: string) => void (savedId = id));
  const requests = (Object.keys(kinds) as ProviderId[]).map((provider) => ({ provider, model: "m", webSearch: true }));
  await page.result.run(PROMPT, requests);
  await page.settle();
  const of = (path: string) => calls.filter((c) => c.path === `/api/geo/ai-responses${path}`);
  return { page: page.result, savedId, compared: of("/analyze"), saved: of("/save").map((c) => c.body.bundle as SavedBundle) };
}

describe("what a run saves", () => {
  it("only samples: nothing, though they and their comparison are shown", async () => {
    const { page, savedId, saved, compared } = await search({ chat_gpt: "sample", gemini: "sample" });
    assert.equal(saved.length, 0);
    assert.equal(savedId, null);
    assert.deepEqual(page.runs.map((r) => [r.provider, r.status, r.demo]), [["chat_gpt", "done", true], ["gemini", "done", true]]);
    assert.equal(compared[0].body.demo, true);
    assert.equal(page.analysis?.brands[0].name, "Acme Pro");
  });

  it("only real answers: all of them, with their costs and the comparison", async () => {
    const { savedId, saved, compared } = await search({ chat_gpt: "real", gemini: "real" });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].prompt, PROMPT);
    assert.deepEqual(saved[0].answers.map((a) => [a.provider, a.cost]), [["chat_gpt", 0.0312], ["gemini", 0.0312]]);
    assert.equal(compared[0].body.demo, false);
    assert.equal(saved[0].analysis?.intent, "Real comparison");
    assert.equal(savedId, "run-new");
  });

  for (const [first, second] of [["sample", "real"], ["real", "sample"]] as const)
    it(`both (${first}, then ${second}): the real one, without the comparison`, async () => {
      const { page, saved } = await search({ chat_gpt: first, gemini: second });
      assert.equal(saved.length, 1);
      assert.deepEqual(saved[0].answers.map((a) => [a.provider, a.cost]), [[first === "real" ? "chat_gpt" : "gemini", 0.0312]]);
      assert.equal(saved[0].analysis, null);
      assert.ok(page.analysis, "the comparison is still shown");
    });

  it("a sample, beside an error and an empty answer: nothing", async () => {
    const { saved } = await search({ chat_gpt: "sample", gemini: "error", claude: "empty" });
    assert.equal(saved.length, 0);
  });

  it("a real answer beside an error: the real one, with the comparison", async () => {
    const { saved } = await search({ chat_gpt: "error", gemini: "real" });
    assert.deepEqual(saved.map((b) => b.answers.map((a) => a.provider)), [["gemini"]]);
    assert.equal(saved[0].analysis?.intent, "Real comparison");
  });
});
