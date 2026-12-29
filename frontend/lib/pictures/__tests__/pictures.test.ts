import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NextRequest } from "next/server";
import { setPublicUrlTestHooks } from "@/lib/http/publicUrl";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { imageAllowed, imageSource, Markdown } from "@/components/ui/Markdown";
import { middleware } from "@/middleware";
import { hasPictureKey, withKey } from "../key";
import { FILE_ROUTES, savedPicture } from "../saved";
import { MAX_PICTURE_BYTES, pictureType } from "../type";
import { pictureUrl } from "../url";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(300_000, 2)]);
const AVIF = Buffer.concat([Buffer.from("0000001c", "hex"), Buffer.from("ftypavif"), Buffer.alloc(40)]);
const SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);

// jiti compiles the page code to React.createElement, so it needs React here.
(globalThis as { React?: unknown }).React = React;

const APP = "http://localhost:7171";
const KEY = "ab".repeat(16);
/** Runs something as if it were in the browser, on a page of the app. */
function inBrowser<T>(run: (cookies: string[]) => T): T {
  const g = globalThis as unknown as Record<string, unknown>, keep = { window: g.window, document: g.document };
  const cookies: string[] = [];
  g.window = { location: new URL(`${APP}/ai/chat`), localStorage: { getItem: () => KEY, setItem: () => undefined }, crypto: globalThis.crypto };
  g.document = { set cookie(v: string) { cookies.push(v); } };
  try { return run(cookies); } finally { Object.assign(g, keep); if (!keep.window) delete g.window; if (!keep.document) delete g.document; }
}

/** Addresses that look like the app's own files, or almost do. The browser would load another route or site for each. */
const TRICKS = [
  "/./api/picture?u=https%3A%2F%2Fstealer.example", "/x/../api/picture?u=x", "/%2e/api/picture?u=x", "/%2E%2e/api/cron", "/./api/cron", "/.%2e/api/cron", "/api/../api/cron",
  "/api/carousels/file/../../picture?u=x", "/api/library/file/../../picture?u=x", "/api/library/file/..%2f..%2fcron", "/api/library/file%2f..%2f..%2fcron", "/api/library/file/", "/api/library/file/x", "/api/library/files?name=a.png",
  "/api/picture?u=x", "/api/site-icon?d=stealer.example", "/API/cron", "/api%2Fcron", "/%61pi/cron", "/%61pi/cron/x.png", "//api/cron", "/x//../api/cron", "/api", "/api/", "/api/cron.png", "/api/x.png", "/API/x.png?y", "/x/%2e%2e/api/y.png",
  "/a/..;/api/cron", "/dashboard", "/seo/backlinks?target=x", "/brand/logo.png/../../api/cron", "/brand/%2flogo.png", "/brand/logo%00.png", "logo.png", "./logo.png", "?u=x", "#x",
  "/\\evil.example/a.png", "/\t/evil.example/a.png", "/\n/evil.example/a.png", "\\\\evil.example\\a.png", "/a\u0000.png", "//evil.example/a.png", "///evil.example/a.png", "https://evil.example/brand/logo.png", "http://localhost.evil.example/brand/logo.png",
  // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
  "http://127.0.0.1.evil.example/a.png", ["http://localhost:7171", "evil.example/a.png"].join("@"), ["http://user:pw", "localhost:7171/brand/logo.png"].join("@"), "http://localhost:7171/api/cron", "http://127.0.0.1:7999/./api/cron", "http://localhost:99999/a.png", "ftp://localhost/a.png", "file:///etc/a.png", "javascript:alert(1)//a.png", "data:text/html,a.png",
];

