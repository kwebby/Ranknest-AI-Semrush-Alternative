/** The normal app never loads anything from this folder, and demo mode's own routes don't exist in it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NextRequest } from "next/server";

const frontend = path.resolve(import.meta.dirname, "../.."), here = path.join(frontend, "sample") + path.sep;
/** Every file of this folder that's read from now on. That's how each module loaded here arrives. */
const opened = new Set<string>();
const read = fs.readFileSync;
fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
  if (typeof file === "string" && file.startsWith(here) && !file.includes("__tests__")) opened.add(file.slice(here.length));
  return (read as (...a: unknown[]) => unknown)(file, ...rest);
}) as typeof fs.readFileSync;

const post = (at: string, body: unknown) => new NextRequest(`http://localhost:7172${at}`, { method: "POST", headers: { host: "localhost:7172", "content-type": "application/json" }, body: JSON.stringify(body) });

/** The files that may load something from here, and only after checking the setting. */
const HOOKS = ["app/api/gsc/auth/start/route.ts", "app/api/sample-history/route.ts", "instrumentation.ts"];

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(frontend, dir), { withFileTypes: true }).flatMap((e) => {
    const at = path.posix.join(dir, e.name);
    if (e.isDirectory()) return /^(node_modules|\..*|sample|__tests__|public|docs)$/.test(e.name) ? [] : sources(at);
    return /\.(ts|tsx|mts|mjs|js)$/.test(e.name) && !/\.test\./.test(e.name) ? [at] : [];
  });
}

test("only the known hooks name this folder, always with import() after the check", () => {
  const found: string[] = [];
  for (const file of sources(".")) {
    const text = fs.readFileSync(path.join(frontend, file), "utf8");
    assert.doesNotMatch(text, /(?:from|require\(|import)\s*["'](?:@|(?:\.\.?\/)+)\/?sample(?:\/|["'])/, `${file} loads it every time`);
    const uses = [...text.matchAll(/import\(\s*["'](?:@\/|(?:\.\.?\/)+)sample[/"']/g)];
    if (!uses.length) continue;
    found.push(file);
    const check = text.search(/process\.env\.RANKNEST_SAMPLE [!=]== "1"/);
    assert.ok(check >= 0 && uses.every((m) => m.index > check), `${file} checks the setting first`);
  }
  assert.deepEqual(found.sort(), HOOKS);
});

test("without the setting its routes answer 404 and load nothing, whatever the setting's other values", async () => {
  const history = await import("@/app/api/sample-history/route"), runNow = await import("@/app/api/local/schedule/run-now/route");
  await import("@/app/api/gsc/auth/start/route");
  await import("@/lib/local/tiles");
  for (const value of [undefined, "", "0", "true", "yes", "11"]) {
    if (value === undefined) delete process.env.RANKNEST_SAMPLE; else process.env.RANKNEST_SAMPLE = value;
    assert.equal((await history.POST(post("/api/sample-history", { items: [] }))).status, 404, String(value));
    assert.equal((await runNow.POST(post("/api/local/schedule/run-now", { businessId: "x" }))).status, 404, String(value));
  }
  assert.deepEqual([...opened], []);
  const g = globalThis as { __rnSampleGuard?: boolean; __rnSampleFetch?: boolean };
  assert.deepEqual([g.__rnSampleGuard, g.__rnSampleFetch], [undefined, undefined]);
  // The same check finds it when the setting is on, so it would have noticed.
  process.env.RANKNEST_SAMPLE = "1";
  assert.equal((await history.POST(post("/api/sample-history", { items: "none" }))).status, 400);
  assert.ok(opened.has("backdate.ts"), [...opened].join());
});
