/**
 * "Where AI runs": the pure half of Settings → API keys & models and of the words every AI surface
 * uses once text runs on a plan. No React, no fetch — tested without a DOM.
 *
 * RanknestAI's four sources:
 *
 *   openrouter  "OpenRouter key"   pay per request, AI_MODEL is an OpenRouter id
 *   openai      "OpenAI key"       pay per request, AI_MODEL is an OpenAI id
 *   chatgpt     "My ChatGPT plan"  the user signs in on OpenAI's own page; AI_MODEL is the
 *                                  plan's bare model id or "default"
 *   claude      "My Claude plan"   the user's own Claude Code on this Mac; AI_MODEL is an
 *                                  alias (sonnet, opus, haiku) or "default"
 *
 * Never a product logo, and never Anthropic's or Claude Code's name as the feature's name ("My
 * Claude plan"; "runs Claude Code" only in prose). Client-safe: type imports only from lib/ai.
 */

import type { ChatGptPlanStatus, ClaudePlanStatus, PlanModel, PlanSourceId } from "@/lib/ai/plans/types";
import type { AiSourceId, PlansOverview } from "../api";

/* ───────────────────────────── sources ───────────────────────────── */

export const AI_SOURCES: readonly AiSourceId[] = ["openrouter", "openai", "chatgpt", "claude"];

export const SOURCE_LABELS: Readonly<Record<AiSourceId, { option: string; billing: string; short: string }>> = {
  openrouter: { option: "OpenRouter key", billing: "your OpenRouter key", short: "OpenRouter" },
  openai: { option: "OpenAI key", billing: "your OpenAI key", short: "OpenAI" },
  chatgpt: { option: "My ChatGPT plan", billing: "your ChatGPT plan", short: "ChatGPT plan" },
  claude: { option: "My Claude plan", billing: "your Claude plan", short: "Claude plan" },
};

/** The env var each key source needs before its catalogue can be listed. */
export const KEY_ENV: Readonly<Record<"openrouter" | "openai", string>> = {
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
};

/** The model a plan uses when the user left the choice to the plan. */
export const PLAN_DEFAULT_MODEL = "default";

/** Anthropic's own install page for Claude Code (linked, never bundled). */
export const CLAUDE_INSTALL_URL = "https://code.claude.com/docs/en/setup";

export const CLAUDE_MODEL_ALIASES: readonly { id: string; name: string }[] = [
  { id: "sonnet", name: "Sonnet" },
  { id: "opus", name: "Opus" },
  { id: "haiku", name: "Haiku" },
];

export function isPlanSource(x: unknown): x is PlanSourceId {
  return x === "chatgpt" || x === "claude";
}

export function isKeySource(x: unknown): x is "openrouter" | "openai" {
  return x === "openrouter" || x === "openai";
}

/** AI_PROVIDER as the server reads it: anything unknown is OpenRouter. */
export function normaliseSource(x: unknown): AiSourceId {
  return x === "openai" || x === "chatgpt" || x === "claude" ? x : "openrouter";
}

/* ───────────────────────────── readiness ───────────────────────────── */

/**
 * Whether a plan can take a call now, as the server's readiness() sees it: a ChatGPT sign-in, or
 * a Claude Code that was found (the first real call reveals a sign-out).
 */
export function planReady(source: PlanSourceId, status: PlansOverview | null): boolean {
  if (!status) return false;
  if (source === "chatgpt") return status.chatgpt.state === "signed-in";
  return status.claude.state === "installed" || status.claude.state === "ready";
}

/**
 * Why the active PLAN cannot take a call, in plain words, or null when it can (or when a key
 * source is active: those surfaces keep their own messages). Null while the status is unknown.
 */
