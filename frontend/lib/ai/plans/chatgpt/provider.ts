/**
 * `chatgptPlan`: the ChatGPT plan as a `PlanProvider` (lib/ai/plans/types.ts), the name lib/ai/plans
 * `getPlan("chatgpt")` hands to lib/ai/provider.ts. Every call goes to the server's one instance
 * (runtime.ts), so the token store and the model cache are shared with the sign-in routes.
 *
 *   readiness()  cheap: is there a sign-in on this computer (no network, no model request)
 *   models()     the plan's live list (1 h cache) or the built-in fallback (`live: false`)
 *   complete()   one reply's text; throws PlanError
 *   stream()     an OpenAI chat-completions SSE body with `delta.content`, `delta.tool_calls` and
 *                `finish_reason: "tool_calls"` when the model called a tool (function tools work here)
 *
 * Server-only.
 */

import { PLAN_CAPABILITIES, type PlanProvider } from "../types";
import { chatgptRuntime } from "./runtime";

export const chatgptPlan: PlanProvider = {
  id: "chatgpt",
  capabilities: PLAN_CAPABILITIES.chatgpt,
  readiness: () => chatgptRuntime().provider.readiness(),
  models: (opts) => chatgptRuntime().provider.models(opts),
  complete: (req) => chatgptRuntime().provider.complete(req),
  stream: (req) => chatgptRuntime().provider.stream(req),
  dispose: () => chatgptRuntime().provider.dispose(),
};
