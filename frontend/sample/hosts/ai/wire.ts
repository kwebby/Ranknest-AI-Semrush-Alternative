/** Reading and writing the OpenAI and OpenRouter formats: messages, errors, token counts, and streams. */
import { createHash } from "node:crypto";
import { seeded } from "../../world";
import { priceOf } from "./models";

export type Provider = "openai" | "openrouter";
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export interface Message { role: "system" | "developer" | "user" | "assistant" | "tool"; content: unknown; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface ToolSpec { type: "function"; function: { name: string; description?: string; parameters?: { properties?: Record<string, unknown>; required?: string[] } } }
export interface ChatBody {
  model?: string; messages?: Message[]; stream?: boolean; tools?: ToolSpec[]; tool_choice?: unknown; reasoning?: unknown;
  max_tokens?: number; max_completion_tokens?: number; response_format?: { type?: string; json_schema?: { schema?: unknown } };
}

/** What the model answers with: text, tool calls, or both. */
export interface Reply { text: string; calls?: { name: string; args: Record<string, unknown> }[]; reasoning?: string }

/** A message's text, whether it's a string or a list of parts. */
export const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).filter(Boolean).join("\n") : "";
/** The images in a message, as data: URLs or addresses. */
export const imagesOf = (content: unknown): string[] =>
  Array.isArray(content) ? content.map((p) => (p as { image_url?: { url?: unknown } } | null)?.image_url?.url).filter((u): u is string => typeof u === "string") : [];

export const tokens = (text: string): number => Math.max(1, Math.round(text.length / 4));
const id = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, 24);

/** An error in each service's own format. */
export function failure(provider: Provider, status: number, message: string, type = "invalid_request_error", code: string | null = null): Response {
  return Response.json(provider === "openai" ? { error: { message, type, param: null, code } } : { error: { message, code: status } }, { status });
}
/** The error people see when they type "sample error". */
export const sampleFailure = (provider: Provider): Response =>
  failure(provider, 429, provider === "openai" ? "Rate limit reached for this demo model. Please try again in 20s." : "Rate limit exceeded for this demo model. Please try again shortly.", "rate_limit_error", "rate_limit_exceeded");

interface Numbers { prompt: number; answer: number; thinking: number; cost: number }
function count(body: ChatBody, reply: Reply): Numbers {
  const prompt = (body.messages ?? []).reduce((n, m) => n + tokens(textOf(m.content)) + imagesOf(m.content).length * 765 + (m.tool_calls ? tokens(JSON.stringify(m.tool_calls)) : 0) + 4, 0) + (body.tools ? tokens(JSON.stringify(body.tools)) : 0);
  const answer = tokens(reply.text + (reply.calls ? JSON.stringify(reply.calls) : "")), thinking = reply.reasoning ? tokens(reply.reasoning) : 0, price = priceOf(body.model ?? "");
  return { prompt, answer, thinking, cost: Math.round((prompt * price.in + (answer + thinking) * price.out) * 1e6) / 1e6 };
}
const usage = (provider: Provider, n: Numbers) => ({
  prompt_tokens: n.prompt, completion_tokens: n.answer + n.thinking, total_tokens: n.prompt + n.answer + n.thinking,
  prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: n.thinking },
  ...(provider === "openrouter" ? { cost: n.cost } : {}),
});

/** Cuts text at the most the request allows, as a real model would. */
function capped(body: ChatBody, reply: Reply): { reply: Reply; cut: boolean } {
  const most = body.max_completion_tokens ?? body.max_tokens;
  if (!most || reply.calls?.length || tokens(reply.text) <= most) return { reply, cut: false };
  return { reply: { ...reply, text: reply.text.slice(0, most * 4) }, cut: true };
}

