/**
 * The single chat-completion client for RanknestAI.
 *
 * Two API-key providers share one OpenAI-compatible surface: OpenRouter (default, gives access
 * to every model) and OpenAI direct. Two plan sources sit next to them: "Use my ChatGPT plan"
 * and "Use my Claude plan" (lib/ai/plans). Which one is active comes from the user's env file
 * (AI_PROVIDER / AI_MODEL + the matching key, or a signed-in plan), never from a hard-coded
 * default — so a key pasted into Settings takes effect without a restart.
 *
 * A plan answers in exactly the shapes the key providers do: complete() returns the reply text
 * and streamChat() an OpenAI chat-completions SSE body (lib/ai/plans/types.ts PlanProvider), so
 * no caller needs plan-specific code. What a plan cannot do is reported by aiCapabilities(), and
 * a plan never falls back to a paid API key on its own.
 *
 * Image generation is deliberately NOT here — it's OpenAI-only and lives in lib/ai/image.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import { hasXPosts } from "@/lib/x/shapes";
import type { ToolSpec } from "./tools/types";
import { getPlan, isPlanSource } from "./plans";
import { PlanError, type PlanModel, type PlanProvider, type PlanSourceId } from "./plans/types";
import { signalWith } from "./agent/signal";

/** The two sources that bill an API key the user pasted into Settings. */
export type ApiProvider = "openrouter" | "openai";

/** Every source text AI can run on: an API key, or the user's own ChatGPT / Claude plan. */
export type AiProvider = ApiProvider | PlanSourceId;

const BASE_URL: Record<ApiProvider, string> = {
  openrouter: "https://openrouter.ai/api/v1",
  openai: "https://api.openai.com/v1",
};

const KEY_ENV: Record<ApiProvider, string> = {
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
};

export interface AiConfig {
  provider: AiProvider;
  model: string;
  /** "" for a plan: a plan has no key and no base URL (see `kind`). */
  apiKey: string;
  baseUrl: string;
  /** "plan" when the provider is a ChatGPT / Claude plan, else "api". */
  kind: "api" | "plan";
}

/**
 * One part of a multimodal message (lib/ai/vision.ts). On a plan, images must be `data:` URLs:
 * nothing on this machine can hand a web image to the user's plan.
 */
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  /** Text; or text and image parts for a vision call. */
  content: string | null | ChatContentPart[];
  tool_call_id?: string;
  tool_calls?: {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }[];
}

/**
 * Token/temperature params differ per provider: OpenAI's newer reasoning families
 * (o-series, gpt-5) reject `temperature` outright and renamed max_tokens, so we only
 * send what the target model will accept.
 */
function tuningParams(
  provider: AiProvider,
  model: string,
  maxTokens: number,
  temperature: number,
): Record<string, number> {
  if (provider === "openai") {
    const params: Record<string, number> = { max_completion_tokens: maxTokens };
    if (!/(^|\/)(o\d|gpt-5)/i.test(model)) params.temperature = temperature;
    return params;
  }
  return { max_tokens: maxTokens, temperature };
}

/**
 * X doesn't allow its posts to be used for training, so a call with any in it (lib/x/shapes hasXPosts) only
 * goes to services that neither keep nor train on what they're sent: OpenRouter picks those with
 * `data_collection`, and OpenAI keeps no copy with `store`. An OpenRouter model that only runs on services
 * that do keep it answers with an error saying so.
 */
function privacyParams(provider: AiProvider, messages: ChatMessage[]): Record<string, unknown> {
  const texts = messages.flatMap((m) => (typeof m.content === "string" ? [m.content] : (m.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : []))));
  if (!texts.some(hasXPosts)) return {};
  return provider === "openrouter" ? { provider: { data_collection: "deny" } } : { store: false };
}

async function providerKey(provider: ApiProvider): Promise<string | undefined> {
  return envValue(KEY_ENV[provider]);
}

/** A plan's AI_MODEL may be "default": the plan (or Claude Code) picks its own model. */
const PLAN_DEFAULT_MODEL = "default";

