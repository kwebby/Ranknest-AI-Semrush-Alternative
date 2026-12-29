"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarDays, List, RotateCw } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { describeCadence, describeTask, type ScheduleRecord, type SchedulesResponse } from "@/lib/schedule/types";
import { notificationPermission, requestNotificationPermission } from "@/components/notifications/NotificationCenter";
import type { PermissionState } from "@/components/notifications/logic";
import { SettingsPage, usePanelBeside } from "../SettingsPage";
import { Button, CARD_WIDTH, ConfirmDialog, Delayed, Empty, Note, Panel, Skeleton } from "../ui";
import { useView } from "../useView";
import { Details, Row } from "./rows";
import { WeekView } from "./WeekView";
import { LocalSchedulesList } from "@/components/local/schedule/SettingsList";

/**
 * Settings → Schedules & reminders: every scheduled task and reminder, of every property, in one
 * place the user can see, pause and delete — AI chat makes them (schedule_task, remind_me) but a
 * chat sees only its own property's, so this page is where nothing can hide.
 *
 * Each row says what runs, how often, the next run, and the last run's result with a link to it.
 * Pause / Resume switch it (a resumed schedule's next run is worked out from now); Delete asks
 * first (ConfirmDialog) and says what stays. The side panel has the selected one in full, and the
 * week view puts them all on a calendar. The system-notifications notice shows the browser's
 * permission and asks for it from a click, the one place a denied prompt can be revisited.
 */

const VIEWS = [
  { value: "list", label: "List", icon: List },
  { value: "week", label: "Week", icon: CalendarDays },
] as const;

type Show = "all" | "tasks" | "reminders";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { code: body.error });
  return body;
}

