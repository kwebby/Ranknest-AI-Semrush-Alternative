/**
 * Query Fan-Out's server side: the price card for "get fan-out for a keyword", the run itself once
 * the user approved that card, and the context every route shares. Server-only.
 *
 * Nothing here runs on its own: the routes call it on the user's click, after the card. The run
 * re-prices what it is asked and refuses a request whose approved total is not today's price (the
 * card was stale), so what is sent is always what was shown.
 *
 * The same lookup is never paid for twice, and no paid answer is lost (./paid). Answers that could not
 * be saved are kept on disk, and ./held saves or discards them, free.
 */

import { brandFromDomain } from "@/lib/geo/aivis-demo";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { roundUsd } from "@/lib/dataforseo/prices";
import { whoOf } from "@/lib/geo/visibility/parse";
import { defaultAnswerModel } from "@/lib/geo/visibility/models";
import { aiFailureMessage, aiLabel } from "@/lib/internal-links/readiness";
import type { LlmResponseOpts } from "@/lib/dataforseo/llm";
import type { ChatMessage } from "@/lib/ai/provider";
import { spendHeld } from "@/lib/ai/no-spend";
import {
  ANSWER_MAX_OUTPUT_TOKENS,
  CHATGPT_LIVE_PATH,
  PREDICT_MAX_TOKENS,
  approxTokens,
  LLM_PROVIDER,
  answerFromChatGpt,
  answerFromLlm,
  answerFromPredicted,
  brandOfAnswer,
  chatgptPayload,
  isLlmEngine,
  parsePredicted,
  predictedMessages,
  quoteOf,
  type LlmAnswerIn,
  type Quote,
} from "./answers";
import { ENGINE_LABEL, isEngine } from "./model";
import { platformOfEngine, recordAnswerMention } from "@/lib/geo/mentions/local";
import { NOT_APPROVED, PaidRefused, identityOf, startOnce, stillApproved, type ApprovedAi, type Keeper, type PaidWork } from "./paid";
import { saveFanoutRun } from "./runs";
import { newId, saveAnswerOnce } from "./store";
import type { FanoutAnswer, FanoutEngine } from "./types";

/* ───────────────────────────── dependencies (stubbed in tests) ───────────────────────────── */

export interface FanoutDeps {
  dfsReady(): Promise<boolean>;
  ai(): Promise<{ ready: boolean; label: string; plan: boolean }>;
  /** The cheapest web-searching model DataForSEO offers for the engine (a free GET, cached 10 minutes). */
  model(engine: "gemini" | "claude" | "perplexity"): Promise<string | null>;
  /** One ChatGPT LLM Scraper Live task: its result and DataForSEO's reported cost. */
  chatgpt(payload: Record<string, unknown>): Promise<{ result: unknown; cost: number | null }>;
  /** One LLM Responses Live answer. */
  llm(provider: string, opts: LlmResponseOpts): Promise<LlmAnswerIn>;
  /** One call to the user's AI model. */
  complete(messages: ChatMessage[], opts: { maxTokens: number; temperature: number }): Promise<string | null>;
  now(): Date;
}

const realDeps = async (): Promise<FanoutDeps> => ({
  dfsReady: () => hasDataForSeoCredentials().catch(() => false),
  ai: async () => {
    const { activeConfig } = await import("@/lib/ai/provider");
    const cfg = await activeConfig().catch(() => null);
    return { ready: !!cfg, label: aiLabel(cfg), plan: cfg?.kind === "plan" };
  },
  model: (engine) => defaultAnswerModel(LLM_PROVIDER[engine]).catch(() => null),
  chatgpt: async (payload) => {
    const { dfsLiveTask } = await import("@/lib/dataforseo/client");
    const task = await dfsLiveTask<unknown>(CHATGPT_LIVE_PATH, payload, { timeoutMs: 130_000 });
    if (task.statusCode !== 20000) throw new Error(`DataForSEO answered ${task.statusCode}${task.statusMessage ? `: ${task.statusMessage}` : ""}`);
    return { result: { result: task.result }, cost: task.cost };
  },
  llm: async (provider, opts) => {
    const { llmResponse } = await import("@/lib/dataforseo/llm");
    return llmResponse(provider, opts);
  },
  complete: async (messages, opts) => {
    const { complete } = await import("@/lib/ai/provider");
    return complete(messages, opts);
  },
  now: () => new Date(),
});

type G = typeof globalThis & { __rnFanoutDeps?: Partial<FanoutDeps> | null };

/** Tests swap the network. Inert in production. */
export function setFanoutTestDeps(deps: Partial<FanoutDeps> | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setFanoutTestDeps is not available in production");
  (globalThis as G).__rnFanoutDeps = deps;
}

