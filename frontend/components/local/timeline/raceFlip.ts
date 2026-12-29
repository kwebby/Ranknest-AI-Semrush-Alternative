/**
 * The arithmetic behind RaceList's moving rows (FLIP), kept apart from the DOM so it can be tested.
 *
 * Positions are remembered as layout positions (offsetTop, which ignores transforms), never as where a
 * row is drawn mid-animation, so animations can't compound. A row whose layout place changed slides from
 * where it is drawn right now (its old place plus whatever its running slide still adds) to its new place;
 * a row whose place didn't change keeps its running slide. The caller cancels a row's running animation
 * before starting its new one, so a row never has more than one.
 */

export interface FlipRow {
  key: string;
  /** Layout position from the list's top (no transforms). */
  top: number;
  /** Where it's drawn now, running animations included, from the list's top. */
  drawn: number;
  /** The bar's value now (0–1). */
  value: number;
  /** The bar's drawn width now, as a share of its track (0–1). */
  drawnValue: number;
}

export interface Remembered {
  top: number;
  value: number;
}

export interface FlipPlan {
  key: string;
  /** Cancel what runs on the row and slide from this many px off its place to it (0: just cancel), or null to leave it. */
  move: number | null;
  /** Grow or shrink the bar from → to (0–1), or null to leave it. */
  bar: [from: number, to: number] | null;
  /** A row that wasn't there before: fade it in. */
  enter: boolean;
}

/** What the rows are: a new key starts the animations, the same key (a parent re-rendering) doesn't. */
export const raceKey = (rows: readonly { key: string; value: number }[]): string => rows.map((r) => `${r.key}:${r.value.toFixed(4)}`).join("|");

export function planFlip(rows: readonly FlipRow[], before: ReadonlyMap<string, Remembered>): { plans: FlipPlan[]; next: Map<string, Remembered> } {
  const next = new Map<string, Remembered>();
  const plans: FlipPlan[] = [];
  for (const r of rows) {
    next.set(r.key, { top: r.top, value: r.value });
    const was = before.get(r.key);
    if (!was) {
      plans.push({ key: r.key, move: null, bar: null, enter: before.size > 0 });
      continue;
    }
    // What a running slide adds right now; the old place drawn the same way is where the eye sees it.
    const running = r.drawn - r.top;
    const from = was.top + running - r.top;
    // Its place moved: whatever runs on it was measured from the old place, so it's replaced (by nothing
    // when the row is already drawn where it now belongs).
    const move = Math.abs(was.top - r.top) > 0.5 ? (Math.abs(from) > 0.5 ? from : 0) : null;
    const bar = Math.abs(was.value - r.value) > 1e-4 ? ([r.drawnValue, r.value] as [number, number]) : null;
    if (move !== null || bar !== null) plans.push({ key: r.key, move, bar, enter: false });
  }
  return { plans, next };
}