/** AI_PROVIDER as the server reads it: anything that is not openai or a plan is OpenRouter. */
async function activeProvider(): Promise<AiProvider> {
  const raw = await envValue("AI_PROVIDER");
  if (raw === "openai") return "openai";
  if (isPlanSource(raw)) return raw;
  return "openrouter";
}

/**
 * Is this plan ready for a call right now? readiness() is cheap by contract (no model request,
 * no network for ChatGPT, a cached `claude` lookup for Claude) because the gates below run on
 * nearly every AI surface. Returns the plan's own plain-words reason when it is not.
 */
async function planBlock(id: PlanSourceId): Promise<PlanError | null> {
  let state: Awaited<ReturnType<PlanProvider["readiness"]>>;
  try {
    state = await getPlan(id).readiness();
  } catch {
    state = { ready: false, code: "internal", message: "This plan could not be checked. Look at it in Settings → API keys & models." };
  }
  return state.ready ? null : new PlanError(id, state.code, state.message);
}

function planConfig(provider: PlanSourceId, model: string | undefined): AiConfig {
  return { provider, model: model || PLAN_DEFAULT_MODEL, apiKey: "", baseUrl: "", kind: "plan" };
}

/**
 * The active source, plus — when that source is a plan that cannot run right now — why. The
 * reason is what streamChat() and complete() throw instead of a generic "not configured": a
 * user who chose their ChatGPT plan and is signed out should read "sign in", not "add a key".
 */
async function activeState(): Promise<{ cfg: AiConfig | null; blocked: PlanError | null }> {
  const provider = await activeProvider();
  if (isPlanSource(provider)) {
    const blocked = await planBlock(provider);
    if (blocked) return { cfg: null, blocked };
    return { cfg: planConfig(provider, await envValue("AI_MODEL")), blocked: null };
  }
  const model = await envValue("AI_MODEL");
  const apiKey = await providerKey(provider);
  if (!model || !apiKey) return { cfg: null, blocked: null };
  return { cfg: { provider, model, apiKey, baseUrl: BASE_URL[provider], kind: "api" }, blocked: null };
}

/**
 * The configured provider+model+key, or null when the user hasn't finished setup. A plan counts
 * as configured only while it is ready (signed in, Claude Code found); its apiKey/baseUrl are "".
 */
export async function activeConfig(): Promise<AiConfig | null> {
  return (await activeState()).cfg;
}

export async function aiConfigured(): Promise<boolean> {
  return (await activeConfig()) !== null;
}

/**
 * What the active source can do, so a route can degrade instead of failing: the Claude plan runs
 * without function tools (AI chat answers without live tools there). No model request, no
 * readiness check — this answers even while a plan is signed out.
 */
export async function aiCapabilities(): Promise<{ tools: boolean; vision: boolean; provider: AiProvider }> {
  const provider = await activeProvider();
  if (isPlanSource(provider)) {
    const caps = getPlan(provider).capabilities;
    return { tools: caps.tools, vision: caps.vision, provider };
  }
  return { tools: true, vision: true, provider };
}

/**
 * Model ids that think before answering. OpenRouter reports this via
 * `supported_parameters`, but plenty of models don't, so we also pattern-match the id.
 */
const REASONING_MODEL_RE =
  /(?:^|\/)(?:o\d|gpt-5|claude.*(?:opus|sonnet)|.*thinking|.*reasoning|deepseek-r|grok-\d.*reason|qw.*think)/i;

export interface ModelInfo {
  id: string;
  name: string;
  reasoning: boolean;
  tools: boolean;
  /** Plans only: false = from the built-in list, so it may not be on the user's plan. */
  live?: boolean;
  /** Plans only: the entry that stands for the plan's own default. */
  isDefault?: boolean;
}

/**
 * The provider's model list, for the Settings model picker. `apiKey` lets the settings
 * page validate a key the user just typed but hasn't saved yet. For a plan the list comes
 * from the plan itself (`apiKey` is ignored) and `tools` says whether AI chat keeps its tools.
 */
