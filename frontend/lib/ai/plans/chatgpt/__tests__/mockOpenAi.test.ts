// "Use my ChatGPT plan" end to end against the mock OpenAI plus RanknestAI's stream() with function tools and multi-turn tool history. The real
// chatgpt module runs with its fetch pointed at the mock, a recorder for openExternal, an in-memory
// stand-in for the encrypted file, and loopback port 0. Nothing here reaches the network, opens a
// browser, or touches the Keychain.
import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { ChatMessage } from "../../../provider";
import { isPlanError, type PlanError, type PlanRequest } from "../../types";
import { MESSAGES } from "../errors";
import { createChatGptPlan, type ChatGptPlanRuntime } from "../runtime";
import { MODEL_CATALOG_CLIENT_VERSION } from "../constants";
import { MARKER, catalogOffers, startMockOpenAi, type MockOpenAi } from "./mockOpenAi";
import { consumeLikeChatRoute, consumeLikeFlowWrite, textOfStream, bytesOf } from "./routeParser";

type Plan = ChatGptPlanRuntime;

let mock: MockOpenAi;
let plan: Plan;
let opened: string[];
let stored: (string | null)[];
let secret: string | null;
let sleeps: number[];
const logged: string[] = [];
const CONSOLE = ["log", "warn", "error", "info", "debug"] as const;
const originalConsole = Object.fromEntries(CONSOLE.map((m) => [m, console[m]])) as Record<(typeof CONSOLE)[number], (...a: unknown[]) => void>;

function makePlan(m: MockOpenAi, extra: { encrypt?: boolean } = {}): Plan {
  return createChatGptPlan({
    fetch: (input, init) => globalThis.fetch(m.rewrite(input), init),
    openExternal: async (url) => {
      opened.push(url);
    },
    secrets: {
      get: async () => secret,
      store: async (value) => {
        stored.push(value);
        if (extra.encrypt === false) return { stored: false };
        secret = value;
        return { stored: !!value };
      },
    },
    appVersion: () => "0.4.4-beta.1",
    sleep: async (ms, signal) => {
      sleeps.push(ms);
      if (signal?.aborted) throw signal.reason;
      await new Promise((r) => setTimeout(r, Math.min(ms, 15)));
    },
    ports: [0],
    loopbackIdleMs: 60_000,
  });
}

async function until(check: () => Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
}

async function signInWithBrowser(p: Plan = plan, m: MockOpenAi = mock): Promise<void> {
  const start = await p.service.startSignIn("browser");
  assert.equal(start.pending?.method, "browser");
  const page = await m.completeBrowserSignIn(start.pending!.url);
  assert.equal(page.status, 200);
  assert.ok(page.html.includes("You're signed in"));
  await until(async () => (await p.service.status()).state === "signed-in");
}

async function failure(promise: Promise<unknown>): Promise<PlanError> {
  try {
    await promise;
  } catch (err) {
    if (isPlanError(err)) return err;
    throw err;
  }
  throw new Error("expected a PlanError");
}

const hi = (over: Partial<PlanRequest> = {}): PlanRequest => ({
  model: "gpt-6-sol",
  messages: [{ role: "user", content: "hi" }],
  ...over,
});

const TOOLS: NonNullable<PlanRequest["tools"]> = [
  {
    type: "function",
    function: {
      name: "keyword_research",
      description: "Keyword ideas with volume",
      parameters: { type: "object", properties: { seed: { type: "string" }, limit: { type: "number" } }, required: ["seed"] },
    },
  },
  {
    type: "function",
    function: { name: "fetch_url", description: "Fetch one page", parameters: { type: "object", properties: { url: { type: "string" } } } },
  },
];

