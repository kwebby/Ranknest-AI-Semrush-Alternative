/**
 * "Use my Claude plan": whether the user's Claude Code is signed in, asked the free way.
 *
 * The other way is a real call (a one-word "Reply with the word OK." test), which spends a little of the
 * plan. Claude Code 2.1.283 has `claude auth status [--json (default) | --text]`: it prints `{"loggedIn": boolean, …}` and exits 1
 * when signed out. RanknestAI asks it when the installed version has it and keeps ONLY that boolean
 * (never the e-mail, organisation or anything else it prints); on an older Claude Code the command fails
 * with "unknown option '--json'" before anything runs, and the service falls back to the real call.
 *
 * Nothing of Claude Code's is read by RanknestAI: Claude Code answers about itself, on stdout. It runs
 * with the same credential-free environment and empty folder as `--version` (args.ts `claudeEnv`), so it
 * reports the sign-in a real run would use. HOME and USER must pass through (they do): Claude Code finds
 * its Keychain item by user name.
 *
 * Server-only.
 */

import { spawn } from "node:child_process";
import { claudeEnv } from "./args";

export interface AuthStatusResult {
  loggedIn: boolean;
}

/** The `loggedIn` boolean out of `claude auth status --json` output, or null when it isn't there. Pure. */
export function parseAuthStatus(stdout: string): AuthStatusResult | null {
  const text = stdout.trim();
  if (!text) return null;
  const candidates = [text, ...text.split(/\r?\n/).reverse()];
  for (const candidate of candidates) {
    const line = candidate.trim();
    if (!line.startsWith("{")) continue;
    try {
      const json = JSON.parse(line) as unknown;
      if (json && typeof json === "object" && !Array.isArray(json)) {
        const loggedIn = (json as Record<string, unknown>).loggedIn;
        if (typeof loggedIn === "boolean") return { loggedIn };
      }
    } catch {
      // not this line
    }
  }
  return null;
}

/**
 * `<path> auth status --json`, or null when this Claude Code has no such command, answered something
 * else, or took longer than `timeoutMs`. Never throws.
 */
export function claudeAuthStatus(
  path: string,
  opts: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs?: number },
): Promise<AuthStatusResult | null> {
  return new Promise((resolveResult) => {
    let out = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (value: AuthStatusResult | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveResult(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(path, ["auth", "status", "--json"], {
        cwd: opts.cwd,
        env: claudeEnv(opts.env, { binaryPath: path }),
        stdio: ["ignore", "pipe", "ignore"],
        detached: false,
      });
    } catch {
      resolveResult(null);
      return;
    }
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(null);
    }, opts.timeoutMs ?? 10_000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => {
      if (out.length < 64 * 1024) out += c;
    });
    child.on("error", () => done(null));
    // Exit 0 = signed in, 1 = signed out (or an unknown option on an old version): the output decides.
    child.on("close", () => done(parseAuthStatus(out)));
  });
}
