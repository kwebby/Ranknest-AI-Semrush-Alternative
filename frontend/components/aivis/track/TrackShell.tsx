"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AtSign,
  CircleStop,
  FileText,
  Grid3x3,
  LayoutDashboard,
  ListPlus,
  LoaderCircle,
  Play,
  Plus,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { InspectorHead, InspectorSection, useWide } from "@/components/reports/kit";
import { SiteInput } from "@/components/settings/primitives";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Frame } from "@/components/v2/Frame";
import { Site, SiteIcon } from "@/components/v2/SiteIcon";
import { usd } from "@/lib/dataforseo/prices";
import { PLATFORM_LABEL, type VisPlatform } from "@/lib/geo/visibility/types";
import { trackFetch, type Track } from "./useTrack";
import { Empty, btnPrimary, fmt, plural } from "./ui";

/**
 * GEO → AI Visibility: one tab per area, the analysis target,
 * and the run in progress.
 *
 * The sidebar's property picker is the only property selector: the shell shows which site the
 * report is for and lets the user look at a COMPETITOR's keywords inside the same Brain (a typed
 * domain, kept in `?target=` so the view can be linked) — never another property.
 */
export const SECTIONS: { key: string; label: string; icon: LucideIcon; hint: string }[] = [
  { key: "", label: "Overview", icon: LayoutDashboard, hint: "Where you are cited, per platform, and the trend" },
  { key: "mentions", label: "Mentions", icon: AtSign, hint: "Every prompt where AI cites or names you, with its answer" },
  { key: "keywords", label: "Keywords", icon: ListPlus, hint: "The keywords to check, the price, and the run" },
  { key: "results", label: "Results", icon: Grid3x3, hint: "Every keyword on every platform" },
  { key: "competitors", label: "Competitors", icon: Users, hint: "Share of citations and the gap list" },
  { key: "pages", label: "Your pages", icon: FileText, hint: "Your pages AI cites" },
];

const BASE = "/geo/ai-visibility";

/** What AI Visibility is: under the title on the Overview, and at the end of every details panel. */
const ABOUT =
  "Where AI mentions you, and each of your keywords asked on Google AI Mode, AI Overviews, ChatGPT and Gemini: where you are cited, where a competitor is cited instead, and how that changes on each re-check.";

/** The domain in what was typed ("https://www.rival.com/x" → "rival.com"). */
const domainOf = (typed: string) => typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
const COMPLETE = /^[a-z0-9.-]+\.[a-z]{2,}$/;

