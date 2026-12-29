/**
 * The Local section's rules for paid work. Server-only. Every paid route uses these, in this order:
 *
 *  1. `quote` the order. A request without `approved` gets the quote back and nothing is sent.
 *  2. `checkApproval`: the user approved a price at least this one, and DataForSEO is set up. Inside
 *     unattended work (withoutSpend) it refuses, except for a Local schedule's run within its cap.
 *  3. `checkBalance`: the DataForSEO balance covers it (a balance that can't be read refuses the run:
 *     money isn't spent on a guess).
 *  4. `once`: the same order already running is joined, not bought twice.
 *  5. The route writes its run (store.startRun) before sending anything, saves each part as it arrives,
 *     and records the cost DataForSEO reports.
 *
 * Runs that were running when the app stopped are marked `interrupted` by `settleStale` the next time
 * that kind is listed, unless a worker in this process still owns them.
 */

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { spendHeld } from "@/lib/ai/no-spend";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { roundUsd } from "@/lib/dataforseo/prices";
import { dfsBalance } from "@/lib/dataforseo/tasks";
import { takeScheduledSpend } from "./schedule/grant";
import { runningRuns, updateRun } from "./store";
import type { LocalRunKind, PriceQuote } from "./types";

/** "$0.098" style: at least two decimals, up to four, so small prices don't round to $0.00. */
export const usd = (n: number): string => `$${n < 0.01 ? n.toFixed(4) : n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

export function quoteOf(lines: { text: string; price: number }[], checked: string): PriceQuote {
  return { price: roundUsd(lines.reduce((sum, l) => sum + l.price, 0)), lines: lines.map((l) => `${l.text}: ${usd(l.price)}`), checked };
}

type Refusal = NextResponse;

/**
 * null when the approved price covers the quote; otherwise the reply to send.
 *
 * Nothing paid runs unattended (lib/ai/no-spend): an order made inside withoutSpend is refused here,
 * whoever made it, with one exception — a run of a Local schedule the user turned on with a monthly
 * cap, within what that cap has left (lib/local/schedule/grant). Each such order takes its price from
 * the run's grant.
 */
export async function checkApproval(quote: PriceQuote, approved: unknown): Promise<Refusal | null> {
  if (!(await hasDataForSeoCredentials())) {
    return NextResponse.json({ error: "no_key", message: "Add your DataForSEO login in Settings → API keys first." }, { status: 400 });
  }
  const ok = typeof approved === "number" && Number.isFinite(approved) && approved + 1e-9 >= quote.price;
  if (!ok) return NextResponse.json({ error: "price_changed", message: "The price changed. Check it and approve again.", quote }, { status: 409 });
  if (spendHeld() && !takeScheduledSpend(quote.price)) {
    return NextResponse.json({ error: "held", message: "Nothing paid runs unattended. Nothing was bought." }, { status: 409 });
  }
  return null;
}

export async function checkBalance(price: number): Promise<Refusal | null> {
  let balance: number;
  try {
    balance = await dfsBalance();
  } catch {
    return NextResponse.json({ error: "balance_unknown", message: "Couldn't read your DataForSEO balance, so nothing was bought. Try again in a moment." }, { status: 502 });
  }
  if (balance + 1e-9 >= price) return null;
  return NextResponse.json({ error: "balance_short", message: `Your DataForSEO balance is ${usd(balance)}, and this costs ${usd(price)}. Nothing was bought.`, balance }, { status: 402 });
}

type Holder = { running: Map<string, Promise<unknown>>; owned: Set<string> };
const holder = ((globalThis as { __localPaid?: Holder }).__localPaid ??= { running: new Map(), owned: new Set() });

/** A stable key for an order: the same order gets the same key. */
export const identityOf = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Runs `work` once per identity at a time. A second identical request gets the first one's promise and
 * `joined: true`. There's no `await` between the check and the start, so two quick clicks can't both pay.
 */
export function once<T>(identity: string, work: () => Promise<T>): { promise: Promise<T>; joined: boolean } {
  const was = holder.running.get(identity) as Promise<T> | undefined;
  if (was) return { promise: was, joined: true };
  const promise = work().finally(() => holder.running.delete(identity));
  holder.running.set(identity, promise);
  return { promise, joined: false };
}

/** Marks a run as having a worker in this process, until the returned function is called. */
export function own(runId: string): () => void {
  holder.owned.add(runId);
  return () => holder.owned.delete(runId);
}

export const isOwned = (runId: string): boolean => holder.owned.has(runId);

/**
 * Runs of this kind still marked running with no worker here were cut off by a stop. They become
 * `interrupted`, with a note about money: live work in flight may have been charged.
 */
export async function settleStale(kind: LocalRunKind, note = "The app stopped while this ran. Work already sent may have been charged."): Promise<void> {
  for (const run of await runningRuns(kind)) {
    if (!isOwned(run.id)) await updateRun(run.id, { status: "interrupted", note });
  }
}

/** The JSON body of a request, or {} when it isn't JSON. */
export async function bodyOf(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
