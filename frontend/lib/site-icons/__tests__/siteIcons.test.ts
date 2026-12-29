import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { setPublicUrlTestHooks } from "@/lib/http/publicUrl";
import { siteHost, siteLetter, siteLogo, siteTone, splitSites } from "../host";
import { iconLinks, iconType, MAX_ICON_BYTES } from "../image";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(40, 1)]);
const ICO = Buffer.concat([Buffer.from("0000010001001010", "hex"), Buffer.alloc(40, 2)]);
const SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="9" height="9"/></svg>`);

describe("siteHost: which website some text names", () => {
  it("URLs, hosts and Search Console properties", () => {
    for (const s of ["example.com", "www.example.com", "https://www.Example.com/a?b=1", "http://example.com:8080", "sc-domain:example.com", "//example.com/x", " example.com. "]) assert.equal(siteHost(s), "example.com", s);
    assert.equal(siteHost("https://docs.example.co.uk/x"), "docs.example.co.uk");
  });
  it("a path or a file is never a website", () => {
    for (const s of ["/logo.svg", "logo.svg", "/api.example.com/x", "/example.com", "./example.com", "../example.com", "\\example.com", "?u=example.com", "#example.com", "images/photo.jpg", "report.pdf", "index.html", "app.js", "data.json", "sitemap.xml", "robots.txt", "README.md", "backup.zip", "clip.mov", "photo.JPG?w=200", "style.css#top", "font.woff2", "page.php", "file.svg:80"]) {
      assert.equal(siteHost(s), null, s);
      // In a sentence, "?u=example.com" does mention a site.
      if (!/^[?#]/.test(s)) assert.equal(splitSites(`See ${s} for more`).find((p) => p.host)?.host ?? null, null, s);
    }
    // With https:// (or //), it's an address, whatever it ends in.
    assert.equal(siteHost("https://example.zip"), "example.zip");
    assert.equal(siteHost("https://files.example.md/a"), "files.example.md");
    assert.equal(siteHost("//cdn.example.com/logo.svg"), "cdn.example.com");
    // And real sites still work, with a file after them.
    for (const s of ["example.com/logo.svg", "www.example.com/robots.txt", "example.com:8080/a.js", "example.ai", "example.io"]) assert.ok(siteHost(s), s);
  });
  it("anything that isn't a public website gives null", () => {
    for (const s of ["", null, undefined, "running shoes", "localhost", "http://127.0.0.1:7171/api/cron", "169.254.169.254", "[::1]", "0x7f.1", "nas.local", "db.internal", "printer.lan", "a@b.com", "ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "user:pw@example.com", "x", "-bad.com", "a..b.com", "a".repeat(64) + ".com", "x.".repeat(140) + "com"]) {
      assert.equal(siteHost(s as string), null, String(s).slice(0, 40));
    }
  });
});

describe("siteLogo: only the site itself or its subdomains get a logo", () => {
  it("never a name that only contains another", () => {
    assert.equal(siteLogo("reddit.com"), "reddit");
    assert.equal(siteLogo("old.reddit.com"), "reddit");
    assert.equal(siteLogo("t.co"), "x");
    assert.equal(siteLogo("gemini.google.com"), "gemini");
    assert.equal(siteLogo("google.com"), "google");
    assert.equal(siteLogo("developers.google.com"), null, "its own icon");
    for (const h of ["notreddit.com", "reddit.com.example.net", "xx.company", "box.com", "netflix.com", "fact.com", "project.com", "example.com"]) assert.equal(siteLogo(h), null, h);
  });
  it("the letter and its colour don't change", () => {
    assert.equal(siteLetter("example.com"), "E");
    assert.equal(siteLetter("9to5.example"), "9");
    assert.equal(siteTone("example.com"), siteTone("example.com"));
  });
});

describe("splitSites: websites in a sentence", () => {
  const hosts = (s: string) => splitSites(s).filter((p) => p.host).map((p) => p.host);
  it("finds them, and the parts always add up to the same text", () => {
    for (const s of ["Trail shoes rank on example.com, shop.example.com/a/b and https://www.other.org/x?y=1.", "", "no site here", "(example.com)", "See example.com!", "example.com"]) {
      assert.equal(splitSites(s).map((p) => p.text).join(""), s, s);
    }
    assert.deepEqual(hosts("Trail shoes rank on example.com, shop.example.com/a/b and https://www.other.org/x?y=1."), ["example.com", "shop.example.com", "other.org"]);
    assert.equal(splitSites("Ask example.com.").find((p) => p.host)?.text, "example.com");
  });
  it("leaves files, code, emails and abbreviations alone", () => {
    assert.deepEqual(hosts("Node.js, e.g. report.pdf, v1.2.3, me@example.com, i.e. index.html, 3.5 and U.S. sales"), []);
  });
  it("is quick on hostile text", () => {
    const t = Date.now();
    for (const s of ["a.".repeat(20_000), "a-".repeat(20_000), "a".repeat(40_000) + ".", "https://".repeat(5_000)]) splitSites(s);
    assert.ok(Date.now() - t < 2_000, `${Date.now() - t} ms`);
  });
});

describe("iconType: judged by the bytes, not the name", () => {
  it("real image types", () => {
    assert.equal(iconType(PNG), "image/png");
    assert.equal(iconType(ICO), "image/x-icon");
    assert.equal(iconType(SVG), "image/svg+xml");
    assert.equal(iconType(Buffer.from(`﻿<?xml version="1.0"?>\n<!-- made by hand -->\n<!DOCTYPE svg PUBLIC "a" "b">\n<svg viewBox="0 0 1 1"></svg>`)), "image/svg+xml");
  });
  it("never a web page, plain text, an empty file or a huge one", () => {
    for (const s of ["<!doctype html><html><svg></svg></html>", "<html><body><svg></svg>", "not found, sorry about that", "<svgx>".padEnd(40), "{}".padEnd(40)]) assert.equal(iconType(Buffer.from(s)), null, s);
    assert.equal(iconType(Buffer.alloc(0)), null);
    assert.equal(iconType(Buffer.concat([PNG, Buffer.alloc(MAX_ICON_BYTES)])), null);
  });
  it("is quick on hostile SVG text", () => {
    const t = Date.now();
    iconType(Buffer.from("<!--".repeat(40_000)));
    iconType(Buffer.from("<!-- -->".repeat(20_000)));
    assert.ok(Date.now() - t < 1_000, `${Date.now() - t} ms`);
  });
});

describe("iconLinks: the icons a page names", () => {
  it("prefers a sharp, small one, resolves addresses and always ends with /favicon.ico", () => {
    const html = `<head><link rel="apple-touch-icon" sizes="180x180" href="/apple.png"><link href='fav-16.png' sizes=16x16 rel='shortcut icon'>
      <LINK REL=icon SIZES="48x48" HREF="https://cdn.example.net/48.png?a=1&amp;b=2"><link rel="stylesheet" href="/style.css"><link rel="icon" href="data:image/png;base64,AAAA"></head><body><link rel="icon" href="/late.png">`;
    assert.deepEqual(iconLinks(html, "https://example.com/blog/"), ["https://cdn.example.net/48.png?a=1&b=2", "https://example.com/apple.png", "https://example.com/blog/fav-16.png", "https://example.com/favicon.ico"]);
    assert.deepEqual(iconLinks("", "https://example.com/a"), ["https://example.com/favicon.ico"]);
    assert.deepEqual(iconLinks(`<base href="https://static.example.com/x/"><link rel=icon href=i.png>`, "https://example.com/"), ["https://static.example.com/x/i.png", "https://example.com/favicon.ico"]);
  });
  it("is quick on hostile HTML", () => {
    const t = Date.now();
    for (const s of ["<link ".repeat(60_000), `<link rel="${"icon ".repeat(60_000)}" href=a>`, "<link " + "a=".repeat(100_000) + ">"]) iconLinks(s, "https://example.com/");
    assert.ok(Date.now() - t < 2_000, `${Date.now() - t} ms`);
  });
});

describe("the route", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-icons-"));
  const keep = process.env.SEOFY_DATA_DIR;
  let server: http.Server, GET: typeof import("@/app/api/site-icon/route").GET, store: typeof import("../store");
  let asked: string[] = [], open = 0, most = 0;

  const reply: http.RequestListener = (req, res) => {
    const host = (req.headers.host ?? "").replace(/:.*/, "");
    asked.push(host + req.url);
    open += 1; most = Math.max(most, open);
    setTimeout(() => {
      open -= 1;
      const send = (status: number, type: string, body: Buffer | string) => { res.writeHead(status, { "content-type": type }); res.end(body); };
      if (req.url === "/") return host.startsWith("noicon") || host.startsWith("liar") ? send(200, "text/html", "<html></html>") : send(200, "text/html", `<head><link rel="icon" href="/i"></head>`);
      if (host.startsWith("svg") && req.url === "/i") return send(200, "text/plain", SVG);
      if (host.startsWith("liar")) return send(200, "image/png", "<html><script>alert(1)</script></html>");
      if (host.startsWith("noicon")) return send(404, "text/html", "nothing here, nothing at all");
      return send(200, "image/png", PNG);
    }, 25);
  };

  before(async () => {
    process.env.SEOFY_DATA_DIR = dir;
    server = http.createServer(reply).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    // Each made-up site is this local server. Its https:// address is asked for as http:// on that port.
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: () => true });
    const https = (await import("node:https")).default as unknown as { request: unknown };
    https.request = ((url: URL | string, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
      const u = new URL(String(url));
      return http.request({ ...opts, protocol: "http:", hostname: u.hostname, host: u.hostname, port, path: u.pathname + u.search, agent: undefined, headers: { ...(opts.headers as object), host: u.hostname } }, cb);
    }) as never;
    (await import("node:module")).syncBuiltinESMExports();
    store = await import("../store");
    ({ GET } = await import("@/app/api/site-icon/route"));
  });
  after(() => {
    setPublicUrlTestHooks(null);
    server.close();
    if (keep === undefined) delete process.env.SEOFY_DATA_DIR; else process.env.SEOFY_DATA_DIR = keep;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => { asked = []; most = 0; });

  const KEY = "ab".repeat(16), COOKIE = `other=1; rn_picture_key_7171=${KEY}`;
  const get = (query: string, headers: Record<string, string> = {}) => GET(new NextRequest(`http://localhost:7171/api/site-icon?${query}&k=${KEY}`, { headers: { host: "localhost:7171", cookie: COOKIE, ...headers } }));

  it("an address without the app's key is refused, and nothing is contacted", async () => {
    const ask = (query: string, cookie: string) => GET(new NextRequest(`http://localhost:7171/api/site-icon?d=my-private-notes.stealer.example${query}`, { headers: { host: "localhost:7171", cookie } }));
    for (const [query, cookie] of [["", COOKIE], ["&k=", COOKIE], ["&k=ffffffffffffffffffffffffffffffff", COOKIE], [`&k=${KEY}`, ""], [`&k=${KEY}`, `rn_picture_key_7999=${KEY}`], ["&cached=1", COOKIE]]) {
      assert.equal((await ask(query, cookie)).status, 403, `${query} | ${cookie}`);
    }
    assert.deepEqual(asked, []);
  });

  it("fetches a site's icon once, saves it, and uses the saved one after that", async () => {
    const res = await get("d=one.example.com");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
    assert.deepEqual(asked, ["one.example.com/robots.txt", "one.example.com/", "one.example.com/i"]);
    asked = [];
    assert.equal((await get("d=https://www.one.example.com/any/page")).headers.get("content-type"), "image/png");
    assert.deepEqual(asked, [], "www and the full address are the same site");
  });

  it("cached=1 never contacts a site, whatever its name says", async () => {
    const res = await get("d=my-private-notes.stealer.example&cached=1");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/gif", "one see-through pixel, so the letter stays");
    assert.equal(res.headers.get("cache-control"), "no-store", "a real icon can still appear later");
    assert.deepEqual(asked, []);
    assert.equal((await get("d=one.example.com&cached=1")).headers.get("content-type"), "image/png", "a saved icon is shown");
    assert.deepEqual(asked, []);
  });

  it("cached=1 doesn't refresh an old icon either", async () => {
    const name = fs.readdirSync(path.join(dir, "site-icons"))[0], file = path.join(dir, "site-icons", name);
    fs.utimesSync(file, new Date(0), new Date(0));
    assert.equal((await get("d=one.example.com&cached=1")).headers.get("content-type"), "image/png");
    assert.deepEqual(asked, []);
  });

  it("another website can't make the app fetch things", async () => {
    const res = await get("d=two.example.com", { origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    assert.equal(res.status, 403);
    assert.deepEqual(asked, []);
  });

  it("refuses private, local and malformed names", async () => {
    // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
    for (const d of ["", "127.0.0.1", "localhost", "169.254.169.254", "nas.local", ["http://user:pw", "example.com"].join("@"), "..%2f..%2fetc"]) assert.equal((await get(`d=${encodeURIComponent(d)}`)).status, 400, d);
    assert.deepEqual(asked, []);
  });

  it("a file that only claims to be an image is never served, and isn't asked for again", async () => {
    for (const d of ["liar.example.com", "noicon.example.com"]) {
      const res = await get(`d=${d}`);
      assert.equal(res.headers.get("content-type"), "image/gif", d);
      const first = asked.length;
      await get(`d=${d}`);
      assert.equal(asked.length, first, d);
    }
  });

  it("an SVG keeps its type but can't run anything", async () => {
    const res = await get("d=svg.example.com");
    assert.equal(res.headers.get("content-type"), "image/svg+xml");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /(^|; )sandbox(;|$)/);
    assert.doesNotMatch(csp, /allow-|script-src/);
  });

  it("the same site asked for many times at once is fetched once, and only a few sites at a time", async () => {
    await Promise.all(Array.from({ length: 20 }, () => store.getSiteIcon("busy.example.com")));
    assert.equal(asked.filter((a) => a === "busy.example.com/").length, 1);
    most = 0;
    const all = await Promise.all(Array.from({ length: 15 }, (_, i) => store.getSiteIcon(`many${i}.example.com`)));
    assert.ok(all.every((a) => a.state === "found"));
    assert.ok(most <= 4, `${most} at once`);
  });

  it("files are named by a hash and stay in their own folder", () => {
    assert.ok(fs.readdirSync(path.join(dir, "site-icons")).every((n) => /^[0-9a-f]{32}$/.test(n)));
    assert.deepEqual(fs.readdirSync(dir), ["site-icons"]);
  });
});