describe("ChatGPT plan against the mock OpenAI", () => {
  beforeEach(async () => {
    opened = [];
    stored = [];
    secret = null;
    sleeps = [];
    for (const m of CONSOLE)
      console[m] = (...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      };
    mock = await startMockOpenAi({ port: 0 });
    plan = makePlan(mock);
  });

  afterEach(async () => {
    plan.service.dispose();
    plan.provider.dispose();
    await mock.close();
    for (const m of CONSOLE) console[m] = originalConsole[m];
  });

  describe("browser sign-in", () => {
    it("returns OpenAI's page as pending.url, takes the loopback redirect, and stores the sign-in", async () => {
      assert.equal((await plan.provider.readiness()).ready, false);
      const start = await plan.service.startSignIn("browser");
      assert.equal(start.state, "signing-in");
      assert.equal(start.pending?.method, "browser");
      const authorize = start.pending!.url;
      assert.deepEqual(opened, [authorize]);
      const url = new URL(authorize);
      assert.equal(url.origin + url.pathname, "https://auth.openai.com/oauth/authorize");
      assert.ok(authorize.includes("scope=openid%20profile%20email%20offline_access"));
      assert.equal(url.searchParams.get("originator"), "ranknestai");
      assert.match(url.searchParams.get("redirect_uri") ?? "", /^http:\/\/localhost:\d+\/auth\/callback$/);
      const pending = await plan.service.status();
      assert.equal(pending.state, "signing-in");
      assert.equal(pending.pending?.method, "browser");
      const waiting = await plan.provider.readiness();
      assert.deepEqual(waiting, { ready: false, code: "not-signed-in", message: MESSAGES.finishSignIn });

      await mock.completeBrowserSignIn(authorize);
      await until(async () => (await plan.service.status()).state === "signed-in");
      const status = await plan.service.status();
      assert.equal(status.email, "e2e@example.com");
      assert.equal(status.plan, "Plus");
      assert.equal(status.memoryOnly, undefined);
      assert.equal(status.pending, undefined);
      assert.ok(!JSON.stringify(status).includes(MARKER));
      assert.deepEqual(await plan.provider.readiness(), { ready: true });
      // One encrypted entry, the whole bundle in it.
      assert.equal(stored.length, 1);
      assert.equal(JSON.parse(String(secret)).v, 1);
      assert.equal(JSON.parse(String(secret)).accountId, "acct_e2e");
      const token = mock.calls.find((c) => c.path === "/auth/oauth/token");
      assert.equal(token?.encoding, "form");
      assert.equal(token?.grantType, "authorization_code");
    });

    it("ignores a callback with the wrong state and keeps waiting", async () => {
      const start = await plan.service.startSignIn("browser");
      const redirect = new URL(new URL(start.pending!.url).searchParams.get("redirect_uri") ?? "");
      const bad = await fetch(`http://127.0.0.1:${redirect.port}${redirect.pathname}?code=x&state=wrong`, {
        headers: { host: `localhost:${redirect.port}` },
      });
      assert.equal(bad.status, 400);
      // A DNS-rebinding page would reach the port with its own Host header: refused.
      const rebound = await new Promise<number>((resolve, reject) => {
        const r = request(
          {
            host: "127.0.0.1",
            port: Number(redirect.port),
            path: `${redirect.pathname}?code=x&state=y`,
            headers: { host: `evil.example:${redirect.port}` },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        r.on("error", reject);
        r.end();
      });
      assert.equal(rebound, 400);
      assert.equal((await plan.service.status()).state, "signing-in");
      await mock.completeBrowserSignIn(start.pending!.url);
      await until(async () => (await plan.service.status()).state === "signed-in");
    });

    it("shows OpenAI's refusal in plain words", async () => {
      mock.enqueue("authorize", { error: "access_denied", error_description: "missing_codex_entitlement" });
      const start = await plan.service.startSignIn("browser");
      const page = await mock.completeBrowserSignIn(start.pending!.url);
      assert.ok(page.html.includes("workspace"));
      await until(async () => (await plan.service.status()).state === "error");
      const status = await plan.service.status();
      assert.equal(status.code, "internal");
      assert.equal(status.message, MESSAGES.noEntitlement);
    });

    it("says the port is busy when both callback ports are taken", async () => {
      const taken: Server[] = [];
      const ports: number[] = [];
      for (let i = 0; i < 2; i++) {
        const s = createServer();
        await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
        taken.push(s);
        const addr = s.address();
        ports.push(typeof addr === "object" && addr ? addr.port : 0);
      }
      const busy = createChatGptPlan({
        ports,
        secrets: { get: async () => null, store: async () => ({ stored: true }) },
        appVersion: () => "0.4.4",
      });
      const err = await failure(busy.service.startSignIn("browser"));
      assert.equal(err.code, "port-busy");
      const status = await busy.service.status();
      assert.equal(status.state, "error");
      assert.equal(status.code, "port-busy");
      for (const s of taken) s.close();
    });

    it("keeps the sign-in in memory only when this computer cannot encrypt it, and says so", async () => {
      const memory = makePlan(mock, { encrypt: false });
      await signInWithBrowser(memory);
      const status = await memory.service.status();
      assert.equal(status.memoryOnly, true);
      assert.equal(status.message, MESSAGES.memoryOnly);
      assert.equal(secret, null);
      assert.equal((await memory.provider.readiness()).ready, true);
      memory.service.dispose();
    });
  });

  describe("device-code sign-in", () => {
    it("shows the code, waits for approval, then signs in", async () => {
      const start = await plan.service.startSignIn("device");
      assert.equal(start.pending?.method, "device");
      assert.equal(start.pending?.url, "https://auth.openai.com/codex/device");
      assert.match(start.pending?.userCode ?? "", /^E2E\d+-[0-9A-F]{4}$/);
      assert.equal(start.pending?.expiresAt, undefined);
      assert.deepEqual(opened, []);
      await new Promise((r) => setTimeout(r, 60));
      assert.equal((await plan.service.status()).state, "signing-in");
      assert.equal(mock.approveDevice(), 1);
      await until(async () => (await plan.service.status()).state === "signed-in");
      assert.ok(sleeps.every((ms) => ms <= 1000));
      assert.ok(!JSON.stringify(await plan.service.status()).includes(MARKER));
    });

    it("cancel stops the poll", async () => {
      await plan.service.startSignIn("device");
      const after = await plan.service.cancelSignIn();
      assert.equal(after.state, "signed-out");
      mock.approveDevice();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal((await plan.service.status()).state, "signed-out");
    });
  });

  describe("text calls on the plan (complete)", () => {
    beforeEach(async () => {
      await signInWithBrowser();
    });

    it("lists the live models best first, as bare ids, and answers limits without the network", async () => {
      const models = await plan.provider.models();
      assert.deepEqual(
        models.map((m) => m.id),
        ["gpt-6-astra", "gpt-6-sol"],
      );
      assert.deepEqual(models[0], { id: "gpt-6-astra", name: "GPT-6 Astra", contextLength: 272000, isDefault: true, live: true });
      const before = mock.calls.length;
      assert.equal(plan.provider.limits("default").contextLength, 272000);
      assert.equal(mock.calls.length, before);
      const list = mock.calls.find((c) => c.path === "/codex/models");
      assert.equal(list?.originator, "ranknestai");
    });

    // The backend drops every model whose minimal_client_version is above
    // the request's client_version. Asking with the app's own version hid current models,
    // so the built-in list stood in and "Plan default" named a model the user may not have.
    it("asks the catalog with a fixed high client_version, never the app's own, so current models are live", async () => {
      const models = await plan.provider.models({ refresh: true });
      assert.ok(models.length > 0 && models.every((m) => m.live), "the live list, not the built-in fallback");
      assert.equal(models[0].id, "gpt-6-astra", "the plan default is the account's first model");
      assert.ok(mock.catalogVersions.length > 0, "the catalog was asked");
      assert.deepEqual([...new Set(mock.catalogVersions)], [MODEL_CATALOG_CLIENT_VERSION]);
      assert.equal(MODEL_CATALOG_CLIENT_VERSION, "0.999.0");
      // The mock filters like the backend: the app's version would have listed nothing.
      assert.equal(catalogOffers("0.4.4", "0.61.0"), false);
      assert.equal(catalogOffers("0.999.0", "0.98.0"), true);
      assert.equal(catalogOffers("0.4.4", undefined), true);
    });

    it("maps a one-shot call to the Responses API: instructions, images first, no temperature", async () => {
      const content = await plan.provider.complete({
        model: "default",
        temperature: 0.3,
        maxTokens: 900,
        messages: [
          { role: "system", content: "Be brief." },
          {
            role: "user",
            content: [
              { type: "text", text: "What is in this picture?" },
              { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
            ],
          } as unknown as ChatMessage,
        ],
      });
      assert.equal(content, "OK");
      const call = mock.responses().at(-1);
      assert.equal(call?.originator, "ranknestai");
      for (const h of ["authorization", "chatgpt-account-id", "user-agent", "originator"]) assert.ok(call?.headerNames.includes(h), h);
      assert.equal(call?.body.model, "gpt-6-astra");
      assert.equal(call?.body.instructions, "Be brief.");
      assert.equal(call?.body.store, false);
      assert.equal(call?.body.stream, true);
      assert.equal(call?.body.max_output_tokens, 900);
      assert.ok(!("temperature" in call?.body));
      assert.deepEqual(call?.body.tools, []);
      assert.deepEqual(call?.body.input, [
        {
          type: "message",
          role: "user",
          content: [
            { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" },
            { type: "input_text", text: "What is in this picture?" },
          ],
        },
      ]);
    });

    it("refreshes once after a 401 (JSON refresh) and carries on", async () => {
      mock.expireAccessTokens();
      assert.equal(await plan.provider.complete(hi()), "OK");
      const refresh = mock.calls.filter((c) => c.grantType === "refresh_token");
      assert.equal(refresh.length, 1);
      assert.equal(refresh[0].encoding, "json");
    });

    it("signs out when OpenAI refuses the refresh for good", async () => {
      mock.expireAccessTokens();
      mock.enqueue("refresh", { status: 400, body: { error: "invalid_grant" } });
      const err = await failure(plan.provider.complete(hi()));
      assert.equal(err.code, "signed-out-by-provider");
      assert.equal(err.source, "chatgpt");
      assert.equal((await plan.service.status()).state, "signed-out");
      assert.equal(secret, null);
    });

    it("retries a usage limit once, then says when it resets", async () => {
      mock.enqueue("responses", { usageLimit: { resetsInSeconds: 7200 } });
      mock.enqueue("responses", { usageLimit: { resetsInSeconds: 7200 } });
      const err = await failure(plan.provider.complete(hi()));
      assert.equal(err.code, "plan-limit");
      assert.ok(err.message.includes("about 2 hours"));
      assert.notEqual(err.resetsAt, null);
      assert.ok(sleeps.includes(2000));
      assert.equal(mock.responses().length, 2);
    });

    it("names a model the plan does not have", async () => {
      const err = await failure(plan.provider.complete(hi({ model: "gpt-4o" })));
      assert.equal(err.code, "model-not-in-plan");
      assert.equal(err.message, "GPT-4o isn't available on your ChatGPT plan. Pick another model in Settings → API keys & models.");
    });

    it("sends the plan's default for a model id from another source", async () => {
      assert.equal(await plan.provider.complete(hi({ model: "anthropic/claude-sonnet-4" })), "OK");
      assert.equal(mock.responses().at(-1)?.body.model, "gpt-6-astra");
    });

    it("returns a cut-off reply's text", async () => {
      mock.enqueue("responses", { incomplete: "max_output_tokens", content: '{"half":' });
      assert.equal(await plan.provider.complete(hi()), '{"half":');
    });

    it("refuses a file part without calling the plan", async () => {
      const before = mock.responses().length;
      const err = await failure(
        plan.provider.complete(
          hi({
            messages: [
              { role: "user", content: [{ type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,AA==" } }] } as unknown as ChatMessage,
            ],
          }),
        ),
      );
      assert.equal(err.code, "unsupported-input");
      assert.equal(mock.responses().length, before);
    });

    it("rejects with the caller's own abort reason", async () => {
      mock.enqueue("responses", { slowMs: 300, content: "late" });
      const controller = new AbortController();
      const reason = new Error("Stopped by the person");
      setTimeout(() => controller.abort(reason), 50);
      await assert.rejects(plan.provider.complete(hi({ signal: controller.signal })), (e) => e === reason);
    });

    it("signs out: revokes the refresh token, then always forgets the sign-in", async () => {
      const out = await plan.service.signOut();
      assert.equal(out.revoked, true);
      assert.deepEqual(mock.revocations, [{ hint: "refresh_token", withClientId: true, encoding: "json", known: true }]);
      assert.equal((await plan.service.status()).state, "signed-out");
      assert.equal(secret, null);
      assert.equal((await plan.provider.readiness()).ready, false);
      const models = await plan.provider.models();
      assert.ok(models.every((m) => !m.live));
    });

    it("signs out even when OpenAI does not confirm the revocation", async () => {
      mock.enqueue("revoke", { status: 500 });
      assert.deepEqual(await plan.service.signOut(), { revoked: false });
      assert.equal((await plan.service.status()).state, "signed-out");
    });
  });

  describe("streaming chat with function tools (stream)", () => {
    beforeEach(async () => {
      await signInWithBrowser();
    });

    it("streams text as chat-completions deltas the chat route and the Flow writer both read", async () => {
      mock.enqueue("responses", { content: "Hello there, this is a longer answer that spans more than forty characters." });
      const sse = await textOfStream(await plan.provider.stream(hi()));
      const round = await consumeLikeChatRoute(bytesOf(sse, 5));
      assert.equal(round.text, "Hello there, this is a longer answer that spans more than forty characters.");
      assert.equal(round.finishReason, "stop");
      assert.equal(round.breaksLoop, true);
      assert.equal(round.usage?.costUsd, undefined);
      assert.ok((round.usage?.tokens ?? 0) > 120);
      mock.enqueue("responses", { content: "## Draft\n\nBody." });
      assert.equal(await consumeLikeFlowWrite(await plan.provider.stream(hi())), "## Draft\n\nBody.");
    });

    it("sends flat tools and tool_choice, and the calls come out whole with finish_reason tool_calls", async () => {
      const args = JSON.stringify({ seed: "crème brûlée recipes", limit: 50 });
      mock.enqueue("responses", {
        content: "Let me look.",
        toolCalls: [
          { name: "keyword_research", arguments: args },
          { name: "fetch_url", arguments: '{"url":"https://example.com"}' },
        ],
      });
      const round = await consumeLikeChatRoute(
        await plan.provider.stream(hi({ tools: TOOLS, toolChoice: { type: "function", function: { name: "keyword_research" } } })),
      );
      assert.equal(round.finishReason, "tool_calls");
      assert.equal(round.breaksLoop, false);
      assert.equal(round.text, "Let me look.");
      assert.equal(round.calls.length, 2);
      assert.equal(round.calls[0].function.name, "keyword_research");
      assert.equal(round.calls[0].function.arguments, args);
      assert.match(round.calls[0].id, /^call_/);
      assert.deepEqual(JSON.parse(round.calls[1].function.arguments), { url: "https://example.com" });
      const body = mock.responses().at(-1)?.body;
      assert.deepEqual(
        body.tools.map((t: { name: string; strict: boolean }) => [t.name, t.strict]),
        [
          ["keyword_research", false],
          ["fetch_url", false],
        ],
      );
      assert.deepEqual(body.tool_choice, { type: "function", name: "keyword_research" });
      assert.equal(body.parallel_tool_calls, true);
    });

    it("carries a multi-turn tool history the backend accepts (function_call / function_call_output by call_id)", async () => {
      mock.enqueue("responses", {
        toolCalls: [
          { name: "keyword_research", arguments: '{"seed":"seo"}' },
          { name: "fetch_url", arguments: '{"url":"https://a.test"}' },
        ],
      });
      const convo: ChatMessage[] = [
        { role: "system", content: "You are an SEO agent." },
        { role: "user", content: "Research seo and read a.test" },
      ];
      // Round 0, exactly as app/api/ai/chat/route.ts runs it.
      const r0 = await consumeLikeChatRoute(await plan.provider.stream({ model: "default", messages: convo, tools: TOOLS, toolChoice: "auto" }), 0);
      assert.equal(r0.breaksLoop, false);
      convo.push({ role: "assistant", content: r0.text || null, tool_calls: r0.calls });
      for (const call of r0.calls) convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ headline: `${call.function.name} ok` }) });
      // Round 1: the backend sees the calls and their outputs and answers in text.
      mock.enqueue("responses", { content: "Here is what I found." });
      const r1 = await consumeLikeChatRoute(await plan.provider.stream({ model: "default", messages: convo, tools: TOOLS, toolChoice: "auto" }), 1);
      assert.equal(r1.error, null);
      assert.equal(r1.text, "Here is what I found.");
      assert.equal(r1.breaksLoop, true);
      const input = mock.responses().at(-1)?.body.input as { type: string; call_id?: string; output?: string }[];
      const callIds = r0.calls.map((c) => c.id);
      assert.deepEqual(
        input.filter((i) => i.type === "function_call").map((i) => i.call_id),
        callIds,
      );
      assert.deepEqual(
        input.filter((i) => i.type === "function_call_output").map((i) => i.call_id),
        callIds,
      );
      assert.equal(input.filter((i) => i.type === "function_call_output")[0].output, '{"headline":"keyword_research ok"}');
    });

    it("a broken tool history is refused before any output (a PlanError, not a stream)", async () => {
      const err = await failure(
        plan.provider.stream({
          model: "default",
          tools: TOOLS,
          messages: [
            { role: "user", content: "x" },
            { role: "tool", tool_call_id: "call_nobody", content: "{}" },
          ],
        }),
      );
      assert.equal(err.code, "internal");
      assert.ok(err.message.includes("No tool call found"));
    });

    it("tool calls that arrive only in response.completed still come out whole", async () => {
      mock.enqueue("responses", { whole: true, toolCalls: [{ name: "fetch_url", arguments: '{"url":"https://w.test"}' }] });
      const round = await consumeLikeChatRoute(await plan.provider.stream(hi({ tools: TOOLS })));
      assert.equal(round.finishReason, "tool_calls");
      assert.deepEqual(
        round.calls.map((c) => [c.function.name, c.function.arguments]),
        [["fetch_url", '{"url":"https://w.test"}']],
      );
    });

    it("drops parallel_tool_calls for the session when the backend refuses it", async () => {
      await mock.close();
      mock = await startMockOpenAi({ port: 0, rejectParallelToolCalls: true });
      plan = makePlan(mock);
      await signInWithBrowser();
      mock.enqueue("responses", { toolCalls: [{ name: "fetch_url", arguments: "{}" }] });
      const round = await consumeLikeChatRoute(await plan.provider.stream(hi({ tools: TOOLS })));
      assert.equal(round.calls.length, 1);
      assert.deepEqual(
        mock.responses().map((c) => c.body.parallel_tool_calls),
        [true, false],
      );
      await consumeLikeChatRoute(await plan.provider.stream(hi({ tools: TOOLS })));
      assert.equal(mock.responses().at(-1)?.body.parallel_tool_calls, false);
    });

    it("thinking summaries go to the reasoning channel, never the answer", async () => {
      mock.enqueue("responses", { reasoning: "Comparing the two SERPs first.", content: "Answer." });
      const round = await consumeLikeChatRoute(await plan.provider.stream(hi()));
      assert.equal(round.reasoning, "Comparing the two SERPs first.");
      assert.equal(round.text, "Answer.");
    });

    it("recovers before the first byte: 401 refresh, then a usage limit retried once, then plan-limit", async () => {
      mock.expireAccessTokens();
      mock.enqueue("responses", { content: "after refresh" });
      assert.equal((await consumeLikeChatRoute(await plan.provider.stream(hi()))).text, "after refresh");
      mock.enqueue("responses", { usageLimit: { resetsInSeconds: 600 } });
      mock.enqueue("responses", { content: "second try" });
      assert.equal((await consumeLikeChatRoute(await plan.provider.stream(hi()))).text, "second try");
      mock.enqueue("responses", { usageLimit: { resetsInSeconds: 600 } });
      mock.enqueue("responses", { usageLimit: { resetsInSeconds: 600 } });
      const err = await failure(plan.provider.stream(hi()));
      assert.equal(err.code, "plan-limit");
      assert.ok(err.message.includes("about 10 minutes"));
    });

    it("a failure event before any output throws; after output it ends with the error chunk", async () => {
      mock.enqueue("responses", { failed: { code: "server_is_overloaded", message: "busy" } });
      const early = await failure(plan.provider.stream(hi()));
      assert.equal(early.code, "busy");
      mock.enqueue("responses", { content: "Partial answer that will break", failAfter: 1, failed: { code: "server_error", message: "boom" } });
      const round = await consumeLikeChatRoute(await plan.provider.stream(hi()));
      assert.equal(round.text, "Partial answer that will break");
      assert.deepEqual(round.error, { code: "busy", message: MESSAGES.unavailable });
    });

    it("a dropped connection after output ends with a network error chunk", async () => {
      mock.enqueue("responses", { content: "x".repeat(120), cutAfter: 1 });
      const round = await consumeLikeChatRoute(await plan.provider.stream(hi()));
      assert.equal(round.text, "x".repeat(40));
      assert.deepEqual(round.error, { code: "network", message: MESSAGES.interrupted });
    });

    it("the caller's abort stops the stream instead of hanging", async () => {
      mock.enqueue("responses", { content: "y".repeat(400), slowMs: 0 });
      const controller = new AbortController();
      const reader = (await plan.provider.stream(hi({ signal: controller.signal }))).getReader();
      await reader.read();
      controller.abort(new Error("member closed the chat"));
      const rest = (async () => {
        for (;;) if ((await reader.read()).done) return "closed";
      })().catch(() => "errored");
      assert.ok(["closed", "errored"].includes(await rest));
    });

    it("says not-signed-in before any network call when signed out", async () => {
      await plan.service.signOut();
      const before = mock.responses().length;
      const err = await failure(plan.provider.stream(hi()));
      assert.equal(err.code, "not-signed-in");
      assert.equal(mock.responses().length, before);
    });
  });

  describe("a backend that refuses our extras", () => {
    it("drops max_output_tokens and moves instructions to a developer item, for the session", async () => {
      await mock.close();
      mock = await startMockOpenAi({ port: 0, rejectMaxOutputTokens: true, rejectInstructions: true });
      plan = makePlan(mock);
      await signInWithBrowser();
      const req = hi({
        messages: [
          { role: "system", content: "Rules." },
          { role: "user", content: "hi" },
        ],
        maxTokens: 500,
      });
      assert.equal(await plan.provider.complete(req), "OK");
      const before = mock.responses().length;
      assert.equal(await plan.provider.complete(req), "OK");
      assert.equal(mock.responses().length, before + 1);
      const last = mock.responses().at(-1)?.body ?? {};
      assert.ok(!("max_output_tokens" in last));
      assert.ok(!("instructions" in last));
      assert.deepEqual(last.input[0], { type: "message", role: "developer", content: [{ type: "input_text", text: "Rules." }] });
    });
  });

  describe("no secret leaves the module", () => {
    it("nothing logged and no message or status carries an issued token, code, verifier or device id", async () => {
      await signInWithBrowser();
      await plan.service.startSignIn("device");
      await plan.service.cancelSignIn();
      const jwt = mock.issued().find((s) => s.startsWith("eyJ"));
      assert.ok(jwt);
      mock.enqueue("responses", { content: "z", failAfter: 1, failed: { code: "weird", message: `bad token ${jwt} for Bearer ${jwt}` } });
      const streamed = await textOfStream(await plan.provider.stream(hi()));
      mock.expireAccessTokens();
      mock.enqueue("refresh", { status: 400, body: { error: "invalid_grant" } });
      const err = await failure(plan.provider.complete(hi()));
      const texts = [...logged, err.message, streamed, JSON.stringify(await plan.service.status())];
      const issued = mock.issued();
      assert.ok(issued.length > 2);
      for (const text of texts) {
        assert.ok(!text.includes(MARKER), text);
        for (const s of issued) assert.ok(!text.includes(s));
      }
    });
  });
});