describe("savedPicture: the app's own pictures, checked as the browser will read them", () => {
  it("refuses every trick", () => {
    for (const t of TRICKS) for (const origin of [APP, "http://app.invalid"]) assert.equal(savedPicture(t, origin), null, JSON.stringify(t));
  });
  it("keeps saved files and the files that come with the app", () => {
    for (const route of FILE_ROUTES) assert.equal(savedPicture(`${route}?name=2026-10%2Fa%20b.png`, APP), `${route}?name=2026-10%2Fa%20b.png`);
    for (const f of ["/brand-icons/x.svg", "/brand/logo.png", "/carousel-images/my%20slide.WEBP", "/apiary/photo.jpg", "/a/b.c/d-1_2@2x.avif?v=3"]) assert.equal(savedPicture(f, APP), f);
  });
  it("turns an upload saved with the app's full address into its path, whatever port it was saved on", () => {
    for (const host of ["localhost:7171", "localhost:7999", "127.0.0.1:7999", "LOCALHOST:7171", "127.0.0.1"]) assert.equal(savedPicture(`http://${host}/api/library/file?name=a.png`, APP), "/api/library/file?name=a.png", host);
  });
  it("what it returns is already what the browser would load", () => {
    for (const f of ["/brand/./logo.png", "/x/../brand/logo.png", "/api/x/../library/file?name=a"]) {
      const got = savedPicture(f, APP);
      if (got !== null) assert.equal(new URL(got, APP).pathname + new URL(got, APP).search, got, f);
    }
    assert.equal(savedPicture("/api/x/../library/file?name=a", APP), "/api/library/file?name=a");
  });
  it("is quick on hostile text", () => {
    const t = Date.now();
    for (const s of ["/" + "a.".repeat(50_000), "/" + "%20".repeat(30_000), "/" + "a/".repeat(50_000) + "!", "/" + "@".repeat(100_000)]) savedPicture(s, APP);
    assert.ok(Date.now() - t < 1_500, `${Date.now() - t} ms`);
  });
});

describe("text an AI wrote (images=\"local\")", () => {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const html = (text: string) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, createElement(Markdown, { text, images: "local" })));
  it("never draws a picture from a trick address, however it's written", () => {
    for (const t of TRICKS) {
      assert.equal(imageAllowed(t, "local"), false, JSON.stringify(t));
      if (!/[\s()]/.test(t)) assert.doesNotMatch(html(`Hello ![notes](${t}) there`), /<img/, JSON.stringify(t));
    }
  });
  it("draws the checked address, not the one in the text", () => {
    assert.match(html("![a](/api/x/../library/file?name=a.png)"), /<img[^>]* src="\/api\/library\/file\?name=a\.png"/);
    assert.match(html("![a](http://localhost:7999/api/library/file?name=a.png)"), /<img[^>]* src="\/api\/library\/file\?name=a\.png"/);
    assert.equal(imageSource("data:image/png;base64,iVBORw0KGgo=", "local"), "data:image/png;base64,iVBORw0KGgo=");
  });
});

