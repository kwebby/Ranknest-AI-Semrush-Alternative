/**
 * "Use my Claude plan": finding the user's own `claude` and its version, free and without reading
 * anything of theirs. In order:
 *   1. the configured path when set (SEOFY_CLAUDE_PATH; no UI field): that
 *      path only.
 *   2. PATH, then the login shell's `command -v claude`, then the installers' known places
 *      (~/.local/bin, Homebrew, /usr/local/bin, ~/.npm-global/bin).
 *   3. `<path> --version` (10 s, the credential-free environment of args.ts, an empty folder).
 * Nothing under ~/.claude (or CLAUDE_CONFIG_DIR) is ever read, stat'ed or listed: a candidate there is
 * skipped before it is looked at, and a symlink is followed only after its target is checked.
 *
 * Any platform but macOS is "unsupported-platform" (the option is hidden there).
 *
 * Server-only.
 */

import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, lstat, readlink, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { PlanErrorCode } from "../types";
import { claudeEnv } from "./args";
import { MESSAGES, scrub } from "./errors";

export type ClaudeState =
  | "unknown"
  | "unsupported-platform"
  | "not-installed"
  /** Found and it runs; whether it is signed in is known from `auth status`, a check or a call. */
  | "installed"
  | "not-signed-in"
  | "ready"
  | "error";

/** The module's own status (the routes return the contract's ClaudePlanStatus, built from this). */
export interface ClaudeStatus {
  state: ClaudeState;
  /** `claude --version`'s first line, e.g. '2.1.283 (Claude Code)'. */
  version: string | null;
  /** Where it was found, with the home folder written as '~'. */
  path: string | null;
  /** The last check (detection, auth status or a call), ISO. */
  checkedAt: string | null;
  error: string | null;
  errorCode: PlanErrorCode | null;
}

