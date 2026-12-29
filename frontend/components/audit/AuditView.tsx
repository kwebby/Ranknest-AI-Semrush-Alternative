"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SetStateAction } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { NO_PAGE_READ, NO_SCORE, unreadLine, unreadPages, whyNothingRead } from "@/lib/audit/outcome";
import { pluralOf } from "@/components/audit/reportParts";
import { normalizeReport } from "@/lib/audit/report";
import { ArrowRight, ChartLine, Eye, LayoutGrid, LoaderCircle, Play, RotateCw, SlidersHorizontal, Table2 } from "lucide-react";
import { AuditConfigPanel, loadStoredConfig, settingsStorage, storeConfig, type AuditSettingsSync } from "@/components/audit/AuditConfigPanel";
import { AiSpendConfirm, useAiPlanInfo } from "@/components/audit/AiPlanParts";
import { planAiScopes } from "@/lib/audit/mentions/plan";
import { browserSettingsServer, reconcileAuditSettings, saveAuditSettingsEverywhere } from "@/lib/audit/settings-sync";
import { AUDIT_LAYOUTS, AuditList, RunDetails, useAuditRuns, type AuditLayout } from "@/components/audit/AuditsIndex";
import { AuditReport } from "@/components/audit/AuditReport";
import {
  crawlKindOf,
  rerunLabel,
  rerunPlanOf,
  runHref,
  savedLabel,
  type RerunPlan,
  type RerunSource,
} from "@/components/audit/runCards";
import { ALL_CATEGORY_KEYS, DEFAULT_AUDIT_CONFIG, type AuditConfig } from "@/lib/audit/config";
import { editProfile, normalizeDomain, openProfile, profileToSave, type DomainProfile } from "@/lib/audit/domain";
import { InspectorHead, InspectorSection, useUrlChoice, useWide } from "@/components/reports/kit";
import { useTypedSite } from "@/components/settings/primitives";
import { ProgressBar, Skeleton } from "@/components/settings/ui";
import { Mascot } from "@/components/ui/Mascot";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { useProperty } from "@/components/providers/PropertyProvider";
import { formatDuration } from "@/components/audit/AuditParts";
import { downloadCsv } from "@/lib/export";
import { siteHost } from "@/lib/site-icons/host";
import type { AuditInput, AuditProgress, AuditReport as AuditReportData } from "@/lib/audit/types";

/**
 * /seo/audit — Site Audits: the run controls on top, the live progress of a crawl under them,
 * and every saved run of the selected property's Brain below as cards, a timeline or a table
 * (AuditsIndex). The panel on the right shows the picked run, or the audit settings. A run
 * opens its report at /seo/audit/<id>; the report itself is AuditReport.
 *
 * The crawl is a polled background job (POST /api/audit/job → GET /api/audit/status)
 * because a 2,000-page crawl takes minutes and would blow any HTTP timeout. When it finishes
 * the status carries the id it was saved under, its card appears at the top of the list and
 * the page offers to open the report.
 *
 * Opening the page, and every change of the header's property picker, looks for an audit of
 * that property still running (the user left mid-crawl) and picks its progress back up. It
 * never starts a crawl by itself. Re-run on a saved report sends `?rerun=<runId>`, which only
 * fills in that run's domain and the switches it was crawled with; the Run button then says
 * "Re-run <domain> with its saved settings" and the crawl starts when the user presses it.
 * An address must never start one: any site the user visits can open this page's URL, and a
 * crawl spends metered checks, loads the site and files its text into a Brain. (It did once,
 * from `?run=<domain>`, which got around the cross-site guard on POST /api/audit/job.)
 *
 * "Run Audit" (and Enter in the domain field) always starts a fresh crawl. The server joins an
 * audit of the same site that is already running instead of crawling it twice. The domain field
 * is for ad-hoc targets only — the header picker is the one place a property is chosen.
 */

/** An audit of the domain still in progress on the server, as GET /api/audit/job reports it. */
interface RunningAudit {
  jobId: string;
  phase?: string;
  done?: number;
  total?: number;
  startedAt?: number;
}

interface RunningLookupResponse {
  running?: RunningAudit | null;
}

interface AuditStatusResponse {
  status?: "running" | "done" | "error";
  phase?: string;
  done?: number;
  total?: number;
  startedAt?: number;
  error?: string | null;
  report?: AuditReportData | null;
  /** The history id the finished run was saved under; null when it couldn't be saved. */
  savedId?: string | null;
}

