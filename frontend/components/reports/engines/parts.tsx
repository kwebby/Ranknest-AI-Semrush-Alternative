"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, Info, KeyRound } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { EngineMark, EngineSplit } from "@/components/data/EngineMark";
import type { EngineSeries } from "@/components/charts/engines";
import type { Column } from "@/components/ui/DataTable";
import { oneDecimal } from "@/lib/bing/core";
import type { BingState } from "@/lib/bing/types";
import type { Problem } from "@/lib/gsc/ask";
import { formatNumber } from "@/lib/gsc/core";
import { ENGINE_COLOR, type Engine } from "@/lib/search/engine";
import { pageKey, queryKey, queryPageKey } from "@/lib/search/keys";
import type { BingSide, EnginePart, EngineSplit as Split, ReportSplit, SearchNote } from "@/lib/search/types";
import { InspectorSection, type TipAbout, type TipRow } from "../kit";

/**
 * What every search report shares in Bing and Both: the engines as chart series, Bing's
 * states in words with the steps to fix them, the one-line note on how Bing's data differs, each row's
 * Google and Bing parts (table columns, tooltip rows, the inspector) and the CSV columns that carry them.
 * Engines are always named with their logo and their word, never colour alone.
 */

/* ── series ──────────────────────────────────────────────────────────────── */

export const GOOGLE_SERIES: EngineSeries = { key: "google", label: "Google", color: ENGINE_COLOR.google, icon: <BrandIcon name="google" size={14} showTitle={false} /> };
export const BING_SERIES: EngineSeries = { key: "bing", label: "Bing", color: ENGINE_COLOR.bing, icon: <BrandIcon name="bing" size={14} showTitle={false} /> };
export const ENGINE_SERIES = [GOOGLE_SERIES, BING_SERIES] as const;

/* ── Bing's states ───────────────────────────────────────────────────────── */

type Problemed = Exclude<BingState, "ok">;
const BING_STATES: ReadonlySet<string> = new Set<Problemed>(["not_connected", "bad_key", "no_site", "no_permission", "throttled", "failed"]);

/** The Bing state a route answered with (its `error`), or null for anything else. */
export function bingStateOf(problem: Problem | null | undefined): Problemed | null {
  const code = problem?.code ?? null;
  return code && BING_STATES.has(code) ? (code as Problemed) : null;
}

const SETTINGS = "/settings/keys#keys-bing";

export const BING_STATE_TEXT: Record<Problemed, { title: string; text: string; steps: string[]; settings: boolean }> = {
  not_connected: {
    title: "Bing isn't connected",
    text: "Add your Bing Webmaster Tools API key to see Bing's clicks, impressions and positions here, beside Google's.",
    steps: [
      "Sign in to Bing Webmaster Tools and add your site, or import it from Google Search Console.",
      "In Bing Webmaster Tools, open Settings → API Access and generate an API key.",
      "Paste it in Settings → API keys → Bing Webmaster Tools here. One key covers every site in the account.",
    ],
    settings: true,
  },
  no_site: {
    title: "No Bing site matches this property",
    text: "The Bing key works, but the Bing account has no verified site with this property's address.",
    steps: [
      "In Bing Webmaster Tools, add this site (or import it from Google Search Console) and verify it.",
      "Come back here: Bing sites are matched to properties by their address, so there's nothing else to set.",
    ],
    settings: true,
  },
  bad_key: {
    title: "Bing didn't accept the key",
    text: "The saved Bing key was refused.",
    steps: ["In Bing Webmaster Tools, open Settings → API Access and generate a new key.", "Paste it in Settings → API keys → Bing Webmaster Tools here."],
    settings: true,
  },
  no_permission: {
    title: "This Bing key can't read the site",
    text: "Bing says the key's account doesn't have this site.",
    steps: ["Check that the site is verified in Bing Webmaster Tools under the same account as the key."],
    settings: true,
  },
  throttled: { title: "Bing is limiting requests", text: "Bing is limiting requests from this key. Try again in an hour.", steps: [], settings: false },
  failed: { title: "Bing couldn't be reached", text: "Bing couldn't be reached, or didn't answer as expected. Try again later.", steps: [], settings: false },
};

/**
 * Bing's problem, in place of what it stops: what's wrong, the steps that fix it and a link to Settings
 * → API keys. `compact` is one line: for Both, where Google's numbers are still shown below it ("Only
 * Google is shown"), or under a full notice already on the page (`onlyGoogle={false}`).
 */
