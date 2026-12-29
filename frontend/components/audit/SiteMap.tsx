"use client";

import { useMemo, useState } from "react";
import { MARK, moveBetweenMarks, useShort, useTip, useWidth } from "@/components/reports/kit";
import { splitSmall, treemap } from "@/components/reports/treemap";
import { Segmented } from "@/components/v2/Segmented";
import type { AuditPage } from "@/lib/audit/types";
import { BUCKET_LABELS } from "./AuditParts";
import { BucketKeys, ClickMap } from "./CrawlMap";
import { pageName, pageSections, pathOf } from "./pageMap";
import { LitNote, PageFilters, PagesTable } from "./PagesTab";
import { loadsNormally, pluralOf } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The site map: every crawled page on one picture, with the pages table under it. Two layouts:
 *
 *   By section  a tile for each page, grouped by its part of the site. The area is its Link Score, and
 *               the colour is its GEO score or how many issues it has.
 *   Crawl map   the crawled links, by clicks from the homepage (ClickMap)
 *
 * The filters and the highlighted issue are shared with Crawled Pages. They fade pages on the map and
 * leave them out of the table. Picking a page on either one selects it on both.
 */

type Layout = "sections" | "clicks";
type Tint = "geo" | "issues";

const RAMP = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];
const geoStep = (score: number): number => (score < 60 ? 0 : score < 75 ? 1 : score < 85 ? 2 : score < 95 ? 3 : 4);
const GEO_STEPS = ["Under 60", "60 to 74", "75 to 84", "85 to 94", "95 and up"];
const ISSUE_STEPS = ["No issues", "1", "2", "3", "4 or more"];

/** More tiles than this would be too small to point at. */
const MAX_TILES = 400;
const HEAD = 20;
const LINE = 13;

/** Whether a name fits a tile in whole words, leaving a line for its number. 11 px letters are about 6.2 px wide. */
function fits(name: string, width: number, height: number): boolean {
  const per = Math.floor((width - 14) / 6.2);
  let lines = 1;
  let used = 0;
  for (const word of name.split(" ")) {
    if (word.length > per) return false;
    if (used && used + 1 + word.length > per) {
      lines += 1;
      used = word.length;
    } else used += (used ? 1 : 0) + word.length;
  }
  return (lines + 1) * LINE <= height - 10;
}

/** Every page has some area, even with a Link Score of 0. */
const weight = (p: AuditPage): number => Math.max(12, p.linkScore);

export function SiteMap() {
  const { report, matchesPage, openSection, pageByUrl } = useReport();
  const [layout, setLayout] = useState<Layout>("sections");
  const [tint, setTint] = useState<Tint>("geo");
  const graph = report.internalLinks.graph;
  return (
    <>
      <section aria-label="Filter pages" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label="Layout"
              size="sm"
              options={[
                { value: "sections", label: "By section" },
                { value: "clicks", label: "Crawl map" },
              ]}
              value={layout}
              onChange={setLayout}
            />
            {layout === "sections" && (
              <Segmented
                label="Colour by"
                size="sm"
                options={[
                  { value: "geo", label: "GEO score" },
                  { value: "issues", label: "Issues" },
                ]}
                value={tint}
                onChange={setTint}
              />
            )}
          </div>
          <button type="button" onClick={() => openSection("pages")} className="rn-btn rn-btn-quiet rn-btn-sm">
            Open Crawled Pages
          </button>
        </div>
        <PageFilters />
      </section>

      {layout === "sections" ? (
        <SectionMap tint={tint} />
      ) : (
        <section aria-label="Crawl Map" className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs">
          <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h2 className="font-semibold text-ink">
              Crawl Map{" "}
              <span className="ml-1.5 text-[11px] font-normal text-ink2">
                {pluralOf(graph.nodes.length, "page", "pages")}, {pluralOf(graph.edges.length, "internal link", "internal links")}
              </span>
            </h2>
            <BucketKeys />
          </div>
          <ClickMap
            graph={graph}
            fades={(url) => {
              const page = pageByUrl.get(url);
              return !!page && !matchesPage(page);
            }}
          />
        </section>
      )}

      <LitNote />
      <PagesTable />
    </>
  );
}

