// Runs the *.test.ts files beside a run.mjs, each in its own process with its own temporary data folder, so none can
// affect another. Before each file it imports `first`, which turns demo mode on, unless the file is listed in `without`.
// The totals at the end are for all the files together, which is what scripts/test.mjs reads.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const me = fileURLToPath(import.meta.url), frontend = path.resolve(path.dirname(me), "../..");

export async function runFiles(from, { first, without = [] }) {
  const here = path.dirname(fileURLToPath(from)), only = process.argv.slice(2);
  const files = readdirSync(here).filter((f) => f.endsWith(".test.ts") && (!only.length || only.some((o) => f.includes(o)))).sort();
  if (!files.length) { console.error(`No test file matches ${only.join(", ")}.`); process.exit(1); }
  const totals = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0 }, bad = [];
  for (const file of files) {
    console.log(`\n===== ${path.relative(frontend, path.join(here, file))}`);
    const data = mkdtempSync(path.join(tmpdir(), "ranknest-sample-"));
    const plain = without.includes(file.replace(/\.test\.ts$/, ""));
    const args = ["--no-warnings", "--test-force-exit", me, "--file", path.join(here, file), ...(plain ? [] : [path.resolve(here, first)])];
    let output = "";
    const status = await new Promise((resolve) => {
      const child = spawn(process.execPath, args, { cwd: frontend, env: { ...process.env, SEOFY_DATA_DIR: data, HOME: data, USERPROFILE: data }, stdio: ["ignore", "pipe", "pipe"] });
      for (const [stream, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) stream.setEncoding("utf8").on("data", (text) => { output += text; to.write(text.replace(/^(?:# |ℹ )(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) .*\n/gm, "")); });
      child.on("close", (code) => resolve(code ?? 1));
    });
    rmSync(data, { recursive: true, force: true });
    const count = (name) => Number([...output.matchAll(new RegExp(`^(?:# |ℹ )${name} (\\d+)`, "gm"))].at(-1)?.[1] ?? 0);
    for (const name of Object.keys(totals)) totals[name] += count(name);
    if (status !== 0 || !count("tests") || count("pass") + count("skipped") !== count("tests")) bad.push(`${file} (exit ${status}, ${count("pass")} of ${count("tests")} tests passed)`);
  }
  if (bad.length) console.log(`\nFailed: ${bad.join(", ")}`);
  console.log(`\n${Object.entries(totals).map(([name, n]) => `# ${name} ${n}`).join("\n")}`);
  process.exit(bad.length ? 1 : 0);
}

if (process.argv[2] === "--file") {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true });
  if (process.argv[4]) await jiti.import(process.argv[4]);
  await jiti.import(process.argv[3]);
}
