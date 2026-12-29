/**
 * One call on the ChatGPT plan: RanknestAI's chat messages mapped to the Codex backend's Responses API
 * and streamed back over SSE.
 *
 * REQUEST MAPPING
 *   system messages      joined into `instructions`; after a 400 naming `instructions` (the backend
 *                        wants its own), a `developer` input item instead, remembered for the session
 *   user / assistant     `message` input items: input_text / output_text; images as `input_image` (data:
 *                        URLs only) before the text of the same message; a web image or a file part is
 *                        refused with 'unsupported-input' before any network call
 *   assistant tool_calls one `function_call` item per call ({call_id, name, arguments}, after the text)
 *   tool                 `function_call_output` ({call_id: tool_call_id, output})
 *                        No item ids are sent: `store: false` keeps nothing to refer to.
 *   tools                [{type:"function", name, description, parameters, strict:false}] (the flat
 *                        Responses shape of lib/ai/tools ToolSpec), `tool_choice` auto/none or
 *                        {type:"function", name}, `parallel_tool_calls: true` (false after a 400 naming
 *                        it, for the session). Without tools: `tools: []`, `tool_choice:
 *                        "auto"`, `parallel_tool_calls: false`.
 *   jsonSchema           `text.format` json_schema (strict) → json_object → none, stepping down only on
 *                        a rejection before any output (no RanknestAI caller asks for it today)
 *   maxTokens            `max_output_tokens` (Codex never sends it: a 400 naming it drops it for the
 *                        session)
 *   reasoning            `reasoning: { effort }` only when asked; dropped for the call on a 400 naming it
 *   temperature          never sent
 * Always `store: false`, `stream: true`, `include: []`, `redirect: 'error'`; the Authorization header goes
 * to the Codex host only.
 *
 * RECOVERY (before any output reached the caller): a 401 refreshes the sign-in once (force) and
 * retries, a second 401 signs out; a usage-limit 429 is retried once after 2 s (it sometimes fires
 * wrongly), then 'plan-limit'. Nothing is retried once answer text or a tool call has been delivered.
 * The caller's abort rejects with its reason. Server-only.
 */

import type { PlanErrorCode } from "../types";
import { isPlanError } from "../types";
import { ORIGINATOR, RESPONSES_URL, USAGE_LIMIT_RETRY_MS, isOpenAiUrl, userAgentFor } from "./constants";
import {
  MESSAGES,
  errorFields,
  errorFromFetch,
  errorFromFields,
  errorFromHttp,
  isUsageLimit,
  planError,
  type ErrorFields,
} from "./errors";
import type { FetchLike } from "./oauth";
import { ResponsesEventReader, readResponsesStream, type ResponsesUsage } from "./sse";
import type { PlanTokenBundle, TokenStore } from "./tokenStore";
import { ChatSseTranslator, errorLines } from "./translate";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/* ── Request shapes ─────────────────────────────────────────────────────────────────────────── */

/** A chat message as RanknestAI builds them (lib/ai/provider ChatMessage), content parts allowed. */
export interface CodexMessage {
  role: string;
  /** A string, null, or OpenAI content parts ({type:"text"} / {type:"image_url"} / {type:"file"}). */
  content?: unknown;
  tool_call_id?: string;
  tool_calls?: readonly { id: string; type?: string; function: { name: string; arguments: string } }[];
}

/** lib/ai/tools ToolSpec, structurally (chat-completions nests the definition under `function`). */
export interface CodexToolSpec {
  type: "function";
  function: { name: string; description?: string; parameters?: unknown };
}

export type CodexToolChoice = "auto" | "none" | "required" | { type: "function"; function: { name: string } };

export type ResponseFormatMode = "json_schema" | "json_object" | "none";

export interface CodexRequest {
  messages: readonly CodexMessage[];
  maxTokens?: number;
  jsonSchema?: { name: string; schema: unknown; strict?: boolean };
  reasoning?: { effort?: string };
  tools?: readonly CodexToolSpec[];
  toolChoice?: CodexToolChoice;
  onDelta?: (delta: string) => void;
  onProgress?: (line: string) => void;
}

export interface CodexReply {
  content: string;
  /** The bare slug that was sent. */
  model: string;
  responseFormat: ResponseFormatMode;
  usage?: ResponsesUsage;
  finishReason?: string;
}

/** What this session learned the backend refuses (kept for the server's lifetime). */
export interface CodexQuirks {
  instructionsAsDeveloper: boolean;
  noMaxOutputTokens: boolean;
  noParallelToolCalls: boolean;
}

export function freshQuirks(): CodexQuirks {
  return { instructionsAsDeveloper: false, noMaxOutputTokens: false, noParallelToolCalls: false };
}

