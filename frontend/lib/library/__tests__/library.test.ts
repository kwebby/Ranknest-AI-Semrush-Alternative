// The Library against a REAL PGlite in a scratch data folder: registering (with dedupe), the
// database-down sidecar path and its later indexing, the read-time union with carousels,
// thumbnails, flows and X Master files, soft delete, Storage & cleanup's view of the files, and
// the routes — file headers and traversal attempts included. Then one regression per problem a
// review found: the delete/register race, wide CSV previews, #seq past int4, the HTML excerpt's
// backtracking, claimed mime types and crash leftovers. Nothing here reaches the network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-library-"));
process.env.SEOFY_DATA_DIR = scratch;

// Start with the database DOWN: pg() answers what is cached on globalThis, and null is what it
// caches when PGlite cannot start.
const g = globalThis as typeof globalThis & { __seofyPg?: unknown; __seofyPgInit?: unknown };
g.__seofyPg = null;

const { pg } = await import("../../db/pg");
const store = await import("../store");
const files = await import("../files");
const { LIBRARY_REL_RE, libraryFileUrl } = await import("../types");
const { CSV_BOM } = await import("../../csv");
const libraryRoute = await import("../../../app/api/library/route");
const fileRoute = await import("../../../app/api/library/file/route");
const itemRoute = await import("../../../app/api/library/[id]/route");
const { referencedFiles } = await import("../../cleanup/refs");
const { FILE_STORES, isReferenced, listStoreFiles } = await import("../../cleanup/files");
const { xAssetsDir } = await import("../../x/assets");

