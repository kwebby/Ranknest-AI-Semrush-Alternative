"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Trash2, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { INPUT_CLASS } from "../primitives";
import { ApiError, storageApi } from "../api";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { Button, Checkbox, ConfirmDialog, Delayed, Empty, Note, Panel, Segmented, Skeleton, formatDateTime, useInSidePanel } from "../ui";
import { JobStatus, startErrorText, type useStorageJob } from "./job";
import { canRebuildSearchIndex } from "@/lib/cleanup/targets";
import {
  STORAGE_AREA_LABELS,
  formatBytes,
  type CleanupFilter,
  type CleanupPreview,
  type CleanupTargetDef,
  type CleanupTargetId,
  type StorageArea,
  type StorageAreaId,
} from "@/lib/backup/types";

/**
 * The cleanup list: every target the server can delete, grouped by the storage area it frees,
 * each with only the filters that apply to it and a preview counted from the real rows.
 *
 * Property scope is the header picker's choice or everything — never a picker of its own
 * (one property picker in the app, and it lives in the header). The server reads the same
 * property cookie the header writes, so "Current property" here means exactly what it
 * means on every other page. The header can change while this page stays open, so each filter
 * carries the siteUrl it was counted for: switching the header recounts (and closes an open
 * confirm), and the server refuses a run whose siteUrl no longer matches the cookie.
 *
 * Groups keep the server's order (CLEANUP_TARGETS), not size: sizes change after every job, and
 * a list that re-sorts by them moves the row the user just used somewhere else.
 *
 * The map's side panel shows this same list for the area picked there.
 */

/** A filter's name. */
const LABEL = "mb-1.5 block text-[11px] leading-4 text-ink2";

type JobCtl = ReturnType<typeof useStorageJob>;
type Age = "any" | "7" | "30" | "90" | "365" | "custom";

const AGE_OPTIONS: { value: Age; label: string }[] = [
  { value: "any", label: "Any age" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "custom", label: "Pick a date…" },
];

/** What the user chose, without a clock in it — `before` is worked out when the request goes. */
interface FilterSpec {
  target: CleanupTargetId;
  tools: string[];
  age: Age;
  customDate: string;
  property?: "current" | "all";
  /** The header's siteUrl (null = none picked) for targets it narrows; part of the preview key. */
  siteUrl?: string | null;
}

function toFilter(spec: FilterSpec): CleanupFilter {
  const f: CleanupFilter = { target: spec.target };
  if (spec.siteUrl !== undefined) f.siteUrl = spec.siteUrl;
  if (spec.tools.length) f.tools = spec.tools;
  if (spec.age === "custom" && spec.customDate) {
    f.before = new Date(`${spec.customDate}T00:00:00`).toISOString();
  } else if (spec.age !== "any" && spec.age !== "custom") {
    f.before = new Date(Date.now() - Number(spec.age) * 86_400_000).toISOString();
  }
  if (spec.property) f.property = spec.property;
  return f;
}

/** File-only targets have nothing in the database to compact afterwards. */
const FILE_ONLY_AREAS: StorageAreaId[] = ["safety_copies", "backups", "temp", "caches", "crawler"];
const compactFor = (def: CleanupTargetDef): "none" | "vacuum" =>
  FILE_ONLY_AREAS.includes(def.area) || def.id === "orphan_files" ? "none" : "vacuum";

/** "Tool history" → "tool history", but "X posts" and "KB chunks" keep their capitals. */
export function lowerFirst(label: string): string {
  return /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
}

/**
 * "Delete 34 carousels?" when the label is a plural noun; "Delete 81 items from Tool history?"
 * when it's a mass noun (history, cache, archive) that can't take a number in front of it.
 */
function deleteTitle(count: number, label: string): string {
  const n = count.toLocaleString();
  if (/s$/i.test(label) && count !== 1) return `Delete ${n} ${lowerFirst(label)}?`;
  return `Delete ${n} ${count === 1 ? "item" : "items"} from ${label}?`;
}

/** The selected property's own icon, beside its name. */
function CurrentPropertyIcon() {
  const { selected } = useProperty();
  return <SiteIcon site={selected?.siteUrl} size={14} />;
}

