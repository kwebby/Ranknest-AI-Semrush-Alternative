/**
 * Scheduled Local tracking (lib/local/schedule): the one kind of paid work that runs by itself, under
 * a monthly cap the user sets.
 *
 * GET ?business=<id>: its schedule (or none yet), this month's scheduled spend against the cap, the
 * last scheduled runs, and what can be included. Free.
 * GET ?business=<id>&estimate=1&every=&speed=&reviews=1&ai=1: what one run would cost at those
 * settings, priced by the pages' own routes (nothing is sent), and the month at that pace. Free.
 * GET (no business): every business's schedule, for Settings → Schedules & reminders. Free.
 *
 * POST { business, action: "save", settings, enabled, confirmCap? }: saves the settings. Turning it on,
 * or raising the cap while it's on, needs `confirmCap` equal to the new cap: the user saw and
 * accepted "this will spend up to $X a month without asking each time". It never turns on without a
 * cap. POST { business, action: "pause" | "resume" | "off" }.
 *
 * Same-site JSON only for POST (refuseCrossSite), as every write that can lead to spending.
 */
import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { bodyOf } from "@/lib/local/paid";
import { getBusiness, listBusinesses, listRuns } from "@/lib/local/store";
import { estimateParts } from "@/lib/local/schedule/runner";
import { getSchedule, listLedger, listSchedules, saveSchedule, spentIn } from "@/lib/local/schedule/store";
import {
  DEFAULT_SCHEDULE,
  anchorFor,
  monthKeyOf,
  nextLocalRun,
  roundCap,
  runsPerMonth,
  settingsOf,
  storedSettings,
  capText,
  type LocalPause,
  type LocalSchedule,
  type LocalScheduleSettings,
  type ScheduleEstimate,
  type ScheduleReply,
} from "@/lib/local/schedule/types";
import type { LocalBusiness } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Demo mode only: the page offers a "Run now" button (./run-now/route.ts). */
const SAMPLE_MODE = process.env.RANKNEST_SAMPLE === "1";

/** The services' clock (tests and the sample world set it), as the ticker reads it. */
const nowMs = async (): Promise<number> => (await import("@/lib/ai/tools/services")).services().now();

/** What can be included now, from what's been done for the business (free). */
async function canOf(business: LocalBusiness): Promise<ScheduleReply["can"]> {
  const pulls = await listRuns(business.id, "reviews", 50);
  // Only new reviews can be pulled once the business's own reviews were pulled at least once.
  const own = pulls.some((r) => r.status === "done" && !r.label.startsWith("Competitors"));
  return {
    keywords: business.keywords.length,
    reviews: own,
    reviewsWhy: own ? null : "Pull your reviews once on the Reviews page first; after that only the new ones are pulled.",
    questions: business.prompts.length,
  };
}

/** The other businesses whose schedule is on: each has its own cap, so together they may spend their sum. */
async function othersOf(businessId: string): Promise<ScheduleReply["others"]> {
  const [schedules, businesses] = await Promise.all([listSchedules(), listBusinesses()]);
  const exists = new Set(businesses.map((b) => b.id));
  const on = schedules.filter((s) => s.businessId !== businessId && s.enabled && exists.has(s.businessId) && (s.settings.capUsd ?? 0) > 0);
  return { count: on.length, caps: roundCap(on.reduce((t, s) => t + (s.settings.capUsd ?? 0), 0)) };
}

async function replyFor(business: LocalBusiness): Promise<ScheduleReply> {
  const now = await nowMs();
  const [schedule, runs, month, can, others] = await Promise.all([getSchedule(business.id), listLedger(business.id, 12), spentIn(business.id, monthKeyOf(now)), canOf(business), othersOf(business.id)]);
  return { schedule, month: { key: monthKeyOf(now), spent: month.spent, cap: schedule?.settings.capUsd ?? null, runs: month.runs }, runs, can, others, sample: SAMPLE_MODE };
}

