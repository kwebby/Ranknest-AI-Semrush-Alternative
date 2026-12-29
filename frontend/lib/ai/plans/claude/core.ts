/**
 * "Use my Claude plan": the state the provider (calls) and the service (the Settings routes) share.
 * Where Claude Code is, what it answered last, the runs in flight (at most two at once, the rest queued in order), and `dispose`.
 *
 * States: 'unknown' before the first look; detection gives 'unsupported-platform', 'not-installed',
 * 'installed' or 'error'; sign-in is then learnt from `claude auth status` (free, when the installed
 * version has it), the check, or a real call: 'ready' or 'not-signed-in' (or 'error' for an account
 * problem). The newest of those answers wins. What was learnt is kept in memory only, and forgotten
 * when the path or the version changes or the user opens the sign-in Terminal.
 *
 * One instance per server process (runtime.ts keeps it on globalThis, because Next can load a module
 * once per route bundle).
 *
 * Server-only.
 */

import type { ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isPlanError, type PlanError, type PlanErrorCode } from "../types";
import {
  DEFAULT_CALL_TIMEOUT_MS,
  DEFAULT_KILL_GRACE,
  isAlive,
  runClaude,
  stopChild,
  type ClaudeReply,
  type KillGrace,
} from "./adapter";
import { claudeAuthStatus } from "./authStatus";
import { detectClaude, type ClaudeStatus, type Detection } from "./detect";
import { claudeError, isAccountError, MESSAGES } from "./errors";
import { claudeHelpAliases, claudeModelName } from "./models";
import { loginShellEnv, loginShellWhich } from "./shellPath";
import type { ClaudeChatRequest } from "./streamJson";

export interface ClaudeSettings {
  /** A fixed path to `claude` ('' = look for it). */
  claudePath: string;
  /** The model saved for this source ('' or 'default' = Claude Code's own). */
  claudeModel: string;
}

export interface ClaudeDeps {
  /** Runs, prompt files and probes live under here (an empty temp folder per run). */
  workRoot(): string;
  /** Where "Sign in to Claude Code.command" and its empty Terminal folder go. */
  signInDir(): string;
  getSettings(): Promise<ClaudeSettings>;
  /** macOS `open` (resolves '' on success, else a reason). */
  openPath(path: string): Promise<string>;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  now?(): Date;
  /** Replaces the login-shell lookup (tests). */
  loginShellWhich?(env: NodeJS.ProcessEnv, cwd: string): Promise<string | null>;
  /** Replaces the installers' known places (tests). */
  knownPaths?: readonly string[];
  maxConcurrent?: number;
  callTimeoutMs?: number;
  checkTimeoutMs?: number;
  versionTimeoutMs?: number;
  killGrace?: KillGrace;
  partialMessages?: boolean;
  /** Ask `claude auth status --json` for the sign-in state (default true). */
  authStatus?: boolean;
  /** A "signed out" answer is asked again after this long (default 30 s): the user may sign in elsewhere. */
  authRecheckMs?: number;
  /** Read the aliases `claude --help` names (default true). */
  helpAliases?: boolean;
}

type SignIn = { state: "ready" | "not-signed-in" | "error"; error: PlanError | null; at: number };
type AuthAnswer = { available: false; at: number } | { available: true; loggedIn: boolean; at: number };

export class ClaudeCore {
  readonly deps: ClaudeDeps;
  private detection: Detection | null = null;
  private detectedFor: string | null = null;
  private detecting: Promise<Detection> | null = null;
  /** What the last check or call learnt about the sign-in. */
  private learnt: SignIn | null = null;
  /** What `claude auth status` said last (null = not asked for this detection yet). */
  private auth: AuthAnswer | null = null;
  private authAsking: Promise<void> | null = null;
  /** The last call's failure that did not change the sign-in state (a limit, a network error). */
  private lastError: PlanError | null = null;
  private aliases: { key: string; list: Promise<string[]> } | null = null;
  private readonly running = new Set<ChildProcess>();
  /** Run folders and prompt files that exist right now (removed synchronously at exit). */
  private readonly runFiles = new Set<string>();
  private sweeping: Promise<void> | null = null;
  private readonly waiting: Array<{ go: () => void; fail: () => void }> = [];
  private active = 0;
  private disposedFlag = false;
  /** Aborted by `dispose` (server exit): running calls end as 'canceled'. */
  private readonly stopAll = new AbortController();

  constructor(deps: ClaudeDeps) {
    this.deps = deps;
  }

  get disposed(): boolean {
    return this.disposedFlag;
  }

  get workRoot(): string {
    return this.deps.workRoot();
  }

