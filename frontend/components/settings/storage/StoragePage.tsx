"use client";

import { useCallback, useEffect, useState } from "react";
import { LayoutDashboard, List, RotateCw, X } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { StatusMark } from "@/components/v2/StatusMark";
import { DataStorageCard } from "../DataStorageCard";
import { storageApi } from "../api";
import { SettingsPage, usePanelBeside } from "../SettingsPage";
import { Button, CARD_WIDTH, Delayed, Empty, Note, Panel, QuotaMeter, SidePanels, Skeleton, UsageBar, formatRelative } from "../ui";
import { useView } from "../useView";
import { AreaMap, CAN_CLEAR } from "./AreaMap";
import { CleanupPanel } from "./CleanupPanel";
import { CompactPanel, CrawlerPanel } from "./MaintenancePanels";
import { SafetyCopiesPanel } from "./SafetyCopiesPanel";
import { useStorageJob } from "./job";
import { SET_ASIDE_AREA_ID } from "@/lib/cleanup/targets";
import {
  formatBytes,
  type CleanupTargetDef,
  type StorageArea,
  type StorageAreaId,
  type StorageSummary,
} from "@/lib/backup/types";

/**
 * Settings → Storage & cleanup.
 *
 * Reading order: how much RanknestAI takes on this computer and how much disk is left, what
 * that space is made of, then the things that give it back — cleanup, compaction, old safety
 * copies and the crawler install. Clicking an area in the usage bar narrows the cleanup list
 * to that area, so "what's big" leads straight to "what can I remove". The list keeps one fixed
 * order (sizes change after every job; a list that re-sorts by them moves the row just used).
 *
 * The map view draws the same areas to scale, with the picked one's cleanup in the side panel. It
 * uses the same panels and the same one job as the list, so nothing is asked or deleted differently.
 *
 * Sizes come from GET /api/storage (cached 60 s server-side; Rescan forces a fresh walk). Every
 * cleanup, compact and safety-copy delete runs as one server job at a time, and when it stops
 * the sizes and previews refresh on their own.
 */

/** Disk bars turn amber / red only when the disk is actually running out, not at 80% like a plan quota. */
const DISK_WARN = 90;
const DISK_DANGER = 97;

const VIEWS = [
  { value: "list", label: "List", icon: List },
  { value: "map", label: "Map", icon: LayoutDashboard },
] as const;

const SECTIONS = [
  { id: "storage-computer", label: "This computer" },
  { id: "storage-usage", label: "What's using space" },
  { id: "storage-cleanup", label: "Clean up" },
  { id: "storage-compact", label: "Reclaim disk space" },
  { id: "storage-safety", label: "Safety copies" },
];

