/**
 * "Use my Claude plan": finding `claude` where a server started outside a terminal cannot see it. The
 * server can inherit launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), which lacks ~/.local/bin,
 * Homebrew and nvm; the user's login shell knows those PATH additions.
 *
 * `$SHELL -ilc` runs `command -v claude` between two marker lines, so whatever the user's profile
 * prints (a banner, a greeting) is never mistaken for the answer. 5 s, stdin closed, nothing else run.
 * Only an absolute path to an executable is accepted; an alias or a function definition is not.
 *
 * Server-only.
 */

import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { isStrippedEnvName } from "./args";

const BEGIN = "__RANKNEST_CLAUDE_BEGIN__";
const END = "__RANKNEST_CLAUDE_END__";

/** The shell command: works in sh, bash, zsh and fish (no `$(…)`, no `&&`). */
export const LOGIN_SHELL_SCRIPT = `echo ${BEGIN}; command -v claude; echo ${END}`;

/** The shell to ask: `$SHELL` when it is an absolute path, else zsh (macOS's default). */
export function loginShellOf(env: NodeJS.ProcessEnv): string {
  const shell = (env.SHELL ?? "").trim();
  return shell && isAbsolute(shell) && !/[\s'"`$;&|<>]/.test(shell) ? shell : "/bin/zsh";
}

/** The path between the markers, when it is one clean absolute path; else null. Pure. */
export function parseLoginShellOutput(stdout: string): string | null {
  const lines = stdout.split(/\r?\n/);
  const begin = lines.lastIndexOf(BEGIN);
  const end = lines.lastIndexOf(END);
  if (begin < 0 || end <= begin) return null;
  const found = lines
    .slice(begin + 1, end)
    .map((l) => l.trim())
    .filter(Boolean);
  const last = found.at(-1);
  if (!last || !isAbsolute(last)) return null;
  if ([...last].some((ch) => ch.charCodeAt(0) < 32) || last.length > 1024) return null;
  return last;
}

/**
 * The environment the login shell gets: the server's minus everything a run of `claude` never gets
 * either (args.ts isStrippedEnvName: SEOFY_* such as SEOFY_SECRETS_KEY and SEOFY_LAUNCHER_TOKEN,
 * ELECTRON_*, NODE_OPTIONS, credential-named variables). An interactive login shell sources the
 * user's ~/.zprofile and ~/.zshrc, and whatever those start (nvm, conda, direnv, prompt hooks)
 * inherits this environment. PATH, HOME, USER, SHELL, LANG and the like stay. Pure.
 */
export function loginShellEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || isStrippedEnvName(name)) continue;
    out[name] = value;
  }
  return out as unknown as NodeJS.ProcessEnv;
}

export interface LoginShellOptions {
  env: NodeJS.ProcessEnv;
  /** An empty folder to run in. */
  cwd: string;
  timeoutMs?: number;
}

/**
 * Asks the login shell where `claude` is. Resolves null on any failure, never throws. The shell runs
 * with loginShellEnv(opts.env), never the server's raw environment.
 */
export function loginShellWhich(opts: LoginShellOptions): Promise<string | null> {
  const shell = loginShellOf(opts.env);
  const env = loginShellEnv(opts.env);
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (value: string | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, ["-ilc", LOGIN_SHELL_SCRIPT], {
        cwd: opts.cwd,
        env,
        stdio: ["ignore", "pipe", "ignore"],
        detached: false,
      });
    } catch {
      resolve(null);
      return;
    }
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(null);
    }, opts.timeoutMs ?? 5000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (out.length < 64 * 1024) out += chunk;
    });
    child.on("error", () => done(null));
    child.on("close", () => done(parseLoginShellOutput(out)));
  });
}
