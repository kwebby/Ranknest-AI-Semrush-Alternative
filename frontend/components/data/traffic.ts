/**
 * What the three traffic reports (/reports/ai-traffic, /social-traffic and /referrals) and their
 * charts share. No React, so it can be tested by itself.
 */

import type { AiDetection, GaPageRow, GaSourceRow } from "@/lib/reports/types";
import { BRAND_ICONS } from "@/lib/brand-icons";

export type SourceTrafficKind = "ai" | "social" | "referral";

/** What's selected: a source, or one of the user's landing pages. */
export interface TrafficPick {
  kind: "source" | "page";
  key: string;
}

/** A source as the tables name it: its platform's name, or the site itself. */
export const sourceName = (row: Pick<GaSourceRow, "source" | "brand">): string => (row.brand && BRAND_ICONS[row.brand]?.label) || String(row.source);

/**
 * Who called a source an AI assistant. Only ever added to the AI table.
 *
 * GA4 grew its own AI Assistant channel on 2026-05-13 but has never published the list
 * behind it, and the label doesn't exist on older data, so RanknestAI still runs its own
 * referrer classifier and reports the union. This is how a reader tells one from
 * the other instead of assuming Google vouched for every row.
 */
export const DETECTION_LABEL: Record<AiDetection, { text: string; hint: string }> = {
  google: {
    text: "Google",
    hint: "GA4 tags this source ai-assistant. RanknestAI's own referrer list doesn't recognise it.",
  },
  both: {
    // Deliberately a claim about the SOURCE, not about the sessions in this row. The row
    // carries the source's full session count across every medium, while GA4's label
    // applies only to the sessions it actually tagged — for a source with pre-May-2026
    // history those are different numbers, and the badge must not imply otherwise.
    text: "Both",
    hint: "GA4 tags this source ai-assistant, and RanknestAI recognises the referrer too. The counts here are all sessions from this source, not only the ones GA4 tagged.",
  },
  ranknest: {
    text: "RanknestAI",
    hint: "RanknestAI recognised this referrer. GA4 did not tag it ai-assistant — either it predates 2026-05-13 or this assistant isn't on Google's list.",
  },
  unknown: {
    text: "Unconfirmed",
    hint: "RanknestAI recognised this referrer. GA4's own label couldn't be read for this window, so we can't say whether Google tags it too.",
  },
};

/** Sessions from one source to one landing page. */
export const sessionsFrom = (page: GaPageRow, source: string): number =>
  page.sources.reduce((sum, entry) => (entry.source === source ? sum + entry.sessions : sum), 0);

/** The pages with only these sources' sessions counted, most sessions first. Pages left with none are dropped. */
export function pagesFor(pages: readonly GaPageRow[], keep: (source: string) => boolean): GaPageRow[] {
  return pages
    .map((page) => {
      const sources = page.sources.filter((entry) => keep(entry.source));
      return { ...page, sources, total: sources.reduce((sum, entry) => sum + entry.sessions, 0) };
    })
    .filter((page) => page.total > 0)
    .sort((a, b) => b.total - a.total);
}

export interface Circle {
  x: number;
  y: number;
  r: number;
}

/** How much smaller than the biggest bubble the smallest may be drawn, so it can still be seen and clicked. */
const LEAST = 0.15;

/**
 * Packs circles into a W by H box, biggest in the middle, without any overlapping. Each one's area
 * matches its value (down to LEAST). Give it the values biggest first.
 */
export function packCircles(values: readonly number[], width: number, height: number, gap = 4): Circle[] {
  const top = values[0];
  if (!top || top <= 0 || width <= 0 || height <= 0) return [];
  const unit = 100;
  const space = gap * (unit / (height / 2));
  // Wide boxes get a wide cluster: each circle is placed along a spiral stretched sideways.
  const stretch = Math.max(1, Math.min(3.5, (0.8 * width) / height));
  const placed: Circle[] = [];
  for (const value of values) {
    const r = unit * Math.max(LEAST, Math.sqrt(Math.max(0, value) / top));
    let x = 0;
    let y = 0;
    for (let t = 0; placed.some((c) => Math.hypot(c.x - x, c.y - y) < c.r + r + space); t += 0.12) {
      x = 5 * t * Math.cos(t) * stretch;
      y = 5 * t * Math.sin(t);
    }
    placed.push({ x, y, r });
  }
  const left = Math.min(...placed.map((c) => c.x - c.r));
  const right = Math.max(...placed.map((c) => c.x + c.r));
  const up = Math.min(...placed.map((c) => c.y - c.r));
  const down = Math.max(...placed.map((c) => c.y + c.r));
  const scale = Math.min(width / (right - left), height / (down - up));
  const offX = (width - (right - left) * scale) / 2;
  const offY = (height - (down - up) * scale) / 2;
  return placed.map((c) => ({ x: (c.x - left) * scale + offX, y: (c.y - up) * scale + offY, r: c.r * scale }));
}
