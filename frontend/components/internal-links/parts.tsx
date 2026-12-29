"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check, Copy } from "lucide-react";
import { copyText, type RowActionItem } from "@/components/actions/RowActions";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { IlBuiltMap, IlBuiltPage } from "@/lib/internal-links/build";
import type { IlSource, IlSuggestion } from "@/lib/internal-links/types";
import { host, short } from "./address";

export { host, short };

/** What the Internal Links screen's parts share: short names, how rows read elsewhere, and small controls. */

/** What's selected: a page, a suggested link, or an anchor text. The details panel shows it. */
export type Picked = { kind: "page"; url: string } | { kind: "tip"; tip: IlSuggestion } | { kind: "anchor"; text: string };

export type TabKey = "overview" | "map" | "pages" | "orphans" | "opportunities" | "anchors" | "ailinker";

export interface IlRun {
  id: string;
  property: string;
  source: IlSource;
  pages: number;
  orphans: number;
  opportunities: number;
  createdAt: string;
}

export const SOURCE_LABEL: Record<IlSource, string> = { gsc: "Search Console", kb: "Knowledge Base", sitemap: "Sitemap" };

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const shortDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { dateStyle: "medium" });
};

/** Number of times each key appears. */
export function countBy<T>(list: readonly T[], key: (item: T) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const item of list) out.set(key(item), (out.get(key(item)) ?? 0) + 1);
  return out;
}

export function groupBy<T>(list: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of list) {
    const k = key(item);
    (out.get(k) ?? out.set(k, []).get(k)!).push(item);
  }
  return out;
}

/** Anchors that carry no keyword signal — flagged in the Anchors tab. */
const GENERIC_ANCHOR = /^(click here|here|read more|learn more|this|link|more|read|see more|details)$/i;
export const isGeneric = (anchor: string): boolean => GENERIC_ANCHOR.test(anchor.trim());

/** Every in-content anchor text and how many links use it, the most used first. */
export function countAnchors(map: IlBuiltMap): { anchor: string; count: number; generic: boolean }[] {
  const inContent = map.edges.filter((e) => e.placement === "content");
  return [...countBy(inContent, (e) => e.anchor)]
    .map(([anchor, count]) => ({ anchor, count, generic: isGeneric(anchor) }))
    .sort((a, b) => b.count - a.count);
}

/* ------------------------------------------------------- row actions --- */
/* How a page, orphan, opportunity or anchor reads in a note, the clipboard and an AI question.
 * All of it is the user's own site, so nothing here is third-party. */

const pageStatus = (p: IlBuiltPage): string =>
  !p.indexed ? "not indexed" : p.isOrphan ? "orphan" : p.inlinksContextual < 3 ? "weak" : "ok";

export const pageItem = (p: IlBuiltPage, suggestions: number, extra: RowActionItem["fields"] = []): RowActionItem => ({
  source: "Internal links",
  title: p.title || short(p.url),
  fields: [
    ["Links in", p.inlinksContextual],
    ["Links out", p.outlinks],
    ["Authority", p.authority],
    ["Status", pageStatus(p)],
    ["Suggested links", suggestions || null],
    ...(extra ?? []),
  ],
  url: p.url,
});

export const orphanItem = (p: IlBuiltPage, fixes: readonly IlSuggestion[]): RowActionItem => ({
  source: "Internal links",
  title: p.title || short(p.url),
  fields: [
    ["Status", "orphan — indexed, no internal links in"],
    ...fixes.map((s) => ["Fix", `add a link from ${short(s.sourceUrl)} with anchor “${s.anchor}”`] as const),
  ],
  url: p.url,
});

export const opportunityItem = (s: IlSuggestion): RowActionItem => ({
  source: "Internal links",
  title: `${short(s.sourceUrl)} → ${short(s.targetUrl)}`,
  fields: [
    ["Add link on", s.sourceUrl],
    ["Link to", s.targetUrl],
    ["Anchor", s.anchor],
    ["Match", `${Math.round(s.score * 100)}%`],
  ],
  text: s.context,
});

export const anchorItem = (a: { anchor: string; count: number; generic: boolean }): RowActionItem => ({
  source: "Internal links",
  title: `Anchor “${a.anchor}”`,
  fields: [
    ["In-content links", a.count],
    ["Generic anchor", a.generic || null],
  ],
});

/** What "Copy instruction" copies. */
export const instruction = (s: IlSuggestion): string => `Add an internal link on ${s.sourceUrl} to ${s.targetUrl} using anchor "${s.anchor}".`;

/* ------------------------------------------------------- small parts --- */

export const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
/** Text that acts as a button or link. */
export const TEXT_BUTTON = `cursor-pointer font-medium text-acc-ink hover:underline ${FOCUS}`;

/** The Status column, worst first when sorted: orphan, weak, OK, then pages that aren't indexed. */
export const statusRank = (p: IlBuiltPage): number => (!p.indexed ? 3 : p.isOrphan ? 0 : p.inlinksContextual < 3 ? 1 : 2);
const STATUS: readonly [StatusTone, string][] = [["bad", "Orphan"], ["mid", "Weak"], ["ok", "OK"], ["off", "Not indexed"]];

export function PageStatus({ page }: { page: IlBuiltPage }) {
  const [tone, word] = STATUS[statusRank(page)];
  return <StatusMark tone={tone}>{word}</StatusMark>;
}
export const statusWord = (page: IlBuiltPage): string => STATUS[statusRank(page)][1];

/** A panel with a heading row: what it is, and its buttons. */
export function Panel({
  title,
  note,
  extra,
  children,
  className = "",
}: {
  title: ReactNode;
  note?: ReactNode;
  extra?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-lg border border-line bg-panel text-xs text-ink ${className}`}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line py-1.5 pl-4 pr-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
          <h2 className="font-semibold">{title}</h2>
          {note && <span className="text-[11px] text-ink2">{note}</span>}
        </div>
        {extra && <div className="flex flex-wrap items-center gap-1.5">{extra}</div>}
      </div>
      {children}
    </section>
  );
}

/** A suggested link's two ends: the page to add it on, and the page it goes to. */
export function Between({ tip }: { tip: IlSuggestion }) {
  return (
    <span className="[overflow-wrap:anywhere]">
      <span className="text-ink2" title={tip.sourceUrl}>
        {short(tip.sourceUrl)}
      </span>{" "}
      <ArrowRight aria-label="to" className="inline size-3 align-[-1px] text-ink3" />{" "}
      <span className="font-medium" title={tip.targetUrl}>
        {short(tip.targetUrl)}
      </span>
    </span>
  );
}

/** A sentence with the words to link marked, when they're in it. */
export function Context({ text, anchor }: { text: string; anchor: string }) {
  const at = anchor ? text.toLowerCase().indexOf(anchor.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="font-medium text-acc-ink underline">{text.slice(at, at + anchor.length)}</span>
      {text.slice(at + anchor.length)}
    </>
  );
}

export function CopyButton({ text, label, className = "rn-btn rn-btn-sm" }: { text: string; label: string; className?: string }) {
  const [state, setState] = useState<"ok" | "fail" | null>(null);
  useEffect(() => {
    if (!state) return;
    const t = setTimeout(() => setState(null), 1400);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button type="button" onClick={() => void copyText(text).then((ok) => setState(ok ? "ok" : "fail"))} className={className}>
      {state === "ok" ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{state === "ok" ? "Copied" : state === "fail" ? "Couldn't copy" : label}</span>
    </button>
  );
}