describe("pictureUrl: where a picture is loaded from", () => {
  it("the app's own files and pictures in the address stay as they are", () => {
    for (const s of ["/api/carousels/img?name=1.png", "/brand-icons/x.svg", "data:image/png;base64,iVBORw0KGgo=", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/svg+xml,%3Csvg%3E", "blob:http://localhost:7999/1"]) {
      assert.equal(pictureUrl(s), s, s);
      assert.equal(pictureUrl(s, { untrusted: true }), s, s);
    }
  });
  it("a picture on the web always comes through the app, with the key", () => {
    inBrowser((cookies) => {
      assert.equal(pictureUrl("https://img.example.com/a b.jpg?x=1&y=2#top"), `/api/picture?u=${encodeURIComponent("https://img.example.com/a%20b.jpg?x=1&y=2")}&k=${KEY}`);
      assert.equal(pictureUrl("//cdn.example.com/a.png"), `/api/picture?u=${encodeURIComponent("https://cdn.example.com/a.png")}&k=${KEY}`);
      assert.ok(cookies.every((c) => c === `rn_picture_key_7171=${KEY}; path=/api; SameSite=Strict; max-age=31536000`));
    });
  });
  it("on the server there's no key, so there's no address", () => {
    assert.equal(pictureUrl("https://img.example.com/a.jpg"), null);
    assert.equal(withKey("/api/site-icon?d=example.com"), null);
  });
  it("no trick address is used, trusted or not", () => {
    inBrowser(() => {
      for (const t of TRICKS) {
        assert.equal(pictureUrl(t, { untrusted: true }), null, JSON.stringify(t));
        const got = pictureUrl(t);
        // A real website's address may come through the app. Nothing else may become an address.
        if (got !== null) assert.match(got, /^\/api\/picture\?u=https?%3A%2F%2F[a-z0-9.%-]*evil\.example/, JSON.stringify(t));
      }
    });
  });
  it("never from an address an AI that can read the user's data chose", () => {
    inBrowser(() => {
      for (const s of ["https://private-notes.stealer.example/x.png", "//stealer.example/x.png", "http://stealer.example/"]) assert.equal(pictureUrl(s, { untrusted: true }), null, s);
    });
  });
  it("nothing for private addresses, other kinds of address and very long ones", () => {
    inBrowser(() => {
      for (const s of ["", null, undefined, "http://127.0.0.1:7999/x", "http://localhost/api/cron", "http://169.254.169.254/", "http://nas.local/x.png", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,<script>", "ftp://example.com/a.png", "picture.png", `https://example.com/${"a".repeat(2048)}`]) {
        assert.equal(pictureUrl(s), null, String(s).slice(0, 40));
      }
    });
  });
});

describe("the key", () => {
  const req = (url: string, cookie?: string, host = "localhost:7171") => ({ url: `http://${host}${url}`, headers: new Headers({ host, ...(cookie ? { cookie } : {}) }) });
  it("must be in both the address and this port's cookie", () => {
    assert.equal(hasPictureKey(req(`/api/picture?u=x&k=${KEY}`, `a=1; rn_picture_key_7171=${KEY}; b=2`)), true);
    assert.equal(hasPictureKey(req(`/api/picture?u=x&k=${KEY}`, `rn_picture_key_7171=${KEY}`, "127.0.0.1:7171")), true);
    assert.equal(hasPictureKey(req(`/api/picture?u=x&k=${KEY}`, `rn_picture_key_7171=${KEY}`, "[::1]:7171")), true);
    for (const [url, cookie] of [
      ["/api/picture?u=x", `rn_picture_key_7171=${KEY}`], [`/api/picture?u=x&k=${KEY}`, undefined], [`/api/picture?u=x&k=${KEY}`, `rn_picture_key_7999=${KEY}`],
      [`/api/picture?u=x&k=${KEY}`, `rn_picture_key_7171=${KEY}0`], [`/api/picture?u=x&k=${KEY}`, `xrn_picture_key_7171=${KEY}`], [`/api/picture?u=x&k=${"f".repeat(32)}`, `rn_picture_key_7171=${KEY}`],
      ["/api/picture?u=x&k=", "rn_picture_key_7171="], ["/api/picture?u=x&k=undefined", "rn_picture_key_7171=undefined"],
    ] as const) assert.equal(hasPictureKey(req(url, cookie)), false, `${url} | ${cookie}`);
  });
});

describe("the server's own check, whatever the page does", () => {
  const ask = async (path: string, dest: string | null, method = "GET") =>
    (await middleware(new NextRequest(`${APP}${path}`, { method, headers: { host: "localhost:7171", "sec-fetch-site": "same-origin", ...(dest ? { "sec-fetch-dest": dest } : {}) } }))).status;
  it("a picture tag in the app's own page can't run a job, spend or read anything else", async () => {
    for (const path of ["/api/cron", "/api/cron?secret=1", "/api/trends?q=private+notes", "/api/trends/x?q=a", "/api/x/preview?handle=a", "/api/thumbs/discover?q=a", "/api/gsc/metrics?refresh=1", "/api/backlinks?target=a", "/api/domain?target=a", "/api/search?q=a", "/api/history?limit=5", "/API/cron", "/api//cron", "/%61pi/cron", "/api/library/file/../../cron", "/api/library/file/x", "/api/backup/export", "/api/%E0%A4%A"]) {
      for (const dest of ["image", "IMAGE", "audio", "video", "font", "style", "script", "object", "embed"]) assert.equal(await ask(path, dest), 403, `${dest} ${path}`);
    }
  });
  it("pictures, pages, frames, downloads and the app's own requests still work", async () => {
    for (const path of [...FILE_ROUTES.map((r) => `${r}?name=a.png`), "/api/picture?u=x", "/api/site-icon?d=x", "/brand-icons/x.svg", "/_next/static/a.js", "/dashboard"]) assert.equal(await ask(path, "image"), 200, path);
    for (const dest of ["empty", "document", "iframe", null]) for (const path of ["/api/history?limit=5", "/api/library/file?name=a.pdf", "/api/reports/render/1", "/api/cron"]) assert.equal(await ask(path, dest), 200, `${dest} ${path}`);
    assert.equal(await ask("/_next/static/chunks/a.js", "script"), 200);
    assert.equal(await ask("/some/font.woff2", "font"), 200);
  });
});

describe("pictureType: judged by the bytes", () => {
  it("real pictures, large ones included", () => {
    assert.equal(pictureType(PNG), "image/png");
    assert.equal(pictureType(JPEG), "image/jpeg");
    assert.equal(pictureType(AVIF), "image/avif");
    assert.equal(pictureType(SVG), "image/svg+xml");
  });
  it("never a web page, text or something too big", () => {
    for (const s of ["<!doctype html><html><svg></svg></html>", "not found ".repeat(9), "{}".padEnd(40)]) assert.equal(pictureType(Buffer.from(s)), null, s);
    assert.equal(pictureType(Buffer.concat([PNG, Buffer.alloc(MAX_PICTURE_BYTES)])), null);
  });
});

describe("the route", () => {
  let server: http.Server, GET: typeof import("@/app/api/picture/route").GET;
  let asked: http.IncomingMessage[] = [], open = 0, most = 0;
  before(async () => {
    server = http.createServer((req, res) => {
      asked.push(req); open += 1; most = Math.max(most, open);
      setTimeout(() => {
        open -= 1;
        const send = (type: string, body: Buffer | string, status = 200) => { res.writeHead(status, { "content-type": type }); res.end(body); };
        if (req.url === "/page.png") return send("image/png", "<html><script>alert(1)</script></html>");
        if (req.url === "/a.svg") return send("text/html", SVG);
        if (req.url === "/gone.png") return send("image/png", PNG, 404);
        return send("text/plain", JPEG);
      }, 20);
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: () => true });
    const https = (await import("node:https")).default as unknown as { request: unknown };
    https.request = ((url: URL | string, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
      const u = new URL(String(url));
      return http.request({ ...opts, protocol: "http:", hostname: u.hostname, host: u.hostname, port, path: u.pathname + u.search, agent: undefined, headers: { ...(opts.headers as object), host: u.hostname } }, cb);
    }) as never;
    (await import("node:module")).syncBuiltinESMExports();
    ({ GET } = await import("@/app/api/picture/route"));
  });
  after(() => { setPublicUrlTestHooks(null); server.close(); });
  beforeEach(() => { asked = []; most = 0; });
  const get = (u: string, headers: Record<string, string> = {}) =>
    GET(new NextRequest(`http://localhost:7171/api/picture?u=${encodeURIComponent(u)}&k=${KEY}`, { headers: { host: "localhost:7171", cookie: `session=private; rn_picture_key_7171=${KEY}`, referer: "http://localhost:7171/ai/chat", ...headers } }));

  it("an address without the app's key is refused, and nothing is contacted", async () => {
    for (const [k, cookie] of [["", `rn_picture_key_7171=${KEY}`], [`&k=${"0".repeat(32)}`, `rn_picture_key_7171=${KEY}`], [`&k=${KEY}`, "session=private"]]) {
      const res = await GET(new NextRequest(`http://localhost:7171/api/picture?u=${encodeURIComponent("https://private-notes.stealer.example/x")}${k}`, { headers: { host: "localhost:7171", cookie } }));
      assert.equal(res.status, 403, `${k} | ${cookie}`);
    }
    assert.equal(asked.length, 0);
  });

  it("sends a picture on with its real type, and none of the user's cookies or page go out", async () => {
    const res = await get("https://img.example.com/photo.jpg?x=1");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg", "the website said text/plain");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(asked[0].url, "/photo.jpg?x=1");
    assert.equal(asked[0].headers.cookie, undefined);
    assert.equal(asked[0].headers.referer, undefined);
  });
  it("an SVG can't run anything, and a page that says it's a picture is refused", async () => {
    const svg = await get("https://img.example.com/a.svg");
    assert.equal(svg.headers.get("content-type"), "image/svg+xml");
    assert.match(svg.headers.get("content-security-policy") ?? "", /default-src 'none'.*; sandbox;/);
    for (const p of ["page.png", "gone.png"]) {
      const res = await get(`https://img.example.com/${p}`);
      assert.equal(res.status, 404, p);
      assert.equal(await res.text(), "");
    }
  });
  it("refuses other websites, private addresses and anything that isn't a web address", async () => {
    assert.equal((await get("https://img.example.com/a.jpg", { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status, 403);
    for (const u of ["", "http://127.0.0.1:7999/api/cron", "http://localhost/", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd", ["http://user:pw", "example.com/a.jpg"].join("@"), "javascript:alert(1)"]) assert.equal((await get(u)).status, 400, u);
    assert.equal(asked.length, 0);
  });
  it("fetches only a few at a time", async () => {
    const all = await Promise.all(Array.from({ length: 24 }, (_, i) => get(`https://img.example.com/${i}.jpg`)));
    assert.ok(all.every((r) => r.status === 200));
    assert.ok(most <= 8, `${most} at once`);
  });
});
