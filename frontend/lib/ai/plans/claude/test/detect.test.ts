// Finding `claude`, plus `auth status` and the help aliases. Detection
// runs on a scratch "Mac" (testSupport.ts): the real PATH, login shell and install places are never
// consulted, so the user's real `claude` is never found or run.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { claudeAuthStatus, parseAuthStatus } from "../authStatus";
import { detectClaude, displayPath, findClaude, isInside, knownClaudePaths } from "../detect";
import { claudeHelpAliases, claudeModelOptions, parseHelpAliases } from "../models";
import { LOGIN_SHELL_SCRIPT, loginShellEnv, loginShellOf, loginShellWhich, parseLoginShellOutput } from "../shellPath";
import { fakeCore, makeFakeMac, type FakeMac } from "./testSupport";

let mac: FakeMac;
beforeEach(() => {
  mac = makeFakeMac();
});
afterEach(() => mac.cleanup());

function opts(over: Partial<Parameters<typeof findClaude>[0]> = {}): Parameters<typeof findClaude>[0] {
  return { configuredPath: "", env: mac.env, home: mac.home, loginShellWhich: async () => null, knownPaths: [], ...over };
}

function executable(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, '#!/bin/sh\necho "1.0.0 (Claude Code)"\n');
  chmodSync(path, 0o755);
  return path;
}

describe("findClaude", () => {
  it("uses the configured path only, when set", async () => {
    assert.deepEqual(await findClaude(opts({ configuredPath: mac.claudePath })), { path: mac.claudePath, via: "settings" });
    assert.equal(await findClaude(opts({ configuredPath: join(mac.root, "missing/claude") })), null);
  });

  it("looks on PATH, then asks the login shell, then the known places", async () => {
    assert.deepEqual(await findClaude(opts()), { path: mac.claudePath, via: "path" });
    const other = executable(join(mac.root, "shell-bin/claude"));
    const noPath = { ...mac.env, PATH: join(mac.root, "empty") };
    let asked = 0;
    const shell = async () => {
      asked++;
      return other;
    };
    assert.deepEqual(await findClaude(opts({ env: noPath, loginShellWhich: shell })), { path: other, via: "login-shell" });
    assert.equal(asked, 1);
    const known = executable(join(mac.home, ".local/bin/claude"));
    assert.deepEqual(await findClaude(opts({ env: noPath, knownPaths: knownClaudePaths(mac.home) })), {
      path: known,
      via: "known-place",
    });
  });

  it("never takes anything inside ~/.claude or CLAUDE_CONFIG_DIR, even through a symlink", async () => {
    const inside = executable(join(mac.home, ".claude/local/claude"));
    const env = { ...mac.env, PATH: join(mac.home, ".claude/local") };
    assert.equal(await findClaude(opts({ env })), null);
    assert.equal(await findClaude(opts({ env, configuredPath: inside })), null);
    assert.equal(await findClaude(opts({ env, loginShellWhich: async () => inside })), null);
    const link = join(mac.root, "links/claude");
    mkdirSync(join(mac.root, "links"));
    symlinkSync(inside, link);
    assert.equal(await findClaude(opts({ env, configuredPath: link })), null);
    const custom = executable(join(mac.root, "cfg/claude"));
    assert.equal(
      await findClaude(opts({ env: { ...env, CLAUDE_CONFIG_DIR: join(mac.root, "cfg") }, configuredPath: custom })),
      null,
    );
    assert.equal(isInside(join(mac.home, ".claude-other/x"), [join(mac.home, ".claude")]), false);
  });

  it("refuses a file that is not executable", async () => {
    const plain = join(mac.root, "plain/claude");
    mkdirSync(join(mac.root, "plain"));
    writeFileSync(plain, "x");
    assert.equal(await findClaude(opts({ configuredPath: plain })), null);
  });
});

