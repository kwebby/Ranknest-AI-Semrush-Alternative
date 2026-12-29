/**
 * Runs the Local schedules: the one place paid work runs unattended, under the user's monthly cap.
 *
 * The app's ticker (lib/schedule/ticker) calls `tickLocalSchedules` every minute while RanknestAI is
 * open (never while it's closed). For each business whose schedule is due:
 *
 *  1. Claim it (compare-and-set on next_run) and move next_run to the next time after NOW, so a week
 *     or a month the app was closed costs one run at the next opening, never several catch-ups.
 *  2. Quote every part with the pages' own routes, in-process, without `approved` (nothing is sent):
 *     "Update all" for the tracked keywords, an "only new" review pull, the AI check of every tracked
 *     question. Parts with nothing to order are left out and say why.
 *  3. The cap: the month's scheduled spend so far (the ledger, store.spentIn) plus the quotes' total
 *     must fit the cap. If it wouldn't, nothing is ordered, the schedule pauses until the 1st of next
 *     month, and the user is told.
 *  4. The DataForSEO balance must cover the total (as the pages check), or nothing is ordered.
 *  5. The ledger row is written (status running, the quotes) BEFORE anything is ordered, so a run cut
 *     off part-way still counts at its quote.
 *  6. Each part is ordered through the same route with `approved` = its quote, inside
 *     withScheduledSpend (./grant): the routes' checkApproval lets it through only within what's left
 *     under the cap, and everything else that checks no-spend (embeddings, the Brain) still holds back.
 *     The routes do the rest exactly as for a click: approval, balance, `once` (an identical manual
 *     order already running is joined, not bought twice), the run written before anything is sent.
 *  7. The runs are followed until they finish; the ledger keeps the cost DataForSEO reported for them;
 *     one notification says what ran, what it cost and how much of the cap the month has used.
 *
 * After a restart, a ledger row still "running" that no run here owns is picked up: the runners are
 * resumed (collecting queued work is free, Live work in flight is marked interrupted, as on the pages),
 * its runs are followed to the end, and a row cut off while ordering is finished as "interrupted",
 * counted at its quote.
 *
 * Server-only.
 */

import type { LocalOrderKind, LocalOrderReply } from "@/lib/ai/tools/svc/local";
import { businessHref } from "@/components/local/href";
import { once } from "../paid";
import type { LocalBusiness } from "../types";
import { giveBack, grantFor, withScheduledSpend } from "./grant";
import {
  addLedger,
  claimSchedule,
  dueSchedules,
  forgetBusiness,
  getSchedule,
  runningLedgers,
  runsCost,
  saveSchedule,
  spentIn,
  updateLedger,
} from "./store";
import {
  SCHEDULED_NEW_REVIEWS,
  capAllows,
  capText,
  dayWords,
  monthKeyOf,
  nextLocalRun,
  nextMonthStart,
  roundCap,
  usdText,
  type LedgerPart,
  type LedgerRow,
  type LedgerStatus,
  type LocalSchedule,
  type LocalScheduleSettings,
} from "./types";
import { withoutSpend } from "@/lib/ai/no-spend";

export interface ScheduleNotice {
  dedupeKey: string;
  tone: "info" | "success" | "error";
  title: string;
  body: string;
  href: string;
  property: string | null;
  at: number;
}

export interface ScheduleDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** How often a run's progress is read while it's followed. */
  pollMs: number;
  /** The longest a run is followed before it's finished as it stands (counted at least at its quote). */
  maxFollowMs: number;
  /** A paid Local route's own POST handler, in-process (AI chat's localOrder). */
  order: (kind: LocalOrderKind, body: Record<string, unknown>) => Promise<LocalOrderReply>;
  /** Null when the DataForSEO balance covers `price`; otherwise why not (paid.checkBalance's words). */
  balance: (price: number) => Promise<string | null>;
  business: (id: string) => Promise<LocalBusiness | null>;
  /** The engines the business's last AI check asked (the AI page's default when there's none). */
  engines: (businessId: string) => Promise<string[]>;
  /** What the Local pages' GET routes do first: settle and resume runs a restart cut off (free). */
  resume: () => Promise<void>;
  notify: (n: ScheduleNotice) => Promise<void>;
}

