/**
 * runAgent — one chat turn's tool loop, run on the server.
 *
 * Moved out of app/api/ai/chat/route.ts when a turn stopped living inside one HTTP request. What it
 * did there it still does, in the same order: assemble context (Brand Voice, the knowledge base,
 * the Brain's recall, referenced conversations, pre-fetched URLs) into the system prompt, then call
 * the model, run the tools it asks for, feed the results back and call it again. What changed:
 *
 *  - It reports through `emit` as run events (lib/ai/agent/protocol.ts): a `step` around every
 *    tool call and the Brain recall, `content` tagged with its round, `status` lines from long
 *    tools. The run registry (./runs.ts) stores, replays and saves from those.
 *  - Budgets: up to 16 tool rounds (6 outside agent mode) and 10 minutes of model + tool time —
 *    waiting on the user's confirm or on a long job does not count. When either runs out the
 *    model gets one last call with NO tools and is asked for the answer, so a turn never ends on
 *    tool cards with no text. Every call may write up to 4 000 tokens (8 000 once the turn has
 *    produced a deliverable), where the old route's 2 048 cut long answers short.
 *  - Stop aborts `signal`: the model's HTTP call, and every tool through ctx.signal. A tool that
 *    ignores its signal is no longer waited for, and AI calls made below a tool that passes no
 *    signal of its own end too (./signal.ts: the tool runs with the signal as ambient state).
 *  - Nothing can hold the run open forever: a model stream that goes quiet, a plan call that never
 *    answers, and a tool that hangs each end on a deadline (RunLimits), so the conversation
 *    unlocks without the user pressing Stop.
 *  - What one run may do is bounded, not only how long it takes: tool calls per model round, and
 *    calls that spend credits per answer (a paid tool, or a spend a free tool asked for and the
 *    user approved). Every spend also waits for the user's yes on its card (./runs.ts), so
 *    a model steered by a page it read cannot fan out into dozens of paid calls.
 *  - fetch_url (and the prefetch) never read this computer or a private network, and never send a
 *    long query string nobody gave them (./urlGuard.ts).
 *  - On an engine with no function tools (the Claude plan) the tools travel as text
 *    (./textProtocol.ts): one tool per round, up to 8, each round one complete() call.
 *
 * Server-only.
 */

import { scopeLabel } from "@/lib/brain/scope";
import { importChatMemoriesOnce } from "@/lib/brain/notes";
import { aiCapabilities, complete, streamChat, type ChatMessage as ProviderMessage, type ToolChoice } from "@/lib/ai/provider";
import { isPlanError, isPlanSource } from "@/lib/ai/plans";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { brainContextFor } from "@/lib/brain/context";
import { brandPromptBlock } from "@/lib/brand/prompt";
import { DEFAULT_SYSTEM_PROMPT, type ChatMemoryItem, type ChatUsage } from "@/lib/ai/chat";
import type { ToolArgs, ToolContext, ToolMeta, ToolResult, ToolSpec, ToolSummary } from "@/lib/ai/tools/types";
import { XDRAFTS_META } from "@/lib/ai/tools/meta/xdrafts";
import { xData } from "@/lib/x/data-provider";
import { ABOUT_PEOPLE, hasXPosts } from "@/lib/x/shapes";
import { stepDetailFrom, type RunEventBody, type RunStep, type ToolReporter } from "./protocol";
import { buildSystemPrompt, conversationContext, KB_CONTEXT_LIMIT, LINKED_CONTEXT_LIMIT } from "./prompt";
import {
  FINAL_ANSWER_ASK,
  parseToolLine,
  stripToolLine,
  TEXT_PROTOCOL_FINAL_ASK,
  TEXT_PROTOCOL_MAX_ROUNDS,
  TEXT_PROTOCOL_RETRY_ASK,
  textProtocolBlock,
  toolResultMessage,
  type ToolLine,
} from "./textProtocol";
import { readSse, type StreamChunk } from "./sse";
import { activeToolbox } from "./toolbox";
import { installFakePlanFromEnv } from "./fakePlan";
import { anySignal, withAmbientSignal } from "./signal";
import { checkOutboundUrl, urlKey } from "./urlGuard";
import { attachedTurn } from "@/lib/ai/attachments/turn";
import { cleanReferences } from "./validate";
import { argsKey } from "./resume";
import { SOCIAL_RESEARCH_REFUSAL, socialOnly, socialResearchTool } from "./intent";
import { JOB_LABELS, rememberedJob, skipped, type JobKind } from "@/lib/ai/tools/kit";
import type { SpendAsk } from "@/lib/ai/tools/types";
import type { AgentInput, RunTap } from "./types";

// Dev servers started with SEOFY_TEST_FAKE_PLAN=1 answer from a scripted plan (./fakePlan.ts).
// Inert in production and without the variable.
installFakePlanFromEnv();

/* ------------------------------------------------------------------ budgets */

export interface RunLimits {
  /** Tool rounds before the answer round, in agent mode. */
  maxToolRounds: number;
  /** Tool rounds outside agent mode (a turn narrowed to one @-mentioned tool). */
  maxToolRoundsPlain: number;
  /** Model + tool time, not counting confirm or choice waits or long jobs. */
  budgetMs: number;
  /** Tool rounds on the text protocol (Claude plan). */
  maxTextRounds: number;
  /** A confirm nobody answers is declined after this long. */
  confirmTimeoutMs: number;
  /** A choice card nobody answers resolves to null (nothing chosen, the tool does not go on) after this long. */
  choiceTimeoutMs: number;
  /**
   * …and an approval card (one with a `preview`: an outline, a draft) after this long: reading and
   * editing a long draft takes longer than picking a template, and a timeout loses the edit.
   */
  approvalTimeoutMs: number;
  /**
   * The legacy stream (POST /api/ai/chat) sends a `: ping` comment this often, so it stays open
   * while the run waits on a confirm or choice card or a long job (the run events route pings on its own).
   */
  keepAliveMs: number;
  /** Tool calls one model round may make; the rest are answered "not run" (a looping or steered model). */
  maxCallsPerRound: number;
  /**
   * Calls that spend credits in one answer: calls to tools whose meta.cost is not free, plus each
   * spend a free tool asked for and the user approved (web_search's paid Google fallback).
   */
  maxPaidCalls: number;
  /** A streamed model call that sends no byte for this long after it was made is ended… */
  firstByteMs: number;
  /** …and so is one that goes quiet this long after its last byte. */
  streamIdleMs: number;
  /** One non-streamed model call (the text protocol's complete()). */
  modelCallMs: number;
  /** One tool call, not counting the user's confirm or choice wait. */
  toolTimeoutMs: number;
  /** …for a long tool (job waits, AI-written deliverables), which reports progress as it goes. */
  longToolTimeoutMs: number;
}

