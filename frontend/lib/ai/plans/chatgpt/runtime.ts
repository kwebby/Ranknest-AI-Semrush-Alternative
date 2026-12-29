/**
 * "Use my ChatGPT plan" wired for the Next server: `createChatGptPlan(deps?) → { provider, service,
 * tokens }` sharing one token store, and the one
 * process-wide instance on globalThis. Next can load a module once per route bundle (and again on a dev
 * reload); a module-level singleton would then mean two token stores and two loopback servers, so the
 * instance lives on globalThis like lib/kb/jobs.ts's registry.
 *
 * Every default is looked up at call time, so a test can inject its own:
 *   fetch         globalThis.fetch
 *   openExternal  a no-op (the server cannot open a browser; the UI opens `pending.url`)
 *   secrets       the AES-256-GCM file (secrets.ts): <SEOFY_DATA_DIR>/ai-plans/chatgpt.enc, key from
 *                 SEOFY_SECRETS_KEY; memory only without them
 *   appVersion    SEOFY_APP_VERSION, from the launcher
 *
 * Server-only.
 */

import { CALLBACK_PORTS, LOOPBACK_IDLE_MS } from "./constants";
import { freshQuirks } from "./codexClient";
import type { FetchLike } from "./oauth";
import type { RandomBytes } from "./pkce";
import { ChatGptPlanProvider } from "./planProvider";
import { ChatGptPlanServiceImpl } from "./planService";
import { encryptedFileStore } from "./secrets";
import { TokenStore, type PlanSecretStore } from "./tokenStore";

export interface ChatGptPlanDeps {
  fetch?: FetchLike;
  openExternal?(url: string): Promise<unknown>;
  secrets?: PlanSecretStore;
  now?(): number;
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
  appVersion?(): string;
  random?: RandomBytes;
  /** Loopback ports to try (tests pass [0]). */
  ports?: readonly number[];
  loopbackIdleMs?: number;
}

export interface ChatGptPlanRuntime {
  provider: ChatGptPlanProvider;
  service: ChatGptPlanServiceImpl;
  tokens: TokenStore;
}

/** A timer that an abort ends early (rejecting with the abort reason). */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The app's version for the user-agent (never the model list's `client_version`: see constants.ts). */
export function appVersionFromEnv(): string {
  return process.env.SEOFY_APP_VERSION || process.env.npm_package_version || "0.0.0";
}

export function createChatGptPlan(deps: ChatGptPlanDeps = {}): ChatGptPlanRuntime {
  const fetchFn: FetchLike = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? abortableSleep;
  const appVersion = deps.appVersion ?? appVersionFromEnv;
  const secrets: PlanSecretStore = deps.secrets ?? encryptedFileStore();
  const tokens = new TokenStore({ secrets, fetch: fetchFn, now });
  let service: ChatGptPlanServiceImpl | null = null;
  const provider = new ChatGptPlanProvider({
    fetch: fetchFn,
    tokens,
    now,
    sleep,
    appVersion,
    quirks: freshQuirks(),
    signingIn: () => service?.isSigningIn() ?? false,
  });
  service = new ChatGptPlanServiceImpl({
    fetch: fetchFn,
    tokens,
    now,
    sleep,
    openExternal: deps.openExternal ?? (async () => undefined),
    random: deps.random,
    ports: deps.ports ?? CALLBACK_PORTS,
    loopbackIdleMs: deps.loopbackIdleMs ?? LOOPBACK_IDLE_MS,
    onAccountChanged: () => provider.resetModels(),
  });
  return { provider, service, tokens };
}

const holder = globalThis as typeof globalThis & { __ranknestChatgptPlan?: ChatGptPlanRuntime };

/** The server's one ChatGPT plan instance (created on first use, never while another source runs). */
export function chatgptRuntime(): ChatGptPlanRuntime {
  return (holder.__ranknestChatgptPlan ??= createChatGptPlan());
}

/** Stops a pending sign-in and drops the instance (the next use creates a fresh one). */
export function disposeChatgptRuntime(): void {
  const rt = holder.__ranknestChatgptPlan;
  if (!rt) return;
  rt.service.dispose();
  rt.provider.dispose();
  holder.__ranknestChatgptPlan = undefined;
}

/** Tests only: run the routes and the provider against an instance built with injected deps. */
export function setChatgptRuntimeForTests(rt: ChatGptPlanRuntime | null): void {
  disposeChatgptRuntime();
  if (rt) holder.__ranknestChatgptPlan = rt;
}
