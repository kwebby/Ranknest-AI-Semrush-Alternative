/**
 * The two consumers of `streamChat()`'s chat-completions SSE, copied from their routes so the plan's
 * stream is tested against the exact parsing it will meet (the routes do not export these):
 *
 *   consumeLikeChatRoute   app/api/ai/chat/route.ts — `readSse()` verbatim, and one round of the tool
 *                          loop's accumulator (tool calls keyed by `index`, the plan error chunk, and the
 *                          `partialCalls.size === 0 || finishReason === "stop"` break)
 *   consumeLikeFlowWrite   app/api/flow/write/route.ts — the `delta.content` re-emitter
 *
 * If either route's parsing changes, change it here too.
 */

interface StreamChunk {
  choices?: {
    finish_reason?: string;
    delta?: {
      content?: string;
      reasoning?: string;
      reasoning_content?: string;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  usage?: { cost?: number; total_tokens?: number };
  error?: { code?: string; message?: string };
}

/** app/api/ai/chat/route.ts readSse(), verbatim. */
async function* readSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<StreamChunk> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("data:")) continue;

      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") {
        if (payload === "[DONE]") return;
        continue;
      }
      try {
        yield JSON.parse(payload) as StreamChunk;
      } catch {
        // partial or non-JSON keepalive — skip it
      }
    }
  }
}

export interface ChatRouteRound {
  text: string;
  reasoning: string;
  finishReason: string | undefined;
  usage: { costUsd?: number; tokens?: number } | undefined;
  /** The route's tool calls for the next step, as it builds them (ids synthesised when missing). */
  calls: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  /** True when the route would stop its tool loop after this round (no calls, or "stop"). */
  breaksLoop: boolean;
  /** The plan's error chunk, which the route turns into its `error` event. */
  error: { code?: string; message?: string } | null;
}

/** One round of the chat route's loop over a model stream (app/api/ai/chat/route.ts). */
export async function consumeLikeChatRoute(modelStream: ReadableStream<Uint8Array>, round = 0): Promise<ChatRouteRound> {
  let finishReason: string | undefined;
  let usage: ChatRouteRound["usage"];
  let text = "";
  let reasoning = "";
  const partialCalls = new Map<number, { id: string; name: string; args: string }>();
  for await (const chunk of readSse(modelStream)) {
    if (chunk.error) {
      return { text, reasoning, finishReason, usage, calls: [], breaksLoop: true, error: chunk.error };
    }
    const choice = chunk.choices?.[0];
    if (chunk.usage) usage = { costUsd: chunk.usage.cost, tokens: chunk.usage.total_tokens };
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (!delta) continue;
    const r = delta.reasoning ?? delta.reasoning_content;
    if (r) reasoning += r;
    if (delta.content) text += delta.content;
    if (delta.tool_calls) {
      for (const call of delta.tool_calls) {
        const acc = partialCalls.get(call.index) ?? { id: "", name: "", args: "" };
        if (call.id) acc.id = call.id;
        if (call.function?.name) acc.name = call.function.name;
        if (call.function?.arguments) acc.args += call.function.arguments;
        partialCalls.set(call.index, acc);
      }
    }
  }
  const breaksLoop = partialCalls.size === 0 || finishReason === "stop";
  const calls = [...partialCalls.values()]
    .filter((c) => c.name)
    .map((c, i) => ({
      id: c.id || `call_${round}_${i}`,
      type: "function" as const,
      function: { name: c.name, arguments: c.args || "{}" },
    }));
  return { text, reasoning, finishReason, usage, calls: breaksLoop ? [] : calls, breaksLoop, error: null };
}

/** app/api/flow/write/route.ts: the text it would stream to the editor. */
export async function consumeLikeFlowWrite(upstream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return out;
      try {
        const chunk = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) out += delta;
      } catch {
        /* a partial JSON frame — the next read completes it */
      }
    }
  }
  return out;
}

/** A byte stream of `text` cut every `cut` bytes (splits lines, JSON and multi-byte characters). */
export function bytesOf(text: string, cut = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += cut) controller.enqueue(bytes.slice(i, i + cut));
      controller.close();
    },
  });
}

/** Everything a stream carries, as text (to feed it to a second consumer at a different cut). */
export async function textOfStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}
