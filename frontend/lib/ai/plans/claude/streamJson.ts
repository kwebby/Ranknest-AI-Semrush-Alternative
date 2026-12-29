/**
 * "Use my Claude plan": Claude Code's stream-json in both directions.
 * Shapes from code.claude.com/docs/en/headless and the Agent SDK's
 * SDKUserMessage / SDKAssistantMessage / SDKPartialAssistantMessage / SDKResultMessage.
 *
 * IN (one JSONL user message on stdin): stream-json input carries user turns only, so the caller's
 * conversation is flattened into ONE user message. Earlier turns come first under "Earlier in this
 * conversation:", each labelled, then the final user message. Every original text part stays its own
 * text block; every picture is a base64 image block placed before the text of its own message. A `file`
 * part, a web picture or a picture type the Messages API does not take is refused ('unsupported-input')
 * before anything runs. System messages become the system prompt file's text, with the JSON schema, when
 * a caller asked for one, written after it in words (Claude Code has no response_format in print mode).
 *
 * RanknestAI's messages (lib/ai/provider.ts ChatMessage) are text, or OpenAI-style content parts when a
 * caller sends pictures (data: URLs). Its `tool` role and assistant tool calls (only in a history that
 * began on another source; the Claude plan itself never runs tools) are kept as labelled text.
 *
 * OUT (newline-delimited events): `system/init`, `system/api_retry` (progress and the error vocabulary),
 * `stream_event` text deltas, whole `assistant` messages, and the final `result`.
 *
 * Server-only.
 */

import { claudeError, MESSAGES } from "./errors";

/* ───────────── request ───────────── */

/** One message as callers build it: ChatMessage, or the same with OpenAI content parts. */
export interface ClaudeMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null | readonly unknown[];
  tool_calls?: readonly { function?: { name?: string } }[];
}

export interface ClaudeChatRequest {
  messages: readonly ClaudeMessage[];
  /** → CLAUDE_CODE_MAX_OUTPUT_TOKENS. */
  maxTokens?: number;
  /** A JSON schema, sent in words after the system text. */
  jsonSchema?: { name: string; schema: unknown };
  /** Text as it arrives (each piece exactly once). */
  onDelta?(text: string): void;
  /** Plain-words progress while Claude Code retries by itself. */
  onProgress?(line: string): void;
}

export type ClaudeBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

export interface ClaudePrompt {
  /** The system prompt file's text. */
  system: string;
  /** The stdin line (JSONL, newline-terminated). */
  stdin: string;
  blocks: ClaudeBlock[];
  imageCount: number;
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
  "image/gif": "image/gif",
  "image/webp": "image/webp",
};

/** Used when the caller sent no system text: Claude Code's own agent prompt must still be replaced. */
export const EMPTY_SYSTEM = "You are a helpful assistant.";

/** The words that carry a JSON schema to Claude Code. */
export function schemaInstruction(schema: { name: string; schema: unknown }): string {
  return [
    `Reply with one JSON object that follows the JSON Schema named ${schema.name}.`,
    "Reply with the JSON object only: no prose before or after it, no code fence.",
    "",
    `JSON Schema ${schema.name}:`,
    JSON.stringify(schema.schema),
  ].join("\n");
}

