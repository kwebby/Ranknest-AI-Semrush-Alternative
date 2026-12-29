// The file areas are listed by hand in two places: backup FILE_AREAS (+ FileAreaId and
// FILE_AREA_STORAGE) and cleanup's FILE_STORES. When they drift, a folder is cleaned up that no
// backup carries. This test is the thing that notices.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-file-areas-"));
process.env.SEOFY_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));

const types = await import("../../backup/types");
const { FILE_STORES } = await import("../../cleanup/files");
const { libraryDir } = await import("../files");

describe("file areas agree between backups, storage and cleanup", () => {
  it("every file area has a storage area, and so do the Library's table and folder", () => {
    for (const a of types.FILE_AREAS) {
      const area = types.FILE_AREA_STORAGE[a.id];
      assert.ok(area, a.id);
      assert.ok(types.STORAGE_AREA_LABELS[area], area);
    }
    assert.equal(types.areaForTable("library_items"), "library");
    assert.equal(types.FILE_AREA_STORAGE.library, "library");
    assert.ok(types.FILE_AREAS.some((a) => a.id === "library" && a.rel === "library"));
  });

  it("every cleanup store is a backed-up file area, and the Library is one of them", () => {
    const rels = new Set(types.FILE_AREAS.map((a) => a.rel));
    for (const s of FILE_STORES) assert.ok(rels.has(s.rel), `${s.id} → ${s.rel}`);
    const lib = FILE_STORES.find((s) => s.id === "library");
    assert.ok(lib);
    assert.equal(path.resolve(lib.dir()), path.resolve(libraryDir()));
    assert.equal(path.resolve(libraryDir()), path.resolve(scratch, "library"));
  });

  it("the Library store's name pattern accepts its own names and nothing a sidecar or another store writes", () => {
    const lib = FILE_STORES.find((s) => s.id === "library")!;
    const sha = "a".repeat(64);
    assert.ok(lib.valid.test(`2026-10/${sha}.pdf`));
    assert.ok(!lib.valid.test(`.pending/${sha}.json`));
    assert.ok(!lib.valid.test(`${sha}.pdf`));
    assert.ok(!lib.valid.test(`2026-13/${sha}.pdf`));
    assert.ok(!lib.valid.test(`2026-10/../${sha}.pdf`));
    assert.ok(!lib.valid.test(`2026-10/${sha.toUpperCase()}.pdf`));
    assert.ok(!lib.valid.test(`2026-10/${sha}.pdf.tmp-1234`));
  });
});