const DEPS_KEYS: (keyof ScheduleDeps)[] = ["now", "sleep", "pollMs", "maxFollowMs", "order", "balance", "business", "engines", "resume", "notify"];

type Holder = {
  test: Partial<ScheduleDeps> | null;
  /** Businesses with a scheduled run (ordering or followed) in this process. */
  running: Map<string, Promise<unknown>>;
  /** The newest run of each business started here: resolves once its orders are placed. */
  ordered: Map<string, Promise<LedgerRow | null>>;
};
const holder = ((globalThis as { __rnLocalScheduleRunner?: Holder }).__rnLocalScheduleRunner ??= { test: null, running: new Map(), ordered: new Map() });
// A holder kept from before this field existed (the dev server reloads modules, not globalThis).
holder.ordered ??= new Map();

/** Tests swap the clock, the routes and the rest; null puts the real ones back. */
export function setScheduleTestDeps(d: Partial<ScheduleDeps> | null): void {
  holder.test = d;
}

async function realDeps(): Promise<ScheduleDeps> {
  const [{ services }, paid, store, notifications] = await Promise.all([
    import("@/lib/ai/tools/services"),
    import("../paid"),
    import("../store"),
    import("@/lib/schedule/store"),
  ]);
  return {
    now: () => services().now(),
    sleep: (ms) => services().sleep(ms),
    pollMs: 5000,
    maxFollowMs: 6 * 60 * 60_000,
    order: (kind, body) => services().localOrder(kind, body),
    balance: async (price) => {
      const refused = await paid.checkBalance(price);
      if (!refused) return null;
      const json = (await refused.json().catch(() => ({}))) as { message?: string; error?: string };
      return String(json.message ?? json.error ?? "The DataForSEO balance couldn't be checked.");
    },
    business: store.getBusiness,
    engines: async (businessId) => {
      const { DEFAULT_ENGINES } = await import("../ai/types");
      const last = (await store.listRuns(businessId, "ai", 20)).find((r) => r.status === "done");
      const run = last ? await store.getRun<{ engines?: unknown }>(last.id) : null;
      const engines = Array.isArray(run?.data?.engines) ? run.data.engines.filter((e): e is string => typeof e === "string") : [];
      return engines.length ? engines : [...DEFAULT_ENGINES];
    },
    resume: async () => {
      await services().localSettle();
    },
    notify: async (n) => {
      await notifications.addNotification({ dedupeKey: n.dedupeKey, kind: "task", tone: n.tone, title: n.title, body: n.body, href: n.href, property: n.property, dueAt: new Date(n.at) });
    },
  };
}

async function deps(): Promise<ScheduleDeps> {
  const t = holder.test;
  if (t && DEPS_KEYS.every((k) => t[k] !== undefined)) return t as ScheduleDeps;
  return { ...(await realDeps()), ...(t ?? {}) };
}

/* ───────────────────────────── quoting ───────────────────────────── */

/** A part as quoted, with the order body that bought it and (map scans) each keyword's price. Neither is stored. */
export type QuotedPart = LedgerPart & { body: Record<string, unknown> | null; prices?: Record<string, number> };

const errorOf = (reply: LocalOrderReply): string => String(reply.body.message ?? reply.body.error ?? `HTTP ${reply.status}`).slice(0, 200);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Every part the settings include, priced by the pages' own routes (no `approved`: nothing is sent,
 * nothing is spent). The runner orders these; the page's estimate shows them.
 */
