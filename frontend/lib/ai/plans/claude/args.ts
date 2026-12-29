/**
 * "Use my Claude plan": the exact command line and environment RanknestAI runs the user's own,
 * unmodified `claude` with.
 *
 * Every flag was checked on 2026-09-26 against Anthropic's CLI reference
 * (code.claude.com/docs/en/cli-reference) and headless page (…/headless):
 *   -p                              print mode (non-interactive)
 *   --output-format stream-json     newline-delimited events ending in a `result` event
 *   --verbose                       required by print mode for stream-json output
 *   --input-format stream-json      the prompt as one JSONL user message on stdin (images as blocks)
 *   --include-partial-messages      `stream_event` text deltas (needs -p and stream-json output)
 *   --max-turns 1                   one answer, never an agent loop
 *   --model <alias|name>            only when the user chose one ('default' = Claude Code's own)
 *   --system-prompt-file <path>     OUR system text replaces Claude Code's (a temp file, deleted after)
 *   --disallowedTools *             "`*` removes every tool" (built-in and MCP) from the model's context
 *   --permission-mode dontAsk       anything not pre-approved is denied, never prompted
 *   --strict-mcp-config             only the MCP servers named by --mcp-config …
 *   --mcp-config {"mcpServers":{}}  … which are none
 *   --setting-sources project,local user settings (their hooks, plugins, env) are not loaded; the run's
 *                                   folder is empty, so project and local settings are empty too
 *   --no-session-persistence        the run is not saved to disk and cannot be resumed
 * Never `--bare` (it ignores the subscription login and wants ANTHROPIC_API_KEY) and never
 * `--dangerously-skip-permissions`; no positional prompt (it comes on stdin).
 *
 * The environment is the server's minus every credential-shaped variable (ANTHROPIC_*, Claude Code's
 * OAuth/provider switches, anything named *KEY*, *TOKEN*, *SECRET*, *PASSWORD*), minus RanknestAI's own
 * SEOFY_* variables and the markers of a Claude Code session the server itself may run inside
 * (CLAUDECODE, CLAUDE_CODE_ENTRYPOINT: a dev run started from a Claude Code terminal), so the call can
 * only use the user's own sign-in and nothing of the app's leaks into a third-party process.
 *
 * Server-only.
 */

import { delimiter, dirname } from "node:path";

/** Claude Code's own default model: `--model` is left out. */
export const PLAN_DEFAULT_MODEL = "default";

/** Every flag this module may pass, with whether it takes a value. The fake claude checks the same set. */
export const CLAUDE_FLAGS: Readonly<Record<string, "bool" | "value" | "values">> = {
  "-p": "bool",
  "--output-format": "value",
  "--verbose": "bool",
  "--input-format": "value",
  "--include-partial-messages": "bool",
  "--max-turns": "value",
  "--model": "value",
  "--system-prompt-file": "value",
  "--disallowedTools": "values",
  "--permission-mode": "value",
  "--strict-mcp-config": "bool",
  "--mcp-config": "values",
  "--setting-sources": "value",
  "--no-session-persistence": "bool",
};

/** Flags RanknestAI never passes, whatever else changes. */
export const FORBIDDEN_FLAGS: readonly string[] = [
  "--bare",
  "--dangerously-skip-permissions",
  "--allow-dangerously-skip-permissions",
  "--permission-prompt-tool",
  "--add-dir",
  "--resume",
  "--continue",
];

/** A model Claude Code's `--model` takes: an alias or a full name, never something flag-shaped. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@[\]-]{0,99}$/;

export function isClaudeModelArg(model: string): boolean {
  return MODEL.test(model);
}

export interface ClaudeArgsOptions {
  /** Bare model: 'default' (no --model), an alias ('sonnet') or a full name. */
  model: string;
  systemPromptFile: string;
  /** Ask for text deltas (`stream_event`); on by default. */
  partialMessages?: boolean;
}

export function buildClaudeArgs(opts: ClaudeArgsOptions): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json"];
  if (opts.partialMessages !== false) args.push("--include-partial-messages");
  args.push("--max-turns", "1");
  const model = opts.model.trim();
  if (model && model !== PLAN_DEFAULT_MODEL) {
    if (!isClaudeModelArg(model)) throw new Error(`Invalid Claude Code model name: ${model}`);
    args.push("--model", model);
  }
  args.push(
    "--system-prompt-file",
    opts.systemPromptFile,
    "--disallowedTools",
    "*",
    "--permission-mode",
    "dontAsk",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--setting-sources",
    "project,local",
    "--no-session-persistence",
  );
  return args;
}

/** The check run's model and prompt (used only when `claude auth status` is not available). */
export const CHECK_MODEL = "haiku";
export const CHECK_PROMPT = "Reply with the word OK.";

/* ───────────── environment ───────────── */

/** Variables that would make Claude Code use something other than the user's own sign-in. */
const AUTH_OR_PROVIDER = new Set([
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_SCOPES",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
  "CLAUDE_CODE_CLIENT_KEY",
  "CLAUDE_CODE_CLIENT_KEY_PASSPHRASE",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "CLAUDE_CODE_SIMPLE",
  "AWS_BEARER_TOKEN_BEDROCK",
  // Electron / Node internals that must not leak into another program
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ATTACH_CONSOLE",
  "NODE_OPTIONS",
  "NODE_CHANNEL_FD",
  // The markers of a Claude Code session this server may itself run inside (a dev run)
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
]);

const CREDENTIAL_NAME =
  /(^|_)(API_?KEY|KEY|KEYS|TOKEN|TOKENS|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|AUTH)($|_)/i;

/** True when `name` must not reach Claude Code's environment. */
export function isStrippedEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    upper.startsWith("ANTHROPIC_") ||
    AUTH_OR_PROVIDER.has(upper) ||
    upper.startsWith("ELECTRON_") ||
    upper.startsWith("SEOFY_") ||
    CREDENTIAL_NAME.test(upper)
  );
}

export interface ClaudeEnvOptions {
  /** The detected binary: its folder goes first on PATH (a node-installed `claude` finds its node). */
  binaryPath: string;
  /** `CLAUDE_CODE_MAX_OUTPUT_TOKENS` (documented in code.claude.com/docs/en/env-vars). */
  maxOutputTokens?: number;
}

/** The environment a run gets: the server's minus credentials, with the binary's folder on PATH. */
export function claudeEnv(base: NodeJS.ProcessEnv, opts: ClaudeEnvOptions): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || isStrippedEnvName(name)) continue;
    env[name] = value;
  }
  const binDir = dirname(opts.binaryPath);
  const path = (env.PATH ?? "").split(delimiter).filter(Boolean);
  env.PATH = [binDir, ...path.filter((p) => p !== binDir)].join(delimiter);
  if (opts.maxOutputTokens !== undefined && opts.maxOutputTokens > 0)
    env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(Math.floor(opts.maxOutputTokens));
  return env as NodeJS.ProcessEnv;
}
