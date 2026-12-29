// The app is killed while a lookup, an analysis and a report are each waiting for a paid answer, then
// started again with the same data folder. These are real processes, and the kill is SIGKILL: nothing
// can tidy up. What had come back must still be there, nothing may be sent again by itself, and the rest
// is only paid for when somebody asks for it. Paid calls are counted in a file.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "./setup";

const child = path.join(path.dirname(fileURLToPath(import.meta.url)), "restart.child.mjs");
const data = path.join(scratch, "restart-data");
const CALLS = path.join(scratch, "restart-calls.txt");
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(CALLS, "");
const paidCalls = () => fs.readFileSync(CALLS, "utf8").trim().split("\n").filter(Boolean).sort();

/** Runs some steps of the app. With `kill`, it's killed as soon as the last one is done. */
function app(steps: string[], kill = false): Promise<Record<string, never>> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, SEOFY_DATA_DIR: data, SEOFY_CONFIG_PATH: path.join(data, "none.env"), CALLS };
    const run = spawn(process.execPath, [child, ...steps], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let errors = "";
    let killed = false;
    const late = setTimeout(() => run.kill("SIGKILL"), 120_000);
    run.stderr.on("data", (d: Buffer) => (errors += d));
    run.stdout.on("data", (d: Buffer) => {
      out += d;
      if (!kill || killed || out.trim().split("\n").filter((l) => l.startsWith("{")).length < steps.length) return;
      killed = run.kill("SIGKILL");
    });
    run.on("close", (exit, signal) => {
      clearTimeout(late);
      if (kill ? signal !== "SIGKILL" || !killed : exit !== 0) return reject(new Error(`exit ${exit} ${signal}: ${out.slice(-600)} ${errors.slice(-1200)}`));
      resolve(Object.assign({}, ...out.trim().split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as object)) as Record<string, never>);
    });
  });
}

describe("a restart in the middle of paid work", () => {
  it("keeps what came back, sends nothing again, and pays only for what's asked for next", async () => {
    await app(["setup", "hang"], true);
    const before = ["analysis", "analysis", "lookup claude", "lookup perplexity", "report"];
    assert.deepEqual(paidCalls(), before, "each was sent, and some had no answer when the app was killed");

    // Started again: asking for the very same work pays for nothing.
    const first = (await app(["again"])) as unknown as { again: Record<string, { ok: boolean; code: string; work: string }> };
    assert.deepEqual(paidCalls(), before, "nothing was sent again");
    assert.deepEqual(Object.values(first.again).map((r) => [r.ok, r.code]), Array(3).fill([false, "waiting"]));
    const { lookups, analyses, reports } = ((await app(["held"])) as unknown as { held: { lookups: unknown[]; analyses: unknown[]; reports: unknown[] } }).held;
    assert.deepEqual(lookups, [{ runId: first.again.lookup.work, state: "waiting", answers: ["An answer from perplexity."], cutOff: ["claude"], onDisk: true }]);
    assert.deepEqual(analyses, [{ id: first.again.analysis.work, state: "waiting", made: 1, calls: 2, cutOff: 1, found: ["Idea 1"] }]);
    assert.deepEqual(reports, [{ id: first.again.report.work, state: "cutOff" }]);

    // Started once more: the lookup is saved, the analysis is finished, and the cut-off report is discarded.
    const last = (await app(["deal", "held"])) as unknown as { deal: { saved: unknown; run: unknown; finished: string[] }; held: unknown };
    assert.deepEqual(last.deal.saved, { saved: ["perplexity"], left: [] });
    assert.deepEqual(last.deal.run, { answers: ["perplexity"], failed: [{ engine: "claude", message: "The app stopped before this answer came back. It may have been charged." }] });
    assert.deepEqual(last.deal.finished, ["Idea 1", "Idea 1"], "the part from before the restart, and the one that was missing");
    assert.deepEqual(last.held, { lookups: [], analyses: [], reports: [] });
    assert.deepEqual(paidCalls(), [...before, "analysis", "analysis"].sort(), "only the two calls that were missing and approved were paid for");
  });
});
