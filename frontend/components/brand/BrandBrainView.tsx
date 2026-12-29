"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Ban,
  ChevronRight,
  Download,
  Eye,
  FileText,
  LayoutTemplate,
  Loader2,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  Type,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { BrandBrain, BrandJob, BrandStatus, BrandSummary, BrandUpdate } from "@/lib/brand/types";
import { askBrand, downloadBrand, explain, postJson, type Problem } from "./api";
import { BrandLetter, BrandPicture } from "./BrandPicture";
import { dropDraft } from "./drafts";
import { LoadProblem } from "./LoadProblem";
import { cleanPropertyName, fontStack, isFor, safeColor, whatClearRemoves } from "./util";
import { IdentityTab } from "./IdentityTab";
import { VoiceTab } from "./VoiceTab";
import { FormatsTab } from "./FormatsTab";
import { WordsTab } from "./WordsTab";
import { TokensTab } from "./TokensTab";
import { PreviewTab } from "./PreviewTab";
import { DesignDocTab } from "./DesignDocTab";

/**
 * Brand Voice (formerly Brand Brain): one extracted brand identity per Search Console property — colors,
 * fonts, logo, design tokens and an authored voice — that every other AI feature
 * reads from.
 *
 * Two screens in one component: the gallery of existing brains, and (once a property
 * is picked) the tabbed detail. Building is a long job on the server, so /api/brand/build
 * returns a jobId and we poll it every 2.5s until it reports done/error, then reload
 * the brain.
 *
 * The open brand voice and its tab are in the address (?brand=&tab=), so the page's tab opens
 * them again.
 *
 * SAFETY: the routes refuse a property the account doesn't have (no longer connected, or one typed
 * into the address), and never use another one (app/api/brand/site.ts). They used to answer for,
 * build, edit and CLEAR the first connected property's brand voice instead. This page still only
 * shows or changes a brand voice once the server has answered for the property that's open, and
 * still asks again right before it clears one.
 */

const TABS: readonly { key: TabKey; label: string; icon: LucideIcon }[] = [
  { key: "identity", label: "Identity", icon: Palette },
  { key: "voice", label: "Voice", icon: Sparkles },
  { key: "formats", label: "Formats", icon: LayoutTemplate },
  { key: "words", label: "Blocked words", icon: Ban },
  { key: "tokens", label: "Tokens", icon: Type },
  { key: "preview", label: "Preview", icon: Eye },
  { key: "doc", label: "design.md", icon: FileText },
];

type TabKey = "identity" | "voice" | "formats" | "words" | "tokens" | "preview" | "doc";

const STATUS: Record<BrandStatus, { tone: StatusTone; label: string }> = {
  ready: { tone: "ok", label: "Ready" },
  building: { tone: "mid", label: "Building" },
  error: { tone: "bad", label: "Failed" },
  empty: { tone: "off", label: "Not built" },
};

const CARD = "rounded-lg border border-line bg-panel";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/** Opens a brand voice, or goes back to all of them. Back in the browser works too. */
function showBrand(property: string | null) {
  const url = new URL(window.location.href);
  url.search = "";
  if (property) url.searchParams.set("brand", property);
  window.history.pushState(null, "", url.pathname + url.search);
}

