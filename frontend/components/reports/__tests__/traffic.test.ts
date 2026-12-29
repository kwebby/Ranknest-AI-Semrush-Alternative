// The traffic reports' shared rules (components/data/traffic.ts): bubbles never overlap or leave
// their box and keep their areas, and filtering sources never invents or loses sessions.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GaPageRow } from "@/lib/reports/types";
import { packCircles, pagesFor, sessionsFrom } from "@/components/data/traffic";

describe("packCircles", () => {
  const cases: [string, number[], number, number][] = [
    ["the sample AI sources", [612, 268, 147, 88, 54, 17], 848, 190],
    ["one very big source", [9000, 12, 9, 4, 1], 848, 190],
    ["twelve equal sources in a narrow box", Array(12).fill(10), 320, 190],
    ["a single source", [5], 600, 120],
  ];
  for (const [name, values, width, height] of cases) {
    it(`keeps every bubble apart and inside the box: ${name}`, () => {
      const circles = packCircles(values, width, height);
      assert.equal(circles.length, values.length);
      circles.forEach((c, i) => {
        assert.ok(c.x - c.r >= -0.01 && c.x + c.r <= width + 0.01 && c.y - c.r >= -0.01 && c.y + c.r <= height + 0.01, `bubble ${i} leaves the box`);
        circles.slice(i + 1).forEach((d) => assert.ok(Math.hypot(c.x - d.x, c.y - d.y) >= c.r + d.r - 0.01, "two bubbles overlap"));
      });
    });
  }

  it("gives a bubble an area in proportion to its sessions", () => {
    const [a, b] = packCircles([400, 100], 600, 200);
    assert.ok(Math.abs((a.r * a.r) / (b.r * b.r) - 4) < 0.001);
  });

  it("draws nothing without data or a size", () => {
    assert.deepEqual(packCircles([], 600, 200), []);
    assert.deepEqual(packCircles([0, 0], 600, 200), []);
    assert.deepEqual(packCircles([5], 0, 200), []);
  });
});

describe("landing pages", () => {
  const pages: GaPageRow[] = [
    { page: "/a", total: 30, sources: [{ source: "x.example", sessions: 20 }, { source: "chatgpt.com", sessions: 10 }] },
    { page: "/b", total: 40, sources: [{ source: "chatgpt.com", sessions: 40 }] },
    { page: "/c", total: 25, sources: [{ source: "x.example", sessions: 25 }] },
  ];

  it("counts one source's sessions to a page", () => {
    assert.equal(sessionsFrom(pages[0], "chatgpt.com"), 10);
    assert.equal(sessionsFrom(pages[2], "chatgpt.com"), 0);
  });

  it("counts only the sources kept, drops empty pages and puts the busiest first", () => {
    const sites = pagesFor(pages, (source) => source.endsWith(".example"));
    assert.deepEqual(sites.map((p) => [p.page, p.total]), [["/c", 25], ["/a", 20]]);
  });

  it("splits the sessions without losing any", () => {
    const sum = (list: GaPageRow[]) => list.reduce((s, p) => s + p.total, 0);
    const sites = pagesFor(pages, (source) => source.endsWith(".example"));
    const others = pagesFor(pages, (source) => !source.endsWith(".example"));
    assert.equal(sum(sites) + sum(others), sum(pages));
  });
});