export function planBlockedMessage(source: AiSourceId, status: PlansOverview | null): string | null {
  if (!isPlanSource(source) || !status) return null;
  if (source === "chatgpt") {
    const s = status.chatgpt;
    if (s.state === "signed-in") return null;
    if (s.state === "signing-in")
      return "AI is set to your ChatGPT plan and the sign-in isn't finished yet. Finish it in Settings → API keys & models.";
    return "AI is set to your ChatGPT plan, but you're not signed in. Sign in in Settings → API keys & models.";
  }
  const c = status.claude;
  switch (c.state) {
    case "installed":
    case "ready":
      return null;
    case "not-installed":
      return "AI is set to your Claude plan, but Claude Code isn't installed on this Mac. Install it, then look again in Settings → API keys & models.";
    case "not-signed-in":
      return "AI is set to your Claude plan, but Claude Code isn't signed in. Open Terminal to sign in from Settings → API keys & models.";
    case "unsupported-platform":
      return "AI is set to your Claude plan, which runs on macOS only. Choose another source in Settings → API keys & models.";
    default:
      return c.message
        ? `Your Claude plan needs a look: ${c.message}`
        : "Your Claude plan needs a look in Settings → API keys & models.";
  }
}

/* ───────────────────────────── badges ───────────────────────────── */

export type BadgeTone = "success" | "neutral" | "outline" | "danger";

export interface SourceBadge {
  label: string;
  tone: BadgeTone;
}

export function sourceBadge(
  source: AiSourceId,
  status: PlansOverview | null,
  present: Record<string, boolean>,
): SourceBadge {
  if (isKeySource(source))
    return present[KEY_ENV[source]] ? { label: "Key saved", tone: "success" } : { label: "No key", tone: "outline" };
  if (!status) return { label: "Checking…", tone: "neutral" };
  if (source === "chatgpt") {
    const state = status.chatgpt.state;
    if (state === "signed-in") return { label: "Signed in", tone: "success" };
    if (state === "signing-in") return { label: "Signing in…", tone: "neutral" };
    if (state === "error") return { label: "Needs a look", tone: "danger" };
    return { label: "Signed out", tone: "outline" };
  }
  return CLAUDE_BADGES[status.claude.state] ?? { label: "Needs a look", tone: "danger" };
}

const CLAUDE_BADGES: Readonly<Record<ClaudePlanStatus["state"], SourceBadge>> = {
  "unsupported-platform": { label: "macOS only", tone: "outline" },
  "not-installed": { label: "Not installed", tone: "outline" },
  installed: { label: "Installed", tone: "neutral" },
  "not-signed-in": { label: "Not signed in", tone: "danger" },
  ready: { label: "Ready", tone: "success" },
  error: { label: "Needs a look", tone: "danger" },
};

/* ───────────────────────────── ChatGPT plan ───────────────────────────── */

export type ChatGptView =
  | { kind: "signed-out"; error: string | null; portBusy: boolean }
  /** The browser sign-in waits on OpenAI's page ('' url: the server did not say, so no Copy link). */
  | { kind: "browser"; url: string }
  | { kind: "device"; userCode: string; url: string; expiresAt: string | null }
  | { kind: "signed-in"; account: string; note: string | null; error: string | null };

const PORT_BUSY = /port|1455|1457|already in use|in use by/i;

/** Which face the ChatGPT card shows. `localError` is the last button's own failure, if any. */
export function chatGptView(
  status: ChatGptPlanStatus,
  localError: { message: string; code?: string } | null = null,
): ChatGptView {
  if (status.state === "signed-in")
    return {
      kind: "signed-in",
      account: accountLine(status.email, status.plan),
      // The server says so when the sign-in is kept in memory only (no key to encrypt it with).
      note: status.message?.trim() || null,
      error: localError?.message ?? null,
    };
  if (status.state === "signing-in") {
    const pending = status.pending;
    if (pending?.method === "device" && pending.userCode)
      return { kind: "device", userCode: pending.userCode, url: pending.url || "", expiresAt: pending.expiresAt ?? null };
    return { kind: "browser", url: pending?.url || "" };
  }
  const error = localError?.message ?? (status.message?.trim() || null);
  return {
    kind: "signed-out",
    error,
    portBusy: localError?.code === "port-busy" || (!!error && PORT_BUSY.test(error)),
  };
}

