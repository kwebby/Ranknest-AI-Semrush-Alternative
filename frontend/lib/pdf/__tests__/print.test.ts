// lib/pdf/print.ts against a fake of the launcher's print service (a local HTTP server standing in
// for scripts/launcher/print.mjs): what it sends, what it refuses to send, and how every answer
// maps to a PdfError. The real service is tested in scripts/__tests__.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";

const { PdfError, isPdfError, pdfAvailable, printBridge, printPdf } = await import("../print");
const { countPdfPages, isPdf } = await import("../pages");
const { COUNT_ONLY_PDF, TRICKY_PDF } = await import("./pdf-fixtures");
const { createRenderDoc, getRenderDoc, renderDocsDir } = await import("../../reports/docs");

const SERVICE_TOKEN = "S".repeat(43);
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n" +
    "3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type/Page /Parent 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
  "latin1",
);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("cover")]);
const HTML = "<!doctype html><html><body><h1>Report</h1></body></html>";

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}
type Reply = (seen: Seen, res: http.ServerResponse) => void | Promise<void>;

/** A print service that records each request and answers with `reply`. */
async function fakeService(reply: Reply): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        /* recorded as {} */
      }
      const s = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(s);
      await reply(s, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** What the print window does: load the render URL once with the token it was given. */
async function loadLikeTheWindow(seen: Seen): Promise<boolean> {
  return (await getRenderDoc(String(seen.body.docId), String(seen.body.token))).ok;
}

const tokenFileCount = (docId: string) => readdirSync(join(renderDocsDir(), docId)).filter((f) => f.startsWith("t-")).length;

function useBridge(url: string, token = SERVICE_TOKEN) {
  process.env.SEOFY_PRINT_URL = url;
  process.env.SEOFY_PRINT_TOKEN = token;
}

async function rejectsWith(p: Promise<unknown>, code: string, message?: RegExp): Promise<InstanceType<typeof PdfError>> {
  try {
    await p;
  } catch (err) {
    assert.ok(isPdfError(err), `a PdfError, got ${String(err)}`);
    assert.equal(err.code, code, err.message);
    if (message) assert.match(err.message, message);
    return err;
  }
  assert.fail(`expected PdfError(${code})`);
}

describe("printPdf (lib/pdf/print.ts)", () => {
  let scratch = "";
  const open: { close: () => Promise<void> }[] = [];
  before(() => {
    scratch = mkdtempSync(join(tmpdir(), "ranknest-pdf-print-"));
    process.env.SEOFY_DATA_DIR = scratch;
  });
  afterEach(async () => {
    delete process.env.SEOFY_PRINT_URL;
    delete process.env.SEOFY_PRINT_TOKEN;
    await Promise.all(open.splice(0).map((s) => s.close()));
  });
  after(() => rmSync(scratch, { recursive: true, force: true }));

  async function service(reply: Reply) {
    const s = await fakeService(reply);
    open.push(s);
    useBridge(s.url);
    return s;
  }

  it("pdf_unavailable without a browser to print with, and mints no token", async () => {
    const { docId } = await createRenderDoc(HTML);
    assert.equal(pdfAvailable(), false);
    assert.equal(printBridge(), null);
    await rejectsWith(printPdf({ docId, pageSize: "A4" }), "pdf_unavailable", /needs Chrome/);
    assert.equal(tokenFileCount(docId), 1, "only the creator's token");
  });

  it("pdf_unavailable for a bridge that is not plain http on 127.0.0.1, or a malformed token", async () => {
    const { docId } = await createRenderDoc(HTML);
    for (const [url, token] of [
      ["http://example.com:4100", SERVICE_TOKEN],
      ["https://127.0.0.1:4100", SERVICE_TOKEN],
      ["http://localhost:4100", SERVICE_TOKEN],
      ["http://127.0.0.1", SERVICE_TOKEN],
      ["http://127.0.0.1:4100/elsewhere", SERVICE_TOKEN],
      ["http://user:pw@127.0.0.1:4100", SERVICE_TOKEN],
      ["not a url", SERVICE_TOKEN],
      ["http://127.0.0.1:4100", ""],
      ["http://127.0.0.1:4100", "short"],
    ]) {
      useBridge(url, token);
      assert.equal(printBridge(), null, `${url} / ${token}`);
      await rejectsWith(printPdf({ docId, pageSize: "A4" }), "pdf_unavailable");
    }
    useBridge("http://127.0.0.1:4100/", SERVICE_TOKEN);
    assert.deepEqual(printBridge(), { url: "http://127.0.0.1:4100", token: SERVICE_TOKEN });
    assert.equal(pdfAvailable(), true);
  });

  it("sends a docId and a fresh single-use render token — never a URL — and returns the PDF", async () => {
    const { docId, token: creatorToken } = await createRenderDoc(HTML);
    let windowLoaded = false;
    const s = await service(async (seen, res) => {
      windowLoaded = await loadLikeTheWindow(seen);
      json(res, 200, { pdfBase64: PDF.toString("base64"), coverPngBase64: PNG.toString("base64"), pages: 2 });
    });
    const footerHtml = `<div style="font-size:8px">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`;
    const out = await printPdf({ docId, pageSize: "Letter", landscape: true, headerFooter: { footerHtml } });

    assert.equal(s.seen.length, 1);
    const [req] = s.seen;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/print");
    assert.equal(req.headers.authorization, `Bearer ${SERVICE_TOKEN}`);
    assert.match(String(req.headers["content-type"]), /^application\/json/);
    assert.equal(req.headers.origin, undefined, "the service refuses anything with an Origin");
    assert.equal(req.headers["sec-fetch-site"], undefined);
    assert.deepEqual(Object.keys(req.body).sort(), ["docId", "footerHtml", "landscape", "pageSize", "token"]);
    assert.equal(req.body.docId, docId);
    assert.equal(req.body.pageSize, "Letter");
    assert.equal(req.body.landscape, true);
    assert.equal(req.body.footerHtml, footerHtml);
    assert.match(String(req.body.token), /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(req.body.token, creatorToken, "its own token, not the creator's");
    assert.ok(!JSON.stringify(req.body).includes("http"), "no URL anywhere in the job");
    assert.equal(windowLoaded, true, "the token it sent opens the document");

    assert.ok(Buffer.isBuffer(out.pdf) && out.pdf.equals(PDF));
    assert.equal(out.pages, 2);
    assert.ok(out.coverPng?.equals(PNG));
    assert.equal((await getRenderDoc(docId, String(req.body.token))).ok, false, "spent");
    assert.equal((await getRenderDoc(docId, creatorToken)).ok, true, "the creator's token is untouched");
  });

  it("defaults: portrait, no footer or header in the body", async () => {
    const { docId } = await createRenderDoc(HTML);
    const s = await service(async (seen, res) => {
      await loadLikeTheWindow(seen);
      json(res, 200, { pdfBase64: PDF.toString("base64"), coverPngBase64: null, pages: 2 });
    });
    const out = await printPdf({ docId, pageSize: "A4" });
    assert.deepEqual(Object.keys(s.seen[0].body).sort(), ["docId", "landscape", "pageSize", "token"]);
    assert.equal(s.seen[0].body.landscape, false);
    assert.equal(out.coverPng, undefined);
  });

  it("render_failed before any request for an unknown, malformed or expired document, or a bad page size", async () => {
    const s = await service((_seen, res) => json(res, 500, {}));
    await rejectsWith(printPdf({ docId: "0".repeat(32), pageSize: "A4" }), "render_failed", /expired/);
    await rejectsWith(printPdf({ docId: "../../etc", pageSize: "A4" }), "render_failed", /does not exist/);
    const old = await createRenderDoc(HTML, { now: Date.now() - 2 * 60 * 60_000 });
    await rejectsWith(printPdf({ docId: old.docId, pageSize: "A4" }), "render_failed", /expired/);
    const { docId } = await createRenderDoc(HTML);
    await rejectsWith(printPdf({ docId, pageSize: "A3" as "A4" }), "render_failed", /A4 or Letter/);
    assert.equal(s.seen.length, 0);
  });

  it("maps every service answer to a code, and withdraws the unused token", async () => {
    const cases: [number, Record<string, unknown>, string, RegExp?][] = [
      [504, { error: "timeout", message: "the report did not load within 20 s" }, "timeout", /did not load/],
      [503, { error: "busy" }, "timeout", /busy/],
      [401, { error: "unauthorized" }, "pdf_unavailable", /Restart/],
      [403, { error: "forbidden" }, "pdf_unavailable"],
      [404, { error: "not_found" }, "pdf_unavailable"],
      [502, { error: "render_failed", message: "the report page answered 401" }, "render_failed", /answered 401/],
      [400, { error: "bad_template", message: "footerHtml contains an inline event handler" }, "render_failed", /event handler/],
      [500, {}, "render_failed"],
    ];
    for (const [status, body, code, message] of cases) {
      const { docId } = await createRenderDoc(HTML);
      const s = await service((_seen, res) => json(res, status, body));
      const err = await rejectsWith(printPdf({ docId, pageSize: "A4" }), code, message);
      assert.equal(err.httpStatus, status);
      assert.equal((await getRenderDoc(docId, String(s.seen[0].body.token))).ok, false, `${status}: token withdrawn`);
      assert.equal(tokenFileCount(docId), 1, `${status}: only the creator's token is left`);
    }
  });

  it("pdf_unavailable when nothing listens on the bridge port", async () => {
    const { docId } = await createRenderDoc(HTML);
    const s = await fakeService((_seen, res) => json(res, 200, {}));
    await s.close();
    useBridge(s.url);
    await rejectsWith(printPdf({ docId, pageSize: "A4" }), "pdf_unavailable", /not answering/);
    assert.equal(tokenFileCount(docId), 1);
  });

  it("timeout when the service never answers; the caller's own abort passes through as is", async () => {
    const { docId } = await createRenderDoc(HTML);
    await service(() => undefined); // holds the request open
    const started = Date.now();
    await rejectsWith(printPdf({ docId, pageSize: "A4", timeoutMs: 300 }), "timeout");
    assert.ok(Date.now() - started < 5000);

    const ac = new AbortController();
    const reason = new Error("member closed the chat");
    setTimeout(() => ac.abort(reason), 100);
    await assert.rejects(printPdf({ docId, pageSize: "A4", signal: ac.signal, timeoutMs: 10_000 }), (err) => err === reason);
    assert.equal(tokenFileCount(docId), 1);
  });

  it("render_failed for a 200 that is not a PDF; a cover that is not a PNG is dropped", async () => {
    const { docId } = await createRenderDoc(HTML);
    await service((_seen, res) => json(res, 200, { pdfBase64: Buffer.from("<html>nope</html>").toString("base64"), pages: 1 }));
    await rejectsWith(printPdf({ docId, pageSize: "A4" }), "render_failed", /not a PDF/);
    await Promise.all(open.splice(0).map((x) => x.close()));
    await service((_seen, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{not json");
    });
    await rejectsWith(printPdf({ docId, pageSize: "A4" }), "render_failed", /unreadable/);
    await Promise.all(open.splice(0).map((x) => x.close()));
    await service((_seen, res) => json(res, 200, { pdfBase64: PDF.toString("base64"), coverPngBase64: Buffer.from("GIF89a").toString("base64"), pages: 9 }));
    const out = await printPdf({ docId, pageSize: "A4" });
    assert.equal(out.coverPng, undefined);
    assert.equal(out.pages, 2, "counted from the PDF itself, not taken on trust");
  });
});

describe("countPdfPages / isPdf (lib/pdf/pages.ts)", () => {
  it("counts /Type /Page objects, not the /Pages tree", () => {
    assert.equal(countPdfPages(PDF), 2);
    assert.equal(isPdf(PDF), true);
    assert.equal(isPdf(Buffer.from("<html>")), false);
  });
  it("falls back to the page tree's /Count when the pages are not readable", () => {
    assert.equal(countPdfPages(Buffer.from("%PDF-1.7\n<< /Type /Pages /Kids [] /Count 7 >>", "latin1")), 7);
    assert.equal(countPdfPages(Buffer.from("%PDF-1.7", "latin1")), 0);
  });
  it("ignores /Type /Page spelled by report text: the /Title, a link's /URI, other strings, a comment, a stream", () => {
    // A 1-page report titled "… /Type /Page …" with three such links used to count as 5 pages.
    assert.equal(countPdfPages(TRICKY_PDF), 2);
    assert.equal(countPdfPages(COUNT_ONLY_PDF), 7, "the /Count fallback does not read strings either");
  });
});