const toolCalls = (reply: Reply, key: string): ToolCall[] | undefined =>
  reply.calls?.length ? reply.calls.map((c, i) => ({ id: `call_${id(`${key}|${i}|${c.name}`)}`, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) : undefined;

/** How long the made-up AI takes over a reply, next to its usual pace. Tests set it to 0. */
export const PACE = { ai: 1 };
const wait = (ms: number, signal?: AbortSignal | null): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(stopped(signal)); return; }
  if (!PACE.ai) { resolve(); return; }
  const onStop = () => { clearTimeout(timer); reject(stopped(signal)); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", onStop); resolve(); }, ms * PACE.ai);
  signal?.addEventListener("abort", onStop, { once: true });
});
const stopped = (signal?: AbortSignal | null): unknown => signal?.reason ?? new DOMException("This operation was aborted", "AbortError");

/** The whole reply at once, after a short wait. */
export async function whole(provider: Provider, body: ChatBody, full: Reply, signal?: AbortSignal | null): Promise<Response> {
  const { reply, cut } = capped(body, full), key = JSON.stringify(body.messages ?? []), calls = toolCalls(reply, key);
  await wait(250 + Math.min(1600, reply.text.length / 4), signal);
  return Response.json({
    id: `${provider === "openai" ? "chatcmpl" : "gen"}-${id(key)}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: body.model,
    choices: [{ index: 0, message: { role: "assistant", content: reply.text || null, refusal: null, ...(calls ? { tool_calls: calls } : {}) }, logprobs: null, finish_reason: calls ? "tool_calls" : cut ? "length" : "stop" }],
    usage: usage(provider, count(body, reply)),
  });
}

/** The reply as server-sent events, a few words at a time. It stops as soon as the app cancels. */
export function streamed(provider: Provider, body: ChatBody, full: Reply, signal?: AbortSignal | null): Response {
  const { reply, cut } = capped(body, full), key = JSON.stringify(body.messages ?? []), calls = toolCalls(reply, key), encoder = new TextEncoder();
  const base = { id: `${provider === "openai" ? "chatcmpl" : "gen"}-${id(key)}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model };
  const line = (data: unknown) => encoder.encode(`data: ${JSON.stringify(data)}\n\n`);
  const delta = (d: Record<string, unknown>, finish_reason: string | null = null) => line({ ...base, choices: [{ index: 0, delta: d, finish_reason }] });

  async function* events(stop: AbortSignal): AsyncGenerator<Uint8Array> {
    if (provider === "openrouter") yield encoder.encode(": OPENROUTER PROCESSING\n\n");
    await wait(280 + seeded(key.slice(-200)) * 320, stop);
    yield delta({ role: "assistant", content: "" });
    for (const piece of reply.reasoning?.match(/\S+\s*/g) ?? []) { yield delta({ reasoning: piece }); await wait(12, stop); }
    // Long answers speed up, so none takes more than about 8 seconds.
    const words = reply.text.match(/\s*\S+\s*/g) ?? [], each = Math.max(1, Math.ceil(words.length / 280));
    for (let i = 0; i < words.length; i += each) {
      const text = words.slice(i, i + each).join("");
      yield delta({ content: text });
      await wait(14 + seeded(`${i}|${text}`) * 16 + (/[.!?]\s*$/.test(text) ? 30 : 0) + (/\n\n/.test(text) ? 60 : 0), stop);
    }
    for (const [index, call] of (calls ?? []).entries()) {
      yield delta({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.function.name, arguments: "" } }] });
      for (const part of call.function.arguments.match(/[\s\S]{1,48}/g) ?? []) { await wait(10, stop); yield delta({ tool_calls: [{ index, function: { arguments: part } }] }); }
    }
    yield delta({}, calls ? "tool_calls" : cut ? "length" : "stop");
    yield line({ ...base, choices: [], usage: usage(provider, count(body, reply)) });
    yield encoder.encode("data: [DONE]\n\n");
  }

  const gone = new AbortController(), stop = signal ? AbortSignal.any([signal, gone.signal]) : gone.signal, it = events(stop);
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await it.next();
        if (next.done) controller.close(); else controller.enqueue(next.value);
      } catch (err) {
        // Cancelled by the reader: there's nobody left to tell. Cancelled by the request: the body fails, as with a real one.
        if (!gone.signal.aborted) controller.error(err);
      }
    },
    cancel() { gone.abort(); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" } });
}
