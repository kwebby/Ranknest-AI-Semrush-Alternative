"use client";

import type { BacklinkNetworkNode } from "@/lib/backlinks/types";
import { Key, MARK, moveBetweenMarks, useTip, useWidth } from "@/components/reports/kit";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { Picked } from "@/components/serp/parts";
import { networkNodeItem } from "./items";
import { spamWord } from "./marks";

/**
 * The network graph: the analyzed site with its top referring domains around it. A dot's size is its
 * Domain Rating and its colour is its spam score, and the table beside it has both numbers. Picking a
 * dot picks its row there. It draws what came with the report.
 */

export const pickNode = (n: BacklinkNetworkNode): Picked => ({
  id: `n:${n.domain}`,
  kind: "Referring domain",
  site: n.domain,
  item: networkNodeItem(n),
});

const HEIGHT = 300;
/** Room in the middle for the analyzed site's name. */
const CENTRE = 46;
/** The angle between neighbours that spreads any number of dots evenly. */
const GOLDEN = 2.39996323;

const tone = (spam: number) => (spam >= 30 ? "var(--bad)" : spam >= 10 ? "var(--mid)" : "var(--ok)");

export function NetworkMap({ target, nodes, picked, onPick }: { target: string; nodes: BacklinkNetworkNode[]; picked: string | null; onPick: (picked: Picked) => void }) {
  const [box, width] = useWidth();
  const tip = useTip();
  const cx = width / 2;
  const cy = HEIGHT / 2;
  const reachX = Math.min(cx - 22, 230);
  const reachY = cy - 20;
  const placed = nodes.map((node, i) => {
    const angle = GOLDEN * i;
    const out = Math.sqrt((i + 1) / nodes.length);
    return {
      node,
      x: cx + Math.cos(angle) * (CENTRE + 18 + (reachX - CENTRE - 18) * out),
      y: cy + Math.sin(angle) * (CENTRE + (reachY - CENTRE) * out),
      size: 10 + (Math.max(0, Math.min(100, node.rank)) / 100) * 18,
    };
  });
  const entry = placed.find((p) => `n:${p.node.domain}` === picked) ?? placed[0];

  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-3">
      <div ref={tip.box} className="relative">
        <div ref={box} className="relative overflow-hidden" style={{ height: HEIGHT }}>
          {width > 0 && (
            <>
              <svg aria-hidden width={width} height={HEIGHT} className="absolute inset-0">
                {placed.map((p) => (
                  <line key={p.node.domain} x1={cx} y1={cy} x2={p.x} y2={p.y} className="stroke-line2" strokeWidth={1} />
                ))}
              </svg>
              <div role="group" aria-label={`The top ${nodes.length} sites that link to ${target}`} onKeyDown={moveBetweenMarks}>
                {placed.map((p) => {
                  const { node } = p;
                  const pick = pickNode(node);
                  const on = picked === pick.id;
                  return (
                    <button
                      key={node.domain}
                      type="button"
                      data-mark
                      tabIndex={entry === p ? 0 : -1}
                      aria-pressed={on}
                      aria-label={`${node.domain}: Domain Rating ${node.rank}, spam ${node.spam}, ${spamWord(node.spam)}`}
                      onClick={() => onPick(pick)}
                      {...tip.on({
                        title: node.domain,
                        rows: [
                          ["Domain Rating", String(node.rank)],
                          ["Spam", `${node.spam}, ${spamWord(node.spam)}`],
                        ],
                      })}
                      className={`absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full ${on ? "z-[1]" : ""} ${MARK}`}
                      style={{ left: p.x, top: p.y }}
                    >
                      <span
                        aria-hidden
                        className={`block shrink-0 rounded-full ${on ? "ring-2 ring-ink ring-offset-1 ring-offset-panel" : "ring-2 ring-panel"}`}
                        style={{ width: p.size, height: p.size, backgroundColor: tone(node.spam) }}
                      />
                    </button>
                  );
                })}
              </div>
              <span
                className="absolute flex max-w-[160px] -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-md border border-acc bg-tint px-2 py-1 text-xs font-medium text-ink"
                style={{ left: cx, top: cy }}
              >
                <SiteIcon site={target} size={14} />
                <span className="truncate">{target}</span>
              </span>
            </>
          )}
        </div>
        {tip.card}
      </div>
      <div className="flex flex-wrap justify-center gap-x-4 gap-y-1">
        <Key shape="dot" color="var(--ok)">Clean</Key>
        <Key shape="dot" color="var(--mid)">Medium</Key>
        <Key shape="dot" color="var(--bad)">Toxic</Key>
        <span className="text-[11px] text-ink2">Bigger: higher Domain Rating</span>
      </div>
    </div>
  );
}
