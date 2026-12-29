"use client";

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Clock, Database, ExternalLink, History, LoaderCircle, Plus, Search, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import type { RowActionItem, RowActionValue } from "@/components/actions/actionItems";
import { Facts, InspectorActions, InspectorHead, InspectorSection, PageBlock, useWide } from "@/components/reports/kit";
import { SiteInput } from "@/components/settings/primitives";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { PageTools } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { downloadCsv, type ExportRow } from "@/lib/export";
import { timeAgo } from "@/lib/gsc/hooks";
import { siteHost } from "@/lib/site-icons/host";

/**
 * What the four SEO research tools share: SERP Analyzer, Competitor Analysis, Backlink Analyzer and
 * Keyword Research.
 *
 * SPENDING: these tools buy data from DataForSEO. A run starts where it always has: the form, the
 * address the page opened with, a tab or filter that loads its own rows, and "Load more". Nothing in
 * this file may start one. Picking a row only fills the details panel, and a toolbar view only draws
 * what is already loaded.
 */

/* ---------------------------------------------------------------- details */

/** What the details panel shows. It is built from a row already on the page, and never loaded. */
export interface Picked {
  /** The row, tile or bubble it came from, so every place that draws it can mark it. */
  id: string;
  /** What it is, above its name: "Backlink". */
  kind: string;
  item: RowActionItem;
  /** The website it is about, for its icon. */
  site?: string | null;
  /** The labels of fields whose value is a website, which get its icon. */
  sites?: readonly string[];
  /** The labels of fields that `more` shows in its own way. They stay in the item, for notes, Copy and Ask AI. */
  drawn?: readonly string[];
  /** A sentence under the numbers. */
  note?: string | null;
  /** More sections, after the numbers. */
  more?: ReactNode;
}

/** Words the data keeps in lowercase: "informational", "anchor", "nofollow". */
const WORDS = new Set(["Intent", "Type", "Follow", "Placement", "Platform"]);

const shown = (label: string, value: RowActionValue): ReactNode =>
  typeof value === "string" && WORDS.has(label)
    ? value.charAt(0).toUpperCase() + value.slice(1)
    : typeof value === "number" ? value.toLocaleString("en-US", { maximumFractionDigits: 2 }) : typeof value === "boolean" ? (value ? "Yes" : "No") : value;

export function PickedDetails({ picked, onClose }: { picked: Picked; onClose?: () => void }) {
  const { item } = picked;
  const facts = (item.fields ?? []).filter(([label]) => !picked.drawn?.includes(label)).map(([label, value]): [string, ReactNode] => [
    label,
    typeof value === "string" && picked.sites?.includes(label) && siteHost(value) ? (
      <span className="inline-flex items-start gap-1.5">
        <SiteIcon site={value} size={14} className="mt-px" />
        <span className="min-w-0">{value}</span>
      </span>
    ) : (
      shown(label, value)
    ),
  ]);
  const address = item.url && /^https?:\/\//i.test(item.url) ? item.url : null;
  return (
    <>
      <InspectorHead kind={picked.kind} site={picked.site ?? undefined} onClose={onClose}>
        {item.title}
      </InspectorHead>
      {facts.length > 0 && (
        <InspectorSection title="Details">
          <Facts rows={facts} />
          {picked.note && <p className="leading-[18px] text-ink2">{picked.note}</p>}
        </InspectorSection>
      )}
      {picked.more}
      {item.text && !picked.more && (
        <InspectorSection title="Excerpt">
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{item.text}</p>
        </InspectorSection>
      )}
      {address && (
        <InspectorSection title="Page">
          <PageBlock url={address} />
        </InspectorSection>
      )}
      <InspectorActions item={item} />
    </>
  );
}

/**
 * The details panel: what was picked, or `usual` beside the page in a wide window. In a narrow one it
 * opens under the page, so it only shows once something is picked.
 */
export function useDetails(picked: Picked | null, clear: () => void, usual: Picked | null, empty: ReactNode): ReactNode {
  const wide = useWide();
  const now = picked ?? (wide ? usual : null);
  if (now) return <PickedDetails picked={now} onClose={wide ? undefined : clear} />;
  return wide ? empty : null;
}