async function deps(): Promise<FanoutDeps> {
  const base = await realDeps();
  const over = process.env.NODE_ENV !== "production" ? (globalThis as G).__rnFanoutDeps : null;
  return over ? { ...base, ...over } : base;
}

/** The user's AI model as the pages name it, and the one call the Opportunities analysis makes with it. */
export async function fanoutAi(): Promise<{ ai: { ready: boolean; label: string; plan: boolean }; complete: FanoutDeps["complete"] }> {
  const d = await deps();
  return { ai: await d.ai(), complete: d.complete };
}

/* ───────────────────────────── the card ───────────────────────────── */

export function enginesOf(value: unknown): FanoutEngine[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const out: FanoutEngine[] = [];
  for (const v of list) if (isEngine(v) && !out.includes(v)) out.push(v);
  return out;
}

/** The price card for the engines asked: per engine, totals, and whether each can run now. Free. */
export async function quoteFanout(engines: FanoutEngine[], call: { keyword?: string; market?: { locationName: string; languageCode: string } } = {}): Promise<Quote> {
  const d = await deps();
  const [dfs, ai] = await Promise.all([d.dfsReady(), engines.includes("google_predicted") ? d.ai() : Promise.resolve({ ready: false, label: "", plan: false })]);
  const models: Partial<Record<"gemini" | "claude" | "perplexity", string | null>> = {};
  if (dfs) for (const e of engines) if (isLlmEngine(e)) models[e] = await d.model(e);
  // The predicted list's size, from the very messages the call would send.
  const aiTokens = approxTokens(predictedMessages(String(call.keyword ?? "").slice(0, KEYWORD_MAX), call.market ?? { locationName: "United States", languageCode: "en" }), PREDICT_MAX_TOKENS);
  return quoteOf(engines, { dfs, ai, models, aiTokens });
}

/** Why a run was refused before anything was sent (nothing was spent). */
export class FanoutRefused extends Error {
  constructor(
    readonly code: "no_engines" | "no_keyword" | "not_ready" | "price_changed" | "not_approved" | "unattended" | PaidRefused["code"],
    message: string,
    readonly quote?: Quote,
    /** The paid lookup this is about, when it's waiting to be saved or discarded. */
    readonly work?: string,
  ) {
    super(message);
  }
}

export interface FanoutRunInput {
  scope: string;
  /** The Search Console property it's bought for. AI chat doesn't name one. */
  property?: string | null;
  /** The property's own domain: whose brand is looked for in the answers. */
  target: string;
  brand?: string | null;
  keyword: string;
  engines: FanoutEngine[];
  market: { locationName: string; languageCode: string };
  /** The DataForSEO total (the high end) the user approved on the card. */
  approvedHigh: number;
  /** The user approved the AI call(s) on the card. */
  approvedAi: boolean;
  /** That card's token (./paid cardToken), and the AI model it showed. */
  card?: string;
  approved?: ApprovedAi;
}

export interface FanoutRunResult {
  /** This lookup: the id its answers carry, and the keyword page opens. */
  runId: string;
  answers: FanoutAnswer[];
  failed: { engine: FanoutEngine; message: string }[];
  /** Answered and paid for, but the database refused it. It's kept on disk until it's saved again or discarded (./held). */
  unsaved: FanoutEngine[];
  /** What DataForSEO reported for the answers that came back. */
  cost: number;
  /** The same lookup was already running, so this joined it. Nothing more was sent or paid. */
  joined?: boolean;
}

/** What a paid lookup's record holds: enough to save it again without asking anyone. */
export interface LookupOrder {
  keyword: string;
  market: { locationName: string; languageCode: string };
  engines: FanoutEngine[];
}
/** One engine's paid answer, in that record. */
export interface KeptAnswer {
  answer: FanoutAnswer;
  kinds?: Record<string, string>;
}
/** The most one engine's answer takes in a record (an answer keeps 8,000 characters, its sources and its searches). */
const ROOM_PER_ENGINE = 128 * 1024;

const KEYWORD_MAX = 200;

/**
 * Ask each approved engine, in parallel; keep every answer (FanoutAnswer) and put its fan-out into
 * the Queries table. One engine failing fails that engine only, said in plain words.
 */
