/**
 * "Use my ChatGPT plan" / "Use my Claude plan" — the shared contract.
 *
 * Everything runs in the Next server. Two plan sources sit behind
 * lib/ai/provider.ts next to the two API-key sources (OpenRouter, OpenAI):
 *
 *   chatgpt  the user signs in on OpenAI's own page (browser + loopback, or a short device code),
 *            the same way Codex CLI does; calls go to the Codex backend and
 *            count against the user's ChatGPT plan. Function tools are supported (AI chat).
 *   claude   the user's own, unmodified Claude Code (`claude` on this computer) runs headless with every
 *            tool turned off; they sign in on Anthropic's own screen in Terminal. We never read or
 *            store their Claude login. No function tools, macOS only.
 *
 * Every caller keeps using provider.ts: `complete()` returns plain text, `streamChat()` returns an
 * OpenAI chat-completions SSE stream. Each plan adapter produces exactly those shapes, so the chat
 * route, Flow writer and the 24 one-shot helpers need no plan-specific code beyond capability checks.
 *
 * Both are optional, and each provider's own terms decide whether a plan may be used this way (README,
 * "Using a plan instead of a key"). No Claude / Claude Code / Anthropic / OpenAI logos, and no feature
 * named after Claude Code or Anthropic.
 *
 * Server-only.
 */

import type { ChatMessage } from "../provider";
import type { ToolSpec } from "../tools/types";

/** The two plan sources. provider.ts's AiProvider becomes "openrouter" | "openai" | PlanSourceId. */
export type PlanSourceId = "chatgpt" | "claude";

export const PLAN_SOURCE_LABELS: Record<PlanSourceId, string> = {
  chatgpt: "My ChatGPT plan",
  claude: "My Claude plan",
};

/** What a source can do; callers degrade instead of failing. */
export interface PlanCapabilities {
  /** Function tools in streamChat (AI chat's 27 tools). chatgpt: true · claude: false. */
  tools: boolean;
  /** Images in messages (data: URLs only). */
  vision: boolean;
  /** Streaming arrives in real deltas (chatgpt) or in larger pieces (claude). */
  realStreaming: boolean;
  /** Runs at most this many calls at once (claude: 2, queued in order). null = no limit. */
  maxConcurrent: number | null;
}

export const PLAN_CAPABILITIES: Record<PlanSourceId, PlanCapabilities> = {
  chatgpt: { tools: true, vision: true, realStreaming: true, maxConcurrent: null },
  claude: { tools: false, vision: true, realStreaming: false, maxConcurrent: 2 },
};

/** Machine-readable failure codes; the UI switches on these, `message` is plain words. */
export type PlanErrorCode =
  | "not-signed-in"
  | "signed-out-by-provider"
  | "not-installed"
  | "update-required"
  | "plan-limit"
  | "model-not-in-plan"
  | "too-long"
  | "unsupported-input"
  | "busy"
  | "network"
  | "port-busy"
  | "timeout"
  | "canceled"
  | "unsupported-platform"
  | "internal";

export class PlanError extends Error {
  readonly code: PlanErrorCode;
  readonly source: PlanSourceId;
  /** ISO time the plan limit resets, when the provider said (code "plan-limit"). */
  readonly resetsAt: string | null;
  readonly httpStatus: number | undefined;
  constructor(
    source: PlanSourceId,
    code: PlanErrorCode,
    message: string,
    extra: { resetsAt?: string | null; httpStatus?: number } = {},
  ) {
    super(message);
    this.name = "PlanError";
    this.source = source;
    this.code = code;
    this.resetsAt = extra.resetsAt ?? null;
    this.httpStatus = extra.httpStatus;
  }
}

export function isPlanError(err: unknown): err is PlanError {
  return err instanceof PlanError || (err as { name?: string } | null)?.name === "PlanError";
}

/** One model a plan offers. `live: false` = from the built-in fallback list ("may not be on your plan"). */
export interface PlanModel {
  id: string;
  name: string;
  contextLength?: number;
  isDefault?: boolean;
  live: boolean;
}

/** One call, in the shapes provider.ts callers already build. */
export interface PlanRequest {
  messages: ChatMessage[];
  /** BARE model id of this source ("gpt-5.6", "sonnet") or "default". */
  model: string;
  maxTokens?: number;
  /** Ignored by plans (Codex rejects temperature; claude -p has none). */
  temperature?: number;
  /** streamChat only, chatgpt only. A claude call with tools throws "unsupported-input". */
  tools?: ToolSpec[];
  toolChoice?: "auto" | "none" | { type: "function"; function: { name: string } };
  signal?: AbortSignal;
}

/**
 * A plan source behind provider.ts. Implementations: lib/ai/plans/chatgpt/provider.ts
 * (`chatgptPlan`) and lib/ai/plans/claude/provider.ts (`claudePlan`).
 */
export interface PlanProvider {
  readonly id: PlanSourceId;
  readonly capabilities: PlanCapabilities;
  /** Cheap, never throws, never sends a model request. */
  readiness(): Promise<{ ready: true } | { ready: false; code: PlanErrorCode; message: string }>;
  models(opts?: { refresh?: boolean }): Promise<PlanModel[]>;
  /** One-shot: the reply text. Throws PlanError. */
  complete(req: PlanRequest): Promise<string>;
  /**
   * Streaming: an OpenAI chat-completions SSE body — `data: {"choices":[{"delta":{…}}]}` lines,
   * `delta.content` for text, `delta.tool_calls[{index,id,type,function:{name,arguments}}]` for tools,
   * a final chunk with `finish_reason` ("tool_calls" when any tool call was streamed — the chat route
   * breaks its tool loop on "stop"), an optional usage chunk, then `data: [DONE]`. Errors that happen
   * before the first byte throw PlanError; errors mid-stream end the stream with an error chunk
   * `data: {"error":{"code","message"}}` then `[DONE]`.
   */
  stream(req: PlanRequest): Promise<ReadableStream<Uint8Array>>;
  dispose?(): void;
}

/* ───────────── status shapes returned by the plan routes (client-safe) ───────────── */

export interface ChatGptPlanStatus {
  state: "signed-out" | "signing-in" | "signed-in" | "error";
  /** The ChatGPT account e-mail (from the id token), never a token. */
  email?: string;
  plan?: string;
  /** Sign-in in progress: what the UI shows. */
  pending?: { method: "browser" | "device"; url: string; userCode?: string; expiresAt?: string };
  message?: string;
}

export interface ClaudePlanStatus {
  state: "unsupported-platform" | "not-installed" | "installed" | "ready" | "not-signed-in" | "error";
  path?: string;
  version?: string;
  message?: string;
  /** When the last check call ran. */
  checkedAt?: string;
}
