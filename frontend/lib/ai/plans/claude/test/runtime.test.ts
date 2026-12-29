// The Next server's wiring: where files go, what is read from the user's settings, one core per process.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { aiPlansDir, configuredClaudePath, defaultClaudeDeps, getClaudeCore } from "../runtime";

let root: string;
const saved: Record<string, string | undefined> = {};
const KEYS = ["SEOFY_CONFIG_PATH", "SEOFY_DATA_DIR", "SEOFY_CLAUDE_PATH", "AI_PROVIDER", "AI_MODEL"];

before(() => {
  root = mkdtempSync(join(tmpdir(), "ranknest-claude-runtime-"));
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
after(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(root, { recursive: true, force: true });
});

describe("runtime wiring", () => {
  it("puts the sign-in file in <SEOFY_DATA_DIR>/ai-plans and runs in the system temp folder", () => {
    process.env.SEOFY_DATA_DIR = join(root, "data");
    assert.equal(aiPlansDir(), join(root, "data", "ai-plans"));
    const deps = defaultClaudeDeps();
    assert.equal(deps.signInDir(), join(root, "data", "ai-plans"));
    assert.equal(deps.workRoot(), join(tmpdir(), "ranknest-claude-plan"));
    delete process.env.SEOFY_DATA_DIR;
    assert.equal(aiPlansDir(), join(tmpdir(), "ai-plans"));
  });

  it("takes only a clean absolute configured path", () => {
    assert.equal(configuredClaudePath("/opt/tools/claude"), "/opt/tools/claude");
    assert.equal(configuredClaudePath("  /opt/tools/claude  "), "/opt/tools/claude");
    assert.equal(configuredClaudePath("claude"), "");
    assert.equal(configuredClaudePath("/opt/x\nclaude"), "");
    assert.equal(configuredClaudePath("/" + "a".repeat(1100)), "");
    assert.equal(configuredClaudePath(undefined), "");
  });

  it("reads the path and, while the Claude plan is the source, the saved model from .env.local", async () => {
    const file = join(root, ".env.local");
    process.env.SEOFY_CONFIG_PATH = file;
    writeFileSync(file, "AI_PROVIDER=claude\nAI_MODEL=opus\nSEOFY_CLAUDE_PATH=/opt/tools/claude\n");
    assert.deepEqual(await defaultClaudeDeps().getSettings(), { claudePath: "/opt/tools/claude", claudeModel: "opus" });
    writeFileSync(file, "AI_PROVIDER=openrouter\nAI_MODEL=anthropic/claude-sonnet-4\n");
    assert.deepEqual(await defaultClaudeDeps().getSettings(), { claudePath: "", claudeModel: "" });
    process.env.AI_PROVIDER = "claude";
    assert.deepEqual(await defaultClaudeDeps().getSettings(), {
      claudePath: "",
      claudeModel: "anthropic/claude-sonnet-4",
    }, "the process env wins, as in envValue (the provider refuses the id later)");
    delete process.env.AI_PROVIDER;
  });

  it("keeps one core per process and installs the exit listeners once", () => {
    const before = process.listenerCount("SIGTERM");
    const a = getClaudeCore();
    const b = getClaudeCore();
    assert.equal(a, b);
    assert.equal(process.listenerCount("SIGTERM"), before + 1);
    assert.equal(process.listenerCount("SIGINT") >= 1, true);
    a.dispose();
    const c = getClaudeCore();
    assert.notEqual(c, a, "a disposed core is replaced while the server is not exiting");
    assert.equal(process.listenerCount("SIGTERM"), before + 1);
  });
});
