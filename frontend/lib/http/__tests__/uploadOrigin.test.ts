// hasForeignOrigin, which now compares the Origin with this server's own (port included) instead
// of asking only whether it is loopback, and the one write that leans on it with no middleware in
// front: POST /api/backup/upload, left out of the matcher so Next does not cut its body at 10 MB.
// Another app on this machine (on 127.0.0.1:7999) is "same-site" with the app, so the
// route's own `cross-site` check let it through to the handler; its Origin now gives it away. The
// app's own upload, Origin and all, still lands.
//
// A scratch data folder (middleware.test.ts's when the whole folder runs, else one of our own), so
// the upload that is meant to land lands there. No network, no running app.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { hasForeignOrigin, refuseCrossSite } from "../sameOrigin";

const inherited = process.env.SEOFY_DATA_DIR;
const scratch = inherited && path.basename(inherited).startsWith("ranknest-http-") ? null : mkdtempSync(path.join(tmpdir(), "ranknest-http-upload-"));
if (scratch) process.env.SEOFY_DATA_DIR = scratch;
after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const { isCrossSite } = await import("../../../app/api/backup/_lib/respond");
const uploadRoute = await import("../../../app/api/backup/upload/route");
const { incomingDir } = await import("@/lib/backup/paths");

const OWN = "http://127.0.0.1:7171";

/** A request as the server sees it: Host is the address the client dialled. */
function req(headers: Record<string, string> = {}, base = OWN, url = "/api/backup/upload"): NextRequest {
  return new NextRequest(`${base}${url}`, { method: "POST", headers: { host: new URL(base).host, ...headers } });
}

/** Origin values against Host 127.0.0.1:7171, and whether they are this server. */
const ORIGINS: [string | null, boolean][] = [
  [null, true],
  ["http://127.0.0.1:7171", true],
  ["HTTP://127.0.0.1:7171", true],
  ["http://127.0.0.1:7171/", true], // a trailing slash is still the same origin
  ["http://127.0.0.1:7999", false], // any other local server
  ["http://127.0.0.1", false],
  ["http://localhost:7171", false], // another name for the machine is another origin
  ["http://[::1]:7171", false],
  ["https://127.0.0.1:7171", false],
  ["https://evil.example", false],
  ["http://127.0.0.1:7171.evil.example", false],
  // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
  [["http://127.0.0.1:7171", "evil.example"].join("@"), false],
  ["null", false], // sandboxed frames, file://
  ["", false],
  ["not a url", false],
];

describe("hasForeignOrigin: this server's own origin, port included", () => {
  for (const [origin, own] of ORIGINS) {
    it(`Origin ${origin === null ? "absent" : JSON.stringify(origin)} → ${own ? "own" : "foreign"}`, () => {
      assert.equal(hasForeignOrigin(req(origin === null ? {} : { origin })), !own);
    });
  }

  it("the other names the app is reached by are its own when the request was sent there", () => {
    assert.equal(hasForeignOrigin(req({ origin: "http://localhost:7171" }, "http://localhost:7171")), false);
    assert.equal(hasForeignOrigin(req({ origin: "http://[::1]:7171" }, "http://[::1]:7171")), false);
    assert.equal(hasForeignOrigin(req({ host: "LOCALHOST:7171", origin: "http://localhost:7171" }, "http://localhost:7171")), false);
    assert.equal(hasForeignOrigin(req({ origin: "http://localhost:7999" }, "http://localhost:7171")), true);
  });
});

describe("refuseCrossSite: the per-route wall now matches the middleware's", () => {
  const json = { "content-type": "application/json" };
  it("refuses JSON from another app on this machine, with or without Sec-Fetch-Site", async () => {
    const refused: Record<string, string>[] = [
      { ...json, origin: "http://127.0.0.1:7999", "sec-fetch-site": "same-site" },
      { ...json, origin: "http://127.0.0.1:7999" }, // a browser too old for Sec-Fetch-Site
      { ...json, "sec-fetch-site": "same-site" },
    ];
    for (const headers of refused) {
      const res = refuseCrossSite(req(headers));
      assert.equal(res?.status, 403, JSON.stringify(headers));
      assert.deepEqual(await res?.json(), { error: "cross_site" });
    }
  });

  it("lets the app's own JSON, a typed address's and a program's through", () => {
    assert.equal(refuseCrossSite(req({ ...json, origin: OWN, "sec-fetch-site": "same-origin" })), null);
    assert.equal(refuseCrossSite(req({ ...json, "sec-fetch-site": "none" })), null);
    assert.equal(refuseCrossSite(req(json)), null);
  });
});

describe("POST /api/backup/upload (outside the middleware): another app on this machine is refused", () => {
  const upload = { "x-ranknest-upload": "1", "content-type": "application/octet-stream" };
  const files = () => {
    try {
      return readdirSync(incomingDir());
    } catch {
      return [];
    }
  };
  const send = (headers: Record<string, string>, name = "restore.rnbackup", body = new TextEncoder().encode("not really a backup")) =>
    uploadRoute.POST(
      new NextRequest(`${OWN}/api/backup/upload?name=${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { host: "127.0.0.1:7171", "content-length": String(body.length), ...upload, ...headers },
        body,
      }),
    );

  it("isCrossSite (the route's own check) now catches another local app by its Origin", () => {
    assert.equal(isCrossSite(req({ ...upload, origin: "http://127.0.0.1:7999", "sec-fetch-site": "same-site" })), true);
    assert.equal(isCrossSite(req({ ...upload, origin: "http://localhost:7171" })), true);
    assert.equal(isCrossSite(req({ ...upload, origin: OWN, "sec-fetch-site": "same-origin" })), false);
    assert.equal(isCrossSite(req(upload)), false);
  });

  it("a same-site upload from 127.0.0.1:7999 never reaches the handler and keeps no file; the app's own lands", async () => {
    const before = files();
    const refused: Record<string, string>[] = [
      { origin: "http://127.0.0.1:7999", "sec-fetch-site": "same-site" }, // another app on this machine
      { origin: "http://127.0.0.1:7999" }, // a browser too old for Sec-Fetch-Site
      { origin: "http://localhost:7171", "sec-fetch-site": "same-site" }, // the machine under another name
      { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    ];
    for (const headers of refused) {
      const res = await send(headers);
      assert.equal(res.status, 403, JSON.stringify(headers));
      assert.deepEqual(await res.json(), { error: "Uploads must come from RanknestAI itself.", code: "forbidden" });
    }
    assert.deepEqual(files(), before, "no ref from a refused upload");

    // The app's own upload sends its Origin (browsers do on every POST) and still lands.
    const ok = await send({ origin: OWN, "sec-fetch-site": "same-origin" });
    assert.equal(ok.status, 200);
    const { ref, name, bytes } = (await ok.json()) as { ref: string; name: string; bytes: number };
    assert.match(ref, /^upload-[0-9a-f-]+\.rnbackup$/);
    assert.equal(name, "restore.rnbackup");
    assert.equal(bytes, "not really a backup".length);
    assert.deepEqual(files().sort(), [...before, ref].sort());

    // A program (no browser headers) reaches the handler too; a bad name stops it there.
    const program = await send({}, "notes.txt");
    assert.equal(program.status, 400);
    assert.equal(((await program.json()) as { code: string }).code, "bad_request");
  });
});