export const DEFAULT_LIMITS: RunLimits = {
  maxToolRounds: 16,
  maxToolRoundsPlain: 6,
  budgetMs: 10 * 60_000,
  maxTextRounds: TEXT_PROTOCOL_MAX_ROUNDS,
  confirmTimeoutMs: 10 * 60_000,
  choiceTimeoutMs: 10 * 60_000,
  approvalTimeoutMs: 60 * 60_000,
  keepAliveMs: 15_000,
  maxCallsPerRound: 8,
  maxPaidCalls: 12,
  // Generous: a plan call can queue behind the plan's other work (two at a time) before its first
  // byte, and a reasoning model can think for a while before it says anything.
  firstByteMs: 3 * 60_000,
  streamIdleMs: 90_000,
  modelCallMs: 6 * 60_000,
  toolTimeoutMs: 5 * 60_000,
  longToolTimeoutMs: 20 * 60_000,
};

/** Room for the answer on every call (any round can turn out to be the last). */
export const ANSWER_MAX_TOKENS = 4000;
/** …and once this turn has written a deliverable, which the answer then walks through. */
export const DELIVERABLE_MAX_TOKENS = 8000;

/** What one tool result may take of the model's context, as JSON (trimmed, never cut mid-value). */
export const TOOL_RESULT_LIMIT = 6000;
/** URLs the user pasted that we pre-fetch before the first model call. */
const MAX_PREFETCH_URLS = 3;
const URL_RE = /https?:\/\/[^\s<>"')]+/g;
/** The URLs in a piece of the user's own text, without trailing punctuation. */
const urlsIn = (text: string): string[] => Array.from(new Set((text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:]+$/, ""))));

/**
 * X Master's research tools cost X data credits (each call asks first, like every spend). They
 * are offered only in an X Master chat — or when the user names one themselves — so a website chat
 * never reaches for X research it was not asked for. Without an X data provider (lib/x/data-provider)
 * they are never offered: the model promises what it's offered.
 */
const X_BILLED_TOOLS: ReadonlySet<string> = new Set(["x_search", "x_account_posts"]);

/**
 * Tools only an X Master chat gets: its research above, and its drafts, calendar, ideas and own
 * posts (lib/ai/tools/xdrafts.ts), which work on the chat's X profile — a website chat has none.
 */
const X_CHAT_TOOLS: ReadonlySet<string> = new Set([...X_BILLED_TOOLS, ...XDRAFTS_META.map((t) => t.name)]);

/**
 * Tools whose result brings no text the user did not write into the answer, so calling one
 * leaves ctx.turn.outside() as it was: brain_remember and x_save_draft save what the model wrote,
 * x_score_draft scores it against the app's own fitted model. A draft written, scored and saved
 * in one answer is then saved without an approval card it does not need. planner_add answers with
 * the notes the model itself wrote, so a week planned over two calls asks for no card either;
 * remind_me (lib/ai/tools/schedule.ts) is planner_add with a reminder, and answers the same way.
 * plan_steps answers with the model's own plan and the user's own notes on it, and
 * chat_export with the name of the file it filed: neither brings in text from anywhere else.
 */
const NO_OUTSIDE_TEXT: ReadonlySet<string> = new Set(["brain_remember", "x_save_draft", "x_score_draft", "planner_add", "remind_me", "plan_steps", "chat_export"]);

/** What the run ends with when the model goes quiet (the conversation then unlocks). */
export const MODEL_STALLED_MESSAGE = "The AI model stopped responding, so this answer was ended. Send your message again to retry.";

/** Said once per conversation on the Claude plan (saved as the turn's engineNote). */
export const TEXT_PROTOCOL_NOTE =
  "On your Claude plan, tools run one at a time, so answers that look things up take a little longer.";

const LIMITS_KEY = Symbol.for("ranknest.ai.agent.testLimits");

/** Tests only: shrink the budgets so a cap is reached quickly. `null` restores the defaults. */
export function setRunLimitsForTests(limits: Partial<RunLimits> | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setRunLimitsForTests is not available in production");
  (globalThis as { [LIMITS_KEY]?: Partial<RunLimits> | null })[LIMITS_KEY] = limits;
}

export function limits(): RunLimits {
  const test = process.env.NODE_ENV === "production" ? null : (globalThis as { [LIMITS_KEY]?: Partial<RunLimits> | null })[LIMITS_KEY];
  return { ...DEFAULT_LIMITS, ...(test ?? {}) };
}

/**
 * Model + tool time for the budget. `time()` counts while its work runs; `pause()` stops the count
 * while the run waits on the user (a confirm card), however deep inside a tool that happens.
 */
export class BudgetClock {
  private spent = 0;
  private since: number | null = null;
  private active = 0;
  private paused = 0;

  constructor(private readonly now: () => number = Date.now) {}

  async time<T>(fn: () => Promise<T>): Promise<T> {
    this.active++;
    this.sync();
    try {
      return await fn();
    } finally {
      this.active--;
      this.sync();
    }
  }

  pause(): void {
    this.paused++;
    this.sync();
  }

  resume(): void {
    this.paused = Math.max(0, this.paused - 1);
    this.sync();
  }

  get spentMs(): number {
    return this.spent + (this.since != null ? this.now() - this.since : 0);
  }

  private sync(): void {
    const counting = this.active > 0 && this.paused === 0;
    if (counting && this.since == null) this.since = this.now();
    else if (!counting && this.since != null) {
      this.spent += this.now() - this.since;
      this.since = null;
    }
  }
}

/* ------------------------------------------------------------------ hooks */

export interface AgentHooks {
  /** The run's reporter for one tool call: status lines, artifacts, confirm-before-spend. */
  reporter(stepId: string, tool: string): ToolReporter;
  /** Data the public events leave out (full summaries, arguments, reasoning). */
  tap?(t: RunTap): void;
  clock: BudgetClock;
  /** A long tool (a job wait) started or ended — the run shows as `waiting` meanwhile. */
  longTool?(on: boolean): void;
}

