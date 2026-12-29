/**
 * "Use my Claude plan": Claude Code's stream-json turned into the OpenAI chat-completions SSE body that
 * provider.ts's streamChat() callers already parse (app/api/ai/chat, app/api/flow/write). Text only: the
 * Claude plan runs no function tools, so no `tool_calls` delta is ever produced.
 *
 *   data: {"id","object":"chat.completion.chunk","created","model","choices":[{"index":0,"delta":{"role":"assistant","content":"…"},"finish_reason":null}]}
 *   data: {…,"choices":[{"index":0,"delta":{"content":"…"},"finish_reason":null}]}        (more text)
 *   data: {…,"choices":[{"index":0,"delta":{},"finish_reason":"stop"|"length"}]}
 *   data: {…,"choices":[],"usage":{"prompt_tokens","completion_tokens","total_tokens"}}   (no cost)
 *   data: [DONE]
 *
 * A failure after the first byte ends the body with `data: {"error":{"code","message"}}` then
 * `data: [DONE]` (the contract in ../types.ts).
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { isPlanError } from "../types";
import { scrub } from "./redact";
import type { ClaudeUsage } from "./streamJson";

export interface ChatSseEncoder {
  delta(text: string): string;
  finish(reason: "stop" | "length"): string;
  usage(usage: ClaudeUsage): string;
  error(err: unknown): string;
  done(): string;
}

const line = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;

export function chatSseEncoder(model: string, now: Date = new Date()): ChatSseEncoder {
  const base = {
    id: `chatcmpl-claude-${randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(now.getTime() / 1000),
    model,
  };
  let first = true;
  return {
    delta(text) {
      const delta = first ? { role: "assistant", content: text } : { content: text };
      first = false;
      return line({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
    },
    finish(reason) {
      return line({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reason }] });
    },
    usage(u) {
      const prompt = u.promptTokens ?? 0;
      const completion = u.completionTokens ?? 0;
      return line({
        ...base,
        choices: [],
        usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
      });
    },
    error(err) {
      const code = isPlanError(err) ? err.code : "internal";
      const message = isPlanError(err) ? err.message : scrub(err) || "Claude Code stopped with an error.";
      return line({ error: { code, message } });
    },
    done() {
      return "data: [DONE]\n\n";
    },
  };
}