function imageBlock(url: string): ClaudeBlock {
  const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  if (!m) {
    if (/^https?:/i.test(url)) throw claudeError("unsupported-input", MESSAGES.webImage);
    throw claudeError("unsupported-input", MESSAGES.imageType);
  }
  const mediaType = MEDIA_TYPES[m[1].trim().toLowerCase()];
  if (!mediaType) throw claudeError("unsupported-input", MESSAGES.imageType);
  return { type: "image", source: { type: "base64", media_type: mediaType, data: m[2].replace(/\s+/g, "") } };
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** One content part: its text, its picture, or a refusal. */
function partOf(part: unknown): { text?: string; image?: ClaudeBlock } {
  if (typeof part === "string") return { text: part };
  if (!isRec(part)) return {};
  if (part.type === "text") return { text: typeof part.text === "string" ? part.text : "" };
  if (part.type === "image_url") {
    const iu = part.image_url;
    const url = typeof iu === "string" ? iu : isRec(iu) && typeof iu.url === "string" ? iu.url : "";
    return { image: imageBlock(url) };
  }
  if (part.type === "file" || part.type === "input_file") throw claudeError("unsupported-input", MESSAGES.pdf);
  return {};
}

/** One message's content as blocks: its pictures first, then its text parts (empty ones dropped). */
function messageBlocks(m: ClaudeMessage): ClaudeBlock[] {
  const images: ClaudeBlock[] = [];
  const texts: ClaudeBlock[] = [];
  const content = m.content;
  if (typeof content === "string") {
    if (content) texts.push({ type: "text", text: content });
  } else if (Array.isArray(content)) {
    for (const raw of content) {
      const p = partOf(raw);
      if (p.image) images.push(p.image);
      if (p.text) texts.push({ type: "text", text: p.text });
    }
  }
  if (m.role === "assistant" && m.tool_calls?.length) {
    const names = m.tool_calls.map((c) => c.function?.name).filter((n): n is string => !!n);
    if (names.length) texts.push({ type: "text", text: `(Used: ${names.join(", ")})` });
  }
  return [...images, ...texts];
}

function systemText(content: ClaudeMessage["content"]): { text: string; images: ClaudeBlock[] } {
  if (typeof content === "string") return { text: content, images: [] };
  if (!Array.isArray(content)) return { text: "", images: [] };
  const texts: string[] = [];
  const images: ClaudeBlock[] = [];
  for (const raw of content) {
    const p = partOf(raw);
    if (p.text) texts.push(p.text);
    if (p.image) images.push(p.image);
  }
  return { text: texts.join(""), images };
}

const LABEL: Record<ClaudeMessage["role"], string> = {
  system: "System:",
  user: "User:",
  assistant: "Assistant:",
  tool: "Tool result:",
};

/** The caller's request as Claude Code's system text and one stdin user message. Throws on bad input. */
export function buildClaudePrompt(req: Pick<ClaudeChatRequest, "messages" | "jsonSchema">): ClaudePrompt {
  const systemParts: string[] = [];
  const systemImages: ClaudeBlock[] = [];
  const turns = req.messages.filter((m) => {
    if (m.role !== "system") return true;
    const s = systemText(m.content);
    if (s.text.trim()) systemParts.push(s.text);
    systemImages.push(...s.images);
    return false;
  });
  if (req.jsonSchema) systemParts.push(schemaInstruction(req.jsonSchema));
  const system = systemParts.join("\n\n").trim() || EMPTY_SYSTEM;

  const last = turns.at(-1);
  const finalTurn = last && last.role === "user" ? last : null;
  const earlier = finalTurn ? turns.slice(0, -1) : turns;

  const blocks: ClaudeBlock[] = [...systemImages];
  if (earlier.length) {
    blocks.push({ type: "text", text: "Earlier in this conversation:" });
    for (const m of earlier) {
      const content = messageBlocks(m);
      if (!content.length) continue;
      blocks.push({ type: "text", text: LABEL[m.role] });
      blocks.push(...content);
    }
    if (finalTurn) blocks.push({ type: "text", text: "Now the user says:" });
  }
  if (finalTurn) blocks.push(...messageBlocks(finalTurn));
  if (!blocks.some((b) => b.type === "text")) blocks.push({ type: "text", text: "Reply to the request above." });

  const line = { type: "user", message: { role: "user", content: blocks }, parent_tool_use_id: null };
  return {
    system,
    stdin: JSON.stringify(line) + "\n",
    blocks,
    imageCount: blocks.filter((b) => b.type === "image").length,
  };
}

/* ───────────── output events ───────────── */

/** Token counts only: `total_cost_usd` is a notional API price and a plan call costs the app $0. */
export interface ClaudeUsage {
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
}

export type ClaudeEvent =
  | { kind: "init"; model: string | null; version: string | null }
  | { kind: "retry"; category: string; attempt: number | null; maxRetries: number | null; httpStatus: number | null }
  | { kind: "message-start" }
  | { kind: "delta"; text: string }
  | { kind: "assistant"; text: string; stopReason: string | null; error: string | null }
  | {
      kind: "result";
      isError: boolean;
      subtype: string;
      text: string | null;
      errors: string[];
      stopReason: string | null;
      httpStatus: number | null;
      usage: ClaudeUsage | undefined;
    }
  | { kind: "other" };

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Anthropic usage → token counts, with NO cost. */
export function mapClaudeUsage(value: unknown): ClaudeUsage | undefined {
  if (!isRec(value)) return undefined;
  const input = num(value.input_tokens);
  const output = num(value.output_tokens);
  const cacheRead = num(value.cache_read_input_tokens);
  const cacheWrite = num(value.cache_creation_input_tokens);
  if (input === null && output === null) return undefined;
  const usage: ClaudeUsage = {};
  usage.promptTokens = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  if (output !== null) usage.completionTokens = output;
  if (cacheRead !== null && cacheRead > 0) usage.cachedTokens = cacheRead;
  if (cacheWrite !== null && cacheWrite > 0) usage.cacheWriteTokens = cacheWrite;
  return usage;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (isRec(b) && b.type === "text" && typeof b.text === "string" ? b.text : "")).join("");
}