export interface AgentResult {
  usage?: ChatUsage;
  /** The model that answered, as the engine reported it. */
  model?: string;
  /** Said on this turn (the text protocol's one-time note). */
  engineNote?: string;
}

/* ------------------------------------------------------------------ helpers */

const nowIso = () => new Date().toISOString();

function abortError(): Error {
  const err = new Error("This operation was aborted");
  err.name = "AbortError";
  return err;
}

export const isAbortError = (err: unknown): boolean =>
  (err as { name?: string } | null)?.name === "AbortError" || (isPlanError(err) && (err as { code?: string }).code === "canceled");

const stalledError = (): Error => Object.assign(new Error(MODEL_STALLED_MESSAGE), { code: "model_stalled" });

/**
 * A time limit that stops counting while paused — a tool's limit does not run while the user
 * looks at a confirm card, as the budget does not. Fires once; `clear()` ends it for good.
 */
export class Deadline {
  private timer?: ReturnType<typeof setTimeout>;
  private left: number;
  private since = 0;
  private paused = 0;
  private over = false;
  fired = false;

  constructor(ms: number, private readonly onFire: () => void) {
    this.left = ms;
    this.arm();
  }

  private arm(): void {
    if (this.over) return;
    this.since = Date.now();
    this.timer = setTimeout(() => {
      if (this.over) return;
      this.fired = true;
      this.over = true;
      this.onFire();
    }, Math.max(0, this.left));
    this.timer.unref?.();
  }

  pause(): void {
    if (this.over || this.paused++ > 0) return;
    clearTimeout(this.timer);
    this.left -= Date.now() - this.since;
  }

  resume(): void {
    if (this.over || this.paused === 0) return;
    if (--this.paused === 0) this.arm();
  }

  clear(): void {
    this.over = true;
    clearTimeout(this.timer);
  }
}

