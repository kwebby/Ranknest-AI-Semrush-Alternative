// The map grid's pins and panels drawn to HTML (react-dom/server): every pin a user can act on is a
// named button ("Row 2, column 4: rank 3"), not-found reads "20+", waiting and failed points say so,
// the business's own point is marked, the preview draws no buttons, the point panel lists the top 20
// with "You", and the points table has a row per point. No network, no database.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const { GridLayer, valueAt } = await import("../GridLayer");
const rankScale = await import("../rankScale");
const { PointInspector, ScanPanel } = await import("../Inspector");
const { PointsTable, pointRows } = await import("../PointsTable");
const { gridPoints } = await import("@/lib/local/grid/geometry");
const { toScreen, fitView } = await import("../../map/projection");

const center = { lat: 30.2672, lng: -97.7431 };
const YOU = "1001", A = "2002", B = "3003";
const place = (cid: string, name: string) => ({ cid, placeId: null, name, category: "Dentist", categories: ["Dentist"], address: null, city: null, region: null, countryCode: null, lat: null, lng: null, rating: 4.5, reviews: 10, phone: null, url: null, domain: null, claimed: null, photos: null, priceLevel: null, openNow: null });

const points = gridPoints(center, 3, 2, "square").map((p, i) => ({
  ...p,
  tag: null,
  taskId: null,
  status: i === 8 ? ("failed" as const) : i === 7 ? ("posted" as const) : ("done" as const),
  // the centre: you first; ring 1: you third, then not found
  cids: i >= 7 ? null : i === 0 ? [YOU, A, B] : i < 4 ? [A, B, YOU] : [A, B],
  cost: 0,
  note: i === 8 ? "DataForSEO: 40501 Invalid Field." : null,
  postedAt: null,
}));
const data = { v: 1 as const, keyword: "dentist", size: 3, radiusKm: 2, shape: "square" as const, queue: "live" as const, zoom: 14, languageCode: "en", center, cid: YOU, points, places: { [YOU]: place(YOU, "Bright Smile Dental"), [A]: place(A, "Lakeside Dental"), [B]: place(B, "Congress Dental") }, approved: 0.02 };

const box = { width: 600, height: 400 };
const view = fitView(center, 2.3, box);
const map = { box, view, at: (lat: number, lng: number) => toScreen(view, box, lat, lng), pxPerKm: 80, reduced: true };
const svg = (el: React.ReactElement) => renderToStaticMarkup(createElement("svg", null, el));

