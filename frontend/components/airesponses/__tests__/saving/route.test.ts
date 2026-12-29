// The save route with a real History and Brain (PGlite in a temporary folder): sample answers never
// reach either, whatever the page sends.
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { useAiResponses } from "@/components/airesponses/useAiResponses";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { AI_MODE_MODEL, demoAnalysis, demoAnswer, type AiAnswer, type AiBundle, type ProviderId } from "@/lib/geo/ai-responses";

const { pg } = await import("@/lib/db/pg");
const db = (await pg())!;
assert.ok(db, "PGlite should start in the temporary folder");
const { ingestBacklog } = await import("@/lib/brain/ingest");
const { POST: answerRoute } = await import("@/app/api/geo/ai-responses/route");
const { POST: analyzeRoute } = await import("@/app/api/geo/ai-responses/analyze/route");
const { POST: saveRoute } = await import("@/app/api/geo/ai-responses/save/route");

/** Between tests, every request is refused. The real fetch never comes back. */
const refuse = (async (input: RequestInfo | URL) => {
  throw new Error(`unexpected request: ${String(input)}`);
}) as typeof fetch;
globalThis.fetch = refuse;
afterEach(async () => {
  globalThis.fetch = refuse;
  await brainDone();
  await db.query("DELETE FROM history");
  await db.query("DELETE FROM brain_edges");
  await db.query("DELETE FROM brain_nodes");
});
after(async () => {
  await brainDone();
  await db.end().catch(() => undefined);
});

/** Saving hands the run to the Brain on a timer: waits until that's started, then until it's done. */
async function brainDone(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 400));
  for (let i = 0; i < 200 && ingestBacklog() > 0; i++) await new Promise((resolve) => setTimeout(resolve, 25));
}

const post = (body: unknown) =>
  new NextRequest("http://127.0.0.1/api/geo/ai-responses", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

const sample = (provider: ProviderId): AiAnswer => demoAnswer(provider, "best trail shoes", "m");
const real = (provider: ProviderId): AiAnswer => ({
  ...sample(provider),
  answer: "Hill Runner makes the best trail shoes.",
  sources: [{ title: "Hill Runner", url: "https://hillrunner.test/shoes" }],
  cost: 0.0312,
});
const comparison = { ...demoAnalysis(["chat_gpt"]), brands: [{ name: "Hill Runner", sentiment: "positive" as const, mentionedBy: ["chat_gpt" as const] }] };

async function save(answers: unknown[], analysis: AiBundle["analysis"]) {
  const res = await saveRoute(post({ bundle: { prompt: "best trail shoes", createdAt: new Date().toISOString(), answers, analysis } }));
  const json = (await res.json()) as { id?: string; error?: string };
  await brainDone();
  const { rows } = await db.query<{ subtitle: string; data: { bundle: AiBundle } }>("SELECT subtitle, data FROM history WHERE tool = 'airesponses'");
  const { rows: nodes } = await db.query<{ kind: string; label: string }>("SELECT kind, label FROM brain_nodes");
  return { status: res.status, json, rows, nodes, labels: nodes.map((n) => n.label).join(" | ") };
}

const MADE_UP = /acme pro|novasuite|lumen|example\.com|reviewhub\.example/i;

describe("the save route", () => {
  it("refuses a run of only samples: nothing in History or the Brain", async () => {
    const { status, json, rows, nodes } = await save([sample("chat_gpt"), { ...sample("ai_mode"), market: "United States · en · desktop" }], demoAnalysis(["chat_gpt"]));
    assert.deepEqual({ status, json, rows: rows.length, nodes: nodes.length }, { status: 400, json: { error: "sample_answers" }, rows: 0, nodes: 0 });
  });

  it("saves real answers and their comparison as they are, and the Brain remembers them", async () => {
    const answers = [real("chat_gpt"), real("gemini")];
    const { status, json, rows, nodes, labels } = await save(answers, comparison);
    assert.equal(status, 200);
    assert.ok(json.id);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].data.bundle.answers, JSON.parse(JSON.stringify(answers)));
    assert.equal(rows[0].data.bundle.analysis?.brands[0].name, "Hill Runner");
    assert.match(rows[0].subtitle, /^2 models · /);
    // This also shows that the checks for an empty Brain wait long enough.
    assert.ok(nodes.some((n) => n.kind === "airesponses"), labels);
    assert.match(labels, /hill runner/i);
  });

  it("saves only the real answer of a mix, without the comparison, and none of the sample reaches the Brain", async () => {
    const { status, rows, nodes, labels } = await save([sample("chat_gpt"), real("gemini")], demoAnalysis(["chat_gpt", "gemini"]));
    assert.equal(status, 200);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].data.bundle.answers.map((a) => [a.provider, a.cost]), [["gemini", 0.0312]]);
    assert.equal(rows[0].data.bundle.analysis, null);
    assert.match(rows[0].subtitle, /^1 model · Gemini$/);
    assert.ok(nodes.some((n) => n.kind === "airesponses"), labels);
    assert.doesNotMatch(labels, MADE_UP);
  });

  it("keeps a real answer that only looks a little like a sample", async () => {
    const opening = { ...real("chat_gpt"), answer: sample("chat_gpt").answer };
    const source = { ...real("gemini"), sources: sample("gemini").sources };
    const { rows } = await save([opening, source, { ...opening, provider: "claude", sources: "none" }], null);
    assert.deepEqual(rows[0]?.data.bundle.answers.map((a) => a.provider), ["chat_gpt", "gemini", "claude"]);
  });

  it("still refuses a run with no answers", async () => {
    const { status, json } = await save([], null);
    assert.deepEqual({ status, json }, { status: 400, json: { error: "empty_bundle" } });
  });
});