interface StartAuditResponse {
  jobId?: string;
  reused?: boolean;
  startedAt?: number;
  error?: string;
}

/** `?rerun=<runId>`: the saved run being read, filled in, gone, or unreadable. */
type RerunState =
  | { status: "loading"; runId: string }
  | { status: "ready"; plan: RerunPlan }
  | { status: "missing" | "error"; runId: string };

/** A crawl that finished while this page watched it. */
interface FinishedRun {
  domain: string;
  report: AuditReportData;
  savedId: string | null;
}

const POLL_MS = 1500;
/** About 30 s of failed polls in a row (server down or busy) before the page stops waiting. */
const MAX_FAILED_POLLS = 20;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Typing in the URL filters or the user agent saves once the user pauses, not per keystroke. */
const SETTINGS_SAVE_MS = 600;
/** A target typed letter by letter asks the server about the finished domain, not each prefix. */
const SETTINGS_READ_MS = 300;

/**
 * Server saves of the settings, one queue per domain: a later edit replaces a save still waiting,
 * and the saves that do go out are sent one after another, so a slow earlier PUT can never land
 * after a later one and put old settings back. Module-level, so a save outlives a switch of target
 * (or leaving the page) instead of being cancelled with it.
 */
const pendingSettingsSaves = new Map<string, ReturnType<typeof setTimeout>>();
const settingsSaveChains = new Map<string, Promise<unknown>>();

function queueSettingsSave(domain: string, config: AuditConfig, done: (saved: boolean) => void): void {
  const waiting = pendingSettingsSaves.get(domain);
  if (waiting) clearTimeout(waiting);
  pendingSettingsSaves.set(
    domain,
    setTimeout(() => {
      pendingSettingsSaves.delete(domain);
      const sent = (settingsSaveChains.get(domain) ?? Promise.resolve())
        .then(() => saveAuditSettingsEverywhere(domain, config, settingsStorage(), browserSettingsServer))
        // A newer edit is already queued: its own save reports, so the line doesn't flicker.
        .then((saved) => {
          if (!pendingSettingsSaves.has(domain)) done(saved);
        });
      settingsSaveChains.set(domain, sent.catch(() => undefined));
    }, SETTINGS_SAVE_MS),
  );
}

const VIEWS: PageView<AuditLayout>[] = [
  { value: "cards", label: "Cards", icon: LayoutGrid },
  { value: "timeline", label: "Timeline", icon: ChartLine },
  { value: "table", label: "Table", icon: Table2 },
];

/** This page's address without the Re-run. It keeps the open view. */
function withoutRerun(): string {
  const params = new URLSearchParams(window.location.search);
  params.delete("rerun");
  const query = params.toString();
  return query ? `/seo/audit?${query}` : "/seo/audit";
}

/** What an error means in a word or two, to go before auditErrorText's sentence. */
function auditErrorMark(code: string): { tone: StatusTone; word: string } {
  if (code === "lost_contact") return { tone: "mid", word: "Lost contact" };
  if (code === "empty_target" || code === "invalid_json" || code === "start_failed") return { tone: "bad", word: "Not started" };
  if (code === "price_changed") return { tone: "mid", word: "Not started" };
  return { tone: "bad", word: "Stopped" };
}

/** Error codes from the job routes and the poll loop, as sentences that say what to do next. */
function auditErrorText(code: string): string {
  switch (code) {
    case "empty_target":
      return "Enter a domain to audit.";
    case "invalid_json":
    case "start_failed":
      return "Couldn't start the audit. Check that RanknestAI is still running, then try again.";
    case "not_found":
      return "This audit stopped because the app restarted. Run it again.";
    case "price_changed":
      return "The AI Visibility price changed before the audit started, so nothing ran and nothing was spent. Press Run Audit to see the new price.";
    case "lost_contact":
      return "Lost contact with the audit — it may still finish; its card appears below when it does.";
    default:
      return "The audit stopped unexpectedly. Try again; if it keeps happening, check Settings → System status.";
  }
}