export function TrackShell({
  track,
  subtitle,
  aside,
  inspector,
  inspectorLabel,
  children,
}: {
  track: Track;
  /** Under the title, instead of the section's one-line description. */
  subtitle?: string;
  /** Buttons on the right of the first row. */
  aside?: ReactNode;
  /** The details panel. It ends with what AI Visibility is. */
  inspector?: ReactNode;
  inspectorLabel?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const current = pathname === BASE ? "" : (pathname.replace(`${BASE}/`, "").split("/")[0] ?? "");
  const hint = SECTIONS.find((s) => s.key === current)?.hint;

  // In a narrow window the details open below and cover half of the page. Keep what was picked in view.
  const covers = !useWide() && !!inspector;
  useEffect(() => {
    const picked = covers ? (document.activeElement as HTMLElement | null) : null;
    const main = picked?.closest<HTMLElement>("[data-frame-main]");
    if (!picked || !main) return;
    const at = picked.getBoundingClientRect();
    const view = main.getBoundingClientRect();
    // 48: a table's sticky header. 80: the floating toolbar.
    if (at.top < view.top + 48 || at.bottom > view.bottom - 80) main.scrollTop += at.top - view.top - 56;
  }, [covers]);

  return (
    <Frame
      title="AI Visibility"
      subtitle={<p className="max-w-[110ch]">{subtitle ?? (current === "" ? ABOUT : hint)}</p>}
      tabs={
        <nav aria-label="AI Visibility sections" className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {SECTIONS.map((s) => {
            const active = current === s.key;
            const Icon = s.icon;
            return (
              <Link
                key={s.key || "overview"}
                href={track.href(s.key ? `${BASE}/${s.key}` : BASE)}
                aria-current={active ? "page" : undefined}
                title={s.hint}
                className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-[7px] text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${active ? "bg-line font-medium text-ink" : "text-ink2 hover:text-ink"}`}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                {s.label}
              </Link>
            );
          })}
        </nav>
      }
      inspector={
        inspector ? (
          <>
            {inspector}
            <InspectorSection title="About AI Visibility">
              <p className="leading-[18px] text-ink2">{ABOUT}</p>
            </InspectorSection>
          </>
        ) : null
      }
      inspectorLabel={inspectorLabel}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Targets track={track} />
        {aside && <div className="ml-auto flex flex-wrap items-center gap-2">{aside}</div>}
      </div>
      {current !== "mentions" && <RunBanner track={track} />}
      {children}
    </Frame>
  );
}

/** The analysis target: your site (the sidebar's property) or a competitor inside its Brain. */
function Targets({ track }: { track: Track }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data } = track;
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState("");

  const go = (target: string) => {
    const path = pathname.startsWith(BASE) ? pathname : BASE;
    router.push(target ? `${path}?target=${encodeURIComponent(target)}` : path);
  };
  const cancel = () => {
    setAdding(false);
    setTyped("");
  };

  const competitors = (data?.sets ?? []).filter((s) => !s.own);
  const listed = competitors.some((c) => c.target === track.target);

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Whose keywords to look at">
      <button type="button" onClick={() => go("")} aria-pressed={!track.target} className="rn-chip max-w-full">
        {data?.ownTarget && <SiteIcon site={data.ownTarget} />}
        <span className="truncate">Your site{data ? `, ${data.ownTarget || "no property selected"}` : ""}</span>
      </button>
      {competitors.map((c) => (
        <button key={c.id} type="button" onClick={() => go(c.target)} aria-pressed={track.target === c.target} title={`${c.target}: ${plural(c.count, "keyword")} saved`} className="rn-chip max-w-full">
          <SiteIcon site={c.target} />
          <span className="truncate">{c.target}</span>
          <span className="tabular-nums">({fmt(c.count)})</span>
        </button>
      ))}
      {track.target && !listed && (
        <span className="inline-flex h-7 max-w-full items-center rounded-md border border-acc bg-tint px-2.5 text-xs text-ink">
          <Site site={track.target} />
        </span>
      )}
      {adding ? (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const domain = domainOf(typed);
            if (!COMPLETE.test(domain)) return;
            cancel();
            go(domain);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") cancel();
          }}
        >
          <label htmlFor="aivis-competitor" className="text-[11px] text-ink2">
            Competitor domain
          </label>
          <SiteInput id="aivis-competitor" autoFocus value={typed} ready={COMPLETE.test(domainOf(typed))} onChange={(e) => setTyped(e.target.value)} placeholder="competitor.com" className="w-44" />
          <button type="submit" className="rn-btn rn-btn-pri">
            Open
          </button>
          <button type="button" aria-label="Cancel" title="Cancel" onClick={cancel} className="rn-btn rn-btn-quiet rn-btn-icon">
            <X aria-hidden />
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="rn-chip border-dashed">
          <Plus aria-hidden /> Competitor
        </button>
      )}
    </div>
  );
}

/** The details panel's heading when nothing is picked: whose keywords these are. */
export function SiteHead({ track }: { track: Track }) {
  const { data } = track;
  return (
    <InspectorHead kind={!data || data.own || !data.target ? "Your site" : "Competitor"} site={data?.target || undefined}>
      {data ? data.target || "No property selected" : "Loading…"}
    </InspectorHead>
  );
}

/** What a results page shows before anything has been checked: loading, a problem, or what to do. */
export function NothingChecked({ track, icon, children }: { track: Track; icon: ReactNode; children: ReactNode }) {
  if (track.loading && !track.data)
    return (
      <p className="flex items-center justify-center gap-2 py-16 text-xs text-ink2" role="status">
        <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" /> Loading…
      </p>
    );
  if (track.error && !track.data)
    return (
      <Empty icon={icon} title="AI Visibility could not load">
        {track.error}
      </Empty>
    );
  return (
    <Empty icon={icon} title="Nothing checked yet">
      <p>{children}</p>
      <Link href={track.href(`${BASE}/keywords`)} className={`${btnPrimary} mt-4`}>
        Choose keywords
      </Link>
    </Empty>
  );
}

/** The run in progress (or paused, or just stopped): progress, cost so far, Stop and Continue. */
export function RunBanner({ track }: { track: Track }) {
  const run = track.data?.latest;
  const [confirm, setConfirm] = useState<"stop" | "continue" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!run || !["posting", "running", "stopping", "paused"].includes(run.status)) return null;
  const share = run.total ? Math.round((run.done / run.total) * 100) : 0;
  const pending = (run.counts?.pending ?? 0) + (run.counts?.unconfirmed ?? 0);
  // What Continue would send, priced by the server at the run's own prices (the card's number is
  // the one the server checks before sending anything).
  const remaining = run.remaining?.total ?? 0;

  const act = async (action: "stop" | "continue") => {
    setBusy(true);
    setError(null);
    try {
      await trackFetch(`/api/geo/ai-visibility/track/runs/${run.id}?${track.qs()}`, {
        method: "POST",
        body: JSON.stringify(action === "continue" ? { action, approvedRemaining: remaining } : { action }),
      });
      setConfirm(null);
      await track.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Run in progress" className="flex flex-col gap-2.5 rounded-lg border border-acc bg-panel px-4 py-3 text-xs">
      <div className="flex flex-wrap items-start gap-3">
        {run.status === "paused" ? <Play aria-hidden className="mt-0.5 size-3.5 text-acc-ink" /> : <LoaderCircle aria-hidden className="mt-0.5 size-3.5 text-acc-ink motion-safe:animate-spin" />}
        <div className="min-w-[min(100%,16rem)] flex-1 [overflow-wrap:anywhere]" role="status" aria-live="polite">
          <p className="font-semibold text-ink">
            {run.status === "paused"
              ? `Paused — ${run.counts?.unconfirmed ? `${plural(pending, "check")} left to send` : `${fmt(pending)} checks not sent yet`}`
              : run.status === "stopping"
                ? `Stopped — collecting the checks already paid for (free)`
                : `${fmt(run.done)} of ${fmt(run.total)} checks back`}
          </p>
          <p className="mt-0.5 leading-[18px] text-ink2">
            {run.status === "posting" && run.phase?.startsWith("Sending") ? `${run.phase} · ` : ""}
            {run.queue === "priority" ? "Priority queue (≤ 5 min per check)" : "Standard queue (≤ 45 min per check)"} · DataForSEO&apos;s reported cost so far {usd(run.cost)} of {usd(run.estimate)} approved.
            {run.status !== "paused" && " You can close this window: the run keeps going and resumes after a restart."}
          </p>
          {run.error && <p className="mt-1 font-medium text-danger">{run.error}</p>}
          {error && <p className="mt-1 font-medium text-danger">{error}</p>}
        </div>
        {run.status === "paused" ? (
          <button type="button" onClick={() => setConfirm("continue")} className="rn-btn rn-btn-pri">
            <Play aria-hidden /> Continue
          </button>
        ) : run.status !== "stopping" ? (
          <button type="button" onClick={() => setConfirm("stop")} className="rn-btn">
            <CircleStop aria-hidden /> Stop
          </button>
        ) : null}
      </div>
      <div className="h-1.5 overflow-hidden rounded-sm bg-line" aria-hidden>
        <div className="h-full rounded-r-sm bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${share}%` }} />
      </div>
      {confirm === "stop" && (
        <ConfirmDialog
          title="Stop this run?"
          detail={`Nothing more is sent, so nothing more is charged. The ${fmt((run.counts?.posted ?? 0) + (run.counts?.posting ?? 0))} checks already sent (and paid for) are still collected, free, and the report keeps what came back.`}
          confirmLabel="Stop the run"
          tone="danger"
          busy={busy}
          onConfirm={() => void act("stop")}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm === "continue" && (
        <ConfirmDialog
          title={run.counts?.unconfirmed ? `Send the ${plural(pending, "check")} left, which may charge for some twice?` : `Send the ${fmt(pending)} checks not sent yet?`}
          detail={`${fmt(pending)} checks${run.remaining?.byPlatform ? ` (${Object.entries(run.remaining.byPlatform).map(([p, n]) => `${PLATFORM_LABEL[p as VisPlatform]} ${fmt(n as number)}`).join(", ")})` : ""}, ${run.remaining && run.platforms.some((p) => p === "claude" || p === "perplexity") ? "up to " : ""}${usd(remaining)}. DataForSEO has reported ${usd(run.cost)} for this run so far; it charges as each check is sent.${run.counts?.unconfirmed ? ` ${fmt(run.counts.unconfirmed)} of them may already have been charged and may still be running, because the app closed or a reply was lost. Continue looks for the queued ones once more (free). Any it doesn't find, and any Claude or Perplexity ones, are sent again, which may charge for them twice.` : ""}`}
          confirmLabel={`Send them · ${usd(remaining)}`}
          tone="primary"
          busy={busy}
          onConfirm={() => void act("continue")}
          onCancel={() => setConfirm(null)}
        />
      )}
    </section>
  );
}
