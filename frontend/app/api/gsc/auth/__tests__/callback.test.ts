// Where Google sends the user back to (app/api/gsc/auth/callback): back to Properties, or for Google Drive
// the "you can close this tab" page.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { DRIVE_FILE_SCOPE } from "@/lib/gsc/google";
import { clearTokens, readTokens, writeTokens } from "@/lib/gsc/store";
import { GET } from "../callback/route";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";

/** Who the pretend Google says signed in, and what they allowed. */
const google = { works: true, email: undefined as string | undefined, scope: "" };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/token")) return google.works ? Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: google.scope }) : new Response("no", { status: 400 });
  if (url.includes("userinfo")) return google.email ? Response.json({ email: google.email }) : new Response("no", { status: 403 });
  throw new Error(`unexpected request: ${url}`);
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(async () => {
  Object.assign(google, { works: true, email: "ava@example.com", scope: "" });
  await clearTokens();
});

async function open({ query = "code=c&state=s", drive = false, cookie = "s" } = {}) {
  const res = await GET(
    new NextRequest(`http://localhost:7171/api/gsc/auth/callback?${query}`, {
      headers: { cookie: `gsc_oauth_state=${cookie}${drive ? "; gsc_oauth_intent=drive" : ""}` },
    }),
  );
  return { res, html: await res.text() };
}
const CLOSE = "You can close this tab and return to RanknestAI.";
/** What the page says, as one line. */
const says = (html: string) =>
  html
    .replace(/<(title|style)>[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const lands = (res: Response) => [res.status, res.headers.get("location")];

describe("the page Google sends the user back to", () => {
  it("goes back to Properties for Search Console, and says how it went", async () => {
    assert.deepEqual(lands((await open()).res), [307, "http://localhost:7171/properties?gsc=connected"]);
    assert.equal((await readTokens())?.access_token, "a", "the sign-in is saved");
    assert.deepEqual(lands((await open({ query: "error=access_denied" })).res), [307, "http://localhost:7171/properties?gsc=denied"]);
    google.works = false;
    assert.deepEqual(lands((await open()).res), [307, "http://localhost:7171/properties?gsc=error"]);
  });

  it("says how Google Drive went on a page of its own", async () => {
    google.scope = DRIVE_FILE_SCOPE;
    assert.equal(says((await open({ drive: true })).html), `Google Drive connected Backups can now go to the “RanknestAI Backups” folder in your Drive. ${CLOSE}`);
    google.scope = "";
    assert.equal(
      says((await open({ drive: true })).html),
      `Google Drive not connected Google didn't give RanknestAI access to Drive. Start again from Settings → Backup & restore and tick the Google Drive box on Google's screen. ${CLOSE}`,
    );
    assert.equal(says((await open({ drive: true, query: "error=access_denied" })).html), `Google Drive not connected Authorization was denied. ${CLOSE}`);
    google.works = false;
    assert.equal(says((await open({ drive: true })).html), `Google Drive not connected Couldn't complete the connection. Please try again. ${CLOSE}`);
  });

  it("refuses a code that doesn't match this browser's sign-in", async () => {
    for (const bad of [{ cookie: "other" }, { query: "code=c" }, { query: "state=s" }]) {
      assert.deepEqual(lands((await open(bad)).res), [307, "http://localhost:7171/properties?gsc=state_mismatch"]);
      assert.equal(says((await open({ ...bad, drive: true })).html), `Google Drive not connected Security check failed — please try connecting again. ${CLOSE}`);
      assert.equal(await readTokens(), null, "and saves nothing");
    }
  });

  it("refuses Drive for another account, and escapes both addresses", async () => {
    await writeTokens({ access_token: "old", refresh_token: "r", expiry: Date.now() + 3_600_000, email: `<b id="x">'&@example.com` });
    google.email = "<script>alert(1)</script>@example.com";
    const { html } = await open({ drive: true });
    assert.ok(html.includes("signed in to Google as &lt;b id=&quot;x&quot;&gt;&#39;&amp;@example.com"), html);
    assert.ok(html.includes("approved for &lt;script&gt;alert(1)&lt;/script&gt;@example.com"), html);
    assert.ok(!html.includes("<script") && !html.includes(`id="x"`));
    assert.equal((await readTokens())?.access_token, "old", "the sign-in is kept");
  });

  it("never shows what the address says", async () => {
    const { html } = await open({ drive: true, query: "error=%3Cscript%3Ealert(1)%3C/script%3E&error_description=evil" });
    assert.doesNotMatch(html, /<script|alert|evil/);
  });

  it("needs no other file or script, has no emoji, and says nothing with colour alone", async () => {
    google.scope = DRIVE_FILE_SCOPE;
    const pages = [(await open({ drive: true })).html, (await open({ drive: true, query: "error=x" })).html];
    for (const html of pages) {
      assert.doesNotMatch(html, /<script|<link|\b(?:src|href)=|url\(|@import|https?:\/\//);
      assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
      assert.match(html, /^<!doctype html><html lang="en">/);
      assert.match(html, /<title>RanknestAI<\/title>/);
      assert.match(html, /role="img" aria-label="RanknestAI"/);
      assert.match(html, /prefers-color-scheme:light/);
      assert.doesNotMatch(html, /undefined|\$\{|\[object/);
    }
    const mark = (html: string) => /<h1>(<svg.*?<\/svg>)/.exec(html)?.[1];
    assert.notEqual(mark(pages[0]), mark(pages[1]));
  });

  it("is still a 200 HTML page that clears the sign-in cookies", async () => {
    const { res } = await open({ drive: true });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/html");
    const cookies = res.headers.getSetCookie().join("\n");
    assert.match(cookies, /gsc_oauth_state=;/);
    assert.match(cookies, /gsc_oauth_intent=;/);
  });
});
