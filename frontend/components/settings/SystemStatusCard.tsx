"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ExternalLink, Loader2, RefreshCw, ScrollText, X } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { onCrawlerStatus, readLog } from "./launcher";
import { Button, Delayed, Panel, SUBHEAD, Skeleton } from "./ui";

/**
 * Health check for the local install — database, API keys, crawler.
 * Each failing check carries its own fix hint so the user never has to guess.
 *
 * Two ways to see the same checks: the list, and tiles grouped by where each part runs, with the
 * selected one's details in the side panel (CheckDetails).
 *
 * The debug-log disclosure only appears when the launcher started the app; the log is fetched
 * lazily the first time it's opened.
 */

type CheckStatus = "ok" | "warn" | "fail";

export interface DiagnosticCheck {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: { text: string; href?: string };
}

interface DiagnosticsData {
  summary: CheckStatus;
  checks: DiagnosticCheck[];
  generatedAt: string;
}

export interface Diagnostics {
  data: DiagnosticsData | null;
  loading: boolean;
  run: () => Promise<void>;
}

const LOOK: Record<CheckStatus, { tone: StatusTone; word: string; count: string; color: string }> = {
  ok: { tone: "ok", word: "Working", count: "working", color: "var(--ok)" },
  warn: { tone: "mid", word: "Needs attention", count: "to look at", color: "var(--mid)" },
  fail: { tone: "bad", word: "Not working", count: "not working", color: "var(--bad)" },
};

/** Checks of services the app connects to. Every other check is of a part that runs inside the app. */
const ONLINE = new Set(["dataforseo", "ai", "google"]);

