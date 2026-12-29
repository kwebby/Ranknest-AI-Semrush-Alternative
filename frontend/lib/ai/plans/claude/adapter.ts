/**
 * "Use my Claude plan": one text call on the user's Claude plan, their own unmodified `claude` run
 * headless with no tools.
 *
 *   - The request is mapped by streamJson.ts (refused before anything runs when it carries a PDF or a
 *     web picture). The system text goes to a temp file (0600) that is deleted after the run.
 *   - The run's folder is a new, empty `<workRoot>/work/<run id>` (0700), removed after.
 *   - The environment has no credential of any kind (args.ts `claudeEnv`): the call can only use the
 *     user's own sign-in, which RanknestAI never sees.
 *   - Cancel (the caller's signal) and the ceiling timeout stop the run the way Claude Code documents:
 *     SIGINT (ends the turn cleanly), SIGTERM 3 s later, SIGKILL 5 s after that. The promise settles at
 *     once: with the signal's reason on cancel, PlanError('timeout') on the ceiling.
 *   - A retry event whose cause cannot heal (signed out, account, unknown model) stops the run at once;
 *     other retries become `onProgress` lines while Claude Code retries by itself.
 *   - stderr: its first 2 KB are kept for classification and quoted only through `scrub`. Nothing from
 *     the request or the reply is logged.
 *   - `total_cost_usd` is ignored: a plan call costs the app $0 (usage has token counts only).
 *
 * Server-only.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PlanError } from "../types";
import { buildClaudeArgs, claudeEnv } from "./args";
import { classifyFailure, claudeError, FATAL_RETRY_CATEGORIES, MESSAGES, retryLine } from "./errors";
import { buildClaudePrompt, ClaudeStream, type ClaudeChatRequest, type ClaudeEvent, type ClaudeUsage } from "./streamJson";

/** The longest a call may run when the caller set no timeout of its own. */
export const DEFAULT_CALL_TIMEOUT_MS = 10 * 60_000;

export interface KillGrace {
  /** SIGINT → SIGTERM. */
  termMs: number;
  /** SIGTERM → SIGKILL. */
  killMs: number;
}

export const DEFAULT_KILL_GRACE: KillGrace = { termMs: 3000, killMs: 5000 };

export interface ClaudeReply {
  content: string;
  /** The bare model asked for ('default', 'sonnet', …). */
  model: string;
  usage?: ClaudeUsage;
  finishReason: "stop" | "length";
}

export interface RunClaudeOptions {
  binaryPath: string;
  /** Bare: 'default', an alias or a full name. */
  model: string;
  /** The model's name for messages ('Sonnet', 'Claude Code default'). */
  modelName: string;
  req: ClaudeChatRequest;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Runs get `work/<id>` and `prompts/<id>.txt` under it. */
  workRoot: string;
  /** The server's environment (credentials are stripped here). */
  env: NodeJS.ProcessEnv;
  killGrace?: KillGrace;
  partialMessages?: boolean;
  now?: () => Date;
  /** Told about the child while it runs (the core stops them all on dispose and at exit). */
  track?(child: ChildProcess): () => void;
  /**
   * Told about the run's folder and prompt file from creation until they are removed, so a server that
   * exits mid-run can remove them synchronously (the prompt file holds the caller's system text).
   */
  trackFiles?(paths: string[]): () => void;
}

/** True while the process has neither exited nor been ended by a signal. */
export function isAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

/** Sends SIGINT, then SIGTERM and SIGKILL if the process is still there. Returns a canceller. */
export function stopChild(child: ChildProcess, grace: KillGrace = DEFAULT_KILL_GRACE): () => void {
  if (!isAlive(child)) return () => undefined;
  let t2: NodeJS.Timeout | undefined;
  child.kill("SIGINT");
  const t1 = setTimeout(() => {
    if (!isAlive(child)) return;
    child.kill("SIGTERM");
    t2 = setTimeout(() => {
      if (isAlive(child)) child.kill("SIGKILL");
    }, grace.killMs);
    t2.unref?.();
  }, grace.termMs);
  t1.unref?.();
  const cancel = (): void => {
    clearTimeout(t1);
    if (t2) clearTimeout(t2);
  };
  child.once("close", cancel);
  return cancel;
}

