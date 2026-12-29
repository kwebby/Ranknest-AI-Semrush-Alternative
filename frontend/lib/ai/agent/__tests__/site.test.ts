// The one site a chat is about (../context.ts). Its tools, approval cards, schedules, knowledge base,
// Brand Voice, Brain and label all come from it. It used to become the account's first connected site
// when the one asked for wasn't there, while the Brain stayed with the one asked for, so an approval
// card could spend for a site nobody picked.
//
// Names: "refuses | …" must FAIL with the old code, and "keeps | …" must pass with it too.
// lib/gsc/__tests__/routes/proof.test.ts checks both, and that each "checks | …" catches something.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { chatgpt, pg, probe, readSseBody, request, setScript } from "./setup";
import type { ChatConversation } from "@/lib/ai/chat";

const runs = await import("../runs");
const { resolveRunContext } = await import("../context");
const { loadConversation, saveConversation, conversationSaved } = await import("../conversation");
const { PROPERTY_LIST_CACHE_KEY, clearTokens, readTokens, saveSites, signInId, writeTokens } = await import("@/lib/gsc/store");
/** A saved site list for the sign-in there is now (it's kept with its sign-in: lib/gsc/store). */
const saveForThisSignIn = async (sites: { siteUrl: string; permissionLevel: string }[]) => saveSites(sites, signInId((await readTokens())!));
const runsRoute = await import("../../../../app/api/ai/runs/route");
const chatRoute = await import("../../../../app/api/ai/chat/route");

const FIRST = "sc-domain:first.example";
const MINE = "sc-domain:mine.example";
/** The same website as MINE, so the same Brain, but another property. */
const MINE_WWW = "https://www.mine.example/";
const GONE = "sc-domain:gone.example";

const holder = globalThis as unknown as Record<string, unknown>;
const connect = (...sites: string[]) => {
  holder[PROPERTY_LIST_CACHE_KEY] = {
    at: Date.now() + 3_600_000,
    result: { properties: sites.map((siteUrl) => ({ siteUrl, displayName: siteUrl === MINE_WWW ? "www.mine.example" : siteUrl.replace("sc-domain:", "") })), connected: true },
  };
};
/** As when Google's sign-in has ended and can't be renewed. */
const cantCheck = () => {
  holder[PROPERTY_LIST_CACHE_KEY] = {
    at: Date.now() + 3_600_000,
    get result() {
      throw new Error("Token refresh failed: 400 secret-from-google");
    },
  };
};
type Input = Parameters<typeof resolveRunContext>[0];
const choose = (input: Partial<Input>) => resolveRunContext({ property: null, pinnedScope: null, ...input });
const about = async (input: Partial<Input>) => {
  const { siteUrl, propertyLabel, scope } = await choose(input);
  return [siteUrl, propertyLabel, scope];
};
const refusal = (code: string, status: number, message: RegExp) => (err: unknown) => {
  const e = err as { name: string; code: string; status: number; message: string };
  assert.deepEqual([e.name, e.code, e.status], ["ChatSiteRefused", code, status]);
  assert.match(e.message, message);
  assert.doesNotMatch(e.message, /secret|Token refresh/);
  return true;
};

