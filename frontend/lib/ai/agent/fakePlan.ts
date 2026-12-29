/**
 * A scripted stand-in for the user's AI plan, for tests and for driving a dev server end to end
 * without signing in anywhere or spending anything.
 *
 * It plugs in through the plans' own test hook (lib/ai/plans setPlanTestOverrides), so every AI
 * call in the process — the chat loop, and the tools that write with AI — reaches it through
 * lib/ai/provider.ts exactly as a real plan would: "chatgpt" speaks function tools in a
 * chat-completions stream, "claude" has no function tools and answers complete() with text (the
 * run then uses the text protocol).
 *
 * A script says what the model does on each model call of a turn:
 *   { "rules": [ { "match": "audit", "rounds": [ { "text": "Starting.", "tools": [{ "name": "audit_start", "args": { "domain": "kelmio.invalid" } }] },
 *                                               { "tools": [{ "name": "job_wait" }] },
 *                                               { "text": "Here is the audit…" } ] } ],
 *     "rounds": [ { "text": "Default answer." } ] }
 * The rule is picked by a case-insensitive substring of the user's latest message; the round is
 * how many model replies this turn already has (counted from the transcript, so no state is kept).
 *
 * Dev servers: with NODE_ENV not "production" and SEOFY_TEST_FAKE_PLAN=1, installFakePlanFromEnv()
 * (called by the run loop on load) installs it for both plan sources and reads the script from the
 * JSON file named by SEOFY_TEST_FAKE_PLAN_SCRIPT on every call — rewrite the file between turns.
 * Set AI_PROVIDER=chatgpt (tools) or AI_PROVIDER=claude (text protocol) in that data folder's
 * .env.local. Inert in production.
 *
 * Server-only.
 */

import { readFileSync } from "node:fs";
import { setPlanTestOverrides } from "@/lib/ai/plans";
import { PLAN_CAPABILITIES, PlanError, type PlanErrorCode, type PlanProvider, type PlanRequest, type PlanSourceId } from "@/lib/ai/plans/types";
import type { ChatMessage } from "@/lib/ai/provider";
import { FINAL_ANSWER_ASK, TEXT_PROTOCOL_FINAL_ASK, TOOL_RESULT_PREFIX } from "./textProtocol";

export interface FakeToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export interface FakeRound {
  /** What the model says this round (narration when it also calls tools). */
  text?: string;
  /** Tool calls this round. On the text protocol only the first is sent, as the tool line. */
  tools?: FakeToolCall[];
  /** The exact reply on the text protocol (overrides text/tools there). */
  raw?: string;
  /** Wait this long before each piece of text (ms) — long enough to Stop, reload or attach. */
  delayMs?: number;
  /** Stream the text in pieces of this many characters (default: one piece). */
  chunk?: number;
  /** Fail this call: before the first byte ("start", default) or after the first piece ("stream"). */
  fail?: { message: string; code?: PlanErrorCode; when?: "start" | "stream" };
  usage?: { cost?: number; total_tokens?: number };
}

export interface FakePlanScript {
  rules?: { match: string; rounds: FakeRound[] }[];
  /** When no rule matches. */
  rounds?: FakeRound[];
}

type ScriptSource = FakePlanScript | (() => FakePlanScript);

export interface ScriptedPlan extends PlanProvider {
  /** Every request it received, oldest first (tests read what the model was sent). */
  readonly calls: PlanRequest[];
}

const textOf = (m: ChatMessage): string =>
  typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p.type === "text" ? p.text : "")).join("") : "";

/** A user message the loop wrote (a tool result, a "now answer" nudge) rather than the user. */
const isLoopMessage = (text: string): boolean =>
  text.startsWith(TOOL_RESULT_PREFIX) || text === TEXT_PROTOCOL_FINAL_ASK || text === FINAL_ANSWER_ASK;

/** The user's latest message and how many model replies came after it. */
export function turnPosition(messages: readonly ChatMessage[]): { message: string; round: number } {
  let i = messages.length - 1;
  for (; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user" && !isLoopMessage(textOf(m))) break;
  }
  const round = messages.slice(i + 1).filter((m) => m.role === "assistant").length;
  return { message: i >= 0 ? textOf(messages[i]) : "", round };
}

function pick(script: FakePlanScript, messages: readonly ChatMessage[]): FakeRound {
  const { message, round } = turnPosition(messages);
  const lower = message.toLowerCase();
  const rule = script.rules?.find((r) => r.match && lower.includes(r.match.toLowerCase()));
  const rounds = rule?.rounds ?? script.rounds ?? [];
  return rounds[round] ?? { text: "Done." };
}

