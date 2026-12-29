// RaceList's moving rows (timeline/raceFlip.ts), run against a pretend page with a clock: rows slide to their
// new places, a parent re-rendering with the same rows starts nothing, a reorder mid-slide starts from where
// the row is drawn and never stacks a second animation on a row, and when the time is up every row is at its
// place with nothing left running. (Before this, places were read mid-slide and offsets compounded.)
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { planFlip, raceKey } = await import("../../timeline/raceFlip");
type Remembered = { top: number; value: number };

const ROW = 40, MS = 700;

/** A pretend list: layout places by order, and each row's running slide and bar animation on a clock. */
function page() {
  let now = 0;
  const slides = new Map<string, { from: number; start: number }[]>();
  const bars = new Map<string, { from: number; to: number; start: number }[]>();
  let before = new Map<string, Remembered>();
  let lastKey: string | null = null;
  let starts = 0, most = 0;
  const live = <T extends { start: number }>(list: T[] | undefined) => (list ?? []).filter((a) => now - a.start < MS);
  const offset = (key: string) => live(slides.get(key)).reduce((s, a) => s + a.from * (1 - (now - a.start) / MS), 0);
  const width = (key: string, value: number) => {
    const a = live(bars.get(key))[0];
    return a ? a.from + (a.to - a.from) * ((now - a.start) / MS) : value;
  };
  let rows: { key: string; value: number }[] = [];
  return {
    at: (t: number) => (now = t),
    /** One render of RaceList with these rows: its layout effect runs only when the rows changed. */
    render(next: { key: string; value: number }[]) {
      const key = raceKey(next);
      const widths = new Map(rows.map((r) => [r.key, width(r.key, r.value)]));
      rows = next;
      if (key === lastKey) return;
      lastKey = key;
      const measured = next.map((r, i) => ({ key: r.key, top: i * ROW, drawn: i * ROW + offset(r.key), value: r.value, drawnValue: widths.get(r.key) ?? r.value }));
      const { plans, next: kept } = planFlip(measured, before);
      before = kept;
      for (const p of plans) {
        if (p.move !== null) {
          // Cancel what's running on the row, then start one slide (none when it's already in place).
          slides.set(p.key, p.move ? [{ from: p.move, start: now }] : []);
          if (p.move) starts++;
        }
        if (p.bar) bars.set(p.key, [{ from: p.bar[0], to: p.bar[1], start: now }]);
      }
      for (const r of next) most = Math.max(most, live(slides.get(r.key)).length, live(bars.get(r.key)).length);
    },
    drawn: (key: string) => rows.findIndex((r) => r.key === key) * ROW + offset(key),
    place: (key: string) => rows.findIndex((r) => r.key === key) * ROW,
    running: () => [...slides.values(), ...bars.values()].reduce((n, l) => n + live(l).length, 0),
    get starts() {
      return starts;
    },
    get most() {
      return most;
    },
    get rows() {
      return rows;
    },
  };
}

const order = (keys: string, values: Record<string, number> = {}) => [...keys].map((k) => ({ key: k, value: values[k] ?? 0.5 }));

describe("rows moving between steps", () => {
  it("slide to their new places, and end there with nothing running", () => {
    const p = page();
    p.at(0);
    p.render(order("ABCD"));
    assert.equal(p.starts, 0, "the first render draws, it doesn't animate");
    p.at(1000);
    p.render(order("DABC"));
    // D was drawn at the bottom: it starts there.
    assert.equal(p.drawn("D"), 3 * ROW);
    p.at(1000 + MS);
    for (const r of p.rows) assert.equal(p.drawn(r.key), p.place(r.key));
    assert.equal(p.running(), 0);
  });

  it("start nothing when a parent re-renders with the same rows mid-slide", () => {
    const p = page();
    p.at(0);
    p.render(order("ABCD"));
    p.at(100);
    p.render(order("CABD"));
    const started = p.starts;
    for (let t = 120; t < 700; t += 40) {
      p.at(t);
      p.render(order("CABD"));
    }
    assert.equal(p.starts, started);
    assert.ok(p.most <= 1);
  });

  it("re-ordered again and again mid-slide: one animation per row, never far off, all home at the end", () => {
    const p = page();
    p.at(0);
    p.render(order("ABCDE"));
    const orders = ["EABCD", "EABCD", "BEACD", "BEACD", "DCBEA", "ADCBE", "ADCBE", "EDCBA", "ABCDE", "CABED"];
    let t = 0;
    for (const o of orders) {
      t += 90;
      p.at(t);
      p.render(order(o, { A: (t % 7) / 7, B: 0.3 }));
      // No row is ever drawn further from its place than the list is tall.
      for (const r of p.rows) assert.ok(Math.abs(p.drawn(r.key) - p.place(r.key)) <= 5 * ROW, `${r.key} is ${p.drawn(r.key) - p.place(r.key)} px off`);
    }
    assert.ok(p.most <= 1, `a row had ${p.most} animations at once`);
    p.at(t + MS);
    for (const r of p.rows) assert.equal(p.drawn(r.key), p.place(r.key), `${r.key} ended off its place`);
    assert.equal(p.running(), 0, "animations left running");
  });

  it("a mid-slide reorder starts from where the row is drawn, so it doesn't jump", () => {
    const p = page();
    p.at(0);
    p.render(order("ABC"));
    p.at(10);
    p.render(order("CAB"));
    p.at(10 + MS / 2);
    const seen = p.drawn("C");
    p.render(order("ACB"));
    assert.ok(Math.abs(p.drawn("C") - seen) < 0.001, `C jumped from ${seen} to ${p.drawn("C")}`);
  });

  it("grows a bar from the width it's drawn at", () => {
    const { plans } = planFlip([{ key: "A", top: 0, drawn: 0, value: 0.8, drawnValue: 0.35 }], new Map([["A", { top: 0, value: 0.3 }]]));
    assert.deepEqual(plans, [{ key: "A", move: null, bar: [0.35, 0.8], enter: false }]);
  });

  it("fades in a new row, but not on the first draw", () => {
    assert.equal(planFlip([{ key: "A", top: 0, drawn: 0, value: 1, drawnValue: 1 }], new Map()).plans[0].enter, false);
    assert.equal(planFlip([{ key: "B", top: 40, drawn: 40, value: 1, drawnValue: 1 }], new Map([["A", { top: 0, value: 1 }]])).plans[0].enter, true);
  });
});
