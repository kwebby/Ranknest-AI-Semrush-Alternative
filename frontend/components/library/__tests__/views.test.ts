// What the Library may load, and its added views. A picture's address is saved data, so only the
// app's own saved files may reach an <img>: a browser reads "/./api/cron" as "/api/cron", and
// loading it would run it. Checked in the helpers, and in the HTML the components make. Then the
// "Where it came from" filter, the timeline's weeks and days, and the pictures' shapes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LibraryItem } from "@/lib/library/types";
import * as f from "../format";
import { LargeCover, LargeImage, TilePreview } from "../Previews";
import { LibraryViewBody, SECTION_VIEWS } from "../LibraryViews";

const GOOD = "/api/carousels/img?name=a.png";
const BAD = [
  "/api/cron",
  "/./api/cron",
  "/%2e%2e/api/cron",
  "/api/library/file/../../cron",
  "/api/library/file/../cron",
  "//evil.example/a.png",
  "/\\evil.example/a.png",
  "https://evil.example/a.png",
  "javascript:alert(1)",
];

const item = (over: Partial<LibraryItem>): LibraryItem => ({
  key: "library:1",
  source: "library",
  id: "1",
  seq: 1,
  scope: "example.com",
  property: null,
  kind: "image",
  title: "A file",
  origin: "upload",
  sourceKind: null,
  sourceId: null,
  fileName: null,
  mime: null,
  bytes: null,
  url: null,
  href: null,
  cover: null,
  preview: {},
  meta: {},
  status: "ready",
  pinned: false,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
/** Every address the HTML would load a picture from, as it's read (not escaped). */
const sources = (out: string) => [...out.matchAll(/(?:src|srcset|href)="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&")).filter((s) => !s.startsWith("/api/site-icon"));

describe("pictures", () => {
  it("only lets the app's own saved files, and pictures in the address itself, be loaded", () => {
    assert.equal(f.libraryPicture(GOOD), GOOD);
    assert.equal(f.libraryPicture("http://localhost:7171/api/carousels/img?name=a.png"), GOOD, "saved with an older port");
    assert.equal(f.libraryPicture("data:image/png;base64,xx"), "data:image/png;base64,xx");
    for (const bad of [...BAD, "", null, undefined]) assert.equal(f.libraryPicture(bad), null, String(bad));
  });

  it("keeps them out of a set of pictures", () => {
    assert.deepEqual(f.collectionOf({ images: [...BAD, GOOD], count: 9 }), { images: [GOOD], count: 9 });
    assert.equal(f.collectionOf({ images: BAD, count: 9 }), null);
  });

  it("never puts one in a tile, a cover, a large image or any view", () => {
    for (const bad of BAD) {
      const files = [
        item({ cover: bad, url: bad }),
        item({ key: "library:2", kind: "pdf", cover: bad }),
        item({ key: "carousel:3", source: "carousel", origin: "carousel", cover: bad, preview: { images: [bad, bad], count: 2 } }),
      ];
      const out = [
        ...files.map((i) => html(createElement(TilePreview, { item: i }))),
        html(createElement(LargeCover, { src: bad, title: "A file" })),
        html(createElement(LargeImage, { src: bad, title: "A file" })),
        ...f.LIBRARY_SECTIONS.flatMap((s) => SECTION_VIEWS[s.key]).map((v) =>
          html(createElement(LibraryViewBody, { view: v.value, items: files, now: 0, on: null, onPick: () => {}, onDelete: () => {} })),
        ),
      ].join("");
      assert.deepEqual(sources(out).filter((s) => s.includes("cron") || s.includes("evil") || s.startsWith("javascript")), [], bad);
    }
  });

  it("still shows the real ones", () => {
    assert.ok(sources(html(createElement(LargeImage, { src: GOOD, title: "A file" }))).includes(GOOD));
    assert.ok(sources(html(createElement(TilePreview, { item: item({ cover: GOOD }) }))).includes(GOOD));
  });
});

describe("where it came from", () => {
  const all = f.sectionByKey("all");
  const url = (key: string, section = all) => f.listUrl(section, { from: f.fromByKey(key) });

  it("asks the API, so it covers files that aren't loaded yet", () => {
    assert.equal(url("audit"), "/api/library?source=library&origin=audit");
    assert.equal(url("flow"), "/api/library?origin=flow");
    assert.equal(url("thumbnail", f.sectionByKey("images")), "/api/library?kind=image&origin=thumbnail");
  });

  it("tells uploads from X Master's files, which are stored as uploads too", () => {
    assert.equal(url("x"), "/api/library?source=x-asset");
    assert.equal(url("upload"), "/api/library?source=library&origin=upload");
  });

  it("doesn't change the Carousels tab, or anything for a choice it doesn't know", () => {
    assert.equal(url("upload", f.sectionByKey("carousels")), "/api/library?kind=image%2Cpdf&origin=carousel");
    assert.equal(f.fromByKey("nonsense"), null);
    assert.equal(f.listUrl(all, { from: null }), "/api/library");
  });
});

describe("timeline", () => {
  it("groups by week and day without losing or repeating a file, and keeps their order", () => {
    const at = (iso: string, kind: LibraryItem["kind"] = "md") => item({ key: iso, kind, createdAt: iso });
    const files = [at("2026-12-01T10:00:00"), at("2026-12-01T09:00:00", "pdf"), at("2026-11-30T09:00:00"), at("2026-11-28T09:00:00"), at("nonsense")];
    const weeks = f.timelineOf(files);
    assert.deepEqual(
      weeks.map((w) => [w.label, w.count, w.days.map((d) => [d.label, d.items.length])]),
      [
        ["29 Nov to 5 Dec 2026", 3, [["Tue, 1 Dec", 2], ["Mon, 30 Nov", 1]]],
        ["22 to 28 Nov 2026", 1, [["Sat, 28 Nov", 1]]],
      ],
    );
    assert.deepEqual(weeks.flatMap((w) => w.days.flatMap((d) => d.items.map((i) => i.key))), files.slice(0, 4).map((i) => i.key));
  });

  it("has a column for every kind of file", () => {
    const kinds = ["pdf", "csv", "zip", "image", "doc", "md", "html"] as const;
    const lanes = new Set(f.TIMELINE_LANES.map((l) => l.key));
    for (const kind of kinds) assert.ok(lanes.has(f.laneOf({ kind })), kind);
  });
});

describe("shapes", () => {
  it("names the usual shapes, allows for rounding, and puts the rest in order", () => {
    assert.deepEqual(
      [[1280, 720], [1080, 1080], [1080, 1350], [1080, 1920], [1366, 768], [2000, 500], [300, 2000], [0, 0]].map(([w, h]) => f.shapeOf(w, h)),
      ["16:9", "1:1", "4:5", "9:16", "16:9", "Other, wide", "Other, tall", "No preview"],
    );
  });
});

describe("views", () => {
  it("opens every tab on Tiles, and offers each view once", () => {
    for (const s of f.LIBRARY_SECTIONS) {
      const views = SECTION_VIEWS[s.key].map((v) => v.value);
      assert.equal(views[0], "tiles", s.key);
      assert.equal(new Set(views).size, views.length, s.key);
    }
  });
});