export async function quoteParts(business: LocalBusiness, s: LocalScheduleSettings, d: Pick<ScheduleDeps, "order" | "engines">): Promise<QuotedPart[]> {
  const parts: QuotedPart[] = [];
  const priced = async (kind: QuotedPart["kind"], body: Record<string, unknown>, label: (reply: LocalOrderReply) => string): Promise<QuotedPart> => {
    const reply = await d.order(kind, body);
    const quote = reply.body.quote as { price?: unknown } | undefined;
    if (reply.status === 200 && quote && typeof quote.price === "number" && Number.isFinite(quote.price)) {
      // "Update all" prices each keyword: one left out while ordering gives its price back to the cap.
      const items = (reply.body.plan as { items?: { keyword?: unknown; price?: unknown }[] } | undefined)?.items;
      const prices = Array.isArray(items)
        ? Object.fromEntries(items.filter((i) => typeof i?.keyword === "string" && typeof i.price === "number").map((i) => [String(i.keyword).trim().toLowerCase(), Number(i.price)]))
        : undefined;
      return { kind, label: label(reply), quoted: quote.price, runIds: [], outcome: "quoted", why: null, body, ...(prices ? { prices } : {}) };
    }
    return { kind, label: label(reply), quoted: 0, runIds: [], outcome: "skipped", why: errorOf(reply), body: null };
  };

  const kw = business.keywords.length;
  if (!kw) parts.push({ kind: "tracking", label: "Map scans", quoted: 0, runIds: [], outcome: "skipped", why: "No keywords are tracked yet.", body: null });
  else {
    parts.push(
      await priced("tracking", { business: business.id, queue: s.speed }, (reply) => {
        const items = (reply.body.plan as { items?: unknown[] } | undefined)?.items;
        return `Map scans of ${plural(Array.isArray(items) ? items.length : kw, "keyword")}`;
      }),
    );
  }
  if (s.reviews) {
    parts.push(
      await priced("reviews", { business: business.id, own: { mode: "new", depth: SCHEDULED_NEW_REVIEWS }, queue: s.speed === "live" ? "priority" : "standard" }, () => `The newest ${SCHEDULED_NEW_REVIEWS} reviews`),
    );
  }
  if (s.ai) {
    const n = business.prompts.length;
    if (!n) parts.push({ kind: "ai", label: "AI questions", quoted: 0, runIds: [], outcome: "skipped", why: "No AI questions are tracked yet.", body: null });
    else {
      const engines = await d.engines(business.id);
      parts.push(await priced("ai", { business: business.id, prompts: business.prompts, engines, mode: s.speed }, () => `${plural(n, "AI question")} on ${plural(engines.length, "engine")}`));
    }
  }
  return parts;
}

const totalOf = (parts: readonly LedgerPart[]): number => roundCap(parts.filter((p) => p.outcome === "quoted" || p.outcome === "started").reduce((t, p) => t + p.quoted, 0));
const stored = (parts: readonly QuotedPart[]): LedgerPart[] => parts.map(({ body: _b, prices: _p, ...p }) => p);

/* ───────────────────────────── ordering ───────────────────────────── */

/**
 * The runs a route's answer says it wrote, and how the part went. Returns what of its quote was NOT
 * ordered (all of it when joined or refused; a left-out keyword's price), which goes back to the grant.
 */
function applyReply(part: QuotedPart, reply: LocalOrderReply): number {
  const body = reply.body;
  const all = part.quoted;
  if (reply.status === 409 && body.error === "running") {
    part.outcome = "joined";
    part.why = `${errorOf(reply)} Nothing was bought twice.`;
    return all;
  }
  if (reply.status !== 200) {
    part.outcome = "refused";
    part.why = `${errorOf(reply)} Nothing was bought for it.`;
    return all;
  }
  if (part.kind === "tracking") {
    const started = Array.isArray(body.started) ? (body.started as { keyword?: unknown; runId?: unknown }[]) : [];
    const skipped = Array.isArray(body.skipped) ? (body.skipped as { keyword?: unknown; why?: unknown }[]) : [];
    part.runIds = started.map((x) => x.runId).filter((x): x is string => typeof x === "string");
    part.label = `Map scans of ${plural(part.runIds.length, "keyword")}`;
    part.outcome = part.runIds.length ? "started" : "refused";
    part.why = skipped.length ? `Left out: ${skipped.map((x) => `“${String(x.keyword ?? "")}”, ${String(x.why ?? "")}`).join("; ").slice(0, 300)}` : null;
    if (!part.runIds.length) return all;
    // Keywords priced in the quote but not started (a scan of one began meanwhile): not bought.
    const unspent = roundCap(skipped.reduce((t, x) => t + (part.prices?.[String(x.keyword ?? "").trim().toLowerCase()] ?? 0), 0));
    part.quoted = roundCap(Math.max(0, all - unspent));
    return Math.min(all, unspent);
  }
  const runId = part.kind === "reviews" ? (body.run as { id?: unknown } | undefined)?.id : body.runId;
  if (body.joined === true) {
    part.outcome = "joined";
    part.why = "The same order was already running. Nothing was bought twice.";
    return all;
  }
  part.runIds = typeof runId === "string" ? [runId] : [];
  part.outcome = part.runIds.length ? "started" : "refused";
  if (!part.runIds.length) part.why = "It didn't start. Nothing was bought for it.";
  return part.runIds.length ? 0 : all;
}

