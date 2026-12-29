// Broken and hostile pages must be quick to read: the server has one thread, and a page comes from
// whatever site is being audited. With the regexes this replaced, 64 KB of a half-written
// description tag took 84 seconds. The pages are read in a process of their own (hostile-run.mjs),
// stopped at the time limit, so a reader that hangs fails here instead of hanging the tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "hostile-run.mjs");
const MB = 2;
/** Every reader, one page: processor time, so other work on the computer can't fail it. */
const PAGE_MS = 5_000;
/** Real time, with room for a busy computer. It only stops a reader that hangs, which fails too. */
const ALL_MS = 240_000;

describe(`hostile pages of ${MB} MB`, () => {
  const run = spawnSync(process.execPath, [script, String(MB)], { encoding: "utf8", timeout: ALL_MS, killSignal: "SIGKILL" });
  const pages = run.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { page: string; ms: number });

  it(`all of them are read within ${ALL_MS / 1000} s`, () => {
    const last = pages.at(-1)?.page ?? "none";
    assert.equal(run.status, 0, `stopped (${run.signal ?? run.status}) after "${last}" (${pages.length} pages read)\n${run.stderr}`);
    assert.ok(pages.length >= 51, `only ${pages.length} pages were read`);
  });
  for (const { page, ms } of pages) {
    it(`${page}: ${ms} ms`, () => assert.ok(ms < PAGE_MS, `${ms} ms, more than ${PAGE_MS}`));
  }
});