export async function listModels(
  provider: AiProvider,
  apiKey?: string,
  opts: { refresh?: boolean } = {},
): Promise<ModelInfo[]> {
  if (isPlanSource(provider)) {
    const plan = getPlan(provider);
    const models = await plan.models({ refresh: !!opts.refresh });
    return models.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      reasoning: REASONING_MODEL_RE.test(m.id),
      tools: plan.capabilities.tools,
      live: m.live,
      ...(m.isDefault ? { isDefault: true } : {}),
    }));
  }
  const key = apiKey ?? (await providerKey(provider));
  if (!key) throw new Error("no_key");

  const res = await fetch(`${BASE_URL[provider]}/models`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!res.ok) throw new Error(`models ${res.status}: ${(await res.text()).slice(0, 200)}`);

  const json = (await res.json()) as {
    data?: { id: string; name?: string; supported_parameters?: string[] }[];
  };
  let models: ModelInfo[] = (json.data ?? []).map((m) => {
    const supported = m.supported_parameters ?? [];
    const reasoning =
      supported.includes("reasoning") ||
      supported.includes("include_reasoning") ||
      REASONING_MODEL_RE.test(m.id);
    // No declared parameters at all → assume tools work rather than hiding the model.
    const tools = !supported.length || supported.includes("tools");
    return { id: m.id, name: m.name || m.id, reasoning, tools };
  });

  // OpenAI's /models also lists embeddings, TTS, moderation… — keep only chat models.
  if (provider === "openai") models = models.filter((m) => /^(gpt-|o\d|chatgpt)/i.test(m.id));
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

export function isReasoningModel(model: string): boolean {
  return REASONING_MODEL_RE.test(model);
}

export interface CompleteOptions {
  maxTokens?: number;
  temperature?: number;
  /**
   * Run this one call on a specific provider/model instead of the global Settings
   * choice. The key still comes from that provider's stored key — a picker can only
   * select a provider the user has already configured.
   */
  override?: { provider: AiProvider; model: string } | null;
  /**
   * Cancels the call: the HTTP request on a key, the plan's run on a plan. Without it a user who
   * gave up on a slow answer still held one of the Claude plan's two slots until it finished.
   */
  signal?: AbortSignal;
}

/**
 * Resolve a config for an explicit provider/model, or null when its key is missing (or, for a
 * plan, when that plan is not ready on this machine).
 */
export async function configFor(
  provider: AiProvider,
  model: string,
): Promise<AiConfig | null> {
  if (isPlanSource(provider)) {
    if (!model || (await planBlock(provider))) return null;
    return planConfig(provider, model);
  }
  const apiKey = await providerKey(provider);
  if (!apiKey || !model) return null;
  return { provider, model, apiKey, baseUrl: BASE_URL[provider], kind: "api" };
}

/** Which providers currently have a usable key (or a ready plan) — drives the greyed-out options. */
export async function availableProviders(): Promise<Record<AiProvider, boolean>> {
  const [openrouter, openai, chatgpt, claude] = await Promise.all([
    providerKey("openrouter"),
    providerKey("openai"),
    planBlock("chatgpt"),
    planBlock("claude"),
  ]);
  return { openrouter: !!openrouter, openai: !!openai, chatgpt: !chatgpt, claude: !claude };
}

/* ───────────────────────────── plans ───────────────────────────── */

/** How long a model call waits for a plan's model list before judging an id by its shape. */
const PLAN_MODELS_WAIT_MS = 4000;

/**
 * Without a list: could this id belong to the plan? Every OpenRouter id has a "/", which no plan
 * id does; Claude takes its aliases or a full `claude-…` name.
 */
function planShapedModel(id: PlanSourceId, model: string): boolean {
  if (id === "claude") return /^(?:default|sonnet|opus|haiku|fable|opusplan|claude-[a-z0-9][a-z0-9.-]*)(?:\[1m\])?$/i.test(model);
  return /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,99}$/.test(model);
}

