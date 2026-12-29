// lib/http/publicUrl's helpers for the crawls a user starts: which host a
// crawl of the user's own site may trust (privateHostOf: only a dev box), which addresses a
// sitemap may queue (fetchableUrl), and fetchPublic handing a redirect back for a crawler that
// records the chain itself (manualRedirects). No DNS: names are answered by the `resolve` option.
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { fetchableUrl, fetchPublic, privateHostOf } from "../publicUrl";

const publicDns = async () => [{ address: "93.184.215.14", family: 4 }];
const homeDns = async () => [{ address: "127.0.0.1", family: 4 }];
const noDns = async () => [];

describe("privateHostOf: the one host a crawl of the user's own site may trust", () => {
  it("a dev box: a local name, a private address, or a name that resolves to one — host:port as URL.host spells it", async () => {
    assert.equal(await privateHostOf("localhost:3000"), "localhost:3000");
    assert.equal(await privateHostOf("http://LocalHost:3000/blog"), "localhost:3000");
    assert.equal(await privateHostOf("127.0.0.1:8080"), "127.0.0.1:8080");
    assert.equal(await privateHostOf("mysite.local"), "mysite.local");
    assert.equal(await privateHostOf("192.168.1.20"), "192.168.1.20");
    assert.equal(await privateHostOf("[::1]:4000"), "[::1]:4000");
    assert.equal(await privateHostOf("mysite.test", { resolve: homeDns }), "mysite.test", "a name /etc/hosts points home");
  });

  it("a public site, or a name that does not resolve, gets no trust", async () => {
    assert.equal(await privateHostOf("kelmio.example", { resolve: publicDns }), undefined);
    assert.equal(await privateHostOf("https://www.kelmio.example/x", { resolve: publicDns }), undefined);
    assert.equal(await privateHostOf("93.184.215.14"), undefined);
    assert.equal(await privateHostOf("typo-domain.example", { resolve: noDns }), undefined);
    assert.equal(await privateHostOf(""), undefined);
    assert.equal(await privateHostOf("ftp://localhost/"), undefined, "http(s) only");
    // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
    assert.equal(await privateHostOf(["http://user:pw", "localhost/"].join("@")), undefined, "no credentials");
  });
});

describe("fetchableUrl: what a sitemap or robots.txt may name", () => {
  it("public addresses and exactly the trusted host:port; nothing else local", () => {
    assert.ok(fetchableUrl("https://example.com/a"));
    assert.ok(fetchableUrl("http://localhost:3000/a", "localhost:3000"));
    assert.equal(fetchableUrl("http://localhost:3001/a", "localhost:3000"), null, "another port of the same box");
    assert.equal(fetchableUrl("http://127.0.0.1:7171/api/cron", "localhost:3000"), null);
    assert.equal(fetchableUrl("http://127.0.0.1:7171/api/cron"), null);
    assert.equal(fetchableUrl("http://169.254.169.254/latest/meta-data/"), null);
    assert.equal(fetchableUrl("http://[::ffff:127.0.0.1]/"), null);
    assert.equal(fetchableUrl("http://0x7f.1/"), null);
    assert.equal(fetchableUrl("http://nas.local/"), null);
    assert.equal(fetchableUrl("file:///etc/passwd"), null);
    assert.equal(fetchableUrl(["http://user:pw", "localhost:3000/"].join("@"), "localhost:3000"), null);
  });
});

describe("fetchPublic with manualRedirects", () => {
  let server: http.Server;
  let base = "";
  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/moved") {
        res.writeHead(301, { location: "http://127.0.0.1:1/elsewhere", "x-hop": "1" });
        res.end("ignored body");
      } else {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("here");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("hands the redirect back — status, Location, headers, no body — and fetches nothing past it", async () => {
    const host = base.slice("http://".length);
    const res = await fetchPublic(`${base}/moved`, { maxBytes: 1000, timeoutMs: 5000, manualRedirects: true, trustHost: host });
    assert.ok(res);
    assert.equal(res.status, 301);
    assert.equal(res.headers.location, "http://127.0.0.1:1/elsewhere");
    assert.equal(res.headers["x-hop"], "1");
    assert.equal(res.buf.length, 0);
    assert.equal(res.url, `${base}/moved`);
    // Followed (the default), the hop to another local port is refused: no response at all.
    assert.equal(await fetchPublic(`${base}/moved`, { maxBytes: 1000, timeoutMs: 5000, trustHost: host }), null);
    // A 200 is a 200 either way.
    assert.equal((await fetchPublic(`${base}/ok`, { maxBytes: 1000, timeoutMs: 5000, manualRedirects: true, trustHost: host }))?.buf.toString(), "here");
  });

  it("without trust, this machine is refused before anything is sent", async () => {
    assert.equal(await fetchPublic(`${base}/ok`, { maxBytes: 1000, timeoutMs: 5000, manualRedirects: true }), null);
  });
});
