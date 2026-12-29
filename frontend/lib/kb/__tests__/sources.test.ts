// The brain list's sort (X Master → Index → "In the brain"), on a REAL PGlite in a scratch data folder.
// The list is paged by the server, so a header click has to reorder the whole list there: with 40
// sources, Words descending puts the biggest on page 1, not on whichever page it happened to land.
// The sort arrives from a URL, so only the whitelisted orders reach the SQL; anything else is the
// default newest-first order.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, describe, it } from "node:test";

// Shares the suite's scratch database when keyword.test.ts opened one first; alone, it makes its own.
if (!process.env.SEOFY_DATA_DIR?.startsWith(tmpdir())) {
  const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-kb-sources-"));
  process.env.SEOFY_DATA_DIR = scratch;
  process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
}

const { pg } = await import("../../db/pg");
const { listKbSources, upsertPage } = await import("../store");

const PROPERTY = "x:@sortsources";
const words = (i: number) => (i === 0 ? 99999 : 100 + ((i * 37) % 900));

before(async () => {
  // Source 0 is indexed first (so it is last in the default newest-first order) and has the most words.
  for (let i = 0; i < 40; i++) {
    await upsertPage({
      property: PROPERTY, url: `https://kelmio.invalid/source-${String(i).padStart(2, "0")}`, title: i === 5 ? "" : `Source ${i}`,
      contentHash: `h${i}`, lastmod: null, etag: null, tokenCount: 10, wordCount: words(i), chunks: [], sourceKind: i % 3 ? "url" : "pdf",
    });
    await new Promise((r) => setTimeout(r, 5));
  }
  const db = await pg();
  // Two sources a draft has drawn on; every other one has never been used (used_at NULL).
  await db!.query("UPDATE kb_pages SET used_at = now() - interval '1 day' WHERE property = $1 AND url LIKE '%source-07'", [PROPERTY]);
  await db!.query("UPDATE kb_pages SET used_at = now() WHERE property = $1 AND url LIKE '%source-21'", [PROPERTY]);
});

const page = (sort: string | undefined, dir: string | undefined, p: number) =>
  listKbSources(PROPERTY, { limit: 15, offset: p * 15, sort, dir });

describe("listKbSources sorts the whole list before paging", () => {
  it("Words descending: page 1 starts with the biggest, and the pages run on in order", async () => {
    const all = [0, 1, 2].map((p) => page("words", "desc", p));
    const rows = (await Promise.all(all)).flatMap((r) => r.rows);
    assert.equal(rows.length, 40);
    assert.equal(rows[0].wordCount, 99999);
    const w = rows.map((r) => r.wordCount);
    assert.deepEqual(w, [...w].sort((a, b) => b - a));
    assert.equal(new Set(rows.map((r) => r.url)).size, 40, "no source on two pages");
  });

  it("ascending, and by title (a blank title sorts by its URL)", async () => {
    const asc = (await page("words", "asc", 0)).rows;
    assert.equal(asc[0].wordCount, Math.min(...Array.from({ length: 40 }, (_, i) => words(i))));
    const titles = (await Promise.all([0, 1, 2].map((p) => page("source", "asc", p)))).flatMap((r) => r.rows);
    const label = (r: { title: string | null; url: string }) => (r.title || r.url).toLowerCase();
    assert.deepEqual(titles.map(label), titles.map(label).sort());
  });

  it("never-used sources stay last whichever way Used sorts", async () => {
    const desc = (await page("used", "desc", 0)).rows.slice(0, 3).map((r) => r.url.slice(-2));
    assert.deepEqual(desc.slice(0, 2), ["21", "07"]);
    assert.equal((await page("used", "desc", 0)).rows[2].usedAt, null);
    const asc = (await page("used", "asc", 0)).rows.slice(0, 2).map((r) => r.url.slice(-2));
    assert.deepEqual(asc, ["07", "21"]);
  });

  it("no sort, or one that is not on the list, is the default newest-first order", async () => {
    const plain = (await page(undefined, undefined, 2)).rows;
    assert.equal(plain.at(-1)?.url.slice(-2), "00", "the first indexed is last");
    for (const sort of ["word_count; DROP TABLE kb_pages; --", "title", "__proto__", "constructor"]) {
      const res = await page(sort, "asc", 2);
      assert.equal(res.total, 40, `${sort}: still answers`);
      assert.deepEqual(res.rows.map((r) => r.url), plain.map((r) => r.url), `${sort}: default order`);
    }
    // A dir that is not "asc" reads as descending.
    const junk = (await page("words", "sideways", 0)).rows;
    assert.equal(junk[0].wordCount, 99999);
    assert.equal((await listKbSources(PROPERTY, { limit: 200 })).rows.length, 40, "the table is intact");
  });
});
