"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { demoBrandPerfReport } from "@/lib/geo/brandperf-demo";
import type { BrandPerfReport } from "@/lib/geo/types";
import { forget, onRemembered, recall, remember, type Followed } from "./memory";
import type { Choices, Unsaved } from "./model";

/**
 * A run is a background job: POST starts it, then we poll /status every 1.5s for up to 3 minutes while
 * showing the phase progress bar. A `runId` guards against a second run's results landing after the
 * first.
 *
 * Before starting, a GET checks whether an identical (domain + brand + locale) report was already
 * saved for this property, so asking for the same one again opens it free. Re-run (`force`) always
 * starts a new one. If that check fails, nothing starts: it doesn't mean there's no report.
 *
 * SPENDING: `run` is the only thing here that can start a job. The page calls it only from Analyze
 * (and Enter in its two fields), "run a live analysis", Re-run, and the two questions once they've been
 * answered: "Run with these competitors", and `ask`, when Analyze would pay where it used to open
 * another property's report. The server never runs the same analysis twice at once: it joins the one
 * that's running, or that isn't saved yet, so nothing more is paid (lib/geo/brandperf-jobs.ts). The
 * sample is built in, so it makes no request at all. Saving a report again is free.
 *
 * LEAVING AND COMING BACK: closing the page or picking another property stops following the job, never
 * the job. When the page opens for a property (`arrive`), it only reads. It follows the run this browser
 * remembers (./memory) or, if there isn't one, a running job in the property's Brain. It only follows a
 * run whose exact choices are in the form (`fill`). If the job is gone and its report wasn't saved, the
 * page says so and never starts it again, because the first run may already have cost money.
 */

export interface Progress {
  phase: string;
  done: number;
  total: number;
}

/** The run on screen. */
export interface Following {
  choices: Choices;
  /** It was already running, so a second one wasn't started. */
  joined: boolean;
}

interface Status {
  status?: string;
  phase?: string;
  done?: number;
  total?: number;
  error?: string;
  report?: BrandPerfReport;
  reportId?: string;
  /** Only when the report was read from History, because the job is gone. */
  savedAt?: string;
  competitors?: string[] | null;
  /** It's finished, but isn't saved yet. */
  unsaved?: { id: string };
}

interface Found {
  found?: boolean;
  id?: string | null;
  savedAt?: string;
  report?: BrandPerfReport;
  competitors?: string[] | null;
  unsaved?: { id: string };
  error?: string;
  /** Why nothing was started, in words for the page. */
  message?: string;
}

interface Started extends Found {
  jobId?: string;
  joined?: boolean;
  choices?: Choices;
  /** A new one would be paid for, so nothing was started: ask the price question first. */
  ask?: string;
}

interface Running {
  jobs?: (Followed & Progress)[];
  unsaved?: Unsaved[];
}

/** What's on screen, so it can be put back when nothing was started. */
interface Screen {
  report: BrandPerfReport | null;
  reportId: string | null;
  savedAt: string | null;
  builtIn: boolean;
  used: string[] | null;
  unsavedId: string | null;
}

/** An analysis that needs a yes before it can be paid for. It's only for this property. */
export interface Ask {
  choices: Choices;
  property: string | undefined;
  /** "price": a new one is paid for. "other_property": and only another property has a report of it. */
  reason: string;
  /** Re-run, which doesn't open a saved report. */
  force: boolean;
}

const API = "/api/geo/brand-performance";

/** How many times the job is asked how it's doing: about 3 minutes. */
const POLLS = 120;

/** The page stopped waiting, but the job goes on and is saved when it finishes. */
export const STILL_RUNNING = "still_running";

/** The last time it was asked, it didn't say it was running, so it isn't known whether it is, or is saved, or neither. */
export const CANT_CHECK = "cant_check";

const UNCHECKED = "RanknestAI couldn’t check the reports you already have, so nothing was started or charged. Please try again.";
const NOT_SAVED = "It couldn’t be saved. It’s still being kept, and nothing was charged. Please try again.";

