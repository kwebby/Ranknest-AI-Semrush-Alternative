// The print service: what it accepts, and how long one job may hold one of the two places, with a stand-in for the
// browser. With RANKNEST_TEST_CHROME=1 it also prints a page with a real browser from this computer.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import { createChrome, findChrome } from "../launcher/chrome.mjs";
import { startControl } from "../launcher/control.mjs";
import { createPrinter } from "../launcher/print.mjs";
import { ask, until } from "./helpers.mjs";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Page /Parent 3 0 R >>\nendobj\n2 0 obj\n<< /Type /Page /Parent 3 0 R >>\nendobj\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const never = () => new Promise(() => {});
const open = [];
afterEach(async () => { for (const stop of open.splice(0)) await stop(); });

/** `behaviour` names the steps that never answer. */
async function service(behaviour = {}, opts = {}) {
  const pages = [], log = [];
  const browser = {
    async open(asked) {
      const page = { asked, calls: [], closed: false };
      pages.push(page);
      const step = (name, value) => async () => { page.calls.push(name); return behaviour[name] === "hang" ? never() : behaviour[name] ?? value; };
      return { load: step("load", 200), settle: step("settle"), cover: step("cover", PNG), print: async (o) => { page.options = o; return step("print", PDF)(); }, gone: () => null, close: async () => { page.closed = true; } };
    },
  };
  const printer = createPrinter({ browser, getServerPort: () => 4321, maxConcurrent: 1, log: (l) => log.push(l), ...opts });
  const control = await startControl({ id: "test", printer, actions: {} });
  const stop = async () => { printer.stop(); await control.close(); };
  open.push(stop);
  return { printer, control, pages, log, stop };
}
const job = { docId: "a".repeat(32), token: "T".repeat(43), pageSize: "A4" };
const post = ({ control }, body = job, more = {}) =>
  ask(`${control.url}/print`, { method: "POST", headers: { authorization: `Bearer ${control.token}`, "content-type": "application/json", ...more.headers }, body: typeof body === "string" ? body : JSON.stringify(body), onRequest: more.onRequest });

