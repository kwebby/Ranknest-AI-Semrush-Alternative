/**
 * A keyword gap check: the price, then the paid calls, in the order lib/local/paid.ts sets.
 * Server-only.
 *
 * The run is written before anything is sent; each Labs answer is saved as it arrives, with the cost
 * DataForSEO reported. The calls are Live (Labs has no queue), so a stop part-way leaves the run
 * `running` with no owner, and the next look at the page marks it interrupted (settleStale): what
 * was in flight may have been charged.
 */

import { LABS_PRICE, PRICES_CHECKED, roundUsd, usd as exact } from "@/lib/dataforseo/prices";
import { recordLocalRun } from "../brain";
import { hostOf } from "../place";
import { identityOf, once, own, quoteOf } from "../paid";
import * as realStore from "../store";
import type { LocalBusiness, LocalRun, PriceQuote } from "../types";
import type { CompetitorOption } from "./known";
import { askLabs, intersectionCeiling, intersectionPayload, intersectionRows, LABS_PATHS, rankedCeiling, rankedPayload, rankedRows, type LabsAnswer } from "./labs";
import { GAP_LIMIT, GAP_MAX_COMPETITORS, OWN_LIMIT, gapSummary, type GapPart, type GapRunData } from "./types";

/** The websites a check compares: real hosts, not yours, no repeats, at most five. */
export function cleanCompetitors(input: unknown, own: string): string[] {
  const list = Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const v of list) {
    const d = typeof v === "string" ? hostOf(v.trim()) : null;
    if (!d || !d.includes(".") || d === own || out.includes(d)) continue;
    out.push(d);
    if (out.length >= GAP_MAX_COMPETITORS) break;
  }
  return out;
}

export function gapQuote(you: string, competitors: string[]): PriceQuote {
  return quoteOf(
    [
      ...competitors.map((d) => ({ text: `Keywords ${d} ranks for and ${you} doesn't (Labs: ${exact(LABS_PRICE.perTask)} + ${exact(LABS_PRICE.perItem)} a keyword, up to ${GAP_LIMIT})`, price: intersectionCeiling() })),
      { text: `Where ${you} ranks 11–100 (Labs, up to ${OWN_LIMIT} keywords)`, price: rankedCeiling() },
    ],
    PRICES_CHECKED,
  );
}

/** The two store calls a check makes (an in-memory one in tests). */
export type GapStore = Pick<typeof realStore, "startRun" | "updateRun" | "runningRuns">;

/** Run ids by order, while the order runs: a second identical click joins it. */
type Started = { id: string | null; busy?: string };
const started = ((globalThis as { __localGapsStarted2?: Map<string, Promise<Started>> }).__localGapsStarted2 ??= new Map());

export interface GapOrder {
  business: LocalBusiness;
  you: string;
  competitors: Pick<CompetitorOption, "domain" | "name" | "cid" | "from">[];
  locationName: string;
  languageCode: string;
}

/**
 * Starts the check (or joins the same one running) and answers with its run id as soon as the run is
 * written; the calls go on in the background and the page follows the run. `busy`: this business already
 * has a gap check running, so nothing was started or bought (checked right before the run is written).
 */
export async function startGaps(
  order: GapOrder,
  work: (run: LocalRun<GapRunData>, order: GapOrder) => Promise<void> = (run, o) => runGaps(run, o),
  store: GapStore = realStore,
): Promise<{ runId: string | null; joined: boolean; busy?: string }> {
  const identity = `local-gaps:${identityOf({ b: order.business.id, you: order.you, c: order.competitors.map((c) => c.domain).sort(), l: order.locationName, g: order.languageCode })}`;
  const { promise, joined } = once(identity, () => {
    let mark!: (s: Started) => void;
    started.set(identity, new Promise<Started>((r) => (mark = r)));
    return (async () => {
      try {
        const busy = (await store.runningRuns<GapRunData>("gaps")).find((r) => r.businessId === order.business.id);
        if (busy) return mark({ id: null, busy: busy.id });
        const data: GapRunData = { you: order.you, locationName: order.locationName, languageCode: order.languageCode, competitors: order.competitors, parts: {}, own: null };
        const label = `vs ${order.competitors.map((c) => c.domain).join(", ")}`.slice(0, 200);
        const run = await store.startRun<GapRunData>(order.business.id, "gaps", label, data);
        mark({ id: run?.id ?? null });
        if (run) await work(run, order);
      } finally {
        mark({ id: null });
        started.delete(identity);
      }
    })();
  });
  promise.catch(() => undefined);
  const got = (await started.get(identity)) ?? { id: null };
  return { runId: got.id, joined, ...(got.busy ? { busy: got.busy } : {}) };
}

const message = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 300);
const costOf = (err: unknown): number | null => {
  const c = (err as { cost?: unknown })?.cost;
  return typeof c === "number" && Number.isFinite(c) ? c : null;
};

/** The paid calls of one run, each saved as it arrives. `ask` is the Labs call (a fake one in tests). */
export async function runGaps(run: LocalRun<GapRunData>, order: GapOrder, ask: typeof askLabs = askLabs, store: GapStore = realStore): Promise<void> {
  const release = own(run.id);
  const data: GapRunData = { ...run.data, parts: { ...run.data.parts } };
  let chain: Promise<unknown> = Promise.resolve();
  const spent = () => roundUsd([...Object.values(data.parts), data.own].reduce((s, p) => s + (p?.cost ?? 0), 0));
  const save = (extra: Parameters<GapStore["updateRun"]>[1] = {}) => {
    chain = chain.then(() => store.updateRun(run.id, { data, cost: spent(), ...extra })).catch(() => null);
    return chain;
  };
  const part = async (call: () => Promise<LabsAnswer>): Promise<GapPart> => {
    try {
      const a = await call();
      return { status: "done", rows: a.rows, cost: a.cost, total: a.total };
    } catch (err) {
      return { status: "failed", rows: [], cost: costOf(err), error: message(err) };
    }
  };
  try {
    for (const c of order.competitors) data.parts[c.domain] = { status: "running", rows: [], cost: null };
    data.own = { status: "running", rows: [], cost: null };
    await save();
    await Promise.all([
      ...order.competitors.map(async (c) => {
        data.parts[c.domain] = await part(() => ask(LABS_PATHS.intersection, intersectionPayload(c.domain, order.you, order.locationName, order.languageCode), intersectionRows));
        await save();
      }),
      (async () => {
        data.own = await part(() => ask(LABS_PATHS.ranked, rankedPayload(order.you, order.locationName, order.languageCode), rankedRows));
        await save();
      })(),
    ]);
    const all = [...order.competitors.map((c) => data.parts[c.domain]), data.own];
    const failed = all.filter((p) => p?.status === "failed");
    const usable = order.competitors.some((c) => data.parts[c.domain]?.status === "done");
    const note = failed.length
      ? `${failed.length} of ${all.length} calls failed: ${[...new Set(failed.map((p) => p?.error ?? "no answer"))].join("; ").slice(0, 400)}`
      : null;
    await save(usable ? { status: "done", note, summary: gapSummary(data, order.business) } : { status: "failed", note: note ?? "No competitor's keywords came back." });
  } catch (err) {
    await save({ status: "failed", note: `The check stopped: ${message(err)}. Calls already sent may have been charged.` });
  } finally {
    await chain;
    release();
  }
  // The Brain remembers a finished check (lib/local/brain; a failed one is left out). Only with the app's own store.
  if (store === realStore) recordLocalRun(run.id);
}
