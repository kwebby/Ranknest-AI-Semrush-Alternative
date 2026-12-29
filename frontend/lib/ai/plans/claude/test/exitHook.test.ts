// No `claude` run outlives the server, and the server still ends the way it did before: a real child
// process stands in for the server (exitHookChild.ts), runs one call on the fake `claude`, and is sent
// SIGTERM or SIGINT. Plus the hook's rules on a fake `process`.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { registerExitTarget, type ExitProcess } from "../exitHook";
import { leftovers, makeFakeMac, pidAlive, waitFor, type FakeMac } from "./testSupport";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, "../../../../..");

let mac: FakeMac;
beforeEach(() => {
  mac = makeFakeMac();
});
const started: ChildProcess[] = [];
afterEach(() => {
  // One that never got as far as its signal would keep this file from ending.
  for (const child of started.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  mac.cleanup();
});

interface Ended {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** From the signal to the process's end. */
  ms: number;
  stdout: string;
  fakePid: number;
  /** Run folders and prompt files left in the server's temp folder once it had ended. */
  leftovers: string[];
}

async function serverGets(
  style: "baseline" | "alone" | "next" | "nohook",
  signal: "SIGTERM" | "SIGINT",
  fakeMode = "slow",
  diag?: (line: string) => void,
): Promise<Ended> {
  const data = join(mac.root, "data");
  const tmp = join(mac.root, "tmp");
  mkdirSync(data, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const child = spawn(
    process.execPath,
    ["--no-warnings", "--import", "./lib/ai/plans/claude/test/register.mjs", join(HERE, "exitHookChild.ts"), style],
    {
      cwd: FRONTEND,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: mac.home,
        USER: "member",
        TMPDIR: tmp,
        SEOFY_DATA_DIR: data,
        SEOFY_CLAUDE_PATH: mac.claudePath,
        SEOFY_LAUNCHER_TOKEN: "must-not-reach-claude",
        RANKNEST_FAKE_CLAUDE_MODE: fakeMode,
        RANKNEST_FAKE_CLAUDE_DELAY_MS: "20000",
        RANKNEST_FAKE_CLAUDE_LOG: mac.logFile,
      } as unknown as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  started.push(child);
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (c: string) => (stdout += c));
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on("exit", (code, sig) => resolve({ code, signal: sig })),
  );
  await waitFor(() => assert.match(stdout, /running \d+/), 15_000);
  const fakePid = Number(/running (\d+)/.exec(stdout)?.[1]);
  if (fakePid) assert.ok(pidAlive(fakePid), "the fake claude is running");
  // The fake passed its own checks (no SEOFY_* reached it) and is waiting to answer.
  if (fakePid) await waitFor(() => assert.ok(mac.log().some((e) => e.received)));
  const t0 = Date.now();
  child.kill(signal);
  const end = await ended;
  const ms = Date.now() - t0;
  const fakeGone = fakePid ? await waitFor(() => assert.equal(pidAlive(fakePid), false), 2000).then(() => Date.now() - t0, () => -1) : 0;
  const left = leftovers(join(tmp, "ranknest-claude-plan"));
  diag?.(
    `${style} ${signal} ${fakeMode}: code=${end.code} signal=${end.signal} exit_ms=${ms} claude_gone_ms=${fakeGone} leftovers=${left.length}`,
  );
  return { ...end, ms, stdout, fakePid, leftovers: left };
}

describe("exit hook: the server's exit is unchanged", () => {
  it("baseline: without the hook SIGTERM ends the process by the signal", async (t) => {
    const e = await serverGets("baseline", "SIGTERM", "slow", (l) => t.diagnostic(l));
    assert.deepEqual([e.code, e.signal], [null, "SIGTERM"]);
  });

  it("without the hook a running claude outlives the server (what the hook is for)", async (t) => {
    const e = await serverGets("nohook", "SIGTERM", "slow", (l) => t.diagnostic(l));
    assert.deepEqual([e.code, e.signal], [null, "SIGTERM"]);
    await new Promise((r) => setTimeout(r, 300));
    const orphaned = pidAlive(e.fakePid);
    if (orphaned) process.kill(e.fakePid, "SIGKILL");
    assert.equal(orphaned, true, "the fake claude was still running after the server ended");
  });

  it("alone: SIGTERM still ends the process by SIGTERM within a second, and the claude child dies", async (t) => {
    const e = await serverGets("alone", "SIGTERM", "slow", (l) => t.diagnostic(l));
    assert.deepEqual([e.code, e.signal], [null, "SIGTERM"]);
    assert.ok(e.ms < 1000, `ended after ${e.ms} ms`);
    await waitFor(() => assert.equal(pidAlive(e.fakePid), false), 2000);
    assert.deepEqual(e.leftovers, [], "no run folder or prompt file outlives the server");
  });

  it("alone: SIGINT still ends the process by SIGINT, and the claude child dies", async (t) => {
    const e = await serverGets("alone", "SIGINT", "slow", (l) => t.diagnostic(l));
    assert.deepEqual([e.code, e.signal], [null, "SIGINT"]);
    assert.ok(e.ms < 1000, `ended after ${e.ms} ms`);
    await waitFor(() => assert.equal(pidAlive(e.fakePid), false), 2000);
    assert.deepEqual(e.leftovers, [], "no run folder or prompt file outlives the server");
  });

  it("next: Next's own handler stays in charge (exit 143), the running call ends as canceled first", async (t) => {
    const e = await serverGets("next", "SIGTERM", "slow", (l) => t.diagnostic(l));
    assert.deepEqual([e.code, e.signal], [143, null]);
    assert.ok(e.ms < 1000, `ended after ${e.ms} ms`);
    assert.match(e.stdout, /call ended: canceled/);
    await waitFor(() => assert.equal(pidAlive(e.fakePid), false), 2000);
    assert.ok(mac.log().some((l) => l.signal === "SIGINT"), "the child was asked to stop with SIGINT first");
  });

  it("next: SIGINT exits 130", async (t) => {
    const e = await serverGets("next", "SIGINT", "slow", (l) => t.diagnostic(l));
    assert.deepEqual([e.code, e.signal], [130, null]);
    await waitFor(() => assert.equal(pidAlive(e.fakePid), false), 2000);
  });

  it("a claude that ignores SIGINT and SIGTERM is killed when the server goes (alone and with Next)", async (t) => {
    const alone = await serverGets("alone", "SIGTERM", "stubborn", (l) => t.diagnostic(l));
    assert.deepEqual([alone.code, alone.signal], [null, "SIGTERM"]);
    await waitFor(() => assert.equal(pidAlive(alone.fakePid), false), 2000);
    assert.deepEqual(alone.leftovers, []);
    mac.cleanup();
    mac = makeFakeMac();
    const next = await serverGets("next", "SIGTERM", "stubborn", (l) => t.diagnostic(l));
    assert.deepEqual([next.code, next.signal], [143, null]);
    await waitFor(() => assert.equal(pidAlive(next.fakePid), false), 2000);
    assert.deepEqual(next.leftovers, []);
  });
});

describe("exit hook rules (a fake process)", () => {
  function fakeProcess(): ExitProcess & { emitter: EventEmitter; killed: [number, string][] } {
    const emitter = new EventEmitter();
    const killed: [number, string][] = [];
    return {
      emitter,
      killed,
      pid: 4242,
      on: (e, l) => emitter.on(e, l),
      removeListener: (e, l) => emitter.removeListener(e, l),
      listenerCount: (e) => emitter.listenerCount(e),
      kill: (pid, sig) => killed.push([pid, sig]),
    };
  }

  it("alone it stops, kills, removes itself and raises the same signal again", () => {
    const proc = fakeProcess();
    const calls: string[] = [];
    registerExitTarget({ stop: () => calls.push("stop"), killAll: () => calls.push("kill") }, proc);
    registerExitTarget({ stop: () => calls.push("stop2"), killAll: () => calls.push("kill2") }, proc);
    assert.equal(proc.emitter.listenerCount("SIGTERM"), 1, "installed once");
    proc.emitter.emit("SIGTERM");
    assert.deepEqual(calls, ["stop", "stop2", "kill", "kill2"]);
    assert.deepEqual(proc.killed, [[4242, "SIGTERM"]]);
    assert.deepEqual(
      ["SIGTERM", "SIGINT", "exit"].map((e) => proc.emitter.listenerCount(e)),
      [0, 0, 0],
    );
  });

  it("with another listener it only stops the runs; exit kills what is left", () => {
    const proc = fakeProcess();
    const calls: string[] = [];
    proc.on("SIGINT", () => calls.push("next"));
    registerExitTarget({ stop: () => calls.push("stop"), killAll: () => calls.push("kill") }, proc);
    proc.emitter.emit("SIGINT");
    assert.deepEqual(calls, ["next", "stop"]);
    assert.deepEqual(proc.killed, []);
    proc.emitter.emit("exit");
    assert.deepEqual(calls, ["next", "stop", "kill"]);
  });

  it("one failing target never stops the others", () => {
    const proc = fakeProcess();
    const calls: string[] = [];
    proc.on("SIGTERM", () => undefined);
    registerExitTarget({ stop: () => { throw new Error("x"); }, killAll: () => undefined }, proc);
    registerExitTarget({ stop: () => calls.push("stop"), killAll: () => undefined }, proc);
    proc.emitter.emit("SIGTERM");
    assert.deepEqual(calls, ["stop"]);
  });
});
