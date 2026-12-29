// The ChatGPT plan's token store: refresh timing,
// single-flight refresh, a transient failure keeps a still-valid token, a permanent one signs out,
// memory-only without encryption, and a sign-out during a refresh is never undone by the refresh.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPlanError } from "../../types";
import type { FetchLike } from "../oauth";
import { TokenStore, needsRefresh, type PlanTokenBundle } from "../tokenStore";

const T0 = Date.parse("2026-09-26T12:00:00Z");
const HOUR = 3600_000;

function bundle(over: Partial<PlanTokenBundle> = {}): PlanTokenBundle {
  return {
    v: 1,
    accessToken: "at-1",
    refreshToken: "rt-1",
    idToken: null,
    expiresAt: new Date(T0 + 10 * 24 * HOUR).toISOString(),
    accountId: "acct",
    email: "a@b.c",
    planType: "plus",
    obtainedAt: new Date(T0).toISOString(),
    ...over,
  };
}

function harness(opts: { stored?: PlanTokenBundle | null; encrypt?: boolean; refresh?: FetchLike } = {}) {
  let secret: string | null = opts.stored ? JSON.stringify(opts.stored) : null;
  const clock = { now: T0 };
  const writes: (string | null)[] = [];
  let refreshCalls = 0;
  const store = new TokenStore({
    now: () => clock.now,
    secrets: {
      get: async () => secret,
      store: async (value) => {
        writes.push(value);
        if (opts.encrypt === false && value) return { stored: false };
        secret = value;
        return { stored: !!value };
      },
    },
    fetch: async (url, init) => {
      refreshCalls++;
      if (opts.refresh) return opts.refresh(url, init);
      await new Promise((r) => setTimeout(r, 5));
      return new Response(JSON.stringify({ access_token: `at-${refreshCalls + 1}`, expires_in: 3600 }), { status: 200 });
    },
  });
  return { store, clock, writes, refreshCalls: () => refreshCalls, secret: () => secret };
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

describe("when a refresh is due", () => {
  it("refreshes with 5 minutes or 20 % of the lifetime left, and after 8 days without an expiry", () => {
    const b = bundle({ expiresAt: new Date(T0 + HOUR).toISOString() });
    assert.equal(needsRefresh(b, T0 + 40 * 60_000), false);
    assert.equal(needsRefresh(b, T0 + 49 * 60_000), true); // 11 min left < 12 min (20 %)
    const long = bundle();
    assert.equal(needsRefresh(long, T0 + 7 * 24 * HOUR), false);
    assert.equal(needsRefresh(long, T0 + 8.5 * 24 * HOUR), true);
    const noExp = bundle({ expiresAt: null });
    assert.equal(needsRefresh(noExp, T0 + 7 * 24 * HOUR), false);
    assert.equal(needsRefresh(noExp, T0 + 9 * 24 * HOUR), true);
  });
});

describe("the token store", () => {
  it("refreshes once for concurrent callers and keeps the refresh token OpenAI did not rotate", async () => {
    const h = harness({ stored: bundle({ expiresAt: new Date(T0 + 60_000).toISOString() }) });
    const [a, b] = await Promise.all([h.store.fresh(), h.store.fresh()]);
    assert.equal(h.refreshCalls(), 1);
    assert.equal(a, b);
    assert.equal(a.accessToken, "at-2");
    assert.equal(a.refreshToken, "rt-1");
    assert.equal(JSON.parse(String(h.secret())).accessToken, "at-2");
  });

  it("keeps a still-valid token when the refresh fails for a moment; signs out when refused", async () => {
    const soon = bundle({ expiresAt: new Date(T0 + 60_000).toISOString() });
    const down = harness({ stored: soon, refresh: async () => new Response("busy", { status: 503 }) });
    assert.equal((await down.store.fresh()).accessToken, "at-1");
    const refused = harness({
      stored: soon,
      refresh: async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
    });
    const err = await caught(refused.store.fresh());
    assert.equal(isPlanError(err) && err.code, "signed-out-by-provider");
    assert.equal(await refused.store.get(), null);
    assert.equal(refused.secret(), null);
  });

  it("a sign-out during a refresh is not undone when the refresh returns", async () => {
    const h = harness({ stored: bundle({ expiresAt: new Date(T0 + 60_000).toISOString() }) });
    const pending = caught(h.store.fresh());
    await h.store.clear();
    const result = await pending;
    assert.equal(isPlanError(result) && result.code, "not-signed-in");
    assert.equal(await h.store.get(), null);
    assert.equal(h.secret(), null);
  });

  it("is memory-only when this computer cannot encrypt, and says so", async () => {
    const h = harness({ encrypt: false });
    await h.store.replace({ accessToken: "at-new", refreshToken: "rt-new", idToken: null, expiresIn: 3600 });
    assert.equal(h.store.memoryOnly, true);
    assert.equal(h.secret(), null);
    assert.equal((await h.store.fresh()).accessToken, "at-new");
  });

  it("without a sign-in, a call is not-signed-in", async () => {
    const err = await caught(harness().store.fresh());
    assert.equal(isPlanError(err) && err.code, "not-signed-in");
  });
});
