/**
 * Test-only helpers for the Claude plan: a scratch
 * "Mac" for the fake `claude` (./fake-claude/claude) so no test ever finds or runs the user's real
 * Claude Code. PATH holds only a folder with the fake and a folder with a `node` link (the fake's
 * `#!/usr/bin/env node` needs one); HOME is a temp folder; the known places are empty and the login
 * shell is never asked (tests pass `loginShellWhich: async () => null`).
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClaudeCore, type ClaudeDeps, type ClaudeSettings } from "../core";

export const FAKE_CLAUDE_SOURCE = fileURLToPath(new URL("./fake-claude/claude", import.meta.url));

export interface FakeMac {
  root: string;
  home: string;
  /** Stands in for SEOFY_DATA_DIR/ai-plans (the sign-in .command goes here). */
  dataDir: string;
  /** Stands in for <tmpdir>/ranknest-claude-plan (runs, prompts, probes). */
  workRoot: string;
  /** Where the fake `claude` is (a copy, 0755). */
  claudePath: string;
  binDir: string;
  logFile: string;
  /** The environment a run gets: PATH (fake + node only), HOME, USER, the fake's log. */
  env: NodeJS.ProcessEnv;
  /** The fake's log, one object per line. */
  log(): Record<string, unknown>[];
  /** Only the lines of `-p` runs that started (each has `argv`). */
  runs(): Record<string, unknown>[];
  cleanup(): void;
}

export function makeFakeMac(extraEnv: Record<string, string> = {}): FakeMac {
  const root = mkdtempSync(join(tmpdir(), "ranknest-claude-plan-test-"));
  const home = join(root, "home");
  const dataDir = join(root, "data", "ai-plans");
  const workRoot = join(root, "tmp", "ranknest-claude-plan");
  const binDir = join(root, "bin");
  const nodeDir = join(root, "node-bin");
  for (const d of [home, binDir, nodeDir]) mkdirSync(d, { recursive: true });
  const claudePath = join(binDir, "claude");
  copyFileSync(FAKE_CLAUDE_SOURCE, claudePath);
  chmodSync(claudePath, 0o755);
  symlinkSync(process.execPath, join(nodeDir, "node"));
  const logFile = join(root, "fake-claude.log");
  const env = {
    PATH: [binDir, nodeDir].join(":"),
    HOME: home,
    USER: "member",
    SHELL: "/bin/zsh",
    RANKNEST_FAKE_CLAUDE_LOG: logFile,
    ...extraEnv,
  } as unknown as NodeJS.ProcessEnv;
  const log = (): Record<string, unknown>[] =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  return {
    root,
    home,
    dataDir,
    workRoot,
    claudePath,
    binDir,
    logFile,
    env,
    log,
    runs: () => log().filter((e) => Array.isArray(e.argv)),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Files left under `<workRoot>/{work,prompts}` (should be none after a run). */
export function leftovers(workRoot: string): string[] {
  const out: string[] = [];
  for (const sub of ["work", "prompts"]) {
    const dir = join(workRoot, sub);
    if (existsSync(dir)) out.push(...readdirSync(dir).map((f) => `${sub}/${f}`));
  }
  return out;
}

/** A core on the scratch Mac: fake on PATH, no login shell, no known places, short kill grace. */
export function fakeCore(
  mac: FakeMac,
  settings: ClaudeSettings = { claudePath: "", claudeModel: "" },
  over: Partial<ClaudeDeps> = {},
  opened: string[] = [],
): ClaudeCore {
  return new ClaudeCore({
    workRoot: () => mac.workRoot,
    signInDir: () => mac.dataDir,
    getSettings: async () => settings,
    openPath: async (p) => {
      opened.push(p);
      return "";
    },
    env: mac.env,
    platform: "darwin",
    homeDir: mac.home,
    loginShellWhich: async () => null,
    knownPaths: [],
    killGrace: { termMs: 100, killMs: 100 },
    ...over,
  });
}

/** Polls `check` until it stops throwing (vitest's waitFor, for node:test). */
export async function waitFor(check: () => void | Promise<void>, timeoutMs = 5000, stepMs = 25): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (err) {
      if (Date.now() > until) throw err;
      await new Promise((r) => setTimeout(r, stepMs));
    }
  }
}

/** The PlanError fields of a rejected promise (fails the test if it resolved). */
export async function failure(
  p: Promise<unknown>,
): Promise<{ code: string; message: string; resetsAt: string | null; source: string }> {
  try {
    await p;
  } catch (err) {
    const e = err as { name?: string; code?: string; message?: string; resetsAt?: string | null; source?: string };
    if (e?.name === "PlanError")
      return { code: e.code ?? "", message: e.message ?? "", resetsAt: e.resetsAt ?? null, source: e.source ?? "" };
    throw err;
  }
  throw new Error("expected a failure");
}

/** True while a process with this pid exists. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
