// Runs the test suites, several at a time, with no way out to the internet. From frontend/:
//
//   npm test                                  every suite
//   npm test -- lib/carousels                 suites whose path contains this
//   npm test -- --part=2/4                    the second of four parts, for running them on several machines
//   npm test -- --proofs                      the slow ones: they take the app's protections out one at a time, and
//                                             check that the tests then fail. For changing those tests, not every time
//   node lib/carousels/__tests__/run.mjs pdf  one file on its own, without the network guard
//
// Each suite gets an empty environment and its own temporary home folder, so no test can use your keys, data or
// sign-ins, and scripts/test-guard.cjs, which stops connections to other computers. A suite passes only when every
// one of its tests ran and passed: Node can exit 0 with tests cancelled, so the counts are checked too.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const guard = path.join(frontend, "scripts/test-guard.cjs");
const only = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((a) => a.replace(/^frontend\//, "").replace(/\/+$/, ""));
const jobs = Number(process.argv.find((a) => a.startsWith("--jobs="))?.slice(7)) || Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
const proofs = process.argv.includes("--proofs");
const [part, parts] = (process.argv.find((a) => a.startsWith("--part="))?.slice(7) ?? "1/1").split("/").map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) { console.error("--part is written like 2/4"); process.exit(1); }
const LIMIT_MS = (proofs ? 60 : 10) * 60_000;

/** Every run.mjs in a tests folder, plus the three that are started another way. */
function suites() {
  const found = [];
  const look = (dir) => {
    for (const entry of readdirSync(path.join(frontend, dir), { withFileTypes: true })) {
      const at = path.posix.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules") look(at);
      else if (entry.name === "run.mjs" && /\/__tests__\//.test(at)) found.push({ name: at.replace(/\/run\.mjs$/, ""), args: [at] });
    }
  };
  for (const dir of ["app", "components", "lib", "sample"]) look(dir);
  if (proofs) return found.filter((s) => existsSync(path.join(frontend, s.name, "proof.test.ts"))).map((s) => ({ name: `${s.name} (proof)`, args: [...s.args, "proof"] }));
  found.push({ name: "scripts (the launcher)", args: ["../scripts/__tests__/run.mjs"] });
  found.push({ name: "lib/gsc/__tests__/routes (chat)", args: ["lib/gsc/__tests__/routes/chat.mjs"] });
  const plan = "lib/ai/plans/claude/test";
  found.push({ name: plan, args: ["--no-warnings", "--import", `./${plan}/register.mjs`, "--test", "--test-concurrency=1", "--test-reporter=spec", ...readdirSync(path.join(frontend, plan)).filter((f) => f.endsWith(".test.ts")).map((f) => `${plan}/${f}`)] });
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** The totals Node's test runner prints at the end, whichever way it prints them. */
function counts(output) {
  const last = (name) => {
    const all = [...output.matchAll(new RegExp(`^(?:# |ℹ )${name} (\\d+)`, "gm"))];
    return all.length ? Number(all.at(-1)[1]) : null;
  };
  return { tests: last("tests"), pass: last("pass"), fail: last("fail") ?? 0, cancelled: last("cancelled") ?? 0, skipped: last("skipped") ?? 0 };
}

async function run(suite) {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "ranknest-test-")));
  const log = path.join(tmp, "blocked.log");
  for (const dir of ["home", "tmp"]) mkdirSync(path.join(tmp, dir));
  const env = {
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), LANG: "en_US.UTF-8", TERM: "dumb",
    HOME: path.join(tmp, "home"), TMPDIR: path.join(tmp, "tmp"), NODE_OPTIONS: `--require=${guard}`, TEST_BLOCKED_LOG: log,
    ...(process.env.TEST_NEVER_PORTS ? { TEST_NEVER_PORTS: process.env.TEST_NEVER_PORTS } : {}),
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, TEMP: path.join(tmp, "tmp"), TMP: path.join(tmp, "tmp"), USERPROFILE: path.join(tmp, "home") } : {}),
  };
  let output = "", late = false;
  const started = Date.now();
  const status = await new Promise((resolve) => {
    const child = spawn(process.execPath, suite.args, { cwd: frontend, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => { late = true; child.kill("SIGKILL"); }, LIMIT_MS);
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { output += text; });
    child.on("close", (code) => { clearTimeout(timer); resolve(code ?? 1); });
  });
  const seen = existsSync(log) ? [...new Set(readFileSync(log, "utf8").trim().split("\n"))] : [];
  rmSync(tmp, { recursive: true, force: true });
  const n = counts(output);
  const problems = [
    late && `stopped after ${LIMIT_MS / 60_000} minutes`,
    status !== 0 && `exit ${status}`,
    n.tests === null && "it printed no totals",
    n.tests !== null && n.pass + n.skipped !== n.tests && `${n.tests - n.pass - n.skipped} of ${n.tests} tests didn't pass (${n.fail} failed, ${n.cancelled} cancelled)`,
    n.tests === 0 && "it has no tests",
    seen.length > 0 && `it tried to contact something real: ${seen.slice(0, 5).join(" | ")}`,
  ].filter(Boolean);
  return { ...suite, ...n, output, problems, seconds: (Date.now() - started) / 1000 };
}

const chosen = suites().filter((s) => !only.length || only.some((o) => s.name.includes(o) || s.args.some((a) => a.includes(o)))).filter((_, i) => i % parts === part - 1);
if (!chosen.length) { console.error(`no suite matches ${only.join(", ")}`); process.exit(1); }
const queue = [...chosen], done = [];
await Promise.all(Array.from({ length: jobs }, async () => {
  for (let suite; (suite = queue.shift()); ) {
    const result = await run(suite);
    done.push(result);
    console.log(`${result.problems.length ? "FAIL" : "ok  "} ${result.name}  ${result.pass ?? 0}/${result.tests ?? "?"}  ${result.seconds.toFixed(1)}s${result.problems.length ? `\n       ${result.problems.join("\n       ")}` : ""}`);
  }
}));
const failed = done.filter((r) => r.problems.length);
/** What Node wrote about each test that failed: its name, and the indented lines under it. */
const about = (output) => {
  const lines = output.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    const depth = lines[i].match(/^(\s*)not ok /)?.[1].length;
    if (depth === undefined) continue;
    const from = i;
    while (i + 1 < lines.length && i - from < 60 && /^\s*$|^\s/.test(lines[i + 1].slice(depth)) && lines[i + 1].trim() !== "...") i++;
    out.push(lines.slice(from, i + 1).join("\n"));
  }
  return out.join("\n").slice(0, 20_000);
};
for (const r of failed) console.log(`\n──── ${r.name} ────\n${about(r.output) || (r.output.length > 12_000 ? `…${r.output.slice(-12_000)}` : r.output)}`);
const sum = (key) => done.reduce((total, r) => total + (r[key] ?? 0), 0);
console.log(`\n${done.length - failed.length} of ${done.length} suites passed: ${sum("pass")} of ${sum("tests")} tests${sum("skipped") ? `, ${sum("skipped")} skipped` : ""}.`);
if (done.length !== chosen.length) { console.error("Not every suite ran."); process.exit(1); }
process.exit(failed.length ? 1 : 0);
