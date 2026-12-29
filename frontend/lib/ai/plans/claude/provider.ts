/**
 * "Use my Claude plan" as a PlanProvider behind lib/ai/provider.ts.
 *
 *   readiness()  detection only (cached; `--version` and `auth status` the first time) — never a model
 *                request. 'installed' counts as ready: the first call reveals a sign-out.
 *   models()     Claude Code's default, Sonnet, Opus, Haiku, any alias its `--help` names, and the saved
 *                model when it is none of those. Nothing is fetched from the network.
 *   complete()   one run, the reply text.
 *   stream()     one run, its text deltas as an OpenAI chat-completions SSE body (sse.ts). The promise
 *                settles at the first text (or the finished reply): a failure before that throws, a
 *                failure after it ends the body with an error chunk. Cancelling the body stops the run.
 *
 * No function tools: a request that carries tools is refused ('unsupported-input')
 * before anything runs. Temperature and tool choice are ignored (`claude -p` has neither). A plan call
 * costs the app $0: usage carries token counts only.
 *
 * Server-only.
 */

import { PLAN_CAPABILITIES, isPlanError, type PlanProvider, type PlanRequest } from "../types";
import { isClaudeModelArg, PLAN_DEFAULT_MODEL } from "./args";
import type { ClaudeCore } from "./core";
import type { ClaudeStatus } from "./detect";
import { claudeError, MESSAGES } from "./errors";
import { claudeModelOptions } from "./models";
import { getClaudeCore } from "./runtime";
import { chatSseEncoder } from "./sse";
import type { ClaudeChatRequest } from "./streamJson";

/** The bare model a request runs on ('default' when none). Throws for anything flag-shaped. */
export function claudeModelOf(model: string | undefined): string {
  const bare = (model ?? "").trim() || PLAN_DEFAULT_MODEL;
  if (bare !== PLAN_DEFAULT_MODEL && !isClaudeModelArg(bare))
    throw claudeError("model-not-in-plan", `${bare} isn't a model name Claude Code takes.`);
  return bare;
}

function refuseTools(req: PlanRequest): void {
  if (req.tools?.length) throw claudeError("unsupported-input", MESSAGES.tools);
}

/** PlanRequest → the adapter's request. A caller may add `jsonSchema` (sent in words). */
function chatRequest(req: PlanRequest): ClaudeChatRequest {
  const schema = (req as { jsonSchema?: ClaudeChatRequest["jsonSchema"] }).jsonSchema;
  return {
    messages: req.messages,
    ...(req.maxTokens ? { maxTokens: req.maxTokens } : {}),
    ...(schema && typeof schema.name === "string" ? { jsonSchema: schema } : {}),
  };
}

export function createClaudePlanProvider(getCore: () => ClaudeCore): PlanProvider {
  return {
    id: "claude",
    capabilities: PLAN_CAPABILITIES.claude,

    async readiness() {
      let s: ClaudeStatus;
      try {
        const core = getCore();
        await core.detect();
        s = core.status();
      } catch {
        return { ready: false, code: "internal", message: MESSAGES.broken };
      }
      if (s.state === "installed" || s.state === "ready") return { ready: true };
      if (s.state === "unsupported-platform")
        return { ready: false, code: "unsupported-platform", message: s.error ?? MESSAGES.notMac };
      if (s.state === "not-installed")
        return { ready: false, code: "not-installed", message: s.error ?? MESSAGES.notInstalled };
      if (s.state === "not-signed-in")
        return { ready: false, code: "not-signed-in", message: s.error ?? MESSAGES.notSignedIn };
      return { ready: false, code: s.errorCode ?? "internal", message: s.error ?? MESSAGES.broken };
    },

    async models() {
      const core = getCore();
      const [custom, aliases] = await Promise.all([core.configuredModel(), core.helpAliases().catch(() => [])]);
      return claudeModelOptions(custom, aliases);
    },

    async complete(req) {
      refuseTools(req);
      const model = claudeModelOf(req.model);
      const reply = await getCore().call(model, chatRequest(req), req.signal);
      return reply.content;
    },

    async stream(req) {
      refuseTools(req);
      const model = claudeModelOf(req.model);
      const core = getCore();
      const stop = new AbortController();
      const signal = req.signal ? AbortSignal.any([req.signal, stop.signal]) : stop.signal;
      const sse = chatSseEncoder(model);
      const encoder = new TextEncoder();
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      let closed = false;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
        cancel() {
          closed = true;
          stop.abort(claudeError("canceled", MESSAGES.cancelled));
        },
      });
      const push = (text: string): void => {
        if (closed || !controller) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closed = true;
        }
      };
      const close = (): void => {
        if (closed || !controller) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const fail = (reason: unknown): void => {
        if (closed || !controller) return;
        closed = true;
        try {
          controller.error(reason);
        } catch {
          // already closed
        }
      };

      return new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
        let started = false;
        const begin = (): void => {
          if (started) return;
          started = true;
          resolve(body);
        };
        const request: ClaudeChatRequest = {
          ...chatRequest(req),
          onDelta: (text) => {
            push(sse.delta(text));
            begin();
          },
        };
        core.call(model, request, signal).then(
          (reply) => {
            push(sse.finish(reply.finishReason));
            if (reply.usage) push(sse.usage(reply.usage));
            push(sse.done());
            close();
            begin();
          },
          (err: unknown) => {
            if (!started) {
              closed = true;
              reject(err);
              return;
            }
            if (req.signal?.aborted && !isPlanError(err)) {
              // The caller stopped reading on purpose: end the body the way an aborted fetch does.
              fail(err);
              return;
            }
            push(sse.error(err));
            push(sse.done());
            close();
          },
        );
      });
    },

    dispose() {
      getCore().dispose();
    },
  };
}

/** The Claude plan behind lib/ai/provider.ts (one shared core per server process). */
export const claudePlan: PlanProvider = createClaudePlanProvider(getClaudeCore);
