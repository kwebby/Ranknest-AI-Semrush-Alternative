// lib/reports/docs.ts: the short-lived HTML documents the print bridge and the preview render,
// and the single-use tokens that guard them. Every case runs against a scratch data folder.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const docs = await import("../../reports/docs");
const {
  RENDER_DOC_TTL_MS,
  RENDER_TOKEN_TTL_MS,
  createRenderDoc,
  deleteRenderDoc,
  getRenderDoc,
  isRenderDocId,
  isRenderToken,
  issueRenderToken,
  renderDocUrl,
  renderDocsDir,
  revokeRenderToken,
  sweepRenderDocs,
} = docs;

const HTML = `<!doctype html><html><head><title>Audit</title></head><body><h1>Example report</h1></body></html>`;
const MIN = 60_000;

/**
 * docs.ts loaded anew, as a server start loads it: its own sweep clock and timer, and the sweep
 * that runs on load, against whatever SEOFY_DATA_DIR is set now.
 */
async function freshDocs(): Promise<typeof docs> {
  const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: false });
  return (await jiti.import(path.join(frontend, "lib/reports/docs.ts"))) as typeof docs;
}

/** Wait on file system work no test can await (a sweep started by a module load or a timer). */
async function until(test: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000 && !test(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(test(), what);
}

/** Run `body` against a data folder of its own, so another instance's sweeps see only this. */
async function inOwnDataDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "ranknest-render-docs-own-"));
  const previous = process.env.SEOFY_DATA_DIR;
  process.env.SEOFY_DATA_DIR = dir;
  try {
    await body(dir);
  } finally {
    process.env.SEOFY_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("render documents (lib/reports/docs.ts)", () => {
  let scratch = "";
  before(() => {
    scratch = mkdtempSync(join(tmpdir(), "ranknest-render-docs-"));
    process.env.SEOFY_DATA_DIR = scratch;
  });
  after(() => rmSync(scratch, { recursive: true, force: true }));

  const files = (docId: string) => readdirSync(join(renderDocsDir(), docId)).sort();
  const tokenFiles = (docId: string) => files(docId).filter((f) => f.startsWith("t-"));

  it("lives under <SEOFY_DATA_DIR>/reports-render, never the app folder", () => {
    assert.equal(renderDocsDir(), join(scratch, "reports-render"));
  });

  it("stores the document and hands back a 32-hex docId and a 43-char token", async () => {
    const { docId, token, expiresAt } = await createRenderDoc(HTML);
    assert.match(docId, /^[a-f0-9]{32}$/);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(isRenderDocId(docId) && isRenderToken(token));
    assert.ok(Math.abs(Date.parse(expiresAt) - (Date.now() + RENDER_DOC_TTL_MS)) < 5000);
    assert.equal(readFileSync(join(renderDocsDir(), docId, "doc.html"), "utf8"), HTML);
    assert.equal(tokenFiles(docId).length, 1);
    assert.deepEqual(files(docId).filter((f) => !f.startsWith("t-")), ["doc.html", "meta.json"]);
    assert.equal(renderDocUrl(docId, token), `/api/reports/render/${docId}?t=${token}`);
  });

  it("keeps only a hash of the token on disk", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    for (const f of files(docId)) {
      assert.ok(!f.includes(token), "not in a file name");
      assert.ok(!readFileSync(join(renderDocsDir(), docId, f), "utf8").includes(token), `not inside ${f}`);
    }
  });

  it("serves the document once per token", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    assert.deepEqual(await getRenderDoc(docId, token), { ok: true, html: HTML });
    assert.deepEqual(await getRenderDoc(docId, token), { ok: false, reason: "bad_token" });
    assert.equal(tokenFiles(docId).length, 0, "spent tokens leave nothing behind");
  });

  it("requests racing on one token: exactly one gets the document, every time", async () => {
    // Many rounds: a claim by unlink passed now and then and failed most of the time on APFS.
    for (let round = 0; round < 25; round++) {
      const { docId, token } = await createRenderDoc(HTML);
      const results = await Promise.all(Array.from({ length: 8 }, () => getRenderDoc(docId, token)));
      assert.equal(results.filter((r) => r.ok).length, 1, `round ${round}`);
      assert.deepEqual(files(docId), ["doc.html", "meta.json"], "the claimed token file is cleaned up");
    }
  });

  it("a wrong, malformed or missing token is bad_token; it spends nothing", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    const other = await createRenderDoc(HTML);
    for (const t of [other.token, "A".repeat(43), "short", "", `${token}x`, token.slice(1)]) {
      assert.deepEqual(await getRenderDoc(docId, t), { ok: false, reason: "bad_token" }, JSON.stringify(t));
    }
    assert.equal((await getRenderDoc(docId, token)).ok, true, "the real token still works");
  });

  it("a malformed or unknown docId is not_found, before any token is read", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    const bad = ["", "../../etc/passwd", docId.toUpperCase(), docId.slice(1), `${docId}0`, `${docId.slice(0, 31)}/`, "0".repeat(32)];
    for (const id of bad) assert.deepEqual(await getRenderDoc(id, token), { ok: false, reason: "not_found" }, id);
    assert.equal(isRenderDocId("../x"), false);
    assert.equal((await getRenderDoc(docId, token)).ok, true, "none of those spent the token");
  });

  it("issueRenderToken mints another single-use token for a live document only", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    const second = await issueRenderToken(docId);
    assert.ok(second && isRenderToken(second) && second !== token);
    assert.equal((await getRenderDoc(docId, second)).ok, true);
    assert.equal((await getRenderDoc(docId, token)).ok, true, "the first token is independent");
    assert.equal(await issueRenderToken("0".repeat(32)), null);
    assert.equal(await issueRenderToken("../x"), null);
  });

  it("a token lapses after its TTL, and presenting it late spends it", async () => {
    const now = Date.now();
    const { docId } = await createRenderDoc(HTML, { now });
    const t = await issueRenderToken(docId, { now, ttlMs: 1000 });
    assert.ok(t);
    assert.deepEqual(await getRenderDoc(docId, t, { now: now + 2000 }), { ok: false, reason: "bad_token" });
    assert.deepEqual(await getRenderDoc(docId, t, { now }), { ok: false, reason: "bad_token" });
    // The default TTL is ten minutes.
    const d = await createRenderDoc(HTML, { now });
    assert.deepEqual(await getRenderDoc(d.docId, d.token, { now: now + RENDER_TOKEN_TTL_MS + 1000 }), { ok: false, reason: "bad_token" });
  });

  it("a token never outlives its document", async () => {
    const now = Date.now();
    const { docId } = await createRenderDoc(HTML, { now });
    const late = await issueRenderToken(docId, { now: now + 55 * MIN, ttlMs: 2 * 60 * MIN });
    assert.ok(late);
    const stored = tokenFiles(docId).map((f) => Number(readFileSync(join(renderDocsDir(), docId, f), "utf8")));
    assert.ok(stored.includes(now + RENDER_DOC_TTL_MS), `capped at the document's hour: ${stored.join(", ")}`);
  });

  it("a document past its hour is gone: not_found, no new tokens, folder removed", async () => {
    const now = Date.now();
    const { docId, token } = await createRenderDoc(HTML, { now });
    const later = now + RENDER_DOC_TTL_MS + 1000;
    assert.equal(await issueRenderToken(docId, { now: later }), null);
    assert.deepEqual(await getRenderDoc(docId, token, { now: later }), { ok: false, reason: "not_found" });
    assert.equal(existsSync(join(renderDocsDir(), docId)), false);
  });

  it("sweep removes documents past their hour and half-written folders, and nothing else", async () => {
    const now = Date.now();
    const old = await createRenderDoc(HTML, { now: now - 2 * RENDER_DOC_TTL_MS });
    const fresh = await createRenderDoc(HTML, { now });
    const halfWritten = "f".repeat(32);
    mkdirSync(join(renderDocsDir(), halfWritten));
    const longAgo = new Date(now - 3 * RENDER_DOC_TTL_MS);
    utimesSync(join(renderDocsDir(), halfWritten), longAgo, longAgo);
    const strayButYoung = "e".repeat(32);
    mkdirSync(join(renderDocsDir(), strayButYoung));
    mkdirSync(join(renderDocsDir(), "not-a-doc"));
    utimesSync(join(renderDocsDir(), "not-a-doc"), longAgo, longAgo);

    assert.ok((await sweepRenderDocs({ now })) >= 2);
    assert.equal(existsSync(join(renderDocsDir(), old.docId)), false);
    assert.equal(existsSync(join(renderDocsDir(), halfWritten)), false);
    assert.equal(existsSync(join(renderDocsDir(), strayButYoung)), true, "a folder still being written is left");
    assert.equal(existsSync(join(renderDocsDir(), "not-a-doc")), true, "not ours to judge");
    assert.equal((await getRenderDoc(fresh.docId, fresh.token, { now })).ok, true);
    // A meta.json-less folder is never served, however young.
    assert.equal(await issueRenderToken(strayButYoung), null);
  });

  it("revokeRenderToken withdraws an unused token", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    await revokeRenderToken(docId, token);
    assert.deepEqual(await getRenderDoc(docId, token), { ok: false, reason: "bad_token" });
    await revokeRenderToken(docId, token); // again: harmless
    await revokeRenderToken("../x", token);
  });

  it("deleteRenderDoc removes a document now, and only a docId-shaped one", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    assert.equal(await deleteRenderDoc("../reports-render"), false);
    assert.equal(await deleteRenderDoc(docId), true);
    assert.deepEqual(await getRenderDoc(docId, token), { ok: false, reason: "not_found" });
  });

  it("refuses an empty document and a runaway one", async () => {
    await assert.rejects(createRenderDoc(""), /needs its HTML/);
    await assert.rejects(createRenderDoc("x".repeat(40 * 1024 * 1024 + 1)), /too large/);
  });

  it("a document an earlier run left goes as soon as the server loads the module", () =>
    inOwnDataDir(async (dir) => {
      const left = await createRenderDoc(HTML, { now: Date.now() - 2 * RENDER_DOC_TTL_MS });
      const young = await createRenderDoc(HTML);
      assert.ok(existsSync(join(dir, "reports-render", left.docId)));
      await freshDocs(); // a server start: nothing printed, nothing served
      await until(() => !existsSync(join(dir, "reports-render", left.docId)), "the expired document was swept on load");
      assert.ok(existsSync(join(dir, "reports-render", young.docId)), "a young one stays");
    }));

  it("serving a document sweeps the folder too", () =>
    inOwnDataDir(async (dir) => {
      const fresh = await freshDocs(); // its last sweep: now, on load
      const now = Date.now();
      const old = await fresh.createRenderDoc(HTML, { now: now - 2 * RENDER_DOC_TTL_MS });
      const served = await fresh.createRenderDoc(HTML, { now });
      assert.ok(existsSync(join(dir, "reports-render", old.docId)), "creating did not sweep: too soon after the last");
      // Six minutes on, past the five-minute throttle; the render route's GET is a getRenderDoc.
      assert.equal((await fresh.getRenderDoc(served.docId, served.token, { now: now + 6 * MIN })).ok, true);
      assert.equal(existsSync(join(dir, "reports-render", old.docId)), false, "the expired one went with it");
    }));

  it("while the server runs, a timer sweeps the last document once its hour is up", (t) =>
    inOwnDataDir(async (dir) => {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const fresh = await freshDocs();
      const last = await fresh.createRenderDoc(HTML); // the day's last report, never deleted by its caller
      const folder = join(dir, "reports-render", last.docId);
      t.mock.timers.tick(RENDER_DOC_TTL_MS - MIN);
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
      assert.ok(existsSync(folder), "not before its hour");
      t.mock.timers.tick(2 * MIN);
      await until(() => !existsSync(folder), "swept by the timer, with no request to ride along with");
    }));
});
