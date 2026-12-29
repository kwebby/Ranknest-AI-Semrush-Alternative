"use client";

import { useMemo, useState } from "react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Figure, Figures } from "@/components/reports/kit";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { StatusMark } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import { buildAltTextPrompt } from "@/lib/llm-prompt/audit";
import type { AuditReport } from "@/lib/audit/types";
import { webAddress } from "./pageMap";
import { TABLE, URL_TH, EmptySection, MoreRows, PickRow, TablePanel, UrlCell, pluralOf, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * Every image the crawl saw, deduped by src. Alt coverage is the point: it is both an accessibility
 * failure and the only text signal an image carries.
 *
 * The crawler has always collected `images`; nothing ever rendered them.
 */
type ImageRow = AuditReport["images"]["rows"][number];

const MAX_ROWS = 300;

const SORT: SortColumns<ImageRow> = {
  src: (r) => r.src,
  // Missing alt prints as "Missing", so it sorts with the empty ones at the bottom.
  alt: (r) => (r.missingAlt ? null : r.alt),
  uses: (r) => r.uses,
};

/**
 * The image's full address, or null for one written into the page (data:). The crawl keeps `src` as the
 * page wrote it, so it's often only a path.
 */
const addressOf = (row: ImageRow): string | null => webAddress(row.src, row.firstSeenOn);

const imageItem = (row: ImageRow): RowActionItem => ({
  source: "Site audit (images)",
  // An inlined data: URI would make a note of pure base64.
  title: row.src.startsWith("data:") ? "Inline data: image" : row.src,
  fields: [
    ["Alt text", row.missingAlt ? "Missing" : row.alt || "Empty (decorative)"],
    ["Uses", row.uses],
    ["First seen on", row.firstSeenOn],
  ],
  url: addressOf(row),
});

export function ImagesTab() {
  const { report } = useReport();
  const [onlyMissing, setOnlyMissing] = useState(false);
  const { images } = report;

  const rows = useMemo(() => (onlyMissing ? images.rows.filter((r) => r.missingAlt) : images.rows), [images.rows, onlyMissing]);
  // Sorted before the 300-row cut, so the first 300 are the true top of the list.
  const sort = useTableSort(rows, SORT);

  if (!images.total) {
    return (
      <EmptySection title="No images found">
        The crawl recorded no images. If yours are injected client-side, turn on JavaScript rendering in Audit settings.
      </EmptySection>
    );
  }

  return (
    <>
      <Figures label="Images">
        <Figure label="Unique images">{formatNumber(images.total)}</Figure>
        <Figure label="Missing alt text">{formatNumber(images.missingAlt)}</Figure>
        <Figure label='Decorative (alt="")'>{formatNumber(images.emptyAlt)}</Figure>
      </Figures>

      <TablePanel
        title="Images"
        note={pluralOf(rows.length, "image", "images")}
        actions={
          <>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={onlyMissing}
                onChange={(e) => setOnlyMissing(e.target.checked)}
                className="size-3.5 accent-acc focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
              />
              Only images missing alt ({formatNumber(images.missingAlt)})
            </label>
            <LlmPromptButton
              siteUrl={report.siteUrl}
              disabled={!images.missingAlt}
              disabledReason="Every image has alt text"
              hint="Every image missing alt text, as a Markdown prompt that asks for the alt text — for ChatGPT, Claude, a coding agent or a writer"
              build={() => buildAltTextPrompt(report)}
            />
            <ExportMenu
              name="audit-images"
              disabled={!rows.length}
              getData={() => ({
                headers: ["Image", "Alt text", "Missing alt", "Uses", "First seen on"],
                rows: rows.map((row) => [row.src, row.alt ?? "", row.missingAlt ? "yes" : "no", row.uses, row.firstSeenOn]),
              })}
            />
          </>
        }
        footer={<MoreRows shown={MAX_ROWS} total={rows.length} />}
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="src" className={URL_TH}>Image</SortableTh>
              <SortableTh sort={sort} col="alt" className="min-w-56">Alt text</SortableTh>
              <SortableTh sort={sort} col="uses" align="right" className="text-right">Uses</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, MAX_ROWS).map((row) => (
              <PickRow key={row.src} id={`row:images:${row.src}`}>
                <UrlCell url={addressOf(row) ?? ""} title={row.src} pick={() => rowPick("images", row.src, imageItem(row))}>
                  {row.src.startsWith("data:") ? "Inline data: image" : row.src}
                </UrlCell>
                <td className="max-w-0">
                  {row.missingAlt ? (
                    <StatusMark tone="bad">Missing</StatusMark>
                  ) : row.alt ? (
                    <span className="block truncate" title={row.alt}>
                      {row.alt}
                    </span>
                  ) : (
                    <span className="text-ink2">Empty (decorative)</span>
                  )}
                </td>
                <td className="text-right text-ink2">{formatNumber(row.uses)}</td>
                <RowActionsCell item={() => imageItem(row)} />
              </PickRow>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="border-t border-line px-5 py-8 text-center text-xs text-ink2">Every image has alt text.</p>}
      </TablePanel>
    </>
  );
}