/** The ledger status once its runs ended. */
function statusOf(parts: readonly LedgerPart[], statuses: Record<string, string>): LedgerStatus {
  const ordered = parts.filter((p) => p.outcome !== "skipped");
  const started = ordered.filter((p) => p.outcome === "started");
  if (!started.length) return ordered.length && ordered.every((p) => p.outcome === "joined") ? "skipped" : "failed";
  const allRan = started.length === ordered.length && parts.every((p) => p.outcome !== "refused");
  const allDone = started.every((p) => p.runIds.every((id) => statuses[id] === "done"));
  return allRan && allDone && !started.some((p) => p.why) ? "done" : "partial";
}

/* ───────────────────────────── words ───────────────────────────── */

function partWords(p: LedgerPart): string {
  if (p.outcome === "started") return p.label;
  if (p.outcome === "joined") return `${p.label}: already running`;
  if (p.outcome === "skipped") return `${p.label}: left out (${p.why ?? "nothing to order"})`;
  if (p.outcome === "refused") return `${p.label}: not run`;
  return p.label;
}

const hrefOf = (businessId: string) => businessHref(businessId, "tracking", { view: "update" });

/** The highest cost seen for every run of every part. */
const highestOf = (parts: readonly LedgerPart[]): number => parts.reduce((t, p) => t + p.runIds.reduce((u, id) => u + (p.costs?.[id] ?? 0), 0), 0);

/** Runs that ended this way may have been charged for work already sent: their part counts at least at its quote. */
const DOUBTFUL = new Set(["interrupted", "failed"]);

/**
 * What a finished run counts: each part's highest reported cost, or its quote when that's more and one
 * of its runs ended interrupted or failed.
 */
function settledOf(parts: readonly LedgerPart[], statuses: Record<string, string>): number {
  return parts.reduce((t, p) => {
    const seen = p.runIds.reduce((u, id) => u + (p.costs?.[id] ?? 0), 0);
    return t + (p.runIds.some((id) => DOUBTFUL.has(statuses[id] ?? "")) ? Math.max(p.quoted, seen) : seen);
  }, 0);
}

const TITLE: Record<LedgerStatus, string> = {
  running: "is running",
  done: "ran",
  partial: "partly ran",
  failed: "didn't run",
  capped: "is paused by your cap",
  skipped: "had nothing to run",
  interrupted: "was cut off",
};

/* ───────────────────────────── one run ───────────────────────────── */

interface RunContext {
  now: number;
  dueAt: string | null;
  trigger: LedgerRow["trigger"];
}

/** The months' words for a notification: "This month: $0.18 of your $1.00 cap." */
async function monthWords(businessId: string, cap: number | null, at: number): Promise<{ spent: number; text: string }> {
  const { spent } = await spentIn(businessId, monthKeyOf(at));
  return { spent, text: cap ? `This month: ${usdText(spent)} of your ${capText(cap)} cap.` : `This month: ${usdText(spent)}.` };
}

