/**
 * "Use my Claude plan": the models the picker offers: Claude Code's own default
 * (`--model` left out), its aliases Sonnet, Opus and Haiku, and the user's own model name when it is
 * none of those. Nothing is fetched: Claude Code has no model-list command.
 *
 * "Live" addition: the installed Claude Code's `--help` names the aliases it takes in its `--model` line
 * (2.1.283: "'fable', 'opus', or 'sonnet'"). An alias named there that the built-in list lacks is added,
 * so a new family shows up without a RanknestAI release. `--help` is free (no model request) and is
 * asked once per binary and version.
 *
 * Server-only.
 */

import { spawn } from "node:child_process";
import type { PlanModel } from "../types";
import { claudeEnv, isClaudeModelArg, PLAN_DEFAULT_MODEL } from "./args";

export const CLAUDE_MODEL_ALIASES: readonly { id: string; name: string }[] = [
  { id: "sonnet", name: "Sonnet" },
  { id: "opus", name: "Opus" },
  { id: "haiku", name: "Haiku" },
];

/** What budgets are sized with (never shown as facts). */
export const CLAUDE_CONTEXT_LENGTH = 200_000;
export const CLAUDE_MAX_COMPLETION_TOKENS = 32_000;

const DEFAULT_NAME = "Claude Code default";

function titleCase(alias: string): string {
  return alias.charAt(0).toUpperCase() + alias.slice(1);
}

/** A model's name for messages: 'Claude Code default', 'Sonnet', or the name as given. */
export function claudeModelName(model: string, helpAliases: readonly string[] = []): string {
  const m = (model ?? "").trim();
  if (!m || m === PLAN_DEFAULT_MODEL) return DEFAULT_NAME;
  const alias = CLAUDE_MODEL_ALIASES.find((a) => a.id === m.toLowerCase());
  if (alias) return alias.name;
  if (helpAliases.includes(m.toLowerCase())) return titleCase(m.toLowerCase());
  return m;
}

/** Claude Code's default, its aliases, aliases its help names, and the user's own model name. */
export function claudeModelOptions(customModel: string, helpAliases: readonly string[] = []): PlanModel[] {
  const option = (id: string, name: string, extra: Partial<PlanModel> = {}): PlanModel => ({
    id,
    name,
    contextLength: CLAUDE_CONTEXT_LENGTH,
    live: true,
    ...extra,
  });
  const list: PlanModel[] = [
    option(PLAN_DEFAULT_MODEL, DEFAULT_NAME, { isDefault: true }),
    ...CLAUDE_MODEL_ALIASES.map((a) => option(a.id, a.name)),
  ];
  for (const alias of helpAliases)
    if (!list.some((o) => o.id === alias)) list.push(option(alias, titleCase(alias)));
  const custom = (customModel ?? "").trim();
  if (
    custom &&
    custom !== PLAN_DEFAULT_MODEL &&
    isClaudeModelArg(custom) &&
    !list.some((o) => o.id.toLowerCase() === custom.toLowerCase())
  )
    list.push(option(custom, custom));
  return list;
}

/** The lower-case aliases quoted in `--help`'s `--model` description. Pure. */
export function parseHelpAliases(help: string): string[] {
  const lines = help.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*--model\s+</.test(l));
  if (start < 0) return [];
  const block = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    // The description wraps onto lines that are indented and do not start a new option or section.
    if (!/^\s{8,}\S/.test(lines[i]) || /^\s*-/.test(lines[i])) break;
    block.push(lines[i]);
  }
  const out: string[] = [];
  for (const m of block.join(" ").matchAll(/'([a-z]{2,20})'/g))
    if (m[1] !== PLAN_DEFAULT_MODEL && !out.includes(m[1])) out.push(m[1]);
  return out;
}

/** `<path> --help`'s model aliases ([] on any failure). Never throws, never sends a model request. */
export function claudeHelpAliases(
  path: string,
  opts: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs?: number },
): Promise<string[]> {
  return new Promise((resolveResult) => {
    let out = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (value: string[]): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveResult(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(path, ["--help"], {
        cwd: opts.cwd,
        env: claudeEnv(opts.env, { binaryPath: path }),
        stdio: ["ignore", "pipe", "ignore"],
        detached: false,
      });
    } catch {
      resolveResult([]);
      return;
    }
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      done([]);
    }, opts.timeoutMs ?? 10_000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => {
      if (out.length < 256 * 1024) out += c;
    });
    child.on("error", () => done([]));
    child.on("close", (code) => done(code === 0 ? parseHelpAliases(out) : []));
  });
}