describe("each site's own runs", () => {
  const HERE = "sc-domain:example.com";
  const THERE = "sc-domain:other.example";
  const saveFor = async (property: unknown, answer = "Hill Runner makes the best trail shoes.") => {
    const res = await saveRoute(post({ property, bundle: { prompt: "best trail shoes", createdAt: new Date().toISOString(), answers: [{ ...real("chat_gpt"), answer }], analysis: null } }));
    return { status: res.status, json: (await res.json()) as { id?: string; error?: string } };
  };
  const bySite = async () => {
    const { rows } = await db.query<{ scope: string | null; n: number }>("SELECT COALESCE(scope, '') AS scope, COUNT(*)::int AS n FROM history WHERE tool = 'airesponses' GROUP BY 1 ORDER BY 1");
    return Object.fromEntries(rows.map((r) => [r.scope, r.n]));
  };

  it("saving one site's run never removes another site's runs of the same prompt", async () => {
    assert.equal((await saveFor(THERE, "Another client's answer.")).status, 200);
    for (let i = 0; i < 12; i++) assert.equal((await saveFor(HERE)).status, 200);
    await brainDone();
    // Each site keeps its own 10.
    assert.deepEqual(await bySite(), { "example.com": 10, "other.example": 1 });
    const { rows } = await db.query<{ data: { bundle: AiBundle } }>("SELECT data FROM history WHERE scope = 'other.example'");
    assert.equal(rows[0].data.bundle.answers[0].answer, "Another client's answer.");
  });

  it("is saved for the site the page names, and refuses one the account doesn't have", async () => {
    assert.equal((await saveFor(null)).status, 200);
    assert.equal((await saveFor(HERE)).status, 200);
    assert.deepEqual(await bySite(), { "": 1, "example.com": 1 }, "no property: no site");
    const refused = await saveFor("sc-domain:not-mine.example");
    assert.deepEqual([refused.status, refused.json.error], [404, "unknown_property"]);
    assert.deepEqual(await bySite(), { "": 1, "example.com": 1 }, "nothing more was saved");
    await brainDone();
  });
});

describe("the page without a DataForSEO login, on the real routes", () => {
  it("shows the samples, and leaves nothing in History or the Brain", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      asked.push(path);
      const route = { "/api/geo/ai-responses": answerRoute, "/api/geo/ai-responses/analyze": analyzeRoute, "/api/geo/ai-responses/save": saveRoute }[path];
      if (!route) throw new Error(`unexpected request: ${path}`);
      return route(post(JSON.parse(String(init?.body))));
    }) as typeof fetch;

    const page = mount(useAiResponses, () => assert.fail("nothing was saved"));
    await page.result.run("best trail shoes", [
      { provider: "chat_gpt", model: "gpt", webSearch: true },
      { provider: "ai_mode", model: AI_MODE_MODEL, webSearch: true, market: { location: "United States", language: "en", device: "desktop" } },
    ]);
    await page.settle();
    await brainDone();

    const shown = page.result.runs.find((r) => r.provider === "chat_gpt")!;
    assert.deepEqual([shown.status, shown.demo, shown.answer?.cost], ["done", true, 0.0241]);
    assert.match(shown.answer!.answer, /Acme Pro/);
    const { rows } = await db.query("SELECT id FROM history");
    const { rows: nodes } = await db.query<{ label: string }>("SELECT label FROM brain_nodes");
    assert.deepEqual({ history: rows.length, brain: nodes.map((n) => n.label) }, { history: 0, brain: [] });
    assert.ok(!asked.includes("/api/geo/ai-responses/save"), "the page doesn't even ask to save them");
  });
});