export function BrandBrainView() {
  const { properties, loading: propertiesLoading } = useProperty();
  const wanted = useSearchParams().get("brand");
  const [summaries, setSummaries] = useState<BrandSummary[] | null>(null);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    try {
      const json = (await fetch("/api/brand/properties").then((r) => r.json())) as {
        properties?: BrandSummary[];
      };
      setSummaries(json.properties ?? []);
    } catch {
      setSummaries([]);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const saved = summaries?.find((s) => s.property === wanted);
  if (wanted && (saved || properties.some((p) => p.siteUrl === wanted)))
    return (
      <BrandDetail
        key={wanted}
        property={wanted}
        name={saved?.name ?? cleanPropertyName(wanted)}
        onBack={() => {
          showBrand(null);
          queueMicrotask(() => void load());
        }}
      />
    );
  // An address can name any site. Wait for both lists before deciding it isn't one of the user's.
  const waiting = summaries === null || (!!wanted && propertiesLoading);
  const built = new Set((summaries ?? []).map((s) => s.property));

  return (
    <>
      <PageTools ask="How well does my content match my brand voice?" />
      <Frame
        title="Brand Voice"
        subtitle="Auto-extract each property's colors, fonts, logo, design tokens & voice — then every AI tool writes on-brand."
        actions={
          <button type="button" aria-expanded={picking} aria-controls="brand-pick" onClick={() => setPicking((v) => !v)} className="rn-btn rn-btn-pri">
            <Plus aria-hidden /> New brand voice
          </button>
        }
      >
        {picking && (
          <section id="brand-pick" aria-label="Pick a property to analyze" className={`${CARD} flex flex-col gap-3 p-4 text-xs`}>
            <h2 className="font-semibold text-ink">Pick a property to analyze</h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-2">
              {properties.map((p) => (
                <li key={p.siteUrl}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicking(false);
                      showBrand(p.siteUrl);
                    }}
                    className="rn-btn rn-btn-lg w-full !justify-between"
                  >
                    <Site site={cleanPropertyName(p.siteUrl)} />
                    {built.has(p.siteUrl) ? <span className="rn-tag border-acc font-normal text-acc-ink">built</span> : <ChevronRight aria-hidden />}
                  </button>
                </li>
              ))}
            </ul>
            {!properties.length && (
              <p className="text-ink2">
                {propertiesLoading ? (
                  "Loading properties…"
                ) : (
                  <>
                    No Search Console properties connected yet.{" "}
                    <Link href="/properties" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
                      Open Properties
                    </Link>
                  </>
                )}
              </p>
            )}
          </section>
        )}

        {waiting || !summaries ? (
          <Loading />
        ) : summaries.length === 0 ? (
          <div className={`${CARD} flex flex-col items-center gap-2.5 px-5 py-14 text-center text-xs text-ink2`}>
            <Palette aria-hidden className="size-7 text-ink3" />
            <p className="max-w-[52ch]">
              No brand voices yet. Click <b className="font-semibold text-ink">New brand voice</b> and pick a property to extract its identity.
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-4">
            {summaries.map((s) => (
              <li key={s.property} className="flex">
                <BrandCard brand={s} />
              </li>
            ))}
          </ul>
        )}
      </Frame>
    </>
  );
}

function Loading() {
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-ink2">
      <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Loading…
    </p>
  );
}

/** A brand at a glance: its logo, typeface and colours on white (in both themes), then what it is. */
function BrandCard({ brand }: { brand: BrandSummary }) {
  const swatch = brand.swatch.slice(0, 5).flatMap((hex) => safeColor(hex) ?? []);
  const status = STATUS[brand.status] ?? STATUS.empty;
  const face = fontStack(brand.font);
  const plain = !swatch.length && !brand.logoUrl && !brand.font;
  return (
    <button
      type="button"
      onClick={() => showBrand(brand.property)}
      className={`flex w-full cursor-pointer flex-col overflow-hidden rounded-lg border border-line bg-panel text-left text-xs hover:border-ink3 ${FOCUS}`}
    >
      {plain ? (
        <span className="flex h-[168px] w-full items-center justify-center border-b border-line bg-sunk">
          <Palette aria-hidden className="size-8 text-ink3" />
        </span>
      ) : (
        <>
          <span className="flex h-[132px] w-full items-center justify-between gap-4 bg-white px-7">
            <BrandPicture
              src={brand.logoUrl}
              alt={`${brand.name} logo`}
              className="max-h-[84px] max-w-[55%] object-contain"
              fallback={<BrandLetter name={brand.name} className="size-[72px] text-3xl" />}
            />
            <span aria-hidden className="text-[72px] leading-none font-bold text-[#111827]" style={{ fontFamily: face }}>
              Aa
            </span>
          </span>
          <span role="img" aria-label={swatch.length ? `Colors: ${swatch.join(", ")}` : "No colors"} className="flex h-9 w-full border-y border-line bg-raise">
            {swatch.map((hex) => (
              <span key={hex} className="flex-1" style={{ backgroundColor: hex }} />
            ))}
          </span>
        </>
      )}
      <span className="flex w-full flex-1 flex-col gap-3 p-4">
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block truncate text-[14px] leading-5 font-semibold text-ink">{brand.name}</span>
            <Site site={cleanPropertyName(brand.property)} size={14} className="text-ink2" />
          </span>
          <StatusMark tone={status.tone} className="shrink-0 text-ink2">
            {status.label}
          </StatusMark>
        </span>
        <span className="line-clamp-2 min-h-10 text-[13px] leading-5 text-ink">{brand.oneLiner || "—"}</span>
        {(brand.tone.length > 0 || brand.font) && (
          <span className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <span className="flex flex-wrap gap-1">
              {brand.tone.slice(0, 3).map((t) => (
                <span key={t} className="rn-tag">
                  {t}
                </span>
              ))}
            </span>
            {brand.font && (
              <span className="truncate text-[13px] text-ink2" style={{ fontFamily: face }}>
                {brand.font}
              </span>
            )}
          </span>
        )}
      </span>
    </button>
  );
}