/** "5 min", "90 s" — for the lines a timed-out call leaves. */
const span = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`);

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

/** Resolve with `work`, or reject as soon as `signal` aborts — without waiting for `work`. */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * A result that says the tool did not do its work: kit's skipped() ("Skipped: … the user did not
 * approve it", "Not run: … this chat cannot ask") and its refusals ("Not run: … a local or private
 * address").
 */
// "Not started:" is kit.askChoice's answer when nobody chose: the tool did nothing, as a skip.
// "Not continued:" — an approval card the user cancelled (kit askApproval): what was made so far is saved, the rest skipped.
const SKIPPED_HEADLINE = /^(Skipped|Not run|Not started|Not continued):/;

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * "Wait for the audit · kelmio.example": job_wait names the job by the `kind` the model passed (or the
 * one the starting tool remembered), not the catalog's "Wait for a job".
 */
function waitLabel(args: ToolArgs): string | null {
  const id = [args.job_id, args.jobId, args.id].find((v): v is string => typeof v === "string" && !!v.trim())?.trim() ?? "";
  const job = id ? rememberedJob(id) : null;
  const given = typeof args.kind === "string" && Object.hasOwn(JOB_LABELS, args.kind) ? (args.kind as JobKind) : null;
  const kind = given ?? job?.kind ?? null;
  if (!kind) return null;
  const subject = job && job.kind === kind ? job.label : "";
  return `Wait for ${JOB_LABELS[kind].replace(/^The /, "the ")}${subject.trim() ? ` · ${oneLine(subject, 60)}` : ""}`;
}

/** "Keyword research · best seo tools" — the tool's label plus what it was pointed at. */
export function stepLabel(meta: ToolMeta | undefined, name: string, args: ToolArgs): string {
  if (name === "job_wait") {
    const wait = waitLabel(args);
    if (wait) return wait;
  }
  const label = meta?.label ?? name.replace(/_/g, " ");
  for (const key of ["query", "keyword", "domain", "target", "url", "topic", "title", "prompt"]) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return `${label} · ${oneLine(v, 60)}`;
  }
  for (const key of ["keywords", "domains", "urls"]) {
    const v = args[key];
    if (Array.isArray(v) && v.length) return `${label} · ${oneLine(v.map(String).join(", "), 60)}`;
  }
  return label;
}

/**
 * A tool's summary as the model reads it: JSON within TOOL_RESULT_LIMIT, made to fit by dropping
 * table rows, then sources, then shortening the note — never by cutting the JSON mid-value, which
 * left the model reading half a row as if it were the whole table.
 */
export function summaryForModel(summary: ToolSummary, limit = TOOL_RESULT_LIMIT): string {
  const fits = (o: unknown): string | null => {
    const json = JSON.stringify(o);
    return json.length <= limit ? json : null;
  };
  const s: ToolSummary & { more?: string } = { ...summary, ...(summary.sources ? { sources: summary.sources.slice(0, 10) } : {}) };
  let json = fits(s);
  if (json) return json;
  if (s.table?.rows.length) {
    const all = s.table.rows;
    for (let n = Math.floor(all.length * 0.7); n > 0; n = Math.floor(n * 0.7)) {
      json = fits({ ...s, table: { ...s.table, rows: all.slice(0, n) }, more: `${all.length - n} more rows not shown` });
      if (json) return json;
    }
    s.table = { ...s.table, rows: [] };
    s.more = `${all.length} rows not shown`;
  }
  delete s.sources;
  delete s.metrics;
  json = fits(s);
  if (json) return json;
  // Only the note can still be long: keep its start.
  const note = s.note ?? "";
  const over = JSON.stringify(s).length - limit;
  json = fits({ ...s, note: `${note.slice(0, Math.max(0, note.length - over - 40))}…` });
  return json ?? JSON.stringify({ headline: s.headline.slice(0, 500), note: note.slice(0, Math.max(0, Math.floor(limit / 2))) });
}

/** {code, message} for the run's `error` event; the message is what the user reads. */
export function describeError(err: unknown): { code: string; message: string } {
  if (isPlanError(err)) return { code: (err as { code: string }).code, message: (err as Error).message.slice(0, 300) };
  const message = String((err as Error)?.message ?? err ?? "");
  if (message === "not_configured") {
    return { code: "not_configured", message: "No AI model configured. Add a provider key in Settings → API Keys." };
  }
  const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "failed";
  return { code, message: message.slice(0, 200) || "Something went wrong." };
}

/**
 * The transcript replayed as plain messages for the answer round, which offers no tools: some
 * engines refuse tool calls and tool results in a request that defines no tools. Tool results
 * become delimited data messages, as on the text protocol.
 */
function flattenForAnswer(convo: ProviderMessage[]): ProviderMessage[] {
  const names = new Map<string, string>();
  const out: ProviderMessage[] = [];
  for (const m of convo) {
    if (m.role === "assistant" && m.tool_calls?.length) {
      for (const c of m.tool_calls) names.set(c.id, c.function.name);
      const text = typeof m.content === "string" ? m.content.trim() : "";
      const called = m.tool_calls.map((c) => c.function.name).join(", ");
      out.push({ role: "assistant", content: `${text ? `${text}\n` : ""}(Looked up: ${called})` });
    } else if (m.role === "tool") {
      const name = names.get(m.tool_call_id ?? "") ?? "a tool";
      out.push({ role: "user", content: toolResultMessage(name, typeof m.content === "string" ? m.content : "", "") });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  out.push({ role: "user", content: FINAL_ANSWER_ASK });
  return out;
}

/* ------------------------------------------------------------------ the loop */

export async function runAgent(
  input: AgentInput,
  emit: (event: RunEventBody) => void,
  signal: AbortSignal,
  hooks: AgentHooks,
): Promise<AgentResult> {
  const lim = limits();
  const tb = activeToolbox();
  const { ctx } = input;
  const clock = hooks.clock;
  const result: AgentResult = {};

  // Memory is the Brain of this chat's property: on unless the user turned it off.
  const memoryOn = input.useMemory;
  // Memories kept by the old chat memory move into the Brain once (lib/brain/notes.ts).
  void importChatMemoriesOnce();
  // A request can carry a malformed reference (a null, an object without a type): only
  // well-formed ones count, so one bad entry never ends the run with a TypeError.
  const references = cleanReferences(input.references);
  const refToolNames = [
    ...new Set([
      ...references.filter((r) => r.type === "tool").map((r) => (r as { name: string }).name),
      ...input.toolNames,
    ]),
  ];
  const refConversationIds = references
    .filter((r) => r.type === "conversation")
    .map((r) => (r as { id: string }).id);
  const lastUserText = input.message;

  const toolCtxBase: ToolContext = {
    conversationId: input.conversationId,
    siteUrl: ctx.siteUrl,
    property: ctx.propertyLabel,
    demo: false,
    signal,
    // The Brain this chat reads and records into — resolved by the run from the saved
    // conversation, never from model arguments (./context.ts).
    scope: ctx.scope,
    kbNamespace: ctx.kbNamespace,
    runId: input.runId,
  };

  // Referencing tools narrows the model to exactly those (plus web_search if the toggle is on).
  // With no references it gets the whole catalog.
  const allowed = new Set(refToolNames);
  if (input.webSearch) allowed.add("web_search");
  // The Brain tools are the chat's memory, so they stay available when the user narrows the
  // model to @-mentioned tools — and are withheld entirely when memory is off.
  if (memoryOn) for (const name of tb.brainToolNames) allowed.add(name);
  // X Master's own chats get its X research tools; every other chat only when the user named one.
  const xTools = ctx.xChat || input.surface === "xmaster";
  // A carousel, a thumbnail or a post is social content: the research tools stay out of such a turn
  // unless the user asked for research (./intent) — each was a paid card to decline before
  // anything was made. @-mentioning a tool is asking for it, so a narrowed turn keeps what it named.
  const canReadX = !!(await xData());
  const socialTurn = !refToolNames.length && socialOnly(input.message);
  // noTools wins over everything: a triage step upstream decided this turn is conversational,
  // and offering the catalogue anyway invites a paid call to answer a definition question.
  const specs: ToolSpec[] = (input.noTools
    ? []
    : refToolNames.length
      ? tb.specs([...allowed])
      : tb
          .specs()
          .filter((t) => memoryOn || !tb.brainToolNames.includes(t.function.name))
          .filter((t) => xTools || !X_CHAT_TOOLS.has(t.function.name))
          .filter((t) => !socialTurn || !socialResearchTool(t.function.name))
  ).filter((t) => canReadX || !X_BILLED_TOOLS.has(t.function.name));

  // Only what was offered this turn can run: a model that names another tool (one the user
  // narrowed away, a Brain tool with memory off, any tool on a no-tools turn) gets a plain hint.
  const offered = new Set(specs.map((t) => t.function.name));

  // The engine may run no function tools (the Claude plan). Its tools then travel as text; only a
  // turn with no tools at all on such an engine is "toolless", and its prompt must not name a
  // tool the model cannot call (it would answer "I'll look that up" and never do).
  const caps = await aiCapabilities();
  const engineTools = caps.tools;
  const textProtocol = !engineTools && specs.length > 0;
  const canTool = engineTools || textProtocol;
  const nativeSpecs = engineTools ? specs : [];

  let madeDeliverable = false;
  let usage: ChatUsage | undefined;
  const addUsage = (u: { cost?: number; total_tokens?: number }) => {
    usage = {
      costUsd: u.cost != null ? (usage?.costUsd ?? 0) + u.cost : usage?.costUsd,
      tokens: u.total_tokens != null ? (usage?.tokens ?? 0) + u.total_tokens : usage?.tokens,
    };
  };
  const maxTokens = () => (madeDeliverable ? DELIVERABLE_MAX_TOKENS : ANSWER_MAX_TOKENS);

  /**
   * Calls this answer made that spend credits (RunLimits.maxPaidCalls): paid tools, counted before
   * they ask, and approved spends of free tools, counted on the yes.
   */
  let paidCalls = 0;
  /**
   * Addresses fetch_url may send a long query string to: the user's own (this message and
   * their earlier ones), plus the sources tools returned during this answer.
   */
  const trustedUrls = new Set<string>();
  for (const text of [input.message, ...input.history.filter((m) => m.role === "user").map((m) => m.content)]) {
    for (const u of urlsIn(text)) {
      const key = urlKey(u);
      if (key) trustedUrls.add(key);
    }
  }
  /**
   * Set once a tool (or the URL prefetch) has run in this answer: from then on the model has read
   * text the user did not write — a page, search results, a crawl, a report, the Brain's
   * read-back — and brain_remember asks the user before it saves a note (ToolContext.turn).
   */
  // A file the user attached, or the page they included, is text they did not write either
  // (a CSV from anywhere, a page quoting search results), so the same rule holds from the start.
  let readOutside = !!(input.attachments?.length || input.pageContext);
  const turn = { outside: () => readOutside, memberText: input.message };

  /**
   * "Continue where it stopped" (./resume.ts): the paid steps the cut-off answer finished, by tool
   * and arguments. Called again the same way, one is answered "already done" once — no card,
   * nothing spent; called yet again it runs (and asks), since only the model can tell its result
   * was lost.
   */
  const resumeDone = new Map<string, string>();
  for (const d of input.resume?.done ?? []) if (d.args) resumeDone.set(`${d.tool}\u0000${argsKey(d.args)}`, d.headline);
  const resumeRefused = new Set<string>();

  /** A call that was not run: a step that says so, the taps a 0.4 client expects, a hint for the model. */
  const notRun = (name: string, args: ToolArgs, id: string, meta: ToolMeta | undefined, headline: string, detail: string): ToolResult => {
    const step: RunStep = { id, kind: "tool", label: stepLabel(meta, name, args), status: "running", tool: name, startedAt: nowIso() };
    emit({ type: "step", step });
    hooks.tap?.({ kind: "tool_start", id, name, label: meta?.label ?? name, group: meta?.group ?? "seo", icon: meta?.icon ?? "Wrench", args });
    emit({ type: "step", step: { ...step, status: "skipped", detail: oneLine(detail, 160), endedAt: nowIso() } });
    const res: ToolResult = { summary: { headline } };
    hooks.tap?.({ kind: "tool_result", id, summary: res.summary });
    return res;
  };

  /** One tool call as a transcript step. Never throws except on Stop. */
  const runToolStep = async (name: string, args: ToolArgs, id: string, opts: { prefetch?: boolean } = {}): Promise<ToolResult> => {
    if (!opts.prefetch && !offered.has(name)) {
      if (socialTurn && socialResearchTool(name)) return { summary: { headline: SOCIAL_RESEARCH_REFUSAL } };
      return { summary: { headline: `There is no tool named "${oneLine(name, 60)}" in this chat. Use one of the tools you were given, or answer.` } };
    }
    const meta = tb.meta(name);

    if (!opts.prefetch && resumeDone.size && meta?.cost && meta.cost !== "free") {
      const key = `${name}\u0000${argsKey(args)}`;
      const found = resumeDone.get(key);
      if (found !== undefined && !resumeRefused.has(key)) {
        resumeRefused.add(key);
        return notRun(
          name,
          args,
          id,
          meta,
          `Not run: this step already ran before the app was closed (${found}), and it was paid for then. Use that result and go on with what is left. Only if its result is truly lost and the request needs it, call it again — the user is asked to approve the cost again.`,
          "Already done before the app was closed",
        );
      }
    }

    // A paid tool counts against the answer's allowance before it can ask or spend.
    if (!opts.prefetch && meta?.cost && meta.cost !== "free") {
      if (paidCalls >= lim.maxPaidCalls) {
        return notRun(
          name,
          args,
          id,
          meta,
          `Not run: this answer already made ${lim.maxPaidCalls} calls that spend credits, the most one answer may make. Answer from what you have; the user can ask you to continue.`,
          `Not run: ${lim.maxPaidCalls} paid lookups is the limit for one answer`,
        );
      }
      paidCalls++;
    }

    // fetch_url reads only the public web, and sends a long query string only where the user
    // (or a tool's sources) gave that exact address. That holds for the chat's own property too,
    // though the tool on its own would let a dev box through: a chat's property is a Search
    // Console site, so a local one could only come from the label a request sends.
    if (name === "fetch_url") {
      const verdict = await checkOutboundUrl(String(args.url ?? ""), trustedUrls);
      if (!verdict.ok && verdict.reason !== "invalid") {
        const refused = notRun(name, args, id, meta, verdict.message, verdict.message);
        // The prefetch hands the model its notes: this one says why the link was not read.
        return opts.prefetch ? { summary: { ...refused.summary, note: verdict.message } } : refused;
      }
    }

    // A URL read before the first model call was never the model's call: no "Open tool" link.
    const navHref = opts.prefetch ? undefined : meta?.navHref;
    const step: RunStep = {
      id,
      kind: name === "job_wait" ? "wait" : "tool",
      label: stepLabel(meta, name, args),
      status: "running",
      tool: name,
      startedAt: nowIso(),
    };
    emit({ type: "step", step });
    hooks.tap?.({
      kind: "tool_start",
      id,
      name,
      label: meta?.label ?? name,
      group: meta?.group ?? "seo",
      icon: meta?.icon ?? "Wrench",
      args,
    });

    // The call's own signal: Stop, or this call running out of time. Everything the tool starts —
    // including AI calls far below it that take no signal — sees it (./signal.ts).
    const limitMs = meta?.long ? lim.longToolTimeoutMs : lim.toolTimeoutMs;
    const callAbort = new AbortController();
    const callSignal = anySignal(signal, callAbort.signal)!;
    let timedOut = false;
    const deadline = new Deadline(limitMs, () => {
      timedOut = true;
      callAbort.abort();
    });

    let declined = false;
    // Set from inside the reporter, so typed wide: TS would narrow a plain `= null` for good.
    let lastAsk = null as SpendAsk | null;
    let overLimit = false as boolean;
    // A tool the catalog lists as free can still ask to spend (web_search's paid Google fallback).
    // That spend is a paid call like any other: past the answer's limit it is not even put to the
    // user, and an approved one counts toward the limit.
    const countsOnApproval = !opts.prefetch && (!meta?.cost || meta.cost === "free");
    const base = hooks.reporter(id, name);
    const baseChoose = base.choose?.bind(base);
    const report: ToolReporter = {
      status: (text, done, total) => base.status(text, done, total),
      artifact: (a) => {
        madeDeliverable = true;
        base.artifact(a);
      },
      confirm: async (c) => {
        lastAsk = c;
        overLimit = countsOnApproval && paidCalls >= lim.maxPaidCalls;
        if (overLimit) {
          declined = true;
          return false;
        }
        // The user's time on the card is not the tool's.
        deadline.pause();
        let ok = false;
        try {
          ok = await base.confirm(c);
        } finally {
          deadline.resume();
        }
        if (!ok) declined = true;
        else if (countsOnApproval) paidCalls++;
        return ok;
      },
      overSpendLimit: () => overLimit,
      ...(base.canAsk === false ? { canAsk: false } : {}),
      // An approved plan (plan_steps) goes to the run as it is.
      ...(base.plan ? { plan: base.plan.bind(base) } : {}),
      // A choice card waits on the user like a confirm: that time is not the tool's either. A card
      // that is also a spend's approval (`spend`: approving an outline writes the piece) counts as
      // a confirm does for a free tool: past the limit it is not shown, an answered one is a paid call.
      ...(baseChoose
        ? {
            choose: async (c: Parameters<NonNullable<typeof baseChoose>>[0]) => {
              const counts = countsOnApproval && !!c.spend;
              overLimit = counts && paidCalls >= lim.maxPaidCalls;
              if (overLimit) return null;
              deadline.pause();
              try {
                const values = await baseChoose(c);
                if (counts && values) paidCalls++;
                return values;
              } finally {
                deadline.resume();
              }
            },
          }
        : {}),
    };
    const toolCtx: ToolContext = { ...toolCtxBase, signal: callSignal, report, trustedUrls, turn };
    if (!NO_OUTSIDE_TEXT.has(name)) readOutside = true;
    const timeoutResult = (): ToolResult => ({
      summary: {
        headline: `${meta?.label ?? name} failed: it took longer than ${span(limitMs)} and was stopped.`,
        note: "Nothing more will come from this call. Tell the user it timed out; try it again only if they ask.",
      },
    });

    let res: ToolResult;
    try {
      const work = () => raceAbort(withAmbientSignal(callSignal, () => tb.run(name, args, toolCtx)), callSignal);
      if (meta?.long) {
        // A job wait is not model or tool time for the budget, and the run reads as waiting.
        hooks.longTool?.(true);
        try {
          res = await work();
        } finally {
          hooks.longTool?.(false);
        }
      } else {
        res = await clock.time(work);
      }
    } catch (err) {
      deadline.clear();
      const stopped = signal.aborted || (!timedOut && isAbortError(err));
      if (timedOut && !stopped) {
        res = timeoutResult();
        emit({ type: "step", step: { ...step, status: "error", detail: `Took longer than ${span(limitMs)}, so it was stopped`, endedAt: nowIso() } });
        hooks.tap?.({ kind: "tool_result", id, summary: res.summary, navHref });
        return res;
      }
      emit({
        type: "step",
        step: { ...step, status: "error", detail: stopped ? "Stopped" : oneLine(String((err as Error)?.message ?? err), 160), endedAt: nowIso() },
      });
      if (stopped) throw abortError();
      res = { summary: { headline: `${meta?.label ?? name} failed: ${String((err as Error)?.message ?? err).slice(0, 140)}` } };
      hooks.tap?.({ kind: "tool_result", id, summary: res.summary, navHref });
      return res;
    }
    deadline.clear();
    if (timedOut && !signal.aborted) {
      // The tool settled itself ("Stopped.") when its signal fired: it ran out of time.
      res = timeoutResult();
      emit({ type: "step", step: { ...step, status: "error", detail: `Took longer than ${span(limitMs)}, so it was stopped`, endedAt: nowIso() } });
      hooks.tap?.({ kind: "tool_result", id, summary: res.summary, navHref });
      return res;
    }
    // Where nobody can answer a card (a legacy stream without cards), a refused spend was never put
    // to the user: the model must not tell them they turned down a question they never saw. The
    // same for a spend refused at the answer's limit. Only when the tool did skip on it — one that
    // carried on without the spend (web search answering from the free results) did its work.
    if (declined && lastAsk && /^Skipped:/.test(res.summary.headline)) {
      if (overLimit) res = skipped(lastAsk, "limit");
      else if (base.canAsk === false) res = skipped(lastAsk, "no_reporter");
    }
    // runTool turns a thrown failure into "<label> failed: …" (lib/ai/tools/registry.ts).
    const failed = res.summary.headline.startsWith(`${meta?.label ?? name} failed:`);
    // Skipped is what the tool says it did, not whether a card was turned down: a carousel whose
    // images were declined is still made, and its step is done.
    const skippedStep = SKIPPED_HEADLINE.test(res.summary.headline);
    emit({
      type: "step",
      step: {
        ...step,
        status: skippedStep ? "skipped" : failed ? "error" : "done",
        detail: stepDetailFrom(res.summary),
        endedAt: nowIso(),
      },
    });
    for (const source of res.summary.sources ?? []) {
      const key = typeof source?.url === "string" ? urlKey(source.url) : null;
      if (key) trustedUrls.add(key);
    }
    hooks.tap?.({ kind: "tool_result", id, summary: res.summary, navHref });
    return res;
  };

  // 2. The user's own site content. Short queries ("hi", "ok") aren't worth an
  //    embedding call, hence the 6-character floor.
  let kbContext = "";
  // An explicit kbProperty wins over the resolved GSC site: X Master's brains live under
  // `x:@handle`, which is no Search Console site.
  const kbNamespace = ctx.kbNamespace || ctx.siteUrl;
  if (input.useKb && kbNamespace && lastUserText.trim().length > 6) {
    const hits = await searchKnowledgeBase(kbNamespace, lastUserText, { k: 4 }).catch(() => []);
    if (hits.length) {
      kbContext = hits
        .map((h) => `From ${h.url}${h.headingPath ? ` (${h.headingPath})` : ""}:\n${h.content}`)
        .join("\n\n")
        .slice(0, KB_CONTEXT_LIMIT);
    }
  }
  throwIfAborted(signal);

  // 2b. The user's own history — the Brain — on EVERY turn, in every chat (X Master's
  //     included). Relevant runs when the message matches something, plus the most
  //     recent activity always, so "continue" or "use what I found earlier" work too.
  //     Works without an embeddings key; see lib/brain/context.ts.
  const brainContext = memoryOn
    ? await brainContextFor(lastUserText, { conversationId: input.conversationId, scope: ctx.scope }).catch(() => "")
    : "";
  // Show the user what was recalled from their Brain for this turn — as the memory line and as
  // the first transcript step.
  const recalled: ChatMemoryItem[] = brainContext
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l, i) => ({ id: `brain-${i}`, kind: "context" as const, content: l.slice(2) }));
  if (recalled.length) {
    emit({ type: "memory", items: recalled });
    const at = nowIso();
    emit({
      type: "step",
      step: {
        id: "memory",
        kind: "memory",
        label: `Recalled from your Brain${ctx.scope ? ` for ${scopeLabel(ctx.scope)}` : ""}`,
        detail: `${recalled.length} related item${recalled.length === 1 ? "" : "s"}`,
        status: "done",
        startedAt: at,
        endedAt: at,
      },
    });
  }
  throwIfAborted(signal);

  // 3. Any URLs in the message, read up-front so the very first answer is grounded
  //    in them rather than costing an extra tool round-trip.
  let linkedContext = "";
  if (input.agent) {
    const urls = urlsIn(lastUserText).slice(0, MAX_PREFETCH_URLS);
    for (const url of urls) {
      // The same guard as the model's own fetch_url calls: an address on this computer or a
      // private network is not read, and the line saying so is all the model gets of it.
      const res = await runToolStep("fetch_url", { url }, `fetch_${crypto.randomUUID().slice(0, 8)}`, { prefetch: true });
      if (res.summary.note) linkedContext += `${res.summary.note}\n\n`;
    }
  }

  // Referenced chats are read in this conversation's Brain only, never the conversation itself.
  const convContext = refConversationIds.length ? await conversationContext(refConversationIds, ctx.scope, input.conversationId) : "";
  // An X Master chat writes as its X profile, never in a website's Brand Voice.
  // A chat without a site has none.
  const brandContext = ctx.xChat ? "" : await brandPromptBlock(ctx.siteUrl).catch(() => "");
  throwIfAborted(signal);

  const system = buildSystemPrompt({
    base: input.systemPrompt?.trim() ? input.systemPrompt : DEFAULT_SYSTEM_PROMPT,
    propertyLabel: ctx.propertyLabel,
    siteUrl: ctx.siteUrl,
    refToolNames: canTool ? refToolNames : [],
    // Without tools this turn (noTools), the prompt must not point the model at brain_*
    // tools it cannot call — it would answer "noted, I'll remember" and save nothing.
    brainLabel: memoryOn && !input.noTools && canTool ? scopeLabel(ctx.scope) : null,
    convContext,
    kbContext,
    brainContext,
    brandContext,
    webSearch: canTool ? input.webSearch : false,
    agent: input.agent && canTool,
    toolless: !canTool,
    linkedContext: linkedContext.slice(0, LINKED_CONTEXT_LIMIT),
    textProtocol: textProtocol ? textProtocolBlock(specs) : undefined,
    earlierSteps: input.earlierSteps,
    resumeNote: input.resume?.note,
  });

  // The user's files and the page they included go in their message as data blocks, and
  // pictures as pictures where the model sees them (lib/ai/attachments/turn.ts).
  const attached = await clock.time(() => attachedTurn({ input, caps, emit, signal }));
  throwIfAborted(signal);

  // A post from X, in the question or in what was looked up for it, comes with the rule for using it.
  const asked = typeof attached.content === "string" ? [attached.content] : (attached.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : []));
  const aboutX = !system.includes(ABOUT_PEOPLE) && [system, ...input.history.map((m) => m.content ?? ""), ...asked].some(hasXPosts);

  const convo: ProviderMessage[] = [
    { role: "system", content: aboutX ? `${system}\n\n${ABOUT_PEOPLE}` : system },
    ...input.history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: attached.content },
  ];

  if (textProtocol) {
    if (!input.engineNoteShown) {
      emit({ type: "status", text: TEXT_PROTOCOL_NOTE });
      result.engineNote = TEXT_PROTOCOL_NOTE;
    }
    await textLoop();
  } else {
    await nativeLoop();
  }
  result.usage = usage;
  return result;

  /* ---------------------------------------------------------- native tools */

  /** One streamed model call: emits content for `round`, returns the text and the tool calls. */
  async function streamRound(
    messages: ProviderMessage[],
    round: number,
    tools: ToolSpec[],
    toolChoice: ToolChoice | undefined,
  ): Promise<{ text: string; calls: { id: string; name: string; args: string }[]; finishReason?: string }> {
    return clock.time(async () => {
      // The call's own signal: Stop, or the model going quiet. A stream that stalled used to keep
      // the run "running" — and the conversation answering 409 — until the user pressed Stop;
      // the 0.4 request at least ended with its maxDuration.
      const callAbort = new AbortController();
      const callSignal = anySignal(signal, callAbort.signal)!;
      let stalled = false;
      let interrupt: (err: Error) => void = () => undefined;
      // Settles only to end the call early; raced against every wait below, so a stream that
      // ignores its signal is not waited for either.
      const interrupted = new Promise<never>((_, reject) => {
        interrupt = reject;
      });
      interrupted.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          callAbort.abort();
          interrupt(stalledError());
        }, ms);
        timer.unref?.();
      };
      const onStop = () => interrupt(abortError());
      signal.addEventListener("abort", onStop, { once: true });
      let sse: AsyncGenerator<StreamChunk> | null = null;
      watch(lim.firstByteMs);
      try {
        const { body: raw, provider: engine, model } = await Promise.race([
          streamChat({
            // A copy: the loop keeps appending to its transcript while an engine may still read this one.
            messages: [...messages],
            model: input.model,
            tools,
            toolChoice,
            reasoning: input.reasoning,
            maxTokens: maxTokens(),
            signal: callSignal,
          }),
          interrupted,
        ]);
        // Any byte — a keepalive comment included — shows the engine is still there.
        const body = raw.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(piece, controller) {
              watch(lim.streamIdleMs);
              controller.enqueue(piece);
            },
          }),
        );
        result.model ??= model;
        let text = "";
        let finishReason: string | undefined;
        /** Tool calls arrive fragmented across deltas, keyed by index. */
        const partialCalls = new Map<number, { id: string; name: string; args: string }>();

        sse = readSse(body);
        for (;;) {
          const next = await Promise.race([sse.next(), interrupted]);
          if (next.done) break;
          const chunk = next.value;
          // A plan reports a failure after the first byte as a final error chunk: surface it
          // (the run turns it into the `error` event) instead of ending on half an answer.
          if (chunk.error && isPlanSource(engine)) {
            throw Object.assign(new Error(chunk.error.message || "Your AI plan stopped before finishing. Try again."), {
              code: chunk.error.code ?? "plan_error",
            });
          }
          if (chunk.usage) addUsage(chunk.usage);
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;

          const delta = choice.delta;
          if (!delta) continue;

          const reasoning = delta.reasoning ?? delta.reasoning_content;
          if (reasoning) hooks.tap?.({ kind: "reasoning", delta: reasoning });

          if (delta.content) {
            text += delta.content;
            emit({ type: "content", round, delta: delta.content });
          }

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
        throwIfAborted(signal);
        const calls = [...partialCalls.values()]
          .filter((c) => c.name)
          // Some providers omit the id on streamed calls — synthesise a stable one.
          .map((c, i) => ({ id: c.id || `call_${round}_${i}`, name: c.name, args: c.args || "{}" }));
        return { text, calls, finishReason };
      } catch (err) {
        if (stalled && !signal.aborted) throw stalledError();
        throw err;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onStop);
        // Stopping early must still close the model's HTTP body (readSse's own finally cancels
        // its reader once any pending read settles — the abort above makes it settle).
        void sse?.return(undefined).catch(() => undefined);
      }
    });
  }

  /** One non-streamed model call, ended as a stall when it takes longer than `ms` (Stop ends it too). */
  async function callWithin<T>(ms: number, work: (callSignal: AbortSignal) => Promise<T>): Promise<T> {
    const callAbort = new AbortController();
    const callSignal = anySignal(signal, callAbort.signal)!;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      callAbort.abort();
    }, ms);
    timer.unref?.();
    try {
      return await raceAbort(work(callSignal), callSignal);
    } catch (err) {
      if (late && !signal.aborted) throw stalledError();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function nativeLoop(): Promise<void> {
    const maxToolRounds = input.agent ? lim.maxToolRounds : lim.maxToolRoundsPlain;
    for (let round = 0; ; round++) {
      throwIfAborted(signal);
      if (nativeSpecs.length && (round >= maxToolRounds || clock.spentMs >= lim.budgetMs)) {
        // Out of tool rounds or time: one last call with no tools, so the turn ends on an answer.
        await streamRound(flattenForAnswer(convo), round, [], undefined);
        return;
      }

      // Exactly one referenced tool in non-agent mode → force it on the first round,
      // so "@Strikers what's up" actually runs Strikers instead of chatting about it.
      const toolChoice: ToolChoice =
        input.agent || round !== 0 || refToolNames.length !== 1
          ? "auto"
          : { type: "function", function: { name: refToolNames[0] } };

      let streamed: Awaited<ReturnType<typeof streamRound>>;
      try {
        streamed = await streamRound(convo, round, nativeSpecs, nativeSpecs.length ? toolChoice : undefined);
      } catch (err) {
        // A model that refuses the attached pictures (an API model not known to be text-only)
        // gets the same message once more, with each picture described instead.
        const described = round === 0 ? await clock.time(() => attached.fallback(err)) : null;
        if (!described) throw err;
        convo[convo.length - 1] = { role: "user", content: described };
        streamed = await streamRound(convo, round, nativeSpecs, nativeSpecs.length ? toolChoice : undefined);
      }
      const { text, calls, finishReason } = streamed;
      if (calls.length === 0 || finishReason === "stop") return;

      convo.push({
        role: "assistant",
        content: text || null,
        tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args } })),
      });

      for (const [i, call] of calls.entries()) {
        throwIfAborted(signal);
        if (i >= lim.maxCallsPerRound) {
          // Every call needs its result message. Forty lookups in one breath is a looping or a
          // steered model, not a plan; it can ask again for the few that matter.
          convo.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify({
              headline: `Not run: one step may call at most ${lim.maxCallsPerRound} tools. Call fewer at a time — the ones that matter most.`,
            }),
          });
          continue;
        }
        if (clock.spentMs >= lim.budgetMs) {
          // Every call needs its result message; the answer round follows.
          convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ headline: "Skipped: this answer ran out of time for tools." }) });
          continue;
        }
        let args: ToolArgs = {};
        try {
          const parsed = JSON.parse(call.args || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as ToolArgs;
        } catch {
          // malformed arguments — run the tool with none and let it ask for what it needs
        }
        const res = await runToolStep(call.name, args, call.id);
        convo.push({ role: "tool", tool_call_id: call.id, content: summaryForModel(res.summary) });
      }
    }
  }

  /* ---------------------------------------------------------- text protocol */

  async function textLoop(): Promise<void> {
    const allowedNames = new Set(specs.map((s) => s.function.name));
    const override = input.model ? { provider: caps.provider, model: input.model } : null;
    // A tool line that could not be run is asked about again once per answer; after that the
    // reply is the answer, the line taken out.
    let retried = false;
    for (let round = 0; ; round++) {
      throwIfAborted(signal);
      const last = round >= lim.maxTextRounds || clock.spentMs >= lim.budgetMs;
      const messages = last ? [...convo, { role: "user" as const, content: TEXT_PROTOCOL_FINAL_ASK }] : [...convo];
      const reply = await clock.time(() =>
        callWithin(lim.modelCallMs, (callSignal) => complete(messages, { maxTokens: maxTokens(), signal: callSignal, override })),
      );
      throwIfAborted(signal);
      if (reply === null) throw new Error("not_configured");

      let line: ToolLine = last ? { kind: "answer", text: stripToolLine(reply, allowedNames) } : parseToolLine(reply, allowedNames);
      if (line.kind === "malformed") {
        if (!retried) {
          retried = true;
          convo.push({ role: "assistant", content: reply.trim() });
          convo.push({ role: "user", content: toolResultMessage(line.name, JSON.stringify({ headline: TEXT_PROTOCOL_RETRY_ASK })) });
          continue;
        }
        line = { kind: "answer", text: line.text };
      }
      if (line.kind === "answer") {
        const text = line.text.trim()
          ? line.text
          : last
            ? "I couldn't finish this within the steps one answer can take on this plan. Ask me to continue and I'll pick up from what I found."
            : "Your AI plan sent back an empty answer. Try again.";
        emit({ type: "content", round, delta: text });
        return;
      }
      // A sentence before the tool line is narration, as on native tools.
      if (line.kind === "call" && line.narration) emit({ type: "content", round, delta: line.narration });
      convo.push({ role: "assistant", content: reply.trim() });
      if (line.kind === "unknown") {
        convo.push({
          role: "user",
          content: toolResultMessage(line.name, JSON.stringify({ headline: `There is no tool named "${line.name}" here. Use one from the list, or answer.` })),
        });
        continue;
      }
      const res = await runToolStep(line.name, line.args, `call_${round}_0`);
      convo.push({ role: "user", content: toolResultMessage(line.name, summaryForModel(res.summary)) });
    }
  }
}