async function estimateFor(business: LocalBusiness, params: URLSearchParams): Promise<ScheduleEstimate> {
  const every = params.get("every") === "biweekly" || params.get("every") === "monthly" ? (params.get("every") as LocalScheduleSettings["every"]) : "weekly";
  const s: LocalScheduleSettings = { ...DEFAULT_SCHEDULE, every, speed: params.get("speed") === "live" ? "live" : "standard", reviews: params.get("reviews") === "1", ai: params.get("ai") === "1" };
  const parts = await estimateParts(business, s);
  const perRun = roundCap(parts.filter((p) => p.outcome === "quoted").reduce((t, p) => t + p.quoted, 0));
  const runs = runsPerMonth(every);
  return {
    parts: parts.map((p) => ({ kind: p.kind, label: p.label, price: p.outcome === "quoted" ? p.quoted : null, why: p.why })),
    perRun,
    runs,
    perMonth: { typical: roundCap(perRun * runs.typical), most: roundCap(perRun * runs.most) },
    checked: null,
  };
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const id = params.get("business");
  if (!id) {
    // Settings → Schedules & reminders: every business's schedule, with its name and this month's spend.
    const now = await nowMs();
    const [schedules, businesses] = await Promise.all([listSchedules(), listBusinesses()]);
    const byId = new Map(businesses.map((b) => [b.id, b]));
    const rows = [];
    for (const s of schedules) {
      const b = byId.get(s.businessId);
      if (!b) continue;
      const month = await spentIn(b.id, monthKeyOf(now));
      rows.push({ business: { id: b.id, name: b.name, property: b.property, domain: b.domain }, schedule: s, month: { spent: month.spent, cap: s.settings.capUsd, runs: month.runs } });
    }
    return NextResponse.json({ schedules: rows }, { headers: NO_STORE });
  }
  const business = await getBusiness(id);
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  if (params.get("estimate") === "1") return NextResponse.json(await estimateFor(business, params), { headers: NO_STORE });
  return NextResponse.json(await replyFor(business), { headers: NO_STORE });
}

/** The next run for these settings, from `now`, unless it's off or paused (a cap pause waits for its month). */
function nextFor(enabled: boolean, s: LocalScheduleSettings, anchor: string | null, paused: LocalPause | null, now: number): Date | null {
  if (!enabled || !s.capUsd || paused?.by === "member") return null;
  if (paused?.by === "cap") return nextLocalRun(s, anchor, Math.max(now, Date.parse(paused.until) - 1));
  return nextLocalRun(s, anchor, now);
}

const sameWhen = (a: LocalScheduleSettings, b: LocalScheduleSettings) => a.every === b.every && a.weekday === b.weekday && a.hour === b.hour && a.monthDay === b.monthDay;

export async function POST(req: Request) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't here any more." }, { status: 404 });
  const now = await nowMs();
  const was: LocalSchedule | null = await getSchedule(business.id);
  const action = body.action;

  if (action === "pause" || action === "resume" || action === "off") {
    if (!was?.enabled) return NextResponse.json({ error: "off", message: "The schedule is off." }, { status: 409 });
    if (action === "off") await saveSchedule(business.id, { enabled: false, paused: null, nextRun: null });
    else if (action === "pause") await saveSchedule(business.id, { paused: { by: "member" }, nextRun: null });
    else await saveSchedule(business.id, { paused: null, nextRun: nextFor(true, was.settings, was.anchor, null, now) });
    return NextResponse.json(await replyFor(business), { headers: NO_STORE });
  }
  if (action !== "save") return NextResponse.json({ error: "action", message: "Say what to do: save, pause, resume or off." }, { status: 400 });

  const settings = settingsOf(body.settings);
  if (typeof settings === "string") return NextResponse.json({ error: "settings", message: settings }, { status: 400 });
  const enabled = body.enabled === true;
  if (enabled && !settings.capUsd) return NextResponse.json({ error: "cap", message: "Type a monthly cap to turn the schedule on." }, { status: 400 });
  if (enabled && !business.keywords.length) return NextResponse.json({ error: "keywords", message: "Track at least one keyword first: scan it on the map grid." }, { status: 400 });

  // The user's yes to spending without asking: turning it on, or a higher cap while it's on.
  const before = was ? was.settings : storedSettings({});
  const turningOn = enabled && !was?.enabled;
  const raising = enabled && !!was?.enabled && (settings.capUsd ?? 0) > (before.capUsd ?? 0) + 1e-9;
  if ((turningOn || raising) && !(typeof body.confirmCap === "number" && Math.abs(body.confirmCap - (settings.capUsd ?? -1)) < 1e-9)) {
    return NextResponse.json(
      { error: "confirm", message: `Confirm first: this will spend up to ${capText(settings.capUsd ?? 0)} a month of your DataForSEO credit without asking each time.` },
      { status: 409 },
    );
  }

  // Every two weeks keeps its alternating weeks unless the day or hour changed.
  const anchor = settings.every !== "biweekly" ? null : was?.anchor && was.settings.every === "biweekly" && sameWhen(was.settings, settings) ? was.anchor : anchorFor(settings, now);
  // A user's pause stays; a cap pause ends when the cap goes up (or the schedule is turned off).
  let paused: LocalPause | null = enabled ? (was?.paused ?? null) : null;
  if (paused?.by === "cap" && (settings.capUsd ?? 0) > (before.capUsd ?? 0) + 1e-9) paused = null;
  await saveSchedule(business.id, { enabled, settings, anchor, paused, nextRun: nextFor(enabled, settings, anchor, paused, now) });
  return NextResponse.json(await replyFor(business), { headers: NO_STORE });
}
