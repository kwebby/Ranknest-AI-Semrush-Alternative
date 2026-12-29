// The provider and the Settings service on one
// shared core, against the fake `claude` on a scratch "Mac". No real Claude Code, no real Terminal:
// `openPath` is a recorder. Plus what RanknestAI adds: `claude auth status` as the free sign-in check,
// the macOS-only state, and the contract's ClaudePlanStatus shape.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { isPlanError } from "../../types";
import type { ClaudeCore, ClaudeDeps, ClaudeSettings } from "../core";
import { createClaudePlanProvider } from "../provider";
import { createClaudePlanService, TERMINAL_DIR } from "../service";
import { SIGN_IN_FILE, shellQuote, signInScript } from "../signIn";
import { failure, fakeCore, leftovers, makeFakeMac, waitFor, type FakeMac } from "./testSupport";

let mac: FakeMac;
let modeFile: string;
let loginFile: string;
let settings: ClaudeSettings;
let opened: string[];

function setup(over: Partial<ClaudeDeps> = {}, extraEnv: Record<string, string> = {}) {
  const core = fakeCore(
    mac,
    settings,
    {
      env: { ...mac.env, RANKNEST_FAKE_CLAUDE_MODE_FILE: modeFile, ...extraEnv },
      ...over,
    },
    opened,
  );
  // getSettings reads `settings` at call time, as the real wiring reads .env.local.
  core.deps.getSettings = async () => settings;
  return { core, provider: createClaudePlanProvider(() => core), service: createClaudePlanService(() => core) };
}

const mode = (m: string): void => writeFileSync(modeFile, m);
const login = (m: string): void => writeFileSync(loginFile, m);
const ask = (content = "hi") => ({ model: "sonnet", messages: [{ role: "user" as const, content }] });

beforeEach(() => {
  mac = makeFakeMac();
  modeFile = join(mac.root, "mode");
  loginFile = join(mac.root, "login");
  mode("ready");
  settings = { claudePath: "", claudeModel: "" };
  opened = [];
});
afterEach(() => mac.cleanup());

