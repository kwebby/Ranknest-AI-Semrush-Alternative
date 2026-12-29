/**
 * The two plan sources behind lib/ai/provider.ts: "Use my ChatGPT plan" and "Use my Claude plan".
 *
 * provider.ts is the only caller of getPlan() for model calls; routes use planStatuses() for the
 * Settings card and planErrorStatus()/planErrorBody() to turn a PlanError into an honest HTTP
 * answer. Nothing here reads a token or a login: statuses come from each source's service, and
 * those are token-free by contract (lib/ai/plans/types.ts).
 *
 * Test hook: setPlanTestOverrides() swaps in fake providers and statuses so route handlers can be
 * driven end to end without signing in anywhere. It is inert when NODE_ENV is "production" (the
 * normal start), so a stray call can never replace a real plan there.
 *
 * Server-only.
 */

import { chatgptPlan } from "./chatgpt/provider";
import { chatgptPlanService } from "./chatgpt/service";
import { claudePlan } from "./claude/provider";
import { claudePlanService } from "./claude/service";
import {
  isPlanError,
  PlanError,
  PLAN_SOURCE_LABELS,
  type ChatGptPlanStatus,
  type ClaudePlanStatus,
  type PlanErrorCode,
  type PlanProvider,
  type PlanSourceId,
} from "./types";

export { isPlanError, PlanError, PLAN_SOURCE_LABELS };

/** Both plan sources, in the order Settings lists them. */
export const PLAN_SOURCES: readonly PlanSourceId[] = ["chatgpt", "claude"];

/** True for an AI_PROVIDER value that names a plan rather than an API key. */
export function isPlanSource(x: unknown): x is PlanSourceId {
  return x === "chatgpt" || x === "claude";
}

/* ───────────────────────────── test hook (dev/test only) ───────────────────────────── */

export interface PlanTestOverrides {
  providers?: Partial<Record<PlanSourceId, PlanProvider>>;
  statuses?: {
    chatgpt?: () => Promise<ChatGptPlanStatus> | ChatGptPlanStatus;
    claude?: (opts: { refresh?: boolean }) => Promise<ClaudePlanStatus> | ClaudePlanStatus;
  };
}

/** On globalThis: Next route bundles can each hold their own copy of this module. */
const TEST_KEY = Symbol.for("ranknest.ai.plans.testOverrides");
type TestSlot = { [TEST_KEY]?: PlanTestOverrides | null };

const testHookAllowed = () => process.env.NODE_ENV !== "production";

/** Replace the real plan providers/statuses for tests. `null` restores the real ones. */
export function setPlanTestOverrides(overrides: PlanTestOverrides | null): void {
  if (!testHookAllowed()) throw new Error("setPlanTestOverrides is not available in production");
  (globalThis as TestSlot)[TEST_KEY] = overrides;
}

function testOverrides(): PlanTestOverrides | null {
  if (!testHookAllowed()) return null;
  return (globalThis as TestSlot)[TEST_KEY] ?? null;
}

/* ───────────────────────────── providers and statuses ───────────────────────────── */

/** The provider for one plan source. */
export function getPlan(id: PlanSourceId): PlanProvider {
  const fake = testOverrides()?.providers?.[id];
  if (fake) return fake;
  return id === "chatgpt" ? chatgptPlan : claudePlan;
}

/** Plain words for a status call that failed; never the raw error, which may carry a path or a body. */
const STATUS_FAILED = "Could not read this plan's status. Try again in a moment.";

/**
 * Both plans' Settings status, token-free. `refresh` asks the Claude side to look for `claude`
 * again instead of answering from its cache. One failing never hides the other.
 */
export async function planStatuses(
  opts: { refresh?: boolean } = {},
): Promise<{ chatgpt: ChatGptPlanStatus; claude: ClaudePlanStatus }> {
  const fakes = testOverrides()?.statuses;
  const [chatgpt, claude] = await Promise.all([
    Promise.resolve()
      .then(() => (fakes?.chatgpt ? fakes.chatgpt() : chatgptPlanService.status()))
      .catch((): ChatGptPlanStatus => ({ state: "error", message: STATUS_FAILED })),
    Promise.resolve()
      .then(() => (fakes?.claude ? fakes.claude({ refresh: !!opts.refresh }) : claudePlanService.status({ refresh: !!opts.refresh })))
      .catch((): ClaudePlanStatus => ({ state: "error", message: STATUS_FAILED })),
  ]);
  return { chatgpt, claude };
}

/* ───────────────────────────── errors → HTTP ───────────────────────────── */

const STATUS_FOR_CODE: Record<PlanErrorCode, number> = {
  "not-signed-in": 401,
  "signed-out-by-provider": 401,
  "not-installed": 409,
  "update-required": 409,
  "unsupported-platform": 409,
  "port-busy": 409,
  "plan-limit": 429,
  busy: 429,
  "model-not-in-plan": 400,
  "too-long": 400,
  "unsupported-input": 400,
  canceled: 400,
  network: 502,
  timeout: 504,
  internal: 500,
};

/** The HTTP status a route answers a PlanError with (4xx for anything the user can act on). */
export function planErrorStatus(err: PlanError): number {
  return STATUS_FOR_CODE[err.code] ?? 500;
}

/**
 * The JSON body a route answers a PlanError with. `error` and `message` are what the existing
 * clients already read (`j.message ?? j.error`); `code` and `source` let a newer UI offer the
 * right button (sign in again, check Claude Code). Never a token: PlanError messages are plain words.
 */
export function planErrorBody(err: PlanError): {
  error: PlanErrorCode;
  code: PlanErrorCode;
  source: PlanSourceId;
  message: string;
  resetsAt?: string;
} {
  return {
    error: err.code,
    code: err.code,
    source: err.source,
    message: err.message,
    ...(err.resetsAt ? { resetsAt: err.resetsAt } : {}),
  };
}