async function finishLedger(
  row: LedgerRow,
  business: LocalBusiness,
  cap: number | null,
  d: ScheduleDeps,
  opts: { interrupted?: boolean; resumed?: boolean } = {},
): Promise<LedgerRow | null> {
  const parts = row.parts.map((p) => ({ ...p, costs: { ...(p.costs ?? {}) } }));
  const ids = parts.flatMap((p) => p.runIds);
  // The highest cost each run has reported, kept on the ledger row as it rises: a run deleted meanwhile
  // (or after a restart) can't lower what the month counts.
  const keepHighest = async (state: Awaited<ReturnType<typeof runsCost>>) => {
    let rose = false;
    for (const p of parts) {
      for (const id of p.runIds) {
        const c = state.costs[id];
        if (typeof c === "number" && c > (p.costs[id] ?? 0) + 1e-12) {
          p.costs[id] = c;
          rose = true;
        }
      }
    }
    if (rose) await updateLedger(row.id, { parts, cost: roundCap(highestOf(parts)) });
  };
  const start = d.now();
  let state = await runsCost(ids);
  await keepHighest(state);
  let timedOut = false;
  while (state.running > 0) {
    if (d.now() - start >= d.maxFollowMs) {
      timedOut = true;
      break;
    }
    await d.sleep(d.pollMs);
    state = await runsCost(ids);
    await keepHighest(state);
  }
  const end = d.now();
  const status: LedgerStatus = opts.interrupted ? "interrupted" : timedOut ? "partial" : statusOf(parts, state.statuses);
  // A run cut off while ordering, or followed for too long, is counted at least at its quote; so is any
  // part with a run that ended interrupted or failed (work already sent may have been charged).
  const cost = Math.max(settledOf(parts, state.statuses), opts.interrupted || timedOut ? row.quoted : 0);
  const notes = [
    opts.interrupted ? "RanknestAI closed or restarted while this was being ordered, so it counts at its quoted price." : null,
    opts.resumed && !opts.interrupted ? "RanknestAI restarted while this ran; its queued work was collected afterwards." : null,
    timedOut ? "Some of its work hadn't finished after 6 hours; it counts at least at its quoted price." : null,
  ].filter(Boolean);
  const done = await updateLedger(row.id, { status, phase: "finished", parts, cost: roundCap(cost), note: notes.length ? notes.join(" ") : row.note, finishedAt: end });
  const month = await monthWords(business.id, cap, end);
  const what = parts.map(partWords).join("; ");
  await d
    .notify({
      dedupeKey: `local-schedule:${row.id}`,
      tone: status === "done" ? "success" : status === "partial" || status === "skipped" ? "info" : "error",
      title: `Scheduled tracking for ${business.name} ${TITLE[status]}`,
      body: `${what}. Cost ${usdText(roundCap(cost))}${status === "done" || status === "partial" ? ` (quoted ${usdText(row.quoted)})` : ""}. ${month.text}${notes.length ? ` ${notes.join(" ")}` : ""}`,
      href: hrefOf(business.id),
      property: business.property,
      at: end,
    })
    .catch(() => undefined);
  return done;
}

/**
 * One scheduled run of a business, to its end. `ordered` hears the ledger row once the orders are
 * placed (or why none were). Never throws.
 */
