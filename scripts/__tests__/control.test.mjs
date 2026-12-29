import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { startControl, stillRunning } from "../launcher/control.mjs";
import { ask } from "./helpers.mjs";

const open = [];
afterEach(async () => { for (const c of open.splice(0)) await c.close(); });
async function control(actions = {}) {
  const c = await startControl({ id: "me", actions: { "GET /status": () => ({ fine: true }), "POST /do": (body) => ({ got: body }), "POST /fail": () => { throw new Error("Not now."); }, ...actions } });
  open.push(c);
  return c;
}

describe("the launcher's address", () => {
  it("answers only the one that knows its secret", async () => {
    const c = await control(), auth = { authorization: `Bearer ${c.token}` };
    assert.match(c.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.deepEqual((await ask(`${c.url}/status`, { headers: auth })).body, { fine: true });
    for (const headers of [{}, { authorization: "Bearer x" }, { authorization: `Bearer ${"A".repeat(43)}` }, { authorization: `Basic ${c.token}` }]) assert.equal((await ask(`${c.url}/status`, { headers })).status, 401);
    // What a web page could send, even one that somehow knew the secret.
    for (const headers of [{ ...auth, origin: "http://localhost:7171" }, { ...auth, "sec-fetch-site": "same-origin" }, { ...auth, host: "evil.example" }]) assert.equal((await ask(`${c.url}/status`, { headers })).status, 403);
  });

  it("does only what's on its list, and shows why something failed", async () => {
    const c = await control(), auth = { authorization: `Bearer ${c.token}` }, json = { ...auth, "content-type": "application/json" };
    assert.deepEqual((await ask(`${c.url}/do`, { method: "POST", headers: json, body: '{"a":1}' })).body, { got: { a: 1 } });
    assert.equal((await ask(`${c.url}/do`, { method: "POST", headers: { ...auth, "content-type": "text/plain" }, body: "{}" })).status, 415);
    assert.equal((await ask(`${c.url}/do`, { headers: auth })).status, 404);
    assert.equal((await ask(`${c.url}/print`, { method: "POST", headers: json, body: "{}" })).status, 404, "no browser, no printing");
    const failed = await ask(`${c.url}/fail`, { method: "POST", headers: json, body: "{}" });
    assert.deepEqual([failed.status, failed.body.message], [409, "Not now."]);
  });

  it("tells a second launcher that it's still here", async () => {
    const c = await control();
    assert.equal(await stillRunning({ control: c.url, id: "me" }), true);
    assert.equal(await stillRunning({ control: c.url, id: "someone else" }), false);
    assert.equal(await stillRunning({ control: "http://example.com:80", id: "me" }), false);
    assert.equal(await stillRunning(null), false);
    await open.pop().close();
    assert.equal(await stillRunning({ control: c.url, id: "me" }), false);
  });
});