/**
 * The bare model a plan call runs on. The active source wins: a model id saved for another
 * source (the chat picker's `seofy.chat.model`, a per-feature override, an AI_MODEL left over from
 * a key provider) is never sent to a plan. Order: the requested model when it is the plan's,
 * else the plan's model from Settings (AI_MODEL) when it is the plan's, else "default".
 */
async function planModelFor(
  plan: PlanProvider,
  requested: string | undefined,
  saved: string | undefined,
): Promise<string> {
  const candidates = [requested, saved].map((m) => (m ?? "").trim()).filter(Boolean);
  // "default" first (or nothing asked): no list needed, and none fetched.
  if (!candidates.length || candidates[0] === PLAN_DEFAULT_MODEL) return PLAN_DEFAULT_MODEL;

  let ids: Set<string> | null = null;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const list = await Promise.race<PlanModel[] | null>([
      plan.models(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), PLAN_MODELS_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    // Membership is judged only against a live list. A built-in stand-in (every entry live: false,
    // e.g. the ChatGPT catalog could not be read) may simply not know a model the user saved
    // from the live list earlier, so the id is judged by its shape instead of being dropped.
    if (list?.length && list.some((m) => m.live)) ids = new Set(list.map((m) => m.id));
  } catch {
    // no list: judge by shape below
  }

  for (const model of candidates) {
    if (model === PLAN_DEFAULT_MODEL) return model;
    if (ids ? ids.has(model) : planShapedModel(plan.id, model)) return model;
  }
  return PLAN_DEFAULT_MODEL;
}

/** complete() on a plan: the reply text. Throws the plan's PlanError (never falls back to a key). */
async function planComplete(
  cfg: AiConfig & { provider: PlanSourceId },
  messages: ChatMessage[],
  opts: CompleteOptions,
): Promise<string> {
  const plan = getPlan(cfg.provider);
  const model = await planModelFor(plan, cfg.model, undefined);
  return plan.complete({
    messages,
    model,
    maxTokens: opts.maxTokens ?? 1024,
    temperature: opts.temperature ?? 0.3,
    signal: opts.signal,
  });
}

/**
 * streamChat() on a plan: the plan's chat-completions SSE body. Function tools go only to a plan
 * that runs them (the chat route already sends none to the Claude plan; this is the backstop).
 */
async function planStream(
  cfg: AiConfig & { provider: PlanSourceId },
  opts: StreamChatOptions,
): Promise<StreamChatResult> {
  const plan = getPlan(cfg.provider);
  const model = await planModelFor(plan, opts.model, cfg.model);
  const withTools = !!opts.tools?.length && plan.capabilities.tools;
  const body = await plan.stream({
    messages: opts.messages,
    model,
    maxTokens: opts.maxTokens ?? 2048,
    temperature: opts.temperature ?? 0.4,
    ...(withTools ? { tools: opts.tools, toolChoice: opts.toolChoice ?? "auto" } : {}),
    signal: opts.signal,
  });
  return { body, provider: cfg.provider, model };
}

const isPlanConfig = (cfg: AiConfig): cfg is AiConfig & { provider: PlanSourceId } =>
  cfg.kind === "plan" && isPlanSource(cfg.provider);

/**
 * A multimodal one-shot on the active plan (lib/ai/vision.ts). `null` when the active source is
 * not a plan; throws the plan's PlanError when it is one and cannot answer — a plan's picture
 * question never moves to a paid key on its own.
 */
export async function planVision(
  messages: ChatMessage[],
  opts: { maxTokens: number; timeoutMs: number },
): Promise<string | null> {
  const { cfg, blocked } = await activeState();
  if (blocked) throw blocked;
  if (!cfg || !isPlanConfig(cfg)) return null;
  const plan = getPlan(cfg.provider);
  if (!plan.capabilities.vision) {
    throw new PlanError(cfg.provider, "unsupported-input", "This plan can't read pictures here.");
  }
  const model = await planModelFor(plan, cfg.model, undefined);
  return plan.complete({ messages, model, maxTokens: opts.maxTokens, signal: signalWith(AbortSignal.timeout(opts.timeoutMs)) });
}

/**
 * One-shot, non-streaming completion — used by every background AI helper (summaries,
 * memory extraction, analysis). Returns null when no provider is configured so callers
 * can silently skip the AI step instead of failing the whole request. A plan that is chosen
 * but cannot run (signed out, Claude Code missing) throws its PlanError instead: that is not
 * "unconfigured", and the user should read why.
 */
export async function complete(
  messages: ChatMessage[],
  options: CompleteOptions = {},
): Promise<string | null> {
  // Inside an AI chat run, the run's Stop also ends calls whose caller passed no signal (the Flow
  // writer under write_content, for one): lib/ai/agent/signal.ts.
  const opts: CompleteOptions = { ...options, signal: signalWith(options.signal) };
  const override = opts.override ? await configFor(opts.override.provider, opts.override.model) : null;
  const state = override ? null : await activeState();
  const cfg = override ?? state?.cfg ?? null;
  if (!cfg) {
    if (state?.blocked) throw state.blocked;
    return null;
  }
  if (isPlanConfig(cfg)) return planComplete(cfg, messages, opts);

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
      ...(cfg.provider === "openrouter"
        ? { "X-Title": "RanknestAI" }
        : {}),
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      ...tuningParams(cfg.provider, cfg.model, opts.maxTokens ?? 1024, opts.temperature ?? 0.3),
      ...privacyParams(cfg.provider, messages),
    }),
    signal: opts.signal,
  });
  if (!res.ok) throw new Error(`chat ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return json.choices?.[0]?.message?.content ?? null;
}

export type ToolChoice = "auto" | "none" | { type: "function"; function: { name: string } };

export interface StreamChatOptions {
  messages: ChatMessage[];
  /** Overrides the configured model for this call only (the chat model picker). */
  model?: string;
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  /** Ask for visible chain-of-thought deltas — OpenRouter only. */
  reasoning?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface StreamChatResult {
  body: ReadableStream<Uint8Array>;
  provider: AiProvider;
  model: string;
}

/**
 * Streaming completion. Throws "not_configured" (which the chat route turns into a
 * friendly "add a key in Settings" message) rather than returning null, because a
 * streaming request has no useful degraded mode. A chosen plan that cannot run throws its
 * PlanError; a plan's stream reports a later failure as a final `data: {"error":…}` chunk.
 */
export async function streamChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const opts: StreamChatOptions = { ...options, signal: signalWith(options.signal) };
  const { cfg, blocked } = await activeState();
  if (!cfg) throw blocked ?? new Error("not_configured");
  if (isPlanConfig(cfg)) return planStream(cfg, opts);

  const model = opts.model || cfg.model;
  const body: Record<string, unknown> = {
    model,
    messages: opts.messages,
    stream: true,
    ...tuningParams(cfg.provider, model, opts.maxTokens ?? 2048, opts.temperature ?? 0.4),
    ...privacyParams(cfg.provider, opts.messages),
  };

  if (opts.tools?.length) {
    body.tools = opts.tools;
    body.tool_choice = opts.toolChoice ?? "auto";

    // OpenAI's gpt-5 reasoning models default to a reasoning effort that /v1/chat/completions
    // refuses to combine with function tools:
    //   "Function tools with reasoning_effort are not supported for gpt-5.6-sol in
    //    /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort"
    // Without this every tool-calling chat dies before emitting a single token. Verified
    // against the live API on 2026-08-30: "none" works, "minimal" is rejected for this model,
    // and "low" reproduces the error above.
    if (cfg.provider === "openai" && /(^|\/)gpt-5/i.test(model)) {
      body.reasoning_effort = "none";
    }
  }
  if (opts.reasoning && cfg.provider === "openrouter") body.reasoning = { effort: "medium" };
  // Usage accounting is opt-in and spelled differently by each provider.
  if (cfg.provider === "openrouter") body.usage = { include: true };
  else body.stream_options = { include_usage: true };

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
      ...(cfg.provider === "openrouter"
        ? { "X-Title": "RanknestAI" }
        : {}),
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`stream ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  }
  return { body: res.body, provider: cfg.provider, model };
}