  private get env(): NodeJS.ProcessEnv {
    return this.deps.env ?? process.env;
  }

  private get home(): string {
    return this.deps.homeDir ?? homedir();
  }

  private nowMs(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  private get probeDir(): string {
    return join(this.workRoot, "probe");
  }

  private async settings(): Promise<ClaudeSettings> {
    try {
      const s = await this.deps.getSettings();
      return { claudePath: s.claudePath ?? "", claudeModel: s.claudeModel ?? "" };
    } catch {
      return { claudePath: "", claudeModel: "" };
    }
  }

  /** The configured model ('' when none). */
  async configuredModel(): Promise<string> {
    return (await this.settings()).claudeModel;
  }

  /**
   * Detection, cached until `refresh` or a change of the configured path. Never throws. A "signed out"
   * answer from `auth status` older than `authRecheckMs` is asked again (0.15 s, no model request).
   */
  async detect(refresh = false): Promise<Detection> {
    const configured = (await this.settings()).claudePath;
    if (!refresh && this.detection && this.detectedFor === configured) {
      await this.freshenAuth();
      return this.detection;
    }
    if (this.detecting && !refresh) return this.detecting;
    const run = (async (): Promise<Detection> => {
      const probe = this.probeDir;
      await mkdir(probe, { recursive: true, mode: 0o700 }).catch(() => undefined);
      const env = this.env;
      const found = await detectClaude({
        configuredPath: configured,
        env,
        home: this.home,
        platform: this.deps.platform ?? process.platform,
        cwd: probe,
        now: this.deps.now,
        knownPaths: this.deps.knownPaths,
        versionTimeoutMs: this.deps.versionTimeoutMs,
        // The user's login shell sources their profile, so it gets the scrubbed environment, never
        // the server's own (SEOFY_SECRETS_KEY, SEOFY_LAUNCHER_TOKEN, ELECTRON_RUN_AS_NODE…).
        loginShellWhich: () => {
          const shellEnv = loginShellEnv(env);
          return this.deps.loginShellWhich
            ? this.deps.loginShellWhich(shellEnv, probe)
            : loginShellWhich({ env: shellEnv, cwd: probe });
        },
      });
      const before = this.detection;
      if (!before || before.binaryPath !== found.binaryPath || before.status.version !== found.status.version) {
        this.learnt = null;
        this.lastError = null;
        this.aliases = null;
      }
      this.detection = found;
      this.detectedFor = configured;
      this.auth = null;
      await this.askAuth();
      return found;
    })();
    this.detecting = run;
    try {
      return await run;
    } finally {
      if (this.detecting === run) this.detecting = null;
    }
  }

  /** Runs `claude auth status` for the current detection (when enabled and installed). */
  private askAuth(): Promise<void> {
    const d = this.detection;
    if (this.deps.authStatus === false || !d?.binaryPath || d.status.state !== "installed") return Promise.resolve();
    if (this.authAsking) return this.authAsking;
    const binaryPath = d.binaryPath;
    const asking = (async () => {
      await mkdir(this.probeDir, { recursive: true, mode: 0o700 }).catch(() => undefined);
      const answer = await claudeAuthStatus(binaryPath, {
        env: this.env,
        cwd: this.probeDir,
        timeoutMs: this.deps.versionTimeoutMs,
      });
      if (this.detection?.binaryPath !== binaryPath) return;
      this.auth = answer
        ? { available: true, loggedIn: answer.loggedIn, at: this.nowMs() }
        : { available: false, at: this.nowMs() };
    })();
    this.authAsking = asking;
    return asking.finally(() => {
      if (this.authAsking === asking) this.authAsking = null;
    });
  }

  private get recheckMs(): number {
    return this.deps.authRecheckMs ?? 30_000;
  }

  /** A sign-in or account failure that a call learnt, once it is older than the recheck window. */
  private learntFailureIsOld(): boolean {
    const l = this.learnt;
    return !!l && l.state !== "ready" && this.nowMs() - l.at > this.recheckMs;
  }

  /**
   * Asks `auth status` again when its answer may be out of date: never asked for this detection; a
   * "signed out" older than the recheck window (the user may sign in elsewhere); or a sign-in or
   * account failure a call learnt after `auth status` last spoke, once that failure is older than the
   * window. Without the last one, one failed call (a revoked token, a billing hold) would block every
   * later call for the life of the server — lib/ai/provider.ts gates each call on readiness(), so no
   * newer evidence could ever arrive — even after the user fixed it in their own Terminal or on
   * claude.ai. A fresh "signed in" supersedes the old failure, so the next real call probes again.
   */
  private async freshenAuth(): Promise<void> {
    const a = this.auth;
    const stale =
      a === null ||
      (a.available && !a.loggedIn && this.nowMs() - a.at > this.recheckMs) ||
      (a.available && !!this.learnt && this.learnt.at >= a.at && this.learntFailureIsOld());
    if (stale) await this.askAuth();
  }

  /** True when this Claude Code answered `auth status` (so a check needs no model request). */
  authAvailable(): boolean {
    return this.auth?.available === true;
  }

  /** The newest sign-in evidence: what a call learnt, or what `auth status` said. */
  private signIn(): SignIn | null {
    const a = this.auth;
    const fromAuth: SignIn | null =
      a && a.available
        ? a.loggedIn
          ? { state: "ready", error: null, at: a.at }
          : { state: "not-signed-in", error: claudeError("not-signed-in", MESSAGES.notSignedIn), at: a.at }
        : null;
    const learnt = this.learnt;
    if (!learnt) return fromAuth;
    if (!fromAuth) {
      // No `auth status` to supersede it (an older Claude Code, or asking is off): a failure a call
      // learnt expires after the recheck window, so the state goes back to 'installed' (which counts
      // as ready) and the next real call finds out again instead of every call being blocked forever.
      return this.learntFailureIsOld() ? null : learnt;
    }
    return fromAuth.at > learnt.at ? fromAuth : learnt;
  }

  /** The status Settings shows: detection plus the newest sign-in evidence. */
  status(): ClaudeStatus {
    const d = this.detection;
    if (!d) return { state: "unknown", version: null, path: null, checkedAt: null, error: null, errorCode: null };
    const s = d.status;
    if (s.state !== "installed") return { ...s };
    const signIn = this.signIn();
    const times = [Date.parse(s.checkedAt ?? ""), signIn?.at ?? NaN].filter(Number.isFinite);
    const checkedAt = times.length ? new Date(Math.max(...times)).toISOString() : s.checkedAt;
    const base: ClaudeStatus = { ...s, checkedAt };
    if (signIn?.state === "ready")
      return {
        ...base,
        state: "ready",
        error: this.lastError?.message ?? null,
        errorCode: this.lastError?.code ?? null,
      };
    if (signIn && signIn.error)
      return { ...base, state: signIn.state, error: signIn.error.message, errorCode: signIn.error.code };
    if (this.lastError) return { ...base, error: this.lastError.message, errorCode: this.lastError.code };
    return base;
  }

  private note(result: "ok" | unknown): void {
    const at = this.nowMs();
    if (result === "ok") {
      this.learnt = { state: "ready", error: null, at };
      this.lastError = null;
      return;
    }
    if (!isPlanError(result)) return;
    if (isAccountError(result)) {
      this.learnt = { state: "error", error: result, at };
      this.lastError = null;
      return;
    }
    switch (result.code) {
      case "not-signed-in":
        this.learnt = { state: "not-signed-in", error: result, at };
        this.lastError = null;
        break;
      case "not-installed":
        // The binary went away: look again next time.
        this.detection = null;
        this.learnt = null;
        this.lastError = null;
        this.auth = null;
        break;
      case "plan-limit":
      case "model-not-in-plan":
        // Claude Code answered, so it is signed in.
        this.learnt = { state: "ready", error: null, at };
        this.lastError = result;
        break;
      default:
        this.lastError = result;
    }
  }

  /** A check that `auth status` answered: forget an old transient error, keep a limit still in force. */
  noteChecked(): void {
    const e = this.lastError;
    const limitStands = e?.code === "plan-limit" && !!e.resetsAt && Date.parse(e.resetsAt) > this.nowMs();
    if (!limitStands) this.lastError = null;
  }

  private async acquire(signal?: AbortSignal): Promise<() => void> {
    const max = Math.max(1, this.deps.maxConcurrent ?? 2);
    const release = (): void => {
      this.active--;
      const next = this.waiting.shift();
      next?.go();
    };
    if (this.active < max) {
      this.active++;
      return release;
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(signal?.reason);
      };
      const entry = {
        go: (): void => {
          signal?.removeEventListener("abort", onAbort);
          this.active++;
          resolve(release);
        },
        fail: (): void => {
          signal?.removeEventListener("abort", onAbort);
          reject(claudeError("canceled", MESSAGES.cancelled));
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  /** One call on the detected binary. Throws PlanError or the abort reason. */
  async call(
    model: string,
    req: ClaudeChatRequest,
    signal?: AbortSignal,
    opts: { timeoutMs?: number } = {},
  ): Promise<ClaudeReply> {
    if (this.disposedFlag) throw claudeError("canceled", MESSAGES.cancelled);
    if (signal?.aborted) throw signal.reason;
    const found = await this.detect();
    if (found.status.state === "unsupported-platform")
      throw claudeError("unsupported-platform", found.status.error ?? MESSAGES.notMac);
    if (!found.binaryPath || found.status.state === "not-installed")
      throw claudeError("not-installed", found.status.error ?? MESSAGES.notInstalled);
    if (found.status.state === "error")
      throw claudeError((found.status.errorCode ?? "internal") as PlanErrorCode, found.status.error ?? MESSAGES.broken);
    const binaryPath = found.binaryPath;
    await this.sweepOnce();
    const release = await this.acquire(signal);
    const runSignal = signal ? AbortSignal.any([signal, this.stopAll.signal]) : this.stopAll.signal;
    try {
      const aliases = this.aliases ? await this.aliases.list.catch(() => []) : [];
      const reply = await runClaude({
        binaryPath,
        model,
        modelName: claudeModelName(model, aliases),
        req,
        signal: runSignal,
        timeoutMs: opts.timeoutMs ?? this.deps.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
        workRoot: this.workRoot,
        env: this.env,
        killGrace: this.deps.killGrace ?? DEFAULT_KILL_GRACE,
        partialMessages: this.deps.partialMessages,
        now: this.deps.now,
        track: (child) => {
          this.running.add(child);
          return () => this.running.delete(child);
        },
        trackFiles: (paths) => {
          for (const p of paths) this.runFiles.add(p);
          return () => {
            for (const p of paths) this.runFiles.delete(p);
          };
        },
      });
      this.note("ok");
      return reply;
    } catch (err) {
      if (!runSignal.aborted) this.note(err);
      throw err;
    } finally {
      release();
    }
  }

  /** The aliases `claude --help` names, once per binary and version ([] when unknown). */
  async helpAliases(): Promise<string[]> {
    if (this.deps.helpAliases === false) return [];
    const d = await this.detect();
    if (!d.binaryPath || d.status.state !== "installed") return [];
    const key = `${d.binaryPath}\n${d.status.version}`;
    if (!this.aliases || this.aliases.key !== key) {
      const binaryPath = d.binaryPath;
      const list = (async () => {
        await mkdir(this.probeDir, { recursive: true, mode: 0o700 }).catch(() => undefined);
        return claudeHelpAliases(binaryPath, { env: this.env, cwd: this.probeDir, timeoutMs: this.deps.versionTimeoutMs });
      })();
      this.aliases = { key, list };
    }
    return this.aliases.list.catch(() => []);
  }

  /** The sign-in Terminal will change what Claude Code answers: forget what was learnt, ask again. */
  forgetSignIn(): void {
    this.learnt = null;
    this.lastError = null;
    this.auth = null;
  }

  /** Server exit or shutdown: fail queued calls, cancel running ones, ask every child to stop. */
  dispose(): void {
    this.disposedFlag = true;
    for (const w of this.waiting.splice(0)) w.fail();
    this.stopAll.abort(claudeError("canceled", MESSAGES.cancelled));
    for (const child of this.running) stopChild(child, this.deps.killGrace ?? DEFAULT_KILL_GRACE);
  }

  /**
   * The last word at process exit: SIGKILL every child still running and remove the run folders and
   * prompt files that are still there (their async cleanup would never get to run). Synchronous.
   */
  killAll(): void {
    for (const child of this.running) {
      try {
        if (isAlive(child)) child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
    this.running.clear();
    for (const p of this.runFiles) {
      try {
        rmSync(p, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
    this.runFiles.clear();
  }

  /**
   * Once per core, before the first run: remove run folders and prompt files an earlier server left
   * behind when it was killed outright (SIGKILL, a crash). Only entries older than an hour, so a run
   * of another server sharing the temp folder (a dev server next to the app) is never touched.
   */
  private sweepOnce(): Promise<void> {
    // One shared promise: every call waits for the same sweep, so calls keep their order in the queue.
    return (this.sweeping ??= this.sweep());
  }

  private async sweep(): Promise<void> {
    const cutoff = this.nowMs() - 60 * 60_000;
    for (const sub of ["work", "prompts"]) {
      const dir = join(this.workRoot, sub);
      const names = await readdir(dir).catch(() => [] as string[]);
      for (const name of names) {
        const p = join(dir, name);
        const info = await stat(p).catch(() => null);
        if (info && info.mtimeMs < cutoff) await rm(p, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /** Children still running (tests and diagnostics). */
  runningPids(): number[] {
    return [...this.running].map((c) => c.pid).filter((p): p is number => typeof p === "number");
  }
}