/** The details panel before there is anything to show. */
export function NothingPicked({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <InspectorHead kind="Nothing selected">{title}</InspectorHead>
      <InspectorSection>
        <p className="leading-[18px] text-ink2">{children}</p>
      </InspectorSection>
    </>
  );
}

/** The name of a row, as the button that picks it. */
export function Pick({ on, onPick, children, title, className = "" }: { on: boolean; onPick: () => void; children: ReactNode; /** The whole name, when it can be cut. */ title?: string; className?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={(e) => {
        // A row can have a click of its own, such as opening its keywords, which is paid.
        e.stopPropagation();
        onPick();
      }}
      className={`min-w-0 cursor-pointer rounded py-0.5 text-left hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${className}`}
    >
      {children}
    </button>
  );
}

/** A picked website, as its name in a table: on one line, and cut when it's very long. Pass `title` too. */
export const SITE_NAME = "max-w-[210px] truncate";

/** The colour of a picked row: add it to the <tr>. */
export const pickedRow = (on: boolean): string => (on ? "[&>td]:bg-tint!" : "");

/** A small link beside a row's name that opens its page in the browser. */
export function OpenLink({ url, className = "" }: { url: string; className?: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open ${url}`}
      aria-label={`Open ${url}`}
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex shrink-0 rounded p-1 text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-acc ${className}`}
    >
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

/* ------------------------------------------------------------- page parts */

export function HistoryButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rn-btn">
      <History aria-hidden /> History
    </button>
  );
}

/** A message about the whole page: not set up, failed, not available. */
export function Notice({ tone, status, action, children }: { tone: StatusTone; status: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs text-ink">
      <StatusMark tone={tone} className="font-medium">
        {status}
      </StatusMark>
      <span role={tone === "bad" ? "alert" : undefined} className="min-w-0 flex-[1_1_280px] leading-[18px] [overflow-wrap:anywhere]">
        {children}
      </span>
      {action}
    </div>
  );
}

/** The link beside "not set up". */
export function KeysLink() {
  return (
    <Link href="/settings/keys" className="rn-btn rn-btn-sm">
      Open API Keys
    </Link>
  );
}

/** A card that fills the page while there is nothing else to show. */
export function Blank({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex min-h-40 grow flex-col items-center justify-center gap-2 rounded-lg border border-line bg-panel px-6 py-10 text-center text-xs">
      {title && <h2 className="text-[13px] leading-5 font-semibold text-ink">{title}</h2>}
      <p className="max-w-[56ch] leading-[18px] text-ink2">{children}</p>
      {action}
    </section>
  );
}

/** The same, while a run is loading. */
export function Working({ children }: { children: ReactNode }) {
  return (
    <section role="status" className="flex min-h-40 grow items-center justify-center gap-2 rounded-lg border border-line bg-panel px-6 py-10 text-xs text-ink2">
      <LoaderCircle aria-hidden className="size-4 animate-spin text-acc-ink motion-reduce:animate-none" />
      {children}
    </section>
  );
}

