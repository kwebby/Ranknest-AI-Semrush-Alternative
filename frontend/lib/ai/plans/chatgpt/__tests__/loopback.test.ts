// The browser sign-in's loopback: the fallback port, only GET
// /auth/callback with a loopback Host, a static no-store page, one-shot, the idle timeout and close().
// NEW: the same port answers on ::1 too, so `localhost` works whichever address it resolves to.
import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import { afterEach, describe, it } from "node:test";
import { isPlanError } from "../../types";
import { startLoopback, type Loopback } from "../loopback";

const open: (Loopback | Server)[] = [];

function get(
  port: number,
  path: string,
  o: { host?: string; method?: string; address?: string } = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request(
      {
        host: o.address ?? "127.0.0.1",
        port,
        path,
        method: o.method ?? "GET",
        headers: { host: o.host ?? `localhost:${port}` },
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    r.on("error", reject);
    r.end();
  });
}

async function freePortTaken(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  open.push(s);
  const addr = s.address();
  return typeof addr === "object" && addr ? addr.port : 0;
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

describe("the loopback callback", () => {
  afterEach(() => {
    for (const item of open.splice(0)) item.close();
  });

  it("falls back to the next port and answers only a valid callback, once", async () => {
    const taken = await freePortTaken();
    const lb = await startLoopback({ ports: [taken, 0], state: "S1", idleMs: 60_000 });
    open.push(lb);
    assert.notEqual(lb.port, taken);
    assert.equal(lb.redirectUri, `http://localhost:${lb.port}/auth/callback`);
    assert.equal((await get(lb.port, "/other")).status, 404);
    assert.equal((await get(lb.port, "/auth/callback?code=c&state=S1", { method: "POST" })).status, 405);
    assert.equal((await get(lb.port, "/auth/callback?code=c&state=S1", { host: "evil.test" })).status, 400);
    assert.equal((await get(lb.port, "/auth/callback?code=c&state=S1", { host: `evil.test:${lb.port}` })).status, 400);
    assert.equal((await get(lb.port, "/auth/callback?code=c&state=nope")).status, 400);
    const ok = await get(lb.port, "/auth/callback?code=the-code&state=S1");
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["cache-control"], "no-store");
    assert.ok(ok.body.includes("You're signed in"));
    assert.ok(ok.body.includes("RanknestAI"));
    assert.ok(!ok.body.includes("<script"));
    assert.ok(!ok.body.includes("the-code"));
    assert.deepEqual(await lb.result, { code: "the-code" });
  });

  it("answers on ::1 as well (localhost resolving to IPv6), with the same Host guard", async (t) => {
    const lb = await startLoopback({ ports: [0], state: "S6", idleMs: 60_000 });
    open.push(lb);
    const v6 = await get(lb.port, "/other", { address: "::1", host: `[::1]:${lb.port}` }).catch(() => null);
    if (!v6) return t.skip("no IPv6 loopback on this machine");
    assert.equal(v6.status, 404);
    const ok = await get(lb.port, "/auth/callback?code=v6code&state=S6", { address: "::1", host: `localhost:${lb.port}` });
    assert.equal(ok.status, 200);
    assert.deepEqual(await lb.result, { code: "v6code" });
  });

  it("treats a port held on ::1 by another app as taken and moves to the next one", async (t) => {
    const s = createServer();
    const bound = await new Promise<boolean>((resolve) => {
      s.once("error", () => resolve(false));
      s.listen(0, "::1", () => resolve(true));
    });
    if (!bound) return t.skip("no IPv6 loopback on this machine");
    open.push(s);
    const addr = s.address();
    const heldOnV6 = typeof addr === "object" && addr ? addr.port : 0;
    const lb = await startLoopback({ ports: [heldOnV6, 0], state: "S7", idleMs: 60_000 });
    open.push(lb);
    assert.notEqual(lb.port, heldOnV6);
    assert.equal((await get(lb.port, "/auth/callback?code=c7&state=S7", { address: "::1", host: `localhost:${lb.port}` })).status, 200);
    assert.deepEqual(await lb.result, { code: "c7" });
  });

  it("shows an error= reply in plain words and settles with it", async () => {
    const lb = await startLoopback({ ports: [0], state: "S2", idleMs: 60_000 });
    open.push(lb);
    const page = await get(lb.port, "/auth/callback?error=server_error&error_description=%3Cb%3Eboom%3C%2Fb%3E&state=S2");
    assert.ok(!page.body.includes("<b>"));
    const err = await caught(lb.result);
    assert.equal(isPlanError(err) && err.code, "internal");
  });

  it("times out, and close() cancels", async () => {
    const slow = await startLoopback({ ports: [0], state: "S3", idleMs: 20 });
    open.push(slow);
    const timedOut = await caught(slow.result);
    assert.equal(isPlanError(timedOut) && timedOut.code, "timeout");
    const lb = await startLoopback({ ports: [0], state: "S4", idleMs: 60_000 });
    lb.close();
    const cancelled = await caught(lb.result);
    assert.equal(isPlanError(cancelled) && cancelled.code, "canceled");
  });

  it("says port-busy when every port is taken", async () => {
    const a = await freePortTaken();
    const b = await freePortTaken();
    const err = await caught(startLoopback({ ports: [a, b], state: "S5", idleMs: 60_000 }));
    assert.equal(isPlanError(err) && err.code, "port-busy");
  });
});