async function runOne(s: LocalSchedule, ctx: RunContext, d: ScheduleDeps, ordered: (row: LedgerRow | null) => void): Promise<LedgerRow | null> {
  try {
    const business = await d.business(s.businessId);
    if (!business) {
      await forgetBusiness(s.businessId);
      ordered(null);
      return null;
    }
    // As it is now: switched off, paused or left without a cap since it was claimed means nothing runs.
    const fresh = await getSchedule(s.businessId);
    const cap = fresh?.settings.capUsd ?? null;
    if (!fresh || !fresh.enabled || fresh.paused?.by === "member" || !cap || cap <= 0) {
      ordered(null);
      return null;
    }
    const settings = fresh.settings;
    const month = monthKeyOf(ctx.now);
    const base = { businessId: business.id, month, trigger: ctx.trigger, dueAt: ctx.dueAt, at: ctx.now } as const;
    const href = hrefOf(business.id);

    // 1. The quotes, from the pages' own routes. Nothing is sent.
    const parts = await quoteParts(business, settings, d);
    const priced = parts.filter((p) => p.outcome === "quoted");
    const total = totalOf(parts);
    if (!priced.length) {
      const row = await addLedger({ ...base, status: "skipped", phase: "finished", parts: stored(parts), quoted: 0, cost: 0, finished: true, note: "Nothing to run." });
      await d.notify({
        dedupeKey: `local-schedule:${row?.id ?? `${business.id}:${ctx.now}`}`,
        tone: "info",
        title: `Scheduled tracking for ${business.name} had nothing to run`,
        body: `${parts.map(partWords).join("; ")}. Nothing was bought.`,
        href,
        property: business.property,
        at: ctx.now,
      }).catch(() => undefined);
      ordered(row);
      return row;
    }

    // 2. The cap: this month's scheduled spend plus this run must fit.
    const { spent } = await spentIn(business.id, month);
    const verdict = capAllows(cap, spent, total);
    if (!verdict.ok) {
      const until = nextMonthStart(ctx.now);
      const next = nextLocalRun(settings, fresh.anchor, until.getTime() - 1);
      await saveSchedule(business.id, { paused: { by: "cap", until: until.toISOString() }, nextRun: next });
      const row = await addLedger({
        ...base,
        status: "capped",
        phase: "finished",
        parts: stored(parts),
        quoted: total,
        cost: 0,
        finished: true,
        note: `It would cost about ${usdText(total)}, and ${usdText(spent)} of the ${capText(cap)} cap is used this month.`,
      });
      await d.notify({
        // One a month per business and cap: the pause holds until the month changes or the cap goes up, and a
        // higher cap that still stops a run says so again. Not "failed": the cap did its job.
        dedupeKey: `local-schedule-cap:${business.id}:${month}:${cap}`,
        tone: "info",
        title: `Scheduled tracking for ${business.name} is paused by your cap`,
        body: `The next run would cost about ${usdText(total)}, and ${usdText(spent)} of your ${capText(cap)} monthly cap is used. Nothing was bought. It starts again on ${dayWords(until.toISOString())}; raise the cap on Rank tracking → Update to run sooner.`,
        href,
        property: business.property,
        at: ctx.now,
      }).catch(() => undefined);
      ordered(row);
      return row;
    }

    // 3. The balance, as the pages check it.
    const short = await d.balance(total);
    if (short) {
      const row = await addLedger({ ...base, status: "failed", phase: "finished", parts: stored(parts), quoted: total, cost: 0, finished: true, note: short });
      await d.notify({
        dedupeKey: `local-schedule:${row?.id ?? `${business.id}:${ctx.now}`}`,
        tone: "error",
        title: `Scheduled tracking for ${business.name} didn't run`,
        body: `${short} It tries again at its next time.`,
        href,
        property: business.property,
        at: ctx.now,
      }).catch(() => undefined);
      ordered(row);
      return row;
    }

    // 4. The ledger row, before anything is ordered: a stop from here on still counts at the quote.
    const row = await addLedger({ ...base, status: "running", phase: "ordering", parts: stored(parts), quoted: total });
    if (!row) {
      ordered(null);
      return null;
    }

    // 5. The orders, through the same routes, with each quote approved — inside the one exception.
    const grant = grantFor(business.id, row.id, verdict.left);
    try {
      await withScheduledSpend(grant, async () => {
        for (const part of parts) {
          if (part.outcome !== "quoted" || !part.body) continue;
          const mark = grant.taken.length;
          const reply = await d.order(part.kind, { ...part.body, approved: part.quoted }).catch((err): LocalOrderReply => ({ status: 500, body: { message: String((err as Error)?.message ?? err) } }));
          // checkApproval took the price before the route's balance check and paid.once: what wasn't
          // ordered goes back, so a joined or refused part doesn't use up the cap.
          giveBack(grant, mark, applyReply(part, reply));
          // What can still be bought: parts started plus parts not ordered yet (a stop here counts them).
          await updateLedger(row.id, { parts: stored(parts), quoted: totalOf(parts) });
        }
      });
    } finally {
      grant.open = false;
    }
    const placed = (await updateLedger(row.id, { phase: "following", parts: stored(parts), quoted: totalOf(parts) })) ?? { ...row, phase: "following" as const, parts: stored(parts), quoted: totalOf(parts) };
    ordered(placed);

    // 6. Followed to the end; the real cost kept; one notification.
    return await finishLedger(placed, business, cap, d);
  } catch (err) {
    console.error("[local schedule] a run failed:", String((err as Error)?.message ?? err).slice(0, 200));
    ordered(null);
    return null;
  }
}

/**
 * Starts one run of a claimed schedule in the background (one per business at a time). `ordered`
 * resolves when its orders are placed; `finished` when its runs have ended and it's recorded.
 */
