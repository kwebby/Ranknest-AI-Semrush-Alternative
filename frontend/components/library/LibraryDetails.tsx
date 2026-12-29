"use client";

import { Download, Trash2, X } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteText } from "@/components/v2/SiteIcon";
import type { LibraryItem } from "@/lib/library/types";
import { absoluteDate, amountLabel, canDelete, collectionOf, downloadHref, holdsLabel, kindLabel, managedNote, numberLabel, openTarget, originLabel } from "./format";
import { OpenLink, openLabel } from "./LibraryTile";

/** One part of the details panel. */
export function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-line px-4 pt-3 pb-4 last:border-b-0">
      {title && <h2 className="font-semibold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

export type DetailRow = [label: string, value: React.ReactNode];

/** Labels and values, one row each. Empty values are left out. */
export function Rows({ rows }: { rows: DetailRow[] }) {
  return (
    <dl className="flex flex-col gap-2">
      {rows
        .filter(([, value]) => value !== "" && value !== null && value !== undefined)
        .map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
            <dt className="shrink-0 text-ink2">{label}</dt>
            <dd className="min-w-0 text-right text-ink tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** What the Library knows about a file. Shared by the list's details panel and the file's own page. */
export function fileRows(item: LibraryItem): DetailRow[] {
  const isCollection = !item.bytes && !!collectionOf(item.preview);
  return [
    [
      "Where it came from",
      item.source === "x-asset" ? (
        <span className="inline-flex items-center gap-1.5">
          <BrandIcon name="x" size={14} showTitle={false} />
          {originLabel(item)}
        </span>
      ) : (
        originLabel(item)
      ),
    ],
    ["Made", absoluteDate(item.createdAt)],
    [isCollection ? "Holds" : "Size", amountLabel(item)],
    ["Contents", holdsLabel(item)],
    ["Number", numberLabel(item)],
  ];
}

/** The details panel: the picked file, what it is, and everything you can do with it. */
export function LibraryDetails({ item, onDelete, onClose }: { item: LibraryItem | null; onDelete: (item: LibraryItem) => void; onClose?: () => void }) {
  if (!item) {
    return (
      <div className="text-xs">
        <Section>
          <p className="text-[13px] leading-5 font-semibold text-ink">Nothing selected</p>
          <p className="text-ink2">Pick a file to see its details and what you can do with it.</p>
        </Section>
      </div>
    );
  }
  const target = openTarget(item);
  const download = downloadHref(item);
  const note = managedNote(item);
  return (
    <div className="text-xs">
      <Section>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] text-ink2">{kindLabel(item)}</p>
            <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
              <SiteText untrusted>{item.title}</SiteText>
            </p>
          </div>
          {onClose && (
            <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
              <X aria-hidden />
            </button>
          )}
        </div>
      </Section>
      <Section title="Details">
        <Rows rows={fileRows(item)} />
        {numberLabel(item) && <p className="text-[11px] text-ink2">AI chat links to this file by its number.</p>}
      </Section>
      <Section title="Actions">
        {target && (
          <OpenLink to={target} className="rn-btn rn-btn-pri w-full">
            {openLabel(item, target)}
          </OpenLink>
        )}
        {download && (
          <a href={download} download className="rn-btn w-full">
            <Download aria-hidden /> Download
          </a>
        )}
        {note && <p className="text-[11px] leading-4 text-ink2">{note}</p>}
        {canDelete(item) && (
          <button type="button" aria-haspopup="dialog" onClick={() => onDelete(item)} className="rn-btn w-full text-danger">
            <Trash2 aria-hidden /> Delete…
          </button>
        )}
      </Section>
    </div>
  );
}
