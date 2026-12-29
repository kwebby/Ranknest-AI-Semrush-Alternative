// "This site's brand" (lib/reports/brand/resolve): whose Brand Voice a report wears, on a REAL
// PGlite in the run's scratch data folder with two profiles; and the site logo's fetch
// (lib/reports/brand/remote), which a crawled site points: public addresses only, every redirect
// hop checked, a byte cap and a deadline. The "network" is a local HTTP server reached through an
// injected resolver, so no request leaves this machine.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { saveBrain } from "@/lib/brand/store";
import { pg } from "@/lib/db/pg";
import { fetchPublicBytes, isPublicAddress, publicHttpUrl, type Resolver } from "../brand/remote";
import { inlineSiteLogo, resolveReportBrand, siteBrandFor } from "../brand/resolve";
import { emptyKit } from "../brand/types";
import { brandProfile } from "./fixtures";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/* ───────────────────────────── whose brand ───────────────────────────── */

describe("siteBrandFor: the audited domain's own Brand Voice, never the header's", () => {
  const NORTHWIND = "sc-domain:northwind.example";
  const GLOBEX = "https://www.globex.example/";

  before(async () => {
    assert.ok(await pg(), "PGlite starts in the scratch folder");
    await saveBrain(brandProfile(NORTHWIND, "Northwind Traders", "#c2410c", "NORTHWIND-VOICE"));
    await saveBrain(brandProfile(GLOBEX, "Globex", "#1d4ed8", "GLOBEX-VOICE"));
  });

  it("the selected property's profile when it is the audited site", async () => {
    assert.equal((await siteBrandFor(NORTHWIND, "northwind.example"))?.name, "Northwind Traders");
    assert.equal((await siteBrandFor(GLOBEX, "globex.example"))?.name, "Globex", "www. and the URL form are the same site");
  });

  it("another connected property's run wears THAT property's brand, whatever the header says", async () => {
    const b = await siteBrandFor(NORTHWIND, "globex.example");
    assert.equal(b?.name, "Globex");
    assert.equal(b?.property, GLOBEX);
    assert.equal((await siteBrandFor(GLOBEX, "northwind.example"))?.name, "Northwind Traders");
  });

  it("a domain with no profile of its own has no site brand: never the selected property's", async () => {
    assert.equal(await siteBrandFor(NORTHWIND, "prospect.example"), null);
    assert.equal(await siteBrandFor(null, "prospect.example"), null);
    assert.equal(await siteBrandFor(NORTHWIND, ""), null);
  });

  it("a subdomain wears its parent domain's brand, never a sibling's or a look-alike's", async () => {
    assert.equal((await siteBrandFor(NORTHWIND, "blog.northwind.example"))?.name, "Northwind Traders");
    assert.equal((await siteBrandFor(GLOBEX, "shop.eu.northwind.example"))?.name, "Northwind Traders", "whatever the header says");
    assert.equal(await siteBrandFor(NORTHWIND, "notnorthwind.example"), null, "a suffix is not a parent");
    assert.equal(await siteBrandFor(NORTHWIND, "northwind.example.evil.test"), null, "a prefix is not a parent");
  });

  it("the look follows: the audited site's colours on the cover", async () => {
    const site = await siteBrandFor(NORTHWIND, "globex.example");
    const look = await resolveReportBrand("site", { kit: emptyKit(), site });
    assert.equal(look.source, "site");
    assert.equal(look.name, "Globex");
    assert.equal(look.palette.primary, "#1d4ed8");
  });
});

/* ───────────────────────────── addresses ───────────────────────────── */

describe("remote: which addresses a crawled site may point the server at", () => {
  it("isPublicAddress: loopback, private, link-local, NAT, mapped and reserved are not public", () => {
    for (const ip of [
      "127.0.0.1",
      "127.8.9.10",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "fc12:3456::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "64:ff9b::a00:1",
      "2002:7f00:1::1",
      "not an ip",
    ]) {
      assert.equal(isPublicAddress(ip), false, ip);
    }
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) assert.equal(isPublicAddress(ip), true, ip);
  });

  it("publicHttpUrl: http(s) to a qualified, non-local host; IP literals only when public", () => {
    for (const bad of [
      "file:///etc/passwd",
      "ftp://example.com/x.png",
      "http://localhost/x.png",
      "http://app.localhost/x.png",
      "http://printer.local/x.png",
      "http://metadata.internal/x",
      "http://intranet/x.png",
      "http://127.0.0.1/x.png",
      "http://2130706433/x.png",
      "http://0x7f.1/x.png",
      "http://[::1]/x.png",
      "http://169.254.169.254/latest/meta-data/",
      // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
      ["http://user:pass", "example.com/x.png"].join("@"),
      "not a url",
    ]) {
      assert.equal(publicHttpUrl(bad), null, bad);
    }
    assert.ok(publicHttpUrl("https://cdn.example.com/logo.png"));
    assert.ok(publicHttpUrl("http://93.184.216.34/logo.png"));
  });
});

/* ───────────────────────────── the fetch ───────────────────────────── */