function startRun(s: LocalSchedule, ctx: RunContext, d: ScheduleDeps): { ordered: Promise<LedgerRow | null>; finished: Promise<LedgerRow | null> } {
  let mark!: (row: LedgerRow | null) => void;
  const orderedP = new Promise<LedgerRow | null>((r) => (mark = r));
  // Withheld everywhere but the orders themselves (./grant): quotes, the Brain, everything a run sets off.
  const { promise, joined } = once(`local-schedule:${s.businessId}`, () => withoutSpend(() => runOne(s, ctx, d, mark)));
  if (joined) {
    // A run of this business is already going here: this claim adds nothing.
    mark(null);
    return { ordered: orderedP, finished: Promise.resolve(null) };
  }
  const finished: Promise<LedgerRow | null> = promise.finally(() => {
    if (holder.running.get(s.businessId) === finished) holder.running.delete(s.businessId);
  });
  holder.running.set(s.businessId, finished);
  holder.ordered.set(s.businessId, orderedP);
  return { ordered: orderedP, finished };
}

/* ───────────────────────────── after a restart ───────────────────────────── */

/** Ledger rows left running by a run this process doesn't own: followed to their end in the background. */
async function sweep(d: ScheduleDeps): Promise<number> {
  const rows = (await runningLedgers()).filter((r) => !holder.running.has(r.businessId));
  if (!rows.length) return 0;
  // Free: queued work already posted is collected; Live work in flight is marked interrupted.
  await withoutSpend(() => d.resume()).catch(() => undefined);
  let n = 0;
  for (const row of rows) {
    if (holder.running.has(row.businessId)) continue;
    const business = await d.business(row.businessId);
    if (!business) {
      await forgetBusiness(row.businessId);
      continue;
    }
    const cap = (await getSchedule(row.businessId))?.settings.capUsd ?? null;
    const p = withoutSpend(() => finishLedger(row, business, cap, d, { interrupted: row.phase === "ordering", resumed: true })).catch(() => null);
    const tracked = p.finally(() => {
      if (holder.running.get(row.businessId) === tracked) holder.running.delete(row.businessId);
    });
    holder.running.set(row.businessId, tracked);
    n++;
  }
  return n;
}

/* ───────────────────────────── the tick ───────────────────────────── */

export interface LocalTickReport {
  /** Businesses whose run started. */
  started: string[];
  /** Runs a restart cut off, picked up again. */
  resumed: number;
}

/**
 * One pass, at `now` (the ticker's clock): pick up runs a restart cut off, then start every due
 * schedule (each runs in the background). Never throws.
 */
export async function tickLocalSchedules(now: number): Promise<LocalTickReport> {
  const report: LocalTickReport = { started: [], resumed: 0 };
  try {
    const d = await deps();
    report.resumed = await sweep(d);
    for (const row of await dueSchedules(now)) {
      if (holder.running.has(row.businessId)) continue;
      // From NOW, not from the run it replaces: a run missed while the app was closed runs once.
      const next = nextLocalRun(row.settings, row.anchor, now);
      const claimed = await claimSchedule(row, { now, next });
      if (!claimed) continue;
      startRun(claimed, { now, dueAt: row.nextRun, trigger: "schedule" }, d);
      report.started.push(row.businessId);
    }
  } catch (err) {
    console.error("[local schedule] tick failed:", String((err as Error)?.message ?? err).slice(0, 200));
  }
  return report;
}

/** Waits for every scheduled run this process has going (tests; a clean stop). */
export async function settleScheduledRuns(): Promise<void> {
  while (holder.running.size) await Promise.all([...holder.running.values()].map((p) => p.catch(() => undefined)));
}

/** The ledger row of the business's newest run started here, once its orders are placed (null: none, or nothing ordered). */
export const whenOrdered = (businessId: string): Promise<LedgerRow | null> => holder.ordered.get(businessId) ?? Promise.resolve(null);

/** True while a scheduled run of this business is going in this process. */
export const scheduledRunGoing = (businessId: string): boolean => holder.running.has(businessId);

/** Prices every part the settings include, for the page's estimate (free: nothing is sent). */
export async function estimateParts(business: LocalBusiness, s: LocalScheduleSettings): Promise<QuotedPart[]> {
  const d = await deps();
  return withoutSpend(() => quoteParts(business, s, d));
}
