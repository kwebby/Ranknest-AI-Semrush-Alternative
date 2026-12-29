/**
 * The ChatGPT plan behind lib/ai/provider.ts onto the
 * shared `PlanProvider` contract: readiness() never sends a model request; models() reads the backend's
 * list (cached an hour) or falls back to the built-in one; complete() collects one reply's text;
 * stream() returns an OpenAI chat-completions SSE body, with function tools (codexClient.ts). Replies
 * carry no cost: a plan call is $0 to the app. Server-only.
 */

import { PLAN_CAPABILITIES, type PlanModel, type PlanProvider, type PlanRequest } from "../types";
import { codexChat, codexStream, type CodexCallDeps, type CodexRequest } from "./codexClient";
import {
  DEFAULT_CONTEXT,
  DEFAULT_MAX_OUTPUT,
  MODELS_CACHE_MS,
  MODELS_TIMEOUT_MS,
  MODEL_CATALOG_CLIENT_VERSION,
  MODELS_URL,
  ORIGINATOR,
  PLAN_DEFAULT_MODEL,
  userAgentFor,
} from "./constants";
import { MESSAGES } from "./errors";
import type { PlanTokenBundle } from "./tokenStore";
import { BUILT_IN_MODELS, SLUG, mapCodexModels, toPlanModels, type CodexModel } from "./models";

export interface ProviderDeps extends CodexCallDeps {
  /** A sign-in is waiting for the person (readiness then says "finish signing in"). */
  signingIn(): boolean;
}

/** PlanRequest → the codex client's request (temperature is never sent: Codex rejects it). */
export function codexRequestOf(req: PlanRequest, withTools: boolean): CodexRequest {
  const out: CodexRequest = { messages: req.messages };
  if (req.maxTokens !== undefined) out.maxTokens = req.maxTokens;
  if (withTools && req.tools?.length) {
    out.tools = req.tools;
    if (req.toolChoice) out.toolChoice = req.toolChoice;
  }
  return out;
}

export class ChatGptPlanProvider implements PlanProvider {
  readonly id = "chatgpt" as const;
  readonly capabilities = PLAN_CAPABILITIES.chatgpt;
  private cache: { models: CodexModel[]; live: boolean; at: number } | null = null;
  private loading: Promise<{ models: CodexModel[]; live: boolean }> | null = null;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
  }

  async readiness(): Promise<{ ready: true } | { ready: false; code: "not-signed-in"; message: string }> {
    let signedIn = false;
    try {
      signedIn = !!(await this.deps.tokens.get());
    } catch {
      signedIn = false;
    }
    if (signedIn) return { ready: true };
    return {
      ready: false,
      code: "not-signed-in",
      message: this.deps.signingIn() ? MESSAGES.finishSignIn : MESSAGES.notSignedIn,
    };
  }

  /** Forget the cached list (another account signed in, or signed out). */
  resetModels(): void {
    this.cache = null;
  }

  private async catalog(refresh: boolean, signal?: AbortSignal): Promise<{ models: CodexModel[]; live: boolean }> {
    const cache = this.cache;
    if (!refresh && cache) {
      const age = this.deps.now() - cache.at;
      // A live list is kept an hour; the built-in stand-in is re-tried at most once a minute, and only
      // while someone is signed in (signed out, the live list cannot be read anyway).
      if (cache.live && age < MODELS_CACHE_MS) return cache;
      if (!cache.live && (age < 60_000 || !(await this.deps.tokens.get()))) return cache;
    }
    if (!this.loading) {
      this.loading = this.fetchModels(signal).finally(() => {
        this.loading = null;
      });
    }
    const result = await this.loading;
    this.cache = { ...result, at: this.deps.now() };
    return result;
  }

  private async fetchModels(signal?: AbortSignal): Promise<{ models: CodexModel[]; live: boolean }> {
    const fallback = { models: [...BUILT_IN_MODELS], live: false };
    let bundle: PlanTokenBundle | null;
    try {
      bundle = (await this.deps.tokens.get()) ? await this.deps.tokens.fresh() : null;
    } catch {
      bundle = null;
    }
    if (!bundle) return fallback;
    // Never the app's own version here: the backend filters models by it (MODEL_CATALOG_CLIENT_VERSION).
    const url = `${MODELS_URL}?client_version=${encodeURIComponent(MODEL_CATALOG_CLIENT_VERSION)}`;
    const timeout = AbortSignal.timeout(MODELS_TIMEOUT_MS);
    const headers: Record<string, string> = {
      authorization: `Bearer ${bundle.accessToken}`,
      originator: ORIGINATOR,
      "user-agent": userAgentFor(this.deps.appVersion()),
      accept: "application/json",
    };
    if (bundle.accountId) headers["chatgpt-account-id"] = bundle.accountId;
    try {
      const res = await this.deps.fetch(url, {
        headers,
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) {
        await res.text().catch(() => "");
        return fallback;
      }
      const models = mapCodexModels(await res.json());
      return models.length ? { models, live: true } : fallback;
    } catch {
      return fallback;
    }
  }

  async models(opts: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<PlanModel[]> {
    const { models, live } = await this.catalog(!!opts.refresh, opts.signal);
    return toPlanModels(models, live);
  }

  /**
   * The bare slug to send: 'default' is the list's first. An id that cannot be a Codex slug (an
   * OpenRouter "author/model" id carried over from another source) also means the plan's default.
   */
  async resolveModel(model: string | undefined): Promise<string> {
    const bare = (model ?? "").trim();
    if (bare && bare !== PLAN_DEFAULT_MODEL && SLUG.test(bare)) return bare;
    const { models } = await this.catalog(false);
    return models[0]?.slug ?? BUILT_IN_MODELS[0].slug;
  }

  /** Context and output limits without the network (the cached list, else the built-in one). */
  limits(model: string): { contextLength: number; maxCompletionTokens: number; seesImages: boolean } {
    const list = this.cache?.models ?? BUILT_IN_MODELS;
    const bare = !model || model === PLAN_DEFAULT_MODEL ? list[0]?.slug : model;
    const found = list.find((m) => m.slug === bare) ?? BUILT_IN_MODELS.find((m) => m.slug === bare);
    return {
      contextLength: found?.contextLength ?? DEFAULT_CONTEXT,
      maxCompletionTokens: DEFAULT_MAX_OUTPUT,
      seesImages: found?.seesImages ?? true,
    };
  }

  async complete(req: PlanRequest): Promise<string> {
    const slug = await this.resolveModel(req.model);
    const reply = await codexChat(this.deps, slug, codexRequestOf(req, false), req.signal);
    return reply.content;
  }

  async stream(req: PlanRequest): Promise<ReadableStream<Uint8Array>> {
    const slug = await this.resolveModel(req.model);
    return codexStream(this.deps, slug, codexRequestOf(req, true), req.signal);
  }

  dispose(): void {
    this.loading = null;
  }
}
