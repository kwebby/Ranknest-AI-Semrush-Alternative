"use client";

import Link from "next/link";
import { Pause, Play, Trash2, X } from "lucide-react";
import { isAppPath } from "@/lib/http/appPath";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import {
  describeCadence,
  describeTask,
  siteLabel,
  taskTitle,
  whenLabel,
  type ScheduleRecord,
  type ScheduleRunStatus,
} from "@/lib/schedule/types";
import { Button, Note, SUBHEAD } from "../ui";

/**
 * One schedule or reminder: its row in the list, and its details in the side panel.
 *
 * AI chat makes these, reminder text included, so every site icon here is `untrusted`: the app shows
 * only icons it already has.
 */

export const STATUS: Record<ScheduleRunStatus, { label: string; tone: StatusTone }> = {
  running: { label: "Running", tone: "mid" },
  done: { label: "Done", tone: "ok" },
  error: { label: "Failed", tone: "bad" },
  skipped: { label: "Skipped", tone: "off" },
  interrupted: { label: "Cut off", tone: "mid" },
  waiting: { label: "Waiting", tone: "mid" },
};

export const rowTitle = (s: ScheduleRecord): string =>
  s.kind === "reminder" ? String(s.params.text ?? "Reminder") : taskTitle(s.kind, s.property);

/** A reminder that went off, or a one-time task that ran: history, not something to pause or resume. */
export const isFinished = (s: ScheduleRecord): boolean =>
  !s.enabled && (s.kind === "reminder" || (s.cadence.every === "once" && !s.nextRun));

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const whenOf = (s: ScheduleRecord): string => (s.kind === "reminder" ? whenLabel(s.nextRun ?? s.lastRun) : describeCadence(s.cadence));
const resultLink = (s: ScheduleRecord): string | null => (s.lastResult?.href && isAppPath(s.lastResult.href) ? s.lastResult.href : null);

export interface RowActions {
  busy: boolean;
  error: string | null;
  onToggle: () => void;
  onDelete: () => void;
}

function Actions({ s, busy, onToggle, onDelete, full = false }: { s: ScheduleRecord; full?: boolean } & RowActions) {
  const title = rowTitle(s);
  const width = full ? "w-full" : "";
  return (
    <>
      {!isFinished(s) && (
        <Button busy={busy} onClick={onToggle} aria-label={`${s.enabled ? "Pause" : "Resume"}: ${title}`} className={width}>
          {!busy && (s.enabled ? <Pause aria-hidden /> : <Play aria-hidden />)}
          {s.enabled ? "Pause" : "Resume"}
        </Button>
      )}
      <Button
        variant={full ? "secondary" : "quiet"}
        onClick={onDelete}
        aria-haspopup="dialog"
        aria-label={`${s.kind === "reminder" ? "Delete reminder" : "Delete schedule"}: ${title}`}
        className={width}
      >
        <Trash2 aria-hidden /> Delete
      </Button>
    </>
  );
}

