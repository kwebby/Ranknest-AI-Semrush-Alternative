// The Local map's Web Mercator view arithmetic (components/local/map/projection.ts): the centre lands in
// the middle, a ground kilometre is the same on screen east-west and north-south, zoom keeps the point
// under the cursor, and the scale bar picks a round distance. Pure functions.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CENTER } from "./fixtures";

const { fitPoints, fitView, panBy, pxPerKm, scaleBar, toScreen, zoomAt } = await import("../../../../components/local/map/projection");
const { offset } = await import("../geometry");

const box = { width: 800, height: 500 };
const near = (a: number, b: number, eps = 0.5) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

describe("map projection", () => {
  it("fits the span into the smaller side, centred", () => {
    const v = fitView(CENTER, 3, box, 24);
    const [x, y] = toScreen(v, box, CENTER.lat, CENTER.lng);
    near(x, 400);
    near(y, 250);
    // 3 km north lands 250 - 24 px up
    const [, yn] = toScreen(v, box, offset(CENTER, 0, 3).lat, CENTER.lng);
    near(250 - yn, 226, 1);
    near(pxPerKm(v, CENTER.lat), 226 / 3, 0.5);
  });

  it("keeps a ground kilometre the same size both ways (north is up)", () => {
    const v = fitView(CENTER, 5, box);
    const [x0, y0] = toScreen(v, box, CENTER.lat, CENTER.lng);
    const e = offset(CENTER, 2, 0), n = offset(CENTER, 0, 2);
    const [xe] = toScreen(v, box, e.lat, e.lng);
    const [, yn] = toScreen(v, box, n.lat, n.lng);
    near(xe - x0, y0 - yn, 0.6);
    assert.ok(yn < y0, "north is up");
  });

  it("zooms around the cursor, within limits, and pans by pixels", () => {
    const fit = fitView(CENTER, 3, box);
    const p = offset(CENTER, 1, 1);
    const [px, py] = toScreen(fit, box, p.lat, p.lng);
    const z = zoomAt(fit, box, 2, px, py, fit);
    const [qx, qy] = toScreen(z, box, p.lat, p.lng);
    near(qx, px, 0.01);
    near(qy, py, 0.01);
    assert.ok(Math.abs(z.k / fit.k - 2) < 1e-9);
    assert.equal(zoomAt(fit, box, 1e6, 0, 0, fit).k, fit.k * 12, "no closer than 12×");
    assert.equal(zoomAt(fit, box, 1e-6, 0, 0, fit).k, fit.k / 4, "no further than ¼");
    const moved = panBy(fit, 30, -20);
    const [mx, my] = toScreen(moved, box, CENTER.lat, CENTER.lng);
    near(mx, 430, 0.01);
    near(my, 230, 0.01);
  });

  it("fits east–west and north–south spans separately, below room kept for the controls", () => {
    const wide = { width: 800, height: 300 };
    const v = fitView(CENTER, { x: 8, y: 2 }, wide, 24, 40);
    const [x0, y0] = toScreen(v, wide, CENTER.lat, CENTER.lng);
    near(x0, 400);
    near(y0, 150 + 20, 0.01);
    const east = offset(CENTER, 8, 0), north = offset(CENTER, 0, 2);
    const [xe] = toScreen(v, wide, east.lat, east.lng);
    const [, yn] = toScreen(v, wide, north.lat, north.lng);
    assert.ok(xe <= 800 - 24 + 0.5, "8 km east fits");
    assert.ok(yn >= 40 + 24 - 0.5, "2 km north fits below the controls");
    // One number still means the same each way.
    assert.deepEqual(fitView(CENTER, 3, box), fitView(CENTER, { x: 3, y: 3 }, box));
  });

  it("fits a set of places by their own bounding box, below the controls, not a circle around one", () => {
    const wide = { width: 720, height: 300 };
    // You at the top, competitors spread to the south-east: the view centres on them all.
    const pts = [CENTER, offset(CENTER, 1, -3), offset(CENTER, 4, -5), offset(CENTER, -1, -2)];
    const v = fitPoints(pts, wide, 32, 40)!;
    for (const p of pts) {
      const [x, y] = toScreen(v, wide, p.lat, p.lng);
      assert.ok(x >= 32 - 0.5 && x <= 720 - 32 + 0.5, `x ${x} inside`);
      assert.ok(y >= 40 + 32 - 0.5 && y <= 300 - 32 + 0.5, `y ${y} inside, below the controls`);
    }
    // The tighter side touches its padding: the places fill the map.
    const ys = pts.map((p) => toScreen(v, wide, p.lat, p.lng)[1]);
    near(Math.max(...ys) - Math.min(...ys), 300 - 40 - 64, 1);
    // A couple of places close together aren't zoomed in to street level.
    const tight = fitPoints([CENTER, offset(CENTER, 0.05, 0.05)], wide, 32, 40, 1.5)!;
    assert.ok(pxPerKm(tight, CENTER.lat) <= (300 - 40 - 64) / 1.5 + 0.5);
    assert.equal(fitPoints([], wide), null);
    // Room kept at the bottom too (the scale bar and the map credit): every place stays above it.
    const both = fitPoints(pts, wide, 28, 40, 1.5, 22)!;
    const ys2 = pts.map((p) => toScreen(both, wide, p.lat, p.lng)[1]);
    assert.ok(Math.min(...ys2) >= 40 + 28 - 0.5, "below the controls");
    assert.ok(Math.max(...ys2) <= 300 - 22 - 28 + 0.5, "above the credit");
    near(Math.max(...ys2) - Math.min(...ys2), 300 - 40 - 22 - 56, 1);
  });

  it("labels the scale bar with a round distance", () => {
    assert.deepEqual(scaleBar(90), { km: 1, px: 90, label: "1 km" });
    assert.equal(scaleBar(900).label, "100 m");
    assert.equal(scaleBar(18).label, "5 km");
  });
});