/** 'plus' → 'Plus', 'chatgpt_team' → 'Chatgpt Team'. */
export function planTypeLabel(plan: string | null | undefined): string | null {
  const value = String(plan ?? "").trim();
  if (!value) return null;
  return value
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** "Signed in as ada@example.com · Plus" (from the ID token's claims; never a token). */
export function accountLine(email: string | null | undefined, plan: string | null | undefined): string {
  const who = email?.trim() ? `Signed in as ${email.trim()}` : "Signed in";
  const label = planTypeLabel(plan);
  return label ? `${who} · ${label}` : who;
}

/** "Code expires in 14:32", "Code expired", or null when OpenAI gave no expiry. */
export function codeCountdown(expiresAt: string | null | undefined, now: Date): string | null {
  if (!expiresAt) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  const left = Math.floor((at - now.getTime()) / 1000);
  if (left <= 0) return "Code expired";
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `Code expires in ${m}:${String(s).padStart(2, "0")}`;
}

/** "ABCD-EFGH" read out one character at a time ("A B C D, E F G H") for screen readers. */
export function spokenCode(code: string): string {
  return code
    .split("-")
    .map((part) => part.split("").join(" "))
    .join(", ");
}

/* ───────────────────────────── Claude plan ───────────────────────────── */

export interface ClaudeView {
  state: ClaudePlanStatus["state"];
  /** "Claude Code 2.1.283 · ~/.local/bin/claude" (null until it was found). */
  detail: string | null;
  /** What is wrong or what to do, first in the card (null when there is nothing to say). */
  message: string | null;
  /** The message is a failure (red), not guidance. */
  messageIsError: boolean;
  showInstall: boolean;
  showLookAgain: boolean;
  showTerminal: boolean;
  showCheck: boolean;
  /** Terminal is the primary action (not signed in). */
  terminalPrimary: boolean;
  showModel: boolean;
}

/** '2.1.283 (Claude Code)' → 'Claude Code 2.1.283'. */
export function claudeVersionLabel(version: string | null | undefined): string {
  const bare = String(version ?? "")
    .replace(/\(?\s*claude code\s*\)?/i, "")
    .trim();
  return bare ? `Claude Code ${bare}` : "Claude Code";
}

export function claudeView(status: ClaudePlanStatus, localError: string | null = null): ClaudeView {
  const state = status.state;
  const found = state === "installed" || state === "ready" || state === "not-signed-in" || (state === "error" && !!status.path);
  const detail = found ? [claudeVersionLabel(status.version), status.path].filter(Boolean).join(" · ") : null;
  const base: ClaudeView = {
    state,
    detail,
    message: localError ?? (status.message?.trim() || null),
    messageIsError: !!localError,
    showInstall: false,
    showLookAgain: false,
    showTerminal: false,
    showCheck: false,
    terminalPrimary: false,
    showModel: found,
  };
  switch (state) {
    case "unsupported-platform":
      return {
        ...base,
        message: localError ?? "My Claude plan runs Claude Code on a Mac, so it isn't available on this computer.",
        showModel: false,
      };
    case "not-installed":
      return {
        ...base,
        message:
          localError ?? (status.message?.trim() || "Claude Code isn't installed on this Mac. Install it, then look again."),
        showInstall: true,
        showLookAgain: true,
      };
    case "installed":
      return { ...base, showTerminal: true, showCheck: true };
    case "not-signed-in":
      return {
        ...base,
        message:
          localError ??
          (status.message?.trim() ||
            "Claude Code isn't signed in. Open Terminal to sign in on Anthropic's page, then check again."),
        showTerminal: true,
        showCheck: true,
        terminalPrimary: true,
      };
    case "ready":
      return { ...base, showCheck: true };
    case "error":
    default:
      return {
        ...base,
        messageIsError: true,
        message: base.message ?? "Claude Code needs a look. Check it again, or look for it again.",
        showTerminal: !!status.path,
        showCheck: !!status.path,
        showInstall: !status.path,
        showLookAgain: !status.path,
      };
  }
}

/* ───────────────────────────── models ───────────────────────────── */

export interface ModelOption {
  value: string;
  label: string;
}

/** Built-in entries (not read from the plan) and a saved model that isn't listed any more. */
function planOptions(
  source: PlanSourceId,
  models: readonly PlanModel[] | null,
  current: string,
): { options: ModelOption[]; builtIn: boolean } {
  const list = (models ?? []).filter((m) => m.id !== PLAN_DEFAULT_MODEL);
  const fallback = source === "chatgpt" ? (list.find((m) => m.isDefault) ?? list[0]) : undefined;
  const options: ModelOption[] = [
    {
      value: PLAN_DEFAULT_MODEL,
      label:
        source === "claude"
          ? "Default (Claude Code picks)"
          : fallback
            ? `Plan default (now ${fallback.name})`
            : "Plan default",
    },
  ];
  const entries: { id: string; name: string; live: boolean }[] = list.length
    ? list.map((m) => ({ id: m.id, name: m.name, live: m.live }))
    : source === "claude"
      ? CLAUDE_MODEL_ALIASES.map((a) => ({ id: a.id, name: a.name, live: true }))
      : [];
  for (const m of entries) options.push({ value: m.id, label: m.live ? m.name : `${m.name} · built-in` });
  if (current && !options.some((o) => o.value === current))
    options.splice(1, 0, { value: current, label: `${current} (not in the list right now)` });
  return { options, builtIn: list.length > 0 && list.every((m) => !m.live) };
}

export function planModelOptions(source: PlanSourceId, models: readonly PlanModel[] | null, current: string) {
  return planOptions(source, models, current);
}

/**
 * The plan model a picker should show for AI_MODEL: an id of this plan (listed, the default, or a
 * Claude alias), else the plan's default — a saved id from another source is never sent to a plan
 * (the active source wins).
 */
export function planModelFor(source: PlanSourceId, saved: string, models: readonly { id: string }[] | null): string {
  const id = saved.trim();
  if (!id || id === PLAN_DEFAULT_MODEL) return PLAN_DEFAULT_MODEL;
  if (models?.some((m) => m.id === id)) return id;
  if (source === "claude" && (CLAUDE_MODEL_ALIASES.some((a) => a.id === id) || /^claude-[a-z0-9.-]+$/i.test(id)))
    return id;
  // No list yet: keep a plan-shaped id (no provider prefix) rather than drop the user's pick.
  if (!models?.length && source === "chatgpt" && !id.includes("/") && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,99}$/.test(id))
    return id;
  return PLAN_DEFAULT_MODEL;
}

/** The chat picker's rows for a plan: the plan's own default first, then its models. */
export function planChatModels(
  source: PlanSourceId,
  models: readonly PlanModel[],
): { id: string; name: string; reasoning?: boolean }[] {
  const list = models.filter((m) => m.id !== PLAN_DEFAULT_MODEL);
  const fallback = source === "chatgpt" ? (list.find((m) => m.isDefault) ?? list[0]) : undefined;
  const rows: { id: string; name: string; reasoning?: boolean }[] = [
    { id: PLAN_DEFAULT_MODEL, name: fallback ? `Plan default (${fallback.name})` : "Plan default" },
  ];
  const entries = list.length
    ? list
    : source === "claude"
      ? CLAUDE_MODEL_ALIASES.map((a) => ({ id: a.id, name: a.name }))
      : [];
  for (const m of entries) rows.push({ id: m.id, name: m.name });
  return rows;
}

/**
 * The model a chat sends, from the user's remembered pick, Settings' AI_MODEL and the active
 * source's list. A remembered pick from another source (an OpenRouter id while the ChatGPT plan
 * is active, or "sonnet" under the OpenAI key) is not used: Settings' model is, then the list's
 * first. With no list (no key yet, the list failed) a key source keeps the old behaviour.
 */
export function chooseChatModel(input: {
  source: AiSourceId;
  stored: string | null;
  envModel: string;
  list: readonly { id: string }[];
}): string {
  const { source, list } = input;
  const stored = input.stored?.trim() || "";
  const envModel = input.envModel.trim();
  const listed = (id: string) => !!id && list.some((m) => m.id === id);
  if (isPlanSource(source)) {
    if (listed(stored)) return stored;
    // Settings' model when the plan lists it (or, with no list read yet, when it is shaped like
    // this plan's ids); else the plan's own default.
    const read = list.some((m) => m.id !== PLAN_DEFAULT_MODEL) ? list : null;
    return planModelFor(source, envModel, read);
  }
  // No list (no key yet, or it failed): nothing to check against, so only an id that is clearly
  // a plan's is dropped.
  if (!list.length) return (stored && !looksLikePlanModel(stored) ? stored : "") || envModel;
  if (listed(stored)) return stored;
  if (listed(envModel)) return envModel;
  // Settings' model is kept even when the catalogue no longer lists it (the server says why).
  if (envModel && !looksLikePlanModel(envModel)) return envModel;
  return list[0]?.id ?? "";
}

/** "default", a Claude alias: ids that only mean something to a plan. */
export function looksLikePlanModel(id: string): boolean {
  const v = id.trim().toLowerCase();
  return v === PLAN_DEFAULT_MODEL || CLAUDE_MODEL_ALIASES.some((a) => a.id === v);
}

/* ───────────────────────────── remembered models per source ───────────────────────────── */

/**
 * AI_MODEL is one value, so switching from OpenRouter to a plan and back would lose the
 * OpenRouter model. The chooser remembers each source's last model on this computer (a per-viewer
 * convenience in localStorage; it never carries a secret and is never needed for AI to work).
 */
export const SOURCE_MODELS_KEY = "seofy.ai.sourceModels";

export function readSourceModels(): Partial<Record<AiSourceId, string>> {
  try {
    const raw = window.localStorage.getItem(SOURCE_MODELS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<Record<AiSourceId, string>> = {};
    for (const s of AI_SOURCES) {
      const v = (parsed as Record<string, unknown>)[s];
      if (typeof v === "string" && v.trim()) out[s] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberSourceModel(source: AiSourceId, model: string): void {
  if (!model.trim()) return;
  try {
    const next = { ...readSourceModels(), [source]: model.trim() };
    window.localStorage.setItem(SOURCE_MODELS_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: switching back just asks for a model again */
  }
}

/**
 * What to write when the user chooses a source: a plan always has a model ("default" at
 * worst); a key source only when its last model is known — otherwise the card asks for one.
 */
export function modelForSwitch(
  source: AiSourceId,
  remembered: Partial<Record<AiSourceId, string>>,
): string | null {
  const last = remembered[source]?.trim() || "";
  if (isPlanSource(source)) return last && !last.includes("/") ? last : PLAN_DEFAULT_MODEL;
  return last && !looksLikePlanModel(last) ? last : null;
}

/* ───────────────────────────── chat ───────────────────────────── */

/**
 * The one plain line AI chat shows on the Claude plan. Chat runs on the server with tools on every
 * source; the Claude plan has no native tool calls, so the run asks for one tool per reply (the
 * text protocol in lib/ai/agent/textProtocol.ts) and a lookup takes a few more rounds. Worded as
 * the run's own note (TEXT_PROTOCOL_NOTE in lib/ai/agent/loop.ts), so the two never disagree.
 */
export const CLAUDE_CHAT_LINE =
  "On your Claude plan, tools run one at a time, so answers that look things up take a little longer.";

/**
 * Why a chat's tool control (Tools, Web search) is off. No AI source turns tools off any more, so
 * this only shows in a chat that is given none — it names no plan.
 */
export const NO_TOOLS_TITLE = "Not available in this chat";
