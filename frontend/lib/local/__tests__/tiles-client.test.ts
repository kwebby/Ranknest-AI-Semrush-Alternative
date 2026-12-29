// The client side of the Google map tiles (components/local/map/tiles.ts): which tiles cover a map and where
// they go, the viewport sent for the copyright, and that a tile's address always carries this browser's
// picture key (and is null on the server). Pure functions; a stand-in window and document for the key.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { tileSrc, tilesFor, viewportOf, zoomOf, attributionOf, GOOGLE_ATTRIBUTION } = await import("@/components/local/map/tiles");
const { fitView, mercX, mercY, EARTH } = await import("@/components/local/map/projection");

const AUSTIN = { lat: 30.2672, lng: -97.7431 };
const WORLD = 2 * Math.PI * EARTH;
/** The view at a zoom (fractional) centred on a place. */
const viewAt = (p: { lat: number; lng: number }, zoom: number) => ({ cx: mercX(p.lng), cy: mercY(p.lat), k: (256 * 2 ** zoom) / WORLD });

function inBrowser<T>(run: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const keep = { window: g.window, document: g.document };
  const store = new Map<string, string>();
  g.window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }, crypto: globalThis.crypto, location: { port: "7171" } };
  g.document = { set cookie(_v: string) { /* kept by the browser */ } };
  try {
    return run();
  } finally {
    Object.assign(g, keep);
    if (!keep.window) delete g.window;
    if (!keep.document) delete g.document;
  }
}

describe("tile addresses", () => {
  it("are null on the server, and carry this browser's picture key in it", () => {
    assert.equal(tileSrc(14, 3755, 6770, "light"), null);
    const src = inBrowser(() => tileSrc(14, 3755, 6770, "dark"));
    assert.match(src ?? "", /^\/api\/local\/tile\?z=14&x=3755&y=6770&theme=dark&k=[0-9a-f]{32}$/);
  });
});

describe("which tiles cover a map", () => {
  const box = { width: 1440, height: 900 };

  it("covers the whole map with no gap or overlap between tiles", () => {
    for (const zoom of [11.2, 13, 13.4, 14.6, 16.49]) {
      const { z, tiles } = tilesFor(viewAt(AUSTIN, zoom), box);
      assert.equal(z, Math.round(zoom));
      assert.ok(Math.min(...tiles.map((t) => t.left)) <= 0 && Math.max(...tiles.map((t) => t.left + t.width)) >= box.width, `z${zoom} covers the width`);
      assert.ok(Math.min(...tiles.map((t) => t.top)) <= 0 && Math.max(...tiles.map((t) => t.top + t.height)) >= box.height, `z${zoom} covers the height`);
      const at = new Map(tiles.map((t) => [`${t.x}/${t.y}`, t]));
      for (const t of tiles) {
        assert.ok([t.left, t.top, t.width, t.height].every(Number.isInteger));
        const right = at.get(`${t.x + 1}/${t.y}`), below = at.get(`${t.x}/${t.y + 1}`);
        if (right) assert.equal(right.left, t.left + t.width, "meets the tile on its right");
        if (below) assert.equal(below.top, t.top + t.height, "meets the tile below");
        assert.ok(Math.abs(t.width - 256 * 2 ** (zoom - z)) <= 1 && Math.abs(t.height - 256 * 2 ** (zoom - z)) <= 1);
      }
      assert.ok(tiles.every((t) => t.src === null), "no address on the server");
    }
  });

  it("puts the tile under a place where the map puts the place", () => {
    const view = viewAt(AUSTIN, 15.3), { z, tiles } = tilesFor(view, box);
    const n = 2 ** z, r = (AUSTIN.lat * Math.PI) / 180;
    const fx = ((AUSTIN.lng + 180) / 360) * n, fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
    const t = tiles.find((q) => q.x === Math.floor(fx) && q.y === Math.floor(fy))!;
    // The place is in the middle of the map; inside its tile at the same fraction.
    assert.ok(Math.abs(t.left + (fx - Math.floor(fx)) * t.width - box.width / 2) < 1.5);
    assert.ok(Math.abs(t.top + (fy - Math.floor(fy)) * t.height - box.height / 2) < 1.5);
  });

  it("stops at the highest zoom there are tiles for, and wraps across the date line", () => {
    const capped = tilesFor(viewAt(AUSTIN, 18), box, { maxZoom: 16 });
    assert.equal(capped.z, 16);
    assert.ok(capped.tiles.every((t) => Math.abs(t.width - 1024) <= 1 && Math.abs(t.height - 1024) <= 1));
    const wrap = tilesFor({ cx: WORLD / 2, cy: 0, k: (256 * 4) / WORLD }, { width: 600, height: 400 });
    assert.equal(wrap.z, 2);
    assert.ok(wrap.tiles.every((t) => t.x >= 0 && t.x < 4));
    assert.ok(wrap.tiles.some((t) => t.x === 0) && wrap.tiles.some((t) => t.x === 3));
    assert.equal(new Set(wrap.tiles.map((t) => t.key)).size, wrap.tiles.length);
    assert.ok(tilesFor(viewAt(AUSTIN, 0.2), { width: 3000, height: 3000 }).tiles.every((t) => t.y >= 0 && t.y < 2 ** t.z));
    assert.ok(tilesFor(viewAt(AUSTIN, 14), { width: 20_000, height: 20_000 }).tiles.length <= 150, "a safety limit");
  });

  it("follows the maps' own fitted view (LocalMap's fitView)", () => {
    const view = fitView(AUSTIN, 5, { width: 980, height: 640 }, 24, 40);
    const zoom = zoomOf(view);
    assert.ok(zoom > 11 && zoom < 14, `a 5 km map is about zoom 12–13 (${zoom.toFixed(2)})`);
    assert.ok(tilesFor(view, { width: 980, height: 640 }).tiles.length <= 24);
  });
});

describe("the viewport for the copyright", () => {
  it("gives the map's edges in degrees and its zoom, inside Google's ranges", () => {
    const v = viewportOf(viewAt(AUSTIN, 13), { width: 1440, height: 900 });
    assert.equal(v.zoom, 13);
    assert.ok(v.north > AUSTIN.lat && v.south < AUSTIN.lat && v.east > AUSTIN.lng && v.west < AUSTIN.lng);
    assert.ok(Math.abs((v.east - v.west) - (1440 / (256 * 2 ** 13)) * 360) < 1e-4);
    const world = viewportOf({ cx: 0, cy: 0, k: 256 / WORLD }, { width: 2000, height: 2000 });
    assert.ok(world.north < 90 && world.south > -90 && world.east < 180 && world.west > -180);
    assert.equal(attributionOf(null), GOOGLE_ATTRIBUTION);
    assert.equal(attributionOf("Map data ©2026 Google"), "Google Maps · Map data ©2026 Google");
  });
});