// In one group: this process runs every test file here, and hooks outside a group would run for them all.
describe("the one site a chat is about", () => {
  beforeEach(() => connect(FIRST, MINE, MINE_WWW));
  after(() => {
    holder[PROPERTY_LIST_CACHE_KEY] = null;
  });

  describe("a new chat's site", () => {
    it("keeps | chat | the site it names, for its tools, label and Brain", async () => {
      assert.deepEqual(await about({ property: MINE }), [MINE, "mine.example", "mine.example"]);
      assert.deepEqual(await about({ property: MINE, selectedProperty: FIRST }), [MINE, "mine.example", "mine.example"]);
    });
    it("keeps | chat | the site selected in the picker when it names none", async () => {
      assert.deepEqual(await about({ selectedProperty: MINE }), [MINE, "mine.example", "mine.example"]);
    });
    for (const unknown of [GONE, "SC-DOMAIN:MINE.EXAMPLE", "https://www.mine.example"]) {
      it(`refuses | chat | ${unknown}, which the account doesn't have`, async () => {
        await assert.rejects(choose({ property: unknown }), refusal("unknown_property", 404, /^\S+ isn't connected, so nothing was started\. Pick another site at the top left, or connect it under Properties\.$/));
      });
    }
    it("refuses | chat | to pick a site when none is named or selected", async () => {
      assert.deepEqual(await about({}), [null, null, ""]);
    });
    it("refuses | chat | to pick a site when the one selected isn't the account's", async () => {
      assert.deepEqual(await about({ selectedProperty: GONE }), [null, null, ""]);
    });
    for (const [what, input] of [["named", { property: MINE }], ["selected", { selectedProperty: MINE }]] as const) {
      it(`checks | chat | a new chat stops when its ${what} site can't be checked`, async () => {
        cantCheck();
        await assert.rejects(choose(input), refusal("sites_unavailable", 503, /couldn't check which sites your Google account has, so nothing was started/));
      });
    }
    it("checks | chat | the label comes from the account, never from the request", async () => {
      assert.deepEqual(await about({ property: MINE, propertyLabel: "first.example" }), [MINE, "mine.example", "mine.example"]);
      assert.deepEqual(await about({ propertyLabel: "first.example" }), [null, null, ""]);
    });
  });

  describe("a saved chat's site", () => {
    it("keeps | chat | its own site, whatever the picker shows", async () => {
      connect(FIRST, MINE);
      assert.deepEqual(await about({ pinnedScope: "mine.example", property: FIRST }), [MINE, "mine.example", "mine.example"]);
      assert.deepEqual(await about({ pinnedScope: "mine.example", property: GONE }), [MINE, "mine.example", "mine.example"]);
    });
    it("keeps | chat | the picker's property when it's the same website", async () => {
      assert.deepEqual((await about({ pinnedScope: "mine.example", property: MINE_WWW }))[0], MINE_WWW);
      assert.deepEqual((await about({ pinnedScope: "mine.example", property: MINE }))[0], MINE);
    });
    it("checks | chat | of one website's properties, the one it was saved under", async () => {
      assert.deepEqual(await about({ pinnedScope: "mine.example", property: FIRST, pinnedProperty: "www.mine.example" }), [MINE_WWW, "www.mine.example", "mine.example"]);
    });
    for (const [what, property] of [["itself", GONE], ["another property of its website", "https://gone.example/"], ["another site", MINE], ["nothing", null]] as const) {
      it(`refuses | chat | a saved chat whose site isn't connected any more, when the picker shows ${what}`, async () => {
        await assert.rejects(
          choose({ pinnedScope: "gone.example", pinnedProperty: "gone.example", property, selectedProperty: FIRST }),
          refusal("unknown_property", 404, /^This chat is about gone\.example, which isn't connected any more, so nothing was started\. Connect it again under Properties, or start a new chat\.$/),
        );
      });
    }
    it("checks | chat | a saved chat stops when its site can't be checked", async () => {
      cantCheck();
      await assert.rejects(choose({ pinnedScope: "mine.example", property: MINE }), refusal("sites_unavailable", 503, /nothing was started/));
    });
  });

  describe("a chat with no site", () => {
    it("keeps | chat | a General chat without one, whatever the picker shows", async () => {
      for (const property of [null, MINE, GONE]) {
        const ctx = await choose({ pinnedScope: "", property, selectedProperty: MINE });
        assert.deepEqual([ctx.siteUrl, ctx.scope], [null, ""]);
      }
    });
    it("keeps | chat | an X Master chat about its profile", async () => {
      assert.deepEqual(await choose({ kbProperty: "x:@Someone", propertyLabel: "Someone", selectedProperty: MINE }), {
        siteUrl: null,
        propertyLabel: "Someone",
        scope: "x:@someone",
        xChat: true,
        kbNamespace: "x:@Someone",
      });
      const saved = await choose({ pinnedScope: "x:@someone", property: MINE });
      assert.deepEqual([saved.siteUrl, saved.scope], [null, "x:@someone"]);
    });
    it("keeps | chat | working with no site when the account's sites can't be read", async () => {
      cantCheck();
      assert.equal((await choose({ pinnedScope: "", property: MINE })).siteUrl, null);
      assert.equal((await choose({ kbProperty: "x:@someone" })).siteUrl, null);
    });
  });

  describe("a second subject in the same message", () => {
    for (const [what, input] of [
      ["another site's knowledge base", { property: MINE, kbProperty: FIRST }],
      ["another Brain", { property: MINE, kbProperty: "brain:first.example" }],
      ["an X profile", { property: MINE, kbProperty: "x:@someone" }],
      ["a Brain in a General chat", { pinnedScope: "", kbProperty: "brain" }],
      ["another site's, in a saved chat", { pinnedScope: "mine.example", property: MINE, kbProperty: FIRST }],
    ] as const) {
      it(`refuses | chat | ${what}`, async () => {
        await assert.rejects(choose(input), refusal("site_mismatch", 400, /nothing was started/));
      });
    }
    it("refuses | chat | a knowledge base of its own that isn't one of the account's sites", async () => {
      await assert.rejects(choose({ kbProperty: GONE }), refusal("unknown_property", 404, /isn't connected/));
    });
  });

  /* ───────────────────────────── before anything starts ───────────────────────────── */

  const post = (json: unknown, headers?: Record<string, string>) => runsRoute.POST(request("POST", "/api/ai/runs", { json, headers }));
  /** A turn that would ask to spend, if it ever started. */
  const PAID_TURN = { rounds: [{ tools: [{ name: "paid_echo", args: { text: "x" } }] }, { text: "Done." }] };

  /** Runs `go`, and checks that no run, model call, tool or saved message came of it. */
  async function nothingStarts(conversationId: string, go: () => Promise<void>) {
    setScript(PAID_TURN);
    const before = { calls: chatgpt.calls.length, tools: probe.calls.length, saved: JSON.stringify(await loadConversation(conversationId)) };
    await go();
    assert.equal(chatgpt.calls.length, before.calls, "no model call, so no tool and no card");
    assert.equal(probe.calls.length, before.tools);
    assert.deepEqual(await runs.listRuns({ active: false, conversationId }), [], "no run");
    assert.equal(JSON.stringify(await loadConversation(conversationId)), before.saved, "nothing saved");
  }
  let n = 0;
  async function savedChat(scope: string): Promise<string> {
    const at = new Date().toISOString();
    const id = `site-test-${++n}`;
    const conversation: ChatConversation = { id, title: "Saved", property: scope, createdAt: at, updatedAt: at, messages: [{ id: "u1", role: "user", content: "hi", createdAt: at }] };
    await saveConversation(conversation, scope);
    await conversationSaved(id);
    assert.equal((await loadConversation(id))?.scope, scope);
    return id;
  }

  describe("a refused chat", () => {
    it("refuses | chat | POST /api/ai/runs: an unknown site, before anything starts", async () => {
      assert.ok(await pg());
      const conversationId = `site-test-${++n}`;
      await nothingStarts(conversationId, async () => {
        const res = await post({ surface: "chat", conversationId, property: GONE, propertyLabel: "gone.example", message: { content: "Audit my site" } });
        assert.equal(res.status, 404);
        assert.deepEqual(await res.json(), {
          error: "unknown_property",
          message: "gone.example isn't connected, so nothing was started. Pick another site at the top left, or connect it under Properties.",
        });
      });
      // The conversation isn't left reserved: with a site the account has, it starts.
      setScript({ rounds: [{ text: "Hello." }] });
      const ok = await post({ surface: "chat", conversationId, property: MINE, useMemory: false, message: { content: "Hello there" } });
      assert.equal(ok.status, 200);
      await runs.getLiveRun(((await ok.json()) as { runId: string }).runId)?.finished;
    });

    it("refuses | chat | POST /api/ai/runs: a saved chat whose site has gone, and keeps its messages", async () => {
      const conversationId = await savedChat("gone.example");
      await nothingStarts(conversationId, async () => {
        const res = await post({ surface: "dock", conversationId, property: MINE, message: { content: "And now?" } });
        assert.equal(res.status, 404);
        assert.equal(((await res.json()) as { error: string }).error, "unknown_property");
      });
    });

    it("checks | chat | POST /api/ai/runs: a 503 with no details when the sites can't be checked", async () => {
      const conversationId = `site-test-${++n}`;
      await nothingStarts(conversationId, async () => {
        cantCheck();
        const res = await post({ surface: "chat", conversationId, property: MINE, message: { content: "Audit my site" } });
        const text = await res.text();
        assert.equal(res.status, 503, text);
        assert.equal((JSON.parse(text) as { error: string }).error, "sites_unavailable");
        assert.doesNotMatch(text, /secret|Token refresh/);
        connect(FIRST, MINE);
      });
    });

    it("refuses | chat | the older POST /api/ai/chat says why, before anything starts", async () => {
      const conversationId = `site-test-${++n}`;
      await nothingStarts(conversationId, async () => {
        const res = await chatRoute.POST(request("POST", "/api/ai/chat", { json: { conversationId, property: GONE, messages: [{ role: "user", content: "Audit my site" }], interactive: true } }));
        const events = (await readSseBody(res)).map((f) => f.data as { type: string; message?: string });
        assert.deepEqual(events.map((e) => e.type), ["error"]);
        assert.match(events[0].message!, /^gone\.example isn't connected, so nothing was started\./);
      });
    });

    it("checks | chat | POST /api/ai/runs: any other error keeps its details to itself", async () => {
      const conversationId = `site-test-${++n}`;
      const capabilities = Object.getOwnPropertyDescriptor(chatgpt, "capabilities");
      Object.defineProperty(chatgpt, "capabilities", {
        configurable: true,
        get() {
          throw Object.assign(new Error("secret-internal-detail"), { code: "secret-code", status: 404 });
        },
      });
      try {
        const res = await post({ surface: "chat", conversationId, property: MINE, model: { provider: "chatgpt", model: "m" }, message: { content: "Audit my site" } });
        const text = await res.text();
        assert.equal(res.status, 500, text);
        assert.deepEqual(JSON.parse(text), { error: "start_failed", message: "AI chat couldn't start working on that. Try again." });
      } finally {
        if (capabilities) Object.defineProperty(chatgpt, "capabilities", capabilities);
        else delete (chatgpt as unknown as Record<string, unknown>).capabilities;
      }
    });
  });

  // Everything here is real but Google, and the model is a local one. The access token has expired, so
  // each turn has to renew it first. That used to stop every chat about a site when Google couldn't be
  // reached.
  describe("offline, with an access token that has expired", () => {
    const env = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
    const realFetch = globalThis.fetch;
    const realError = console.error;
    let renewal: () => Response;
    const offline = () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    };
    before(() => {
      process.env.GOOGLE_CLIENT_ID = "test-client";
      process.env.GOOGLE_CLIENT_SECRET = "test-secret";
      console.error = () => {};
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith("https://oauth2.googleapis.com/token")) return renewal();
        if (url.includes("googleapis.com")) return offline();
        return realFetch(input, init);
      }) as typeof fetch;
    });
    beforeEach(async () => {
      renewal = offline;
      await clearTokens();
      await writeTokens({ access_token: "expired", refresh_token: "r", expiry: 0, email: "a@example.com" });
      await saveForThisSignIn([FIRST, MINE].map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" })));
      holder[PROPERTY_LIST_CACHE_KEY] = null;
    });
    after(async () => {
      globalThis.fetch = realFetch;
      console.error = realError;
      for (const [key, value] of [["GOOGLE_CLIENT_ID", env.id], ["GOOGLE_CLIENT_SECRET", env.secret]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await clearTokens();
    });

    it("checks | chat | offline, a new chat about a connected site runs from start to finish", async () => {
      setScript({ rounds: [{ tools: [{ name: "echo", args: { text: "offline" } }] }, { text: "Done." }] });
      const res = await post({ surface: "chat", property: MINE, useMemory: false, message: { content: "Which site is this about?" } });
      assert.equal(res.status, 200, await res.clone().text());
      const { runId, conversationId } = (await res.json()) as { runId: string; conversationId: string };
      await runs.getLiveRun(runId)!.finished;
      const ctx = probe.calls.find((c) => c.ctx.runId === runId)!.ctx;
      assert.deepEqual([ctx.siteUrl, ctx.property, ctx.scope], [MINE, "mine.example", "mine.example"]);
      await conversationSaved(conversationId);
      assert.equal((await loadConversation(conversationId))!.scope, "mine.example");
    });
    it("checks | chat | offline, a saved chat and one with a selected site keep their own", async () => {
      assert.deepEqual(await about({ pinnedScope: "mine.example", property: FIRST }), [MINE, "mine.example", "mine.example"]);
      assert.deepEqual(await about({ selectedProperty: MINE }), [MINE, "mine.example", "mine.example"]);
    });
    it("checks | chat | offline, a site that isn't one of theirs is still refused as unknown", async () => {
      const conversationId = `site-test-${++n}`;
      await nothingStarts(conversationId, async () => {
        const res = await post({ surface: "chat", conversationId, property: GONE, message: { content: "Audit my site" } });
        assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [404, "unknown_property"]);
      });
      await assert.rejects(choose({ pinnedScope: "gone.example", property: MINE }), refusal("unknown_property", 404, /isn't connected any more/));
    });
    it("checks | chat | offline with no saved list, it can't be checked, and is never called unknown", async () => {
      await saveForThisSignIn([]);
      for (const input of [{ property: MINE }, { selectedProperty: MINE }, { pinnedScope: "mine.example" }]) {
        await assert.rejects(choose(input), refusal("sites_unavailable", 503, /nothing was started/));
      }
    });
    it("checks | chat | a sign-in that has ended can't be checked, even with a saved list", async () => {
      renewal = () => Response.json({ error: "invalid_grant", error_description: "secret" }, { status: 400 });
      const conversationId = `site-test-${++n}`;
      await nothingStarts(conversationId, async () => {
        const res = await post({ surface: "chat", conversationId, property: MINE, message: { content: "Audit my site" } });
        const text = await res.text();
        assert.deepEqual([res.status, (JSON.parse(text) as { error: string }).error], [503, "sites_unavailable"]);
        assert.doesNotMatch(text, /invalid_grant|secret/);
      });
    });
  });

  describe("a chat that starts", () => {
    it("keeps | chat | one site for its tools, label, Brain and saved conversation", async () => {
      setScript({ rounds: [{ tools: [{ name: "echo", args: { text: "which site" } }] }, { text: "Done." }] });
      const res = await post({ surface: "chat", property: MINE, useMemory: false, message: { content: "Which site is this about?" } });
      const { runId, conversationId } = (await res.json()) as { runId: string; conversationId: string };
      await runs.getLiveRun(runId)!.finished;
      const ctx = probe.calls.find((c) => c.ctx.runId === runId)!.ctx;
      assert.deepEqual([ctx.siteUrl, ctx.property, ctx.scope, ctx.kbNamespace ?? null], [MINE, "mine.example", "mine.example", null]);
      await conversationSaved(conversationId);
      const saved = (await loadConversation(conversationId))!;
      assert.deepEqual([saved.scope, saved.conversation.property], ["mine.example", "mine.example"]);
    });
  });
});
