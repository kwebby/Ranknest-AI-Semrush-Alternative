"use client";

/**
 * Rank tracking → Update → Schedule: scheduled tracking under a monthly cap (lib/local/schedule), the one
 * kind of paid work that runs by itself. Off by default. The user chooses what runs (the tracked
 * keywords' map scans always; the new reviews and the AI questions if ticked), how often and when,
 * Standard or Live, and types a monthly cap in USD; turning it on (or raising the cap) shows what it
 * may spend and asks first. Below: this month's scheduled spend against the cap, the next run, the
 * last runs with what each cost, and an estimate of a month at these settings from the same quotes the
 * runs use (asking for them sends nothing).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, Info, Pause, Play, Power, Save } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Tooltip } from "@/components/ui/Tooltip";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import {
  DEFAULT_SCHEDULE,
  KIND_WORD,
  LEDGER_WORD,
  MAX_CAP_USD,
  SCHEDULED_NEW_REVIEWS,
  WEEKDAYS,
  capOf,
  capText,
  dayWords,
  roundCap,
  describeWhat,
  describeWhen,
  ordinal,
  shortWhen,
  type LedgerRow,
  type LedgerStatus,
  type LocalEvery,
  type LocalPause,
  type LocalScheduleSettings,
  type LocalSpeed,
  type ScheduleEstimate,
  type ScheduleReply,
  usdText as usd,
} from "@/lib/local/schedule/types";
import type { LocalBusiness } from "@/lib/local/types";
import { Busy, Button, Card, FOCUS, Notice, Spinner } from "../ui";
import { SampleRunNow } from "./SampleRunNow";

type Draft = Omit<LocalScheduleSettings, "capUsd"> & { cap: string };

const EVERY = [
  { value: "weekly" as const, label: "Weekly" },
  { value: "biweekly" as const, label: "Every 2 weeks" },
  { value: "monthly" as const, label: "Monthly" },
];
const SPEEDS = [
  { value: "standard" as const, label: "Standard", title: "Queued: results within about 45 minutes, the cheapest" },
  { value: "live" as const, label: "Live", title: "Results in seconds, about three times the price" },
];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const draftOf = (s: LocalScheduleSettings | null | undefined): Draft => {
  const { capUsd, ...rest } = s ?? DEFAULT_SCHEDULE;
  return { ...rest, cap: capUsd ? capText(capUsd).slice(1) : "" };
};
const settingsOfDraft = (d: Draft): LocalScheduleSettings => {
  const { cap, ...rest } = d;
  return { ...rest, capUsd: capOf(cap) };
};
const sameDraft = (a: Draft, b: Draft) => JSON.stringify(settingsOfDraft(a)) === JSON.stringify(settingsOfDraft(b));

const STATUS_TONE: Record<LedgerStatus, StatusTone> = { running: "mid", done: "ok", partial: "mid", failed: "bad", capped: "bad", skipped: "off", interrupted: "bad" };

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; json: T & { error?: string; message?: string } }> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  return { ok: res.ok, status: res.status, json };
}

/** The schedule as saved, followed every few seconds while a scheduled run is going. */
function useSchedule(businessId: string) {
  const [reply, setReply] = useState<ScheduleReply | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await call<ScheduleReply>(`/api/local/schedule?business=${encodeURIComponent(businessId)}`);
      if (!r.ok) throw new Error(r.json.message ?? r.json.error ?? `HTTP ${r.status}`);
      setReply(r.json);
      setProblem(null);
    } catch (err) {
      setProblem((err as Error).message);
    }
  }, [businessId]);
  useEffect(() => {
    void load();
  }, [load]);
  const going = reply?.runs[0]?.status === "running";
  useEffect(() => {
    if (!going) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [going, load]);
  return { reply, setReply, problem, load };
}

