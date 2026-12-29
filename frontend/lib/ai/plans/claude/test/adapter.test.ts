// The headless adapter against the fake `claude`,
// spawned for real on a scratch "Mac" (PATH holds only the fake and a node link), so the user's real
// Claude Code is never found or run.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { runClaude, type RunClaudeOptions } from "../adapter";
import type { ClaudeChatRequest } from "../streamJson";
import { failure, leftovers, makeFakeMac, waitFor, type FakeMac } from "./testSupport";

/** A made-up credential value (never a real one). */
const CANARY = "fakeCredentialCanary42";

let mac: FakeMac;
beforeEach(() => {
  mac = makeFakeMac();
});
afterEach(() => mac.cleanup());

function run(
  req: Partial<ClaudeChatRequest> = {},
  extra: Partial<Omit<RunClaudeOptions, "env">> & { mode?: string; env?: Record<string, string> } = {},
): ReturnType<typeof runClaude> {
  const { mode, env, ...rest } = extra;
  return runClaude({
    binaryPath: mac.claudePath,
    model: "sonnet",
    modelName: "Sonnet",
    req: { messages: [{ role: "user", content: "Hello there" }], ...req },
    workRoot: mac.workRoot,
    env: { ...mac.env, ...(mode ? { RANKNEST_FAKE_CLAUDE_MODE: mode } : {}), ...env },
    killGrace: { termMs: 100, killMs: 100 },
    ...rest,
  });
}