export async function runFanout(input: FanoutRunInput): Promise<FanoutRunResult> {
  // Defence in depth: this spends, and nothing that spends runs with nobody there to ask (lib/ai/no-spend).
  if (spendHeld()) throw new FanoutRefused("unattended", "Not run: getting fan-out spends credits, and nobody is here to approve it.");
  const keyword = String(input.keyword ?? "").replace(/\s+/g, " ").trim().slice(0, KEYWORD_MAX);
  if (!keyword) throw new FanoutRefused("no_keyword", "Type a keyword first.");
  if (!input.engines.length) throw new FanoutRefused("no_engines", "Pick at least one engine.");
  const d = await deps();
  const quote = await quoteFanout(input.engines, { keyword, market: input.market });
  const blocked = quote.lines.find((l) => !l.ready);
  if (blocked) throw new FanoutRefused("not_ready", `${blocked.label}: ${blocked.why ?? "not available right now."}`, quote);
  if (quote.high > 0 && Math.abs(roundUsd(input.approvedHigh) - quote.high) > 1e-9) {
    throw new FanoutRefused("price_changed", "The price changed since the card was shown. Review it again.", quote);
  }
  if (quote.aiCalls > 0 && !input.approvedAi) throw new FanoutRefused("not_approved", "The AI call was not approved.", quote);
  if (quote.aiCalls > 0 && !stillApproved(input.approved, quote.ai.label)) throw new FanoutRefused("price_changed", NOT_APPROVED, quote);

  const target = input.target;
  const brand = input.brand || brandFromDomain(target);
  const market = { locationName: input.market.locationName, languageCode: input.market.languageCode };
  // Everything that changes the answers or the price. Only lookups with all of it the same may share one.
  const identity = identityOf([
    "lookup",
    input.scope,
    target,
    brand,
    keyword,
    market.locationName,
    market.languageCode,
    quote.lines.map((l) => [l.engine, l.model ?? "", l.low, l.high]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    quote.aiCalls ? quote.ai.label : "",
    ANSWER_MAX_OUTPUT_TOKENS,
  ]);
  // No `await` from here until it has started: two requests at the same moment must not both start it.
  let started: ReturnType<typeof startOnce<LookupOrder, FanoutRunResult>>;
  try {
    started = startOnce<LookupOrder, FanoutRunResult>({
      kind: "lookup",
      identity,
      scope: input.scope,
      property: input.property || null,
      target,
      order: { keyword, market, engines: quote.lines.map((l) => l.engine) },
      // They're all sent at once, so they count as sent from before the first one is.
      parts: quote.lines.map((l) => ({ name: l.engine, state: "sent" as const })),
      room: quote.lines.length * ROOM_PER_ENGINE,
      card: input.card,
      run: (keeper) => askEngines({ ...input, keyword, market, target }, quote, d, keeper),
    });
  } catch (err) {
    // An out-of-date card is the same to the page as a changed price: it shows the new one.
    if (err instanceof PaidRefused) throw err.code === "stale" ? new FanoutRefused("price_changed", err.message, quote) : new FanoutRefused(err.code, err.message, undefined, err.work);
    throw err;
  }
  const result = await started.done;
  return started.joined ? { ...result, joined: true } : result;
}

/** Asks each engine, in parallel. Each paid answer is on disk before anything else is done with it. */
async function askEngines(input: FanoutRunInput, quote: Quote, d: FanoutDeps, keeper: Keeper<LookupOrder>): Promise<FanoutRunResult> {
  const { keyword, market, target } = input;
  const who = whoOf(target, input.brand || brandFromDomain(target));
  const runId = keeper.id;
  /** Each engine's reply as it came, in case it can't be made into an answer. */
  const replies = new Map<FanoutEngine, unknown>();
  const ask = async (line: Quote["lines"][number]): Promise<KeptAnswer> => {
    const id = newId();
    const createdAt = d.now().toISOString();
    if (line.engine === "chatgpt") {
      const { result, cost } = await d.chatgpt(chatgptPayload(keyword, market));
      replies.set(line.engine, result);
      return { answer: answerFromChatGpt(result, { id, scope: input.scope, keyword, who, cost: cost ?? line.high, createdAt }) };
    }
    if (isLlmEngine(line.engine)) {
      const answer = await d.llm(LLM_PROVIDER[line.engine], { model: line.model ?? "", prompt: keyword, webSearch: true, maxOutputTokens: ANSWER_MAX_OUTPUT_TOKENS });
      replies.set(line.engine, answer);
      return { answer: answerFromLlm(line.engine, answer, { id, scope: input.scope, keyword, who, cost: Number(answer.cost) || 0, createdAt }) };
    }
    let text: string | null;
    try {
      text = await d.complete(predictedMessages(keyword, market) as ChatMessage[], { maxTokens: PREDICT_MAX_TOKENS, temperature: 0.4 });
    } catch (err) {
      throw new Error(aiFailureMessage(err));
    }
    if (text == null) throw new Error("no AI model is set up (Settings → API keys & models)");
    replies.set(line.engine, text);
    const list = parsePredicted(text);
    if (!list.length) throw new Error("the AI model did not return the list it was asked for");
    return { answer: answerFromPredicted(list, { id, scope: input.scope, keyword, createdAt, model: line.model }), kinds: Object.fromEntries(list.map((x) => [x.query, x.kind])) };
  };
  const settled = await Promise.allSettled(
    quote.lines.map(async (line): Promise<KeptAnswer> => {
      let got: KeptAnswer;
      try {
        got = await ask(line);
      } catch (err) {
        // It answered, and may have been paid for: what it sent is kept until somebody discards it.
        keeper.failed(line.engine, plain(err, line.engine), replies.has(line.engine) ? replyText(replies.get(line.engine)) : undefined);
        throw err;
      }
      const kept: KeptAnswer = { ...got, answer: { ...got.answer, runId, market } };
      keeper.keep(line.engine, kept);
      return kept;
    }),
  );
  const answers: FanoutAnswer[] = [];
  const failed: FanoutRunResult["failed"] = [];
  const unsaved: FanoutEngine[] = [];
  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    const engine = quote.lines[i].engine;
    if (s.status === "rejected") {
      failed.push({ engine, message: plain(s.reason, engine) });
      continue;
    }
    const { answer: saved, kinds } = s.value;
    // It is paid for by now: a database that refuses must not cost the user the answer, or the
    // answers of the engines still to be saved.
    try {
      await saveAnswer(saved, kinds);
      keeper.saved(engine, saved.cost || 0);
    } catch (err) {
      console.error("[fanout] could not save an answer:", (err as Error)?.message ?? err);
      unsaved.push(engine);
    }
    // Its mention, if any, goes into the local mentions database. Started, not waited for.
    const platform = platformOfEngine(saved.engine);
    if (platform) void recordAnswerMention({ scope: input.scope, target, brand: input.brand ?? undefined }, { question: keyword, platform, origin: "fanout", text: saved.text, sources: saved.citations, at: saved.createdAt });
    answers.push(saved);
  }
  const cost = roundUsd(answers.reduce((n, a) => n + (a.cost || 0), 0));
  // What the answers cannot say (the market, who failed), so this lookup reads back as it happened. The
  // answers are saved either way: a failure here costs the history a line, never a paid answer.
  await saveFanoutRun({ id: runId, scope: input.scope, keyword, market, engines: quote.lines.map((l) => l.engine), failed, answered: answers.length, cost, createdAt: answers[0]?.createdAt ?? d.now().toISOString() }).catch((err) =>
    console.error("[fanout] could not save a run's record:", (err as Error)?.message ?? err),
  );
  if (!unsaved.length && !unreadableIn(keeper.work).length) keeper.close();
  return { runId, answers, failed, unsaved, cost };
}