export function SchedulesPage() {
  const [rows, setRows] = useState<ScheduleRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [confirm, setConfirm] = useState<ScheduleRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [view, setView] = useView(["list", "week"] as const);
  const [show, setShow] = useState<Show>("all");
  const [picked, setPicked] = useState<string | null>(null);
  const beside = usePanelBeside();

  const load = useCallback(async () => {
    try {
      const data = await api<SchedulesResponse>("/api/schedules");
      setRows(data.schedules);
      setError(null);
    } catch (err) {
      setError((err as { code?: string }).code === "no_db" ? "The app's database isn't available right now." : "Schedules could not be loaded.");
    }
  }, []);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    // Running tasks finish while the page is open: look again every half minute.
    const t = setInterval(() => void load(), 30_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(t);
    };
  }, [load]);

  const toggle = async (s: ScheduleRecord) => {
    setBusy(s.id);
    setRowError(null);
    try {
      await api(`/api/schedules/${s.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !s.enabled }) });
      await load();
    } catch (err) {
      setRowError({
        id: s.id,
        text: (err as { code?: string }).code === "passed" ? "Its time has passed, so it can't be switched back on. Ask AI chat for a new one." : "That didn't save. Try again.",
      });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!confirm) return;
    setDeleting(true);
    try {
      await api(`/api/schedules/${confirm.id}`, { method: "DELETE" });
      setConfirm(null);
      await load();
    } catch {
      setRowError({ id: confirm.id, text: "It could not be deleted. Try again." });
      setConfirm(null);
    } finally {
      setDeleting(false);
    }
  };

  const tasks = (rows ?? []).filter((s) => s.kind !== "reminder");
  const reminders = (rows ?? []).filter((s) => s.kind === "reminder");
  const shown = show === "tasks" ? tasks : show === "reminders" ? reminders : (rows ?? []);
  const selected = error ? null : (shown.find((s) => s.id === picked) ?? null);
  const week = view === "week" && !error && rows !== null && rows.length > 0;

  const actionsFor = (s: ScheduleRecord) => ({
    busy: busy === s.id,
    error: rowError?.id === s.id ? rowError.text : null,
    onToggle: () => void toggle(s),
    onDelete: () => setConfirm(s),
  });
  const list = (items: ScheduleRecord[]) => (
    <ul className="divide-y divide-line">
      {items.map((s) => (
        <Row key={s.id} s={s} selected={selected?.id === s.id} onSelect={() => setPicked(s.id)} {...actionsFor(s)} />
      ))}
    </ul>
  );
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

  const filters = (
    <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
      {(
        [
          ["all", "Everything", rows?.length],
          ["tasks", "Scheduled tasks", tasks.length],
          ["reminders", "Reminders", reminders.length],
        ] as const
      ).map(([value, label, n]) => (
        <button key={value} type="button" aria-pressed={show === value} onClick={() => setShow(value)} className="rn-chip">
          {label}
          {rows !== null && !error && <span className="text-ink2">{n}</span>}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <SettingsPage
        title="Schedules & reminders"
        description="Free tasks and reminders you set up in AI chat, for every property. They run only while RanknestAI is open; a run missed while it was closed runs once at the next launch."
        meta={rows && !error ? `${count(tasks.length, "task")}, ${count(reminders.length, "reminder")}` : undefined}
        tabs={filters}
        flush={week}
        inspector={
          beside || selected ? (
            <Details
              s={selected}
              onClose={beside ? undefined : () => setPicked(null)}
              {...(selected ? actionsFor(selected) : { busy: false, error: null, onToggle: () => {}, onDelete: () => {} })}
            />
          ) : null
        }
        inspectorLabel="Selected schedule"
      >
        <div className={week ? "shrink-0 px-4 pb-3" : "contents"}>
          <PermissionNotice />
        </div>

        {error ? (
          <Note
            tone="error"
            className={CARD_WIDTH}
            action={
              <Button onClick={() => void load()}>
                <RotateCw aria-hidden /> Try again
              </Button>
            }
          >
            {error}
          </Note>
        ) : week ? (
          <div className="flex min-h-0 flex-1 flex-col px-4 pb-(--tools-room)">
            <WeekView schedules={shown} selected={selected?.id ?? null} onSelect={setPicked} />
          </div>
        ) : (
          <>
            {show !== "reminders" && (
              <Panel
                title="Scheduled tasks"
                description="Only free work can be scheduled. A scheduled run can't ask before it spends, so audits run with no paid checks and nothing uses your AI model."
                flush
              >
                {rows === null ? (
                  <div className="min-h-[88px] px-4 py-3.5">
                    <Delayed>
                      <div className="space-y-3" aria-hidden>
                        <Skeleton className="h-14 w-full" />
                        <Skeleton className="h-14 w-full" />
                      </div>
                    </Delayed>
                  </div>
                ) : tasks.length ? (
                  list(tasks)
                ) : (
                  <Empty
                    title="Nothing scheduled yet"
                    detail="Ask AI chat, for example “audit my site every Monday at 9” or “refresh my Search Console reports every morning”."
                    action={
                      <Link href="/ai/chat" className="rn-btn rn-btn-pri">
                        Open AI chat
                      </Link>
                    }
                  />
                )}
              </Panel>
            )}

            {show !== "reminders" && (
              <Panel
                title="Local tracking schedules"
                description="The one kind that spends by itself: a business's map scans (and, if chosen, its new reviews and AI questions) on your DataForSEO credit, never more in a month than the cap you set. Change them on Rank tracking → Update."
                flush
              >
                <LocalSchedulesList />
              </Panel>
            )}

            {show !== "tasks" && (
              <Panel
                title="Reminders"
                description="Each one is a note on your Planner; you get a notification at its time."
                action={
                  <Link href="/dashboard/planner" className="text-xs font-medium text-acc-ink hover:underline">
                    Open Planner
                  </Link>
                }
                flush
              >
                {rows === null ? (
                  <div className="min-h-[72px] px-4 py-3.5">
                    <Delayed>
                      <Skeleton className="h-12 w-full" />
                    </Delayed>
                  </div>
                ) : reminders.length ? (
                  list(reminders)
                ) : (
                  <Empty title="No reminders" detail="Ask AI chat, for example “remind me tomorrow at 10 to check the rankings”." />
                )}
              </Panel>
            )}
          </>
        )}
      </SettingsPage>
      {/* With nothing scheduled there is no week to show. */}
      <PageTools views={!error && rows?.length ? [...VIEWS] : undefined} view={view} onView={setView} />

      {confirm && (
        <ConfirmDialog
          title={confirm.kind === "reminder" ? "Delete this reminder?" : "Delete this schedule?"}
          detail={
            confirm.kind === "reminder"
              ? `“${String(confirm.params.text ?? "")}” — the note stays on your Planner; only the notification is cancelled.`
              : `${describeCadence(confirm.cadence)}: ${describeTask(confirm.kind, confirm.params, confirm.property)}. What its earlier runs made (audit runs, crawls, backups, reports) is kept.`
          }
          confirmLabel={confirm.kind === "reminder" ? "Delete reminder" : "Delete schedule"}
          busy={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  );
}

const PERMISSION: Record<PermissionState, { tone: StatusTone; word: string; text: string }> = {
  granted: { tone: "ok", word: "On", text: "Reminders and finished tasks also show as system notifications." },
  default: {
    tone: "off",
    word: "Not asked",
    text: "Reminders and finished tasks show inside RanknestAI. Allow system notifications to see them outside the window too.",
  },
  denied: {
    tone: "bad",
    word: "Blocked",
    text: "Reminders and finished tasks show inside RanknestAI only. To allow them, turn on notifications for RanknestAI in your system's settings.",
  },
  unsupported: {
    tone: "off",
    word: "Not possible",
    text: "This window can't show system notifications; reminders and finished tasks show inside RanknestAI.",
  },
};

function PermissionNotice() {
  const [permission, setPermission] = useState<PermissionState | null>(null);
  useEffect(() => setPermission(notificationPermission()), []);
  if (permission === null) return null;
  const { tone, word, text } = PERMISSION[permission];
  return (
    <section
      aria-label="System notifications"
      className={`${CARD_WIDTH} flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs`}
    >
      <StatusMark tone={tone} className="text-ink">
        {word}
      </StatusMark>
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="text-xs font-semibold text-ink">System notifications</h2>
        <p className="text-ink2">{text}</p>
      </div>
      {permission === "default" && (
        <Button variant="primary" onClick={() => void requestNotificationPermission().then(setPermission)}>
          Allow notifications
        </Button>
      )}
    </section>
  );
}