function abortError(): Error {
  const err = new Error("This operation was aborted");
  err.name = "AbortError";
  return err;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!ms) return signal?.aborted ? Promise.reject(abortError()) : Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const pieces = (text: string, size?: number): string[] => {
  if (!text) return [];
  if (!size || size <= 0) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
};

const chunk = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

export function createScriptedPlan(id: PlanSourceId, source: ScriptSource): ScriptedPlan {
  const script = () => (typeof source === "function" ? source() : source);
  const calls: PlanRequest[] = [];
  const caps = PLAN_CAPABILITIES[id];
  let callSeq = 0;

  return {
    id,
    capabilities: caps,
    calls,
    async readiness() {
      return { ready: true } as const;
    },
    async models() {
      return [{ id: "fake-model", name: "Fake model", live: true, isDefault: true }];
    },

    async complete(req) {
      if (req.signal?.aborted) throw abortError(); // as the real ones: stopped before it was asked is never asked
      calls.push({ ...req, messages: [...req.messages] });
      const round = pick(script(), req.messages);
      if (round.fail && round.fail.when !== "stream") throw new PlanError(id, round.fail.code ?? "internal", round.fail.message);
      await sleep(round.delayMs ?? 0, req.signal);
      if (round.raw != null) return round.raw;
      const tool = round.tools?.[0];
      if (tool) return JSON.stringify({ tool: tool.name, args: tool.args ?? {} });
      return round.text ?? "";
    },

    async stream(req) {
      if (req.signal?.aborted) throw abortError(); // as the real ones: stopped before it was asked is never asked
      calls.push({ ...req, messages: [...req.messages] });
      const round = pick(script(), req.messages);
      if (round.fail && round.fail.when !== "stream") throw new PlanError(id, round.fail.code ?? "internal", round.fail.message);
      const withTools = !!req.tools?.length && caps.tools;
      const toolCalls = withTools ? (round.tools ?? []) : [];
      const encoder = new TextEncoder();
      const signal = req.signal;
      const base = ++callSeq;

      return new ReadableStream<Uint8Array>({
        async start(controller) {
          const push = (s: string) => controller.enqueue(encoder.encode(s));
          try {
            const parts = pieces(round.text ?? "", round.chunk);
            let first = true;
            for (const piece of parts) {
              await sleep(round.delayMs ?? 0, signal);
              push(chunk({ choices: [{ delta: { content: piece } }] }));
              if (first && round.fail?.when === "stream") {
                push(chunk({ error: { code: round.fail.code ?? "internal", message: round.fail.message } }));
                push("data: [DONE]\n\n");
                controller.close();
                return;
              }
              first = false;
            }
            if (!parts.length) await sleep(round.delayMs ?? 0, signal);
            toolCalls.forEach((call, index) => {
              push(
                chunk({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { index, id: `call_${base}_${index}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) } },
                        ],
                      },
                    },
                  ],
                }),
              );
            });
            push(chunk({ choices: [{ delta: {}, finish_reason: toolCalls.length ? "tool_calls" : "stop" }] }));
            if (round.usage) push(chunk({ choices: [], usage: round.usage }));
            push("data: [DONE]\n\n");
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });
    },
  };
}

const INSTALLED = Symbol.for("ranknest.ai.agent.fakePlanInstalled");

/**
 * Dev servers only (see the header): install the scripted plan for both sources when
 * SEOFY_TEST_FAKE_PLAN=1. Reads SEOFY_TEST_FAKE_PLAN_SCRIPT afresh on every model call.
 */
export function installFakePlanFromEnv(): void {
  if (process.env.NODE_ENV === "production" || process.env.SEOFY_TEST_FAKE_PLAN !== "1") return;
  const g = globalThis as { [INSTALLED]?: boolean };
  if (g[INSTALLED]) return;
  g[INSTALLED] = true;
  const load = (): FakePlanScript => {
    const file = process.env.SEOFY_TEST_FAKE_PLAN_SCRIPT;
    if (!file) return { rounds: [{ text: "This is the fake plan (SEOFY_TEST_FAKE_PLAN=1) with no script." }] };
    try {
      return JSON.parse(readFileSync(file, "utf8")) as FakePlanScript;
    } catch (err) {
      return { rounds: [{ text: `The fake plan's script could not be read: ${(err as Error).message}` }] };
    }
  };
  setPlanTestOverrides({ providers: { chatgpt: createScriptedPlan("chatgpt", load), claude: createScriptedPlan("claude", load) } });
  console.warn("[ai] SEOFY_TEST_FAKE_PLAN=1 — AI calls go to the scripted fake plan, not a real model.");
}
