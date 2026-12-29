"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, FileText, Library, PenLine, RotateCw, Sparkles, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Mascot } from "@/components/ui/Mascot";
import { Note, Skeleton } from "@/components/settings/ui";
import { INPUT_CLASS } from "@/components/settings/primitives";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { pictureUrl } from "@/lib/pictures/url";
import {
  AUDIENCES,
  DEPTHS,
  DIRECTION_LIMITS,
  REPORT_LANGUAGES,
  TONES,
  recallDirections,
  rememberDirections,
  sanitizeDirections,
  type ReportDirections,
} from "@/lib/reports/audit/directions";
import { BRAND_SOURCE_LABELS, REPORT_BRAND_SOURCES, REPORT_PAGE_SIZES, fontFallbackNote, type ReportBrandSource } from "@/lib/reports/brand/types";
import { ReportRequestError, clock, openOutside, reportFetch } from "./reportClient";

/**
 * The Client report sheet: the user's directions for one audit's client PDF, then the PDF.
 *
 *   form     Prepared for, Audience, Focus, Depth, Tone, Compare, Appendix, Language, Notes,
 *            Brand, Page size — remembered (localStorage) per property and audited domain, so the
 *            next report of the same site starts where the last one ended, and a report of another
 *            domain keeps the property's style but never the last client's name or notes
 *            (lib/reports/audit/directions recallDirections). "This site's brand" says whose it is:
 *            the audited domain's own Brand Voice, never the selected property's
 *   writing  the mascot thinking and one live line of what is happening; the job runs on the
 *            server (lib/reports/jobs), so closing the sheet does not stop it and reopening it for
 *            the same run picks it back up
 *   done     the cover, Open PDF, its Library number as a link to the file in the Library, and a
 *            word when a font could not be downloaded and the PDF used the system font
 *   error    what went wrong in plain words, Retry, and the way around it: the built-in summary
 *            when the AI could not write, the HTML report when there is no browser to print with
 *
 * A side sheet over the page (a dialog: focus moves in, stays in, Escape closes, focus returns),
 * rendered only while open. Nothing animates beyond the slide, and not that under reduced motion.
 */

type ItemOut = { id: string; seq: number; url: string; title: string; kind: "pdf" };

interface JobView {
  id: string;
  runId: string;
  status: "running" | "done" | "error";
  step: string;
  stepText: string;
  elapsedMs: number;
  startedAt: number;
  finishedAt?: number;
  result?: { item: ItemOut; coverUrl: string | null; pages: number; writer: "ai" | "builtin"; note: string | null; missingFonts?: string[] };
  error?: { code: string; message: string; htmlFallback?: boolean; canUseBuiltIn?: boolean };
}

interface SheetOptions {
  found: true;
  runId: string;
  domain: string;
  savedAt: string;
  focus: { key: string; label: string; issues: number }[];
  previous: { id: string; savedAt: string } | null;
  /** site: the AUDITED domain's own Brand Voice profile (whose name the sheet shows), never the header's. */
  brand: { kitSet: boolean; kitName: string; site: { available: boolean; name: string; domain?: string; hasVoice: boolean } };
  pdfAvailable: boolean;
  aiConfigured: boolean;
  defaults: ReportDirections;
  job: JobView | null;
}

type Phase =
  | { kind: "loading" }
  | { kind: "load-error"; message: string }
  | { kind: "form"; notice?: string }
  | { kind: "writing"; jobId: string; stepText: string; startedAt: number }
  | { kind: "done"; job: JobView }
  | { kind: "error"; job: JobView | null; message: string; code: string; htmlFallback?: boolean; canUseBuiltIn?: boolean };

const POLL_MS = 1200;
/** A finished job shown again on reopening the sheet, for this long. */
const RECENT_MS = 10 * 60_000;

/** localStorage, or nothing (a private window, storage switched off): then nothing is remembered. */
function directionsStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function remembered(property: string | null | undefined, domain: string): Partial<ReportDirections> | null {
  const store = directionsStore();
  return store ? recallDirections(store, property, domain) : null;
}

function remember(property: string | null | undefined, domain: string, d: ReportDirections): void {
  const store = directionsStore();
  if (store) rememberDirections(store, property, domain, d);
}