describe("remote: fetchPublicBytes and the site logo", () => {
  let server: Server;
  let port = 0;
  const hits: string[] = [];

  before(async () => {
    server = createServer((req, res) => {
      hits.push(`${req.headers.host?.split(":")[0]}${req.url}`);
      const url = req.url ?? "/";
      if (url === "/logo.png") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(PNG);
      } else if (url === "/hop") {
        res.writeHead(302, { location: `http://cdn.example:${port}/logo.png` });
        res.end();
      } else if (url === "/to-intranet") {
        res.writeHead(301, { location: `http://intranet.example:${port}/secret` });
        res.end();
      } else if (url === "/to-loopback-literal") {
        res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` });
        res.end();
      } else if (url === "/to-file") {
        res.writeHead(302, { location: "file:///etc/passwd" });
        res.end();
      } else if (url.startsWith("/loop")) {
        const n = Number(url.slice(5) || 0);
        res.writeHead(302, { location: `/loop${n + 1}` });
        res.end();
      } else if (url === "/huge-declared") {
        res.writeHead(200, { "content-type": "image/png", "content-length": String(5 * 1024 * 1024) });
        res.end();
      } else if (url === "/huge-streamed") {
        res.writeHead(200, { "content-type": "image/png" }); // chunked: no Content-Length to trust
        const chunk = Buffer.alloc(256 * 1024, 1);
        let sent = 0;
        const pump = () => {
          while (sent < 40 && res.write(chunk)) sent++;
          if (sent < 40) res.once("drain", pump);
          else res.end();
        };
        res.on("error", () => {});
        pump();
      } else if (url === "/hang") {
        res.writeHead(200, { "content-type": "image/png" });
        res.write(PNG.subarray(0, 4)); // and never ends
      } else if (url === "/secret") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(PNG);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  // The test stands in for DNS: "public" names land on the local server, and this run treats that
  // one loopback address as if it were public. intranet.example resolves to a private address.
  const LOCAL = "127.0.0.1";
  const resolve: Resolver = async (host) => {
    if (host === "intranet.example") return [{ address: "10.1.2.3", family: 4 }];
    if (host === "mixed.example") return [{ address: LOCAL, family: 4 }, { address: "192.168.0.7", family: 4 }];
    return [{ address: LOCAL, family: 4 }];
  };
  const allow = (ip: string) => ip === LOCAL;
  const get = (path: string, o: { host?: string; maxBytes?: number; timeoutMs?: number; signal?: AbortSignal } = {}) =>
    fetchPublicBytes(`http://${o.host ?? "logo.example"}:${port}${path}`, {
      maxBytes: o.maxBytes ?? 1024 * 1024,
      timeoutMs: o.timeoutMs ?? 3000,
      signal: o.signal,
      resolve,
      allow,
    });

  it("fetches a public file, following a redirect hop by hop", async () => {
    hits.length = 0;
    const direct = await get("/logo.png");
    assert.ok(direct && direct.buf.equals(PNG));
    const hopped = await get("/hop");
    assert.ok(hopped && hopped.buf.equals(PNG));
    assert.equal(hopped.url, `http://cdn.example:${port}/logo.png`);
    assert.deepEqual(hits, ["logo.example/logo.png", "logo.example/hop", "cdn.example/logo.png"]);
  });

  it("a host name that resolves to loopback is refused before a byte is sent (127.0.0.1.nip.io)", async () => {
    hits.length = 0;
    const out = await fetchPublicBytes(`http://127.0.0.1.nip.io:${port}/secret`, {
      maxBytes: 1024 * 1024,
      timeoutMs: 3000,
      resolve: async () => [{ address: LOCAL, family: 4 }],
    });
    assert.equal(out, null);
    assert.deepEqual(hits, [], "the loopback server was never reached");
  });

  it("a name with one private address among public ones is refused", async () => {
    hits.length = 0;
    assert.equal(await get("/logo.png", { host: "mixed.example" }), null);
    assert.deepEqual(hits, []);
  });

  it("every redirect hop is checked: to a private name, a loopback literal, another scheme", async () => {
    hits.length = 0;
    assert.equal(await get("/to-intranet"), null);
    assert.equal(await get("/to-loopback-literal").then((r) => r && "fetched"), "fetched", "this run's stand-in public address is allowed");
    assert.equal(
      await fetchPublicBytes(`http://logo.example:${port}/to-loopback-literal`, { maxBytes: 1024, timeoutMs: 3000, resolve }),
      null,
      "with the real rule, a redirect to 127.0.0.1 is refused",
    );
    assert.equal(await get("/to-file"), null);
    assert.ok(!hits.some((h) => h.startsWith("intranet.example")), "the private hop was never requested");
  });

  it("too many redirects, too many bytes, too long: nothing", async () => {
    assert.equal(await get("/loop0"), null);
    assert.equal(await get("/huge-declared", { maxBytes: 1024 * 1024 }), null);
    assert.equal(await get("/huge-streamed", { maxBytes: 1024 * 1024 }), null, "the cap holds while the body streams");
    const t = Date.now();
    assert.equal(await get("/hang", { timeoutMs: 300 }), null);
    assert.ok(Date.now() - t < 2500, "the deadline ends a server that never finishes");
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 50);
    assert.equal(await get("/hang", { timeoutMs: 5000, signal: ctrl.signal }), null, "and so does the caller's cancel");
  });

  it("inlineSiteLogo: refuses the machine itself and private hosts; a data: URI is checked by its bytes", async () => {
    hits.length = 0;
    assert.equal(await inlineSiteLogo(`http://127.0.0.1:${port}/logo.png`), null);
    assert.equal(await inlineSiteLogo(`http://localhost:${port}/logo.png`), null);
    assert.equal(await inlineSiteLogo(`http://[::1]:${port}/logo.png`), null);
    assert.deepEqual(hits, []);
    assert.equal(await inlineSiteLogo(`data:image/png;base64,${PNG.toString("base64")}`), `data:image/png;base64,${PNG.toString("base64")}`);
    assert.equal(await inlineSiteLogo(`data:image/png;base64,${Buffer.from("<html>").toString("base64")}`), null);
  });
});