describe("detectClaude", () => {
  const base = (): Parameters<typeof detectClaude>[0] => ({
    ...opts(),
    platform: "darwin",
    cwd: mac.root,
    now: () => new Date("2026-09-26T12:00:00Z"),
  });

  it("finds the fake and reads its version, showing the home folder as ~", async () => {
    const d = await detectClaude({ ...base(), home: mac.root });
    assert.equal(d.binaryPath, mac.claudePath);
    assert.deepEqual(d.status, {
      state: "installed",
      version: "9.9.9 (Claude Code)",
      path: "~/bin/claude",
      checkedAt: "2026-09-26T12:00:00.000Z",
      error: null,
      errorCode: null,
    });
  });

  it("says not installed when nothing is found, and macOS only", async () => {
    const none = await detectClaude({ ...base(), env: { ...mac.env, PATH: "" } });
    assert.equal(none.status.state, "not-installed");
    assert.match(none.status.error ?? "", /isn't installed on this Mac/);
    const win = await detectClaude({ ...base(), platform: "win32" });
    assert.equal(win.status.state, "unsupported-platform");
    assert.equal(win.status.errorCode, "unsupported-platform");
    assert.equal(win.status.error, "My Claude plan is available on macOS only.");
    assert.equal(win.binaryPath, null);
  });

  it("reports an error when the binary does not run", async () => {
    const broken = join(mac.root, "broken/claude");
    mkdirSync(join(mac.root, "broken"));
    writeFileSync(broken, "#!/bin/sh\nexit 3\n");
    chmodSync(broken, 0o755);
    const d = await detectClaude({ ...base(), configuredPath: broken });
    assert.equal(d.status.state, "error");
    assert.equal(d.status.errorCode, "internal");
  });

  it("writes paths under home as ~", () => {
    assert.equal(displayPath("/Users/a/.local/bin/claude", "/Users/a"), "~/.local/bin/claude");
    assert.equal(displayPath("/opt/homebrew/bin/claude", "/Users/a"), "/opt/homebrew/bin/claude");
  });
});

describe("login shell lookup", () => {
  it("reads the path between the markers, ignoring whatever the profile printed", () => {
    assert.equal(
      parseLoginShellOutput("Welcome!\n__RANKNEST_CLAUDE_BEGIN__\n/usr/local/bin/claude\n__RANKNEST_CLAUDE_END__\n"),
      "/usr/local/bin/claude",
    );
    assert.equal(parseLoginShellOutput("__RANKNEST_CLAUDE_BEGIN__\nclaude: aliased to x\n__RANKNEST_CLAUDE_END__"), null);
    assert.equal(parseLoginShellOutput("__RANKNEST_CLAUDE_BEGIN__\n__RANKNEST_CLAUDE_END__"), null);
    assert.equal(parseLoginShellOutput("/usr/local/bin/claude"), null);
  });

  it("asks $SHELL -ilc with the marker script (a fake shell here)", async () => {
    const shell = join(mac.root, "fake-shell");
    writeFileSync(
      shell,
      `#!/bin/sh\n[ "$1" = "-ilc" ] || exit 9\n[ "$2" = "${LOGIN_SHELL_SCRIPT}" ] || exit 8\necho banner\necho __RANKNEST_CLAUDE_BEGIN__\necho /opt/x/claude\necho __RANKNEST_CLAUDE_END__\n`,
    );
    chmodSync(shell, 0o755);
    assert.equal(await loginShellWhich({ env: { ...mac.env, SHELL: shell }, cwd: mac.root }), "/opt/x/claude");
    assert.equal(loginShellOf({ SHELL: "zsh; rm -rf /" } as unknown as NodeJS.ProcessEnv), "/bin/zsh");
    assert.equal(loginShellOf({} as NodeJS.ProcessEnv), "/bin/zsh");
  });

  it("gives up after its timeout", async () => {
    const shell = join(mac.root, "slow-shell");
    writeFileSync(shell, "#!/bin/sh\nsleep 5\n");
    chmodSync(shell, 0o755);
    assert.equal(await loginShellWhich({ env: { ...mac.env, SHELL: shell }, cwd: mac.root, timeoutMs: 200 }), null);
  });

  // Review finding (security): the login shell sources the user's profile, so nothing of the app's
  // (SEOFY_SECRETS_KEY, SEOFY_LAUNCHER_TOKEN, ELECTRON_RUN_AS_NODE, credential-named variables) may
  // reach it — neither through loginShellWhich itself nor through ClaudeCore.detect().
  function recordingShell(answer: string): { shell: string; seen: () => Record<string, string> } {
    const shell = join(mac.root, "recording-shell");
    const out = join(mac.root, "shell-env.txt");
    writeFileSync(
      shell,
      `#!/bin/sh\n/usr/bin/env > "${out}"\necho __RANKNEST_CLAUDE_BEGIN__\necho ${answer}\necho __RANKNEST_CLAUDE_END__\n`,
    );
    chmodSync(shell, 0o755);
    const seen = (): Record<string, string> =>
      Object.fromEntries(
        readFileSync(out, "utf8")
          .split("\n")
          .filter((l) => l.includes("="))
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
          .filter(([name, value]) => !addedByTestRunner(name, value)),
      );
    return { shell, seen };
  }
  // scripts/test.mjs adds its own check to every program a test starts. Only that exact value is left out: if the
  // app passed on its own NODE_OPTIONS as well ("--inspect" below), they would no longer be the same.
  function addedByTestRunner(name: string, value: string): boolean {
    return name === "NODE_OPTIONS" && !!process.env.TEST_BLOCKED_LOG && /^--require=\S+\/scripts\/test-guard\.cjs$/.test(value) && value === process.env.NODE_OPTIONS;
  }
  const appSecrets = {
    SEOFY_SECRETS_KEY: Buffer.from("k".repeat(32)).toString("base64"),
    SEOFY_LAUNCHER_TOKEN: "launcher-test-token",
    SEOFY_DEVICE_ID: "device-test",
    SEOFY_DATA_DIR: "/tmp/nowhere",
    ELECTRON_RUN_AS_NODE: "1",
    NODE_OPTIONS: "--inspect",
    OPENAI_API_KEY: "test-openai-key",
    LANG: "en_US.UTF-8",
  };
  function assertScrubbed(env: Record<string, string>, shell: string): void {
    const leaked = Object.keys(env).filter((k) => /^(SEOFY_|ELECTRON_)/.test(k) || k === "NODE_OPTIONS" || k === "OPENAI_API_KEY");
    assert.deepEqual(leaked, [], "nothing of the app's reaches the login shell");
    assert.equal(env.SHELL, shell, "SHELL stays");
    assert.equal(env.HOME, mac.home, "HOME stays");
    assert.equal(env.USER, "member", "USER stays");
    assert.equal(env.LANG, "en_US.UTF-8", "LANG stays");
    assert.ok((env.PATH ?? "").length > 0, "PATH stays");
  }

  it("the login shell never sees SEOFY_*, ELECTRON_* or credential variables (loginShellWhich)", async () => {
    const { shell, seen } = recordingShell("/opt/x/claude");
    assert.equal(loginShellEnv({ SEOFY_SECRETS_KEY: "k", PATH: "/bin" } as unknown as NodeJS.ProcessEnv).SEOFY_SECRETS_KEY, undefined);
    const env = { ...mac.env, ...appSecrets, SHELL: shell } as unknown as NodeJS.ProcessEnv;
    assert.equal(await loginShellWhich({ env, cwd: mac.root }), "/opt/x/claude");
    assertScrubbed(seen(), shell);
  });

  it("ClaudeCore.detect() asks the login shell with the scrubbed environment and still finds claude", async () => {
    const { shell, seen } = recordingShell(mac.claudePath);
    // `claude` is not on PATH (only node is), as for a server started outside a terminal: the shell is asked.
    const env = { ...mac.env, ...appSecrets, PATH: join(mac.root, "node-bin"), SHELL: shell } as unknown as NodeJS.ProcessEnv;
    const core = fakeCore(mac, undefined, { env, loginShellWhich: undefined, authStatus: false, helpAliases: false });
    const found = await core.detect();
    assert.equal(found.binaryPath, mac.claudePath);
    assert.equal(found.status.state, "installed");
    assertScrubbed(seen(), shell);
  });
});

describe("claude auth status", () => {
  it("keeps only the loggedIn boolean", () => {
    assert.deepEqual(parseAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.c","orgName":"X"}\n'), {
      loggedIn: true,
    });
    assert.deepEqual(parseAuthStatus('warning: x\n{"loggedIn":false,"authMethod":"none"}'), { loggedIn: false });
    assert.equal(parseAuthStatus("error: unknown option '--json'"), null);
    assert.equal(parseAuthStatus('{"loggedIn":"yes"}'), null);
    assert.equal(parseAuthStatus(""), null);
  });

  it("asks the fake: signed in, signed out, and a Claude Code that has no such command", async () => {
    const run = (login?: string) =>
      claudeAuthStatus(mac.claudePath, {
        env: { ...mac.env, ...(login ? { RANKNEST_FAKE_CLAUDE_LOGIN: login } : {}) },
        cwd: mac.root,
      });
    assert.deepEqual(await run("signed-in"), { loggedIn: true });
    assert.deepEqual(await run("signed-out"), { loggedIn: false });
    assert.equal(await run(), null);
    assert.deepEqual(mac.runs(), [], "no model request");
  });
});