function SectionMap({ tint }: { tint: Tint }) {
  const { report, matchesPage, hintsOf, lit, isLit, picked, pick } = useReport();
  const { pages } = report;
  const short = useShort();
  const tip = useTip();
  const [box, width] = useWidth();
  const height = short ? 280 : 380;

  const { groups, left } = useMemo(() => {
    const { shown, rest } = splitSmall(pages, weight, MAX_TILES, 0);
    const sections = pageSections(shown).map((s) => ({ ...s, total: s.pages.reduce((sum, p) => sum + weight(p), 0) }));
    sections.sort((a, b) => b.total - a.total);
    return {
      left: rest.length,
      groups: treemap(sections, (s) => s.total, width, height).map((g) => ({
        section: g.item,
        x: g.x,
        y: g.y,
        w: g.w,
        tiles: treemap([...g.item.pages].sort((a, b) => weight(b) - weight(a)), weight, g.w, Math.max(0, g.h - HEAD)).map((t) => ({ ...t, x: t.x + g.x, y: t.y + g.y + HEAD })),
      })),
    };
  }, [pages, width, height]);

  const tiles = groups.flatMap((g) => g.tiles);
  const chosen = picked?.kind === "page" ? picked.url : null;
  const entry = tiles.some((t) => t.item.url === chosen) ? chosen : tiles[0]?.item.url;
  const steps = tint === "geo" ? GEO_STEPS : ISSUE_STEPS;

  return (
    <section aria-label="Pages by section" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="font-semibold text-ink">
          {left ? `The ${MAX_TILES} pages with the highest Link Scores` : "Every page"}, coloured by {tint === "geo" ? "its GEO score" : "how many issues it has"}
        </h2>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink2">
          {steps.map((label, i) => (
            <li key={label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden className="h-3 w-4 rounded-[2px] border border-line2" style={{ backgroundColor: RAMP[i] }} />
              {label}
            </li>
          ))}
        </ul>
      </div>
      <div ref={box}>
        <div
          ref={tip.box}
          role="group"
          aria-label={`Pages by section. ${groups.map((g) => `${g.section.label}: ${pluralOf(g.section.pages.length, "page", "pages")}`).join(". ")}`}
          onKeyDown={moveBetweenMarks}
          className="relative"
          style={{ height }}
        >
          {groups.map((g) => (
            <span key={g.section.key} aria-hidden className="absolute truncate pr-2 text-[11px] leading-5" style={{ left: g.x, top: g.y, width: g.w, height: HEAD }}>
              <span className="font-medium text-ink">{g.section.label}</span> <span className="text-ink2">{pluralOf(g.section.pages.length, "page", "pages")}</span>
            </span>
          ))}
          {tiles.map(({ item: page, x, y, w, h }) => {
            const hints = hintsOf(page);
            const normal = loadsNormally(page.bucket);
            const step = tint === "geo" ? geoStep(page.geoScore) : Math.min(4, hints.length);
            const value = normal ? String(tint === "geo" ? page.geoScore : hints.length) : page.bucket === "blocked" ? "Blocked" : String(page.statusCode || "No answer");
            const on = page.url === chosen;
            const hit = isLit(page);
            const faded = !on && (!matchesPage(page) || (!!lit && !hit));
            const name = pageName(page.url);
            return (
              <button
                key={page.url}
                type="button"
                data-mark
                tabIndex={page.url === entry ? 0 : -1}
                aria-pressed={on}
                aria-label={`${pathOf(page.url)}, ${BUCKET_LABELS[page.bucket]}, GEO score ${page.geoScore}, ${pluralOf(hints.length, "issue", "issues")}${hit ? ", has the highlighted issue" : ""}`}
                onClick={() => pick({ kind: "page", url: page.url })}
                {...tip.on({
                  title: pathOf(page.url),
                  rows: [
                    ["Status", BUCKET_LABELS[page.bucket]],
                    ["Link Score", String(page.linkScore)],
                    ["GEO score", String(page.geoScore)],
                    ["Issues", String(hints.length)],
                  ],
                })}
                className={`absolute flex flex-col items-start overflow-hidden rounded-[3px] border-2 px-1 py-0.5 text-left text-[11px] leading-[13px] hover:opacity-100! focus-visible:opacity-100! ${normal ? "" : "border-dashed"} ${MARK}`}
                style={{
                  left: x,
                  top: y,
                  width: Math.max(0, w - 2),
                  height: Math.max(0, h - 2),
                  opacity: faded ? 0.25 : 1,
                  backgroundColor: normal ? RAMP[step] : "var(--panel)",
                  color: normal && step > 2 ? "var(--on-acc)" : "var(--ink)",
                  borderColor: on || hit ? "var(--ink)" : normal ? "transparent" : "var(--ink3)",
                }}
              >
                {/* Only what fits: the rest is in the tooltip, the table and the details panel. */}
                {fits(name, w, h) && <span className="font-medium">{name}</span>}
                {h > 18 && w > value.length * 7 + 10 && <span>{value}</span>}
              </button>
            );
          })}
          {tip.card}
        </div>
      </div>
      <p className="text-[11px] leading-4 text-ink2">
        A bigger tile has a higher Link Score (internal PageRank). Dashed tiles are broken, redirected or blocked. Faded tiles don&rsquo;t match the filter or the highlighted issue.
        {left > 0 && ` ${pluralOf(left, "page", "pages")} with lower Link Scores ${left === 1 ? "is" : "are"} only in the table. ${report.pages.length.toLocaleString("en-US")} were crawled.`}
      </p>
    </section>
  );
}