after(async () => {
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

const ORIGIN = "http://127.0.0.1:7171";
const KW = "sc-domain:kelmio.example";

function request(method: string, url: string, init: { json?: unknown; headers?: Record<string, string>; raw?: string } = {}): NextRequest {
  const sendsJson = init.json !== undefined || method === "DELETE" || method === "POST";
  return new NextRequest(`${ORIGIN}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:7171",
      ...(sendsJson ? { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" } : {}),
      ...init.headers,
    },
    body: init.raw ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const getFile = (name: string, extra = "") => fileRoute.GET(request("GET", `/api/library/file?name=${encodeURIComponent(name)}${extra}`));
const getUrl = (url: string, extra = "") => fileRoute.GET(request("GET", `${url}${extra}`));
const nameOf = (url: string) => decodeURIComponent(new URL(url, ORIGIN).searchParams.get("name") ?? "");

const HEADERS = ["URL", "Title", "Score"];
const ROWS = [
  ["https://kelmio.example/", "Home", 91],
  ["https://kelmio.example/blog", "=HYPERLINK(\"http://evil.example\")", 72],
];

describe("with the database down", () => {
  let first: Awaited<ReturnType<typeof store.registerLibraryCsv>>;

  it("registering still writes the file and returns a working URL, with a sidecar for the row", async () => {
    assert.equal(await pg(), null);
    first = await store.registerLibraryCsv({ title: "Pending table", headers: HEADERS, rows: ROWS, scope: KW });
    assert.equal(first.pending, true);
    assert.equal(first.seq, null);
    assert.equal(first.item.scope, "kelmio.example");
    assert.ok(LIBRARY_REL_RE.test(first.rel));
    assert.equal(first.url, libraryFileUrl(first.rel, { id: first.id }));
    const abs = files.libraryPath(first.rel)!;
    assert.ok(readFileSync(abs, "utf8").startsWith(CSV_BOM));
    const sha = first.rel.slice(8, 72);
    assert.ok(existsSync(path.join(scratch, "library", ".pending", `${sha}.json`)));
    const res = await getFile(first.rel);
    assert.equal(res.status, 200);
    assert.equal(Buffer.from(await res.arrayBuffer()).toString("utf8"), readFileSync(abs, "utf8"));
  });

  it("the same bytes in the same Brain are the same item; another Brain gets its own entry on the same file", async () => {
    const again = await store.registerLibraryCsv({ title: "Pending table (again)", headers: HEADERS, rows: ROWS, scope: KW });
    assert.equal(again.deduped, true);
    assert.equal(again.id, first.id);
    const other = await store.registerLibraryCsv({ title: "Other site", headers: HEADERS, rows: ROWS, scope: "https://other.com/" });
    assert.notEqual(other.id, first.id);
    assert.equal(other.rel, first.rel);
    assert.equal((await files.readSidecar(first.rel.slice(8, 72))).length, 2);
  });

  it("lists the pending files of one Brain, flagged, with database: false", async () => {
    const list = await store.listLibrary({ scope: "kelmio.example" });
    assert.equal(list.database, false);
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, first.id);
    assert.equal(list.items[0].pending, true);
    assert.equal((await store.listLibrary({ scope: "other.com" })).items.length, 1);
    assert.equal((await store.listLibrary({ scope: "" })).items.length, 0);
    assert.equal((await store.getLibraryItem(first.id, "kelmio.example"))?.id, first.id);
    assert.equal(await store.getLibraryItem(first.id, "other.com"), null);
  });

  it("deleting a pending entry drops it but keeps the file (a row the database holds might share it)", async () => {
    const other = (await store.listLibrary({ scope: "other.com" })).items[0];
    assert.deepEqual(await store.deleteLibraryItem(other.id, "other.com"), { ok: true, fileRemoved: false });
    assert.equal((await files.readSidecar(first.rel.slice(8, 72))).length, 1);
    assert.ok(existsSync(files.libraryPath(first.rel)!));
  });

  it("cleanup never deletes a file a pending entry still needs", async () => {
    assert.equal(await files.deleteLibraryFileIfUnused(first.rel), false);
  });

  it("when the database comes back, the next list indexes the sidecars and gives them a #seq", async () => {
    delete g.__seofyPg;
    delete g.__seofyPgInit;
    assert.ok(await pg());
    const list = await store.listLibrary({ scope: "kelmio.example" });
    assert.equal(list.database, true);
    const item = list.items.find((i) => i.id === first.id);
    assert.ok(item, "the pending item is now a row with the same id");
    assert.equal(typeof item.seq, "number");
    assert.equal(item.pending, undefined);
    assert.equal(existsSync(path.join(scratch, "library", ".pending", `${first.rel.slice(8, 72)}.json`)), false);
    // Re-registering the same bytes now finds the indexed row.
    const again = await store.registerLibraryCsv({ title: "x", headers: HEADERS, rows: ROWS, scope: KW });
    assert.equal(again.id, first.id);
    assert.equal(again.deduped, true);
  });
});

describe("with the database up", () => {
  const sha = (n: number) => n.toString(16).padStart(64, "0");
  let pdf: Awaited<ReturnType<typeof store.registerLibraryFile>>;
  let pdfOther: Awaited<ReturnType<typeof store.registerLibraryFile>>;
  let coverRel = "";

  it("a CSV keeps a 20-row preview, the full row count, and is written formula-safe", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => [`https://kelmio.example/p${i}`, i % 2 ? "=1+1" : "Café", i]);
    const saved = await store.registerLibraryCsv({ title: "Pages — Oct", headers: HEADERS, rows, origin: "audit", sourceKind: "audit", sourceId: "run-1", scope: KW });
    assert.equal(saved.pending, false);
    assert.equal(saved.item.kind, "csv");
    assert.equal(saved.item.origin, "audit");
    assert.equal((saved.item.preview.rows as unknown[]).length, 20);
    assert.equal(saved.item.preview.rowCount, 25);
    const text = readFileSync(files.libraryPath(saved.rel)!, "utf8");
    assert.ok(text.startsWith(`${CSV_BOM}URL,Title,Score\r\n`));
    assert.ok(text.includes("'=1+1"));
    assert.ok(!/\r\n=1\+1/.test(text));
  });

  it("a PDF with a cover image: the card shows the cover and the cover counts as in use", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const cover = await store.storeLibraryAsset(png, { fileName: "cover.png" });
    coverRel = cover.rel;
    const bytes = Buffer.from("%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    pdf = await store.registerLibraryFile({
      buf: bytes,
      fileName: "report.pdf",
      kind: "pdf",
      title: "Kelmio audit — Café report",
      origin: "audit",
      sourceKind: "audit",
      sourceId: "run-2",
      scope: KW,
      property: KW,
      preview: { pages: 3, cover: cover.rel },
      meta: { brand: "member" },
    });
    assert.equal(pdf.item.kind, "pdf");
    assert.equal(pdf.item.cover, libraryFileUrl(cover.rel));
    assert.equal(pdf.item.preview.pages, 3);
    assert.equal(pdf.item.mime, "application/pdf");
    const db = (await pg())!;
    const refs = await referencedFiles(db);
    assert.ok(refs.names.has(pdf.rel), "the item's URL column references its file");
    assert.ok(refs.names.has(cover.rel), "the preview's cover URL references the cover");
    // The same bytes again: the same item. In another Brain: a new item on the same file.
    const again = await store.registerLibraryFile({ buf: bytes, fileName: "x.pdf", kind: "pdf", title: "again", origin: "audit", scope: KW });
    assert.equal(again.deduped, true);
    assert.equal(again.id, pdf.id);
    assert.equal(again.seq, pdf.seq);
    pdfOther = await store.registerLibraryFile({
      buf: bytes,
      fileName: "x.pdf",
      kind: "pdf",
      title: "Other site report",
      origin: "audit",
      scope: "other.com",
      preview: { cover: cover.rel },
    });
    assert.equal(pdfOther.deduped, false);
    assert.notEqual(pdfOther.id, pdf.id);
    assert.equal(pdfOther.rel, pdf.rel);
  });

  it("refuses what cannot be a Library file", async () => {
    await assert.rejects(store.registerLibraryFile({ buf: Buffer.alloc(0), kind: "pdf", title: "t", origin: "audit", scope: "" }), /empty/);
    await assert.rejects(
      store.registerLibraryFile({ buf: "x", kind: "exe" as never, title: "t", origin: "audit", scope: "" }),
      (e: Error & { code?: string }) => e.code === "bad_kind",
    );
    await assert.rejects(
      store.registerLibraryFile({ buf: "x", kind: "doc", title: "t", origin: "nope" as never, scope: "" }),
      (e: Error & { code?: string }) => e.code === "bad_origin",
    );
    const huge = await store.registerLibraryFile({
      buf: "big preview",
      kind: "doc",
      title: "t",
      origin: "chat",
      scope: "",
      preview: { excerpt: "x".repeat(40_000) },
    });
    assert.deepEqual(huge.item.preview, { truncated: true });
  });

  it("lists other tables' things as live views, in the right Brain, without copying them", async () => {
    const db = (await pg())!;
    const img = (n: string) => `/api/carousels/img?name=${n}.png`;
    await db.query(
      `INSERT INTO carousels (property, title, slides) VALUES
         ($1, 'Kelmio tips', $2::jsonb), ($1, 'Unpainted script', $3::jsonb), ('https://other.com/', 'Other deck', $4::jsonb)`,
      [
        KW,
        JSON.stringify([{ imageUrl: img("a") }, { imageUrl: "" }, { title: "no image" }, { imageUrl: img("b") }]),
        JSON.stringify([{ title: "only text" }]),
        JSON.stringify([{ imageUrl: img("c") }]),
      ],
    );
    const { rows: tp } = await db.query<{ id: string }>(
      "INSERT INTO thumb_projects (property, title) VALUES ('https://www.kelmio.example/', 'YouTube cover') RETURNING id",
    );
    await db.query(
      "INSERT INTO thumb_variants (project_id, idx, image_url) VALUES ($1, 1, '/api/thumbs/file?name=generated/v2.png'), ($1, 0, '/api/thumbs/file?name=generated/v1.png'), ($1, 2, '')",
      [tp[0].id],
    );
    await db.query("INSERT INTO flows (property, name) VALUES ($1, 'Blog plan'), (NULL, 'General notes')", [KW]);
    const xName = `${sha(7)}.pdf`;
    mkdirSync(xAssetsDir(), { recursive: true });
    writeFileSync(path.join(xAssetsDir(), xName), "%PDF-1.4 x asset");
    await db.query(
      `INSERT INTO x_assets (property, kind, label, file_name, sha256, bytes, status) VALUES
         ('x:@kelmio', 'pdf', 'Media kit', $1, $2, 16, 'ready'),
         ('x:@kelmio', 'url', 'A link', NULL, $3, NULL, 'ready')`,
      [xName, sha(7), sha(8)],
    );

    const list = await store.listLibrary({ scope: "kelmio.example", limit: 100 });
    const bySource = (s: string) => list.items.filter((i) => i.source === s);
    assert.deepEqual(bySource("carousel").map((i) => i.title), ["Kelmio tips"]);
    const deck = bySource("carousel")[0];
    assert.equal(deck.kind, "image");
    assert.equal(deck.cover, img("a"));
    assert.deepEqual(deck.preview, { images: [img("a"), img("b")], count: 2 });
    assert.match(deck.href ?? "", /^\/ai\/carousels\/\d+$/);
    assert.equal(deck.scope, "kelmio.example");
    assert.equal(deck.url, null);
    const thumb = bySource("thumbnail")[0];
    assert.equal(thumb.cover, "/api/thumbs/file?name=generated/v1.png");
    assert.equal(thumb.preview.count, 2);
    assert.equal(thumb.href, `/ai/thumbnails/${tp[0].id}`);
    assert.deepEqual(bySource("flow").map((i) => i.title), ["Blog plan"]);
    assert.equal(bySource("x-asset").length, 0, "X Master files live in the X profile's Brain");
    assert.ok(bySource("library").every((i) => i.scope === "kelmio.example"));
    assert.ok(!list.items.some((i) => i.title === "Other deck" || i.title === "General notes"));

    const general = await store.listLibrary({ scope: "" });
    assert.ok(general.items.some((i) => i.source === "flow" && i.title === "General notes"));
    assert.ok(!general.items.some((i) => i.title === "Blog plan"));

    const x = await store.listLibrary({ scope: "x:@kelmio" });
    assert.equal(x.items.length, 1);
    assert.equal(x.items[0].kind, "pdf");
    assert.equal(x.items[0].url, libraryFileUrl(`x/${xName}`));
    const served = await getFile(`x/${xName}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "application/pdf");
    assert.match(served.headers.get("content-disposition") ?? "", /filename="Media kit\.pdf"/);

    // Deleted on its own page → gone from the Library, nothing to clean up.
    await db.query("DELETE FROM carousels WHERE title = 'Kelmio tips'");
    assert.ok(!(await store.listLibrary({ scope: "kelmio.example" })).items.some((i) => i.source === "carousel"));
  });

  it("filters by kind, source and title, and pages without gaps or repeats", async () => {
    const images = await store.listLibrary({ scope: "kelmio.example", kinds: ["image"] });
    assert.ok(images.items.length >= 1 && images.items.every((i) => i.kind === "image"));
    const onlyLibrary = await store.listLibrary({ scope: "kelmio.example", sources: ["library"] });
    assert.ok(onlyLibrary.items.length >= 3 && onlyLibrary.items.every((i) => i.source === "library"));
    const q = await store.listLibrary({ scope: "kelmio.example", q: "BLOG" });
    assert.deepEqual(q.items.map((i) => i.title), ["Blog plan"]);

    const all = await store.listLibrary({ scope: "kelmio.example", limit: 100 });
    assert.equal(all.nextCursor, null);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof store.listLibrary>> = await store.listLibrary({ scope: "kelmio.example", limit: 2, cursor });
      assert.ok(page.items.length <= 2);
      seen.push(...page.items.map((i) => i.key));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, all.items.map((i) => i.key));
    assert.equal(new Set(seen).size, seen.length);
    // An unreadable cursor is the first page, never an error.
    assert.deepEqual((await store.listLibrary({ scope: "kelmio.example", limit: 2, cursor: "garbage" })).items.map((i) => i.key), seen.slice(0, 2));
  });

  it("serves files with nosniff, a real file name, and a sandbox for active formats", async () => {
    const csv = (await store.listLibrary({ scope: "kelmio.example", kinds: ["csv"], q: "Pages" })).items[0];
    let res = await getFile(nameOf(csv.url!));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("content-security-policy"), null);
    assert.equal(res.headers.get("content-disposition"), `inline; filename="Pages _ Oct.csv"; filename*=UTF-8''Pages%20%E2%80%94%20Oct.csv`);

    // Two items share these bytes: each item's own URL names the download after that item…
    res = await getUrl(pdf.url);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.equal(res.headers.get("content-security-policy"), "sandbox");
    assert.match(res.headers.get("content-disposition") ?? "", /^inline; filename="Kelmio audit _ Caf_ report\.pdf"; filename\*=UTF-8''Kelmio%20audit%20%E2%80%94%20Caf%C3%A9%20report\.pdf$/);
    res = await getUrl(pdfOther.url);
    assert.match(res.headers.get("content-disposition") ?? "", /filename="Other site report\.pdf"/);
    // …an id that does not name this file is ignored, and a bare name gets the newest item's title.
    res = await getUrl(libraryFileUrl(pdf.rel, { id: "00000000-0000-4000-8000-000000000000" }));
    assert.match(res.headers.get("content-disposition") ?? "", /filename="Other site report\.pdf"/);
    res = await getUrl(pdf.url, "&download=1");
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="Kelmio audit/);

    const svg = await store.registerLibraryFile({
      buf: '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/api/settings/env")</script></svg>',
      fileName: "chart.svg",
      kind: "image",
      title: "Chart",
      origin: "chat",
      scope: KW,
    });
    res = await getFile(svg.rel);
    assert.equal(res.headers.get("content-type"), "image/svg+xml");
    assert.equal(res.headers.get("content-security-policy"), "sandbox");
    const html = await store.registerLibraryFile({ buf: "<h1>Hi</h1><script>alert(1)</script>", fileName: "page.html", kind: "html", title: "Page", origin: "chat", scope: KW });
    res = await getFile(html.rel);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("content-security-policy"), "sandbox");
    const zip = await store.registerLibraryFile({ buf: Buffer.from("504b0506000000000000000000000000000000000000", "hex"), fileName: "pack.zip", kind: "zip", title: "CSV pack", origin: "audit", scope: KW });
    res = await getFile(zip.rel);
    assert.equal(res.headers.get("content-type"), "application/zip");
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="CSV pack\.zip"/);
  });

  it("refuses every name that is not one of the two content-addressed shapes", async () => {
    const good = pdf.rel;
    for (const bad of [
      "",
      "../pgdata/PG_VERSION",
      "..%2Fpgdata",
      "/etc/passwd",
      `${good}/..`,
      `2026-10/../${good.slice(8)}`,
      `../${good}`,
      `./${good}`,
      `${good}\u0000.png`,
      good.slice(8),
      `.pending/${good.slice(8, 72)}.json`,
      `2026-10/${good.slice(8, 72).toUpperCase()}.pdf`,
      `2026-13/${good.slice(8)}`,
      `x/../${good}`,
      `x/${good.slice(8, 72)}`,
      "C:\\Windows\\win.ini",
      `2026-10\\${good.slice(8)}`,
    ]) {
      const res = await getFile(bad);
      assert.equal(res.status, 400, `"${bad}" must be refused`);
    }
    // Double-encoded: the route decodes once, so this stays a bad name.
    const res = await fileRoute.GET(request("GET", `/api/library/file?name=..%252Fpgdata`));
    assert.equal(res.status, 400);
    // Well formed but not there.
    assert.equal((await getFile(`2026-10/${sha(99)}.pdf`)).status, 404);
  });

  it("never follows a symlink planted in the Library", async () => {
    const rel = `2026-10/${sha(42)}.txt`;
    mkdirSync(path.join(scratch, "library", "2026-10"), { recursive: true });
    symlinkSync("/etc/hosts", path.join(scratch, "library", ...rel.split("/")));
    assert.equal((await getFile(rel)).status, 404);
  });

  it("cleanup lists Library files, sees which are in use, and deletes only unused ones", async () => {
    const db = (await pg())!;
    const stray = `2026-09/${sha(1234)}.csv`;
    mkdirSync(path.join(scratch, "library", "2026-09"), { recursive: true });
    writeFileSync(path.join(scratch, "library", ...stray.split("/")), "orphan");
    const listed = (await listStoreFiles(FILE_STORES.filter((s) => s.id === "library"))).map((f) => f.name);
    assert.ok(listed.includes(stray));
    assert.ok(listed.includes(pdf.rel));
    assert.ok(!listed.some((n) => n.startsWith(".pending")));
    const refs = await referencedFiles(db);
    const fileOf = (name: string) => (listStoreFiles(FILE_STORES.filter((s) => s.id === "library"))).then((l) => l.find((f) => f.name === name)!);
    assert.equal(isReferenced(await fileOf(pdf.rel), refs), true);
    assert.equal(isReferenced(await fileOf(stray), refs), false);
    assert.equal(await files.deleteLibraryFileIfUnused(pdf.rel), false, "a live item's file stays");
    assert.equal(await files.deleteLibraryFileIfUnused(stray), true);
    assert.equal(await files.deleteLibraryFileIfUnused("../../etc/passwd"), false);
  });

  it("DELETE soft-deletes, keeps a shared file until its last item goes, then removes it and its cover", async () => {
    const db = (await pg())!;
    // Not same-site JSON → refused before anything is read.
    let res = await itemRoute.DELETE(
      new NextRequest(`${ORIGIN}/api/library/${pdf.id}`, { method: "DELETE", headers: { host: "127.0.0.1:7171" } }),
      params(pdf.id),
    );
    assert.equal(res.status, 403);
    res = await itemRoute.DELETE(request("DELETE", `/api/library/${pdf.id}?siteUrl=${encodeURIComponent(KW)}`, { headers: { origin: "https://evil.example" } }), params(pdf.id));
    assert.equal(res.status, 403);
    // Another Brain cannot delete this Brain's item.
    res = await itemRoute.DELETE(request("DELETE", `/api/library/${pdf.id}?siteUrl=https://other.com/`), params(pdf.id));
    assert.equal(res.status, 404);

    res = await itemRoute.DELETE(request("DELETE", `/api/library/${pdf.seq}?siteUrl=${encodeURIComponent(KW)}`), params(String(pdf.seq)));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, fileRemoved: false });
    assert.ok(existsSync(files.libraryPath(pdf.rel)!), "the other Brain's item still uses the file");
    assert.ok(existsSync(files.libraryPath(coverRel)!), "and its cover");
    const { rows } = await db.query<{ deleted_at: Date | null; url: string | null }>("SELECT deleted_at, url FROM library_items WHERE id = $1", [pdf.id]);
    assert.ok(rows[0].deleted_at, "kept as a tombstone");
    assert.equal(rows[0].url, null);
    assert.ok(!(await store.listLibrary({ scope: "kelmio.example" })).items.some((i) => i.id === pdf.id));
    res = await itemRoute.GET(request("GET", `/api/library/${pdf.id}?siteUrl=${encodeURIComponent(KW)}`), params(pdf.id));
    assert.equal(res.status, 404);

    res = await itemRoute.DELETE(request("DELETE", `/api/library/${pdfOther.id}?siteUrl=https://other.com/`), params(pdfOther.id));
    assert.deepEqual(await res.json(), { ok: true, fileRemoved: true });
    assert.equal(existsSync(files.libraryPath(pdf.rel)!), false);
    assert.equal(existsSync(files.libraryPath(coverRel)!), false, "the cover went with its last item");
    assert.equal((await getFile(pdf.rel)).status, 404);
    res = await itemRoute.DELETE(request("DELETE", `/api/library/${pdfOther.id}?siteUrl=https://other.com/`), params(pdfOther.id));
    assert.equal(res.status, 404);
    // Live views are not Library items: there is nothing here to delete.
    res = await itemRoute.DELETE(request("DELETE", "/api/library/not-an-id"), params("not-an-id"));
    assert.equal(res.status, 400);
  });

  it("deleted bytes registered again become a new item, and the file comes back", async () => {
    const bytes = Buffer.from("%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    const back = await store.registerLibraryFile({ buf: bytes, fileName: "r.pdf", kind: "pdf", title: "Back", origin: "audit", scope: KW });
    assert.equal(back.deduped, false);
    assert.notEqual(back.id, pdf.id);
    assert.ok(existsSync(files.libraryPath(back.rel)!));
  });
});