/** Ticks once a second, so a long crawl visibly moves even while the page count stands still. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatDuration(now - since)}</>;
}

/** A line of news: a mark and a word, what happened, and what can be done about it. */
function Notice({ tone, word, role, children, actions }: { tone: StatusTone; word: string; role: "status" | "alert"; children: ReactNode; actions?: ReactNode }) {
  return (
    <div role={role} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs leading-[18px] text-ink">
      <StatusMark tone={tone} className="shrink-0 font-medium">
        {word}
      </StatusMark>
      <div className="min-w-0 flex-[1_1_240px] [overflow-wrap:anywhere]">{children}</div>
      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

function useAuditRun() {
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<AuditProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** When the crawl on screen started (server clock), for the elapsed time in the progress card. */
  const [startedAt, setStartedAt] = useState<number | null>(null);
  /** A neutral note beside the progress, e.g. that Run joined an audit already under way. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The domain the progress card is about. */
  const [runningDomain, setRunningDomain] = useState<string | null>(null);
  const [finished, setFinished] = useState<FinishedRun | null>(null);
  /**
   * Bumped by every lookup, run, attach and unmount, so a superseded poll loop or lookup can't
   * write stale state. Abandoning a loop never stops the server's job — it is picked up again
   * by `running` the next time that domain is opened, and its card appears either way.
   */
  const runId = useRef(0);

  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );

  /**
   * Whether an audit of this domain is still running on the server, for the page to reattach
   * to. GET only — it never starts a crawl — so it is safe on open and on every property change.
   * `running=1` asks for that answer alone: without it the route also sends the domain's last
   * saved report, megabytes this page has no use for.
   * Resolves undefined when something newer superseded it, so the caller leaves the page alone.
   */
  const lookupRunning = useCallback(async (target: string, siteUrl: string | null): Promise<RunningAudit | null | undefined> => {
    const id = ++runId.current;
    setLoading(false);
    setProgress(null);
    setStartedAt(null);
    setError(null);
    setNotice(null);
    setRunningDomain(null);
    setFinished(null);
    try {
      const params = new URLSearchParams({ target, running: "1" });
      if (siteUrl) params.set("siteUrl", siteUrl);
      const res: RunningLookupResponse = await fetch(`/api/audit/job?${params}`, { cache: "no-store" }).then((r) =>
        r.json(),
      );
      if (id !== runId.current) return undefined;
      return res?.running?.jobId ? res.running : null;
    } catch {
      // Nothing running is the normal state, not an error.
      return id === runId.current ? null : undefined;
    }
  }, []);

  /**
   * Follow a server job until it finishes. There is deliberately no time cap: a rendered crawl
   * of a big site can run well past 20 minutes, and the server decides when it is done. The
   * loop stops on a finished report (true), a failure, a job the server no longer knows (the
   * app restarted), or a long run of polls that got no answer (false).
   */
  const attach = useCallback(async (job: RunningAudit, domain: string): Promise<boolean> => {
    const id = ++runId.current;
    setLoading(true);
    setError(null);
    setFinished(null);
    setRunningDomain(domain);
    setStartedAt(job.startedAt ?? Date.now());
    setProgress({ phase: job.phase ?? "Starting", done: job.done ?? 0, total: job.total ?? 0 });
    let failedPolls = 0;
    try {
      for (;;) {
        await sleep(POLL_MS);
        if (id !== runId.current) return false;
        let res: Response | null = null;
        let status: AuditStatusResponse | null = null;
        try {
          res = await fetch(`/api/audit/status?id=${encodeURIComponent(job.jobId)}`, { cache: "no-store" });
          status = await res.json();
        } catch {
          // A non-JSON 500 or a dropped connection: count it and keep waiting.
        }
        if (id !== runId.current) return false;
        if (res?.status === 404 || status?.error === "not_found") {
          setError("not_found");
          return false;
        }
        if (!status?.status) {
          if (++failedPolls >= MAX_FAILED_POLLS) {
            setError("lost_contact");
            return false;
          }
          continue;
        }
        failedPolls = 0;
        if (status.startedAt) setStartedAt(status.startedAt);
        if (status.status === "running") {
          setProgress({ phase: status.phase ?? "Crawling", done: status.done ?? 0, total: status.total ?? 0 });
          continue;
        }
        if (status.status === "done" && status.report) {
          setFinished({ domain, report: normalizeReport(status.report), savedId: status.savedId ?? null });
          return true;
        }
        setError(status.error || "audit_failed");
        return false;
      }
    } finally {
      if (id === runId.current) {
        setLoading(false);
        setProgress(null);
        setStartedAt(null);
      }
    }
  }, []);

  /** Always starts a fresh crawl (or joins the one already running for this site), then follows it. */
  const run = useCallback(
    async (input: AuditInput): Promise<boolean> => {
      const id = ++runId.current;
      setLoading(true);
      setError(null);
      setNotice(null);
      setFinished(null);
      setRunningDomain(input.target);
      setStartedAt(Date.now());
      setProgress({ phase: "Starting", done: 0, total: 0 });

      let started: StartAuditResponse | null = null;
      try {
        const res = await fetch("/api/audit/job", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        started = await res.json();
      } catch {
        started = null;
      }
      if (id !== runId.current) return false;
      if (!started?.jobId) {
        setError(started?.error ?? "start_failed");
        setLoading(false);
        setProgress(null);
        setStartedAt(null);
        return false;
      }
      // The switches sent with this click were not applied, so say whose progress this is.
      if (started.reused) setNotice(`An audit of ${input.target} is already running — showing its progress. Settings you changed since apply to your next run.`);
      return attach({ jobId: started.jobId, startedAt: started.startedAt }, input.target);
    },
    [attach],
  );

  return {
    loading,
    progress,
    error,
    startedAt,
    notice,
    runningDomain,
    finished,
    run,
    attach,
    lookupRunning,
    clearFinished: useCallback(() => setFinished(null), []),
  };
}

export function AuditView() {
  const { properties, selected, loading: propsLoading } = useProperty();
  const router = useRouter();
  const searchParams = useSearchParams();
  const rerunId = searchParams.get("rerun");
  const { loading, progress, error, startedAt, notice, runningDomain, finished, run, attach, lookupRunning, clearFinished } =
    useAuditRun();
  /** The saved run `?rerun=` names, while its domain and settings are read, once filled in, or not found. */
  const [rerun, setRerun] = useState<RerunState | null>(null);

  /** An ad-hoc domain typed over the selected property's; null follows the header picker. */
  const [typed, setTyped] = useState<string | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  /**
   * The settings on screen and the domain they were loaded for, as one value, so they can only
   * ever be saved back under that domain. Kept apart, a target change while the panel was open
   * saved the previous property's settings and snippets over the new one's.
   */
  const [profile, setProfile] = useState<DomainProfile<AuditConfig>>({
    domain: "",
    config: DEFAULT_AUDIT_CONFIG,
    edited: false,
  });
  const config = profile.config;
  /** The panel's onChange. Updates stay functional, so switches flipped in one tick all land. */
  const setConfig = useCallback(
    (next: SetStateAction<AuditConfig>) => setProfile((prev) => editProfile(prev, next)),
    [],
  );
  /** Bumped when a crawl finishes, so the list picks the new run up. */
  const [historyKey, setHistoryKey] = useState(0);
  /** A finished run that couldn't be saved is shown here instead of being lost. */
  const [showUnsaved, setShowUnsaved] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [layout, setLayout] = useUrlChoice("view", AUDIT_LAYOUTS, "cards");
  /** The run picked for the details panel. Null: the newest one, where there's room for the panel. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const wide = useWide();

  const propertyDomain = useMemo(() => (selected ? normalizeDomain(selected.siteUrl) : ""), [selected]);
  const propertySiteUrl = selected?.siteUrl ?? null;
  const target = typed ?? propertyDomain;

  const list = useAuditRuns({ siteUrl: propertySiteUrl, ready: !propsLoading, refreshKey: historyKey });
  const picked = list.runs?.find((r) => r.id === pickedId) ?? (wide ? (list.runs?.[0] ?? null) : null);

  // A typed domain's icon waits until the user pauses or leaves the field: showing it can contact the site.
  const { site: settledSite, settle } = useTypedSite(target);
  const targetIcon = siteHost(typed === null ? target : settledSite) ? normalizeDomain(target) : null;

  /** Where the settings on screen stand against the server's copy, and for which domain. */
  const [settingsSync, setSettingsSync] = useState<{ domain: string; state: AuditSettingsSync } | null>(null);
  /** The profile the target effect last opened from the page's copy: the only one a newer server copy may replace. */
  const openedProfile = useRef<DomainProfile<AuditConfig> | null>(null);

  // Each property keeps its own settings profile — staging and production want
  // different switches — so reload them whenever the target changes. Settings already open for
  // the new target stay: a Re-run fills in its domain and the run's switches together, and
  // reloading the profile here would swap those switches for the site's current ones.
  //
  // The page's own copy opens at once; then the server's copy (the one AI chat's audits use) is
  // read and reconciled (lib/audit/settings-sync): a copy only this page had is pushed — which is
  // how settings saved before they moved server-side get there — and a newer server copy replaces
  // what is on screen, but only while the profile is still the one opened here, untouched.
  useEffect(() => {
    const domain = normalizeDomain(target);
    if (!domain) return;
    const opened = openProfile(domain, loadStoredConfig);
    setProfile((prev) => {
      if (prev.domain === domain) return prev;
      openedProfile.current = opened;
      return opened;
    });
    let cancelled = false;
    const timer = setTimeout(() => {
      void reconcileAuditSettings(domain, settingsStorage(), browserSettingsServer).then((outcome) => {
        if (cancelled) return;
        if (outcome.status === "adopted") {
          // The profile this effect (or its StrictMode twin) opened, still untouched — never a Re-run's.
          setProfile((prev) => (prev === openedProfile.current && prev.domain === domain ? { domain, config: outcome.config, edited: false } : prev));
        }
        // An edit saving meanwhile reports for itself.
        if (pendingSettingsSaves.has(domain)) return;
        setSettingsSync(outcome.status === "invalid" ? null : { domain, state: outcome.status === "unavailable" ? "local" : "saved" });
      });
    }, SETTINGS_READ_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [target]);

  // Save the user's edits under the domain they were made for: this page's copy at once, the
  // server's once they pause. Opening a profile writes nothing, so passing through a property or a
  // half-typed domain leaves both alone.
  useEffect(() => {
    const save = profileToSave(profile);
    if (!save) return;
    storeConfig(save.domain, save.config);
    setSettingsSync({ domain: save.domain, state: "saving" });
    queueSettingsSave(save.domain, save.config, (saved) => setSettingsSync({ domain: save.domain, state: saved ? "saved" : "local" }));
  }, [profile]);

  /**
   * The property to run under. The selected one wins when it is this domain, so the run lands
   * in the same Brain the page lists; otherwise any connected property for the domain.
   */
  const siteUrlFor = useCallback(
    (domain: string): string | null =>
      selected && normalizeDomain(selected.siteUrl) === domain
        ? selected.siteUrl
        : (properties.find((p) => normalizeDomain(p.siteUrl) === domain)?.siteUrl ?? null),
    [selected, properties],
  );

  const runDomain = useCallback(
    (domain: string, settings: AuditConfig, aiApproved?: number) => {
      setShowUnsaved(false);
      void run({ target: domain, siteUrl: siteUrlFor(domain), config: settings, ...(aiApproved !== undefined ? { aiApproved } : {}) }).then((done) => {
        if (!done) return;
        setHistoryKey((k) => k + 1);
        setPickedId(null); // the new run is the newest, so the panel shows it
      });
    },
    [run, siteUrlFor],
  );

  // On open and whenever the header picker changes: pick up an audit of the selected property
  // that is still running. A typed domain is dropped: it belonged to the property that was
  // selected when it was typed. A Re-run being filled in puts its own domain back (below).
  useEffect(() => {
    if (propsLoading) return;
    setTyped(null);
    setPickedId(null);
    setShowUnsaved(false);
    if (!propertyDomain) return;
    void lookupRunning(propertyDomain, propertySiteUrl).then((running) => {
      if (!running) return; // nothing running, or superseded by a newer lookup or a run
      void attach(running, propertyDomain).then((done) => {
        if (done) setHistoryKey((k) => k + 1);
      });
    });
  }, [propsLoading, propertyDomain, propertySiteUrl, lookupRunning, attach]);

  // Re-run from a saved report (`?rerun=<runId>`): fill in the run's domain and the switches it
  // was crawled with — read from the run itself, not the domain's profile, which may have changed
  // since — and wait for the user to press Re-run. A GET only, so StrictMode's second call or a
  // reload just reads it again. The run is read in the selected property's Brain, like its report
  // page, so the header changing reads it again too.
  useEffect(() => {
    if (propsLoading) return;
    if (!rerunId) {
      setRerun(null);
      return;
    }
    let cancelled = false;
    setRerun({ status: "loading", runId: rerunId });
    const params = new URLSearchParams({ only: "config" });
    if (propertySiteUrl) params.set("siteUrl", propertySiteUrl);
    void fetch(`/api/audit/runs/${encodeURIComponent(rerunId)}?${params}`, { cache: "no-store" })
      // 404 and 400 answer { found: false }: no such run here. Anything else unreadable is null.
      .then((res) => (res.ok || res.status === 404 || res.status === 400 ? (res.json() as Promise<RerunSource>) : null))
      .catch(() => null)
      .then((source) => {
        if (cancelled) return;
        const plan = source ? rerunPlanOf(rerunId, source) : null;
        if (!plan) {
          setRerun({ status: source ? "missing" : "error", runId: rerunId });
          return;
        }
        setTyped(plan.domain);
        // Not marked edited: filling in a run's switches doesn't overwrite the domain's own.
        setProfile({ domain: plan.domain, config: plan.config ?? loadStoredConfig(plan.domain), edited: false });
        setRerun({ status: "ready", plan });
      });
    return () => {
      cancelled = true;
    };
  }, [propsLoading, rerunId, propertySiteUrl]);

  /**
   * The Re-run still on screen exactly as filled in. A different domain or any switch flipped
   * (an edit is a new config object) makes it an ordinary run, and the button goes back to
   * saying so. A run that kept no switches uses the domain's current ones, whichever are open.
   */
  const rerunPlan =
    rerun?.status === "ready" &&
    normalizeDomain(target) === rerun.plan.domain &&
    profile.domain === rerun.plan.domain &&
    !profile.edited &&
    (rerun.plan.config === null || profile.config === rerun.plan.config)
      ? rerun.plan
      : null;

  /** Back to the selected property and its own settings, and out of the address. */
  const dropRerun = () => {
    setRerun(null);
    setTyped(null);
    if (propertyDomain) setProfile(openProfile(propertyDomain, loadStoredConfig));
    router.replace(withoutRerun(), { scroll: false });
  };

  /** What AI Visibility will ask DataForSEO for, and its most: what Run shows before anything is spent. */
  const aiPlan = useMemo(() => planAiScopes(config.aiScopes, config.modules.aiVisibility), [config.aiScopes, config.modules.aiVisibility]);
  const aiInfo = useAiPlanInfo(profile.domain, profile.domain ? siteUrlFor(profile.domain) : null);
  /** The Run confirmation, while it's open: the domain it's for. */
  const [asking, setAsking] = useState<string | null>(null);

  const launch = (domain: string, settings: AuditConfig, aiApproved?: number) => {
    setAsking(null);
    runDomain(domain, settings, aiApproved);
    // Started: the address forgets the Re-run, so a reload shows the page, not the ask again.
    if (rerunId) {
      setRerun(null);
      router.replace(withoutRerun(), { scroll: false });
    }
  };

  const start = () => {
    if (loading || rerun?.status === "loading") return;
    const domain = normalizeDomain(target);
    if (!domain) {
      inputRef.current?.focus();
      return;
    }
    // Paid AI Visibility checks never start without the user seeing their total first. Without
    // DataForSEO they can't run, so there is nothing to approve.
    if (aiPlan.on && aiInfo.dataforseo !== false) {
      setAsking(domain);
      return;
    }
    launch(domain, config);
  };

  const pct =
    progress && progress.total ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;
  const unsavedOpen = !!finished && !finished.savedId && showUnsaved && !loading;
  const newest = list.runs?.length ? list.runs.reduce((a, b) => (a.savedAt > b.savedAt ? a : b)) : null;

  const exportRuns = () =>
    downloadCsv(
      "site-audits",
      ["Domain", "Saved", "Took (s)", "Site Health", "GEO", "Pages", "Could not be read", "Errors", "Warnings", "Notices", "Crawl", "AI analysis"],
      (list.runs ?? []).map(({ domain, savedAt, meta }) => [
        domain,
        savedAt,
        meta.durationMs === null ? "" : Math.round(meta.durationMs / 100) / 10,
        meta.nothingRead ? NO_SCORE : meta.siteHealth === null ? "" : Math.round(meta.siteHealth),
        meta.nothingRead ? NO_SCORE : meta.geoScore === null ? "" : Math.round(meta.geoScore),
        meta.pagesCrawled ?? "",
        meta.unread ?? "",
        meta.errors ?? "",
        meta.warnings ?? "",
        meta.notices ?? "",
        crawlKindOf(meta) ?? "",
        meta.hasAnalysis ? "yes" : "no",
      ]),
    );

  // Settings live beside the list so a switch can be flipped before the next run. An unsaved report
  // has a details panel of its own, so it gets the page's whole width.
  const inspector = showConfig ? (
    <AuditConfigPanel
      config={config}
      onChange={setConfig}
      onClose={() => setShowConfig(false)}
      domain={profile.domain}
      showIcon={targetIcon === profile.domain}
      sync={settingsSync && settingsSync.domain === profile.domain ? settingsSync.state : null}
      aiInfo={aiInfo}
    />
  ) : unsavedOpen ? null : picked ? (
    // Another run's buttons start fresh, so a CSV pack never looks like this run's.
    <RunDetails key={picked.id} run={picked} list={list} onClose={wide ? undefined : () => setPickedId(null)} />
  ) : wide ? (
    // Also while the list loads, so the page doesn't move when the panel fills in.
    <>
      <InspectorHead kind={list.runs ? "Nothing selected" : "Site Audits"}>Crawl details</InspectorHead>
      <InspectorSection>
        {list.runs || list.status === "error" ? (
          <p className="leading-[18px] text-ink2">This list follows the property at the top left. The box on this page can audit any other domain once.</p>
        ) : (
          <>
            <Skeleton className="h-7" />
            <Skeleton className="h-7" />
            <Skeleton className="h-7" />
          </>
        )}
      </InspectorSection>
    </>
  ) : null;

  return (
    <>
      <PageTools
        views={list.runs?.length ? VIEWS : undefined}
        view={layout}
        onView={setLayout}
        onExport={list.runs?.length ? exportRuns : undefined}
        exportLabel="Export the listed audits as CSV"
        ask={picked ? `How have ${picked.domain}'s site audits changed over time, and what should I fix next?` : null}
      />
      <Frame
        title="Site Audits"
        subtitle="Every crawl of your sites, scored for SEO and AI search. Open one for the full report."
        meta={newest ? `Last crawl ${new Date(newest.savedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}` : undefined}
        inspector={inspector}
        inspectorLabel={showConfig ? "Audit settings" : "Selected crawl"}
      >
        <section aria-label="Run an audit" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
          <div className="flex flex-wrap items-end gap-2">
            {/* Ad-hoc targets only. The property itself is picked in the sidebar, nowhere else. */}
            <label className="rn-label min-w-0 flex-[1_1_200px]">
              Domain to audit
              <span className="relative block">
                {targetIcon && (
                  <span className="pointer-events-none absolute top-[9px] left-2.5 flex">
                    <SiteIcon site={targetIcon} size={14} />
                  </span>
                )}
                <input
                  ref={inputRef}
                  type="text"
                  value={target}
                  onChange={(e) => setTyped(e.target.value)}
                  onBlur={settle}
                  onKeyDown={(e) => {
                    // Not while composing (an IME's Enter confirms the text); start() ignores it mid-crawl.
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) start();
                  }}
                  spellCheck={false}
                  placeholder="example.com"
                  className={`rn-in ${targetIcon ? "pl-8" : ""}`}
                />
              </span>
            </label>

            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              aria-expanded={showConfig}
              title="Choose which reports run, data sources, and crawl behaviour"
              className={`rn-btn ${showConfig ? "border-acc bg-tint" : ""}`}
            >
              <SlidersHorizontal aria-hidden />
              Settings
              <span className="font-normal text-ink2">
                {config.crawl.maxPages.toLocaleString("en-US")} pages, {ALL_CATEGORY_KEYS.filter((k) => config.categories[k]).length}/{ALL_CATEGORY_KEYS.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => start()}
              disabled={loading || !target.trim() || rerun?.status === "loading"}
              aria-busy={loading || undefined}
              className="rn-btn rn-btn-pri h-auto min-h-8 max-w-full shrink py-1.5"
            >
              {loading ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
              ) : rerunPlan ? (
                <RotateCw aria-hidden />
              ) : (
                <Play aria-hidden />
              )}
              {/* Wraps rather than truncates: on a narrow window "…with its saved settings" is the part that matters. */}
              <span className="min-w-0 text-left whitespace-normal [overflow-wrap:anywhere]">
                {loading ? "Auditing…" : rerunPlan ? <SiteText>{rerunLabel(rerunPlan)}</SiteText> : "Run Audit"}
              </span>
            </button>

            <Link href="/seo/audit/sample" className="rn-btn rn-btn-quiet">
              <Eye aria-hidden /> Sample report
            </Link>
          </div>

          {/* Re-run from a saved report: everything is filled in, nothing has been crawled yet. */}
          {rerunPlan && !loading && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink2">
              <span>
                {rerunPlan.config
                  ? `Filled in from the run saved ${rerunPlan.savedAt ? savedLabel(rerunPlan.savedAt) : "earlier"}: the same domain and switches.`
                  : "That run didn't keep its switches, so these are the site's current ones."}{" "}
                Nothing is crawled until you press Re-run.
              </span>
              <button type="button" onClick={dropRerun} className="rn-btn rn-btn-quiet rn-btn-sm">
                Cancel
              </button>
            </div>
          )}
        </section>

        {(rerun?.status === "missing" || rerun?.status === "error") && (
          <Notice
            tone="mid"
            word="Not filled in"
            role="status"
            actions={
              <button type="button" onClick={dropRerun} className="rn-btn rn-btn-quiet rn-btn-sm">
                Dismiss
              </button>
            }
          >
            {rerun.status === "missing"
              ? "That saved run isn't here — it was deleted, or it belongs to another property's Brain — so there was nothing to fill in for Re-run."
              : "Couldn't read that saved run, so nothing was filled in for Re-run. Check that RanknestAI is still running, then reload."}
          </Notice>
        )}

        {loading && (
          <section aria-label="Audit in progress" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <Mascot size={28} state="thinking" decorative />
                {runningDomain && (
                  <h2 className="flex min-w-0 items-center gap-1.5 font-semibold text-ink">
                    <SiteIcon site={runningDomain} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{runningDomain}</span>
                  </h2>
                )}
                <span className="text-ink2">{progress?.phase ?? "Starting…"}</span>
              </div>
              <span className="text-ink2">
                {progress?.total ? `${progress.done}/${progress.total} pages` : ""}
                {pct != null ? ` · ${pct}%` : ""}
                {startedAt != null && (
                  <>
                    {progress?.total ? " · " : ""}
                    <Elapsed since={startedAt} />
                  </>
                )}
              </span>
            </div>
            <ProgressBar pct={pct} label={`Auditing ${runningDomain ?? "the site"}`} />
            {/* A live region from the moment the card appears, so the joined-a-running-audit notice
                that replaces this line is read out: Run did not apply the switches just changed. */}
            <p role="status" className="text-[11px] leading-4 text-ink2">
              {notice ? <SiteText>{notice}</SiteText> : "You can leave this page; the crawl keeps going and its card appears here when it's done."}
            </p>
          </section>
        )}

        {error && (
          <Notice {...auditErrorMark(error)} role="alert">
            {auditErrorText(error)}
          </Notice>
        )}

        {finished && !loading && (
          <Notice
            tone="ok"
            word="Finished"
            role="status"
            actions={
              <>
                {finished.savedId ? (
                  <Link href={runHref(finished.savedId)} className="rn-btn rn-btn-pri rn-btn-sm">
                    Open report <ArrowRight aria-hidden />
                  </Link>
                ) : (
                  <button type="button" onClick={() => setShowUnsaved((v) => !v)} aria-expanded={showUnsaved} className="rn-btn rn-btn-pri rn-btn-sm">
                    {showUnsaved ? "Hide report" : "View report"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowUnsaved(false);
                    clearFinished();
                  }}
                  className="rn-btn rn-btn-quiet rn-btn-sm"
                >
                  Dismiss
                </button>
              </>
            }
          >
            <p className="font-medium">
              Audit of <SiteIcon site={finished.domain} size={14} /> {finished.domain} finished
            </p>
            <p className="text-ink2">
              {finished.report.siteHealth === null || finished.report.geoScore === null
                ? `${NO_PAGE_READ}, so it has no score. ${whyNothingRead(finished.report, finished.domain)}`
                : `Site Health ${Math.round(finished.report.siteHealth)} · GEO ${Math.round(finished.report.geoScore)} · ${unreadLine(unreadPages(finished.report), finished.report.pagesCrawled) ?? pluralOf(finished.report.pagesCrawled, "page", "pages")}`}
              {finished.savedId ? "" : " · it couldn't be saved to your history, so it is only on this page"}
            </p>
          </Notice>
        )}

        {finished && unsavedOpen && (
          <section aria-label="Report that isn't saved">
            <AuditReport report={finished.report} />
          </section>
        )}

        <AuditList
          list={list}
          layout={layout}
          freshId={finished?.savedId ?? null}
          picked={picked?.id ?? null}
          onPick={(r) => {
            setPickedId(r.id);
            setShowConfig(false);
          }}
          emptyDomain={normalizeDomain(target)}
          emptyIcon={targetIcon !== null}
          running={loading}
          onStartFirst={start}
        />
      </Frame>
      {list.dialogs}
      {asking && (
        <AiSpendConfirm
          domain={asking}
          plan={aiPlan}
          cwv={config.modules.cwv && aiInfo.dataforseo !== false}
          onRun={() => launch(asking, config, aiPlan.total)}
          onRunWithout={() => launch(asking, { ...config, modules: { ...config.modules, aiVisibility: false } })}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  );
}
