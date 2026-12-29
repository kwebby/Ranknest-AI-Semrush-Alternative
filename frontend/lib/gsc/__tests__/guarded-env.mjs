// The environment the test checkers (the mutants.mjs files) start their tests with. As in scripts/test.mjs, it's
// empty except for a temporary home folder and the network guard, so no test can use your keys, data or sign-ins.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const guard = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/test-guard.cjs");

export function guardedEnv() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "ranknest-test-")));
  const [home, tmp] = ["home", "tmp"].map((name) => path.join(root, name));
  for (const dir of [home, tmp]) mkdirSync(dir);
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  return {
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), LANG: "en_US.UTF-8", TERM: "dumb",
    HOME: home, TMPDIR: tmp, NODE_OPTIONS: `--require=${guard}`, TEST_BLOCKED_LOG: path.join(root, "blocked.log"),
    ...(process.env.TEST_NEVER_PORTS ? { TEST_NEVER_PORTS: process.env.TEST_NEVER_PORTS } : {}),
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp, USERPROFILE: home } : {}),
  };
}
