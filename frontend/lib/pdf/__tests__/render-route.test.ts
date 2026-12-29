// GET /api/reports/render/[docId], driven through its real handler against a scratch data folder:
// the CSP and headers it serves a document with, and when it refuses.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

const route = await import("../../../app/api/reports/render/[docId]/route");
const { createRenderDoc, getRenderDoc } = await import("../../reports/docs");

const ORIGIN = "http://127.0.0.1:7171";
const HTML = `<!doctype html><html><body><h1>Report</h1><script>document.body.textContent="ran"</script></body></html>`;

function get(docId: string, token: string | null, headers: Record<string, string> = {}): Promise<Response> {
  const query = token === null ? "" : `?t=${encodeURIComponent(token)}`;
  const req = new NextRequest(`${ORIGIN}/api/reports/render/${docId}${query}`, {
    headers: { host: "127.0.0.1:7171", "sec-fetch-site": "none", ...headers },
  });
  return route.GET(req, { params: Promise.resolve({ docId }) });
}

describe("GET /api/reports/render/[docId]", () => {
  let scratch = "";
  before(() => {
    scratch = mkdtempSync(join(tmpdir(), "ranknest-render-route-"));
    process.env.SEOFY_DATA_DIR = scratch;
  });
  after(() => rmSync(scratch, { recursive: true, force: true }));

  it("serves the stored HTML once, inert: no script, no connections, no frames", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    const res = await get(docId, token);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), HTML);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    const csp = res.headers.get("content-security-policy") ?? "";
    for (const part of [
      "default-src 'none'",
      "img-src data: 'self'",
      "style-src 'unsafe-inline' 'self'",
      "font-src data: 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'self'",
    ]) {
      assert.ok(csp.split("; ").includes(part), `CSP has ${part}: ${csp}`);
    }
    assert.ok(!/script-src|connect-src|unsafe-eval/.test(csp), "nothing re-allows script or connections");
    // A <meta http-equiv="refresh"> in a preview frame or a browser tab is stopped only by the
    // sandbox; an allow-* token would hand back part of what it takes away.
    assert.ok(csp.split("; ").includes("sandbox"), `CSP sandboxes the document: ${csp}`);
    assert.ok(!/allow-/.test(csp), "with no allow-* token");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");

    const again = await get(docId, token);
    assert.equal(again.status, 401, "the token was spent");
    assert.match(again.headers.get("content-type") ?? "", /^text\/plain/);
  });

  it("401 for a wrong or missing token, 404 for an unknown or malformed docId", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    const other = await createRenderDoc(HTML);
    assert.equal((await get(docId, other.token)).status, 401);
    assert.equal((await get(docId, null)).status, 401);
    assert.equal((await get(docId, "nope")).status, 401);
    assert.equal((await get("0".repeat(32), token)).status, 404);
    assert.equal((await get("..%2F..%2Fetc", token)).status, 404);
    assert.equal((await get(docId, token)).status, 200, "none of those spent the real token");
  });

  it("refuses another host (DNS rebinding) and a cross-site request without spending the token", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    const rebound = await get(docId, token, { host: "attacker.example:7171" });
    assert.equal(rebound.status, 403);
    assert.deepEqual(await rebound.json(), { error: "bad_host" });
    assert.equal((await get(docId, token, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await getRenderDoc(docId, token)).ok, true, "still unspent");
  });

  it("serves a same-origin preview frame", async () => {
    const { docId, token } = await createRenderDoc(HTML);
    assert.equal((await get(docId, token, { "sec-fetch-site": "same-origin", "sec-fetch-dest": "iframe" })).status, 200);
  });
});
