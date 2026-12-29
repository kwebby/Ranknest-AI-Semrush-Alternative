"use client";

/**
 * Settings → Schedules & reminders: every business's Local tracking schedule (lib/local/schedule), read
 * only, so nothing that spends by itself can hide. Each row says what runs and when, the cap and this
 * month's scheduled spend, and links to its Rank tracking → Update tab, where it's changed.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { capText, dayWords, describeWhat, describeWhen, shortWhen, usdText, type LocalSchedule } from "@/lib/local/schedule/types";
import { businessHref } from "../href";

interface Item {
  business: { id: string; name: string; property: string; domain: string | null };
  schedule: LocalSchedule;
  month: { spent: number; cap: number | null; runs: number };
}

const stateOf = (s: LocalSchedule): [StatusTone, string] =>
  !s.enabled ? ["off", "Off"] : s.paused?.by === "member" ? ["mid", "Paused"] : s.paused?.by === "cap" ? ["bad", `Paused by the cap until ${dayWords(s.paused.until)}`] : ["ok", "On"];

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function LocalSchedulesList() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [problem, setProblem] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/local/schedule", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setItems(((await res.json()) as { schedules?: Item[] }).schedules ?? []);
      setProblem(false);
    } catch {
      setProblem(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  if (problem && !items) return <p className="px-4 py-3 text-xs text-ink2">The Local schedules could not be loaded.</p>;
  if (!items) return <p className="px-4 py-3 text-xs text-ink2">Loading…</p>;
  if (!items.length) {
    return (
      <p className="px-4 py-3 text-xs text-ink2">
        None yet. Turn one on for a business on <Link href="/local/tracking?view=update" className="font-medium text-acc-ink hover:underline">Rank tracking → Update</Link>.
      </p>
    );
  }
  const now = Date.now();
  return (
    <ul className="divide-y divide-line">
      {items.map(({ business, schedule: s, month }) => {
        const [tone, word] = stateOf(s);
        return (
          <li key={business.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 text-xs sm:flex-nowrap">
            <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink">
                  {business.domain ? <SiteIcon site={business.domain} untrusted size={14} /> : null}
                  <span className="truncate">{business.name}</span>
                </span>
                <span className="rn-tag">{describeWhen(s.settings)}</span>
                <StatusMark tone={tone} className="text-[11px] text-ink">
                  {word}
                </StatusMark>
              </div>
              <p className="text-[11px] leading-4 text-ink2">
                {capital(describeWhat(s.settings))}, {s.settings.speed === "live" ? "Live" : "Standard"}
                {s.enabled && !s.paused && s.nextRun ? <> · Next: {shortWhen(s.nextRun, now)}</> : null}
              </p>
              <p className="text-[11px] leading-4 text-ink2 tabular-nums">
                {s.settings.capUsd ? `Cap ${capText(s.settings.capUsd)} a month · ${usdText(month.spent)} used this month` : `No cap set · ${usdText(month.spent)} used this month`}
                {month.runs ? ` over ${month.runs} run${month.runs === 1 ? "" : "s"}` : ""}
              </p>
            </div>
            <Link href={businessHref(business.id, "tracking", { view: "update" })} className="rn-btn shrink-0" aria-label={`Open the schedule of ${business.name}`}>
              Open
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
