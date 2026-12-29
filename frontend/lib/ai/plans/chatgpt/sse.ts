/**
 * Reads the Codex backend's Responses stream:
 *   response.output_text.delta   → the answer text (onDelta)
 *   response.completed           → usage, the model, done ('stop')
 *   response.incomplete          → done with incomplete_details.reason ('max_output_tokens' → 'length')
 *   response.failed / error      → the error's fields (the caller maps them, errors.ts)
 * Thinking text (reasoning_* events) never reaches the answer. Usage carries no cost: a plan call is $0.
 *
 * `ResponsesEventReader` is the event framing both readers share: this one-shot reader (complete())
 * and the chat-completions translator (translate.ts, stream()). Server-only.
 */

import { errorFields, type ErrorFields } from "./errors";
import { SseParser } from "./sseParser";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** One Responses event: its JSON, with `type` taken from the JSON or else the SSE `event:` name. */
export type ResponsesEvent = Rec & { type: string };

/** Pulls parsed events off a Responses SSE body, one at a time. `cancel()` ends a pending read at once. */
export class ResponsesEventReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private readonly queue: ResponsesEvent[] = [];
  private readonly parser: SseParser;
  private ended = false;

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
    this.parser = new SseParser((event) => {
      const data = event.data.trim();
      if (!data || data === "[DONE]") return;
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      if (!isRec(json)) return;
      const type = typeof json.type === "string" ? json.type : (event.event ?? "");
      this.queue.push({ ...json, type });
    });
  }

  /** The next event, or null at the end of the body. Throws when the body errors (a dropped connection). */
  async next(): Promise<ResponsesEvent | null> {
    for (;;) {
      const queued = this.queue.shift();
      if (queued) return queued;
      if (this.ended) return null;
      const { done, value } = await this.reader.read();
      if (done) {
        this.parser.feed(this.decoder.decode());
        this.parser.end();
        this.ended = true;
        continue;
      }
      this.parser.feed(this.decoder.decode(value, { stream: true }));
    }
  }

  cancel(): void {
    this.ended = true;
    this.queue.length = 0;
    void this.reader.cancel().catch(() => undefined);
  }
}

export interface ResponsesUsage {
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

export interface StreamOutcome {
  content: string;
  /** A terminal event arrived (completed or incomplete). */
  finished: boolean;
  finishReason?: string;
  usage?: ResponsesUsage;
  model?: string;
  failed?: ErrorFields;
  /** At least one output delta was delivered (no retry after this). */
  delivered: boolean;
}

/** Responses usage → the app's usage (no cost). */
export function mapResponsesUsage(value: unknown): ResponsesUsage | undefined {
  if (!isRec(value)) return undefined;
  const usage: ResponsesUsage = {};
  const input = num(value.input_tokens);
  const output = num(value.output_tokens);
  if (input !== undefined) usage.promptTokens = input;
  if (output !== undefined) usage.completionTokens = output;
  const inDetails = isRec(value.input_tokens_details) ? value.input_tokens_details : undefined;
  const cached = num(inDetails?.cached_tokens);
  if (cached !== undefined) usage.cachedTokens = cached;
  const outDetails = isRec(value.output_tokens_details) ? value.output_tokens_details : undefined;
  const reasoning = num(outDetails?.reasoning_tokens);
  if (reasoning !== undefined) usage.reasoningTokens = reasoning;
  return usage;
}

/** The answer text of a finished response object (`output[].content[]` of type output_text). */
export function outputTextOf(response: unknown): string {
  if (!isRec(response) || !Array.isArray(response.output)) return "";
  let text = "";
  for (const item of response.output) {
    if (!isRec(item) || item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (isRec(part) && part.type === "output_text" && typeof part.text === "string") text += part.text;
    }
  }
  return text;
}

/** `incomplete_details.reason` → a chat-completions finish reason. */
export function incompleteReason(response: unknown): string {
  const r = isRec(response) ? response : {};
  const details = isRec(r.incomplete_details) ? r.incomplete_details : {};
  const reason = typeof details.reason === "string" ? details.reason : "unknown";
  return reason === "max_output_tokens" ? "length" : reason;
}

export async function readResponsesStream(
  body: ReadableStream<Uint8Array>,
  o: { onDelta?: (delta: string) => void },
): Promise<StreamOutcome> {
  const out: StreamOutcome = { content: "", finished: false, delivered: false };
  const finishWith = (response: unknown, reason: string): void => {
    out.finished = true;
    out.finishReason = reason;
    if (isRec(response)) {
      const usage = mapResponsesUsage(response.usage);
      if (usage) out.usage = usage;
      if (typeof response.model === "string") out.model = response.model;
      if (!out.content) {
        const text = outputTextOf(response);
        if (text) {
          out.content = text;
          out.delivered = true;
          o.onDelta?.(text);
        }
      }
    }
  };
  const events = new ResponsesEventReader(body);
  try {
    for (;;) {
      const json = await events.next();
      if (!json) break;
      switch (json.type) {
        case "response.output_text.delta":
          if (typeof json.delta === "string" && json.delta) {
            out.content += json.delta;
            out.delivered = true;
            o.onDelta?.(json.delta);
          }
          continue;
        case "response.created":
        case "response.in_progress":
          if (isRec(json.response) && typeof json.response.model === "string") out.model = json.response.model;
          continue;
        case "response.completed":
          finishWith(json.response, "stop");
          return out;
        case "response.incomplete":
          finishWith(isRec(json.response) ? json.response : {}, incompleteReason(json.response));
          return out;
        case "response.failed":
        case "error":
          out.failed = errorFields(json);
          return out;
      }
    }
  } finally {
    events.cancel();
  }
  return out;
}
