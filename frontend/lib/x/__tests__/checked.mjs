// Runs a test file's own runner in a process of its own, and checks what it says at the end. Node's test
// runner can end with "fail 0" and exit code 0 when tests were cancelled or never ran (one waiting for
// something that never comes, for example). Here, that fails the run.
import { spawnSync } from "node:child_process";

const COUNTS = ["tests", "pass", "fail", "cancelled", "skipped", "todo"];
const sums = Object.fromEntries(COUNTS.map((what) => [what, 0]));

/** After the last one, the counts of all of them together, as Node writes them: whoever started the run reads the last ones it sees. */
export const printTotals = () => console.log(`\n${COUNTS.map((what) => `# ${what} ${sums[what]}`).join("\n")}`);

/** The exit code: 0 only when every test ran and passed. */
export function checked(runner, args) {
  const run = spawnSync(process.execPath, [runner, ...args], {
    env: { ...process.env, X_TESTS_INSIDE: "1" }, stdio: ["inherit", "pipe", "inherit"], encoding: "utf8", maxBuffer: 1 << 28,
  });
  const out = run.stdout ?? "";
  process.stdout.write(out);
  const n = (what) => Number([...out.matchAll(new RegExp(`^(?:#|ℹ) ${what} (\\d+)$`, "gm"))].at(-1)?.[1] ?? NaN);
  const [tests, pass] = [n("tests"), n("pass")];
  for (const what of COUNTS) sums[what] += n(what) || 0;
  if (run.status === 0 && tests > 0 && pass + n("skipped") + n("todo") === tests) return 0;
  console.error(`NOT ALL PASSED: ${pass} of ${tests} tests passed, ${n("fail")} failed, ${n("cancelled")} were cancelled${run.signal ? ` (${run.signal})` : ""}.`);
  return run.status || 1;
}