/** The OpenRouter-style format ladder, starting where the request allows. */
export function responseFormatLadder(req: Pick<CodexRequest, "jsonSchema">): ResponseFormatMode[] {
  if (!req.jsonSchema) return ["none"];
  if (req.jsonSchema.strict === false) return ["json_object", "none"];
  return ["json_schema", "json_object", "none"];
}

/* ── Body ───────────────────────────────────────────────────────────────────────────────────── */

/** The text of a message's content (text parts joined; images and files ignored). */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (isRec(p) && p.type === "text" && typeof p.text === "string" ? p.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** Responses API efforts ('minimal' has no Codex equivalent; 'none' = no reasoning). */
function effortOf(effort: string | undefined): string | null {
  const e = (effort ?? "").trim().toLowerCase();
  if (!e || e === "none") return null;
  return e === "minimal" ? "low" : e;
}

/** A schema name the Responses API accepts (^[A-Za-z0-9_-]{1,64}$). */
function schemaName(name: string): string {
  const clean = name.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 64);
  return clean || "reply";
}

function contentItems(content: unknown, role: "user" | "assistant"): Rec[] {
  const textType = role === "assistant" ? "output_text" : "input_text";
  if (typeof content === "string") return content ? [{ type: textType, text: content }] : [];
  if (!Array.isArray(content)) return [];
  const images: Rec[] = [];
  const texts: Rec[] = [];
  for (const part of content) {
    if (!isRec(part)) continue;
    if (part.type === "text") {
      if (typeof part.text === "string" && part.text) texts.push({ type: textType, text: part.text });
    } else if (part.type === "image_url") {
      if (role === "assistant") continue;
      const image = isRec(part.image_url) ? part.image_url : {};
      const url = typeof image.url === "string" ? image.url : "";
      if (!url.startsWith("data:image/")) throw planError("unsupported-input", MESSAGES.webImage);
      const item: Rec = { type: "input_image", image_url: url };
      const detail = image.detail;
      if (detail === "low" || detail === "high" || detail === "auto") item.detail = detail;
      images.push(item);
    } else {
      throw planError("unsupported-input", MESSAGES.pdf);
    }
  }
  return [...images, ...texts];
}

function toolChoiceOf(choice: CodexToolChoice | undefined): unknown {
  if (!choice) return "auto";
  if (typeof choice === "string") return choice;
  return { type: "function", name: choice.function.name };
}

/** The Responses body for one attempt. Throws 'unsupported-input' for a file part or a web image. */
export function buildResponsesBody(
  model: string,
  req: CodexRequest,
  o: { format: ResponseFormatMode; includeReasoning: boolean; quirks: CodexQuirks },
): Rec {
  const system = req.messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => textOf(m.content))
    .filter((t) => t.trim())
    .join("\n\n");
  const input: Rec[] = [];
  if (system && o.quirks.instructionsAsDeveloper)
    input.push({ type: "message", role: "developer", content: [{ type: "input_text", text: system }] });
  for (const m of req.messages) {
    if (m.role === "tool") {
      input.push({ type: "function_call_output", call_id: m.tool_call_id ?? "", output: textOf(m.content) });
      continue;
    }
    if (m.role !== "user" && m.role !== "assistant") continue;
    const content = contentItems(m.content, m.role);
    if (content.length) input.push({ type: "message", role: m.role, content });
    if (m.role === "assistant" && m.tool_calls?.length) {
      for (const call of m.tool_calls) {
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments || "{}",
        });
      }
    }
  }
  const body: Rec = { model };
  if (system && !o.quirks.instructionsAsDeveloper) body.instructions = system;
  body.input = input;
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      type: "function",
      name: t.function.name,
      description: t.function.description ?? "",
      parameters: t.function.parameters ?? { type: "object", properties: {} },
      strict: false,
    }));
    body.tool_choice = toolChoiceOf(req.toolChoice);
    body.parallel_tool_calls = !o.quirks.noParallelToolCalls;
  } else {
    body.tools = [];
    body.tool_choice = "auto";
    body.parallel_tool_calls = false;
  }
  body.store = false;
  body.stream = true;
  body.include = [];
  if (o.format === "json_schema" && req.jsonSchema) {
    body.text = {
      format: {
        type: "json_schema",
        name: schemaName(req.jsonSchema.name),
        schema: req.jsonSchema.schema,
        strict: req.jsonSchema.strict !== false,
      },
    };
  } else if (o.format === "json_object") {
    body.text = { format: { type: "json_object" } };
  }
  const effort = o.includeReasoning ? effortOf(req.reasoning?.effort) : null;
  if (effort) body.reasoning = { effort };
  if (!o.quirks.noMaxOutputTokens && req.maxTokens !== undefined && req.maxTokens > 0)
    body.max_output_tokens = Math.max(16, Math.floor(req.maxTokens));
  return body;
}

