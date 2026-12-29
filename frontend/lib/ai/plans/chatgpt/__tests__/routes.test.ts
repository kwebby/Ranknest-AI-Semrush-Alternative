// The four ChatGPT plan routes (app/api/ai/plans/chatgpt/*), driven through their real handlers with the
// server's one instance swapped for one pointed at the mock OpenAI (setChatgptRuntimeForTests): sign in
// with the browser and with a code, cancel, models, sign out, port-busy, and the same-site guard on every
// POST. No body ever carries a token.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { createChatGptPlan, setChatgptRuntimeForTests } from "../runtime";
import { chatgptPlanService } from "../service";
import { MARKER, startMockOpenAi, type MockOpenAi } from "./mockOpenAi";
import * as signinRoute from "../../../../../app/api/ai/plans/chatgpt/signin/route";
import * as cancelRoute from "../../../../../app/api/ai/plans/chatgpt/cancel/route";
import * as signoutRoute from "../../../../../app/api/ai/plans/chatgpt/signout/route";
import * as modelsRoute from "../../../../../app/api/ai/plans/chatgpt/models/route";

const ORIGIN = "http://127.0.0.1:7171";

function post(path: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body),
  });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  assert.ok(!text.includes(MARKER), `a route answered with an issued secret: ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

async function until(check: () => Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
}

describe("the ChatGPT plan routes", () => {
  let mock: MockOpenAi;
  let secret: string | null = null;

  before(async () => {
    mock = await startMockOpenAi({ port: 0 });
    setChatgptRuntimeForTests(
      createChatGptPlan({
        fetch: (input, init) => globalThis.fetch(mock.rewrite(input), init),
        secrets: {
          get: async () => secret,
          store: async (value) => {
            secret = value;
            return { stored: !!value };
          },
        },
        appVersion: () => "0.4.4",
        sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 15))),
        ports: [0],
      }),
    );
  });

  after(async () => {
    setChatgptRuntimeForTests(null);
    await mock.close();
  });

  it("refuses every POST that is not a same-site JSON request", async () => {
    const routes = [
      ["/api/ai/plans/chatgpt/signin", signinRoute.POST],
      ["/api/ai/plans/chatgpt/cancel", cancelRoute.POST],
      ["/api/ai/plans/chatgpt/signout", signoutRoute.POST],
    ] as const;
    for (const [path, handler] of routes) {
      const plain = await handler(post(path, {}, { "content-type": "text/plain" }));
      assert.equal(plain.status, 403, path);
      assert.equal((await json(plain)).error, "cross_site");
      const foreign = await handler(post(path, {}, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
      assert.equal(foreign.status, 403, path);
      const rebound = await handler(
        new NextRequest(`http://evil.example:7171${path}`, {
          method: "POST",
          headers: { host: "evil.example:7171", "content-type": "application/json" },
          body: "{}",
        }),
      );
      assert.equal(rebound.status, 403, path);
      assert.equal((await json(rebound)).error, "bad_host");
    }
    assert.equal(mock.calls.length, 0, "nothing reached OpenAI");
  });

  it("rejects an unknown sign-in method", async () => {
    const res = await signinRoute.POST(post("/api/ai/plans/chatgpt/signin", { method: "password" }));
    assert.equal(res.status, 400);
    assert.equal((await json(res)).error, "bad_method");
  });

  it("serves the built-in models (live: false) while signed out", async () => {
    const res = await modelsRoute.GET(new NextRequest(`${ORIGIN}/api/ai/plans/chatgpt/models`));
    assert.equal(res.headers.get("cache-control"), "no-store");
    const { models } = (await json(res)) as { models: { id: string; live: boolean; isDefault?: boolean }[] };
    assert.ok(models.length >= 5);
    assert.ok(models.every((m) => m.live === false));
    assert.equal(models[0].isDefault, true);
  });

  it("signs in with the browser: pending.url is OpenAI's page, the loopback finishes it", async () => {
    const res = await signinRoute.POST(post("/api/ai/plans/chatgpt/signin", { method: "browser" }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const status = (await json(res)) as { state: string; pending?: { method: string; url: string } };
    assert.equal(status.state, "signing-in");
    assert.equal(status.pending?.method, "browser");
    assert.ok(status.pending?.url.startsWith("https://auth.openai.com/oauth/authorize?"));
    const page = await mock.completeBrowserSignIn(status.pending!.url);
    assert.equal(page.status, 200);
    await until(async () => (await chatgptPlanService.status()).state === "signed-in");
    const signedIn = await chatgptPlanService.status();
    assert.equal(signedIn.email, "e2e@example.com");
    assert.ok(!JSON.stringify(signedIn).includes(MARKER));
  });

  it("lists the plan's live models once signed in (?refresh=1)", async () => {
    const res = await modelsRoute.GET(new NextRequest(`${ORIGIN}/api/ai/plans/chatgpt/models?refresh=1`));
    const { models } = (await json(res)) as { models: { id: string; live: boolean }[] };
    assert.deepEqual(
      models.map((m) => [m.id, m.live]),
      [
        ["gpt-6-astra", true],
        ["gpt-6-sol", true],
      ],
    );
  });

  it("starts a code sign-in and cancels it; the earlier sign-in stays", async () => {
    const res = await signinRoute.POST(post("/api/ai/plans/chatgpt/signin", { method: "device" }));
    const status = (await json(res)) as { state: string; pending?: { method: string; url: string; userCode?: string } };
    assert.equal(status.state, "signing-in");
    assert.deepEqual(
      { method: status.pending?.method, url: status.pending?.url },
      { method: "device", url: "https://auth.openai.com/codex/device" },
    );
    assert.match(status.pending?.userCode ?? "", /^E2E\d+-/);
    const cancelled = await cancelRoute.POST(post("/api/ai/plans/chatgpt/cancel", {}));
    assert.equal(cancelled.status, 200);
    const after = (await json(cancelled)) as { state: string; pending?: unknown };
    assert.equal(after.state, "signed-in");
    assert.equal(after.pending, undefined);
  });

  it("signs out: revoked at OpenAI and forgotten here", async () => {
    const res = await signoutRoute.POST(post("/api/ai/plans/chatgpt/signout", {}));
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { revoked: true });
    assert.equal(secret, null);
    assert.equal((await chatgptPlanService.status()).state, "signed-out");
  });

  it("answers 409 port-busy (with the status and the code) when both sign-in ports are taken", async () => {
    const taken: Server[] = [];
    const ports: number[] = [];
    for (let i = 0; i < 2; i++) {
      const s = createServer();
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
      taken.push(s);
      const addr = s.address();
      ports.push(typeof addr === "object" && addr ? addr.port : 0);
    }
    setChatgptRuntimeForTests(
      createChatGptPlan({ ports, secrets: { get: async () => null, store: async () => ({ stored: false }) } }),
    );
    const res = await signinRoute.POST(post("/api/ai/plans/chatgpt/signin", { method: "browser" }));
    assert.equal(res.status, 409);
    const body = await json(res);
    assert.equal(body.state, "error");
    assert.equal(body.code, "port-busy");
    assert.equal(body.error, "port-busy");
    assert.equal(body.source, "chatgpt");
    assert.equal(body.message, "Another app is using the sign-in port. Use a code instead.");
    for (const s of taken) s.close();
  });
});