export function useDiagnostics(): Diagnostics {
  const [data, setData] = useState<DiagnosticsData | null>(null);
  const [loading, setLoading] = useState(true);

  const run = useCallback(async () => {
    setLoading(true);
    try {
      const json = (await fetch("/api/diagnostics", { cache: "no-store" }).then((r) => r.json())) as DiagnosticsData;
      setData(json);
    } catch {
      setData({
        summary: "fail",
        checks: [{ key: "fetch", label: "Diagnostics", status: "fail", detail: "Couldn't run diagnostics." }],
        generatedAt: "",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(run);
  }, [run]);

  // An advanced-crawler install (the card above) or removal changes the crawler row: check again
  // each time the setup settles, so the two never disagree.
  useEffect(() => {
    let last: string | null = null;
    return onCrawlerStatus(({ state }) => {
      const settled = last !== null && last !== state && state !== "checking" && state !== "installing";
      last = state;
      if (settled) void run();
    });
  }, [run]);

  return { data, loading, run };
}

/**
 * The check's name, with the service's own icon (only one the app already has: opening this page
 * must not contact the service). The AI source never gets a product logo. The sentences are plain
 * text, because they can hold an error's own words, and any address in them may not be real.
 */
function CheckName({ check }: { check: DiagnosticCheck }) {
  return (
    <>
      {check.key === "google" && <BrandIcon name="google" size={16} showTitle={false} />}
      {check.key === "dataforseo" && <SiteIcon site="dataforseo.com" size={16} untrusted />}
      <span className="min-w-0">{check.label}</span>
    </>
  );
}

function Fix({ fix, className = "" }: { fix: NonNullable<DiagnosticCheck["fix"]>; className?: string }) {
  if (!fix.href)
    return <p className={`text-xs text-ink ${className}`}>{fix.text}</p>;
  return (
    <a
      href={fix.href}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1 text-xs font-medium text-acc-ink hover:underline ${className}`}
    >
      {fix.text} <ExternalLink className="size-3 shrink-0" aria-hidden />
      <span className="sr-only">(opens in your browser)</span>
    </a>
  );
}

/** The side panel: everything about the selected check. */
export function CheckDetails({ check, onClose }: { check: DiagnosticCheck | null; onClose?: () => void }) {
  if (!check)
    return (
      <div className="px-4 py-3">
        <h2 className="text-[13px] font-semibold leading-5 text-ink">System Status</h2>
        <p className="mt-0.5 text-xs text-ink2">Details appear here once the check has run.</p>
      </div>
    );
  const look = LOOK[check.status];
  const part = "flex flex-col items-start gap-2 border-t border-line px-4 pb-4 pt-3";
  return (
    <div aria-live="polite">
      <div className="flex items-start gap-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] text-ink3">{ONLINE.has(check.key) ? "Online service" : "On this computer"}</p>
          <h2 className="mt-0.5 flex items-center gap-1.5 text-[13px] font-semibold leading-5 text-ink">
            <CheckName check={check} />
          </h2>
        </div>
        {onClose && (
          <Button variant="quiet" size="sm" className="rn-btn-icon" aria-label="Close details" title="Close details" onClick={onClose}>
            <X aria-hidden />
          </Button>
        )}
      </div>
      <div className={part}>
        <h3 className={SUBHEAD}>Health</h3>
        <div className="text-xs text-ink">
          <StatusMark tone={look.tone}>{look.word}</StatusMark>
        </div>
        <p className="text-[13px] leading-5 text-ink2 [overflow-wrap:anywhere]">
          {check.detail}
        </p>
      </div>
      {check.fix && (
        <div className={part}>
          <h3 className={SUBHEAD}>How to fix it</h3>
          <Fix fix={check.fix} />
        </div>
      )}
    </div>
  );
}

function ListView({ checks }: { checks: DiagnosticCheck[] }) {
  return (
    <ul className="divide-y divide-line">
      {checks.map((check) => (
        <li key={check.key} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-xs">
          <div className="flex min-w-0 flex-[1_1_300px] flex-col items-start gap-0.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <CheckName check={check} />
            </h3>
            <p className="text-ink2 [overflow-wrap:anywhere]">
              {check.detail}
            </p>
            {check.fix && <Fix fix={check.fix} />}
          </div>
          <StatusMark tone={LOOK[check.status].tone} className="text-ink">
            {LOOK[check.status].word}
          </StatusMark>
        </li>
      ))}
    </ul>
  );
}

function TilesView({ checks, selected, onSelect }: { checks: DiagnosticCheck[]; selected: string | null; onSelect: (key: string) => void }) {
  const counts = (["ok", "warn", "fail"] as const)
    .map((status) => ({ status, n: checks.filter((c) => c.status === status).length }))
    .filter((c) => c.n > 0);
  const groups = [
    { label: "On this computer", note: "Parts that run inside the app.", checks: checks.filter((c) => !ONLINE.has(c.key)) },
    { label: "Online services", note: "Services the app connects to.", checks: checks.filter((c) => ONLINE.has(c.key)) },
  ].filter((g) => g.checks.length);
  return (
    <div className="flex flex-col gap-5 px-4 py-3.5">
      <div className="flex flex-col gap-2">
        <div aria-hidden className="flex h-2 gap-0.5">
          {counts.map((c) => (
            <span key={c.status} className="rounded" style={{ flex: `${c.n} 1 0`, background: LOOK[c.status].color }} />
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink2">
          {counts.map((c) => (
            <li key={c.status}>
              <StatusMark tone={LOOK[c.status].tone}>
                {c.n} {LOOK[c.status].count}
              </StatusMark>
            </li>
          ))}
        </ul>
      </div>
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <div className="mb-2.5 flex flex-wrap items-baseline gap-x-2">
            <h3 className={SUBHEAD}>{g.label}</h3>
            <span className="text-[11px] text-ink2">{g.note}</span>
          </div>
          <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(168px,100%),1fr))]">
            {g.checks.map((check) => (
              <button
                key={check.key}
                type="button"
                aria-pressed={selected === check.key}
                onClick={() => onSelect(check.key)}
                className={`flex min-h-28 min-w-0 cursor-pointer flex-col justify-between gap-3 rounded-lg border p-3 text-left text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${
                  selected === check.key ? "border-acc bg-tint" : "border-line2 bg-sunk hover:bg-raise"
                }`}
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-1.5 font-medium">
                    <CheckName check={check} />
                  </span>
                  <span className="line-clamp-2 text-[11px] leading-4 text-ink2">{check.detail}</span>
                </span>
                <StatusMark tone={LOOK[check.status].tone}>{LOOK[check.status].word}</StatusMark>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function SystemStatusCard({
  diagnostics,
  view,
  selected,
  onSelect,
}: {
  diagnostics: Diagnostics;
  view: "list" | "tiles";
  /** The tiles' selected check. */
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const { data, loading, run } = diagnostics;
  const [log, setLog] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);

  const toggleLog = async () => {
    setLogOpen((v) => !v);
    if (!logOpen) setLog(await readLog().catch((err: unknown) => (err instanceof Error ? err.message : "The log couldn't be read.")));
  };

  const summary = data?.summary ?? "warn";
  const summaryLine: ReactNode = loading ? (
    <StatusMark tone="off">Checking…</StatusMark>
  ) : (
    <StatusMark tone={LOOK[summary].tone} wrap>
      {summary === "ok"
        ? "All systems go"
        : summary === "warn"
          ? "Working. Some optional things need attention"
          : "A required component isn't working"}
    </StatusMark>
  );

  return (
    <Panel
      title="System Status"
      description={
        <span role="status" className="text-xs text-ink">
          {summaryLine}
        </span>
      }
      action={
        <Button onClick={() => void run()} disabled={loading}>
          {loading ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw aria-hidden />} Re-check
        </Button>
      }
      flush
      className={view === "tiles" ? "!max-w-none" : ""}
    >
      {!data ? (
        <div className="min-h-[430px] px-4 py-3.5">
          <Delayed>
            <div className="space-y-3">
              {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          </Delayed>
        </div>
      ) : view === "tiles" ? (
        <TilesView checks={data.checks} selected={selected} onSelect={onSelect} />
      ) : (
        <ListView checks={data.checks} />
      )}

      <div className="border-t border-line px-2 py-2">
        <Button variant="quiet" aria-expanded={logOpen} onClick={() => void toggleLog()}>
          <ScrollText aria-hidden /> {logOpen ? "Hide" : "View"} debug log{" "}
          <ChevronDown className={`transition-transform motion-reduce:transition-none ${logOpen ? "rotate-180" : ""}`} aria-hidden />
        </Button>
        {logOpen && (
          <pre
            tabIndex={0}
            aria-label="Debug log"
            className="mx-2 mb-2 mt-1 max-h-72 overflow-auto rounded-md border border-line bg-sunk p-3 font-mono text-[11px] leading-[18px] text-ink focus-visible:outline-2 focus-visible:outline-acc"
          >
            {log ?? "Loading…"}
          </pre>
        )}
      </div>
    </Panel>
  );
}
