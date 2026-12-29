// The Trends page's extra views (the stream, momentum and the treemap), its pictures, and the
// details panel's fields. All pure.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { TrendItem } from "@/lib/trends/types";
import { momentum, shadeOf, stream, treemap } from "../extra";
import { detailFields } from "../fields";
import { trendPicture } from "../picture";
import { trendActionItem } from "../trendActions";

const NOW = Date.UTC(2026, 11, 1, 12);
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const item = (id: string, over: Partial<TrendItem> = {}): TrendItem => ({ id, source: "news", title: id, ...over });

describe("pictures", () => {
  it("never come straight from another site: one on the web comes through the app", () => {
    // Only the browser has the key those addresses need (lib/pictures tests), so there's none here.
    for (const src of ["https://img.example.com/a.jpg", "http://img.example.com/a.jpg", "//cdn.example.com/a.jpg"]) assert.equal(trendPicture(src), null, src);
    for (const src of ["", null, undefined, "http://127.0.0.1:7171/api/cron", "http://127.0.0.1:7171/./api/cron", "/%2e/api/cron", "/api/trends?q=x", "http://nas.local/a.png", "javascript:alert(1)", "data:text/html;base64,PHA+", "/\\evil.example/a.png"]) assert.equal(trendPicture(src), null, String(src));
  });

  it("show when the image is in the address itself, or in this app", () => {
    for (const src of ["data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,iVBORw0KGgo=", "/api/thumbs/file?name=1.png"]) assert.equal(trendPicture(src), src);
  });
});

describe("the AI analysis window", () => {
  it("never fetches a site's icon: every icon and every mention of a site in it is untrusted", () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../TrendAnalysisModal.tsx"), "utf8");
    const icons = src.match(/<(SiteIcon|SiteText|Site)\b[^>]*>/g) ?? [];
    assert.ok(icons.length >= 6, `${icons.length} found`);
    for (const tag of icons) assert.match(tag, /\suntrusted\b/, tag);
    assert.ok(!/<Publisher\b/.test(src), "Publisher loads the icon of the address it's given");
  });
});

describe("the stream", () => {
  it("is newest first, in groups by age, once each, and counts what it leaves out", () => {
    const list = [item("day", { publishedAt: ago(600) }), item("new", { publishedAt: ago(5) }), item("old", { publishedAt: ago(60 * 24 * 30) }), item("none"), item("new", { publishedAt: ago(5) }), item("new", { source: "rss", publishedAt: ago(59) })];
    const all = stream(list, NOW, 20);
    assert.deepEqual(all.groups.map((g) => [g.label, g.items.map((i) => `${i.source} ${i.id}`)]), [
      ["Last hour", ["news new", "rss new"]],
      ["Last 24 hours", ["news day"]],
      ["Before that", ["news old"]],
    ]);
    assert.deepEqual([all.hidden, all.undated], [0, 1]);
    const some = stream(list, NOW, 2);
    assert.equal(some.hidden, 2);
    assert.equal(some.groups.length, 1);
  });

  it("puts something dated slightly ahead of this clock in the newest group, instead of losing it", () => {
    assert.deepEqual(stream([item("ahead", { publishedAt: ago(-3) })], NOW, 20).groups.map((g) => g.label), ["Last hour"]);
  });
});

describe("momentum", () => {
  it("is searches an hour since each started, for trending searches only", () => {
    const rows = momentum(
      [
        item("slow", { source: "trends", metricValue: 100_000, publishedAt: ago(60 * 20) }),
        item("fast", { source: "trends", metricValue: 50_000, publishedAt: ago(60 * 2) }),
        item("just started", { source: "trends", metricValue: 1_000, publishedAt: ago(1) }),
        item("no time", { source: "trends", metricValue: 9_000_000 }),
        item("a story", { metricValue: 9_000_000, publishedAt: ago(60) }),
      ],
      NOW,
    );
    assert.deepEqual(rows.map((r) => [r.item.id, Math.round(r.perHour)]), [["fast", 25_000], ["slow", 5_000], ["just started", 1_000]]);
  });

  it("shades by size", () => {
    assert.deepEqual([500, 2_000, 10_000, 20_000, 100_000].map(shadeOf), [0, 1, 2, 3, 4]);
  });
});

describe("the treemap", () => {
  it("fills the box exactly, in proportion, with nothing overlapping", () => {
    const values = [25_000, 14_000, 10_000, 6_000, 5_000, 2_500, 2_000, 1_900, 1_000, 900, 300, 100];
    const total = values.reduce((a, b) => a + b, 0);
    const tiles = treemap(values, 800, 400);
    assert.deepEqual(tiles.map((t) => t.index), values.map((_, i) => i));
    tiles.forEach((t, i) => {
      assert.ok(Math.abs(t.w * t.h - (values[i] / total) * 320_000) < 1, `area ${i}`);
      assert.ok(t.x >= -0.01 && t.y >= -0.01 && t.x + t.w <= 800.01 && t.y + t.h <= 400.01, `inside ${i}`);
      for (const u of tiles.slice(0, i)) {
        const overlap = Math.min(t.x + t.w, u.x + u.w) - Math.max(t.x, u.x) > 0.01 && Math.min(t.y + t.h, u.y + u.h) - Math.max(t.y, u.y) > 0.01;
        assert.ok(!overlap, `${i} and ${u.index}`);
      }
    });
    assert.deepEqual(treemap([], 800, 400), []);
    assert.deepEqual(treemap([1], 0, 400), []);
  });
});

describe("the details panel", () => {
  it("shows the row actions' own fields, without blanks, and yes or no in words", () => {
    const post = item("p", { source: "x", authorName: "Sam", subtitle: "@sam", verified: true, stats: { likes: 1200 }, snippet: "Hello" });
    assert.deepEqual(detailFields(trendActionItem(post)), [["Author", "Sam (@sam)"], ["Verified", "Yes"], ["Likes", "1,200"]]);
    const search = item("t", { source: "trends", metric: "2000+ searches", related: [{ title: "Story" }] });
    const labels = detailFields(trendActionItem(search, { country: "Canada" }, 3)).map(([label]) => label);
    assert.deepEqual(labels, ["Rank", "Signal", "Country"], "why it's popular has its own section");
  });
});