describe("model list", () => {
  it("reads the aliases the --model help line names", () => {
    const help = [
      "  --mcp-config <configs...>             Load MCP servers",
      "  --model <model>                       Model for the current session. Provide",
      "                                        an alias for the latest model (e.g.",
      "                                        'fable', 'opus', or 'sonnet') or a",
      "                                        model's full name (e.g.",
      "                                        'claude-fable-5').",
      "  -n, --name <name>                     Set a display name ('ignored')",
    ].join("\n");
    assert.deepEqual(parseHelpAliases(help), ["fable", "opus", "sonnet"]);
    assert.deepEqual(parseHelpAliases("no model line"), []);
  });

  it("asks the fake's --help, then lists default, the aliases, help's extras and the saved model", async () => {
    const aliases = await claudeHelpAliases(mac.claudePath, {
      env: { ...mac.env, RANKNEST_FAKE_CLAUDE_HELP_ALIASES: "fable,opus,sonnet" },
      cwd: mac.root,
    });
    assert.deepEqual(aliases, ["fable", "opus", "sonnet"]);
    const models = claudeModelOptions("claude-opus-4-1", aliases);
    assert.deepEqual(
      models.map((m) => m.id),
      ["default", "sonnet", "opus", "haiku", "fable", "claude-opus-4-1"],
    );
    assert.deepEqual(models[0], { id: "default", name: "Claude Code default", contextLength: 200_000, live: true, isDefault: true });
    assert.equal(models[4].name, "Fable");
    assert.ok(models.every((m) => m.live));
    assert.deepEqual(
      claudeModelOptions("anthropic/claude-sonnet-4").map((m) => m.id),
      ["default", "sonnet", "opus", "haiku"],
      "a model id from another source is not offered",
    );
    assert.deepEqual(mac.runs(), [], "no model request");
  });
});
