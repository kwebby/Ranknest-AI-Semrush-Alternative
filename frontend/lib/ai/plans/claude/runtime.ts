/**
 * "Use my Claude plan": the Next server's wiring.
 *
 *   folders      runs:    <tmpdir>/ranknest-claude-plan/{work,prompts,probe}
 *                sign-in: <SEOFY_DATA_DIR>/ai-plans/Sign in to Claude Code.command
 *                         + its empty Terminal folder ai-plans/claude-terminal
 *   claude path  SEOFY_CLAUDE_PATH (process env or .env.local; no UI field: for tests and unusual
 *                installs; never carried by settings transfer, which copies allow-listed keys only)
 *   model        AI_MODEL while AI_PROVIDER=claude
 *   Terminal     /usr/bin/open <file>
 *   shutdown     exitHook.ts: SIGTERM / SIGINT / exit, without changing how the server itself exits
 *
 * Runs live in the system temp folder, not the data folder: each gets a new empty folder, and Claude Code
 * reads CLAUDE.md files in the folders ABOVE its working folder — a data folder the user moved under
 * ~/Documents could have one. The temp folder never does.
 *
 * One core per process, on globalThis (Next can load this module once per route bundle), created on
 * first use so a server that never touches the Claude plan never installs the exit listeners.
 *
 * Server-only.
 */

import os from "node:os";
import path from "node:path";
import { readEnvFile } from "@/lib/env-file";
import { ClaudeCore, type ClaudeDeps, type ClaudeSettings } from "./core";
import { processExiting, registerExitTarget } from "./exitHook";
import { openWithMacOs } from "./signIn";

/** Where the data-folder files of both plans live (the data-folder move copies it). */
export function aiPlansDir(): string {
  return path.join(process.env.SEOFY_DATA_DIR || os.tmpdir(), "ai-plans");
}

/** An absolute path with no control characters, ≤1024 characters; else ''. */
export function configuredClaudePath(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > 1024 || [...value].some((ch) => ch.charCodeAt(0) < 32)) return "";
  return path.isAbsolute(value) ? value : "";
}

/** envValue()'s rule (the process env wins, then the user's file), with the file read once. */
async function readSettings(): Promise<ClaudeSettings> {
  const file = await readEnvFile();
  const value = (key: string): string | undefined => process.env[key] || file[key] || undefined;
  const [claudePath, provider, model] = [value("SEOFY_CLAUDE_PATH"), value("AI_PROVIDER"), value("AI_MODEL")];
  return {
    claudePath: configuredClaudePath(claudePath),
    claudeModel: provider === "claude" ? (model ?? "").trim() : "",
  };
}

export function defaultClaudeDeps(): ClaudeDeps {
  return {
    workRoot: () => path.join(os.tmpdir(), "ranknest-claude-plan"),
    signInDir: aiPlansDir,
    getSettings: readSettings,
    openPath: (file) => openWithMacOs(file),
  };
}

const KEY = "__ranknestClaudePlanCore";
type WithCore = { [KEY]?: ClaudeCore };

/** The process's one core (a disposed one is replaced unless the server is exiting). */
export function getClaudeCore(): ClaudeCore {
  const g = globalThis as unknown as WithCore;
  const current = g[KEY];
  if (current && (!current.disposed || processExiting())) return current;
  const core = new ClaudeCore(defaultClaudeDeps());
  g[KEY] = core;
  registerExitTarget({ stop: () => core.dispose(), killAll: () => core.killAll() });
  return core;
}
