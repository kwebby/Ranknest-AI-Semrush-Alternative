/**
 * "Use my Claude plan" for the Settings routes: status, "Open Terminal to sign in", and "Check".
 *
 *   status({refresh})  detection (+ `claude auth status` when this Claude Code has it), cached;
 *                      refresh = the "Look again" button.
 *   openSignIn()       writes "Sign in to Claude Code.command" and opens it in Terminal. RanknestAI never
 *                      signs anyone in, never reads or stores a Claude login, and has no sign-out: the
 *                      user signs out in their own Claude Code (/logout), or picks another source.
 *   check()            looks again; when `claude auth status` answers, that is the check (free, no model
 *                      request); otherwise one tiny request ("Reply with the word OK.", haiku,
 *                      60 s), whose outcome the status carries.
 *
 * Every result is the contract's ClaudePlanStatus: no token, no e-mail, the path with the home folder
 * written as '~'.
 *
 * Server-only.
 */

import { join } from "node:path";
import type { ClaudePlanStatus } from "../types";
import { CHECK_MODEL, CHECK_PROMPT } from "./args";
import type { ClaudeCore } from "./core";
import type { ClaudeStatus } from "./detect";
import { MESSAGES } from "./errors";
import { getClaudeCore } from "./runtime";
import { writeSignInCommand } from "./signIn";

export interface ClaudeSignInResult {
  opened: boolean;
  /** Why it did not open (plain words); null when Terminal opened. */
  message: string | null;
}

export interface ClaudePlanService {
  status(opts?: { refresh?: boolean }): Promise<ClaudePlanStatus>;
  openSignIn(): Promise<ClaudeSignInResult>;
  check(): Promise<ClaudePlanStatus>;
}

/** The module's status as the routes return it. */
export function toPlanStatus(s: ClaudeStatus): ClaudePlanStatus {
  const state: ClaudePlanStatus["state"] = s.state === "unknown" ? "error" : s.state;
  const out: ClaudePlanStatus = { state };
  if (s.path) out.path = s.path;
  if (s.version) out.version = s.version;
  if (s.error) out.message = s.error;
  else if (s.state === "unknown") out.message = "Claude Code hasn't been looked for yet.";
  if (s.checkedAt) out.checkedAt = s.checkedAt;
  return out;
}

export const TERMINAL_DIR = "claude-terminal";

export function createClaudePlanService(getCore: () => ClaudeCore): ClaudePlanService {
  return {
    async status(opts) {
      const core = getCore();
      await core.detect(opts?.refresh === true);
      return toPlanStatus(core.status());
    },

    async openSignIn() {
      const core = getCore();
      const found = await core.detect();
      if (found.status.state === "unsupported-platform") return { opened: false, message: MESSAGES.notMac };
      if (!found.binaryPath || found.status.state === "not-installed")
        return { opened: false, message: found.status.error ?? MESSAGES.notInstalled };
      let file: string;
      try {
        const dir = core.deps.signInDir();
        file = await writeSignInCommand(dir, join(dir, TERMINAL_DIR), found.binaryPath);
      } catch {
        return {
          opened: false,
          message: "RanknestAI couldn't prepare Terminal. Open Terminal yourself and run: claude",
        };
      }
      const failed = await core.deps.openPath(file).catch(() => "failed");
      core.forgetSignIn();
      return failed
        ? { opened: false, message: "RanknestAI couldn't open Terminal. Open Terminal yourself and run: claude" }
        : { opened: true, message: null };
    },

    async check() {
      const core = getCore();
      await core.detect(true);
      if (core.authAvailable()) {
        core.noteChecked();
        return toPlanStatus(core.status());
      }
      const s = core.status();
      if (s.state === "installed" || s.state === "ready" || s.state === "not-signed-in") {
        try {
          await core.call(CHECK_MODEL, { messages: [{ role: "user", content: CHECK_PROMPT }] }, undefined, {
            timeoutMs: core.deps.checkTimeoutMs ?? 60_000,
          });
        } catch {
          // The state carries what went wrong.
        }
      }
      return toPlanStatus(core.status());
    },
  };
}

/** The Settings routes' service (one shared core per server process). */
export const claudePlanService: ClaudePlanService = createClaudePlanService(getClaudeCore);
