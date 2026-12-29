// Shows that site.test.ts catches what it's for. It runs again with the old code, then with one fix at a
// time, swapped out of PostImage as it loads (lib/gsc/__tests__/swap.mjs). Exactly the tests named for
// each have to fail.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-image-proof-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const FILE = "components/flow/PostImage.tsx";
type Change = [find: string, replace: string];

/** The site chosen when its turn comes, as before. */
const SITE_LATER: Change[] = [
  ["  const watching = useRef(new Set<string>());\n", "  const watching = useRef(new Set<string>());\n  const propertyRef = useRef(property);\n  useEffect(() => {\n    propertyRef.current = property;\n  }, [property]);\n"],
  ["body: JSON.stringify(job),", "body: JSON.stringify({ ...job, property: propertyRef.current }),"],
];
/** The document open when its turn comes, as before. */
const DOCUMENT_LATER: Change[] = [["      const job = queue.current.shift()!;\n", "      const job = { ...queue.current.shift()!, flowId: flowIdRef.current };\n"]];
/** Its progress on whichever document is open, as before. */
const ANY_DOCUMENT: Change[] = [["if (job.flowId === flowIdRef.current) patchNode(job.nodeId, data);", "patchNode(job.nodeId, data);"]];

const SITE = /^refuses \| (switching site|approved with no site|moving the document|Try again)/;
const DOCUMENT = /^refuses \| another document/;
const MUTANTS: { without: string; fails: RegExp; changes: Change[] }[] = [
  { without: "any of it (the old code)", fails: /^refuses \|/, changes: [...SITE_LATER, ...DOCUMENT_LATER, ...ANY_DOCUMENT] },
  { without: "saving each image's site", fails: SITE, changes: SITE_LATER },
  { without: "saving each image's document", fails: DOCUMENT, changes: DOCUMENT_LATER },
  { without: "checking which document is open", fails: DOCUMENT, changes: ANY_DOCUMENT },
];

let count = 0;
/** How long one run can take. One that's stopped for it fails, and never counts as catching anything. */
const LIMIT_MS = 120_000;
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
    writeFileSync(env.SWAPS, JSON.stringify(changes.map(([find, replace]) => ({ file: FILE, find, replace }))));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test-reporter=tap", path.join(here, "run.mjs"), "site"], { env });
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
  assert.equal(names.length, 9);
  assert.deepEqual([...results].filter(([, ok]) => !ok), []);
});

for (const { without, fails, changes } of MUTANTS) {
  it(`without ${without}, exactly its tests fail`, async () => {
    const results = await run(changes);
    const failed = [...results].filter(([, ok]) => !ok).map(([name]) => name);
    assert.ok(failed.length);
    if (without.startsWith("saving each image's site")) {
      // Opening another document also chose another site, so that one's site is wrong here too.
      assert.deepEqual(failed, names.filter((name) => fails.test(name) || DOCUMENT.test(name)));
    } else assert.deepEqual(failed, names.filter((name) => fails.test(name)));
  });
}