/** A Library file's own page: /library/item/<id> (the id works before the file has its #number). */
const libraryItemHref = (item: { id: string }) => `/library/item/${encodeURIComponent(item.id)}`;

/* ───────────────────────────── small controls ───────────────────────────── */

function FieldLabel({ children, htmlFor, hint }: { children: ReactNode; htmlFor?: string; hint?: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2">
      <label htmlFor={htmlFor} className="text-[11px] leading-4 text-ink2">
        {children}
      </label>
      {hint && <span className="text-[11px] text-ink2">{hint}</span>}
    </div>
  );
}

/** A radio group of pills, with options that can be unavailable on their own. Arrow keys move. */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const move = (dir: 1 | -1) => {
    const enabled = options.filter((o) => !o.disabled);
    const i = enabled.findIndex((o) => o.value === value);
    const next = enabled[(i + dir + enabled.length) % enabled.length];
    if (!next) return;
    onChange(next.value);
    // Focus follows the choice, as in any radio group.
    const target = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>("button[role=radio]") ?? []).find((b) => b.dataset.value === next.value);
    target?.focus();
  };
  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={label}
      className="flex w-full flex-wrap gap-0.5 rounded-lg bg-line p-[3px]"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault();
          move(1);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault();
          move(-1);
        }
      }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-value={o.value}
            tabIndex={on ? 0 : -1}
            disabled={o.disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={`min-h-[26px] min-w-0 flex-1 cursor-pointer whitespace-nowrap rounded-md px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-50 ${
              on ? "bg-panel text-acc-ink" : "text-ink2 enabled:hover:text-ink"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-2.5 ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--acc)]"
      />
      <span className="min-w-0">
        <span className="block text-xs text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] leading-4 text-ink2">{hint}</span>}
      </span>
    </label>
  );
}

const PRIMARY = "rn-btn rn-btn-pri";
const SECONDARY = "rn-btn";
const QUIET = "rn-btn rn-btn-quiet";
const LINK = "rounded font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/* ───────────────────────────── the sheet ───────────────────────────── */

export function ClientReportSheet({
  runId,
  domain,
  open,
  onClose,
  onDone,
}: {
  runId: string;
  domain: string;
  open: boolean;
  onClose: () => void;
  onDone?: (item: { id: string; seq: number; url: string; title: string; kind: "pdf" }) => void;
}) {
  if (!open) return null;
  return <Sheet runId={runId} domain={domain} onClose={onClose} onDone={onDone} />;
}

function Sheet({
  runId,
  domain,
  onClose,
  onDone,
}: {
  runId: string;
  domain: string;
  onClose: () => void;
  onDone?: (item: ItemOut) => void;
}) {
  const { selected } = useProperty();
  const property = selected?.siteUrl ?? null;
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [options, setOptions] = useState<SheetOptions | null>(null);
  const [dir, setDir] = useState<ReportDirections | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [opening, setOpening] = useState(false);
  const announced = useRef<string | null>(null);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  const q = property ? `?siteUrl=${encodeURIComponent(property)}` : "";

  /* focus in, focus kept in, Escape out, focus handed back */
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'),
      ).filter((el) => el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [onClose]);

  /* what the run offers, and a job already under way */
  const load = useCallback(async () => {
    setPhase({ kind: "loading" });
    try {
      const o = await reportFetch<SheetOptions>(`/api/audit/runs/${encodeURIComponent(runId)}/report${q}`);
      setOptions(o);
      const saved = remembered(property, o.domain || domain);
      const start = sanitizeDirections({ ...o.defaults, ...(saved ?? {}) }, o.defaults);
      // What this run cannot do wins over what was remembered.
      if (!o.previous) start.compare = false;
      else if (!saved) start.compare = true;
      if (start.brandSource === "kit" && !o.brand.kitSet) start.brandSource = o.defaults.brandSource;
      if (start.brandSource === "site" && !o.brand.site.available) start.brandSource = o.defaults.brandSource;
      if (start.tone === "brand" && !o.brand.site.hasVoice) start.tone = "formal";
      start.focus = start.focus.filter((f) => o.focus.some((x) => x.key === f));
      // sanitizeDirections switches the appendix on for Full; the toggle keeps the user's own choice.
      start.appendix = typeof saved?.appendix === "boolean" ? saved.appendix : o.defaults.appendix;
      setDir(start);
      const job = o.job;
      if (job?.status === "running") setPhase({ kind: "writing", jobId: job.id, stepText: job.stepText, startedAt: job.startedAt });
      else if (job?.status === "done" && job.result && Date.now() - (job.finishedAt ?? 0) < RECENT_MS) setPhase({ kind: "done", job });
      // A report that could not print is still there to open as HTML: closing the sheet must not lose it.
      else if (job?.status === "error" && job.error?.htmlFallback && Date.now() - (job.finishedAt ?? 0) < RECENT_MS) setPhase({ kind: "error", job, ...job.error });
      else setPhase({ kind: "form" });
    } catch (err) {
      setPhase({ kind: "load-error", message: err instanceof ReportRequestError ? err.message : "This audit could not be read. Try again." });
    }
  }, [runId, q, property, domain]);

  useEffect(() => {
    void load();
  }, [load]);

  /* poll a running job */
  const jobId = phase.kind === "writing" ? phase.jobId : null;
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const { job } = await reportFetch<{ job: JobView }>(`/api/reports/jobs/${jobId}`);
        failures = 0;
        if (stopped) return;
        if (job.status === "running") {
          setPhase((p) => (p.kind === "writing" && p.jobId === jobId ? { ...p, stepText: job.stepText, startedAt: job.startedAt } : p));
        } else if (job.status === "done" && job.result) {
          setPhase({ kind: "done", job });
          return;
        } else {
          const e = job.error ?? { code: "report_failed", message: "The report could not be made. Try again." };
          setPhase(e.code === "canceled" ? { kind: "form", notice: "Stopped. Nothing was saved." } : { kind: "error", job, ...e });
          return;
        }
      } catch (err) {
        if (stopped) return;
        if (err instanceof ReportRequestError && err.status === 404) {
          setPhase({ kind: "error", job: null, code: "lost", message: "RanknestAI restarted while the report was being made. Make it again." });
          return;
        }
        if (++failures >= 15) {
          setPhase({ kind: "error", job: null, code: "lost", message: "Lost contact with RanknestAI's server. Check that the app is running, then try again." });
          return;
        }
      }
      timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, 400);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  /* the elapsed clock while writing */
  useEffect(() => {
    if (phase.kind !== "writing") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase.kind]);

  /* tell the page once per finished job */
  useEffect(() => {
    if (phase.kind !== "done" || !phase.job.result) return;
    if (announced.current === phase.job.id) return;
    announced.current = phase.job.id;
    onDoneRef.current?.(phase.job.result.item);
  }, [phase]);

  const start = async (overrides: Partial<ReportDirections> = {}) => {
    if (!dir) return;
    const next = { ...dir, ...overrides };
    remember(property, options?.domain || domain, next);
    try {
      const { jobId: id } = await reportFetch<{ jobId: string }>(`/api/audit/runs/${encodeURIComponent(runId)}/report${q}`, {
        method: "POST",
        body: { directions: next, siteUrl: property },
      });
      setPhase({ kind: "writing", jobId: id, stepText: "Reading the audit", startedAt: Date.now() });
    } catch (err) {
      setPhase({ kind: "error", job: null, code: "start_failed", message: err instanceof ReportRequestError ? err.message : "The report could not be started. Try again." });
    }
  };

  const cancel = async () => {
    if (phase.kind !== "writing") return;
    try {
      await reportFetch(`/api/reports/jobs/${phase.jobId}`, { method: "DELETE" });
    } catch {
      /* the poll reports what happened */
    }
  };

  const openHtml = async (job: JobView) => {
    setOpening(true);
    try {
      const { url } = await reportFetch<{ url: string }>(`/api/reports/jobs/${job.id}/view`, { method: "POST" });
      openOutside(url);
    } catch (err) {
      setPhase({ kind: "error", job, code: "expired", message: err instanceof ReportRequestError ? err.message : "The HTML report could not be opened." });
    } finally {
      setOpening(false);
    }
  };

  // Full depth always carries the appendix (the server adds it); the user's own appendix choice
  // is left as it was, so stepping back from Full does not leave it switched on behind their back.
  const set = <K extends keyof ReportDirections>(key: K, value: ReportDirections[K]) => setDir((d) => (d ? { ...d, [key]: value } : d));

  /* ───────── views ───────── */

  let body: ReactNode = null;
  let footer: ReactNode = null;

  if (phase.kind === "loading") {
    body = (
      <div className="space-y-5" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-9 w-full" />
          </div>
        ))}
      </div>
    );
  } else if (phase.kind === "load-error") {
    body = (
      <Note tone="error" action={<button type="button" className={SECONDARY} onClick={() => void load()}>Try again</button>}>
        {phase.message}
      </Note>
    );
  } else if (phase.kind === "form" && options && dir) {
    const kitTitle = options.brand.kitSet ? undefined : "Set up your report branding first";
    const siteTitle = options.brand.site.available ? undefined : "This site has no Brand Voice profile yet";
    body = (
      <div className="space-y-5">
        {phase.notice && <Note tone="info">{phase.notice}</Note>}
        {!options.pdfAvailable && (
          <Note tone="warn">
            PDF printing needs Chrome, Edge, Brave or Chromium on this computer. Here you get the HTML report, to save as a PDF from your browser.
          </Note>
        )}
        {!options.aiConfigured && (
          <Note tone="info">
            No AI source is set up, so the report uses the built-in summary, in English.{" "}
            <Link href="/settings/keys" className={LINK}>
              Set one up
            </Link>{" "}
            for a written one.
          </Note>
        )}

        <div>
          <FieldLabel htmlFor={`${titleId}-client`}>Prepared for</FieldLabel>
          <input
            id={`${titleId}-client`}
            className={INPUT_CLASS}
            value={dir.clientName}
            maxLength={DIRECTION_LIMITS.clientName}
            placeholder="Client or company name"
            onChange={(e) => set("clientName", e.target.value)}
          />
        </div>

        <div>
          <FieldLabel hint={AUDIENCES.find((a) => a.value === dir.audience)?.hint}>Audience</FieldLabel>
          <Choice label="Audience" value={dir.audience} options={AUDIENCES} onChange={(v) => set("audience", v)} />
        </div>

        <div>
          <FieldLabel hint={dir.focus.length ? `${dir.focus.length} chosen` : "Optional"}>Focus</FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            {options.focus.map((f) => {
              const on = dir.focus.includes(f.key);
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set("focus", on ? dir.focus.filter((x) => x !== f.key) : [...dir.focus, f.key])}
                  className="rn-chip"
                >
                  {f.label}
                  <span className="tabular-nums">{f.issues}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <FieldLabel hint={DEPTHS.find((d) => d.value === dir.depth)?.hint}>Depth</FieldLabel>
          <Choice label="Depth" value={dir.depth} options={DEPTHS} onChange={(v) => set("depth", v)} />
        </div>

        <div>
          <FieldLabel hint={dir.tone === "brand" && options.brand.site.hasVoice ? `${options.brand.site.name}'s Brand Voice` : undefined}>Tone</FieldLabel>
          <Choice
            label="Tone"
            value={dir.tone}
            options={TONES.map((t) =>
              t.value === "brand"
                ? { ...t, disabled: !options.brand.site.hasVoice, title: options.brand.site.hasVoice ? `${options.brand.site.name}'s Brand Voice` : "This site has no Brand Voice yet" }
                : t,
            )}
            onChange={(v) => set("tone", v)}
          />
        </div>

        <div className="space-y-3">
          <Toggle
            checked={dir.compare && !!options.previous}
            disabled={!options.previous}
            onChange={(v) => set("compare", v)}
            label="Compare with the previous run"
            hint={
              options.previous
                ? `Changes since ${new Date(options.previous.savedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
                : "No earlier audit of this site to compare with"
            }
          />
          <Toggle
            checked={dir.appendix || dir.depth === "full"}
            disabled={dir.depth === "full"}
            onChange={(v) => set("appendix", v)}
            label="Include appendix tables"
            hint="Every issue in one table, and how the audit was run"
          />
        </div>

        <div>
          <FieldLabel htmlFor={`${titleId}-lang`}>Language</FieldLabel>
          <select id={`${titleId}-lang`} className={INPUT_CLASS} value={dir.language} onChange={(e) => set("language", e.target.value)}>
            {REPORT_LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </div>

        <div>
          <FieldLabel
            hint={
              !options.brand.kitSet ? (
                <Link href="/settings/report-branding" className={LINK}>
                  Set up my brand
                </Link>
              ) : undefined
            }
          >
            Brand
          </FieldLabel>
          <Choice<ReportBrandSource>
            label="Brand"
            value={dir.brandSource}
            options={REPORT_BRAND_SOURCES.map((s) => ({
              value: s,
              label: BRAND_SOURCE_LABELS[s],
              disabled: (s === "kit" && !options.brand.kitSet) || (s === "site" && !options.brand.site.available),
              title: s === "kit" ? kitTitle : s === "site" ? siteTitle : undefined,
            }))}
            onChange={(v) => set("brandSource", v)}
          />
          {/* Whose brand "This site's brand" is: the audited domain's own, never the selected property's. */}
          <p className="mt-1.5 text-[11px] leading-4 text-ink2">
            {options.brand.site.available ? (
              <>
                This site&apos;s brand is <span className="font-medium text-ink">{options.brand.site.name}</span>, the Brand
                Voice of {options.brand.site.domain || options.domain}.
              </>
            ) : (
              <>{options.brand.site.domain || options.domain} has no Brand Voice profile, so it has no brand of its own here.</>
            )}
          </p>
        </div>

        <div>
          <FieldLabel>Page size</FieldLabel>
          <Choice label="Page size" value={dir.pageSize} options={REPORT_PAGE_SIZES.map((s) => ({ value: s, label: s }))} onChange={(v) => set("pageSize", v)} />
        </div>

        <div>
          <FieldLabel htmlFor={`${titleId}-notes`} hint={`${dir.notes.length} / ${DIRECTION_LIMITS.notes}`}>
            Notes for the writer
          </FieldLabel>
          <textarea
            id={`${titleId}-notes`}
            className={`${INPUT_CLASS} min-h-[88px] resize-y`}
            value={dir.notes}
            maxLength={DIRECTION_LIMITS.notes}
            placeholder="Anything to stress or leave out, e.g. “They are relaunching the blog in March; keep content fixes for later.”"
            onChange={(e) => set("notes", e.target.value)}
          />
        </div>
      </div>
    );
    footer = (
      <>
        <button type="button" className={QUIET} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className={PRIMARY} onClick={() => void start({ builtIn: false })}>
          <PenLine className="h-4 w-4" aria-hidden />
          {options.aiConfigured ? "Write the report" : "Make the report"}
        </button>
      </>
    );
  } else if (phase.kind === "writing") {
    body = (
      <div className="flex flex-col items-center px-2 pt-10 text-center">
        <Mascot size={88} state="thinking" decorative />
        <p className="mt-5 text-[13px] font-bold text-ink" aria-live="polite" role="status">
          {phase.stepText}…
        </p>
        <p className="mt-1 text-xs tabular-nums text-ink2">{clock(now - phase.startedAt)}</p>
        <p className="mt-6 max-w-xs text-xs text-ink2">
          This usually takes about a minute. You can close this panel; the report keeps going and lands in the Library.
        </p>
      </div>
    );
    // Close sits where "Make the report" was: a double click on it must not stop the report.
    footer = (
      <>
        <button type="button" className={QUIET} onClick={() => void cancel()}>
          Stop
        </button>
        <button type="button" className={SECONDARY} onClick={onClose}>
          Close
        </button>
      </>
    );
  } else if (phase.kind === "done" && phase.job.result) {
    const r = phase.job.result;
    const fontNote = fontFallbackNote(r.missingFonts);
    // The cover is a file in the Library. Anything that isn't safe to show falls back to the plain page below.
    const cover = pictureUrl(r.coverUrl);
    body = (
      <div className="flex flex-col items-center pt-4 text-center">
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={cover}
            alt={`Cover of ${r.item.title}`}
            className="w-52 rounded-md border border-line2 bg-white"
          />
        ) : (
          <div className="flex aspect-[210/297] w-52 items-center justify-center rounded-md border border-dashed border-line2 text-ink3">
            <FileText className="h-10 w-10" aria-hidden />
          </div>
        )}
        <p className="mt-4 text-[13px] font-bold text-ink">{r.item.title}</p>
        <p className="mt-1 text-xs text-ink2" role="status">
          {r.pages} {r.pages === 1 ? "page" : "pages"} · Saved to{" "}
          <Link
            href={libraryItemHref(r.item)}
            className={LINK}
          >
            Library{r.item.seq ? ` #${r.item.seq}` : ""}
          </Link>
        </p>
        {fontNote && <Note tone="warn" className="mt-4 text-left">{fontNote}</Note>}
        {r.note && <Note tone="info" className="mt-4 text-left">{r.note}</Note>}
        {r.writer === "builtin" && !r.note && (
          <p className="mt-3 text-xs text-ink2">Written with the built-in summary.</p>
        )}
      </div>
    );
    footer = (
      <>
        <button type="button" className={QUIET} onClick={() => setPhase({ kind: "form" })}>
          Make another
        </button>
        <Link href={libraryItemHref(r.item)} className={SECONDARY}>
          <Library className="h-4 w-4" aria-hidden />
          Show in Library
        </Link>
        <button type="button" className={PRIMARY} onClick={() => openOutside(r.item.url)}>
          <ExternalLink className="h-4 w-4" aria-hidden />
          Open PDF
        </button>
      </>
    );
  } else if (phase.kind === "error") {
    const job = phase.job;
    body = (
      <div className="flex flex-col items-center pt-8 text-center">
        <Mascot size={64} state="error" decorative />
        <p className="mt-4 max-w-sm text-[13px] font-medium text-ink" role="alert">
          {phase.message}
        </p>
        {phase.htmlFallback && (
          <p className="mt-2 max-w-sm text-xs text-ink2">
            The report itself is ready: open it in a new window and use your browser&apos;s Print → Save as PDF.
          </p>
        )}
        {phase.canUseBuiltIn && (
          <p className="mt-2 max-w-sm text-xs text-ink2">
            You can still make it now with the built-in summary, written from the audit without AI.
          </p>
        )}
      </div>
    );
    footer = (
      <>
        <button type="button" className={QUIET} onClick={() => setPhase({ kind: "form" })}>
          Back
        </button>
        {phase.canUseBuiltIn && (
          <button type="button" className={SECONDARY} onClick={() => void start({ builtIn: true })}>
            <Sparkles className="h-4 w-4" aria-hidden />
            Use the built-in summary
          </button>
        )}
        {phase.htmlFallback && job ? (
          <button type="button" className={PRIMARY} disabled={opening} onClick={() => void openHtml(job)}>
            <ExternalLink className="h-4 w-4" aria-hidden />
            Open the HTML report
          </button>
        ) : (
          <button type="button" className={PRIMARY} onClick={() => void start()}>
            <RotateCw className="h-4 w-4" aria-hidden />
            Try again
          </button>
        )}
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-[90]">
      <div className="rn-scrim" onClick={onClose} aria-hidden />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="rn-sheet absolute inset-y-0 right-0 flex w-full max-w-[460px] flex-col border-l border-line2 bg-panel text-xs text-ink shadow-2xl"
      >
        <header className="flex items-start gap-3 border-b border-line px-4 py-3">
          <FileText className="mt-0.5 size-4 shrink-0 text-ink2" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-[13px] font-bold leading-5 text-ink">
              Client report
            </h2>
            <p className="truncate text-[11px] leading-4 text-ink2" title={domain}>
              A branded PDF of the <SiteIcon site={domain} size={14} className="mr-0.5" />
              {domain} audit
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-1.5"
          >
            <X />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{body}</div>
        {footer && (
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>
        )}
      </aside>
      <style>{`
        @keyframes rn-sheet-in { from { transform: translateX(24px); opacity: 0; } to { transform: none; opacity: 1; } }
        .rn-sheet { animation: rn-sheet-in .18s ease-out; }
        @media (prefers-reduced-motion: reduce) { .rn-sheet { animation: none; } }
      `}</style>
    </div>
  );
}
