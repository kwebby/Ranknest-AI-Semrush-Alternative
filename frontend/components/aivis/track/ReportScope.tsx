"use client";

import { usePathname, useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { PLATFORM_SHORT, type VisPlatform } from "@/lib/geo/visibility/types";
import { dayOf, fmt, linkCls, plural } from "./ui";
import { ACTIVE, type Track } from "./useTrack";

/**
 * What the report shows. By default the whole set: the latest result of every keyword × platform
 * across every run — runs check the next batch of keywords, so one run is only part of the set. One
 * run stays a pick away ("This run only"), kept in `?run=` so the view can be linked; a run in progress
 * keeps its live progress in the shell either way.
 */

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The picked run (if any), the platforms the report has columns for, and a version that changes as answers arrive. */
export function useReport(track: Track) {
  const data = track.data;
  const picked = track.run ? (data?.runs.find((r) => r.id === track.run) ?? null) : null;
  const platforms: VisPlatform[] = picked ? picked.platforms : data?.view?.mode === "set" ? data.view.platforms : (data?.latest?.platforms ?? []);
  return { picked, platforms, version: `${data?.latest?.id ?? ""}:${data?.latest?.done ?? 0}:${data?.latest?.status ?? ""}` };
}

export function ReportScope({ track }: { track: Track }) {
  const router = useRouter();
  const pathname = usePathname();
  const data = track.data;
  const runs = data?.runs ?? [];
  const picked = track.run ? (runs.find((r) => r.id === track.run) ?? null) : null;
  if (!runs.length) return null;
  const coverage = data?.view?.mode === "set" ? data.view.coverage : null;
  const go = (id: string) => {
    const sp = new URLSearchParams(window.location.search);
    if (id) sp.set("run", id);
    else sp.delete("run");
    const q = sp.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  const runLabel = (r: (typeof runs)[number]) =>
    `${time(r.createdAt)} · ${plural(r.keywordCount, "keyword")} · ${r.platforms.map((p) => PLATFORM_SHORT[p]).join(", ")}${ACTIVE.has(r.status) ? " (running)" : r.status === "paused" ? " (paused)" : r.status === "stopped" ? " (stopped)" : ""}`;
  // A finished run whose answers all were replaced by later checks (or cleared by an older version) has
  // nothing left to list: offered greyed out, so a saved total never sits over an empty table.
  const emptied = (r: (typeof runs)[number]) => (r.status === "done" || r.status === "stopped") && r.results === 0 && r.done > 0;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink2" role="group" aria-label="Which results the report shows">
      {data?.catchingUp && (
        <p className="flex basis-full items-center gap-1.5 rounded-lg border border-line2 bg-raise px-3 py-2 text-ink" role="status">
          <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Bringing your earlier checks in… The report fills in as they arrive.
        </p>
      )}
      <p className="min-w-0 flex-[1_1_320px]">
        {picked ? (
          <>
            <b className="text-ink">This run only:</b> {runLabel(picked)}
          </>
        ) : (
          <>
            <b className="text-ink">All checks:</b>{" "}
            {coverage?.keywords ? `${plural(coverage.keywords, "keyword")} checked over ${plural(coverage.runs, "run")}, latest ${dayOf(coverage.latestAt)}` : "nothing back yet"}
            {" (the latest result of each keyword on each platform)"}
          </>
        )}
      </p>
      <label className="flex min-w-0 max-w-full items-center gap-2">
        <span className="shrink-0">Show</span>
        <select value={picked?.id ?? ""} onChange={(e) => go(e.target.value)} className="rn-in w-64 min-w-0" aria-label="Which results to show">
          <option value="">All checks (latest result per keyword)</option>
          {runs.map((r) => (
            <option key={r.id} value={r.id} disabled={emptied(r) && r.id !== picked?.id}>
              This run only: {runLabel(r)}
              {emptied(r) ? " — results replaced by later checks" : ""}
            </option>
          ))}
        </select>
      </label>
      {picked && (
        <button type="button" onClick={() => go("")} className={`cursor-pointer ${linkCls}`}>
          Back to all checks
        </button>
      )}
      {!picked && data?.view?.mode === "set" && (data.view.noResult ?? 0) > 0 && (
        <p className="basis-full text-[11px] leading-4">
          {fmt(data.view.noResult)} more keyword{data.view.noResult === 1 ? " was" : "s were"} checked by an earlier version of the app, which did not keep those
          results: they count as checked (the next batch skips them) but have nothing to show here. Re-check them on the Keywords tab to see them.
        </p>
      )}
      {picked && (emptied(picked) || runs.indexOf(picked) >= 3) && (
        <p className="basis-full text-[11px] leading-4">
          {emptied(picked)
            ? "Every result of this run was replaced by a later check, so there is nothing to list; its totals are as they were when it finished."
            : "An older run keeps only the results no later check has replaced; its totals are as they were when it finished."}
        </p>
      )}
    </div>
  );
}