/** A dashed hint inside a tab: what to do next. */
export function Hint({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-line2 px-6 py-6 text-center text-xs leading-[18px] text-ink2">{children}</p>;
}

export function DemoTag() {
  return (
    <span className="rn-tag">
      <Database aria-hidden className="size-3" /> Demo
    </span>
  );
}

/** Whether a report is new or was saved earlier. */
export function Freshness({ savedAt }: { savedAt: string | null }) {
  return savedAt ? (
    <span className="rn-tag">
      <Clock aria-hidden className="size-3" /> Saved report · {timeAgo(savedAt)}
    </span>
  ) : (
    <span className="rn-tag">
      <Database aria-hidden className="size-3" /> Fresh results
    </span>
  );
}

/** A change as an arrow and a word: "27% up". Nothing when there's no change to show. */
export function Change({ delta, since }: { delta: number | null; since: string }) {
  if (delta == null || delta === 0) return null;
  const Arrow = delta > 0 ? ArrowUp : ArrowDown;
  return (
    <span title={since} className={`inline-flex items-center gap-1 whitespace-nowrap ${delta > 0 ? "text-acc-ink" : "text-bad"}`}>
      <Arrow aria-hidden className="size-3" />
      {Math.abs(delta)}% {delta > 0 ? "up" : "down"}
    </span>
  );
}

/**
 * A report's sections. They are plain buttons, and arrow keys don't move between them: opening a
 * section can load its rows, which is paid, so it must take a press.
 *
 * The strip stays in view, and TAB_BODY keeps the header rows of the tables below it clear of it.
 */
export function SectionTabs<V extends string>({
  tabs,
  value,
  onChange,
  children,
}: {
  tabs: readonly { key: V; label: string }[];
  /** Null while a toolbar view is on screen instead. */
  value: V | null;
  onChange: (value: V) => void;
  children?: ReactNode;
}) {
  const start = useRef<HTMLDivElement>(null);
  const open = (key: V) => {
    onChange(key);
    // A new section starts at its top, not at the row the last one was scrolled to.
    const at = start.current;
    const page = at?.closest("[data-frame-main]");
    if (at && page && page.scrollTop > at.offsetTop) page.scrollTop = at.offsetTop;
  };
  return (
    <>
      <div ref={start} className="-mb-3" />
      <div className="sticky -top-3 z-10 flex items-center gap-3 border-b border-line bg-bg">
        <div role="group" aria-label="Report sections" className="flex min-w-0 grow overflow-x-auto [scrollbar-width:none]">
          {tabs.map((t) => {
            const on = t.key === value;
            return (
              <button
                key={t.key}
                type="button"
                aria-pressed={on}
                onClick={() => open(t.key)}
                className={`h-9 shrink-0 cursor-pointer border-b-2 px-[11px] text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "border-acc font-semibold text-ink" : "border-transparent text-ink2 hover:text-ink"}`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        {children}
      </div>
    </>
  );
}

/**
 * For what's under SectionTabs: header rows stop below the strip, and so does anything focused. A table
 * in its own box is shorter by the strip, so its header and its sideways scrollbar are in view together.
 */
export const TAB_BODY =
  "flex min-w-0 grow flex-col gap-3 [&_[data-table-scroll=fits]_thead]:top-[calc(var(--thead-top,0px)_+_37px)]! [&_[data-table-scroll=scrolls]]:max-h-[max(260px,calc(var(--page-h)_-_230px))]! [&_:is(a,button,input)]:scroll-mt-10";

/** Around a row of six Figures: two rows of three in a narrow window, not five and one. */
export const SIX = "max-[1060px]:[&>section>*]:basis-[30%]";

/** Around a wide table: closer columns, so it fits beside the details panel in a 1440 px window. */
export const TIGHT = "[&_.rn-tbl_:is(th,td):not(:first-child,:last-child)]:px-1.5";
/** The same, for the widest ones. */
export const TIGHTER = "[&_.rn-tbl_:is(th,td):not(:first-child,:last-child)]:px-1";

/**
 * A choice of two or three, drawn like Segmented. Use it where a choice can load paid rows: Segmented
 * picks as soon as an arrow key reaches a choice, and these wait for a press.
 */
export function PressGroup<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex w-fit max-w-full gap-0.5 rounded-lg bg-line p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`h-6 cursor-pointer truncate rounded-md px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${o.value === value ? "bg-panel text-acc-ink" : "text-ink2 hover:text-ink"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A row of choices where one is always on. */
export function ChipGroup<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { key: V; label: string; hint?: string }[];
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={o.key === value} title={o.hint} onClick={() => onChange(o.key)} className="rn-chip">
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Filters rows that are already loaded. */
export function FindInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <span className="relative block w-52">
      <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink3" />
      <input aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="rn-in pl-8" />
    </span>
  );
}

/** A table's Export menu, with its CSV in the floating toolbar too. It only exports rows already loaded. */
export function TableExport({
  name,
  label,
  getData,
  disabled = false,
}: {
  name: string;
  /** The toolbar button's name: "Export backlinks as CSV". */
  label: string;
  getData: () => { headers: string[]; rows: ExportRow[] };
  disabled?: boolean;
}) {
  return (
    <>
      {!disabled && (
        <PageTools
          exportLabel={label}
          onExport={() => {
            const { headers, rows } = getData();
            downloadCsv(name, headers, rows);
          }}
        />
      )}
      <ExportMenu name={name} getData={getData} disabled={disabled} />
    </>
  );
}

/** "Load more" under a table. It buys the next rows, and sorting never does, so a sorted table says what it covers. */
export function LoadMore({ left, busy, sortedOf, onClick }: { left: string; busy: boolean; sortedOf: string | null; onClick: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
      <button type="button" onClick={onClick} disabled={busy} aria-busy={busy || undefined} className="rn-btn">
        {busy && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />} Load more <span className="text-ink2">({left} left)</span>
      </button>
      {sortedOf && <span className="text-xs text-ink2">Sorted among the {sortedOf} loaded</span>}
    </div>
  );
}

/* ---------------------------------------------------- you and competitors */

/** Just the host of what was typed, as the comparisons have always read it. */
const bareHost = (text: string): string => text.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/** The property chosen in the sidebar, as a plain host. */
export function usePropertyHost(): string | null {
  const { selected } = useProperty();
  return selected ? siteHost(selected.siteUrl) : null;
}

export interface Versus {
  /** What the You field shows. */
  typed: string;
  /** The site it names: what a comparison runs for. */
  you: string;
  setYou: (text: string) => void;
  competitors: string[];
  add: (text: string) => void;
  remove: (domain: string) => void;
  max: number;
}

/** Who a comparison is about: you, until it's changed `usual`, and up to four competitors. */
export function useVersus({ usual, initial, refuseYou }: { usual: string; initial: () => string[]; /** Don't add your own site as a competitor. */ refuseYou: boolean }): Versus {
  const max = 4;
  const [typed, setTyped] = useState<string | null>(null);
  const [competitors, setCompetitors] = useState<string[]>(initial);
  const text = typed ?? usual;
  const you = bareHost(text);
  return {
    typed: text,
    you,
    setYou: setTyped,
    competitors,
    add: (raw) => {
      const d = bareHost(raw);
      if (d && !(refuseYou && d === you) && !competitors.includes(d) && competitors.length < max) setCompetitors([...competitors, d]);
    },
    remove: (domain) => setCompetitors(competitors.filter((x) => x !== domain)),
    max,
  };
}

/**
 * The form above a comparison. `analyzed` is the site the report is about. It and the property chosen
 * in the sidebar are one press away, so there's no second property menu here.
 */
export function VersusForm({ versus, analyzed, run, busy, onRun }: { versus: Versus; analyzed: string; run: string; busy: boolean; onRun: () => void }) {
  const { typed, you, setYou, competitors, add, remove, max } = versus;
  const property = usePropertyHost();
  const [draft, setDraft] = useState("");
  const offers = useMemo(
    () => [...new Set([property, analyzed].filter((d): d is string => !!d && d.toLowerCase() !== you.toLowerCase()))],
    [property, analyzed, you],
  );
  const full = competitors.length >= max;

  const addDraft = () => {
    add(draft);
    setDraft("");
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter") addDraft();
  };

  return (
    <section aria-label="Who to compare" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="rn-label flex-[0_1_210px]">
          You
          <SiteInput value={typed} onChange={(e) => setYou(e.target.value)} placeholder="yourdomain.com" className="block" />
        </label>
        <label className="rn-label flex-[1_1_210px]">
          Competitors (up to {max})
          <SiteInput value={draft} disabled={full} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKeyDown} placeholder={full ? `${max} added` : "competitor.com"} className="block" />
        </label>
        <button type="button" onClick={addDraft} disabled={full || !draft.trim()} className="rn-btn">
          <Plus aria-hidden /> Add
        </button>
        <button type="button" onClick={onRun} disabled={!you || !competitors.length || busy} aria-busy={busy || undefined} className="rn-btn rn-btn-pri">
          {busy && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {run}
        </button>
      </div>
      {(competitors.length > 0 || offers.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {competitors.map((d) => (
            <span key={d} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-line2 pl-2 text-ink">
              <SiteIcon site={d} size={14} />
              <span className="truncate">{d}</span>
              <button
                type="button"
                onClick={() => remove(d)}
                aria-label={`Remove ${d}`}
                title={`Remove ${d}`}
                className="inline-flex size-[26px] shrink-0 cursor-pointer items-center justify-center rounded-md text-ink2 hover:bg-raise hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ))}
          {offers.map((d) => (
            <button key={d} type="button" onClick={() => setYou(d)} title={`Put ${d} in the You box`} className="rn-btn rn-btn-quiet rn-btn-sm ml-auto [&+&]:ml-0">
              Compare as <SiteIcon site={d} size={14} /> {d}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