/** One call. Resolves the reply (no cost); throws PlanError or the abort reason. */
export async function runClaude(opts: RunClaudeOptions): Promise<ClaudeReply> {
  const { signal } = opts;
  if (signal?.aborted) throw signal.reason;
  const prompt = buildClaudePrompt(opts.req);

  const runId = randomUUID();
  const cwd = join(opts.workRoot, "work", runId);
  const promptDir = join(opts.workRoot, "prompts");
  const promptFile = join(promptDir, `${runId}.txt`);
  let args: string[];
  try {
    args = buildClaudeArgs({ model: opts.model, systemPromptFile: promptFile, partialMessages: opts.partialMessages });
  } catch {
    throw claudeError("model-not-in-plan", `${opts.model} isn't a model name Claude Code takes.`);
  }
  const untrackFiles = opts.trackFiles?.([cwd, promptFile]) ?? (() => undefined);
  const cleanup = async (): Promise<void> => {
    await Promise.all([rm(cwd, { recursive: true, force: true }), rm(promptFile, { force: true })]).catch(
      () => undefined,
    );
    untrackFiles();
  };
  try {
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    await mkdir(promptDir, { recursive: true, mode: 0o700 });
    await writeFile(promptFile, prompt.system, { encoding: "utf8", mode: 0o600 });
  } catch {
    await cleanup();
    throw claudeError("internal", MESSAGES.broken);
  }
  if (signal?.aborted) {
    await cleanup();
    throw signal.reason;
  }

  const grace = opts.killGrace ?? DEFAULT_KILL_GRACE;

  return new Promise<ClaudeReply>((resolve, reject) => {
    let settled = false;
    let stderr = "";
    let spawnFailure: PlanError | null = null;
    let untrack: () => void = () => undefined;
    let child: ChildProcess;
    let timer: NodeJS.Timeout | undefined;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const stopAnd = (fn: () => void): void => {
      finish(fn);
      stopChild(child, grace);
    };
    const onAbort = (): void => stopAnd(() => reject(signal?.reason));

    const onEvent = (event: ClaudeEvent): void => {
      if (event.kind !== "retry") return;
      if (FATAL_RETRY_CATEGORIES.has(event.category)) {
        const err = classifyFailure({
          errorCategory: event.category,
          httpStatus: event.httpStatus,
          modelName: opts.modelName,
          now: opts.now?.(),
        });
        stopAnd(() => reject(err));
        return;
      }
      try {
        opts.req.onProgress?.(retryLine(event.category));
      } catch {
        // a caller's progress hook never breaks the call
      }
    };
    const stream = new ClaudeStream((text) => {
      if (settled) return;
      opts.req.onDelta?.(text);
    }, onEvent);

    try {
      child = spawn(opts.binaryPath, args, {
        cwd,
        env: claudeEnv(opts.env, { binaryPath: opts.binaryPath, maxOutputTokens: opts.req.maxTokens }),
        stdio: ["pipe", "pipe", "pipe"],
        detached: false,
      });
    } catch (err) {
      void cleanup();
      const code = (err as NodeJS.ErrnoException)?.code;
      reject(
        code === "ENOENT" || code === "EACCES"
          ? claudeError("not-installed", MESSAGES.notInstalled)
          : claudeError("internal", MESSAGES.broken),
      );
      return;
    }
    untrack = opts.track?.(child) ?? untrack;

    timer = setTimeout(
      () => stopAnd(() => reject(claudeError("timeout", MESSAGES.timeout))),
      opts.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
    );
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => stream.push(chunk));
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 2048) stderr = (stderr + chunk).slice(0, 2048);
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(prompt.stdin);

    child.on("error", (err: NodeJS.ErrnoException) => {
      // The process could not start (or be signalled); 'close' may or may not follow.
      const failure =
        err.code === "ENOENT" || err.code === "EACCES"
          ? claudeError("not-installed", MESSAGES.notInstalled)
          : claudeError("internal", MESSAGES.broken);
      spawnFailure ??= failure;
      untrack();
      void cleanup().then(() => finish(() => reject(spawnFailure ?? failure)));
    });

    child.on("close", (code) => {
      stream.end();
      untrack();
      // The run's folder and prompt file are gone before the caller hears the outcome.
      void cleanup().then(() => settleClosed(code));
    });

    const settleClosed = (code: number | null): void => {
      if (settled) return;
      if (spawnFailure) {
        const failure = spawnFailure;
        finish(() => reject(failure));
        return;
      }
      const result = stream.result;
      if (result && !result.isError && result.subtype === "success") {
        const content = stream.replyText();
        if (!content.trim()) {
          finish(() => reject(claudeError("internal", MESSAGES.badReply)));
          return;
        }
        finish(() =>
          resolve({
            content,
            model: opts.model,
            ...(result.usage ? { usage: result.usage } : {}),
            finishReason: stream.finishReason(),
          }),
        );
        return;
      }
      if (!result && code === 0) {
        finish(() => reject(claudeError("internal", MESSAGES.badReply)));
        return;
      }
      const assistantError = stream.lastAssistant?.error ?? null;
      const text = result
        ? [result.text, ...result.errors].filter(Boolean).join("\n") || stream.lastAssistant?.text || ""
        : stream.lastAssistant?.text || "";
      const err = classifyFailure({
        errorCategory: assistantError ?? stream.lastRetry?.category ?? null,
        text,
        stderr,
        httpStatus: result?.httpStatus ?? stream.lastRetry?.httpStatus ?? null,
        modelName: opts.modelName,
        now: opts.now?.(),
      });
      finish(() => reject(err));
    };
  });
}
