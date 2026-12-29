"use client";

import { useMemo } from "react";
import { MARK, moveBetweenMarks, useWidth } from "@/components/reports/kit";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { PLATFORM_LABEL, type VisPlatform } from "@/lib/geo/visibility/types";
import { MapStage } from "./MapStage";
import { EDGE, TOP_ROOM, curve, linkWidth, spread, stack, type MapPage, type MapPlatform, type PagesMapModel, type Size } from "./pagesMap";
import { PlatformIcon, fmt, plural } from "./ui";

/**
 * Your pages joined to the platforms that cite them: a thicker line means more citations. Picking a
 * page or a platform colours its lines. The arrow keys move between the boxes, which are one Tab stop.
 */

export type MapPick = { kind: "page"; id: string } | { kind: "platform"; platform: VisPlatform };

interface Layout extends Size {
  pageWidth: number;
  pageHeight: number;
  platformLeft: number;
  platformWidth: number;
  platformHeight: number;
  pageTop: (i: number) => number;
  platformTop: (i: number) => number;
  widest: number;
}

function Boxes({ model, picked, onPick, at, compact }: { model: PagesMapModel; picked: MapPick | null; onPick: (pick: MapPick) => void; at: Layout; compact?: boolean }) {
  const most = Math.max(1, ...model.links.map((l) => l.citations));
  const lit = (l: { page: string; platform: VisPlatform }) => (picked?.kind === "page" ? picked.id === l.page : picked?.platform === l.platform);
  const links = useMemo(() => [...model.links].sort((a, b) => Number(lit(a)) - Number(lit(b))), [model, picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const pageAt = new Map(model.pages.map((p, i) => [p.id, i]));
  const platformAt = new Map(model.platforms.map((p, i) => [p.platform, i]));
  const isPage = (p: MapPage) => picked?.kind === "page" && picked.id === p.id;
  const isPlatform = (p: MapPlatform) => picked?.kind === "platform" && picked.platform === p.platform;
  const anyOn = model.pages.some(isPage) || model.platforms.some(isPlatform);
  const box = (on: boolean) =>
    `absolute flex items-center gap-2 rounded-md border px-2.5 text-left text-xs text-ink ${MARK} ${on ? "border-acc bg-tint ring-1 ring-acc" : "border-line2 bg-panel hover:border-ink3"}`;

  return (
    <>
      <svg aria-hidden width={at.width} height={at.height} className="pointer-events-none absolute top-0 left-0">
        {links.map((l) => {
          const on = lit(l);
          const y1 = at.pageTop(pageAt.get(l.page)!) + at.pageHeight / 2;
          const y2 = at.platformTop(platformAt.get(l.platform)!) + at.platformHeight / 2;
          return (
            <path
              key={`${l.page} ${l.platform}`}
              d={curve(at.pageWidth, y1, at.platformLeft, y2)}
              fill="none"
              stroke={on ? "var(--acc)" : "var(--line2)"}
              strokeWidth={linkWidth(l.citations, most, at.widest)}
              className="pointer-events-[stroke]"
            >
              <title>{`${model.pages[pageAt.get(l.page)!].label}, ${PLATFORM_LABEL[l.platform]}: ${plural(l.citations, "citation")}`}</title>
            </path>
          );
        })}
      </svg>
      {model.pages.map((p, i) => {
        const on = isPage(p);
        const about = p.keywords === null ? "" : plural(p.keywords, "keyword");
        return (
          <button
            key={p.id}
            type="button"
            data-mark
            tabIndex={on || (!anyOn && i === 0) ? 0 : -1}
            aria-pressed={on}
            aria-label={`${p.label}: ${plural(p.citations, "citation")}${about ? `, ${about}` : ""}`}
            title={`${p.url ?? p.label}: ${plural(p.citations, "citation")}${about ? `, ${about}` : ""}`}
            onClick={() => onPick({ kind: "page", id: p.id })}
            className={box(on)}
            style={{ left: 0, top: at.pageTop(i), width: at.pageWidth, height: at.pageHeight }}
          >
            {p.url && <SiteIcon site={p.url} size={compact ? 14 : 16} />}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={`truncate ${compact ? "" : "font-medium"}`}>{p.label}</span>
              {!compact && about && <span className="text-[11px] leading-4 text-ink2">{about}</span>}
            </span>
            {compact && about && <span className="shrink-0 text-[11px] text-ink2">{about}</span>}
            <span className={`shrink-0 font-semibold tabular-nums ${compact ? "" : "text-[15px]"}`}>{fmt(p.citations)}</span>
          </button>
        );
      })}
      {model.platforms.map((p, i) => {
        const on = isPlatform(p);
        return (
          <button
            key={p.platform}
            type="button"
            data-mark
            tabIndex={on ? 0 : -1}
            aria-pressed={on}
            aria-label={`${PLATFORM_LABEL[p.platform]}: ${plural(p.citations, "citation")} of ${plural(p.pages, "page")}`}
            title={`${PLATFORM_LABEL[p.platform]}: ${plural(p.citations, "citation")} of ${plural(p.pages, "page")}`}
            onClick={() => onPick({ kind: "platform", platform: p.platform })}
            className={`${box(on)} ${on ? "" : "bg-raise!"}`}
            style={{ left: at.platformLeft, top: at.platformTop(i), width: at.platformWidth, height: at.platformHeight }}
          >
            <PlatformIcon platform={p.platform} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">{PLATFORM_LABEL[p.platform]}</span>
              <span className="truncate text-[11px] leading-4 text-ink2">Cites {plural(p.pages, "page")}</span>
            </span>
            <span className="shrink-0 text-[15px] font-semibold tabular-nums">{fmt(p.citations)}</span>
          </button>
        );
      })}
    </>
  );
}

interface MapProps {
  model: PagesMapModel;
  picked: MapPick | null;
  onPick: (pick: MapPick) => void;
}

const LABEL = "Map from your pages to the platforms that cite them";

/** The map above the table: its most-cited pages, as tall as they need. */
export function SmallMap({ model, picked, onPick }: MapProps) {
  const [box, width] = useWidth();
  const ROW = 26;
  const GAP = 8;
  const PLATFORM = 44;
  const height = Math.max(model.pages.length * (ROW + GAP) - GAP, model.platforms.length * (PLATFORM + 8) - 8);
  const platformWidth = Math.min(220, Math.max(170, width * 0.28));
  const pageWidth = Math.max(200, width - platformWidth - Math.min(150, Math.max(90, width * 0.16)));
  return (
    <div className="px-4 py-3">
      <div ref={box} role="group" aria-label={LABEL} onKeyDown={moveBetweenMarks} className="relative" style={{ height }}>
        {width > 0 && (
          <Boxes
            compact
            model={model}
            picked={picked}
            onPick={onPick}
            at={{
              width,
              height,
              pageWidth,
              pageHeight: ROW,
              platformLeft: width - platformWidth,
              platformWidth,
              platformHeight: PLATFORM,
              pageTop: stack(model.pages.length, ROW, GAP, height),
              platformTop: spread(model.platforms.length, PLATFORM, height),
              widest: 10,
            }}
          />
        )}
      </div>
    </div>
  );
}

const PAGE = 46;
const PAGE_GAP = 12;

/** As wide as the window has room for, so it only has to move up and down, and as tall as its pages need. */
export function bigMapSize(model: PagesMapModel, box: Size): Size {
  return {
    width: Math.max(620, Math.min(1000, box.width - 40)),
    height: Math.max(model.pages.length * (PAGE + PAGE_GAP) - PAGE_GAP, model.platforms.length * (PAGE + 16) - 16),
  };
}

/** The Map view: up to 30 pages, each big enough to read. */
export function BigMap({ model, picked, onPick }: MapProps) {
  return (
    <MapStage label={LABEL} map={(box) => bigMapSize(model, box)} className="h-[clamp(320px,62vh,620px)]">
      {({ width, height }, box) => {
        // All the platforms are in view when the map opens, however many pages there are below.
        const reach = Math.min(height, Math.max(box.height - TOP_ROOM - EDGE, model.platforms.length * (PAGE + 16) - 16));
        const platformWidth = Math.round(Math.min(230, width * 0.31));
        return (
          <div onKeyDown={moveBetweenMarks} className="contents">
            <Boxes
              model={model}
              picked={picked}
              onPick={onPick}
              at={{
                width,
                height,
                pageWidth: Math.round(width * 0.46),
                pageHeight: PAGE,
                platformLeft: width - platformWidth,
                platformWidth,
                platformHeight: PAGE + 4,
                pageTop: stack(model.pages.length, PAGE, PAGE_GAP, height),
                platformTop: spread(model.platforms.length, PAGE + 4, reach),
                widest: 12,
              }}
            />
          </div>
        );
      }}
    </MapStage>
  );
}