describe("grid pins", () => {
  it("names every pin with its point and rank, shows 20+ for not found, and marks waiting and failed points", () => {
    const html = svg(createElement(GridLayer, { map, data, subject: YOU, dropKey: "x" }));
    const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(labels.length, 9, "one button per point");
    assert.ok(labels.includes("Row 2, column 2: rank 1"), labels.join(" | "));
    assert.ok(labels.some((l) => /^Row \d, column \d: rank 3$/.test(l)));
    assert.ok(labels.some((l) => /: not in the top 20$/.test(l)));
    assert.ok(labels.some((l) => /: waiting for the result$/.test(l)));
    assert.ok(labels.some((l) => /: no result$/.test(l)));
    assert.match(html, />20\+</);
    assert.equal((html.match(/role="button"/g) ?? []).length, 9);
    assert.ok(html.includes('stroke="var(--acc)"'), "the business's own point has its ring");
  });

  it("colours pins green to red by position, puts a crown on every #1, and keeps the number on the pin", () => {
    const html = svg(createElement(GridLayer, { map, data, subject: YOU, dropKey: "x" }));
    // #1 at the centre: strong green, white number, a crown (Lucide's outline, filled gold).
    assert.match(html, /fill="#137a3d"/);
    assert.equal((html.match(/fill="#f2b705" stroke="#5c4200"/g) ?? []).length, 1, "one crown: the only #1");
    assert.match(html, /fill="#5b3a3e"/, "not in the top 20: the dark step");
    assert.match(html, />20\+</);
    const { levelOf } = rankScale;
    assert.deepEqual([1, 3, 4, 7, 8, 10, 11, 15, 16, 20, null].map(levelOf), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 0]);
  });

  it("shows another business's ranks when it's the subject, and names it", () => {
    const html = svg(createElement(GridLayer, { map, data, subject: A, subjectName: "Lakeside Dental", dropKey: "x" }));
    assert.ok(html.includes("Row 2, column 2: Lakeside Dental: rank 2"));
    assert.equal(valueAt(points[1], A), 1);
  });

  it("draws the preview as dots with no buttons, and the radar only while running (not with reduced motion)", () => {
    const preview = svg(createElement(GridLayer, { map, data, subject: YOU, dropKey: "p", preview: true }));
    assert.doesNotMatch(preview, /role="button"/);
    assert.equal((preview.match(/<circle/g) ?? []).length, 9);
    const running = svg(createElement(GridLayer, { map, data, subject: YOU, dropKey: "x", running: true }));
    assert.match(running, /stroke-dasharray="3 6"/, "the scan's outline");
    assert.doesNotMatch(running, /animateTransform/, "no sweep with reduced motion");
    const moving = svg(createElement(GridLayer, { map: { ...map, reduced: false }, data, subject: YOU, dropKey: "x", running: true }));
    assert.match(moving, /animateTransform/);
    assert.doesNotMatch(moving, /Gradient|url\(#sweep/, "the sweep is a flat wedge, no gradient");
    assert.match(moving, /fill="var\(--acc\)" fill-opacity="0.14"/);
  });

  it("draws heat as flat cells in the heatmap colours, darker for better ranks, without gradients", () => {
    const html = svg(createElement(GridLayer, { map, data, subject: YOU, dropKey: "x", heat: true }));
    assert.doesNotMatch(html, /Gradient/);
    const cells = [...html.matchAll(/<rect[^>]*fill="var\(--h(\d)\)"/g)].map((m) => Number(m[1]));
    assert.equal(cells.length, 7, "one cell per point with a result");
    assert.ok(cells.includes(4) && cells.includes(1), "top 3 is darkest (--h4), not found lightest (--h1)");
  });

  it("puts a ghost ring where a rank moved 5 or more when comparing", () => {
    const before = { ...data, points: points.map((p, i) => (i === 1 ? { ...p, cids: [A, B, "x", "y", "z", "w", "v", YOU] } : p)) };
    const after = { ...data, points: points.map((p, i) => (i === 1 ? { ...p, cids: [YOU, A] } : p)) };
    const html = svg(createElement(GridLayer, { map, data: after, subject: YOU, dropKey: "x", compare: { from: before, t: 1 } }));
    assert.equal((html.match(/stroke-dasharray="3 3"/g) ?? []).length, 1);
  });
});

describe("grid panels and table", () => {
  it("lists a point's top 20 with You marked", () => {
    const html = renderToStaticMarkup(createElement(PointInspector, { data, point: points[1], you: { cid: YOU, name: "Bright Smile Dental" }, subject: YOU, onPreview: () => {}, onShow: () => {}, onClose: () => {} }));
    assert.match(html, /You&#x27;re #3 here/);
    assert.match(html, />You</);
    assert.equal((html.match(/<li>/g) ?? []).length, 3);
  });

  it("keeps the number of a rank whose place has no id", () => {
    const gap = { ...points[1], cids: [A, "", YOU] };
    const html = renderToStaticMarkup(createElement(PointInspector, { data, point: gap, you: { cid: YOU, name: "Bright Smile Dental" }, subject: YOU, onPreview: () => {}, onShow: () => {}, onClose: () => {} }));
    assert.match(html, /You&#x27;re #3 here/);
    assert.match(html, />2<\/span>(<\/span>)?<span[^>]*>A place without an id</);
    assert.equal((html.match(/<li/g) ?? []).length, 3);
  });

  it("says why a point has no result", () => {
    const html = renderToStaticMarkup(createElement(PointInspector, { data, point: points[8], you: { cid: YOU, name: "Bright Smile Dental" }, subject: YOU, onPreview: () => {}, onShow: () => {}, onClose: () => {} }));
    assert.match(html, /No result here/);
    assert.match(html, /40501/);
  });

  it("shows the scan's details and who wins it", () => {
    const run = { id: "r", businessId: "b", kind: "grid" as const, label: "dentist", status: "done" as const, cost: 0.018, data, note: null, createdAt: new Date().toISOString(), finishedAt: null };
    const html = renderToStaticMarkup(createElement(ScanPanel, { run, you: { cid: YOU, name: "Bright Smile Dental" }, subject: YOU, onPreview: () => {}, onShow: () => {} }));
    assert.match(html, /Who wins this scan/);
    assert.match(html, /Lakeside Dental/);
    assert.match(html, /7 of 9/, "points back");
    assert.match(html, /\$0\.018/);
  });

  it("has a row per point with the leader there", () => {
    const rows = pointRows(data, YOU, null, YOU);
    assert.equal(rows.length, 9);
    assert.equal(rows.find((r) => r.key === "r2c2")?.leaderIsYou, true);
    const html = renderToStaticMarkup(createElement(PointsTable, { rows, who: "You", compared: null, selectedKey: null, hoverKey: null, onSelect: () => {}, onHover: () => {} }));
    assert.equal((html.match(/<tr/g) ?? []).length, 10);
    assert.match(html, /Your rank/);
    assert.match(html, /Lakeside Dental/);
  });
});