export function Row({ s, selected, onSelect, ...actions }: { s: ScheduleRecord; selected: boolean; onSelect: () => void } & RowActions) {
  const reminder = s.kind === "reminder";
  const last = s.lastResult;
  const href = resultLink(s);
  const finished = isFinished(s);
  return (
    <li className={`flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 text-xs sm:flex-nowrap ${selected ? "bg-tint" : ""}`}>
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <button
            type="button"
            aria-pressed={selected}
            onClick={onSelect}
            className="min-w-0 cursor-pointer rounded text-left font-medium text-ink [overflow-wrap:anywhere] hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-acc"
          >
            <SiteText untrusted>{rowTitle(s)}</SiteText>
          </button>
          <span className="rn-tag">{whenOf(s)}</span>
          {!s.enabled && !finished && (
            <StatusMark tone="off" className="text-[11px] text-ink2">
              Paused
            </StatusMark>
          )}
        </div>
        <p className="text-[11px] leading-4 text-ink2">
          <SiteText untrusted>
            {reminder ? (s.property ? siteLabel(s.property) : "General") : capital(describeTask(s.kind, s.params, s.property))}
          </SiteText>
          {s.enabled && <> · Next: {whenLabel(s.nextRun)}</>}
        </p>
        {last ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-ink2">
            <StatusMark tone={STATUS[last.status].tone} className="text-ink">
              {STATUS[last.status].label}
            </StatusMark>
            <span>{whenLabel(last.at)}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <SiteText untrusted>{last.summary}</SiteText>
            </span>
            {href && (
              <Link href={href} className="font-medium text-acc-ink hover:underline">
                Open result
              </Link>
            )}
          </div>
        ) : (
          !reminder && <p className="text-[11px] leading-4 text-ink2">Not run yet.</p>
        )}
        {actions.error && (
          <Note tone="error" className="mt-1">
            {actions.error}
          </Note>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        <Actions s={s} {...actions} />
      </div>
    </li>
  );
}

/** The side panel: the selected one in full, or how to pick one, and where new ones are made. */
export function Details({ s, onClose, ...actions }: { s: ScheduleRecord | null; onClose?: () => void } & RowActions) {
  const part = "flex flex-col gap-2 border-t border-line px-4 pb-4 pt-3 text-xs";
  const last = s?.lastResult;
  const href = s ? resultLink(s) : null;
  return (
    <>
      <div className="flex items-start gap-2 px-4 py-3">
        <div className="min-w-0 flex-1" aria-live="polite">
          {s ? (
            <>
              <p className="text-[11px] text-ink3">{s.kind === "reminder" ? "Reminder" : "Scheduled task"}</p>
              <h2 className="mt-0.5 text-[13px] font-semibold leading-5 text-ink [overflow-wrap:anywhere]">
                <SiteText untrusted>{rowTitle(s)}</SiteText>
              </h2>
            </>
          ) : (
            <>
              <h2 className="text-[13px] font-semibold leading-5 text-ink">Nothing selected</h2>
              <p className="mt-0.5 text-xs text-ink2">Pick a task or a reminder to see its last run, pause it or delete it.</p>
            </>
          )}
        </div>
        {onClose && (
          <Button variant="quiet" size="sm" className="rn-btn-icon" aria-label="Close details" title="Close details" onClick={onClose}>
            <X aria-hidden />
          </Button>
        )}
      </div>
      {s && (
        <>
          <section className={part}>
            <h3 className={SUBHEAD}>When</h3>
            <dl className="flex flex-col gap-2">
              {[
                { k: s.kind === "reminder" ? "Time" : "Repeats", v: whenOf(s) },
                ...(s.property ? [{ k: "Property", v: <Site site={siteLabel(s.property)} untrusted wrap /> }] : []),
                ...(isFinished(s) ? [] : [{ k: "Next", v: s.enabled ? whenLabel(s.nextRun) : "Paused" }]),
              ].map(({ k, v }) => (
                <div key={k} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
                  <dt className="shrink-0 text-ink2">{k}</dt>
                  <dd className="min-w-0 text-right text-ink [overflow-wrap:anywhere]">{v}</dd>
                </div>
              ))}
            </dl>
          </section>
          {s.kind !== "reminder" && (
            <section className={part}>
              <h3 className={SUBHEAD}>What it does</h3>
              <p className="text-ink2 [overflow-wrap:anywhere]">
                <SiteText untrusted>{capital(describeTask(s.kind, s.params, s.property))}</SiteText>
              </p>
            </section>
          )}
          <section className={part}>
            <h3 className={SUBHEAD}>Last run</h3>
            {last ? (
              <>
                <StatusMark tone={STATUS[last.status].tone} className="text-ink">
                  {STATUS[last.status].label}
                </StatusMark>
                <p className="text-ink2 [overflow-wrap:anywhere]">
                  {whenLabel(last.at)}. <SiteText untrusted>{last.summary}</SiteText>
                </p>
              </>
            ) : (
              <p className="text-ink2">{s.kind === "reminder" ? "It has not gone off yet." : "Not run yet."}</p>
            )}
            {href && (
              <Link href={href} className="rn-btn w-full">
                Open result
              </Link>
            )}
          </section>
          <section className={part}>
            <h3 className={SUBHEAD}>Actions</h3>
            {actions.error && <Note tone="error">{actions.error}</Note>}
            <Actions s={s} {...actions} full />
          </section>
        </>
      )}
      <section className={part}>
        <h3 className={SUBHEAD}>Add one</h3>
        <p className="text-ink2">Schedules and reminders are made in AI chat, for example “audit my site every Monday at 9”.</p>
        <Link href="/ai/chat" className="rn-btn w-full">
          Open AI chat
        </Link>
      </section>
    </>
  );
}
