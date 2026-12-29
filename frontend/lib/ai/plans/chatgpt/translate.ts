/**
 * Responses API events (the Codex backend's SSE) → OpenAI chat-completions SSE chunks, the one stream
 * shape every RanknestAI caller of `streamChat()` parses (app/api/ai/chat/route.ts, flow/write).
 *
 *   response.output_text.delta                → {"delta":{"content":…}}
 *   response.reasoning_summary_text.delta     → {"delta":{"reasoning":…}} (the chat's thinking channel,
 *                                               never the answer)
 *   response.output_item.added (function_call) → {"delta":{"tool_calls":[{index,id:call_id,type,function:{name,arguments:""}}]}}
 *   response.function_call_arguments.delta    → {"delta":{"tool_calls":[{index,function:{arguments:…}}]}}
 *   response.function_call_arguments.done /
 *   response.output_item.done                 → only what the deltas missed (a call never announced, or
 *                                               the rest of its arguments)
 *   response.completed                        → anything still unseen in `response.output`, then
 *                                               finish_reason "tool_calls" when any call was streamed,
 *                                               else "stop"; a usage chunk (no cost); [DONE]
 *   response.incomplete                       → the same, finish_reason "length" for max_output_tokens
 *   response.failed / error                   → `failed` is set; the caller either retries (nothing sent
 *                                               yet) or ends the stream with an error chunk
 *
 * Tool-call indexes count function calls only (0, 1, …), the way chat-completions numbers them; the
 * chat route keys its accumulator on them. `finish_reason: "tool_calls"` matters: the route stops its
 * tool loop on "stop". Server-only.
 */

import type { PlanErrorCode } from "../types";
import { errorFields, type ErrorFields } from "./errors";
import { incompleteReason, mapResponsesUsage, outputTextOf, type ResponsesEvent } from "./sse";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const idx = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) ? v : undefined);

export const SSE_DONE = "data: [DONE]\n\n";

export function sseData(json: unknown): string {
  return `data: ${JSON.stringify(json)}\n\n`;
}

/** The mid-stream error chunk of the PlanProvider contract, then [DONE]. */
export function errorLines(err: { code: PlanErrorCode; message: string }): string[] {
  return [sseData({ error: { code: err.code, message: err.message } }), SSE_DONE];
}

interface CallState {
  index: number;
  itemId: string | null;
  outputIndex: number | null;
  callId: string;
  name: string;
  /** Arguments already sent. */
  args: string;
  /** id and name have been sent. */
  named: boolean;
}

export class ChatSseTranslator {
  /** Answer text or a tool call was emitted: from here on nothing may be retried. */
  delivered = false;
  /** A terminal event (completed, incomplete, failed, error) was handled. */
  finished = false;
  finishReason: string | null = null;
  failed: ErrorFields | null = null;
  private sawText = false;
  private readonly calls: CallState[] = [];
  private readonly model: string;
  private readonly id: string;
  private readonly created: number;

  constructor(o: { model: string; id?: string; created?: number }) {
    this.model = o.model;
    this.id = o.id ?? `chatcmpl-plan-${Date.now().toString(36)}`;
    this.created = o.created ?? Math.floor(Date.now() / 1000);
  }

  /** How many function calls were streamed. */
  get toolCallCount(): number {
    return this.calls.length;
  }

