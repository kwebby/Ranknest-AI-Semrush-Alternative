// Review finding (correctness): lib/ai/provider.ts gates every call on the plan's readiness(), so a
// sign-in or account failure that ONE call learnt must not block every later call for the life of the
// server once the user has fixed it elsewhere (ran /login in their own Terminal, fixed billing on
// claude.ai). Driven end to end through lib/ai/provider.ts with the fake `claude` on a scratch "Mac"
// and a scratch data folder; the user's real Claude Code is never found or run.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const scratchData = mkdtempSync(join(tmpdir(), "ranknest-claude-gate-data-"));
process.env.SEOFY_DATA_DIR = scratchData;
process.env.AI_PROVIDER = "claude";
process.env.AI_MODEL = "default";
after(() => rmSync(scratchData, { recursive: true, force: true }));

const { failure, fakeCore, makeFakeMac } = await import("./testSupport");
const { createClaudePlanProvider } = await import("../provider");
const { setPlanTestOverrides } = await import("../../index");
const provider = await import("../../../provider");

type Mac = ReturnType<typeof makeFakeMac>;
let mac: Mac;
let modeFile: string;
let loginFile: string;
let now: number;
const mode = (m: string): void => writeFileSync(modeFile, m);
const login = (m: string): void => writeFileSync(loginFile, m);
const ask = () => provider.complete([{ role: "user", content: "hi" }]);

beforeEach(() => {
  mac = makeFakeMac();
  modeFile = join(mac.root, "mode");
  loginFile = join(mac.root, "login");
  mode("ready");
  login("signed-in");
  now = Date.parse("2026-09-27T12:00:00Z");
});
afterEach(() => {
  setPlanTestOverrides(null);
  mac.cleanup();
});

/** The Claude plan behind lib/ai/provider.ts, on the fake, with a clock the test moves. */
function wire(opts: { authStatus: boolean }) {
  const core = fakeCore(mac, { claudePath: "", claudeModel: "" }, {
    env: {
      ...mac.env,
      RANKNEST_FAKE_CLAUDE_MODE_FILE: modeFile,
      ...(opts.authStatus ? { RANKNEST_FAKE_CLAUDE_LOGIN_FILE: loginFile } : {}),
    },
    now: () => new Date(now),
    authRecheckMs: 30_000,
    authStatus: opts.authStatus,
  });
  const plan = createClaudePlanProvider(() => core);
  setPlanTestOverrides({ providers: { claude: plan } });
  return { core, plan };
}

describe("a failure one call learnt does not latch the Claude plan shut", () => {
  it("not signed in (auth status still said signed in): blocked for the recheck window, then the next call runs again", async () => {
    wire({ authStatus: true });
    assert.equal(await ask(), "fake claude (default): hi");
    mode("signed-out");
    assert.equal((await failure(ask())).code, "not-signed-in");
    const runsAfterFailure = mac.runs().length;

    // Within the window the honest answer stands, and nothing is spent on it.
    now += 10_000;
    assert.equal((await failure(ask())).code, "not-signed-in");
    assert.equal(mac.runs().length, runsAfterFailure, "no -p run inside the window");

    // The user signs in again in their own Terminal; later, AI works without visiting Settings.
    mode("ready");
    now += 6 * 3600_000;
    assert.equal(await ask(), "fake claude (default): hi");
    assert.equal(await provider.aiConfigured(), true);
    assert.equal(mac.runs().length, runsAfterFailure + 1, "exactly one -p run: the user's own call");
  });

  it("an account error (billing) heals the same way once fixed on claude.ai", async () => {
    const { plan } = wire({ authStatus: true });
    mode("billing");
    const e = await failure(ask());
    assert.match(e.message, /claude\.ai/);
    const r = await plan.readiness();
    assert.equal(r.ready, false, "straight after, the account problem is reported");
    mode("ready");
    now += 31_000;
    assert.deepEqual(await plan.readiness(), { ready: true });
    assert.equal(await ask(), "fake claude (default): hi");
  });

  it("a revoked sign-in that is still broken keeps failing honestly (one probe per window, the real error each time)", async () => {
    wire({ authStatus: true });
    mode("signed-out");
    assert.equal((await failure(ask())).code, "not-signed-in");
    now += 31_000;
    assert.equal((await failure(ask())).code, "not-signed-in", "probed again and found still signed out");
    assert.equal(mac.runs().length, 2);
  });

  it("an older Claude Code without `auth status`: the learnt failure expires after the window", async () => {
    wire({ authStatus: false });
    mode("signed-out");
    assert.equal((await failure(ask())).code, "not-signed-in");
    now += 10_000;
    assert.equal((await failure(ask())).code, "not-signed-in");
    assert.equal(mac.runs().length, 1, "blocked inside the window");
    mode("ready");
    now += 25_000;
    assert.equal(await ask(), "fake claude (default): hi");
  });
});
