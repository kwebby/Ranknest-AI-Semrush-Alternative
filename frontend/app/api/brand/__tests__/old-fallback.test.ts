// Shows the tests in routes.test.ts catch the bug they're for. They run again with the old fallback
// put back (fakes/oldFallback.ts). Every "refuses" test has to fail, and every "keeps" test has to
// pass, so none of them passes or fails for some other reason.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));

function results(oldFallback: boolean): Map<string, boolean> {
  const run = spawnSync(process.execPath, ["--test-reporter=tap", path.join(here, "run.mjs"), "routes"], {
    env: { ...process.env, OLD_FALLBACK: oldFallback ? "1" : "0" },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = new Map<string, boolean>();
  for (const m of run.stdout.matchAll(/^\s*(not ok|ok) \d+ - ((?:refuses|keeps) .*)$/gm)) {
    assert.ok(!out.has(m[2]), `two tests are called ${m[2]}`);
    out.set(m[2], m[1] === "ok");
  }
  return out;
}

it("every test passes now, and with the old fallback exactly the refusals fail", () => {
  const now = results(false);
  const before = results(true);
  const names = [...now.keys()];
  const refusals = names.filter((n) => n.startsWith("refuses"));
  // 8 routes: 11 each, 5 more for each of the 4 that take JSON, 3 more for each of the 4 that change something, and resolveProperty.
  assert.equal(refusals.length, 8 * 11 + 4 * 5 + 4 * 3 + 1);
  assert.deepEqual(names.filter((n) => !now.get(n)), [], "fail now");
  assert.deepEqual([...before.keys()].sort(), [...names].sort(), "the same tests ran both times");
  assert.deepEqual(refusals.filter((n) => before.get(n)), [], "pass even with the old fallback, so they don't catch it");
  assert.deepEqual(names.filter((n) => n.startsWith("keeps") && !before.get(n)), [], "fail with the old fallback, so they're about something else");
});
