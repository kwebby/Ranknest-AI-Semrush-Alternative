// Shows that saved.test.ts and jobs.test.ts catch what they're for. Each runs again with one thing at a
// time swapped out of the app's code as it loads (lib/gsc/__tests__/swap.mjs), starting with the old
// code. Exactly the tests named for each have to fail, and nearly every test is named for at least one.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-saved-proof-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const SAVED = "app/api/internal-links/saved/route.ts";
const RUNS = "app/api/internal-links/runs/route.ts";
const READ = "app/api/internal-links/_lib/saved.ts";

type Change = [file: string, find: string, replace: string];
type Suite = "saved" | "jobs";
const JOBS = "lib/internal-links/jobs.ts";
const TOOL = "lib/ai/tools/registry.ts";
const WAIT = "lib/ai/tools/jobs.ts";
const SCHEDULE = "lib/schedule/tasks.ts";

const JOB_MUTANTS: { what: string; fails: RegExp; changes: Change[] }[] = [
  {
    what: "the old job: done before its save, which nothing waited for or kept the id of",
    fails: /^(slow|progress|failed|no database|stuck|late|two crawls|a schedule) \||^AI chat \|/,
    changes: [
      [
        JOBS,
        '      await save(job, source, map);\n      job.status = "done";\n      job.finishedAt = Date.now();\n',
        '      job.status = "done";\n      job.finishedAt = Date.now();\n      saveRun(property, source, map)\n        .catch(() => null)\n        .then((runId) => recordInternalLinks({ property, source, runId, ...ilinksFromMap(map) }));\n',
      ],
    ],
  },
  { what: "no limit on a save", fails: /^(stuck|late) \||^AI chat \| doesn't say either way/, changes: [[JOBS, "const limit = setTimeout(resolve, SAVE_LIMIT_MS);", "const limit = undefined;"]] },
  {
    what: "a late save that doesn't update its job",
    fails: /^late \||^AI chat \| doesn't say either way/,
    changes: [[JOBS, "      Object.assign(job, { runId, saved:", '      if (job.status !== "done") Object.assign(job, { runId, saved:']],
  },
  {
    // When the job's crawl was saved and nothing came after it, the latest is that one too.
    what: "AI chat reading the site's latest saved crawl, not the job's",
    fails: /^AI chat \| (never says|reads its own)/,
    changes: [[TOOL, "const analysis = job?.map ?? (await", "const analysis = (await"]],
  },
  { what: "AI chat reading any site's job", fails: /^AI chat \| never reads another site's/, changes: [[TOOL, "if (jobId && job?.property !== ctx.siteUrl) {", "if (jobId && !job) {"]] },
  { what: "AI chat always saying a crawl was saved", fails: /^AI chat \| (never says|doesn't say)/, changes: [[WAIT, "${CRAWL_SAVED[saved]} Call", "${CRAWL_SAVED.yes} Call"]] },
  { what: "AI chat linking to every site's crawls", fails: /^AI chat \| (waits for the save|never says|doesn't say|reads its own)/, changes: [[WAIT, "const href = crawlHref(job.runId);", 'const href = "/seo/internal-links";']] },
  { what: "a schedule linking to every site's crawls", fails: /^a schedule \| .* was saved says so$/, changes: [[SCHEDULE, 'href: crawlHref(job.runId) ?? "/seo/internal-links",', 'href: "/seo/internal-links",']] },
  { what: "a schedule never saying a crawl wasn't saved", fails: /^a schedule \| .* was not saved says so$/, changes: [[SCHEDULE, 'const unsaved = job.saved === "yes" ? "" :', 'const unsaved = job.saved ? "" :']] },
];

const MUTANTS: { what: string; fails: RegExp; changes: Change[] }[] = [
  {
    what: "the old code: every failure was a normal answer with nothing in it",
    fails: /^unreadable \||^is a bad request \|/,
    changes: [
      [SAVED, "    if (UUID.test(id)) return fromSaved(\"map\", () => getAnalysis(id));\n", "    if (id) return NextResponse.json({ map: await getAnalysis(id).catch(() => null) });\n"],
      [SAVED, 'return fromSaved("map", () => getLatestAnalysis(property));', "return NextResponse.json({ map: await getLatestAnalysis(property).catch(() => null) });"],
      [RUNS, 'return fromSaved("runs", () => listRuns(property));', "return NextResponse.json({ runs: await listRuns(property).catch(() => []) });"],
    ],
  },
  { what: "no check for a database", fails: /^unreadable \| .* \| there's no database$/, changes: [[READ, "if (await pg()) return", "return"]] },
  { what: "the database's own words in the answer", fails: /^unreadable \| .* \| (opening the database|the query) throws$/, changes: [[READ, "...UNREADABLE }", "...UNREADABLE, detail: why }"]] },
  { what: "no check of an id's form", fails: /^is a bad request \|/, changes: [[SAVED, "if (UUID.test(id)) return", "return"]] },
  { what: "no check of the site (saved)", fails: /^checks the site first \| saved, by site \|/, changes: [[SAVED, "  if (refusal) return refuse(refusal, { map: null });\n", ""]] },
  { what: "no check of the site (runs)", fails: /^checks the site first \| runs, for a site \|/, changes: [[RUNS, "    if (site.refusal) return refuse(site.refusal, { runs: [] });\n", ""]] },
];

let count = 0;
/** How long one run can take. One that's stopped for it fails, and never counts as catching anything. */
const LIMIT_MS = 150_000;
const children = new Set<ChildProcess>();
const stopChildren = () => {
  for (const child of children) child.kill("SIGKILL");
};
after(stopChildren);
process.on("exit", stopChildren);

function run(changes: Change[], suite: Suite, limitMs = LIMIT_MS): Promise<Map<string, boolean>> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SWAPS;
  delete env.NODE_TEST_CONTEXT;
  if (changes.length) {
    env.SWAPS = path.join(scratch, `${count++}.json`);
    writeFileSync(env.SWAPS, JSON.stringify(changes.map(([file, find, replace]) => ({ file, find, replace }))));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test-reporter=tap", path.join(here, "run.mjs"), suite], { env });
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
      const results = new Map([...out.matchAll(/^ +(not ok|ok) \d+ - (.*)$/gm)].map((m) => [m[2], m[1] === "ok"]));
      // A cancelled test prints "not ok" too, and would look like one that caught something.
      const cancelled = /^# cancelled (\d+)$/m.exec(out)?.[1];
      if (!results.size || cancelled !== "0") return reject(new Error(`${results.size} tests ran, ${cancelled} cancelled: ${errors.slice(0, 800)}`));
      resolve(results);
    });
  });
}

it("a run that takes too long fails, and is stopped", async () => {
  await assert.rejects(run([], "jobs", 50), /still running after 0\.05 seconds.*shows nothing/);
  for (let i = 0; i < 100 && children.size; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(children.size, 0, "nothing is left running");
});

for (const [suite, count, mutants, unnamed] of [
  ["saved", 34, MUTANTS, /^(reads|stays normal) \|/],
  // These hold with the old job as well.
  ["jobs", 17, JOB_MUTANTS, /^(a failed crawl|old callers) \|/],
] as const) {
  describe(suite, () => {
    let names: string[] = [];
    it("every test passes with nothing swapped", async () => {
      const results = await run([], suite);
      names = [...results.keys()];
      assert.equal(names.length, count);
      assert.deepEqual([...results].filter(([, ok]) => !ok), []);
    });

    for (const { what, fails, changes } of mutants) {
      it(`with ${what}, exactly its tests fail`, async () => {
        const results = await run(changes, suite);
        const failed = [...results].filter(([, ok]) => !ok).map(([name]) => name);
        assert.deepEqual(failed, names.filter((n) => fails.test(n)));
        assert.ok(failed.length, "some did");
      });
    }

    it("every other test is named for one of them", () => {
      assert.deepEqual(names.filter((n) => !unnamed.test(n) && !mutants.some((m) => m.fails.test(n))), []);
    });
  });
}
