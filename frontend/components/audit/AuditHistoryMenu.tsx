"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { History, LoaderCircle } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/hooks/useReports";
import type { AuditAnalysis, AuditReport } from "@/lib/audit/types";

/**
 * Past runs for the current domain.
 *
 * Audits are saved with `dedupe: false`, so every crawl is kept (20 most recent per
 * domain) and this is a real timeline — picking one loads that exact report back,
 * which is also what makes before/after comparison possible.
 */

export interface AuditRunSummary {
  id: string;
  savedAt: string;
  title: string | null;
  subtitle: string | null;
}

export function AuditHistoryMenu({
  domain,
  refreshKey,
  onLoad,
}: {
  domain: string;
  /** Bumped by the parent after a finished run so the list picks it up. */
  refreshKey: number;
  onLoad: (report: AuditReport, analysis: AuditAnalysis | null, savedAt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<AuditRunSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    // A cleared domain field must not keep showing the previous domain's runs.
    if (!domain) {
      setRuns([]);
      return;
    }
    setLoading(true);
    try {
      const res: { runs?: AuditRunSummary[] } = await fetch(
        `/api/audit/history?target=${encodeURIComponent(domain)}`,
        { cache: "no-store" },
      ).then((r) => r.json());
      setRuns(res.runs ?? []);
    } catch {
      setRuns([]);
    } finally {
      setLoading(false);
    }
  }, [domain]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const pick = async (run: AuditRunSummary) => {
    setBusyId(run.id);
    try {
      const res: { found?: boolean; report?: AuditReport; analysis?: AuditAnalysis | null; savedAt?: string } =
        await fetch(`/api/audit/history?id=${encodeURIComponent(run.id)}`, { cache: "no-store" }).then((r) =>
          r.json(),
        );
      if (res.found && res.report) {
        onLoad(res.report, res.analysis ?? null, res.savedAt ?? run.savedAt);
        setOpen(false);
      }
    } catch {
      // A failed load leaves the current report on screen.
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Past audits for this domain"
        aria-expanded={open}
        className={`rn-btn ${open ? "border-acc bg-tint" : ""}`}
      >
        <History aria-hidden />
        History
        {runs.length > 0 && <span className="font-normal text-ink2">{runs.length}</span>}
      </button>

      {open && (
        <div className="rn-pop absolute right-0 z-50 mt-1 w-80">
          <div className="flex items-center gap-1.5 border-b border-line px-2.5 pt-1 pb-2 text-[11px] text-ink2">
            <SiteIcon site={domain} size={14} />
            {domain || "No domain"} · past runs
          </div>
          <div className="max-h-80 overflow-auto pt-1.5">
            {loading && (
              <p className="flex items-center gap-2 px-2.5 py-4 text-xs text-ink2">
                <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Loading…
              </p>
            )}
            {!loading && runs.length === 0 && (
              <p className="px-2.5 py-4 text-xs text-ink2">
                No saved audits yet. Run one and it will be kept here.
              </p>
            )}
            {!loading &&
              runs.map((run, i) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => void pick(run)}
                  disabled={busyId === run.id}
                  className="rn-pop-item flex-col items-start gap-0.5 disabled:opacity-50"
                >
                  <span className="flex items-center gap-2 font-medium">
                    {busyId === run.id && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />}
                    {timeAgo(run.savedAt)}
                    {i === 0 && <span className="rn-tag border-acc text-acc-ink">Latest</span>}
                  </span>
                  <span className="text-[11px] leading-4 text-ink2">{run.subtitle ?? "—"}</span>
                  <span className="text-[11px] leading-4 text-ink3">{new Date(run.savedAt).toLocaleString()}</span>
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