/** The installers' places, checked after PATH and the login shell. */
export function knownClaudePaths(home: string): string[] {
  return [
    join(home, ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    join(home, ".npm-global", "bin", "claude"),
  ];
}

/** Folders RanknestAI never looks inside: Claude Code's own config (its login lives there). */
export function forbiddenRoots(home: string, env: NodeJS.ProcessEnv): string[] {
  const roots = [join(home, ".claude")];
  const configDir = (env.CLAUDE_CONFIG_DIR ?? "").trim();
  if (configDir && isAbsolute(configDir)) roots.push(resolve(configDir));
  return roots;
}

export function isInside(path: string, roots: readonly string[]): boolean {
  const p = resolve(path);
  return roots.some((root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep));
}

/** The home folder written as '~' (what Settings shows). */
export function displayPath(path: string, home: string): string {
  if (home && (path === home || path.startsWith(home + sep))) return "~" + path.slice(home.length);
  return path;
}

/**
 * True when `path` is an executable regular file outside the forbidden roots. A symlink's target is
 * checked against the roots BEFORE it is followed (one hop is enough for the installers' layouts).
 */
export async function isUsableBinary(path: string, roots: readonly string[]): Promise<boolean> {
  if (!isAbsolute(path) || isInside(path, roots)) return false;
  try {
    const link = await lstat(path);
    if (link.isSymbolicLink()) {
      const target = resolve(dirname(path), await readlink(path));
      if (isInside(target, roots)) return false;
    }
    const info = await stat(path);
    if (!info.isFile()) return false;
    await access(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface FindClaudeOptions {
  /** The configured path ('' = look for it). */
  configuredPath: string;
  env: NodeJS.ProcessEnv;
  home: string;
  /** The login shell's answer (shellPath.ts); tests pass a stub. */
  loginShellWhich(): Promise<string | null>;
  /** Defaults to `knownClaudePaths(home)`. */
  knownPaths?: readonly string[];
}

export interface FoundClaude {
  path: string;
  via: "settings" | "path" | "login-shell" | "known-place";
}

/** Where `claude` is, or null. Never throws. */
export async function findClaude(opts: FindClaudeOptions): Promise<FoundClaude | null> {
  const roots = forbiddenRoots(opts.home, opts.env);
  const configured = opts.configuredPath.trim();
  if (configured)
    return (await isUsableBinary(configured, roots)) ? { path: configured, via: "settings" } : null;

  for (const dir of (opts.env.PATH ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir) || isInside(dir, roots)) continue;
    const candidate = join(dir, "claude");
    if (await isUsableBinary(candidate, roots)) return { path: candidate, via: "path" };
  }
  const fromShell = await opts.loginShellWhich().catch(() => null);
  if (fromShell && (await isUsableBinary(fromShell, roots))) return { path: fromShell, via: "login-shell" };
  for (const candidate of opts.knownPaths ?? knownClaudePaths(opts.home))
    if (await isUsableBinary(candidate, roots)) return { path: candidate, via: "known-place" };
  return null;
}

export interface VersionResult {
  version: string | null;
  error: string | null;
}

/** `<path> --version`: the first line of stdout, or a plain error. Never throws. */
export function claudeVersion(
  path: string,
  opts: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs?: number },
): Promise<VersionResult> {
  return new Promise((resolveResult) => {
    let out = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (value: VersionResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveResult(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(path, ["--version"], {
        cwd: opts.cwd,
        env: claudeEnv(opts.env, { binaryPath: path }),
        stdio: ["ignore", "pipe", "ignore"],
        detached: false,
      });
    } catch {
      resolveResult({ version: null, error: MESSAGES.notInstalled });
      return;
    }
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      done({ version: null, error: "Claude Code didn't answer when asked for its version." });
    }, opts.timeoutMs ?? 10_000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => {
      if (out.length < 8192) out += c;
    });
    child.on("error", (e: NodeJS.ErrnoException) =>
      done({
        version: null,
        error: e.code === "ENOENT" || e.code === "EACCES" ? MESSAGES.notInstalled : MESSAGES.broken,
      }),
    );
    child.on("close", (code) => {
      const first = out.split(/\r?\n/).find((l) => l.trim());
      if (code === 0 && first) done({ version: scrub(first, 80), error: null });
      else done({ version: null, error: MESSAGES.broken });
    });
  });
}

export interface DetectOptions extends FindClaudeOptions {
  platform: NodeJS.Platform;
  /** An empty folder for `--version` to run in. */
  cwd: string;
  now?: () => Date;
  versionTimeoutMs?: number;
}

export interface Detection {
  status: ClaudeStatus;
  /** The real path (the status shows it with '~'); null when not found. */
  binaryPath: string | null;
}

/** Detection's answer: 'unsupported-platform', 'not-installed', 'installed' or 'error'. */
export async function detectClaude(opts: DetectOptions): Promise<Detection> {
  const checkedAt = (opts.now?.() ?? new Date()).toISOString();
  const base = { version: null, path: null, checkedAt };
  if (opts.platform !== "darwin")
    return {
      binaryPath: null,
      status: {
        ...base,
        state: "unsupported-platform",
        error: MESSAGES.notMac,
        errorCode: "unsupported-platform",
      },
    };
  const found = await findClaude(opts);
  if (!found)
    return {
      binaryPath: null,
      status: { ...base, state: "not-installed", error: MESSAGES.notInstalled, errorCode: "not-installed" },
    };
  const shown = displayPath(found.path, opts.home);
  const v = await claudeVersion(found.path, { env: opts.env, cwd: opts.cwd, timeoutMs: opts.versionTimeoutMs });
  if (!v.version)
    return {
      binaryPath: found.path,
      status: {
        ...base,
        path: shown,
        state: "error",
        error: v.error ?? MESSAGES.broken,
        errorCode: v.error === MESSAGES.notInstalled ? "not-installed" : "internal",
      },
    };
  return {
    binaryPath: found.path,
    status: { ...base, path: shown, version: v.version, state: "installed", error: null, errorCode: null },
  };
}
