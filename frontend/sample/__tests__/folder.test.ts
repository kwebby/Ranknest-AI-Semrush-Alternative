/** Demo mode only opens a data folder it made itself, and only while nothing real is in it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DemoFolderError, MARKER, openDemoFolder } from "../folder";
import { startSampleMode } from "../index";
import { MEMBER, SAMPLE_KEY } from "../world";

const base = process.env.SEOFY_DATA_DIR!;
let n = 0;
/** A new folder holding these files. */
function folder(files: Record<string, string> = {}): string {
  const at = path.join(base, `folder-${(n += 1)}`);
  fs.mkdirSync(at, { recursive: true });
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(at, name)), { recursive: true }); fs.writeFileSync(path.join(at, name), text); }
  return at;
}
const everything = (at: string) => (fs.readdirSync(at, { recursive: true }) as string[]).sort().map((f) => [f, fs.statSync(path.join(at, f)).isFile() ? fs.readFileSync(path.join(at, f), "utf8") : ""]);
function refused(at: string, why: RegExp) {
  const before = everything(at);
  assert.throws(() => openDemoFolder(at), (e: Error) => e instanceof DemoFolderError && why.test(e.message), String(why));
  assert.deepEqual(everything(at), before, "nothing in it was changed");
}

test("a new or empty folder is made, marked and opened again later", () => {
  const fresh = path.join(base, "not", "there", "yet");
  assert.equal(openDemoFolder(fresh), fresh);
  assert.match(fs.readFileSync(path.join(fresh, MARKER), "utf8"), /demo mode/);
  fs.writeFileSync(path.join(fresh, "anything.json"), "{}");
  assert.equal(openDemoFolder(fresh), fresh);
  // Whatever started the server may already be writing its log there.
  openDemoFolder(folder({ "logs/server.log": "started", "app.log": "started", "server.pid": "1", ".DS_Store": "" }));
});

test("no folder at all, or one that isn't demo mode's, is refused", () => {
  for (const none of ["", "  "]) assert.throws(() => openDemoFolder(none), DemoFolderError);
  refused(folder({ "pgdata/PG_VERSION": "17" }), /isn't one of its folders/);
  refused(folder({ ".env.local": "" }), /isn't one of its folders/);
  refused(folder({ "seofy-data/tokens.json": "{}" }), /isn't one of its folders/);
});

test("a folder with a real key or sign-in in it is refused, marked or not, and the value is never shown", () => {
  const secret = "test-real-looking-value";
  for (const line of [`OPENAI_API_KEY=${secret}`, `export DATAFORSEO_PASSWORD="${secret}"`, `  GOOGLE_CLIENT_ID = ${secret}`, `DATAFORSEO_USERNAME=${secret}`, `DATABASE_URL=postgres://${secret}`, `some_new_service_token='${secret}'`]) {
    const at = folder({ [MARKER]: "", ".env.local": `# settings\nAI_MODEL=any\n${line}\n` });
    refused(at, /found something else: \w+ in .*\.env\.local/);
    assert.throws(() => openDemoFolder(at), (e: Error) => !e.message.includes(secret));
  }
  refused(folder({ [MARKER]: "", "seofy-data/tokens.json": JSON.stringify({ access_token: secret, email: "someone@example.com" }) }), /Google sign-in/);
  refused(folder({ [MARKER]: "", "seofy-data/tokens.json": JSON.stringify({ access_token: `${SAMPLE_KEY}-a`, refresh_token: secret }) }), /Google sign-in/);
  refused(folder({ [MARKER]: "", "seofy-data/tokens.json": "not json" }), /Google sign-in/);
  refused(folder({ [MARKER]: "", "ai-plans/chatgpt.json": "{}" }), /ChatGPT sign-in/);
});

test("the made-up keys are fine, and so are empty ones", () => {
  const at = folder({ [MARKER]: "", ".env.local": `OPENAI_API_KEY=${SAMPLE_KEY}-openai\nDATAFORSEO_USERNAME=${MEMBER.email}\nBING_WEBMASTER_API_KEY=\nAI_PROVIDER=openai\n`, "seofy-data/tokens.json": JSON.stringify({ access_token: `${SAMPLE_KEY}-google-access`, refresh_token: `${SAMPLE_KEY}-google-refresh` }) });
  assert.equal(openDemoFolder(at), at);
});

test("starting in a folder it can't use turns nothing on", () => {
  const before = [globalThis.fetch, { ...process.env }] as const;
  process.env.SEOFY_DATA_DIR = folder({ "pgdata/PG_VERSION": "17" });
  assert.throws(() => startSampleMode(), DemoFolderError);
  process.env.SEOFY_DATA_DIR = base;
  assert.equal(globalThis.fetch, before[0]);
  assert.deepEqual({ ...process.env }, before[1]);
});
