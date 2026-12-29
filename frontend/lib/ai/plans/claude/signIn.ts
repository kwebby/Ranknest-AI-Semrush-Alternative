/**
 * "Use my Claude plan" → "Open Terminal to sign in".
 *
 * RanknestAI never signs anyone in to Claude. It writes a small `.command` file that runs the user's
 * own `claude` in Terminal, in an empty folder, and asks macOS to open it
 * (`/usr/bin/open <file>`). Claude Code then shows Anthropic's own sign-in (a
 * browser page, or a code to paste back). No AppleScript (it would ask for an Automation permission), no
 * flags, no token, nothing read back.
 *
 * Server-only.
 */

import { spawn } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const SIGN_IN_FILE = "Sign in to Claude Code.command";

/** A path as one single-quoted shell word (a quote inside becomes '\''). */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The script's text. Pure. */
export function signInScript(opts: { binaryPath: string; terminalDir: string }): string {
  return [
    "#!/bin/zsh -l",
    `cd ${shellQuote(opts.terminalDir)} || exit 1`,
    `echo "Sign in on Anthropic's page when Claude Code asks. If it doesn't ask, type /login."`,
    `echo "When it's done, type /exit and go back to RanknestAI."`,
    `exec ${shellQuote(opts.binaryPath)}`,
    "",
  ].join("\n");
}

/**
 * Writes `<dir>/Sign in to Claude Code.command` (0700) and the empty folder it starts in
 * (`terminalDir`, 0700). Returns the file's path.
 */
export async function writeSignInCommand(
  dir: string,
  terminalDir: string,
  binaryPath: string,
): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(terminalDir, { recursive: true, mode: 0o700 });
  const file = join(dir, SIGN_IN_FILE);
  await writeFile(file, signInScript({ binaryPath, terminalDir }), { encoding: "utf8", mode: 0o700 });
  await chmod(file, 0o700);
  return file;
}

/**
 * macOS's `open <file>`: a `.command` file opens in Terminal. Resolves '' on success, else a short
 * reason. Never throws.
 */
export function openWithMacOs(file: string, opener = "/usr/bin/open"): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(opener, [file], { stdio: "ignore", detached: false });
    } catch (err) {
      resolve(String((err as Error)?.message ?? "open failed"));
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done("open did not finish");
    }, 15_000);
    child.on("error", (err) => done(String(err?.message ?? "open failed")));
    child.on("close", (code) => done(code === 0 ? "" : `open exited ${code}`));
  });
}
