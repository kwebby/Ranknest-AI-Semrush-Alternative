/** Spreading map pins that overlap at the current zoom. Client-safe, no DOM. */

/**
 * Pins closer than `gap` pixels are pushed apart, a little at a time, until none overlap (or after a
 * bounded number of rounds), so each moves as little as it can. Your own pin (`anchor`) never moves:
 * pins under it are pushed clear of it. Each result says whether the pin moved, so the map can draw a
 * thin line to its true place. Deterministic: the same pins give the same layout.
 */
export function spreadPins<T extends { key: string; x: number; y: number }>(items: T[], gap: number, anchor?: { x: number; y: number }): Map<string, { x: number; y: number; moved: boolean }> {
  const pos = items.map((it) => ({ x: it.x, y: it.y }));
  const clear = gap * 1.6;
  for (let round = 0; round < 120; round++) {
    let overlaps = false;
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        let dx = pos[j].x - pos[i].x, dy = pos[j].y - pos[i].y;
        let d = Math.hypot(dx, dy);
        if (d >= gap) continue;
        overlaps = true;
        if (d < 0.01) {
          // On top of each other: part them along a fixed angle of their own.
          const a = (i * 2.399963 + j * 0.7) % (2 * Math.PI);
          dx = Math.cos(a);
          dy = Math.sin(a);
          d = 1;
        }
        const push = (gap - d) / 2 + 0.25;
        pos[i].x -= (dx / d) * push;
        pos[i].y -= (dy / d) * push;
        pos[j].x += (dx / d) * push;
        pos[j].y += (dy / d) * push;
      }
      if (anchor) {
        let dx = pos[i].x - anchor.x, dy = pos[i].y - anchor.y;
        let d = Math.hypot(dx, dy);
        if (d < clear) {
          overlaps = true;
          if (d < 0.01) {
            const a = -Math.PI / 2 + i * 2.399963;
            dx = Math.cos(a);
            dy = Math.sin(a);
            d = 1;
          }
          pos[i].x = anchor.x + (dx / d) * clear;
          pos[i].y = anchor.y + (dy / d) * clear;
        }
      }
    }
    if (!overlaps) break;
  }
  const out = new Map<string, { x: number; y: number; moved: boolean }>();
  items.forEach((it, i) => out.set(it.key, { x: pos[i].x, y: pos[i].y, moved: Math.hypot(pos[i].x - it.x, pos[i].y - it.y) > 1.5 }));
  return out;
}
