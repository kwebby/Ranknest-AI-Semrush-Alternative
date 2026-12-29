import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type net from "node:net";
import { test } from "node:test";
import config from "../../next.config";
import { APP_CSP, demoCsp } from "../page";

test("the app's usual policy is the one demo mode replaces", async () => {
  const all = (await config.headers!()).flatMap((r) => r.headers).filter((h) => h.key.toLowerCase() === "content-security-policy").map((h) => h.value);
  assert.ok(all.length > 0 && all.every((v) => v === APP_CSP), all.join(" | "));
});

test("every response says it's the demo, with a policy that lets a page load nothing from another site", async () => {
  const own = "default-src 'none'; sandbox";
  const server = http.createServer((q, r) => {
    if (q.url !== "/none") r.setHeader("Content-Security-Policy", q.url === "/own" ? own : APP_CSP);
    r.end("ok");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const get = async (at: string) => (await fetch(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}${at}`)).headers;
  const page = await get("/");
  assert.equal(page.get("server-timing"), "demo");
  assert.equal(page.get("content-security-policy"), demoCsp());
  assert.equal((await get("/own")).get("content-security-policy"), own, "a route's own policy is kept");
  assert.equal((await get("/none")).get("content-security-policy"), null);
  server.close();
  assert.doesNotMatch(demoCsp(false), /https?:|\*|'unsafe-eval'/);
  assert.match(demoCsp(false), /default-src 'self'.*frame-ancestors 'none'/);
});