/** The most of a reply that's kept, in characters. Its record has room for it. */
const REPLY_KEPT = 30_000;
const replyText = (reply: unknown): string => (typeof reply === "string" ? reply : (JSON.stringify(reply) ?? String(reply))).slice(0, REPLY_KEPT);

/** Replies that came back and couldn't be made into an answer, as they came. */
export const unreadableIn = (work: PaidWork<LookupOrder>): { engine: FanoutEngine; reply: string }[] =>
  work.parts.flatMap((p) => (p.state === "failed" && typeof p.data === "string" ? [{ engine: p.name as FanoutEngine, reply: p.data }] : []));

/** Saves one paid answer with its searches. Saving it again changes nothing. */
export async function saveAnswer(answer: FanoutAnswer, kinds: Record<string, string> = {}): Promise<void> {
  const brand = brandOfAnswer(answer);
  await saveAnswerOnce(
    answer,
    answer.fanOut.map((query) => ({ query, engine: answer.engine, keyword: answer.keyword, brand, kind: kinds[query] ?? null })),
  );
}

/** A failed engine in words a user can act on; never the provider's raw body. */
function plain(reason: unknown, engine: FanoutEngine): string {
  const msg = String((reason as Error)?.message ?? reason ?? "");
  if (/not_configured/.test(msg)) return "DataForSEO is not set up (Settings → API Keys).";
  if (/dataforseo (401|403)/.test(msg)) return "DataForSEO refused the credentials (Settings → API Keys).";
  if (/dataforseo 402|40200|balance/i.test(msg)) return "DataForSEO says the balance is too low. Top it up and try again.";
  if (/TimeoutError|aborted|timed out/i.test(msg)) return `${ENGINE_LABEL[engine]} took too long to answer. Nothing more is sent; try again later.`;
  // An outage (HTTP 5xx, or a 50000-class task code): said plainly, never the provider's body.
  if (/dataforseo (?:task )?5\d\d\b|DataForSEO answered 5\d{4}/i.test(msg)) return "DataForSEO is having trouble right now. Nothing more was sent; try again in a few minutes.";
  const code = /(?:dataforseo(?: task)?|DataForSEO answered) (\d{3,5})/i.exec(msg)?.[1];
  if (code) return `DataForSEO refused it (code ${code}). Nothing more was sent.`;
  if (/fetch failed|ECONN|ENOTFOUND|network/i.test(msg)) return `${ENGINE_LABEL[engine]} could not be reached. Nothing more was sent; check the connection and try again.`;
  return msg.slice(0, 200) || "It could not be reached.";
}
