// Shows that paid.test.ts catches what it's for. It runs again with the old code, then with one
// protection at a time, swapped out of the app's code as it loads (lib/gsc/__tests__/swap.mjs). The
// tests named for each have to fail, and the old code has to fail every test named "refuses".
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-track-proof-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const HTTP = "lib/geo/visibility/http.ts";
const A = "app/api/geo/ai-visibility";
type Change = [file: string, find: string, replace: string];

const OLD_CONTEXT: Change = [
  HTTP,
  "  const { property, home } = await siteOf(input.property, opts.change);\n",
  '  const requested = typeof input.property === "string" && input.property.trim() ? input.property.trim().slice(0, 300) : await selectedPropertyFromCookie();\n' +
    "  const property = await exactProperty(requested).catch(() => null);\n" +
    "  const home = property ?? requested;\n",
];
const NO_CONTINUE: Change = [`${A}/track/runs/[id]/route.ts`, 'if (body.action === "continue" && (await trackContext', 'if (body.action === "never" && (await trackContext'];
const NO_REPORT: Change = [`${A}/route.ts`, "  if (refused) return refused;\n", ""];
const NO_REPORT_READ: Change = [`${A}/route.ts`, '  if (refusal?.error === "unknown_property") return refuse(refusal, { found: false, reports: [] });\n', ""];
const NO_COMPARE: Change = [`${A}/compare/route.ts`, "  if (refused) return refused;\n", ""];

/* Each lookup's old code, which made a failure look like nothing was saved. */
const FINDINGS = "lib/geo/visibility/findings.ts";
const SERVICE = "lib/geo/visibility/service.ts";
const HIDE_SET: Change = ["lib/geo/fanout/http.ts", "await lookUp(() => findSet(ctx.scope, ctx.ownTarget))", "await findSet(ctx.scope, ctx.ownTarget).catch(() => null)"];
const HIDE_PASS: Change = [FINDINGS, "    pass.then(() => true),\n", "    pass.then(() => true, () => true),\n"];
const HIDE_REPORTS: Change = [SERVICE, "await store.lookUp(() => listReports(set.target, set.scope))", "await listReports(set.target, set.scope).catch(() => [])"];
const HIDE_SETS: Change = [`${A}/track/route.ts`, "await lookUp(() => listSets(ctx.scope))", "await listSets(ctx.scope).catch(() => [])"];
const HIDE_RUNS: Change = ["lib/geo/visibility/runner.ts", "    g.__rnAivisResumed = false;\n    return [];", "    return [];"];
const RAW_READ: Change = [HTTP, "return lookUp(() => findSet(", "return (async () => findSet("];
const RAW_WRITE: Change = [HTTP, "return lookUp(() => setFor(", "return (async () => setFor("];
/** `(async () => x)` has to be called. */
const CALLED: Change[] = [
  [HTTP, "ctx.own ? ctx.ownTarget : ctx.target));\n}\n\n/** The request's set, created", "ctx.own ? ctx.ownTarget : ctx.target))();\n}\n\n/** The request's set, created"],
  [HTTP, "ctx.target, ctx.own));", "ctx.target, ctx.own))();"],
];

const MUTANTS: { without: string; fails: RegExp; changes: Change[] }[] = [
  { without: "any of it (the old code)", fails: /^refuses \|/, changes: [OLD_CONTEXT, NO_CONTINUE, NO_REPORT, NO_REPORT_READ, NO_COMPARE, HIDE_SET, HIDE_PASS, HIDE_REPORTS, HIDE_SETS, HIDE_RUNS, RAW_READ, RAW_WRITE, ...CALLED] },
  { without: "an error when Fan-Out's keyword set can't be read", fails: /^refuses \| failed lookup \| (asking ChatGPT|Fan-Out)/, changes: [HIDE_SET] },
  { without: "an error when bringing answers in fails", fails: /^refuses \| failed lookup \| (.* which answers are already back|no price)/, changes: [HIDE_PASS] },
  { without: "an error when saved reports can't be read", fails: /^refuses \| failed lookup \| questions/, changes: [HIDE_REPORTS] },
  { without: "an error when saved competitors can't be read", fails: /^refuses \| failed lookup \| saved competitors/, changes: [HIDE_SETS] },
  { without: "looking again for paid runs", fails: /^refuses \| failed lookup \| paid answers/, changes: [HIDE_RUNS] },
  { without: "hiding the database's own error", fails: /^refuses \| failed lookup \| (counting|checking) .*: its keyword set/, changes: [RAW_READ, RAW_WRITE, ...CALLED] },
  { without: "needing a named site to change or pay", fails: /^refuses \| (counting|checking|continuing|getting every) .* \| with no site named/, changes: [[HTTP, "  if (change) {", "  if (change && !change) {"]] },
  { without: "Continue's check", fails: /^refuses \| continuing a paused run \|/, changes: [NO_CONTINUE] },
  {
    without: "refusing sites that can't be checked when a route doesn't say it only reads",
    fails: /^refuses \| the default \|/,
    changes: [[HTTP, "change === false) return", "change !== true) return"]],
  },
  { without: "the report's check", fails: /^refuses \| an AI Visibility report \|/, changes: [NO_REPORT] },
  { without: "Compare's check", fails: /^refuses \| comparing with competitors \|/, changes: [NO_COMPARE] },
  { without: "the saved reports' check", fails: /^refuses \| reading its reports \|/, changes: [NO_REPORT_READ] },
  {
    without: "ignoring a selected site the account lost",
    fails: /^refuses \| a selected site the account lost/,
    changes: [[HTTP, 'if (refusal.error === "unknown_property" && !named) return { property: null, home: null };', 'if (refusal.error === "unknown_property" && !named) return { property: null, home: String(asked) };']],
  },
  { without: "reading what's saved offline", fails: /^keeps \| (reading its (keywords|mentions)|reading the overview|offline)/, changes: [[HTTP, 'if (refusal.error === "sites_unavailable" && change === false) return', 'if (refusal.error === "sites_unavailable" && change && !change) return']] },
];