describe("printing", () => {
  it("prints the one document it's asked for", async () => {
    const s = await service();
    const out = await post(s, { ...job, pageSize: "Letter", landscape: true, footerHtml: "<div>Page</div>" });
    assert.equal(out.status, 200, out.text);
    assert.deepEqual(out.body, { pdfBase64: PDF.toString("base64"), coverPngBase64: PNG.toString("base64"), pages: 2 });
    const [page] = s.pages;
    assert.deepEqual([page.asked.target, page.asked.width, page.asked.height], [`http://127.0.0.1:4321/api/reports/render/${job.docId}?t=${job.token}`, 1056, 816]);
    assert.deepEqual([page.options.landscape, page.options.headerTemplate, page.options.footerTemplate], [true, "<span></span>", "<div>Page</div>"]);
    assert.equal(page.closed, true);
    assert.doesNotMatch(s.log.join("\n"), new RegExp(job.token));
  });

  it("refuses anything that isn't a document's name", async () => {
    const s = await service();
    for (const [change, error] of [
      [{ docId: "../../etc/passwd" }, "bad_doc_id"], [{ docId: `${"a".repeat(31)}?` }, "bad_doc_id"], [{ token: "short" }, "bad_render_token"], [{ pageSize: "A3" }, "bad_page_size"],
      [{ pageSize: "constructor" }, "bad_page_size"], [{ landscape: "yes" }, "bad_landscape"], [{ footerHtml: "<img src=https://evil.example/x>" }, "bad_template"], [{ headerHtml: "<p onclick=x()>" }, "bad_template"],
    ]) {
      const out = await post(s, { ...job, ...change });
      assert.deepEqual([out.status, out.body.error], [400, error], JSON.stringify(change));
    }
    assert.equal((await post(s, "{")).body.error, "bad_json");
    assert.equal((await post(s, "null")).body.error, "bad_json");
    assert.equal((await post(s, "x".repeat(70_000))).status, 413);
    assert.equal(s.pages.length, 0);
  });

  it("says so when the page doesn't answer as it should", async () => {
    const missing = await post(await service({ load: 404 }));
    assert.deepEqual([missing.status, missing.body.error], [502, "render_failed"]);
    const wrong = await post(await service({ print: Buffer.from("not a pdf") }));
    assert.match(wrong.body.message, /not a PDF/);
  });

  it("a cover that never comes costs the cover, not the PDF", async () => {
    const s = await service({ cover: "hang" }, { coverTimeoutMs: 100 });
    const out = await post(s);
    assert.deepEqual([out.status, out.body.pages, out.body.coverPngBase64], [200, 2, null]);
    assert.ok(out.ms < 2000);
  });

  it("a job past its limit ends there, and the next one gets its place", async () => {
    const behaviour = { cover: "hang" };
    const s = await service(behaviour, { coverTimeoutMs: 60_000, jobTimeoutMs: 300 });
    const first = post(s);
    await until(() => s.pages[0]?.calls.includes("cover"));
    delete behaviour.cover;
    const second = post(s);
    assert.deepEqual([(await first).status, (await first).body.error], [504, "timeout"]);
    assert.equal(s.pages[0].closed, true);
    assert.equal((await second).status, 200);
    assert.equal(s.printer.stats().peak, 1);
  });

  it("a caller that hangs up frees its place", async () => {
    const s = await service({ load: "hang" });
    let req;
    const answer = post(s, job, { onRequest: (r) => { req = r; } }).catch(() => "hung up");
    await until(() => s.pages[0]?.calls.includes("load"));
    req.destroy();
    assert.equal(await answer, "hung up");
    await until(() => s.pages[0].closed && s.printer.stats().running === 0);
    assert.match(s.log.join("\n"), /failed \(stopped\): the caller stopped waiting/);
  });

  it("only so many may wait, and stopping ends them all", async () => {
    const s = await service({ print: "hang" }, { maxQueue: 1 });
    const running = post(s);
    await until(() => s.pages[0]?.calls.includes("print"));
    const waiting = post(s);
    await until(() => s.printer.stats().queued === 1);
    assert.deepEqual([(await post(s)).status], [503]);
    s.printer.stop();
    assert.deepEqual([(await running).body.error, (await waiting).body.error], ["stopped", "stopped"]);
    assert.equal(s.pages[0].closed, true);
  });
});

describe("a real browser", { skip: process.env.RANKNEST_TEST_CHROME !== "1" && "set RANKNEST_TEST_CHROME=1 to print with one" }, () => {
  it("prints a page, with its own scripts off and nothing loaded from anywhere else", async () => {
    const asked = [];
    const server = http.createServer((req, res) => {
      asked.push(req.url);
      if (req.url.endsWith(".png")) return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>t</title><h1>One</h1><img src="/own.png"><img src="http://127.0.0.1:1/other.png"><img src="https://example.com/x.png"><iframe src="/frame"></iframe>
        <script>document.body.innerHTML = "<p style='break-before:page'>a</p><p style='break-before:page'>b</p>"; fetch("/from-script")</script><p style="break-before:page">Two</p>`);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const log = [];
    const chrome = createChrome({ find: () => findChrome(), log: (l) => log.push(l), noSandbox: process.env.RANKNEST_CHROME_NO_SANDBOX === "1" });
    open.push(() => chrome.stop(), () => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
    const s = await service({}, { browser: chrome, getServerPort: () => server.address().port, log: (l) => log.push(l) });
    const out = await post(s, { ...job, footerHtml: `<div style="font-size:8px">Page <span class="pageNumber"></span></div>` });
    assert.equal(out.status, 200, `${out.text}\n${log.join("\n")}`);
    assert.equal(out.body.pages, 2);
    assert.equal(Buffer.from(out.body.coverPngBase64, "base64").readUInt32BE(16), 640);
    assert.deepEqual(asked, [`/api/reports/render/${job.docId}?t=${job.token}`, "/own.png"]);
    assert.match(log.join("\n"), /blocked Image http:\/\/127\.0\.0\.1:1\/other\.png/);
  });
});