/* ── The call ───────────────────────────────────────────────────────────────────────────────── */

const names = (f: ErrorFields, re: RegExp): boolean => re.test(f.text) || re.test(f.param ?? "");
const NAMES_MAX_TOKENS = /max_output_tokens/;
const NAMES_REASONING = /reasoning/;
const NAMES_FORMAT = /text\.format|json_schema|json_object|response_format|\bformat\b/;
const NAMES_INSTRUCTIONS = /instructions/;
const NAMES_PARALLEL = /parallel_tool_calls/;

export interface CodexCallDeps {
  fetch: FetchLike;
  tokens: TokenStore;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  appVersion(): string;
  quirks: CodexQuirks;
}

function headersFor(bundle: PlanTokenBundle, appVersion: string): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${bundle.accessToken}`,
    originator: ORIGINATOR,
    "user-agent": userAgentFor(appVersion),
    accept: "text/event-stream",
    "content-type": "application/json",
  };
  if (bundle.accountId) headers["chatgpt-account-id"] = bundle.accountId;
  return headers;
}

async function drain(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

type ReadResult<T> = { ok: true; value: T } | { ok: false; failed: ErrorFields; delivered: boolean };

/**
 * The recovery ladder shared by complete() and stream(): everything up to the moment `read` commits to
 * a reply. `read` consumes a 200's body and either returns the value, reports a failure event (so the
 * ladder can retry while nothing was delivered), or throws a PlanError.
 */
async function runCodex<T>(
  deps: CodexCallDeps,
  model: string,
  req: CodexRequest,
  signal: AbortSignal | undefined,
  read: (body: ReadableStream<Uint8Array>, attempt: { format: ResponseFormatMode }) => Promise<ReadResult<T>>,
): Promise<T> {
  if (!isOpenAiUrl(RESPONSES_URL)) throw planError("internal", MESSAGES.badReply);
  const ladder = responseFormatLadder(req);
  let step = 0;
  let includeReasoning = !!effortOf(req.reasoning?.effort);
  let forceRefresh = false;
  let authRetried = false;
  let limitRetried = false;
  const ctx = (): { model: string; now: number } => ({ model, now: deps.now() });

  for (;;) {
    if (signal?.aborted) throw signal.reason;
    const bundle = await deps.tokens.fresh({ force: forceRefresh });
    forceRefresh = false;
    const body = buildResponsesBody(model, req, { format: ladder[step], includeReasoning, quirks: deps.quirks });
    let res: Response;
    try {
      res = await deps.fetch(RESPONSES_URL, {
        method: "POST",
        headers: headersFor(bundle, deps.appVersion()),
        body: JSON.stringify(body),
        redirect: "error",
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      throw errorFromFetch(err);
    }

    if (res.status === 401) {
      await drain(res);
      if (!authRetried) {
        authRetried = true;
        forceRefresh = true;
        continue;
      }
      await deps.tokens.clear();
      throw planError("signed-out-by-provider", MESSAGES.signedOut, { httpStatus: 401 });
    }

    if (!res.ok) {
      const text = await drain(res);
      if (signal?.aborted) throw signal.reason;
      const f = errorFields(text);
      if (res.status === 429 && isUsageLimit(f) && !limitRetried) {
        limitRetried = true;
        req.onProgress?.("Your ChatGPT plan says its limit is reached; trying once more…");
        await deps.sleep(USAGE_LIMIT_RETRY_MS, signal);
        continue;
      }
      if (res.status === 400 || res.status === 422) {
        if ("max_output_tokens" in body && names(f, NAMES_MAX_TOKENS)) {
          deps.quirks.noMaxOutputTokens = true;
          continue;
        }
        if (body.reasoning && names(f, NAMES_REASONING)) {
          includeReasoning = false;
          continue;
        }
        if (body.text && step < ladder.length - 1 && names(f, NAMES_FORMAT)) {
          step++;
          continue;
        }
        if (body.instructions && names(f, NAMES_INSTRUCTIONS)) {
          deps.quirks.instructionsAsDeveloper = true;
          continue;
        }
        if (body.parallel_tool_calls === true && names(f, NAMES_PARALLEL)) {
          deps.quirks.noParallelToolCalls = true;
          continue;
        }
      }
      throw errorFromHttp(res.status, text, ctx());
    }

    if (!res.body) throw planError("internal", MESSAGES.badReply);
    let result: ReadResult<T>;
    try {
      result = await read(res.body, { format: ladder[step] });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      if (isPlanError(err)) throw err;
      throw planError("network", MESSAGES.interrupted);
    }
    if (signal?.aborted) throw signal.reason;
    if (result.ok) return result.value;
    const f = result.failed;
    if (!result.delivered) {
      if (body.text && step < ladder.length - 1 && names(f, NAMES_FORMAT) && !isUsageLimit(f)) {
        step++;
        continue;
      }
      if (isUsageLimit(f) && !limitRetried) {
        limitRetried = true;
        await deps.sleep(USAGE_LIMIT_RETRY_MS, signal);
        continue;
      }
    }
    throw errorFromFields(f, ctx());
  }
}

/** One call on the plan, the whole reply collected (complete()). `model` is the bare slug. */
export async function codexChat(
  deps: CodexCallDeps,
  model: string,
  req: CodexRequest,
  signal?: AbortSignal,
): Promise<CodexReply> {
  return runCodex(deps, model, req, signal, async (body, attempt) => {
    const outcome = await readResponsesStream(body, { onDelta: req.onDelta });
    if (outcome.failed) return { ok: false, failed: outcome.failed, delivered: outcome.delivered };
    if (!outcome.finished) throw planError("network", MESSAGES.interrupted);
    if (!outcome.content && outcome.finishReason === "stop") throw planError("internal", MESSAGES.badReply);
    const reply: CodexReply = { content: outcome.content, model, responseFormat: attempt.format };
    if (outcome.usage) reply.usage = outcome.usage;
    if (outcome.finishReason) reply.finishReason = outcome.finishReason;
    return { ok: true, value: reply };
  });
}

/**
 * One call on the plan as an OpenAI chat-completions SSE body (stream()). The recovery ladder runs until
 * the first answer text or tool call (or a finished reply) arrives; failures before that throw a
 * PlanError. After that the body streams live, and a failure ends it with an error chunk then [DONE].
 */
export async function codexStream(
  deps: CodexCallDeps,
  model: string,
  req: CodexRequest,
  signal?: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  return runCodex(deps, model, req, signal, async (body) => {
    const events = new ResponsesEventReader(body);
    const tr = new ChatSseTranslator({ model });
    const early: string[] = [];
    try {
      while (!tr.delivered && !tr.finished) {
        const ev = await events.next();
        if (!ev) break;
        early.push(...tr.push(ev));
      }
    } catch (err) {
      events.cancel();
      throw err;
    }
    if (tr.failed) {
      events.cancel();
      return { ok: false, failed: tr.failed, delivered: false };
    }
    if (!tr.finished && !tr.delivered) {
      events.cancel();
      throw planError("network", MESSAGES.interrupted);
    }
    if (!tr.delivered && tr.finishReason === "stop") {
      events.cancel();
      throw planError("internal", MESSAGES.badReply);
    }
    return { ok: true, value: chatStream(events, tr, early, { model, now: deps.now, signal }) };
  });
}

function chatStream(
  events: ResponsesEventReader,
  tr: ChatSseTranslator,
  early: string[],
  o: { model: string; now: () => number; signal?: AbortSignal },
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let closed = false;
  const endWith = (controller: ReadableStreamDefaultController<Uint8Array>, lines: string[]): void => {
    for (const line of lines) controller.enqueue(encoder.encode(line));
    closed = true;
    controller.close();
    events.cancel();
  };
  const fail = (code: PlanErrorCode, message: string): string[] => errorLines({ code, message });
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (tr.finished) return endWith(controller, early);
      for (const line of early) controller.enqueue(encoder.encode(line));
    },
    // Keeps reading until an event yields something to send: a pull that enqueues nothing is not
    // called again by the stream, which would leave the reader waiting forever (many Responses events,
    // e.g. function_call_arguments.done after its deltas, add nothing).
    async pull(controller) {
      for (;;) {
        if (closed) return;
        let ev;
        try {
          ev = await events.next();
        } catch {
          if (closed) return;
          if (o.signal?.aborted) {
            closed = true;
            events.cancel();
            controller.error(o.signal.reason);
            return;
          }
          return endWith(controller, fail("network", MESSAGES.interrupted));
        }
        if (closed) return;
        if (!ev) return endWith(controller, fail("network", MESSAGES.interrupted));
        const lines = tr.push(ev);
        if (tr.failed) {
          const err = errorFromFields(tr.failed, { model: o.model, now: o.now() });
          return endWith(controller, [...lines, ...fail(err.code, err.message)]);
        }
        if (tr.finished) return endWith(controller, lines);
        if (!lines.length) continue;
        for (const line of lines) controller.enqueue(encoder.encode(line));
        return;
      }
    },
    cancel() {
      closed = true;
      events.cancel();
    },
  });
}