let count = 0;
/** How long one run can take. One that's stopped for it fails, and never counts as catching anything. */
const LIMIT_MS = 300_000;
const children = new Set<ChildProcess>();
const stopChildren = () => {
  for (const child of children) child.kill("SIGKILL");
};
after(stopChildren);
process.on("exit", stopChildren);

function run(changes: Change[], limitMs = LIMIT_MS): Promise<Map<string, boolean>> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SWAPS;
  delete env.NODE_TEST_CONTEXT;
  if (changes.length) {
    env.SWAPS = path.join(scratch, `${count++}.json`);
    writeFileSync(env.SWAPS, JSON.stringify(changes.map(([file, find, replace]) => ({ file, find, replace }))));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test-reporter=tap", path.join(here, "run.mjs"), "paid"], { env });
    children.add(child);
    const limit = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`it was still running after ${limitMs / 1000} seconds, so it was stopped. That shows nothing about what was swapped out`));
    }, limitMs);
    let out = "";
    let errors = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (errors += d));
    child.on("error", (err) => {
      clearTimeout(limit);
      reject(err);
    });
    child.on("close", () => {
      clearTimeout(limit);
      children.delete(child);
      const results = new Map<string, boolean>();
      for (const m of out.matchAll(/^ +(not ok|ok) \d+ - (.*)$/gm)) {
        if (results.has(m[2])) return reject(new Error(`two tests are called ${m[2]}`));
        results.set(m[2], m[1] === "ok");
      }
      // A cancelled test prints "not ok" too, and would look like one that caught something.
      const cancelled = /^# cancelled (\d+)$/m.exec(out)?.[1];
      if (!results.size || cancelled !== "0") return reject(new Error(`${results.size} tests ran, ${cancelled} cancelled: ${errors.slice(0, 800)}`));
      resolve(results);
    });
  });
}

it("a run that takes too long fails, and is stopped", async () => {
  await assert.rejects(run([], 50), /still running after 0\.05 seconds.*shows nothing/);
  for (let i = 0; i < 100 && children.size; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(children.size, 0, "nothing is left running");
});

let names: string[] = [];
it("every test passes with nothing swapped", async () => {
  const results = await run([]);
  names = [...results.keys()];
  assert.ok(names.length >= 72, `only ${names.length} tests ran`);
  assert.deepEqual([...results].filter(([, ok]) => !ok), []);
});

it("every test named \"refuses\" or \"also\" is one the old code or a mutant has to fail, or says why not", () => {
  assert.deepEqual(
    names.filter((name) => name.startsWith("also |")),
    ["also | asking ChatGPT for its fan-out | the selected site (the cookie), when the account lost it"],
  );
});

for (const { without, fails, changes } of MUTANTS) {
  it(`without ${without}, the tests for it fail`, async () => {
    const results = await run(changes);
    assert.deepEqual([...results.keys()].sort(), [...names].sort(), "the same tests ran");
    const named = names.filter((name) => fails.test(name));
    assert.ok(named.length, `no test matches ${fails}`);
    assert.deepEqual(named.filter((name) => results.get(name)), [], "pass without it");
    // Each action still pays for a site the account has, so the code being tested did run.
    assert.deepEqual(names.filter((name) => / \| pays for a site the account has$/.test(name) && !results.get(name)), []);
  });
}