export function StoragePage() {
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [targets, setTargets] = useState<{ targets: CleanupTargetDef[]; tools: { id: string; label: string }[] } | null>(null);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [targetsLoading, setTargetsLoading] = useState(true);
  const [area, setArea] = useState<StorageAreaId | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [view, setView] = useView(["list", "map"] as const);
  /** The area picked in the map. Null until one is, which shows the biggest one that can be cleared. */
  const [mapArea, setMapArea] = useState<StorageAreaId | null>(null);
  const beside = usePanelBeside();

  const loadSummary = useCallback(async (refresh: boolean) => {
    setScanning(true);
    setSummaryError(null);
    try {
      setSummary(await storageApi.summary(refresh));
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : "The scan failed.");
    } finally {
      setScanning(false);
    }
  }, []);

  const loadTargets = useCallback(async () => {
    setTargetsLoading(true);
    setTargetsError(null);
    try {
      setTargets(await storageApi.targets());
    } catch (err) {
      setTargetsError(err instanceof Error ? err.message : "The list failed to load.");
    } finally {
      setTargetsLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadSummary(false);
      void loadTargets();
    });
  }, [loadSummary, loadTargets]);

  // A job stopped: sizes changed, previews may be stale, the safety-copy list may be shorter.
  const onJobFinished = useCallback(() => {
    setRefreshKey((k) => k + 1);
    void loadSummary(true);
  }, [loadSummary]);
  const job = useStorageJob(onJobFinished);
  // Removed or installed: the crawler area's size changed.
  const onCrawlerChanged = useCallback(() => void loadSummary(true), [loadSummary]);

  const areas = summary?.areas ?? [];
  const areaBytes = (id: StorageAreaId) => areas.find((a) => a.id === id)?.bytes ?? 0;
  const safetyDef = targets?.targets.find((t) => t.id === "safety_copies");

  const pickArea = (id: string) => {
    const next = id === area ? null : (id as StorageAreaId);
    // Safety copies and the crawler have panels of their own further down.
    const own = next === "safety_copies" ? "storage-safety" : next === "crawler" ? "storage-crawler" : null;
    const target = own && document.getElementById(own)?.firstElementChild ? own : "storage-cleanup";
    setArea(own && target === own ? null : next);
    // After React has re-rendered the list (it changes height), and only when the section's top
    // isn't already on screen — the bar stays put for the next click otherwise.
    setTimeout(() => {
      const el = document.getElementById(target);
      if (!el || el.getBoundingClientRect().top < window.innerHeight - 120) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    }, 0);
  };

  const notReclaimable = areas.filter((a) => a.reclaimable === "no" && a.bytes > 0);

  const used = areas.filter((a) => a.bytes > 0);
  const map = view === "map" && used.length > 0;
  const clearable = used.filter((a) => a.reclaimable !== "no").sort((a, b) => b.bytes - a.bytes);
  // An area stays picked after its cleanup emptied it, so the result stays on screen.
  const picked = areas.find((a) => a.id === mapArea) ?? (beside ? (clearable[0] ?? used[0] ?? null) : null);
  const origin = job.job?.origin;
  const jobArea =
    origin?.kind === "safety"
      ? "safety_copies"
      : origin?.kind === "cleanup"
        ? (targets?.targets.find((t) => t.id === origin.target)?.area ?? null)
        : null;

  const rescan = (
    <Button busy={scanning && !!summary} disabled={scanning} onClick={() => void loadSummary(true)}>
      {!(scanning && summary) && <RotateCw aria-hidden />} Rescan
    </Button>
  );
  const staleNote = summaryError && summary && (
    <Note tone="warn" className={CARD_WIDTH}>
      The rescan failed ({summaryError}); these are the last sizes measured.
    </Note>
  );
  const cleanup = (only: StorageAreaId | null) => (
    <CleanupPanel
      // Remounts for another area, and once the list has loaded: an area with a single thing to clean up opens it.
      key={`${only ?? "all"}:${targets ? "ready" : "loading"}`}
      targets={targets?.targets ?? null}
      tools={targets?.tools ?? []}
      areas={areas}
      area={only}
      onClearArea={() => setArea(null)}
      job={job}
      refreshKey={refreshKey}
      loading={targetsLoading}
      error={targetsError}
      onRetry={() => void loadTargets()}
    />
  );

  return (
    <>
      <SettingsPage
        title="Storage & cleanup"
        description="See what RanknestAI keeps on this computer and clear out what you no longer need."
        meta={summary ? `Scanned ${formatRelative(summary.scannedAt)}` : undefined}
        action={map ? rescan : undefined}
        sections={map ? undefined : safetyDef ? SECTIONS : SECTIONS.slice(0, 4)}
        flush={map}
        inspector={
          map && picked ? (
            <AreaDetails area={picked} blocked={job.running && jobArea !== picked.id} onClose={beside ? undefined : () => setMapArea(null)}>
              {picked.id === "safety_copies" && safetyDef ? (
                <SafetyCopiesPanel def={safetyDef} job={job} refreshKey={refreshKey} />
              ) : picked.id === "crawler" ? (
                <CrawlerPanel bytes={picked.bytes} onChanged={onCrawlerChanged} />
              ) : (
                cleanup(picked.id)
              )}
            </AreaDetails>
          ) : null
        }
        inspectorLabel="Clean up the selected area"
      >
        {map && summary ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-(--tools-room) [overflow-wrap:anywhere]">
            {staleNote}
            <AreaMap areas={used} totalBytes={summary.totalBytes} selected={picked?.id ?? null} onSelect={setMapArea} />
          </div>
        ) : (
          <>
            {/* ───── this computer ───── */}
            <Panel
              id="storage-computer"
              title="This computer"
              description={summary ? `Scanned ${formatRelative(summary.scannedAt)}` : "How much space RanknestAI's data folder takes."}
              action={rescan}
              className={SCROLL}
            >
              {summaryError && !summary ? (
                <Note tone="error" action={<Button onClick={() => void loadSummary(true)}>Try again</Button>}>
                  Couldn&apos;t measure the data folder: {summaryError}
                </Note>
              ) : !summary ? (
                <div className="min-h-[76px]">
                  <Delayed>
                    <div className="grid gap-5 sm:grid-cols-2">
                      <Skeleton className="h-16 w-full" />
                      <Skeleton className="h-16 w-full" />
                    </div>
                  </Delayed>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {staleNote}
                  <div className="grid items-start gap-x-8 gap-y-3 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
                    <div className="min-w-0">
                      <p className="text-[11px] text-ink2">RanknestAI data</p>
                      <p className="mt-0.5 text-xl font-semibold leading-[26px] text-ink">{formatBytes(summary.totalBytes)}</p>
                    </div>
                    <DiskMeter disk={summary.disk} />
                  </div>
                </div>
              )}
            </Panel>
            <DataStorageCard dir={summary?.dataDir} />

            {/* ───── what's using space ───── */}
            <Panel
              id="storage-usage"
              title="What's using space"
              description="Click an area to see what you can clear from it."
              className={SCROLL}
            >
              {!summary ? (
                summaryError ? (
                  <p className="text-xs text-ink2">Shown once the data folder has been measured.</p>
                ) : (
                  <div className="min-h-[120px]">
                    <Delayed>
                      <Skeleton className="h-4 w-full" />
                      <div className="mt-3 flex flex-wrap gap-3">
                        {[0, 1, 2, 3].map((i) => (
                          <Skeleton key={i} className="h-3 w-24" />
                        ))}
                      </div>
                    </Delayed>
                  </div>
                )
              ) : areas.every((a) => a.bytes <= 0) ? (
                <Empty title="Nothing stored yet" detail="Run an audit or add to the knowledge base and it will show up here." />
              ) : (
                <>
                  <UsageBar
                    label={`RanknestAI data by area, ${formatBytes(summary.totalBytes)} in total`}
                    segments={areas.map((a) => ({ id: a.id, label: a.label, bytes: a.bytes }))}
                    capacity={summary.totalBytes}
                    format={formatBytes}
                    selected={area}
                    onSelect={pickArea}
                  />
                  {notReclaimable.length > 0 && (
                    <p className="mt-3 text-[11px] leading-[18px] text-ink2">
                      Not reclaimable:{" "}
                      {notReclaimable.map((a, i) => (
                        <span key={a.id}>
                          {i > 0 && ", "}
                          <strong className="font-medium text-ink">{a.label}</strong> ({formatBytes(a.bytes)})
                        </span>
                      ))}
                      .
                      {notReclaimable.some((a) => a.id === "db_overhead") &&
                        " The database engine is the space the database needs even when it's empty."}
                      {notReclaimable.some((a) => a.id === SET_ASIDE_AREA_ID) &&
                        " A database set aside by hand may hold the only copy of older data, so only you can delete it, from your data folder."}
                    </p>
                  )}
                </>
              )}
            </Panel>

            {/* ───── cleanup ───── */}
            <div id="storage-cleanup" className={SCROLL}>
              {cleanup(area)}
            </div>

            <CompactPanel job={job} freeBytes={summary?.disk?.freeBytes ?? null} />

            {safetyDef && (
              <div id="storage-safety" className={SCROLL}>
                <SafetyCopiesPanel def={safetyDef} job={job} refreshKey={refreshKey} />
              </div>
            )}

            <div id="storage-crawler" className={`${SCROLL} empty:hidden`}>
              {summary && <CrawlerPanel bytes={areaBytes("crawler")} onChanged={onCrawlerChanged} />}
            </div>
          </>
        )}
      </SettingsPage>
      <PageTools views={used.length > 0 ? [...VIEWS] : undefined} view={view} onView={setView} />
    </>
  );
}