describe("Claude plan service (a Claude Code without `auth status`)", () => {
  it("goes unknown → installed → (check) ready, and a signed-out answer → not signed in", async () => {
    const { core, service, provider } = setup();
    assert.equal(core.status().state, "unknown");
    const installed = await service.status();
    assert.equal(installed.state, "installed");
    assert.equal(installed.version, "9.9.9 (Claude Code)");
    assert.deepEqual(await provider.readiness(), { ready: true });
    assert.deepEqual(mac.runs(), [], "status and readiness send no model request");

    assert.equal((await service.check()).state, "ready");
    const check = mac.log().find((e) => e.received) as { received: Record<string, unknown> } | undefined;
    assert.equal(check?.received.model, "haiku");

    mode("signed-out");
    const out = await service.check();
    assert.equal(out.state, "not-signed-in");
    assert.match(out.message ?? "", /isn't signed in/);
    const r = await provider.readiness();
    assert.equal(r.ready, false);
    assert.equal(!r.ready && r.code, "not-signed-in");

    mode("ready");
    assert.equal(await provider.complete(ask()), "fake claude (sonnet): hi");
    assert.equal(core.status().state, "ready");
  });

  it('keeps "ready" on a plan limit and shows the limit', async () => {
    const { service } = setup();
    mode("rate-limit");
    const s = await service.check();
    assert.equal(s.state, "ready");
    assert.match(s.message ?? "", /usage limit/);
  });

  it("says not installed, and re-detects when the configured path changes", async () => {
    settings.claudePath = join(mac.root, "missing/claude");
    const { service, provider } = setup();
    assert.equal((await service.status()).state, "not-installed");
    const r = await provider.readiness();
    assert.equal(!r.ready && r.code, "not-installed");
    assert.equal((await failure(provider.complete({ ...ask("x"), model: "default" }))).code, "not-installed");
    const o = await service.openSignIn();
    assert.equal(o.opened, false);
    settings.claudePath = mac.claudePath;
    assert.equal((await service.status()).state, "installed");
  });

  it("opens Terminal on a .command that runs the detected claude, and nothing else", async () => {
    const { service, core } = setup();
    await service.check();
    assert.equal(core.status().state, "ready");
    assert.deepEqual(await service.openSignIn(), { opened: true, message: null });
    assert.deepEqual(opened, [join(mac.dataDir, SIGN_IN_FILE)]);
    const text = readFileSync(opened[0], "utf8");
    assert.equal(text, signInScript({ binaryPath: mac.claudePath, terminalDir: join(mac.dataDir, TERMINAL_DIR) }));
    assert.ok(text.includes(`exec ${shellQuote(mac.claudePath)}`));
    assert.ok(text.includes("go back to RanknestAI"));
    assert.doesNotMatch(text, /token|key|--/i);
    assert.equal(statSync(opened[0]).mode & 0o777, 0o700);
    assert.equal(statSync(join(mac.dataDir, TERMINAL_DIR)).mode & 0o777, 0o700);
    // What was learnt is forgotten: the user may sign in or out in that Terminal.
    assert.equal(core.status().state, "installed");
  });

  it("says so when macOS cannot open the file", async () => {
    const { service } = setup({ openPath: async () => "No application knows how to open it" });
    const o = await service.openSignIn();
    assert.equal(o.opened, false);
    assert.match(o.message ?? "", /run: claude/);
  });

  it("quotes a path with a quote in it as one shell word", () => {
    assert.equal(shellQuote("/Users/o'neil/bin/claude"), `'/Users/o'\\''neil/bin/claude'`);
  });
});

describe("Claude plan service (a Claude Code with `auth status`)", () => {
  const withAuth = { RANKNEST_FAKE_CLAUDE_LOGIN_FILE: "" };
  const setupAuth = (over: Partial<ClaudeDeps> = {}) => setup(over, { ...withAuth, RANKNEST_FAKE_CLAUDE_LOGIN_FILE: loginFile });

  it("knows a signed-out Claude Code without spending anything, and a Check after signing in says ready", async () => {
    login("signed-out");
    const { service, provider } = setupAuth();
    const s = await service.status();
    assert.equal(s.state, "not-signed-in");
    assert.match(s.message ?? "", /Open Terminal to sign in/);
    const r = await provider.readiness();
    assert.equal(!r.ready && r.code, "not-signed-in");
    assert.equal((await service.check()).state, "not-signed-in");
    login("signed-in");
    assert.equal((await service.check()).state, "ready");
    assert.deepEqual(mac.runs(), [], "the check sent no model request");
  });

  it("the newest answer wins: a call that finds the user signed out, then a Check that finds them signed in", async () => {
    login("signed-in");
    const { service, provider } = setupAuth();
    assert.equal((await service.status()).state, "ready");
    mode("signed-out");
    assert.equal((await failure(provider.complete(ask()))).code, "not-signed-in");
    assert.equal((await service.status()).state, "not-signed-in");
    mode("ready");
    assert.equal((await service.check()).state, "ready");
    assert.equal(mac.runs().length, 1, "only the user's own call ran");
  });

  it("asks again after a while when it last said signed out (the user may sign in elsewhere)", async () => {
    login("signed-out");
    let now = Date.parse("2026-09-26T12:00:00Z");
    const { service } = setupAuth({ now: () => new Date(now), authRecheckMs: 30_000 });
    assert.equal((await service.status()).state, "not-signed-in");
    login("signed-in");
    now += 10_000;
    assert.equal((await service.status()).state, "not-signed-in", "a fresh answer is trusted");
    now += 25_000;
    assert.equal((await service.status()).state, "ready");
  });

  it("a Check keeps a limit that has not reset yet and forgets a passing error", async () => {
    login("signed-in");
    const { service, provider } = setupAuth();
    mode("rate-limit");
    await failure(provider.complete(ask()));
    const limited = await service.check();
    assert.equal(limited.state, "ready");
    assert.match(limited.message ?? "", /usage limit/);
    mode("overloaded");
    const { service: s2, provider: p2 } = setupAuth();
    await failure(p2.complete(ask()));
    assert.match((await s2.status()).message ?? "", /busy/);
    assert.equal((await s2.check()).message, undefined);
  });

  it("returns the contract's status: no e-mail, the path with ~", async () => {
    login("signed-in");
    settings.claudePath = mac.claudePath;
    const { service } = setupAuth({ homeDir: mac.root });
    const s = await service.status();
    assert.deepEqual(Object.keys(s).sort(), ["checkedAt", "path", "state", "version"]);
    assert.equal(s.path, "~/bin/claude");
    assert.ok(!JSON.stringify(s).includes("example.invalid"));
  });

  it("can be told not to ask", async () => {
    login("signed-out");
    const { service } = setupAuth({ authStatus: false });
    assert.equal((await service.status()).state, "installed");
  });
});

describe("Claude plan on another platform", () => {
  it("is unsupported-platform everywhere, without looking for anything", async () => {
    const { service, provider } = setup({ platform: "win32" });
    const s = await service.status();
    assert.equal(s.state, "unsupported-platform");
    assert.equal(s.message, "My Claude plan is available on macOS only.");
    const r = await provider.readiness();
    assert.equal(!r.ready && r.code, "unsupported-platform");
    assert.equal((await service.openSignIn()).opened, false);
    assert.equal((await failure(provider.complete(ask()))).code, "unsupported-platform");
    assert.deepEqual(mac.runs(), []);
  });
});

describe("Claude plan provider", () => {
  it("is the claude plan source with Claude Code's aliases, help's extras and the saved model", async () => {
    settings.claudeModel = "claude-opus-4-1";
    const { provider } = setup({}, { RANKNEST_FAKE_CLAUDE_HELP_ALIASES: "fable,opus,sonnet" });
    assert.equal(provider.id, "claude");
    assert.deepEqual(provider.capabilities, { tools: false, vision: true, realStreaming: false, maxConcurrent: 2 });
    const models = await provider.models();
    assert.deepEqual(
      models.map((m) => m.id),
      ["default", "sonnet", "opus", "haiku", "fable", "claude-opus-4-1"],
    );
    assert.equal(models[0].isDefault, true);
    assert.equal(models[0].name, "Claude Code default");
    assert.deepEqual(mac.runs(), [], "listing models sends no model request");
  });

  it("refuses a flag-shaped model and a request that carries tools, before anything runs", async () => {
    const { provider } = setup();
    assert.equal((await failure(provider.complete({ ...ask(), model: "--bare" }))).code, "model-not-in-plan");
    assert.equal((await failure(provider.complete({ ...ask(), model: "anthropic/claude-sonnet-4" }))).code, "model-not-in-plan");
    const tools = [{ type: "function" as const, function: { name: "gsc_metrics", description: "x", parameters: { type: "object" as const, properties: {} } } }];
    const t = await failure(provider.complete({ ...ask(), tools }));
    assert.equal(t.code, "unsupported-input");
    assert.match(t.message, /live tools/);
    assert.equal((await failure(provider.stream({ ...ask(), tools }))).code, "unsupported-input");
    assert.deepEqual(mac.log(), []);
    assert.equal(await provider.complete({ ...ask(), model: "" }), "fake claude (default): hi", "'' is Claude Code's default");
  });

  it("runs at most two calls at once; a queued call can be cancelled", async () => {
    mode("slow");
    const { provider, core } = setup({}, { RANKNEST_FAKE_CLAUDE_DELAY_MS: "600" });
    const ac = new AbortController();
    const calls = [
      provider.complete(ask("x")),
      provider.complete(ask("x")),
      provider.complete({ ...ask("x"), signal: ac.signal }),
    ];
    const late = provider.complete(ask("x"));
    await waitFor(() => assert.equal(mac.runs().length, 2));
    ac.abort("cancel queued");
    await assert.rejects(calls[2], (err) => err === "cancel queued");
    await Promise.all([calls[0], calls[1], late]);
    assert.equal(mac.runs().length, 3);
    core.dispose();
  });

  it("dispose stops running calls and fails queued ones", async () => {
    mode("slow");
    const { provider } = setup({ maxConcurrent: 1 });
    const first = provider.complete(ask("x")).catch((e: unknown) => e);
    const second = provider.complete(ask("x")).catch((e: unknown) => e);
    await waitFor(() => assert.ok(mac.runs().length >= 1));
    provider.dispose?.();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(isPlanError(a) && a.code, "canceled");
    assert.equal(isPlanError(b) && b.code, "canceled");
    await waitFor(() => assert.ok(mac.log().some((e) => e.signal === "SIGINT")));
  });

  it("before its first run, removes run files an earlier server left behind over an hour ago", async () => {
    const { provider } = setup();
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    mkdirSync(join(mac.workRoot, "work", "stale-run"), { recursive: true });
    mkdirSync(join(mac.workRoot, "prompts"), { recursive: true });
    writeFileSync(join(mac.workRoot, "prompts", "stale-run.txt"), "old system text");
    writeFileSync(join(mac.workRoot, "prompts", "other-server.txt"), "a run in progress elsewhere");
    utimesSync(join(mac.workRoot, "work", "stale-run"), old, old);
    utimesSync(join(mac.workRoot, "prompts", "stale-run.txt"), old, old);
    await provider.complete(ask());
    assert.deepEqual(leftovers(mac.workRoot), ["prompts/other-server.txt"]);
  });

  it("killAll ends a child that ignores SIGINT and SIGTERM, and removes its run files", async () => {
    mode("stubborn");
    const { provider, core } = setup({}, { RANKNEST_FAKE_CLAUDE_DELAY_MS: "20000" });
    const call = provider.complete(ask("x")).catch((e: unknown) => e);
    await waitFor(() => assert.equal(core.runningPids().length, 1));
    const [pid] = core.runningPids();
    assert.equal(leftovers(mac.workRoot).length, 2, "a run folder and a prompt file while it runs");
    core.dispose();
    core.killAll();
    assert.deepEqual(leftovers(mac.workRoot), [], "removed synchronously");
    assert.equal(isPlanError(await call) && ((await call) as { code: string }).code, "canceled");
    await waitFor(() => assert.throws(() => process.kill(pid, 0)));
  });
});

// Keeps the type import used when the file is type-checked on its own.
export type { ClaudeCore };