/** A free read. Null when it couldn't be read. */
const read = <T,>(path: string, params: Record<string, string>): Promise<T | null> =>
  fetch(`${API}/${path}?${new URLSearchParams(params)}`, { cache: "no-store" })
    .then((r) => r.json() as Promise<T>)
    .catch(() => null);

const readStatus = (run: Followed, property: string | undefined) => read<Status>("status", { id: run.id, ...(property === undefined ? {} : { property }) });

export function useBrandPerf(page: {
  /** The selected property, or "" for none. */
  property: string;
  /** The properties have been read, so `property` is right. */
  ready: boolean;
  onFinished: () => void;
  /** Puts a run's choices in the form, but never over what someone typed. Says whether the form now has exactly those. */
  fill: (choices: Choices) => boolean;
}) {
  const { property, ready } = page;
  const [report, setReport] = useState<BrandPerfReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  /** The sample the page opens on, rather than a run's. */
  const [builtIn, setBuiltIn] = useState(false);
  /** The competitors the report was asked for. Null: not known. */
  const [used, setUsed] = useState<string[] | null>(null);
  const [following, setFollowing] = useState<Following | null>(null);
  /** A run that's gone, with no saved report. It stays until it's dismissed or another run starts. */
  const [lost, setLost] = useState<Followed | null>(null);
  /** Why nothing was started. */
  const [refused, setRefused] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  /** This property's paid reports that aren't saved yet, and the one on screen if it's one of them. */
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const [unsavedId, setUnsavedId] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState<{ id: string; message: string } | null>(null);
  const runId = useRef(0);
  /** A run was started before the properties had been read, so arriving must not replace it. */
  const early = useRef(false);

  const screen: Screen = { report, reportId, savedAt, builtIn, used, unsavedId };
  const latest = useRef({ page, idle: true, lost, screen });
  useEffect(() => {
    latest.current = { page, idle: !loading && (builtIn || !report), lost, screen };
  });

  const putBack = useCallback((was: Screen) => {
    setReport(was.report);
    setReportId(was.reportId);
    setSavedAt(was.savedAt);
    setBuiltIn(was.builtIn);
    setUsed(was.used);
    setUnsavedId(was.unsavedId);
  }, []);

  const loadDemo = useCallback(
    (domain: string, brand: string) => {
      setError(null);
      const sample = demoBrandPerfReport(domain, brand, "United States", "en", new Date().toISOString());
      putBack({ report: sample, reportId: null, savedAt: null, builtIn: true, used: null, unsavedId: null });
    },
    [putBack],
  );

  const show = useCallback(
    (found: { report: BrandPerfReport; id?: string | null; savedAt?: string; competitors?: string[] | null; unsaved?: { id: string } }) =>
      putBack({
        report: found.report,
        reportId: found.id ?? null,
        // One that isn't saved yet mustn't say it is.
        savedAt: found.unsaved ? null : (found.savedAt ?? null),
        builtIn: false,
        used: found.competitors ?? null,
        unsavedId: found.unsaved?.id ?? null,
      }),
    [putBack],
  );

  /** Reads this property's reports that aren't saved yet. If it can't, the list stays as it is. */
  const loadUnsaved = useCallback(async (where: string | undefined) => {
    if (where === undefined) return;
    const list = await read<Running>("running", { property: where });
    if (list?.unsaved && latest.current.page.property === where) setUnsaved(list.unsaved);
  }, []);

  const clear = useCallback(() => {
    // At once, not after the next render: remember() tells this page too, and it mustn't arrive again.
    latest.current.idle = false;
    setLoading(true);
    setError(null);
    setLost(null);
    setRefused(null);
    setAsk(null);
    putBack({ report: null, reportId: null, savedAt: null, builtIn: false, used: null, unsavedId: null });
    setFollowing(null);
    setProgress({ phase: "Starting", done: 0, total: 5 });
  }, [putBack]);

  /** Shows how a run ended. False while it's still going, or when its status couldn't be read. */
  const ended = useCallback(
    (run: Followed, where: string | undefined, now: Status | null): boolean => {
      if (now?.status === "done" && now.report) {
        if (where !== undefined) forget(where, run.id);
        show({ report: now.report, id: now.reportId, savedAt: now.savedAt, competitors: now.competitors, unsaved: now.unsaved });
        if (now.unsaved) void loadUnsaved(where);
        latest.current.page.onFinished();
        return true;
      }
      if (now?.status !== "error") return false;
      // Still remembered, so the page says it again until it's dismissed.
      if (now.error === "unknown_job") setLost(run);
      else {
        if (where !== undefined) forget(where, run.id);
        setError(now.error ?? "brandperf_failed");
      }
      return true;
    },
    [loadUnsaved, show],
  );

  /** Follows a job until it ends, or the page stops waiting. It only reads. */
  const follow = useCallback(
    async (turn: number, run: Followed, where: string | undefined, joined: boolean) => {
      setFollowing({ choices: run.choices, joined });
      let running = false;
      for (let i = 0; i < POLLS; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        // The page was left during the wait, so it has nothing more to ask.
        if (turn !== runId.current) return;
        const now = await readStatus(run, where);
        if (turn !== runId.current) return;
        running = now?.status === "running";
        if (now?.status === "running") setProgress({ phase: now.phase ?? "Working", done: now.done ?? 0, total: now.total ?? 5 });
        else if (ended(run, where, now)) return;
      }
      // Say so, or the page would be empty, and running it again would look like the only choice. Only
      // the last answer counts, because it may have ended since an earlier one.
      setError(running ? STILL_RUNNING : CANT_CHECK);
    },
    [ended],
  );

  const run = useCallback(
    async (choices: Choices, opts?: { force?: boolean; approved?: boolean; /** The property a yes was for. It's never used for another. */ only?: string }) => {
      if (opts && "only" in opts && (!latest.current.page.ready || opts.only !== latest.current.page.property)) return;
      const turn = ++runId.current;
      // Fixed now, because another property can be picked before the answers come back.
      const { page: now, lost: gone, screen: was } = latest.current;
      const where = now.ready ? now.property : undefined;
      early.current = !now.ready;
      const open = (found: Found & { report: BrandPerfReport }) => {
        if (where !== undefined && gone) forget(where, gone.id);
        if (turn !== runId.current) return;
        show(found);
        if (found.unsaved) void loadUnsaved(where);
      };
      /** Nothing was started, so what was on screen comes back. */
      const stop = (then: () => void) => {
        if (turn !== runId.current) return;
        putBack(was);
        then();
      };
      clear();

      try {
        if (!opts?.force) {
          const { domain, brand, locationName: location, languageCode: language } = choices;
          const saved = await read<Found>("job", { domain, brand, location, language, ...(where === undefined ? {} : { property: where }) });
          // It couldn't be checked, which doesn't mean there's none. Starting one could pay for it twice.
          if (!saved || saved.error) return stop(() => setRefused(saved?.message ?? UNCHECKED));
          if (saved.found && saved.report) return open({ ...saved, report: saved.report });
        }

        const started = await fetch(`${API}/job`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The server looks for a saved report again for Analyze: a run may have finished since the look
          // above, or while the question was open.
          body: JSON.stringify({ ...choices, property: where, unlessSaved: !opts?.force, ...(opts?.approved ? { approved: true } : {}) }),
        });
        const job = (await started.json()) as Started | null;
        if (job?.found && job.report) return open({ ...job, report: job.report });
        if (job?.ask) return stop(() => setAsk({ choices, property: where, reason: job.ask!, force: !!opts?.force }));
        if (!job?.jobId) {
          const { message, error: code } = job ?? {};
          return message ? stop(() => setRefused(message)) : void (turn === runId.current && setError(code ?? "start_failed"));
        }

        const mine: Followed = { id: job.jobId, choices: job.choices ?? choices };
        // Even if the page has been left, so coming back finds it.
        if (where !== undefined) remember(where, mine);
        if (turn === runId.current) await follow(turn, mine, where, !!job.joined);
      } catch {
        if (turn === runId.current) setError("brandperf_failed");
      } finally {
        if (turn === runId.current) {
          setLoading(false);
          setProgress(null);
        }
      }
    },
    [clear, follow, loadUnsaved, putBack, show],
  );

  /** Finds what this property's page should be following. It only reads, and never starts anything. */
  const arrive = useCallback(
    async (where: string) => {
      const turn = ++runId.current;
      await Promise.resolve();
      if (turn !== runId.current) return;
      // Whatever was followed for another property goes on without this page.
      setLoading(false);
      setProgress(null);
      setError(null);
      setLost(null);
      setRefused(null);
      setAsk(null);
      setUnsaved([]);
      setSaveFailed(null);

      let run = recall(where);
      const [status, list] = await Promise.all([run && readStatus(run, where), read<Running>("running", { property: where })]);
      if (turn !== runId.current) return;
      let now = status;
      setUnsaved(list?.unsaved ?? []);
      if (run && now?.error === "other_property") {
        forget(where, run.id);
        run = null;
      }
      if (run && now?.error === "unknown_job") {
        latest.current.page.fill(run.choices);
        setLost(run);
        return;
      }
      if (!run) {
        // The newest one this form can ask for. If someone has typed, only exactly what they typed.
        const job = list?.jobs?.find((j) => latest.current.page.fill(j.choices));
        if (!job) return;
        run = { id: job.id, choices: job.choices };
        now = { status: "running", ...job };
      } else if (!latest.current.page.fill(run.choices)) return;

      if (ended(run, where, now)) return;
      clear();
      if (now?.status === "running") setProgress({ phase: now.phase ?? "Working", done: now.done ?? 0, total: now.total ?? 5 });
      remember(where, run);
      try {
        await follow(turn, run, where, false);
      } finally {
        if (turn === runId.current) {
          setLoading(false);
          setProgress(null);
        }
      }
    },
    [clear, ended, follow],
  );

  useEffect(() => {
    if (!ready) return;
    if (!early.current) void arrive(property);
    const turn = runId;
    // Another tab started one, or this page did just before it was last closed.
    const stop = onRemembered(property, () => {
      if (latest.current.idle) void arrive(property);
    });
    return () => {
      stop();
      early.current = false;
      turn.current += 1;
    };
  }, [ready, property, arrive]);

  const dismissLost = useCallback(() => {
    const { page: now, lost: gone } = latest.current;
    if (gone) forget(now.property, gone.id);
    setLost(null);
  }, []);

  const dismissAsk = useCallback(() => setAsk(null), []);

  /** Saves a report that isn't saved yet. It's free: the route can't start anything. */
  const saveUnsaved = useCallback(
    async (report: Unsaved) => {
      const where = latest.current.page.property;
      setSaving(report.id);
      setSaveFailed(null);
      const answer = await fetch(`${API}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: report.id, property: where }),
      })
        .then((r) => r.json() as Promise<{ reportId?: string; error?: string; message?: string }>)
        .catch(() => null);
      setSaving(null);
      if (latest.current.page.property !== where) return;
      if (!answer?.reportId) {
        setSaveFailed({ id: report.id, message: answer?.message ?? NOT_SAVED });
        // Another window may have saved it.
        if (answer?.error === "not_kept") void loadUnsaved(where);
        return;
      }
      setUnsaved((list) => list.filter((other) => other.id !== report.id));
      if (latest.current.screen.unsavedId === report.id) {
        setUnsavedId(null);
        setReportId(answer.reportId);
      }
      latest.current.page.onFinished();
    },
    [loadUnsaved],
  );

  /** Shows a report that isn't saved yet. It only reads. */
  const openUnsaved = useCallback(
    async (report: Unsaved) => {
      const turn = ++runId.current;
      const where = latest.current.page.property;
      setRefused(null);
      const now = await readStatus(report, where);
      if (turn !== runId.current) return;
      if (now?.status !== "done") return setRefused("That report couldn’t be opened. It’s still being kept. Please try again.");
      latest.current.page.fill(report.choices);
      ended(report, where, now);
    },
    [ended],
  );

  return {
    report, loading, progress, error, savedAt, reportId, builtIn, used, following, lost, refused, ask, unsaved, unsavedId, saving, saveFailed,
    run, loadDemo, dismissLost, dismissAsk, saveUnsaved, openUnsaved,
  };
}