describe("runClaude", () => {
  it("answers with the reply, streamed deltas once, token counts and no cost", async () => {
    const deltas: string[] = [];
    const reply = await run({ onDelta: (d) => deltas.push(d), maxTokens: 2048 });
    assert.equal(reply.content, "fake claude (sonnet): Hello there");
    assert.equal(deltas.join(""), reply.content);
    assert.ok(deltas.length > 1, "partial messages arrive as several deltas");
    assert.equal(reply.model, "sonnet");
    assert.equal(reply.finishReason, "stop");
    assert.ok((reply.usage?.completionTokens ?? 0) > 0);
    assert.equal((reply.usage as Record<string, unknown>).cost, undefined);
    assert.deepEqual(leftovers(mac.workRoot), []);
    const [start, received] = mac.log();
    assert.ok(!(start.argv as string[]).includes("--bare"));
    assert.ok(!(start.argv as string[]).includes("--dangerously-skip-permissions"));
    assert.deepEqual((start.envNames as string[]).filter((n) => /^(ANTHROPIC_|SEOFY_|CLAUDECODE)/.test(n)), []);
    assert.ok(
      (start.cwd as string).startsWith(realpathSync(mac.workRoot) + "/work/"),
      "the run's folder is a new one under the work root",
    );
    assert.deepEqual(
      {
        model: (received.received as Record<string, unknown>).model,
        maxOutputTokens: (received.received as Record<string, unknown>).maxOutputTokens,
        images: (received.received as Record<string, unknown>).images,
      },
      { model: "sonnet", maxOutputTokens: "2048", images: 0 },
    );
  });

  it("never passes a credential or an app variable from the server's environment (the fake refuses one)", async () => {
    const reply = await run(
      {},
      {
        env: {
          ANTHROPIC_API_KEY: ["sk", "ant", "api03", CANARY].join("-"),
          CLAUDE_CODE_OAUTH_TOKEN: CANARY,
          ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
          SEOFY_LAUNCHER_TOKEN: CANARY,
          SEOFY_DATA_DIR: "/data",
          CLAUDECODE: "1",
          CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
          OPENROUTER_API_KEY: CANARY,
        },
      },
    );
    assert.match(reply.content, /fake claude/);
    assert.ok(!JSON.stringify(mac.log()).includes(CANARY));
  });

  it("sends the schema in words, pictures as blocks, earlier turns flattened", async () => {
    const reply = await run(
      {
        messages: [
          { role: "system", content: "You write briefs." },
          { role: "user", content: "first" },
          { role: "assistant", content: "ok" },
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
              { type: "text", text: "Make the plan." },
            ],
          },
        ],
        jsonSchema: { name: "content_plan", schema: { type: "object" } },
      },
      { model: "default" },
    );
    const parsed = JSON.parse(reply.content) as Record<string, unknown>;
    assert.deepEqual(
      { fake: parsed.fake, schema: parsed.schema, model: parsed.model, images: parsed.images, earlier: parsed.earlier, last: parsed.last },
      { fake: "claude", schema: "content_plan", model: "default", images: 1, earlier: true, last: "Make the plan." },
    );
    assert.ok(!(mac.log()[0].argv as string[]).includes("--model"));
  });

  it('stops at the output limit with finish "length"', async () => {
    const reply = await run({}, { mode: "max-tokens" });
    assert.equal(reply.finishReason, "length");
  });

  const modes: [string, string][] = [
    ["signed-out", "not-signed-in"],
    ["rate-limit", "plan-limit"],
    ["model-not-found", "model-not-in-plan"],
    ["overloaded", "busy"],
    ["unknown-flag", "update-required"],
    ["garbage", "internal"],
  ];
  for (const [mode, code] of modes) {
    it(`mode ${mode} → ${code}`, async () => {
      const progress: string[] = [];
      const f = await failure(
        run({ onProgress: (l) => progress.push(l) }, { mode, env: { RANKNEST_FAKE_CLAUDE_RESET_EPOCH: "1790000000" } }),
      );
      assert.equal(f.code, code);
      assert.equal(f.source, "claude");
      if (mode === "rate-limit") {
        assert.equal(f.resetsAt, new Date(1790000000 * 1000).toISOString());
        assert.deepEqual(progress, ["Your Claude plan's limit was hit, retrying…"]);
      }
      if (mode === "unknown-flag") assert.match(f.message, /Update Claude Code/);
      if (mode === "model-not-found") assert.match(f.message, /^Sonnet isn't available on your Claude plan/);
      if (mode === "garbage") assert.match(f.message, /couldn't read/);
      assert.deepEqual(leftovers(mac.workRoot), []);
    });
  }

  it("stops at once on a retry that cannot heal (signed out mid-run)", async () => {
    const t0 = Date.now();
    const f = await failure(run({}, { mode: "auth-retry", env: { RANKNEST_FAKE_CLAUDE_DELAY_MS: "20000" } }));
    assert.equal(f.code, "not-signed-in");
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });

  it("cancels with the caller's reason, SIGINT first", async () => {
    const ac = new AbortController();
    const reason = new Error("stopped by the user");
    const p = run({}, { mode: "slow", signal: ac.signal, env: { RANKNEST_FAKE_CLAUDE_DELAY_MS: "20000" } });
    await waitFor(() => assert.ok(mac.log().length >= 1));
    const t0 = Date.now();
    ac.abort(reason);
    await assert.rejects(p, (err) => err === reason);
    assert.ok(Date.now() - t0 < 500, "the promise settles at once");
    await waitFor(() => assert.ok(mac.log().some((e) => e.signal === "SIGINT")));
    await waitFor(() => assert.deepEqual(leftovers(mac.workRoot), []));
  });

  it("an already-aborted signal never starts a run", async () => {
    const ac = new AbortController();
    ac.abort("no");
    await assert.rejects(run({}, { signal: ac.signal }), (err) => err === "no");
    assert.deepEqual(mac.log(), []);
  });

  it("times out, escalating to SIGKILL for a run that ignores signals", async () => {
    const f = await failure(
      run({}, { mode: "stubborn", timeoutMs: 1500, env: { RANKNEST_FAKE_CLAUDE_DELAY_MS: "20000" } }),
    );
    assert.equal(f.code, "timeout");
    await waitFor(() => {
      const signals = mac
        .log()
        .map((e) => e.signal)
        .filter(Boolean);
      assert.ok(signals.includes("SIGINT ignored"));
      assert.ok(signals.includes("SIGTERM ignored"));
      assert.deepEqual(leftovers(mac.workRoot), []);
    });
  });

  it("refuses a PDF before anything runs, and reports a missing binary", async () => {
    const pdf = await failure(
      run({
        messages: [
          {
            role: "user",
            content: [{ type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,AA" } }],
          },
        ],
      }),
    );
    assert.equal(pdf.code, "unsupported-input");
    assert.deepEqual(mac.log(), []);
    const missing = await failure(run({}, { binaryPath: `${mac.root}/nope/claude` }));
    assert.equal(missing.code, "not-installed");
    assert.equal((await failure(run({}, { model: "--bare" }))).code, "model-not-in-plan");
    assert.deepEqual(leftovers(mac.workRoot), []);
  });
});