const cleanName = (siteUrl: string) => siteUrl.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function CleanupPanel({
  targets,
  tools,
  areas,
  area,
  onClearArea,
  job,
  refreshKey,
  loading,
  error,
  onRetry,
}: {
  targets: CleanupTargetDef[] | null;
  tools: { id: string; label: string }[];
  areas: StorageArea[];
  area: StorageAreaId | null;
  onClearArea: () => void;
  job: JobCtl;
  refreshKey: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  // Safety copies have their own panel below; listing them twice would only confuse.
  const listed = useMemo(() => (targets ?? []).filter((t) => t.id !== "safety_copies"), [targets]);
  const shown = area ? listed.filter((t) => t.area === area) : listed;
  // A click on a usage-bar area that holds exactly one target opens it straight away (the page
  // remounts this panel per area, so this is the initial state for that view).
  const [openId, setOpenId] = useState<CleanupTargetId | null>(() => (area && shown.length === 1 ? shown[0].id : null));

  // In the order the areas first appear in the server's list — fixed, whatever their sizes.
  const groups = useMemo(() => {
    const bytes = new Map(areas.map((a) => [a.id, a.bytes]));
    const by = new Map<StorageAreaId, CleanupTargetDef[]>();
    for (const t of shown) by.set(t.area, [...(by.get(t.area) ?? []), t]);
    return [...by.entries()].map(([id, defs]) => ({ id, label: STORAGE_AREA_LABELS[id] ?? id, bytes: bytes.get(id) ?? 0, defs }));
  }, [shown, areas]);

  const selectedArea = area ? areas.find((a) => a.id === area) : undefined;
  // The side panel already names the area, and the map picks another.
  const side = useInSidePanel();

  return (
    <Panel
      title="Clean up"
      description="Pick what to remove. Each preview counts the real items that match, and nothing is deleted until you confirm."
      flush
      action={
        area && !side ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-ink2">Showing</span>
            <span className="font-medium text-ink">{selectedArea?.label ?? STORAGE_AREA_LABELS[area] ?? area}</span>
            <Button variant="quiet" onClick={onClearArea} aria-label="Show every area">
              <X aria-hidden /> Show everything
            </Button>
          </div>
        ) : undefined
      }
    >
      {loading && !targets ? (
        <div className="min-h-[180px] px-4 py-3.5">
          <Delayed>
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          </Delayed>
        </div>
      ) : error && !targets ? (
        <div className="px-4 py-3.5">
          <Note tone="error" action={<Button onClick={onRetry}>Try again</Button>}>
            Couldn&apos;t load what can be cleaned up: {error}
          </Note>
        </div>
      ) : area && shown.length === 0 ? (
        <p className="px-4 py-3.5 text-xs leading-[18px] text-ink">{notReclaimableText(area, selectedArea)}</p>
      ) : listed.length === 0 ? (
        <Empty title="Nothing to clean up" detail="RanknestAI hasn't stored anything that can be removed from here yet." />
      ) : (
        <div className={side ? "border-t border-line" : ""}>
          {groups.map((g, i) => (
            <section key={g.id} aria-label={g.label} className={i ? "border-t border-line" : ""}>
              {!side && (
                <div className="flex items-center justify-between gap-3 bg-sunk px-4 py-[7px] text-xs">
                  <h3 className="font-semibold text-ink">{g.label}</h3>
                  {g.bytes > 0 && <span className="text-[11px] text-ink2">{formatBytes(g.bytes)}</span>}
                </div>
              )}
              <ul className="divide-y divide-line">
                {g.defs.map((def) => (
                  <TargetRow
                    key={def.id}
                    def={def}
                    tools={tools}
                    open={openId === def.id}
                    onToggle={() => setOpenId(openId === def.id ? null : def.id)}
                    job={job}
                    refreshKey={refreshKey}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Panel>
  );
}

function notReclaimableText(id: StorageAreaId, area: StorageArea | undefined): string {
  // The server's label first: "Database set aside by hand" has no entry in STORAGE_AREA_LABELS.
  const name = area?.label ?? STORAGE_AREA_LABELS[id] ?? id;
  const size = area ? ` (${formatBytes(area.bytes)})` : "";
  if (id === "db_overhead") {
    return `${name}${size} is the space the database itself needs, even when it's empty. It isn't reclaimable.`;
  }
  if (area?.note) return `${name}${size}: ${area.note}`;
  return `Nothing in ${name}${size} can be removed from here.`;
}

function TargetRow({
  def,
  tools,
  open,
  onToggle,
  job,
  refreshKey,
}: {
  def: CleanupTargetDef;
  tools: { id: string; label: string }[];
  open: boolean;
  onToggle: () => void;
  job: JobCtl;
  refreshKey: number;
}) {
  const bodyId = useId();
  const side = useInSidePanel();
  const { selected, loading: propertiesLoading } = useProperty();
  const [pickedTools, setPickedTools] = useState<string[]>([]);
  const [age, setAge] = useState<Age>("any");
  const [customDate, setCustomDate] = useState("");
  const [scope, setScope] = useState<"current" | "all">("current");
  const [confirming, setConfirming] = useState(false);
  const [backupFirst, setBackupFirst] = useState(true);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // Stable: ConfirmDialog refocuses Cancel whenever onCancel changes, so an inline arrow would
  // yank focus off the "Back up first" checkbox on every tick.
  const closeConfirm = useCallback(() => setConfirming(false), []);

  // Nothing picked in the header → there is no "current" property to narrow to. While the header
  // is still loading its list, keep the narrower scope rather than flash "All properties".
  const property = def.byProperty ? (selected || propertiesLoading ? scope : "all") : undefined;
  const siteUrl = def.byProperty ? (selected?.siteUrl ?? null) : undefined;
  const spec = useMemo<FilterSpec>(
    () => ({ target: def.id, tools: def.byTool ? pickedTools : [], age: def.byDate ? age : "any", customDate, property, siteUrl }),
    [def.id, def.byTool, def.byDate, pickedTools, age, customDate, property, siteUrl],
  );
  const waitingForDate = spec.age === "custom" && !spec.customDate;
  // Until the header knows its property there is nothing honest to count "current" against.
  const waitingForProperty = !!def.byProperty && propertiesLoading;
  const preview = usePreview(open && !waitingForDate && !waitingForProperty ? spec : null, refreshKey);

  // The header switched to another property: whatever was about to be confirmed was counted for
  // the old one. Close the dialog (adjusting state during render, not in an effect) so the new
  // count has to be looked at and confirmed on its own.
  const [confirmedSite, setConfirmedSite] = useState(siteUrl);
  if (confirmedSite !== siteUrl) {
    setConfirmedSite(siteUrl);
    setConfirming(false);
  }

  const mine = job.job?.origin.kind === "cleanup" && job.job.origin.target === def.id ? job.job : null;
  const statusRef = useRef<HTMLDivElement>(null);
  const justStarted = useRef(false);
  // Bring the progress into view after Delete: with the item list open it would sit off-screen.
  useEffect(() => {
    if (!mine || !justStarted.current) return;
    justStarted.current = false;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    statusRef.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [mine]);
  const count = preview.data?.count ?? 0;
  const label = lowerFirst(def.label);

  const confirm = async () => {
    setStarting(true);
    setStartError(null);
    try {
      justStarted.current = true;
      await job.start({ kind: "cleanup", target: def.id, label }, () =>
        storageApi.run({ filters: [toFilter(spec)], backupFirst, compact: compactFor(def) }),
      );
      setConfirming(false);
    } catch (err) {
      setConfirming(false);
      setStartError(startErrorText(err));
      // Refused because the header moved on in another window: recount, which says so and offers a reload.
      if (err instanceof ApiError && err.code === "property_changed") preview.retry();
    } finally {
      setStarting(false);
    }
  };

  const toolLabel = (id?: string) => (id ? (tools.find((t) => t.id === id)?.label ?? id) : undefined);

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        className="flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-left hover:bg-raise focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-acc"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium text-ink">{def.label}</span>
          <span className="mt-1 block text-[11px] leading-4 text-ink2">{def.consequence}</span>
        </span>
        <ChevronDown
          className={`mt-0.5 size-3.5 shrink-0 text-ink2 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {(open || mine || startError) && (
        <div id={bodyId} className={`mb-3.5 mt-0.5 space-y-3 rounded-lg border border-line bg-sunk ${side ? "mx-2 p-2.5" : "mx-4 p-3"}`}>
          {startError && <Note tone="warn">{startError}</Note>}

          {mine && (
            <div ref={statusRef}>
              <JobStatus
                job={mine}
                state={job.state}
                onDismiss={job.dismiss}
                onRetry={() => {
                  // Fresh count first: the user presses Clean up again on what matches now.
                  job.dismiss();
                  if (!open) onToggle();
                }}
              />
            </div>
          )}

          {open && (
            <>
              {(def.byTool || def.byDate || def.byProperty) && (
                <div className="space-y-3">
                  {def.byTool && tools.length > 0 && (
                    <ToolChips tools={tools} picked={pickedTools} onChange={setPickedTools} />
                  )}
                  {def.byDate && (
                    <AgeFilter age={age} onAge={setAge} customDate={customDate} onCustomDate={setCustomDate} />
                  )}
                  {def.byProperty && (
                    <div>
                      <p className={LABEL}>Property</p>
                      {selected || propertiesLoading ? (
                        <div className="flex">
                          <Segmented
                            label="Which property"
                            value={scope}
                            onChange={setScope}
                            className={side ? "flex-1 flex-col" : ""}
                            options={[
                              {
                                value: "current",
                                label: selected
                                  ? `Current property (${clip(selected.displayName || cleanName(selected.siteUrl), side ? 18 : 26)})`
                                  : "Current property",
                                icon: selected ? CurrentPropertyIcon : undefined,
                              },
                              { value: "all", label: "All properties" },
                            ]}
                          />
                        </div>
                      ) : (
                        <p className="text-xs text-ink2">
                          All properties — no property is picked in the header.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              <PreviewBlock
                preview={preview}
                waitingForDate={waitingForDate}
                toolLabel={toolLabel}
                action={
                  <Button
                    variant="danger"
                    onClick={() => {
                      setStartError(null);
                      setBackupFirst(true);
                      setConfirming(true);
                    }}
                    disabled={!preview.data || preview.stale || count === 0 || job.running || waitingForDate}
                  >
                    <Trash2 aria-hidden /> Clean up…
                  </Button>
                }
              />
            </>
          )}
        </div>
      )}

      {confirming && preview.data && !preview.stale && (
        <ConfirmDialog
          title={deleteTitle(count, def.label)}
          detail={
            <>
              <p>
                {count.toLocaleString()} {count === 1 ? "item" : "items"} · {formatBytes(preview.data.bytes)}. This can&apos;t
                be undone.
              </p>
              <p className="mt-2">{def.consequence}</p>
              {compactFor(def) === "vacuum" && (
                <p className="mt-2">
                  Afterwards RanknestAI tidies the tables it cleaned. Where it removed a tenth of a table or more, the table is
                  rewritten so the space goes back to your disk; smaller amounts are reused for new data.
                  {canRebuildSearchIndex(def.id) &&
                    " If that rewrites the knowledge base or the Brain, their search index is rebuilt too, and RanknestAI pauses — pages and AI chat wait — for up to about 15 seconds while it does."}
                </p>
              )}
            </>
          }
          confirmLabel={deleteTitle(count, def.label).slice(0, -1)}
          busy={starting}
          onConfirm={() => void confirm()}
          onCancel={closeConfirm}
        >
          <Checkbox
            checked={backupFirst}
            onChange={setBackupFirst}
            label="Back up first (recommended)"
            hint="Saves a full backup on this computer before anything is deleted. If the backup fails, nothing is deleted."
          />
        </ConfirmDialog>
      )}
    </li>
  );
}

function ToolChips({
  tools,
  picked,
  onChange,
}: {
  tools: { id: string; label: string }[];
  picked: string[];
  onChange: (v: string[]) => void;
}) {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId}>
      <p id={labelId} className={LABEL}>
        Tools
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={picked.length === 0}
          onClick={() => onChange([])}
          className="rn-chip"
        >
          All tools
        </button>
        {tools.map((t) => {
          const on = picked.includes(t.id);
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? picked.filter((x) => x !== t.id) : [...picked, t.id])}
              className="rn-chip"
            >
              {t.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AgeFilter({
  age,
  onAge,
  customDate,
  onCustomDate,
}: {
  age: Age;
  onAge: (a: Age) => void;
  customDate: string;
  onCustomDate: (d: string) => void;
}) {
  const selectId = useId();
  const dateId = useId();
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-full sm:w-48">
        <label htmlFor={selectId} className={LABEL}>
          Older than
        </label>
        <select id={selectId} value={age} onChange={(e) => onAge(e.target.value as Age)} className={INPUT_CLASS}>
          {AGE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {age === "custom" && (
        <div className="w-full sm:w-48">
          <label htmlFor={dateId} className={LABEL}>
            Last used before
          </label>
          <input
            id={dateId}
            type="date"
            value={customDate}
            onChange={(e) => onCustomDate(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>
      )}
    </div>
  );
}

/* ───────────── preview ───────────── */

interface PreviewState {
  data?: CleanupPreview;
  /** The shown data belongs to an earlier filter; a fresh count is on its way. */
  stale: boolean;
  loading: boolean;
  error?: string;
  /** The server's error code — "property_changed" when the header moved on in another window. */
  errorCode?: string;
  retry: () => void;
}

/**
 * Debounced preview for one filter. Keeps the last answer on screen while the next one loads
 * (dimmed), so ticking a tool doesn't collapse the panel and jump the page.
 */
export function usePreview(spec: FilterSpec | { raw: CleanupFilter } | null, refreshKey: number): PreviewState {
  const key = spec ? `${JSON.stringify(spec)}#${refreshKey}` : null;
  const [nonce, setNonce] = useState(0);
  const [res, setRes] = useState<{ key: string; data?: CleanupPreview; error?: string; code?: string } | null>(null);

  useEffect(() => {
    if (!key) return;
    // Rebuilt from the key, so the effect depends on the filter's value, not its identity.
    const s = JSON.parse(key.slice(0, key.lastIndexOf("#"))) as NonNullable<typeof spec>;
    let alive = true;
    const t = setTimeout(async () => {
      const filter = "raw" in s ? s.raw : toFilter(s);
      try {
        const data = await storageApi.preview(filter);
        if (alive) setRes({ key, data });
      } catch (err) {
        if (alive) {
          setRes({ key, error: (err as ApiError | Error).message || "The preview failed.", code: (err as Partial<ApiError>).code });
        }
      }
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [key, nonce]);

  const fresh = !!res && res.key === key;
  return {
    data: res?.data,
    stale: !fresh,
    loading: !!key && !fresh,
    error: fresh ? res?.error : undefined,
    errorCode: fresh ? res?.code : undefined,
    retry: () => setNonce((n) => n + 1),
  };
}

function PreviewBlock({
  preview,
  waitingForDate,
  toolLabel,
  action,
}: {
  preview: PreviewState;
  waitingForDate: boolean;
  toolLabel: (id?: string) => string | undefined;
  action: React.ReactNode;
}) {
  const [showItems, setShowItems] = useState(false);
  const listId = useId();
  const d = preview.data;

  if (waitingForDate) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink2">Pick a date to see what would be removed.</p>
        {action}
      </div>
    );
  }
  if (preview.error) {
    // The header was switched in another window: this page's header is out of date, and counting
    // again would only be refused again. A reload makes the header follow.
    if (preview.errorCode === "property_changed") {
      return (
        <Note
          tone="warn"
          action={
            <Button onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        >
          {preview.error}
        </Note>
      );
    }
    return (
      <Note
        tone="error"
        action={
          <Button onClick={preview.retry}>
            Try again
          </Button>
        }
      >
        Couldn&apos;t count what matches: {preview.error}
      </Note>
    );
  }
  if (!d) {
    return (
      <div className="min-h-[44px]">
        <Delayed>
          <Skeleton className="h-10 w-full" />
        </Delayed>
      </div>
    );
  }

  return (
    <div className={preview.stale ? "opacity-60 transition-opacity motion-reduce:transition-none" : ""}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink" aria-live="polite" aria-busy={preview.loading || undefined}>
          {d.count === 0 ? (
            "Nothing matches these filters."
          ) : (
            <>
              <strong className="font-semibold">{d.count.toLocaleString()}</strong> {d.count === 1 ? "item" : "items"} ·{" "}
              <strong className="font-semibold">{formatBytes(d.bytes)}</strong>
            </>
          )}
        </p>
        {action}
      </div>
      {d.notes?.map((n) => (
        <p key={n} className="mt-1 text-[11px] leading-4 text-ink2">
          {n}
        </p>
      ))}
      {d.sample.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowItems((s) => !s)}
            aria-expanded={showItems}
            aria-controls={listId}
            className="rn-btn rn-btn-quiet rn-btn-sm -ml-2.5"
          >
            <ChevronDown className={`transition-transform motion-reduce:transition-none ${showItems ? "rotate-180" : ""}`} aria-hidden />
            {showItems ? "Hide the items" : d.count > d.sample.length ? `Show the newest ${d.sample.length}` : "Show the items"}
          </button>
          {showItems && (
            <ul id={listId} className="mt-2 max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-panel">
              {d.sample.map((item) => {
                const meta = [
                  toolLabel(item.tool),
                  item.date ? formatDateTime(item.date) : undefined,
                  item.bytes != null ? formatBytes(item.bytes) : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                    {/* Some items are named by AI (notes it was asked to remember), so only icons the app has. */}
                    <span className="min-w-0 flex-1 basis-40 truncate text-xs font-medium text-ink" title={item.label}>
                      <SiteText untrusted>{item.label}</SiteText>
                    </span>
                    {meta && <span className="text-[11px] text-ink2">{meta}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