/** Where a jump to a section stops: 12 px under the page's heading (its scroller keeps 56 px clear for table headers). */
const SCROLL = "scroll-mt-[-44px] [overflow-wrap:anywhere]";

/** The map's side panel: the picked area, what cleanup can do for it, then the panel that does it. */
function AreaDetails({
  area,
  blocked,
  onClose,
  children,
}: {
  area: StorageArea;
  /**
   * A job another area (or the list) started is running. Its progress shows with the panel that
   * started it, so from here, say why the buttons are off.
   */
  blocked: boolean;
  onClose?: () => void;
  children: React.ReactNode;
}) {
  const can = CAN_CLEAR[area.reclaimable];
  return (
    <div className="[overflow-wrap:anywhere]">
      <div className="flex items-start gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1" aria-live="polite">
          <p className="text-[11px] text-ink3">Clean up</p>
          <h2 className="mt-0.5 text-[13px] font-semibold leading-5 text-ink">{area.label}</h2>
        </div>
        {onClose && (
          <Button variant="quiet" size="sm" className="rn-btn-icon" aria-label="Close details" title="Close details" onClick={onClose}>
            <X aria-hidden />
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-2 border-b border-line px-4 py-3 text-xs">
        <dl className="flex flex-col gap-2">
          {[
            ["Size", formatBytes(area.bytes)],
            ["Cleanup", can.word],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
              <dt className="text-ink2">{k}</dt>
              <dd className="text-right text-ink">{v}</dd>
            </div>
          ))}
        </dl>
        {area.note && area.reclaimable !== "no" && <p className="text-[11px] leading-4 text-ink2">{area.note}</p>}
        {blocked && (
          <p role="status" className="text-ink">
            <StatusMark tone="mid" wrap>
              A backup, restore or cleanup is already running. Wait for it to finish, then try again.
            </StatusMark>
          </p>
        )}
      </div>
      <SidePanels>{children}</SidePanels>
    </div>
  );
}

/** Free space on the volume the data folder lives on. Colour changes only near a full disk, and says so in words. */
function DiskMeter({ disk }: { disk: StorageSummary["disk"] }) {
  if (!disk || disk.totalBytes <= 0) {
    return (
      <div className="min-w-0">
        <p className="text-[11px] text-ink2">Disk space</p>
        <p className="mt-0.5 text-xs text-ink2">Couldn&apos;t read the free space on this disk.</p>
      </div>
    );
  }
  const used = Math.max(0, disk.totalBytes - disk.freeBytes);
  const pct = (used / disk.totalBytes) * 100;
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-ink2">Disk space</p>
      <p className="mb-1.5 mt-0.5 text-xl font-semibold leading-[26px] text-ink">{formatBytes(disk.freeBytes)} free</p>
      <QuotaMeter
        label="Used on this disk"
        used={used}
        limit={disk.totalBytes}
        format={formatBytes}
        warnAt={DISK_WARN}
        dangerAt={DISK_DANGER}
        quiet
      />
      {pct >= DISK_WARN && (
        <p className="mt-1.5 text-xs text-ink">
          <StatusMark tone={pct >= DISK_DANGER ? "bad" : "mid"} wrap>
            {pct >= DISK_DANGER ? "This disk is almost full." : "This disk is getting full."} Backups and Reclaim disk space need
            room to work.
          </StatusMark>
        </p>
      )}
    </div>
  );
}
