import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { FRONTEND } from "../launcher/settings.mjs";
import { scratch } from "./helpers.mjs";

const swap = createRequire(import.meta.url)("../launcher/restore-swap.cjs");
const root = scratch();
let n = 0;
/** A data folder with live files and a prepared restore of the database, the library and the settings. */
function prepared(change = (plan) => plan) {
  const base = path.join(root, String(++n)), userDataDir = path.join(base, "home"), dataDir = path.join(base, "data"), stagingId = "0123456789abcdef";
  const staging = path.join(dataDir, ".backup-work", `restore-${stagingId}`);
  const put = (at, text) => { mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, text); };
  put(path.join(dataDir, "pgdata/base"), "live database");
  put(path.join(dataDir, "library/old.pdf"), "live file");
  put(path.join(dataDir, ".env.local"), "live settings");
  put(path.join(staging, "pgdata/base"), "restored database");
  put(path.join(staging, "library/new.pdf"), "restored file");
  put(path.join(staging, "env"), "restored settings");
  const plan = { version: 1, stagingId, createdAt: new Date().toISOString(), items: [{ rel: "pgdata", staged: "pgdata", kind: "dir" }, { rel: "library", staged: "library", kind: "dir" }, { rel: ".env.local", staged: "env", kind: "file" }] };
  put(path.join(staging, "restore-plan.json"), JSON.stringify(change(plan)));
  return { userDataDir, dataDir, stagingId, read: (rel) => readFileSync(path.join(dataDir, rel), "utf8") };
}
const live = (at) => { assert.equal(at.read("pgdata/base"), "live database"); assert.equal(at.read("library/old.pdf"), "live file"); assert.equal(at.read(".env.local"), "live settings"); };

describe("swapping in a restore", () => {
  it("puts everything in place and keeps what was there", () => {
    const at = prepared();
    swap.writePendingRestore(at);
    assert.equal(swap.hasPendingRestore(at.userDataDir), true);
    const result = swap.applyPendingRestore(at);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual([at.read("pgdata/base"), at.read("library/new.pdf"), at.read(".env.local")], ["restored database", "restored file", "restored settings"]);
    assert.equal(existsSync(path.join(at.dataDir, "library/old.pdf")), false);
    const kept = path.resolve(at.dataDir, result.safetyDir);
    assert.deepEqual([readFileSync(path.join(kept, "pgdata/base"), "utf8"), readFileSync(path.join(kept, "library/old.pdf"), "utf8")], ["live database", "live file"]);
    assert.equal(JSON.parse(at.read(swap.RESULT_FILE)).ok, true);
    assert.equal(swap.applyPendingRestore(at), null, "once is enough");
  });

  it("changes nothing for a plan that reaches further than it may", () => {
    for (const item of [{ rel: "../outside", staged: "pgdata", kind: "dir" }, { rel: "crawler", staged: "pgdata", kind: "dir" }, { rel: "pgdata", staged: "../../pgdata", kind: "dir" }, { rel: "pgdata", staged: "missing/../../x", kind: "dir" }]) {
      const at = prepared((plan) => ({ ...plan, items: [item] }));
      assert.throws(() => swap.writePendingRestore(at), /can't be applied/, JSON.stringify(item));
      live(at);
    }
  });

  it("undoes everything when a step fails", () => {
    const at = prepared();
    swap.writePendingRestore(at);
    let steps = 0;
    const result = swap.applyPendingRestore({ ...at, onStep: () => { if (++steps === 3) throw new Error("the disk is full"); } });
    assert.equal(result.ok, false);
    live(at);
  });

  it("replaces the same folders the backup saves", () => {
    const types = readFileSync(path.join(FRONTEND, "lib/backup/types.ts"), "utf8");
    const areas = types.slice(types.indexOf("FILE_AREAS"));
    const rels = [...areas.slice(0, areas.indexOf("\n];")).matchAll(/\brel: "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(rels.length >= 6);
    assert.deepEqual([...swap.FILE_AREA_RELS].sort(), rels.sort());
  });
});