describe("routes", () => {
  it("POST saves a table as a CSV, filed under the property it names", async () => {
    const res = await libraryRoute.POST(
      request("POST", "/api/library", {
        json: { title: "Top keywords", headers: ["Keyword", "Clicks"], rows: [["seo audit", 120], ["=cmd()", null]], siteUrl: KW, sourceKind: "report", sourceId: "gsc-keywords" },
      }),
    );
    assert.equal(res.status, 201);
    const body = (await res.json()) as { id: string; seq: number; url: string; item: { scope: string; kind: string; origin: string; preview: { rowCount: number } } };
    assert.equal(body.item.scope, "kelmio.example");
    assert.equal(body.item.kind, "csv");
    assert.equal(body.item.origin, "export");
    assert.equal(body.item.preview.rowCount, 2);
    assert.equal(typeof body.seq, "number");
    const file = await getFile(nameOf(body.url));
    const text = Buffer.from(await file.arrayBuffer()).toString("utf8");
    assert.equal(text, `${CSV_BOM}Keyword,Clicks\r\nseo audit,120\r\n'=cmd(),`);

    const got = await itemRoute.GET(request("GET", `/api/library/${body.seq}?siteUrl=${encodeURIComponent(KW)}`), params(String(body.seq)));
    assert.equal(got.status, 200);
    assert.equal(((await got.json()) as { item: { id: string } }).item.id, body.id);

    const list = await libraryRoute.GET(request("GET", `/api/library?siteUrl=${encodeURIComponent(KW)}&kind=csv&source=library`));
    const listed = (await list.json()) as { scope: string; items: { id: string }[]; database: boolean };
    assert.equal(listed.scope, "kelmio.example");
    assert.equal(listed.database, true);
    assert.ok(listed.items.some((i) => i.id === body.id));
  });

  it("POST takes an upload as base64 JSON and previews it", async () => {
    const md = Buffer.from("# Brief\n\nWrite about **technical SEO** for agencies.\n");
    let res = await libraryRoute.POST(
      request("POST", "/api/library", { json: { upload: { fileName: "Brief.MARKDOWN", data: md.toString("base64") }, siteUrl: KW } }),
    );
    assert.equal(res.status, 201);
    const body = (await res.json()) as { item: { kind: string; title: string; fileName: string; preview: { excerpt: string } } };
    assert.equal(body.item.kind, "md");
    assert.equal(body.item.title, "Brief.MARKDOWN");
    assert.match(body.item.fileName, /^[a-f0-9]{64}\.md$/);
    assert.match(body.item.preview.excerpt, /technical SEO/);

    const csv = Buffer.from(`${CSV_BOM}a,b\r\n1,2\r\n3,4`);
    res = await libraryRoute.POST(request("POST", "/api/library", { json: { upload: { fileName: "data.csv", data: `data:text/csv;base64,${csv.toString("base64")}` } } }));
    assert.equal(res.status, 201);
    const csvBody = (await res.json()) as { item: { scope: string; preview: { headers: string[]; rowCount: number } } };
    assert.deepEqual(csvBody.item.preview.headers, ["a", "b"]);
    assert.equal(csvBody.item.preview.rowCount, 2);
    assert.equal(csvBody.item.scope, "", "no property named and no cookie → General");
  });

  it("POST refuses cross-site requests, bad bodies, unknown types and oversize files", async () => {
    const cases: [NextRequest, number, string?][] = [
      [new NextRequest(`${ORIGIN}/api/library`, { method: "POST", headers: { host: "127.0.0.1:7171", "content-type": "text/plain" }, body: "{}" }), 403, "cross_site"],
      [new NextRequest(`${ORIGIN}/api/library`, { method: "POST", headers: { host: "attacker.example:7171", "content-type": "application/json" }, body: "{}" }), 403, "bad_host"],
      [request("POST", "/api/library", { raw: "{not json" }), 400, "invalid_json"],
      [request("POST", "/api/library", { json: { title: "x", headers: [], rows: [] } }), 400, "bad_headers"],
      [request("POST", "/api/library", { json: { title: "x", headers: ["a"], rows: [[{ nested: true }]] } }), 400, "bad_rows"],
      [request("POST", "/api/library", { json: { title: "x", headers: ["a"], rows: "nope" } }), 400, "bad_rows"],
      [request("POST", "/api/library", { json: { title: "x", headers: ["a"], rows: [], origin: "hacker" } }), 400, "bad_origin"],
      [request("POST", "/api/library", { json: { upload: { fileName: "run.exe", data: "AAAA" } } }), 415, "unsupported_type"],
      [request("POST", "/api/library", { json: { upload: { fileName: "a.png", data: "not base64!" } } }), 400, "bad_upload"],
      [request("POST", "/api/library", { json: { upload: { fileName: "a.png", data: Buffer.alloc(7 * 1024 * 1024 + 10).toString("base64") } } }), 413, "too_large"],
      [request("POST", "/api/library", { headers: { "content-length": String(11 * 1024 * 1024) }, raw: "{}" }), 413, "too_large"],
    ];
    for (const [req, status, code] of cases) {
      const res = await libraryRoute.POST(req);
      assert.equal(res.status, status, code);
      if (code) assert.equal(((await res.json()) as { error: string }).error, code);
    }
  });
});