/** Exported for its test: Clear asks first, says what goes, and can only clear the property that's open. */
export function BrandDetail({ property, name, onBack }: { property: string; name: string; onBack: () => void }) {
  const [brain, setBrain] = useState<BrandBrain | null>(null);
  const [loading, setLoading] = useState(true);
  /** Why it didn't load. Until it has, nothing here may show or change anything (see SAFETY above). */
  const [problem, setProblem] = useState<Problem | null>(null);
  /** Why the last build, switch or download didn't work. */
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [job, setJob] = useState<BrandJob | null>(null);
  /** A build has been asked for and hasn't answered, so a second click can't start (and pay for) another. */
  const starting = useRef(false);
  /** Clear is waiting for the user's yes, or running. */
  const [clearing, setClearing] = useState<"ask" | "busy" | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const site = cleanPropertyName(property);

  const wantedTab = useSearchParams().get("tab");
  const tab = TABS.find((t) => t.key === wantedTab)?.key ?? "identity";
  const setTab = useCallback((next: TabKey) => {
    const url = new URL(window.location.href);
    if (next === "identity") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url.pathname + url.search);
  }, []);

  /** Counts loads, so a slow older answer never replaces a newer one, or an edit made since. */
  const asked = useRef(0);
  const load = useCallback(async () => {
    const turn = ++asked.current;
    setLoading(true);
    const { data, problem: wrong } = await askBrand<{ property?: string; brain: BrandBrain | null }>(
      property,
      `/api/brand?property=${encodeURIComponent(property)}`,
      { cache: "no-store" },
    );
    if (turn !== asked.current) return;
    const why = wrong ?? (isFor(property, data.property) ? null : "failed");
    setProblem(why);
    setBrain(why || !data ? null : data.brain);
    setLoading(false);
  }, [property]);

  useEffect(() => {
    queueMicrotask(() => void load());
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
  }, [load]);

  const building = job?.status === "running";

  const build = async () => {
    if (building || starting.current) return;
    starting.current = true;
    setError(null);
    const { data, problem: wrong } = await askBrand<{ jobId?: string }>(property, "/api/brand/build", postJson({ property }));
    starting.current = false;
    const jobId = data?.jobId;
    if (!jobId) return setError(explain(wrong ?? "failed", site, "built"));
    setJob({ id: jobId, property, status: "running", phase: "Starting", done: 0, total: 4, startedAt: Date.now() });
    if (poll.current) clearInterval(poll.current);
    poll.current = setInterval(async () => {
      const next = (await fetch(`/api/brand/build?jobId=${jobId}`).then((r) => r.json())) as BrandJob;
      setJob(next);
      if (next.status === "done" || next.status === "error") {
        if (poll.current) clearInterval(poll.current);
        if (next.status === "done") queueMicrotask(() => void load());
      }
    }, 2500);
  };

  const clear = async () => {
    setClearing("busy");
    setClearError(null);
    const stop = (why: Problem) => {
      setClearing("ask");
      setClearError(explain(why, site, "cleared"));
    };
    const url = `/api/brand?property=${encodeURIComponent(property)}`;
    // The dialog named this property, so make sure the server still has it: it could have been
    // disconnected since this page opened. The delete itself refuses too, so it can't clear another one.
    const now = await askBrand<{ property?: string }>(property, url, { cache: "no-store" });
    if (now.problem) return stop(now.problem);
    if (!isFor(property, now.data.property)) return stop("failed");
    const cleared = await askBrand(property, url, { method: "DELETE" });
    if (cleared.problem) return stop(cleared.problem);
    setClearing(null);
    setError(null);
    dropDraft("voice", property);
    dropDraft("formats", property);
    queueMicrotask(() => void load());
  };

  /** Returns why it wasn't saved, or null when it was. */
  const patch = useCallback(
    async (update: BrandUpdate): Promise<string | null> => {
      const { data, problem: wrong } = await askBrand<{ brain?: BrandBrain | null }>(property, "/api/brand/update", postJson({ property, ...update }));
      // No brand voice came back: it was cleared, so there was nothing to save to.
      if (!data?.brain) return explain(wrong ?? "failed", site, "saved");
      setBrain(data.brain);
      return null;
    },
    [property, site],
  );
  const apply = async (update: BrandUpdate) => {
    setError(null);
    setError(await patch(update));
  };

  const download = async () => {
    setError(null);
    setDownloading(true);
    const why = await downloadBrand(property);
    setDownloading(false);
    if (why) setError(explain(why, site, "downloaded"));
  };

  const empty = !brain || brain.status === "empty";
  const ready = brain?.status === "ready";
  const status = STATUS[building ? "building" : (brain?.status ?? "empty")] ?? STATUS.empty;

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // From the tab that has the focus, so holding an arrow key down never skips or repeats one.
    const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const at = tabs.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const to =
      e.key === "ArrowRight" ? (at + 1) % TABS.length
      : e.key === "ArrowLeft" ? (at - 1 + TABS.length) % TABS.length
      : e.key === "Home" ? 0
      : e.key === "End" ? TABS.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(TABS[to].key);
    tabs[to]?.focus();
  };

  return (
    <>
      <PageTools ask={problem ? undefined : `Check my latest content against the brand voice of ${brain?.name || name}.`} />
      <Frame
        flush
        title={brain?.name || name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button type="button" onClick={onBack} className={`flex cursor-pointer items-center gap-1 rounded-sm hover:text-ink ${FOCUS}`}>
              <ArrowLeft aria-hidden className="size-3.5" /> All brand voices
            </button>
            <Site site={site} size={14} />
            {!loading && !problem && <StatusMark tone={status.tone}>{status.label}</StatusMark>}
          </span>
        }
        actions={
          // Nothing can be changed until the server has answered for this property.
          loading || problem ? undefined : (
            <>
              {ready && (
                <button type="button" onClick={() => void download()} disabled={downloading} aria-busy={downloading || undefined} className="rn-btn">
                  {downloading ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />} Download .zip
                </button>
              )}
              {brain && brain.status !== "empty" && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => {
                    setClearError(null);
                    setClearing("ask");
                  }}
                  disabled={building}
                  className="rn-btn text-danger"
                >
                  <Trash2 aria-hidden /> Clear
                </button>
              )}
              <button type="button" onClick={() => void build()} disabled={building} aria-busy={building || undefined} className="rn-btn rn-btn-pri">
                {building ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <WandSparkles aria-hidden />}
                {building ? "Building…" : empty ? "Build brand voice" : "Re-extract"}
              </button>
            </>
          )
        }
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-(--tools-room) [&>*]:shrink-0">
          {error && (
            <p role="alert" className="rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs">
              <StatusMark tone="bad" wrap>
                {error}
              </StatusMark>
            </p>
          )}
          {job && (building || job.status === "error") && <JobStatus job={job} />}
          {brain?.status === "error" && !building && brain.oneLiner && (
            <p role="alert" className="rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs">
              <StatusMark tone="bad" wrap>
                {brain.oneLiner}
              </StatusMark>
            </p>
          )}

          {loading ? (
            <Loading />
          ) : problem ? (
            <LoadProblem what="This brand voice" problem={problem} site={site} onRetry={() => void load()} />
          ) : empty ? (
            <div className={`${CARD} flex flex-col items-center gap-2.5 px-5 py-14 text-center text-xs text-ink2`}>
              <WandSparkles aria-hidden className="size-7 text-ink3" />
              <p className="max-w-[56ch]">
                No brand voice for this property yet. Click <b className="font-semibold text-ink">Build brand voice</b> — it screenshots the site,
                extracts colors/fonts/logo, and authors the voice (~40s).
              </p>
            </div>
          ) : brain ? (
            <>
              <section aria-label="Apply across AI tools" className={`${CARD} flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 text-xs`}>
                <h2 className="font-medium text-ink2">Apply across AI tools</h2>
                <Toggle label="Write in brand voice" on={brain.applyVoice} onChange={(v) => void apply({ applyVoice: v })} />
                <Toggle label="Block robotic words" on={brain.applyBanned} onChange={(v) => void apply({ applyBanned: v })} />
              </section>

              <div role="tablist" aria-label="Brand voice" onKeyDown={onTabKey} className="flex gap-0.5 overflow-x-auto border-b border-line [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {TABS.map((t) => {
                  const on = t.key === tab;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      role="tab"
                      id={`brand-tab-${t.key}`}
                      aria-selected={on}
                      aria-controls="brand-panel"
                      tabIndex={on ? 0 : -1}
                      onClick={() => setTab(t.key)}
                      className={`flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-md border-b-2 px-3 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "border-acc font-medium text-acc-ink" : "border-transparent text-ink2 hover:bg-raise hover:text-ink"}`}
                    >
                      <t.icon aria-hidden className="size-3.5 shrink-0" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* Keyed, so each tab opens at its top. It keeps a usable height in a small window, where the area around it scrolls. */}
              <div
                key={tab}
                id="brand-panel"
                role="tabpanel"
                aria-labelledby={`brand-tab-${tab}`}
                tabIndex={0}
                className="min-h-[300px] !shrink grow basis-0 overflow-y-auto rounded-sm focus-visible:outline-2 focus-visible:outline-acc"
              >
                {tab === "identity" && <IdentityTab brain={brain} />}
                {tab === "voice" && <VoiceTab brain={brain} property={property} patch={patch} />}
                {tab === "formats" && <FormatsTab key={property} property={property} />}
                {tab === "words" && <WordsTab brain={brain} property={property} patch={patch} />}
                {tab === "tokens" && <TokensTab brain={brain} />}
                {tab === "preview" && <PreviewTab brain={brain} />}
                {tab === "doc" && <DesignDocTab brain={brain} />}
              </div>
            </>
          ) : null}
        </div>
      </Frame>

      {clearing && brain && (
        <ConfirmDialog
          title={`Clear the brand voice of ${site}?`}
          confirmLabel="Clear"
          busy={clearing === "busy"}
          detail={
            <>
              <p>This permanently removes:</p>
              <ul className="my-1.5 list-disc pl-4">
                {whatClearRemoves(brain).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p>
                {"AI tools stop using it straight away. Your website isn't touched. This can't be undone. Build brand voice can make a new one, but your own changes won't come back."}
              </p>
              {/* The exact property, as a domain and its https:// address can each have their own. */}
              <p className="mt-1.5">
                Property: <b className="break-all">{property}</b>. Other properties&rsquo; brand voices stay as they are.
              </p>
            </>
          }
          onConfirm={() => void clear()}
          onCancel={() => setClearing(null)}
        >
          {clearError && (
            <p role="alert" className="text-xs">
              <StatusMark tone="bad" wrap>
                {clearError}
              </StatusMark>
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

function JobStatus({ job }: { job: BrandJob }) {
  const building = job.status === "running";
  const pct = Math.round((job.done / Math.max(1, job.total)) * 100);
  return (
    <section role="status" aria-label="Build" className={`${CARD} px-4 py-2.5 text-xs`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {building ? (
          <span className="flex items-center gap-1.5 font-semibold text-ink">
            <Loader2 aria-hidden className="size-3.5 animate-spin text-acc-ink motion-reduce:animate-none" /> {job.phase}
          </span>
        ) : (
          <StatusMark tone="bad" className="font-semibold text-ink">
            {job.phase}
          </StatusMark>
        )}
        {job.total > 0 && (
          <span className="text-ink2 tabular-nums">
            {job.done} / {job.total}
          </span>
        )}
        {job.error && <span className="text-danger">{job.error}</span>}
      </div>
      {building && job.total > 0 && (
        <div role="progressbar" aria-label={job.phase} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="mt-2 h-1.5 overflow-hidden rounded-sm bg-line">
          <div className="h-full rounded-r-sm bg-acc transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
        </div>
      )}
    </section>
  );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (next: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className={`flex cursor-pointer items-center gap-2 rounded-sm py-1 text-ink ${FOCUS}`}>
      <span aria-hidden className={`flex h-[18px] w-8 shrink-0 rounded-full p-0.5 transition-colors motion-reduce:transition-none ${on ? "bg-acc" : "bg-line2"}`}>
        <span className={`size-3.5 rounded-full bg-white transition-transform motion-reduce:transition-none ${on ? "translate-x-3.5" : ""}`} />
      </span>
      {label}
    </button>
  );
}