export function BingStateNotice({ state, compact = false, onlyGoogle = compact, onGoogle }: { state: Problemed; compact?: boolean; onlyGoogle?: boolean; onGoogle?: () => void }) {
  const t = BING_STATE_TEXT[state];
  const settings = t.settings && (
    <Link href={SETTINGS} className={`rn-btn ${compact ? "rn-btn-sm" : "rn-btn-pri"}`}>
      <KeyRound aria-hidden /> {state === "not_connected" ? "Add API key in Settings" : "Bing key settings"}
    </Link>
  );
  if (compact) {
    return (
      <div role="status" data-bing-state={state} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-ink">
        <BrandIcon name="bing" size={16} showTitle={false} />
        <span className="min-w-0 flex-1">
          {onlyGoogle && <span className="font-medium">Only Google is shown. </span>}
          {t.title}: {t.text}
        </span>
        {settings}
      </div>
    );
  }
  return (
    <section aria-label={t.title} data-bing-state={state} className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-4 text-xs text-ink">
      <div className="flex items-start gap-3">
        <BrandIcon name="bing" size={24} showTitle={false} />
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold leading-5">{t.title}</h2>
          <p className="mt-0.5 text-ink2">{t.text}</p>
        </div>
      </div>
      {t.steps.length > 0 && (
        <ol className="flex flex-col gap-1.5 pl-9">
          {t.steps.map((step, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className="rn-tag">{i + 1}</span>
              <span className="leading-5">{step}</span>
            </li>
          ))}
        </ol>
      )}
      {(settings || onGoogle) && (
        <div className="flex flex-wrap items-center gap-2 pl-9">
          {settings}
          {onGoogle && (
            <button type="button" onClick={onGoogle} className="rn-btn">
              <BrandIcon name="google" size={14} showTitle={false} /> Show Google instead
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/* ── how Bing's data differs ─────────────────────────────────────────────── */

/**
 * One line on how Bing's numbers read (weekly top searches, whole-number positions), with the window it
 * covers; "Details" opens every note the server sent.
 */
export function EngineNote({ engine, side, notes }: { engine: Exclude<Engine, "google">; side: BingSide | null; notes: SearchNote[] }) {
  const [open, setOpen] = useState(false);
  if (!side || side.state !== "ok") return null;
  return (
    <section aria-label="How Bing's data differs" data-engine-note className="rounded-lg border border-line bg-panel px-3 py-1.5 text-xs text-ink2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Info aria-hidden className="size-3.5 shrink-0 text-ink3" />
        <EngineMark engine={engine} size={14} className="font-medium text-ink" />
        <span className="min-w-0 flex-1">
          {side.window?.label ?? "Bing"} · Bing lists its top searches by week, and its positions are whole numbers, so read them as a guide.
        </span>
        {notes.length > 0 && (
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
            {open ? "Less" : "Details"} <ChevronDown className={open ? "rotate-180" : ""} />
          </button>
        )}
      </div>
      {open && (
        <ul className="mt-1.5 flex list-disc flex-col gap-1 pb-1 pl-9 leading-[18px]">
          {notes.map((n) => (
            <li key={n.id}>{n.text}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ── each row's parts ────────────────────────────────────────────────────── */

function addInto(acc: { clicks: number; impressions: number; posSum: number; posWeight: number }, p: EnginePart | null) {
  if (!p) return;
  acc.clicks += p.clicks;
  acc.impressions += p.impressions;
  if (p.position !== null && p.position > 0 && p.impressions > 0) {
    acc.posSum += p.position * p.impressions;
    acc.posWeight += p.impressions;
  }
}

const partOf = (acc: { clicks: number; impressions: number; posSum: number; posWeight: number }): EnginePart | null =>
  acc.clicks > 0 || acc.impressions > 0 ? { clicks: acc.clicks, impressions: acc.impressions, ctr: acc.impressions ? acc.clicks / acc.impressions : 0, position: acc.posWeight ? acc.posSum / acc.posWeight : null } : null;

/** Finds a row's Google and Bing parts in a report's split: by query, by query and page, or by page. */
export interface SplitLookup {
  query: (query: string) => Split | null;
  queryPage: (query: string, page: string) => Split | null;
  page: (page: string) => Split | null;
}

export function splitLookup(split: ReportSplit): SplitLookup {
  let pages: Map<string, Split> | null = null;
  const byPage = () => {
    if (pages) return pages;
    const sums = new Map<string, { google: ReturnType<typeof zero>; bing: ReturnType<typeof zero> }>();
    for (const [id, parts] of Object.entries(split.pages)) {
      const key = id.slice(id.indexOf("\t") + 1);
      if (!key) continue;
      const s = sums.get(key) ?? { google: zero(), bing: zero() };
      addInto(s.google, parts.google);
      addInto(s.bing, parts.bing);
      sums.set(key, s);
    }
    pages = new Map([...sums].map(([key, s]) => [key, { google: partOf(s.google), bing: partOf(s.bing) }]));
    return pages;
  };
  return {
    query: (query) => split.queries[queryKey(query)]?.current ?? null,
    queryPage: (query, page) => split.pages[queryPageKey(query, page)] ?? null,
    page: (page) => byPage().get(pageKey(page)) ?? null,
  };
}
const zero = () => ({ clicks: 0, impressions: 0, posSum: 0, posWeight: 0 });

const posText = (p: EnginePart | null): string | null => (p && p.position !== null && p.position > 0 ? `#${oneDecimal(p.position)!.toFixed(1)}` : null);

/** "#4.2 · 1,284 clicks" for a tooltip, or why there's nothing. */
function partWords(p: EnginePart | null, engine: "google" | "bing", measure: "clicks" | "impressions"): string {
  if (!p) return engine === "bing" ? "not in its top searches" : "not in its data";
  const pos = posText(p);
  return `${pos ? `${pos} · ` : ""}${formatNumber(p[measure])} ${measure}`;
}

/** A row's parts as fields for Add to notes · Copy · Ask AI: "Google: #4.2 · 1,284 clicks". */
export function engineFields(split: Split, measure: "clicks" | "impressions" = "clicks"): [string, string][] {
  return [
    ["Google", partWords(split.google, "google", measure)],
    ["Bing", partWords(split.bing, "bing", measure)],
  ];
}

/** The two rows a chart's tooltip adds for a query or a page in Both. */
export function engineTipRows(lookup: SplitLookup, measure: "clicks" | "impressions" = "clicks") {
  return (about: TipAbout): TipRow[] => {
    const s = about.query ? (about.page ? lookup.queryPage(about.query, about.page) : null) ?? lookup.query(about.query) : about.page ? lookup.page(about.page) : null;
    if (!s) return [];
    return [
      { label: "Google", value: partWords(s.google, "google", measure), color: ENGINE_COLOR.google, icon: <BrandIcon name="google" size={12} showTitle={false} /> },
      { label: "Bing", value: partWords(s.bing, "bing", measure), color: ENGINE_COLOR.bing, icon: <BrandIcon name="bing" size={12} showTitle={false} /> },
    ];
  };
}

/** One merged number's parts in a table cell: "Google 1,284 · Bing 75" and the split bar. */
export function SplitCell({ split, measure, className = "min-w-[180px] whitespace-nowrap" }: { split: Split | null; measure: "clicks" | "impressions" | "position"; className?: string }) {
  if (!split) return <span className="text-ink3">—</span>;
  if (measure === "position") {
    const pos = (p: EnginePart | null) => (p && p.position !== null && p.position > 0 ? oneDecimal(p.position) : null);
    return <EngineSplit google={pos(split.google)} bing={pos(split.bing)} format={(n) => `#${n.toFixed(1)}`} bar={false} label="Position" className={className} />;
  }
  const label = measure === "clicks" ? "Clicks" : "Impressions";
  return <EngineSplit google={split.google ? split.google[measure] : null} bing={split.bing ? split.bing[measure] : null} label={label} className={className} />;
}

/**
 * A report table's columns in Both: each row's parts beside the merged numbers, and the four numbers
 * behind them for the CSV. `find` reads a row's split; a row neither engine has shows "—".
 */
export function engineColumns<T>(find: (row: T) => Split | null, measure: "clicks" | "impressions", position = true): { table: Column<T>[]; csv: Column<T>[] } {
  const label = measure === "clicks" ? "Clicks by engine" : "Impressions by engine";
  const table: Column<T>[] = [
    { key: `engines-${measure}`, label, noSort: true, render: (row) => <SplitCell split={find(row)} measure={measure} />, value: () => "" },
    ...(position ? [{ key: "engines-position", label: "Position by engine", noSort: true, render: (row: T) => <SplitCell split={find(row)} measure="position" />, value: () => "" } as Column<T>] : []),
  ];
  const num = (engine: "google" | "bing", what: "clicks" | "impressions") => (row: T) => find(row)?.[engine]?.[what] ?? "";
  const pos = (engine: "google" | "bing") => (row: T) => {
    const p = find(row)?.[engine]?.position;
    return p !== null && p !== undefined && p > 0 ? oneDecimal(p)! : "";
  };
  const csv: Column<T>[] = [
    { key: "google-clicks", label: "Google clicks", value: num("google", "clicks") },
    { key: "bing-clicks", label: "Bing clicks", value: num("bing", "clicks") },
    { key: "google-impressions", label: "Google impressions", value: num("google", "impressions") },
    { key: "bing-impressions", label: "Bing impressions", value: num("bing", "impressions") },
    { key: "google-position", label: "Google position", value: pos("google") },
    { key: "bing-position", label: "Bing position", value: pos("bing") },
  ];
  return { table, csv };
}

/** The inspector's section in Both: the selection's clicks, impressions and position on each engine. */
export function EngineFacts({ split, title = "Google and Bing" }: { split: Split | null; title?: ReactNode }) {
  if (!split) return null;
  const rows: [string, "clicks" | "impressions" | "position"][] = [
    ["Clicks", "clicks"],
    ["Impressions", "impressions"],
    ["Position", "position"],
  ];
  // The name above its two parts, so each part keeps to one line in the panel's 280 px.
  return (
    <InspectorSection title={title}>
      <dl className="flex flex-col gap-2">
        {rows.map(([label, measure]) => (
          <div key={measure} className="flex min-w-0 flex-col gap-1 rounded-[5px] bg-raise px-2 py-1.5">
            <dt className="text-ink2">{label}</dt>
            <dd className="min-w-0">
              <SplitCell split={split} measure={measure} className="w-full" />
            </dd>
          </div>
        ))}
      </dl>
    </InspectorSection>
  );
}
