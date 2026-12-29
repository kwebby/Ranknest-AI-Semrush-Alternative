// What an AI provider is told when a request has posts from X in it. X doesn't allow its posts to be used for
// training, so OpenRouter may only pick services that don't keep them, and OpenAI is asked to keep no copy.
// Everything else is sent as before. fetch is a stub, so nothing leaves. The files here share one process, so
// what these tests change is only changed while they run.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";

import { ABOUT_PEOPLE, hasXPosts } from "@/lib/x/shapes";
import { embedMany } from "../embeddings";
import { complete, streamChat } from "../provider";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-ai-x-posts-"));
const KEYS = ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY"];
const CHANGED = [...KEYS, "SEOFY_CONFIG_PATH"];
const was = new Map<string, string | undefined>();
let real = globalThis.fetch;
const sent: { url: string; body: Record<string, unknown> }[] = [];
const last = () => sent.at(-1)!.body;

const use = (provider: "openai" | "openrouter") => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, provider === "openai" ? { AI_PROVIDER: "openai", AI_MODEL: "gpt-made-up", OPENAI_API_KEY: "test-openai-key" } : { AI_PROVIDER: "openrouter", AI_MODEL: "made/up", OPENROUTER_API_KEY: "test-openrouter-key" });
};

const PLAIN = [{ role: "system" as const, content: "Write a title." }, { role: "user" as const, content: "Boots. See https://x.com/kelmio" }];
const WITH_RULE = [{ role: "system" as const, content: `Write ideas.\n- ${ABOUT_PEOPLE}` }, { role: "user" as const, content: "Boots" }];
const WITH_LINK = [{ role: "user" as const, content: [{ type: "text" as const, text: "Reply to https://x.com/trailhead/status/1840000000000000777" }] }];

describe("a request with posts from X", () => {
  before(() => {
    for (const k of CHANGED) was.set(k, process.env[k]);
    process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
    real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push({ url: String(input), body });
      if (Array.isArray(body.input)) return Response.json({ data: body.input.map((_, index) => ({ index, embedding: [0.1] })) });
      return body.stream ? new Response("data: [DONE]\n\n") : Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as typeof fetch;
  });
  afterEach(() => void (sent.length = 0));
  after(() => {
    globalThis.fetch = real;
    for (const [k, v] of was) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(scratch, { recursive: true, force: true });
  });

  it("is known by the app's own rule for them, or by a post's address", () => {
    for (const text of [ABOUT_PEOPLE, "x:tweet/184", "https://twitter.com/a_b/status/1", "x.com/a/status/12?s=20"]) assert.equal(hasXPosts(text), true, text);
    for (const text of ["", "https://x.com/kelmio", "https://example.com/a/status/1", "netflix.com/a/status/1", "Post on X"]) assert.equal(hasXPosts(text), false, text);
  });

  it("OpenRouter may only pick services that don't keep it", async () => {
    use("openrouter");
    for (const messages of [WITH_RULE, WITH_LINK]) {
      await complete(messages as never);
      assert.deepEqual([last().provider, "store" in last()], [{ data_collection: "deny" }, false]);
      await streamChat({ messages: messages as never });
      assert.deepEqual([last().provider, last().stream, last().usage], [{ data_collection: "deny" }, true, { include: true }]);
    }
  });

  it("OpenAI is asked to keep no copy", async () => {
    use("openai");
    await complete(WITH_RULE);
    assert.deepEqual([last().store, "provider" in last()], [false, false]);
    await streamChat({ messages: WITH_LINK as never });
    assert.equal(last().store, false);
  });

  it("[control] any other request is sent as before", async () => {
    for (const provider of ["openrouter", "openai"] as const) {
      use(provider);
      await complete(PLAIN);
      assert.deepEqual(["provider" in last(), "store" in last()], [false, false], provider);
    }
  });

  it("the same goes for the numbers made from them for search", async () => {
    use("openrouter");
    await embedMany(["A post"], { xPosts: true });
    assert.deepEqual(last().provider, { data_collection: "deny" });
    await embedMany(["A page of yours"]);
    assert.ok(!("provider" in last()));
    use("openai");
    await embedMany(["A post"], { xPosts: true });
    assert.deepEqual(Object.keys(last()).sort(), ["input", "model"]);
  });
});