describe("regressions", () => {
  type Handle = NonNullable<Awaited<ReturnType<typeof pg>>>;
  const fileOk = (rel: string) => existsSync(files.libraryPath(rel)!);
  const csvBytes = (tag: string) => Buffer.from(`race,${tag}\r\n1,2`);
  const yields = async (n: number) => {
    for (let k = 0; k < n; k++) await new Promise((r) => setImmediate(r));
  };

  /**
   * Run `hook` once, just before the first query whose SQL starts with `prefix` reaches the
   * database: a deterministic way into the gap between two of the store's statements.
   */
  function beforeQuery(prefix: string, hook: () => Promise<void>): () => void {
    const real = g.__seofyPg as Handle;
    let fired = false;
    g.__seofyPg = {
      ...real,
      query: async <T,>(text: string, params?: unknown[]) => {
        if (!fired && text.trimStart().startsWith(prefix)) {
          fired = true;
          await hook();
        }
        return real.query<T>(text, params);
      },
    } satisfies Handle;
    return () => {
      g.__seofyPg = real;
    };
  }

  it("a delete in another Brain that lands while the same bytes are saved never leaves the new item without its file", async () => {
    const buf = csvBytes("gap-cross");
    const a = await store.registerLibraryFile({ buf, fileName: "t.csv", kind: "csv", title: "A", origin: "export", scope: "one.com" });
    // The delete runs whole between register's file check and its INSERT: it sees no other live
    // row, so it removes the file the new row is about to name.
    let removed: { ok: boolean; fileRemoved: boolean } | null = null;
    const restore = beforeQuery("INSERT INTO library_items", async () => {
      removed = await store.deleteLibraryItem(a.id, "one.com");
    });
    let b: Awaited<ReturnType<typeof store.registerLibraryFile>>;
    try {
      b = await store.registerLibraryFile({ buf, fileName: "t.csv", kind: "csv", title: "B", origin: "export", scope: "two.com" });
    } finally {
      restore();
    }
    assert.deepEqual(removed, { ok: true, fileRemoved: true }, "the delete did run in the gap and removed the file");
    assert.equal(b.deduped, false);
    assert.equal(b.rel, a.rel, "the new item names the shared file");
    assert.ok(fileOk(b.rel), "and the bytes are back where its URL points");
    assert.equal((await getUrl(b.url)).status, 200);
  });

  it("the same Brain: a delete that lands first is never handed back as the deduped item", async () => {
    const buf = csvBytes("gap-same");
    const a = await store.registerLibraryFile({ buf, fileName: "t.csv", kind: "csv", title: "A", origin: "export", scope: "one.com" });
    // register has found `a` live; the delete lands before register touches it.
    const restore = beforeQuery("UPDATE library_items SET updated_at = now() WHERE id = $1", async () => {
      await store.deleteLibraryItem(a.id, "one.com");
    });
    let b: Awaited<ReturnType<typeof store.registerLibraryFile>>;
    try {
      b = await store.registerLibraryFile({ buf, fileName: "t.csv", kind: "csv", title: "B", origin: "export", scope: "one.com" });
    } finally {
      restore();
    }
    assert.equal(b.deduped, false, "a new item, not the one being deleted");
    assert.notEqual(b.id, a.id);
    assert.equal((await store.getLibraryItem(b.id, "one.com"))?.id, b.id, "and it is live");
    assert.ok(fileOk(b.rel));
    assert.equal((await getUrl(b.url)).status, 200);
  });

  it("40 rounds of delete-while-saving, across Brains and in one, leave no live row without a file", async () => {
    const db = (await pg())!;
    let missing = 0;
    let deadHandedBack = 0;
    for (const same of [false, true]) {
      for (let i = 0; i < 40; i++) {
        const buf = csvBytes(`${same ? "same" : "cross"}-${i}`);
        const a = await store.registerLibraryFile({ buf, fileName: "t.csv", kind: "csv", title: "A", origin: "export", scope: "one.com" });
        const [, again] = await Promise.all([
          store.deleteLibraryItem(a.id, "one.com"),
          (async () => {
            await yields(i % 4);
            return store.registerLibraryFile({ buf, fileName: "t.csv", kind: "csv", title: "B", origin: "export", scope: same ? "one.com" : "two.com" });
          })(),
        ]);
        const live = await db.query<{ rel_path: string }>("SELECT rel_path FROM library_items WHERE deleted_at IS NULL AND sha256 = $1", [a.rel.slice(8, 72)]);
        for (const row of live.rows) if (!fileOk(row.rel_path)) missing++;
        // Handed back an item that is not live, while it was not the one the delete took: wrong.
        if (!(await store.getLibraryItem(again.id, same ? "one.com" : "two.com")) && again.id !== a.id) deadHandedBack++;
      }
    }
    assert.equal(missing, 0);
    assert.equal(deadHandedBack, 0);
  });

  it("wide CSVs keep their headers, row count and column count, with as many rows as fit", async () => {
    for (const [cols, cell] of [[12, 80], [20, 80], [30, 60], [40, 100]] as const) {
      const headers = Array.from({ length: cols }, (_, i) => `Column ${i}`);
      const rows = Array.from({ length: 500 }, (_, r) => Array.from({ length: cols }, (_, c) => `https://example.com/${"p".repeat(cell - 25)}/${r}-${c}`));
      const saved = await store.registerLibraryCsv({ title: `wide ${cols}x${cell}`, headers, rows, scope: "wide.example" });
      const p = saved.item.preview as { headers: string[]; rows: string[][]; rowCount: number; columnCount: number; truncated?: boolean };
      const label = `${cols} columns × ${cell} characters`;
      assert.equal(p.truncated, undefined, label);
      assert.deepEqual(p.headers, headers.slice(0, store.PREVIEW_COLS), label);
      assert.equal(p.rowCount, 500, label);
      assert.equal(p.columnCount, cols, label);
      assert.ok(p.rows.length >= 10 && p.rows.length <= store.PREVIEW_ROWS, `${label}: ${p.rows.length} rows`);
      assert.ok(p.rows.every((r) => r.length === Math.min(cols, store.PREVIEW_COLS) && r.every((c) => c.length <= 80)), label);
      assert.ok(JSON.stringify(p).length <= store.PREVIEW_BUDGET, label);
      if (cols === 12) assert.equal(p.rows.length, 20, "a narrow table keeps all 20");
    }
    // A preview handed in too big by a producer loses rows from the end, not everything.
    const fat = await store.registerLibraryFile({
      buf: "fat preview",
      kind: "doc",
      title: "t",
      origin: "chat",
      scope: "wide.example",
      preview: { headers: ["a"], rows: Array.from({ length: 50 }, (_, i) => [`${i}`.padEnd(3000, "x")]), rowCount: 50, columnCount: 1 },
    });
    const fp = fat.item.preview as { headers: string[]; rows: unknown[]; rowCount: number; truncated?: boolean };
    assert.equal(fp.truncated, undefined);
    assert.deepEqual(fp.headers, ["a"]);
    assert.equal(fp.rowCount, 50);
    assert.ok(fp.rows.length > 0 && fp.rows.length < 20);
  });

  it("a cell cut through an emoji, a NUL or a lone surrogate still registers (jsonb refuses all three)", async () => {
    const saved = await store.registerLibraryCsv({
      title: "Emoji titles",
      headers: ["Title", "Note"],
      rows: [[`${"a".repeat(78)}😀${"b".repeat(10)}`, "nul\u0000here \ud83d alone"]],
      scope: "wide.example",
    });
    assert.equal(saved.pending, false, "the row went into the database, not a sidecar");
    const [cell, note] = (saved.item.preview.rows as string[][])[0];
    assert.equal(cell, `${"a".repeat(78)}…`, "the emoji is dropped whole, not halved");
    assert.equal(note, "nulhere \uFFFD alone");
  });

  it("a title loses the bidi overrides, isolates and invisible marks that would make it read as another", async () => {
    // "\u202egnp.exe" draws as "exe.png": an AI-written or uploaded title must not pass for another file.
    const pdf = await store.registerLibraryFile({ buf: "bidi pdf", fileName: "r.pdf", kind: "pdf", title: "invoice\u202egnp.exe", origin: "chat", scope: "bidi.example" });
    assert.equal(pdf.item.title, "invoicegnp.exe");
    const all = Array.from({ length: 5 }, (_, i) => String.fromCharCode(0x202a + i)).join("") + Array.from({ length: 4 }, (_, i) => String.fromCharCode(0x2066 + i)).join("");
    const csv = await store.registerLibraryCsv({ title: `Q4${all} \u200bplan\u200f\ufeff\u00ad report`, headers: HEADERS, rows: ROWS, scope: "bidi.example" });
    assert.equal(csv.item.title, "Q4 plan report");
    assert.equal((await store.getLibraryItem(csv.id, "bidi.example"))?.title, "Q4 plan report", "stored clean, not only returned clean");
    // Joiners are spelling: an emoji family and a Persian half-space survive.
    const team = "Team \u{1f468}\u200d\u{1f469}\u200d\u{1f467} می\u200cخواهم";
    const joined = await store.registerLibraryFile({ buf: "joined", fileName: "j.md", kind: "md", title: team, origin: "chat", scope: "bidi.example" });
    assert.equal(joined.item.title, team);
    // A title that is nothing but marks falls back to the file's name, cleaned the same way.
    const upload = await store.registerLibraryUpload({ buf: Buffer.from("a,b\r\n1,2"), fileName: "data\u202ecod.csv", kind: "csv", title: "\u202e\u2066\u200b", scope: "bidi.example" });
    assert.equal(upload.item.title, "datacod");
  });

  it("a #seq past int4 is a 404 for DELETE and GET alike, never a 500", async () => {
    for (const id of ["2147483648", "99999999999", "0"]) {
      const del = await itemRoute.DELETE(request("DELETE", `/api/library/${id}`), params(id));
      assert.equal(del.status, 404, `DELETE ${id}`);
      const get = await itemRoute.GET(request("GET", `/api/library/${id}`), params(id));
      assert.equal(get.status, 404, `GET ${id}`);
    }
  });

  it("an HTML upload's excerpt is read in linear time, and still drops tags, scripts and styles", async () => {
    const kb = 256 * 1024;
    for (const [name, body] of [
      ["unclosed <", "<".repeat(kb)],
      ["unclosed <script", "<script".repeat(kb / 7)],
      ["unclosed <a", "<a x=1 ".repeat(kb / 7)],
    ] as const) {
      const t0 = Date.now();
      const res = await libraryRoute.POST(request("POST", "/api/library", { json: { upload: { fileName: "page.html", data: Buffer.from(body).toString("base64") }, siteUrl: "html.example" } }));
      const ms = Date.now() - t0;
      assert.equal(res.status, 201, name);
      assert.ok(ms < 1000, `${name}: ${ms} ms`);
    }
    const page = "<html><head><style>p{color:red}</style><script>var x = '<b>';</script></head><body><p>Hello&nbsp;<b>world</b></p><SCRIPT>bad()</SCRIPT >after</body></html>";
    const res = await libraryRoute.POST(request("POST", "/api/library", { json: { upload: { fileName: "page.html", data: Buffer.from(page).toString("base64") }, siteUrl: "html.example" } }));
    assert.equal(((await res.json()) as { item: { preview: { excerpt: string } } }).item.preview.excerpt, "Hello world after");
  });

  it("the stored type follows the extension, not what the client claimed", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001", "hex");
    let res = await libraryRoute.POST(request("POST", "/api/library", { json: { upload: { fileName: "pic.png", mime: "text/html", data: png.toString("base64") }, siteUrl: "mime.example" } }));
    assert.equal(((await res.json()) as { item: { mime: string } }).item.mime, "image/png");
    res = await libraryRoute.POST(
      request("POST", "/api/library", { json: { upload: { fileName: "data.csv", mime: "application/vnd.ms-excel", data: Buffer.from("a,b\r\n1,2").toString("base64") }, siteUrl: "mime.example" } }),
    );
    const csv = ((await res.json()) as { item: { id: string; mime: string } }).item;
    assert.equal(csv.mime, "text/csv; charset=utf-8");
    // Listed the same way, and a row saved with a forged type before the fix reads by extension too.
    const db = (await pg())!;
    await db.query("UPDATE library_items SET mime = 'text/html' WHERE id = $1", [csv.id]);
    assert.equal((await store.getLibraryItem(csv.id, "mime.example"))?.mime, "text/csv; charset=utf-8");
    // An extension the Library has no type for keeps the (cleaned) claim.
    const odd = await store.registerLibraryFile({ buf: "odd", fileName: "blob.bin", mime: "Application/X-Thing", kind: "doc", title: "Odd", origin: "chat", scope: "mime.example" });
    assert.equal(odd.item.mime, "application/x-thing");
  });

  it("leftovers of a write cut short are swept: stale ones only, and only names a write makes", async () => {
    const month = path.join(scratch, "library", "2026-01");
    const pend = path.join(scratch, "library", ".pending");
    mkdirSync(month, { recursive: true });
    mkdirSync(pend, { recursive: true });
    const uuid = "0f0e0d0c-0b0a-4908-8706-050403020100";
    const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
    const plant = (dir: string, name: string, stale: boolean) => {
      writeFileSync(path.join(dir, name), "half");
      if (stale) utimesSync(path.join(dir, name), old, old);
      return name;
    };
    const staleFile = plant(month, `${sha(501)}.csv.tmp-${uuid}`, true);
    const staleSidecar = plant(pend, `${sha(502)}.json.tmp-${uuid}`, true);
    const fresh = plant(month, `${sha(503)}.csv.tmp-${uuid}`, false);
    const foreign = plant(month, "notes.tmp-123", true);
    assert.equal(await files.sweepLibraryTemps(), 2);
    assert.ok(!readdirSync(month).includes(staleFile));
    assert.ok(!readdirSync(pend).includes(staleSidecar));
    assert.ok(readdirSync(month).includes(fresh), "a write may still be renaming this one");
    assert.ok(readdirSync(month).includes(foreign), "not a name the Library writes");

    // The first write after a start runs the sweep on its own.
    const again = plant(month, `${sha(504)}.pdf.tmp-${uuid}`, true);
    (globalThis as typeof globalThis & { __seofyLibraryTempsSweptAt?: number }).__seofyLibraryTempsSweptAt = undefined;
    await store.registerLibraryFile({ buf: "sweep trigger", fileName: "s.txt", kind: "doc", title: "Sweep", origin: "chat", scope: "mime.example" });
    assert.ok(!readdirSync(month).includes(again));
  });

  function sha(n: number): string {
    return n.toString(16).padStart(64, "0");
  }
});
