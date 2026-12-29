# fake-claude

A stand-in for the user's `claude` binary, so no automated test ever runs the real Claude Code
or touches a real Claude account. It is not Claude Code and contains none of its code: it speaks only the
documented command line and stream-json shapes (code.claude.com/docs/en/cli-reference, …/headless, the
Agent SDK message types).

`claude` is a Node script (`#!/usr/bin/env node`, mode 0755). Copy it into a scratch folder and point
`SEOFY_CLAUDE_PATH` at the copy (an e2e must never let auto-detection run: it would find the owner's real
`claude`). `node` must be on the PATH the server passes (the adapter keeps the server's PATH and puts the
binary's folder first). The unit tests do this with `makeFakeMac()` in `../testSupport.ts`.

## What it checks

- `--version` prints `9.9.9 (Claude Code)`.
- `--help` prints a short help whose `--model` line names the aliases in
  `RANKNEST_FAKE_CLAUDE_HELP_ALIASES` (default `opus,sonnet`).
- `auth status --json` answers `{"loggedIn": …}` (exit 0 signed in, 1 signed out) when
  `RANKNEST_FAKE_CLAUDE_LOGIN` (or the content of the file `RANKNEST_FAKE_CLAUDE_LOGIN_FILE` names, read on
  every run) is `signed-in` or `signed-out`; unset, it fails with
  `error: unknown option '--json'`, like a Claude Code that predates the command.
- Print mode only (`-p`). Every flag must be one RanknestAI passes (`CLAUDE_FLAGS` in `../../args.ts`);
  anything else exits 1 with `error: unknown option '<flag>'`. `--bare` and `--dangerously-skip-permissions`
  exit 2.
- No credential in its environment (`ANTHROPIC_*`, `CLAUDE_CODE_OAUTH*`, `CLAUDE_CODE_USE_*`,
  `AWS_BEARER_TOKEN_BEDROCK`), and nothing of RanknestAI's or of a host Claude Code session (`SEOFY_*`,
  `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`): exit 3.
- stream-json in and out, `--verbose`, `--disallowedTools *`, `--permission-mode dontAsk`,
  `--max-turns 1`, no positional prompt, an empty working folder, a readable system prompt file: exit 5.
- One stream-json user message on stdin, image blocks base64.

## Modes

`RANKNEST_FAKE_CLAUDE_MODE` (or the content of the file `RANKNEST_FAKE_CLAUDE_MODE_FILE` names, read on
every run, so a test can switch modes while the server runs):

- `ready` (default): answers. `Reply with the word OK.` gets `OK`; a schema named in the system text gets
  a small JSON object; anything else gets `fake claude (<model>): <last text>`.
  `RANKNEST_FAKE_CLAUDE_REPLY` overrides the text. With `RANKNEST_FAKE_CLAUDE_UPSTREAM` (an
  OpenAI-compatible mock base URL) the reply comes from that mock's `/chat/completions`, asked with the
  schema name.
- `signed-out`: `Not logged in · Please run /login`, assistant `error: authentication_failed`, exit 1.
- `auth-retry`: a `system/api_retry` `authentication_failed` event, then waits (the adapter must stop the
  run at once).
- `rate-limit`: an `api_retry` `rate_limit` event, then the older limit text with its epoch after a pipe
  (`RANKNEST_FAKE_CLAUDE_RESET_EPOCH`, default now + 2 h), exit 1.
- `model-not-found`, `overloaded`: the matching assistant error and result, exit 1.
- `slow`: waits `RANKNEST_FAKE_CLAUDE_DELAY_MS` (default 30 s) before answering; SIGINT exits 130.
- `stubborn`: like `slow` but ignores SIGINT and SIGTERM (only SIGKILL stops it).
- `unknown-flag`: plays an old Claude Code without `--include-partial-messages`.
- `max-tokens`: half the reply with `stop_reason: max_tokens`.
- `garbage`: one non-JSON line, exit 0.

The result always carries `total_cost_usd: 0.0123`, a notional price RanknestAI must ignore.

## Log

`RANKNEST_FAKE_CLAUDE_LOG`: one JSON line per `-p` run with its pid, `argv`, the environment variable
NAMES (never values), the mode and the working folder; then one line with what it received (model,
schema name, image count, whether earlier turns were flattened, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`); and a
line per signal in `slow`/`stubborn`. `--version`, `--help` and `auth status` are not logged, so an empty
log proves no model request was made.