/** One run's price and a month's, at the draft's settings, from the routes' own quotes (nothing is sent). */
function useEstimate(businessId: string, d: Pick<Draft, "every" | "speed" | "reviews" | "ai">, version: number) {
  const [estimate, setEstimate] = useState<ScheduleEstimate | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(async () => {
      const q = new URLSearchParams({ business: businessId, estimate: "1", every: d.every, speed: d.speed, reviews: d.reviews ? "1" : "0", ai: d.ai ? "1" : "0" });
      try {
        const r = await call<ScheduleEstimate>(`/api/local/schedule?${q.toString()}`);
        if (live) setEstimate(r.ok ? r.json : null);
      } catch {
        if (live) setEstimate(null);
      } finally {
        if (live) setLoading(false);
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [businessId, d.every, d.speed, d.reviews, d.ai, version]);
  return { estimate, loading };
}

/** A label on the left, the control on the right; stacks when narrow. */
function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="w-[92px] shrink-0 text-ink2">
          {label}
        </label>
      ) : (
        <span className="w-[92px] shrink-0 text-ink2">{label}</span>
      )}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function MonthMeter({ spent, cap, runs, monthKey }: { spent: number; cap: number | null; runs: number; monthKey: string }) {
  const month = MONTH_NAMES[Number(monthKey.slice(5, 7)) - 1] ?? "This month";
  if (!cap) {
    return (
      <p className="text-ink2">
        {month}: {usd(spent)} spent by the schedule{runs ? ` over ${runs} run${runs === 1 ? "" : "s"}` : ""}. Set a cap to turn it on.
      </p>
    );
  }
  const share = Math.max(0, spent / cap);
  const tone: StatusTone = share >= 1 ? "bad" : share >= 0.8 ? "mid" : "ok";
  const fill = tone === "bad" ? "var(--bad)" : tone === "mid" ? "var(--mid)" : "var(--acc)";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <span className="text-ink">
          <b className="font-semibold tabular-nums">{usd(spent)}</b> <span className="text-ink2">of</span> <span className="tabular-nums">{capText(cap)}</span>{" "}
          <span className="text-ink2">used in {month}</span>
        </span>
        <StatusMark tone={tone}>{tone === "bad" ? "At the cap" : tone === "mid" ? "Near the cap" : `${Math.round(share * 100)}% of the cap`}</StatusMark>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-sunk" aria-hidden>
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, share * 100)}%`, background: fill }} />
      </div>
      <span className="text-[11px] text-ink2">
        {runs} scheduled run{runs === 1 ? "" : "s"} this month · {capText(Math.max(0, Math.round((cap - spent) * 1e6) / 1e6))} left
      </span>
    </div>
  );
}

function whatRan(r: LedgerRow): string {
  const started = r.parts.filter((p) => p.outcome === "started").map((p) => p.label);
  if (started.length) return started.join(" · ");
  if (r.status === "capped") return r.note ?? "Would have passed the cap";
  const why = r.parts.find((p) => p.why)?.why;
  return why ?? r.note ?? r.parts.map((p) => KIND_WORD[p.kind]).join(" · ");
}

function LastRuns({ runs, now }: { runs: LedgerRow[]; now: number }) {
  if (!runs.length) return <p className="px-3 py-2.5 text-ink2">No scheduled runs yet. Each one shows here with what it bought and what it cost.</p>;
  return (
    <div className="max-h-[188px] overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel">
      <table className="rn-tbl w-full">
        <caption className="sr-only">The last scheduled runs: when, what they ran, what they cost and how they ended</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">What</th>
            <th scope="col" className="text-right">Cost</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap text-ink2 tabular-nums">{shortWhen(r.startedAt, now)}</td>
              <td className="max-w-[220px]">
                <span className="line-clamp-2" title={[whatRan(r), r.note].filter(Boolean).join(". ")}>
                  {whatRan(r)}
                </span>
              </td>
              <td className="text-right whitespace-nowrap tabular-nums">
                {r.status === "running" ? <span className="text-ink2">≈ {usd(r.quoted)}</span> : usd(r.cost ?? 0)}
              </td>
              <td className="whitespace-nowrap">
                <StatusMark tone={STATUS_TONE[r.status]}>{r.trigger === "sample" ? `${LEDGER_WORD[r.status]} (demo)` : LEDGER_WORD[r.status]}</StatusMark>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ScheduleSection({ business, className = "", onRan }: { business: LocalBusiness; className?: string; onRan?: () => void }) {
  const { reply, setReply, problem, load } = useSchedule(business.id);
  // When a scheduled run ends while the page is open, the page's own lists read again.
  const latest = reply?.runs[0] ?? null;
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    if (!latest) return;
    const key = `${latest.id}:${latest.status}`;
    if (seen !== null && seen !== key && latest.status !== "running") onRan?.();
    setSeen(key);
  }, [latest, seen, onRan]);
  const saved = reply?.schedule ?? null;
  const [draft, setDraft] = useState<Draft>(draftOf(null));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState<"on" | "raise" | null>(null);
  const [version, setVersion] = useState(0);
  const { estimate, loading: estimating } = useEstimate(business.id, draft, version);

  // The saved settings fill the form, until the user changes something.
  useEffect(() => {
    if (reply && !touched) setDraft(draftOf(reply.schedule?.settings));
  }, [reply, touched]);

  const on = !!saved?.enabled;
  const savedDraft = useMemo(() => draftOf(saved?.settings), [saved]);
  const dirty = !sameDraft(draft, savedDraft);
  const cap = capOf(draft.cap);
  const capProblem = draft.cap.trim() === "" ? null : cap === null ? "Type an amount in USD, like 5 or 12.50." : cap > MAX_CAP_USD ? `At most $${MAX_CAP_USD} a month.` : null;
  const raising = on && cap !== null && cap > (saved?.settings.capUsd ?? 0) + 1e-9;
  const can = reply?.can;
  const now = Date.now();

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setTouched(true);
    setNote(null);
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const post = async (body: Record<string, unknown>, label: string, done?: string) => {
    setBusy(label);
    setError(null);
    setNote(null);
    try {
      const r = await call<ScheduleReply>("/api/local/schedule", { method: "POST", body: JSON.stringify({ business: business.id, ...body }) });
      if (!r.ok) throw new Error(r.json.message ?? r.json.error ?? `HTTP ${r.status}`);
      setReply(r.json);
      setTouched(false);
      setDraft(draftOf(r.json.schedule?.settings));
      setVersion((v) => v + 1);
      if (done) setNote(done);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const save = (enabled: boolean, confirmCap?: number) =>
    post({ action: "save", enabled, settings: settingsOfDraft(draft), ...(confirmCap !== undefined ? { confirmCap } : {}) }, enabled ? "save" : "off", enabled ? undefined : "Saved. It stays off.");

  const turnOn = () => {
    if (!cap || capProblem) return setError(capProblem ?? "Type a monthly cap to turn the schedule on.");
    setError(null);
    setAsking("on");
  };
  const saveChanges = () => {
    if (on && (!cap || capProblem)) return setError(capProblem ?? "A schedule that's on needs a monthly cap.");
    if (raising) return setAsking("raise");
    void save(on, undefined);
  };
  if (!reply) {
    return (
      <Card as="section" padded={false} aria-labelledby="sch-head" className={`flex flex-col ${className}`}>
        <Head on={false} paused={null} />
        {problem ? <p className="px-3 py-2.5 text-ink2">{`Couldn't load the schedule: ${problem}`}</p> : <Busy>Loading the schedule…</Busy>}
      </Card>
    );
  }

  const paused = saved?.paused ?? null;
  const perRun = estimate?.perRun ?? null;
  const others = reply.others ?? { count: 0, caps: 0 };
  const confirmText = cap ? (
    <div className="flex flex-col gap-2">
      <p>
        This will spend up to <b className="font-semibold text-ink">{capText(cap)} a month</b> of your DataForSEO credit for {business.name} without asking each time. The cap is for this business only.
      </p>
      {others.count > 0 && (
        <p>
          {others.count} other business{others.count === 1 ? " has its" : "es have their"} own schedule with {others.count === 1 ? "a cap" : "caps"} of {capText(others.caps)}: together, scheduled tracking can spend up to{" "}
          <b className="font-semibold text-ink">{capText(roundCap(others.caps + cap))} a month</b>.
        </p>
      )}
      <p>
        {describeWhen(draft)}: {describeWhat(draft)}, {draft.speed === "live" ? "Live" : "Standard"}.
        {perRun !== null && estimate ? ` One run costs about ${usd(perRun)} at today's list prices: about ${usd(estimate.perMonth.typical)} a month, ${usd(estimate.perMonth.most)} in a month with ${estimate.runs.most} run${estimate.runs.most === 1 ? "" : "s"}.` : ""}
      </p>
      <p>A run that would pass the cap doesn't start; the schedule waits for the next month and tells you. It runs only while RanknestAI is open. Pause it or turn it off at any time.</p>
    </div>
  ) : null;

  return (
    <Card as="section" padded={false} aria-labelledby="sch-head" className={`flex flex-col ${className}`}>
      <Head on={on} paused={paused} />
      <div className="flex flex-col gap-2.5 px-3 py-2.5">
        <Row label="Runs">
          <button type="button" className="rn-chip" aria-pressed disabled title="Always included: every tracked keyword at its last grid and radius">
            Map scans · {can?.keywords ?? business.keywords.length} keyword{(can?.keywords ?? business.keywords.length) === 1 ? "" : "s"}
          </button>
          <button
            type="button"
            className="rn-chip"
            aria-pressed={draft.reviews}
            disabled={!can?.reviews && !draft.reviews}
            title={can?.reviews ? `Only the newest ${SCHEDULED_NEW_REVIEWS} reviews, merged into what's there` : (can?.reviewsWhy ?? undefined)}
            onClick={() => set("reviews", !draft.reviews)}
          >
            New reviews
          </button>
          <button
            type="button"
            className="rn-chip"
            aria-pressed={draft.ai}
            disabled={!can?.questions && !draft.ai}
            title={can?.questions ? `Ask your ${can.questions} tracked question${can.questions === 1 ? "" : "s"} again, on the last check's engines` : "Ask a question on AI visibility first"}
            onClick={() => set("ai", !draft.ai)}
          >
            AI questions{can?.questions ? ` · ${can.questions}` : ""}
          </button>
        </Row>

        <Row label="How often">
          <Segmented<LocalEvery> label="How often" size="sm" options={EVERY} value={draft.every} onChange={(v) => set("every", v)} />
        </Row>

        <Row label="Day and hour" htmlFor="sch-day">
          {draft.every === "monthly" ? (
            <select id="sch-day" className="rn-in h-7 w-auto py-0 text-xs" value={draft.monthDay} onChange={(e) => set("monthDay", Number(e.target.value))} aria-label="Day of the month">
              {MONTH_DAYS.map((d) => (
                <option key={d} value={d}>
                  The {ordinal(d)}
                </option>
              ))}
            </select>
          ) : (
            <select id="sch-day" className="rn-in h-7 w-auto py-0 text-xs" value={draft.weekday} onChange={(e) => set("weekday", Number(e.target.value))} aria-label="Day of the week">
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          )}
          <select className="rn-in h-7 w-auto py-0 text-xs tabular-nums" value={draft.hour} onChange={(e) => set("hour", Number(e.target.value))} aria-label="Hour">
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </Row>

        <Row label="Speed">
          <Segmented<LocalSpeed> label="Speed" size="sm" options={SPEEDS} value={draft.speed} onChange={(v) => set("speed", v)} />
        </Row>

        <Row label="Monthly cap for this business" htmlFor="sch-cap">
          <span className="relative inline-flex items-center">
            <span className="pointer-events-none absolute left-2 text-ink2" aria-hidden>
              $
            </span>
            <input
              id="sch-cap"
              className="rn-in h-7 w-[104px] pl-5 text-xs tabular-nums"
              inputMode="decimal"
              placeholder="5.00"
              value={draft.cap}
              onChange={(e) => set("cap", e.target.value)}
              aria-invalid={!!capProblem}
              aria-describedby="sch-cap-hint"
            />
          </span>
          <span id="sch-cap-hint" className={`text-[11px] ${capProblem ? "text-bad" : "text-ink2"}`}>
            {capProblem ?? "Required. This business's scheduled runs never spend more in a month."}
          </span>
        </Row>
        {others.count > 0 && (
          <p className="text-[11px] text-ink2">
            Each business has its own cap. {others.count} other business{others.count === 1 ? " has a" : "es have"} schedule{others.count === 1 ? "" : "s"} on, with {others.count === 1 ? "a cap" : "caps"} of {capText(others.caps)}
            {cap ? `: up to ${capText(roundCap(others.caps + cap))} a month in all` : ""}.
          </p>
        )}

        <div className="rounded-md border border-line bg-raise px-2.5 py-2" aria-live="polite">
          {estimating && !estimate ? (
            <span className="inline-flex items-center gap-1.5 text-ink2">
              <Spinner className="size-3" /> Pricing a run…
            </span>
          ) : estimate ? (
            <div className="flex flex-col gap-1">
              <span>
                <span className="text-ink2">One run ≈ </span>
                <b className="font-semibold tabular-nums">{usd(estimate.perRun)}</b>
                <span className="text-ink2"> at today's list prices · about </span>
                <b className="font-semibold tabular-nums">{usd(estimate.perMonth.typical)}</b>
                <span className="text-ink2">
                  {" "}
                  a month ({usd(estimate.perMonth.most)} with {estimate.runs.most} run{estimate.runs.most === 1 ? "" : "s"})
                </span>
              </span>
              {estimate.parts
                .filter((p) => p.price === null && p.why)
                .map((p) => (
                  <span key={p.kind} className="text-[11px] text-ink2">
                    {KIND_WORD[p.kind]} left out: {p.why}
                  </span>
                ))}
              {cap !== null && estimate.perRun > cap && <span className="text-[11px] text-bad">Your cap is below one run's price, so no run would start.</span>}
              {cap !== null && estimate.perRun <= cap && estimate.perMonth.most > cap && (
                <span className="text-[11px] text-ink2">In a month with {estimate.runs.most} runs the last may be stopped by the cap.</span>
              )}
            </div>
          ) : (
            <span className="text-ink2">The price of a run shows here.</span>
          )}
        </div>

        <MonthMeter spent={reply.month.spent} cap={saved?.settings.capUsd ?? null} runs={reply.month.runs} monthKey={reply.month.key} />

        <p className="text-ink2">
          {!on
            ? "Off. Nothing runs by itself."
            : paused?.by === "member"
              ? "Paused by you. Nothing runs until you resume it."
              : paused?.by === "cap"
                ? `Paused by the cap until ${dayWords(paused.until)}. Next run: ${shortWhen(saved?.nextRun, now)}.`
                : `Next run: ${shortWhen(saved?.nextRun, now)}.`}
        </p>

        {error && <Notice tone="bad">{error}</Notice>}
        {note && (
          <p role="status" className="text-ink2">
            {note}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {!on ? (
            <Button variant="primary" onClick={turnOn} disabled={busy !== null || !business.keywords.length} title={business.keywords.length ? "Shows what it may spend first" : "Track a keyword first"}>
              {busy === "save" ? <Spinner className="size-3.5" /> : <Power className="size-3.5" aria-hidden />} Turn on…
            </Button>
          ) : (
            <>
              <Button variant={dirty ? "primary" : "ghost"} onClick={saveChanges} disabled={busy !== null || !dirty}>
                {busy === "save" ? <Spinner className="size-3.5" /> : <Save className="size-3.5" aria-hidden />} Save changes
              </Button>
              {paused?.by === "member" ? (
                <Button onClick={() => void post({ action: "resume" }, "resume", "Resumed.")} disabled={busy !== null}>
                  {busy === "resume" ? <Spinner className="size-3.5" /> : <Play className="size-3.5" aria-hidden />} Resume
                </Button>
              ) : (
                <Button onClick={() => void post({ action: "pause" }, "pause", "Paused. Nothing runs until you resume it.")} disabled={busy !== null}>
                  {busy === "pause" ? <Spinner className="size-3.5" /> : <Pause className="size-3.5" aria-hidden />} Pause
                </Button>
              )}
              <Button variant="quiet" onClick={() => void post({ action: "off" }, "off", "Turned off. Its settings and runs are kept.")} disabled={busy !== null}>
                {busy === "off" ? <Spinner className="size-3.5" /> : <Power className="size-3.5" aria-hidden />} Turn off
              </Button>
            </>
          )}
          {!on && dirty && (
            <Button variant="quiet" onClick={() => void save(false)} disabled={busy !== null || !!capProblem}>
              Save without turning on
            </Button>
          )}
          {reply.sample && on && !paused && <SampleRunNow businessId={business.id} disabled={busy !== null} onDone={(text, failed) => { setNote(failed ? null : text); setError(failed ? text : null); void load(); }} />}
        </div>
      </div>

      <div className="border-t border-line">
        <h3 className="px-3 pt-2 text-xs font-semibold text-ink">Last scheduled runs</h3>
        <LastRuns runs={reply.runs} now={now} />
      </div>

      {asking && cap !== null && (
        <ConfirmDialog
          title={asking === "on" ? "Turn on scheduled tracking?" : "Raise the monthly cap?"}
          detail={confirmText}
          confirmLabel={asking === "on" ? `Turn on, up to ${capText(cap)} a month` : `Save, up to ${capText(cap)} a month`}
          tone="primary"
          busy={busy === "save"}
          onConfirm={() =>
            void save(true, cap).then((ok) => {
              setAsking(null);
              if (ok) setNote(asking === "on" ? `On. It spends up to ${capText(cap)} a month without asking.` : `Saved. The cap is now ${capText(cap)} a month.`);
            })
          }
          onCancel={() => setAsking(null)}
        />
      )}
    </Card>
  );
}

const ABOUT = "Runs by itself under a monthly cap, only while RanknestAI is open. A run missed while it's closed runs once when it opens. It's the only paid work that runs without asking each time.";

function Head({ on, paused }: { on: boolean; paused: LocalPause | null }) {
  const [tone, word]: [StatusTone, string] = !on ? ["off", "Off"] : paused?.by === "member" ? ["mid", "Paused"] : paused?.by === "cap" ? ["bad", "Paused by the cap"] : ["ok", "On"];
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-3 py-2">
      <h2 id="sch-head" className="flex items-center gap-1.5 text-xs font-semibold text-ink">
        <CalendarClock className="size-3.5 shrink-0" aria-hidden />
        Schedule
        <Tooltip label={ABOUT}>
          <button type="button" aria-label={`About the schedule: ${ABOUT}`} className={`rounded-full font-normal text-ink3 hover:text-ink2 ${FOCUS}`}>
            <Info className="size-3.5" aria-hidden />
          </button>
        </Tooltip>
      </h2>
      <StatusMark tone={tone}>{word}</StatusMark>
    </div>
  );
}