/** One stdout line as an event; null when the line is not JSON (a stray log line). */
export function parseClaudeLine(line: string): ClaudeEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return { kind: "other" };
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRec(json)) return null;
  const type = json.type;
  if (type === "system") {
    if (json.subtype === "init")
      return { kind: "init", model: str(json.model), version: str(json.claude_code_version) };
    if (json.subtype === "api_retry")
      return {
        kind: "retry",
        category: str(json.error) ?? "unknown",
        attempt: num(json.attempt),
        maxRetries: num(json.max_retries),
        httpStatus: num(json.error_status),
      };
    return { kind: "other" };
  }
  if (type === "stream_event" && isRec(json.event)) {
    if (json.parent_tool_use_id) return { kind: "other" };
    const event = json.event;
    if (event.type === "message_start") return { kind: "message-start" };
    if (
      event.type === "content_block_delta" &&
      isRec(event.delta) &&
      event.delta.type === "text_delta" &&
      typeof event.delta.text === "string"
    )
      return { kind: "delta", text: event.delta.text };
    return { kind: "other" };
  }
  if (type === "assistant" && isRec(json.message)) {
    if (json.parent_tool_use_id) return { kind: "other" };
    return {
      kind: "assistant",
      text: textOf(json.message.content),
      stopReason: str(json.message.stop_reason),
      error: str(json.error),
    };
  }
  if (type === "result") {
    const errors = Array.isArray(json.errors) ? json.errors.filter((e): e is string => typeof e === "string") : [];
    return {
      kind: "result",
      isError: json.is_error === true,
      subtype: str(json.subtype) ?? "unknown",
      text: str(json.result),
      errors,
      stopReason: str(json.stop_reason),
      httpStatus: num(json.api_error_status),
      usage: mapClaudeUsage(json.usage),
    };
  }
  return { kind: "other" };
}

const MAX_LINE = 32 * 1024 * 1024;

/**
 * Collects a run's stdout. Text reaches `onDelta` once: as `stream_event` deltas when Claude Code sends
 * them, else each whole assistant message's text when it arrives.
 */
export class ClaudeStream {
  private buffer = "";
  private streamedThisMessage = false;
  private readonly onDelta: ((text: string) => void) | undefined;
  private readonly onEvent: ((event: ClaudeEvent) => void) | undefined;
  /** Every assistant message's text, in order (the reply when a result carries none). */
  readonly assistantTexts: string[] = [];
  result: Extract<ClaudeEvent, { kind: "result" }> | null = null;
  lastAssistant: Extract<ClaudeEvent, { kind: "assistant" }> | null = null;
  lastRetry: Extract<ClaudeEvent, { kind: "retry" }> | null = null;
  init: Extract<ClaudeEvent, { kind: "init" }> | null = null;
  /** Lines that were not JSON (a sign of a Claude Code that ignored the output format). */
  strayLines = 0;
  events = 0;

  constructor(onDelta?: (text: string) => void, onEvent?: (event: ClaudeEvent) => void) {
    this.onDelta = onDelta;
    this.onEvent = onEvent;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      this.line(line);
      nl = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > MAX_LINE) {
      this.buffer = "";
      this.strayLines++;
    }
  }

  end(): void {
    if (this.buffer.trim()) this.line(this.buffer);
    this.buffer = "";
  }

  private line(line: string): void {
    const event = parseClaudeLine(line);
    if (!event) {
      this.strayLines++;
      return;
    }
    if (event.kind === "other") return;
    this.events++;
    switch (event.kind) {
      case "init":
        this.init = event;
        break;
      case "retry":
        this.lastRetry = event;
        break;
      case "message-start":
        this.streamedThisMessage = false;
        break;
      case "delta":
        if (event.text) {
          this.streamedThisMessage = true;
          this.onDelta?.(event.text);
        }
        break;
      case "assistant":
        this.lastAssistant = event;
        // An assistant message with `error` set is Claude Code reporting a failure ("Not logged in ·
        // Please run /login"): its words go to the classifier, never into the reply or the stream.
        if (event.text && !event.error) {
          this.assistantTexts.push(event.text);
          if (!this.streamedThisMessage) this.onDelta?.(event.text);
        }
        this.streamedThisMessage = false;
        break;
      case "result":
        this.result = event;
        break;
    }
    this.onEvent?.(event);
  }

  /** The reply text of a successful run ('' when there is none). */
  replyText(): string {
    const r = this.result;
    if (r && !r.isError && typeof r.text === "string" && r.text) return r.text;
    return this.assistantTexts.join("");
  }

  /** 'length' when the answer stopped at the output limit, else 'stop'. */
  finishReason(): "length" | "stop" {
    const stops = [this.result?.stopReason, this.lastAssistant?.stopReason];
    return stops.includes("max_tokens") ? "length" : "stop";
  }
}
