"use client";

import { pathOf } from "@/components/aivis/track/ui";
import { Key, moveBetweenMarks } from "@/components/reports/kit";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { depthText, depthTitle, pageLabel, type Depth } from "./depth";

/** How soon each compared page answers: as bars, and as sheets as tall as the page is long. One scale each: words. */

interface Props {
  depths: Depth[];
  picked: string | null;
  onPick: (url: string) => void;
}

const color = (d: Depth) => (d.page.ours ? "var(--acc)" : "var(--s1)");
const name = (d: Depth) => `${pageLabel(d.page)}, ${pathOf(d.page.url)}: ${depthText(d)}`;

function Legend({ depths, children }: { depths: Depth[]; children: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h3 className="text-xs font-semibold text-ink">{depthTitle(depths)}</h3>
      <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] leading-4 text-ink2">
        {depths.some((d) => d.page.ours) && (
          <Key color="var(--acc)" shape="square">
            Your page
          </Key>
        )}
        <Key color="var(--s1)" shape="square">
          Cited pages
        </Key>
        <span>{children}</span>
      </span>
    </div>
  );
}

const tabStop = (depths: Depth[], d: Depth, i: number, picked: string | null) => (d.page.url === picked || (!depths.some((x) => x.page.url === picked) && i === 0) ? 0 : -1);

export function DepthBars({ depths, picked, onPick }: Props) {
  return (
    <div className="flex flex-col gap-2.5 border-b border-line px-4 py-3">
      <Legend depths={depths}>{"Each bar is the page's length in words. The mark is where it first answers."}</Legend>
      <div role="group" aria-label="How soon each page answers. Use the arrow keys to move." onKeyDown={moveBetweenMarks} className="flex flex-col gap-1.5 text-xs">
        {depths.map((d, i) => {
          const on = d.page.url === picked;
          return (
            <button
              key={d.page.url}
              type="button"
              data-mark
              tabIndex={tabStop(depths, d, i, picked)}
              aria-pressed={on}
              aria-label={name(d)}
              title={name(d)}
              onClick={() => onPick(d.page.url)}
              className={`grid h-6 cursor-pointer grid-cols-[minmax(140px,28%)_minmax(0,1fr)_minmax(150px,auto)] items-center gap-3 rounded px-1 text-left text-ink focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-raise"}`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <SiteIcon site={d.page.url} size={14} />
                <span className={`truncate ${d.page.ours ? "font-semibold" : ""}`}>{pathOf(d.page.url)}</span>
              </span>
              <span aria-hidden className="relative h-3.5">
                <span className="absolute inset-y-0 left-0 rounded-r" style={{ width: `${d.length * 100}%`, backgroundColor: color(d) }} />
                {d.mark !== null && <span className="absolute -inset-y-[3px] w-[3px] rounded-sm bg-ink ring-1 ring-panel" style={{ left: `${d.mark * 100}%` }} />}
              </span>
              <span className="text-[11px] text-ink2 tabular-nums">{depthText(d)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** How tall the longest page is drawn, in px. */
const TALL = 280;
/** The shortest a page is drawn, so its button can still be pressed. */
const SHORT = 14;

export function DepthSheets({ depths, picked, onPick }: Props) {
  return (
    <div className="flex flex-col gap-3 border-b border-line px-4 py-3">
      <Legend depths={depths}>{"Taller means more words. The grey part comes before the answer, which starts at the line."}</Legend>
      <div className="overflow-x-auto pb-1">
        <div role="group" aria-label="How soon each page answers. Use the arrow keys to move." onKeyDown={moveBetweenMarks} className="grid auto-cols-[minmax(128px,1fr)] grid-flow-col gap-4 text-xs">
          {depths.map((d, i) => {
            const on = d.page.url === picked;
            const tall = Math.max(SHORT, Math.round(d.length * TALL));
            const before = d.at === null ? tall : Math.min(tall, Math.round((Math.min(d.words, d.at) / Math.max(1, d.words)) * tall));
            return (
              <button
                key={d.page.url}
                type="button"
                data-mark
                tabIndex={tabStop(depths, d, i, picked)}
                aria-pressed={on}
                aria-label={name(d)}
                title={name(d)}
                onClick={() => onPick(d.page.url)}
                className={`flex min-w-0 cursor-pointer flex-col gap-2 rounded-md border p-2 text-left text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "border-acc bg-tint" : "border-transparent hover:bg-raise"}`}
              >
                <span className="flex w-full min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{pageLabel(d.page)}</span>
                  <span className="flex min-w-0 items-center gap-1 text-[11px] text-ink2">
                    <SiteIcon site={d.page.url} size={14} />
                    <span className="truncate">{pathOf(d.page.url)}</span>
                  </span>
                  <span className="text-[11px] leading-4 text-ink2">{depthText(d)}</span>
                </span>
                <span aria-hidden className="mt-auto flex w-full items-end" style={{ height: TALL }}>
                  <span className="flex w-full flex-col overflow-hidden rounded-sm border border-line2" style={{ height: tall }}>
                    <span className="shrink-0 bg-line" style={{ height: before }} />
                    {d.at !== null && (
                      <span className="min-h-[3px] flex-1 border-t-[3px]" style={{ borderColor: color(d), backgroundColor: `color-mix(in oklab, ${color(d)} 16%, var(--panel))` }} />
                    )}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
