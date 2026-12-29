/**
 * "Get every mention": one approved card, the calls it named, and what DataForSEO really charged.
 * Server-only. Everything spent here is asked for: the route takes the card's total, and this re-prices
 * from the same plan (./plan) and refuses a stale card before anything is sent. Nothing calls this on a
 * page load or from a background job (spendHeld() is the backstop for one that tried).
 *
 * New client on purpose: lib/geo/llm-mentions.ts (the report, Brand Performance, the audit) stays on the
 * legacy endpoints, which are tested against real data and have no deprecation date.
 */

import { randomUUID } from "node:crypto";
import { spendHeld } from "@/lib/ai/no-spend";
import { dfsLiveTask, hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { roundUsd, usd } from "@/lib/dataforseo/prices";
import { dfsBalance } from "@/lib/dataforseo/tasks";
import type { BrandState } from "@/lib/geo/fanout/model";
import { recordMentionFanout } from "@/lib/geo/fanout/record";
import { whoOf, type Who } from "@/lib/geo/visibility/parse";
import { bestPerQuestion, parseBrands, parseHistory, parseSearch, wellFormed } from "./parse";
import { planMentions, isRowChoice, domainRows, type MentionPlan, type PlannedCall, type RowChoice } from "./plan";
import { saveRun, upsertMentions, type StoredRun } from "./store";
import { MENTION_PLATFORM_LABEL, type MentionPlatform, type MentionRecord, type MentionRunInfo } from "./types";

export class MentionRefused extends Error {
  code: string;
  detail: Record<string, unknown>;
  constructor(code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export interface GetMentionsInput {
  scope: string;
  target: string;
  /** The property's own site: only its answers say anything about the user's brand in Query Fan-Out. */
  own: boolean;
  brand: unknown;
  rows: unknown;
  platforms: unknown;
  locationName: unknown;
  languageCode: unknown;
  brands: unknown;
  history: unknown;
  /** The total on the card the user approved. */
  approved: unknown;
}

export function planFromInput(input: Omit<GetMentionsInput, "scope" | "own" | "approved">): MentionPlan {
  // A number, or plain digits: not whatever Number() happens to accept ("0x64", "1e2").
  const rows = typeof input.rows === "number" ? input.rows : /^\d{1,4}$/.test(String(input.rows ?? "")) ? Number(input.rows) : NaN;
  if (!isRowChoice(rows)) throw new MentionRefused("bad_rows", "Pick 100, 500 or 1,000 rows.");
  const platforms = Array.isArray(input.platforms) ? input.platforms.filter((p): p is MentionPlatform => p === "google" || p === "chat_gpt") : [];
  return planMentions({
    domain: input.target,
    brand: typeof input.brand === "string" ? input.brand : undefined,
    rows: rows as RowChoice,
    platforms,
    locationName: input.locationName as string,
    languageCode: input.languageCode as string,
    brands: input.brands === true,
    history: input.history === true,
  });
}

/** A second press while the first is running must not pay twice. */
type G = typeof globalThis & { __rnMentionRuns?: Set<string> };
const active = (): Set<string> => ((globalThis as G).__rnMentionRuns ??= new Set());

/** 120 s is what the docs give a Live call; a little over, so DataForSEO answers before we give up. */
const CALL_TIMEOUT_MS = 130_000;
/** "No Search Results": an empty answer, not a failure. */
const NO_RESULTS = 40102;

interface CallOut {
  ok: boolean;
  result: unknown;
  cost: number;
  error?: string;
}

async function send(call: PlannedCall, payload: Record<string, unknown>): Promise<CallOut> {
  try {
    const task = await dfsLiveTask<unknown>(call.path, payload, { timeoutMs: CALL_TIMEOUT_MS });
    const cost = task.cost ?? 0;
    if (task.statusCode === NO_RESULTS) return { ok: true, result: null, cost };
    if (task.statusCode >= 40000) return { ok: false, result: null, cost, error: wellFormed(`${task.statusCode} ${task.statusMessage}`.trim().slice(0, 200)) };
    return { ok: true, result: task.result[0] ?? null, cost };
  } catch (err) {
    return { ok: false, result: null, cost: 0, error: wellFormed(String((err as Error)?.message ?? err).slice(0, 200)) };
  }
}

const label = (platform: MentionPlatform) => MENTION_PLATFORM_LABEL[platform];

/** The two searches of one platform, in order: the domain first, and the brand takes the rows it left. */
async function searchPlatform(plan: MentionPlan, platform: MentionPlatform, who: Who, out: { records: MentionRecord[]; matched: MentionRunInfo["matched"]; failed: string[]; cost: number; got: number }) {
  const calls = plan.calls.filter((c) => c.kind === "search" && c.platform === platform);
  let used = 0;
  for (const call of calls) {
    const limit = call.search === "domain" ? domainRows(plan.rows) : plan.rows - used;
    const res = await send(call, { ...call.payload, limit });
    out.cost += res.cost;
    if (!res.ok) {
      out.failed.push(`${label(platform)} ${call.search === "domain" ? "domain" : "brand name"} search: ${res.error}`);
      continue;
    }
    const page = parseSearch(res.result, platform, who);
    used += page.got;
    out.got += page.got;
    out.records.push(...page.records);
    out.matched.push({ platform, search: call.search as "domain" | "brand", total: page.total, got: page.got });
  }
}

/** What a stored row says about the brand, as Query Fan-Out records it. */
const brandOfRecord = (r: MentionRecord): BrandState => (r.citedUrl ? "cited" : r.named ? "named" : "absent");

export async function getEveryMention(input: GetMentionsInput): Promise<MentionRunInfo> {
  const plan = planFromInput(input);
  if (!plan.domain) throw new MentionRefused("no_target", "Pick a property in the header first.");
  // The docs' limit. Cutting it down would quietly ask about some other domain.
  if (plan.domain.length > 63) throw new MentionRefused("bad_rows", "DataForSEO takes domains of up to 63 characters; this one is longer.");
  if (!plan.calls.length) throw new MentionRefused("nothing_to_run", plan.leftOut || "Pick a platform first.");
  // The card's number is the one the server checks: a stale card asks again, and spends nothing.
  if (typeof input.approved !== "number" || Math.abs(input.approved - plan.total) > 1e-6) throw new MentionRefused("price_changed", "The price changed. Review it again.", { total: plan.total });
  if (spendHeld()) throw new MentionRefused("not_now", "Paid steps only run when you ask for them.");
  if (!(await hasDataForSeoCredentials())) throw new MentionRefused("not_configured", "This needs DataForSEO credentials (Settings → API Keys).");
  const lock = `${input.scope}|${plan.domain}`;
  if (active().has(lock)) throw new MentionRefused("run_active", "This is already running. Its result will show here when it finishes.");
  active().add(lock);
  try {
    // Free. A balance it cannot read is no reason to stop: DataForSEO refuses for itself.
    const balance = await dfsBalance().catch(() => null);
    if (balance != null && balance < plan.total) throw new MentionRefused("balance_short", `Your DataForSEO balance is ${usd(balance)}; this can cost up to ${usd(plan.total)}. Top up, or pick fewer rows or one platform.`, { balance });
    const who = whoOf(plan.domain, plan.brand);
    const out = { records: [] as MentionRecord[], matched: [] as MentionRunInfo["matched"], failed: [] as string[], cost: 0, got: 0 };
    await Promise.all(plan.platforms.map((p) => searchPlatform(plan, p, who, out)));

    // Nothing at all on a platform means its extras would be paid for to say nothing: they are skipped.
    const hasRows = (p: MentionPlatform) => out.matched.some((m) => m.platform === p && m.total > 0);
    let brands: StoredRun["brands"] = null;
    const brandsCall = plan.calls.find((c) => c.kind === "brands");
    const extras: Promise<void>[] = [];
    if (brandsCall && hasRows("chat_gpt")) {
      extras.push(
        send(brandsCall, brandsCall.payload).then((res) => {
          out.cost += res.cost;
          if (res.ok) brands = parseBrands(res.result, who);
          else out.failed.push(`Who is named with you: ${res.error}`);
        }),
      );
    }
    const history: StoredRun["history"] = [];
    for (const call of plan.calls.filter((c) => c.kind === "history" && hasRows(c.platform))) {
      extras.push(
        send(call, call.payload).then((res) => {
          out.cost += res.cost;
          if (res.ok) history.push({ platform: call.platform, months: parseHistory(res.result) });
          else out.failed.push(`Mentions per month (${label(call.platform)}): ${res.error}`);
        }),
      );
    }
    await Promise.all(extras);

    if (!out.matched.length && out.failed.length) throw new MentionRefused("upstream_failed", `DataForSEO did not answer: ${out.failed[0]}`, { failed: out.failed, cost: roundUsd(out.cost) });

    // Paid for from here on: whatever goes wrong writing it, the user gets the run and its real cost.
    const at = new Date();
    const records = bestPerQuestion(out.records);
    const id = randomUUID();
    let saved = { fresh: 0, dropped: 0 };
    let unsaved: string | undefined;
    try {
      saved = await upsertMentions(input.scope, plan.domain, records, at);
    } catch (err) {
      console.error("[mentions] could not save a paid run's rows:", (err as Error)?.message ?? err);
      unsaved = `DataForSEO charged for ${out.got.toLocaleString("en-US")} rows, but they could not be saved on this computer. Restart the app before running this again.`;
    }
    if (input.own && !unsaved) await recordMentionFanout(input.scope, records.filter((r) => r.platform === "chat_gpt").map((r) => ({ question: r.question, fanOut: r.fanOut, brand: brandOfRecord(r) })), `mentions:${id}`, at);
    const run: StoredRun = {
      id,
      at: at.toISOString(),
      brand: plan.brand,
      locationName: plan.locationName,
      languageCode: plan.languageCode,
      platforms: plan.platforms,
      rowsAsked: plan.rows,
      rowsGot: out.got,
      rowsNew: saved.fresh,
      price: plan.total,
      cost: roundUsd(out.cost),
      matched: out.matched,
      failed: out.failed,
      capped: saved.dropped,
      ...(unsaved ? { unsaved } : {}),
      brands,
      history,
    };
    try {
      await saveRun(input.scope, plan.domain, run);
    } catch (err) {
      // The rows are in; only "what this run cost" isn't kept for next time. It is on the page now.
      console.error("[mentions] could not save a run's record:", (err as Error)?.message ?? err);
    }
    const { brands: _b, history: _h, ...info } = run;
    return info;
  } finally {
    active().delete(lock);
  }
}