  private chunk(delta: Rec, finishReason: string | null = null): string {
    return sseData({
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
  }

  private content(text: string): string[] {
    if (!text) return [];
    this.sawText = true;
    this.delivered = true;
    return [this.chunk({ content: text })];
  }

  private find(itemId: string | undefined, outputIndex: number | undefined, callId?: string): CallState | undefined {
    return this.calls.find(
      (c) =>
        (itemId && c.itemId === itemId) ||
        (callId && c.callId === callId) ||
        (outputIndex !== undefined && c.outputIndex === outputIndex),
    );
  }

  private open(itemId: string | undefined, outputIndex: number | undefined): CallState {
    const call: CallState = {
      index: this.calls.length,
      itemId: itemId ?? null,
      outputIndex: outputIndex ?? null,
      callId: "",
      name: "",
      args: "",
      named: false,
    };
    this.calls.push(call);
    return call;
  }

  /** Sends what is new about one call: its id and name once, then whatever arguments are missing. */
  private sync(call: CallState, item: { callId?: string; name?: string; args?: string; argsDelta?: string }): string[] {
    if (item.callId) call.callId = item.callId;
    if (item.name) call.name = item.name;
    const fragment: Rec = { index: call.index };
    const fn: Rec = {};
    let changed = false;
    if (!call.named && call.name) {
      fragment.id = call.callId || call.itemId || `call_${call.index}`;
      fragment.type = "function";
      fn.name = call.name;
      call.named = true;
      changed = true;
    }
    let add = "";
    if (item.argsDelta) add = item.argsDelta;
    else if (item.args !== undefined && item.args.length > call.args.length && item.args.startsWith(call.args))
      add = item.args.slice(call.args.length);
    if (add) {
      fn.arguments = add;
      call.args += add;
      changed = true;
    } else if (changed) {
      fn.arguments = "";
    }
    if (!changed) return [];
    fragment.function = fn;
    this.delivered = true;
    return [this.chunk({ tool_calls: [fragment] })];
  }

  private functionItem(item: Rec, outputIndex: number | undefined): string[] {
    const itemId = str(item.id);
    const callId = str(item.call_id);
    const call = this.find(itemId, outputIndex, callId) ?? this.open(itemId, outputIndex);
    return this.sync(call, { callId, name: str(item.name), args: str(item.arguments) });
  }

  /** Output items of a finished response that never streamed (a reply that came whole). */
  private flushOutput(response: unknown): string[] {
    const lines: string[] = [];
    const r = isRec(response) ? response : {};
    if (!this.sawText) lines.push(...this.content(outputTextOf(r)));
    if (Array.isArray(r.output)) {
      r.output.forEach((item, i) => {
        if (isRec(item) && item.type === "function_call") lines.push(...this.functionItem(item, i));
      });
    }
    return lines;
  }

  private finish(response: unknown, reason: string): string[] {
    const lines = this.flushOutput(response);
    const finishReason = reason === "stop" && this.calls.length ? "tool_calls" : reason;
    this.finishReason = finishReason;
    this.finished = true;
    lines.push(this.chunk({}, finishReason));
    const usage = mapResponsesUsage(isRec(response) ? response.usage : undefined);
    if (usage) {
      const raw = isRec(response) && isRec(response.usage) ? response.usage : {};
      const prompt = usage.promptTokens ?? 0;
      const completion = usage.completionTokens ?? 0;
      const total = typeof raw.total_tokens === "number" ? raw.total_tokens : prompt + completion;
      const u: Rec = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total };
      if (usage.cachedTokens !== undefined) u.prompt_tokens_details = { cached_tokens: usage.cachedTokens };
      if (usage.reasoningTokens !== undefined) u.completion_tokens_details = { reasoning_tokens: usage.reasoningTokens };
      lines.push(
        sseData({ id: this.id, object: "chat.completion.chunk", created: this.created, model: this.model, choices: [], usage: u }),
      );
    }
    lines.push(SSE_DONE);
    return lines;
  }

  /** One Responses event → the chat-completions lines it produces (possibly none). */
  push(ev: ResponsesEvent): string[] {
    if (this.finished) return [];
    switch (ev.type) {
      case "response.output_text.delta":
        return typeof ev.delta === "string" ? this.content(ev.delta) : [];
      case "response.reasoning_summary_text.delta":
        return typeof ev.delta === "string" && ev.delta ? [this.chunk({ reasoning: ev.delta })] : [];
      case "response.output_item.added":
      case "response.output_item.done":
        return isRec(ev.item) && ev.item.type === "function_call" ? this.functionItem(ev.item, idx(ev.output_index)) : [];
      case "response.function_call_arguments.delta": {
        if (typeof ev.delta !== "string" || !ev.delta) return [];
        const itemId = str(ev.item_id);
        const outputIndex = idx(ev.output_index);
        const call = this.find(itemId, outputIndex) ?? this.open(itemId, outputIndex);
        return this.sync(call, { argsDelta: ev.delta });
      }
      case "response.function_call_arguments.done": {
        const itemId = str(ev.item_id);
        const outputIndex = idx(ev.output_index);
        const call = this.find(itemId, outputIndex) ?? this.open(itemId, outputIndex);
        return this.sync(call, { name: str(ev.name), args: str(ev.arguments) });
      }
      case "response.completed":
        return this.finish(ev.response, "stop");
      case "response.incomplete":
        return this.finish(ev.response, incompleteReason(ev.response));
      case "response.failed":
      case "error":
        this.failed = errorFields(ev);
        this.finished = true;
        return [];
      default:
        return [];
    }
  }
}
