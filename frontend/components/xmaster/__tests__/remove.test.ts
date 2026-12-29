// "Remove a post or person" in X Master → Settings: it asks first, says in words what went or why nothing did,
// and conversations that are only in this window lose it too. What the server does is in lib/x/__tests__/removal.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { elements, HANDLE, notFree, open, PROPERTY, refused, restore, words, type Answers } from "./harness";

const { RemoveFromX } = await import("../RemoveFromX");
const { SettingsPage } = await import("../SettingsPage");
const { ConfirmDialog } = await import("../ui");
const { cleanThreads, threads } = await import("../chatThreads");
const { scrubber } = await import("@/lib/x/scrub");

afterEach(restore);

const ID = "1840000000000000777";
const LINK = `https://x.com/trailhead/status/${ID}`;
const at = "2026-12-01T10:00:00.000Z";

const page = async (answers: Answers = {}) => {
  const p = await open(RemoveFromX, {}, { answers: { "GET /api/x/removed": () => ({ items: [] }), ...answers } });
  const type = async (value: string) => {
    (elements(p.result()).find((el) => el.type === "input")!.props!.onChange as (e: object) => void)({ target: { value } });
    await p.settle();
  };
  const pick = async (kind: string) => {
    (elements(p.result()).find((el) => el.props?.label === "What to remove")!.props!.onChange as (v: string) => void)(kind);
    await p.settle();
  };
  const said = () => words(p.result()).replace(/\s+/g, " ");
  return { ...p, type, pick, said };
};

describe("removing a post or person", () => {
  it("is in X Master's settings", async () => {
    const p = await open(SettingsPage, { handle: HANDLE });
    await p.press(/^Remove a post or person/);
    p.child(RemoveFromX);
    p.close();
  });

  it("asks first, and says what went", async () => {
    const p = await page({ "POST /api/x/removed": () => ({ ok: true, removed: ["1 indexed post", "2 ideas"], items: [{ kind: "post", ref: ID, userId: null, at }] }) });
    await p.press("Remove");
    assert.deepEqual(notFree(p.lines()).filter((l) => !l.endsWith("/api/x/removed")), [], "an empty box asks for nothing");
    await p.type(LINK);
    await p.press("Remove");
    assert.ok(!p.lines().includes("POST /api/x/removed"), "not before the yes");
    const dialog = p.child(ConfirmDialog) as unknown as { title: string; detail: unknown; onConfirm(): void };
    assert.equal(dialog.title, "Remove this post?");
    assert.match(words(dialog.detail), /can't be undone/);
    dialog.onConfirm();
    await p.settle(5);
    assert.deepEqual(p.asked.filter((a) => a.line.startsWith("POST")).map((a) => a.body), [{ kind: "post", what: LINK }]);
    assert.match(p.said(), /Removed: 1 indexed post, 2 ideas\. That post won't be read from X again\./);
    assert.match(p.said(), new RegExp(`Post ${ID}`));
    p.close();
  });

  it("when nothing here had it, it still won't be read from now on", async () => {
    const p = await page({ "POST /api/x/removed": () => ({ ok: true, removed: [], items: [{ kind: "person", ref: "trailhead", userId: "1002", at }] }) });
    await p.pick("person");
    await p.type("@trailhead");
    await p.press("Remove");
    (p.child(ConfirmDialog) as unknown as { onConfirm(): void }).onConfirm();
    await p.settle(5);
    assert.deepEqual(p.asked.filter((a) => a.line.startsWith("POST")).map((a) => a.body), [{ kind: "person", what: "@trailhead" }]);
    assert.match(p.said(), /Nothing kept here had that person\. That person won't be read from X from now on\./);
    p.close();
  });

  it("a refusal stays in the question, in the server's words, with what was typed", async () => {
    const p = await page({ "POST /api/x/removed": () => refused("RanknestAI is still writing or reading something, so nothing was removed.")(() => Response.json({})) });
    await p.type(ID);
    await p.press("Remove");
    (p.child(ConfirmDialog) as unknown as { onConfirm(): void }).onConfirm();
    await p.settle(5);
    assert.match(words((p.child(ConfirmDialog) as unknown as { children: unknown }).children), /nothing was removed/);
    assert.doesNotMatch(p.said(), /Removed:/);
    p.close();
  });

  it("one can be allowed again", async () => {
    const p = await page({ "GET /api/x/removed": () => ({ items: [{ kind: "person", ref: "trailhead", userId: "1002", at }] }), "DELETE /api/x/removed": () => ({ ok: true, items: [] }) });
    assert.match(p.said(), /Not read from X any more.*@trailhead/);
    await p.press("Allow again");
    assert.deepEqual(p.asked.filter((a) => a.line.startsWith("DELETE")).map((a) => a.body), [{ kind: "person", ref: "trailhead" }]);
    assert.match(p.said(), /@trailhead can be read from X again\./);
    p.close();
  });

  it("a list that can't be read says so, rather than being empty", async () => {
    const p = await page({ "GET /api/x/removed": () => refused()(() => Response.json({})) });
    assert.match(p.said(), /This list couldn't be read/);
    p.close();
  });

  it("a conversation that's only in this window loses it too, and the user's own words stay", async () => {
    const p = await page();
    threads.put({ id: "t1", property: PROPERTY, messages: [{ role: "user", content: "What does @trailhead say?" }, { role: "assistant", content: `As @trailhead wrote (${LINK}).` }], savedAt: null, unsaved: true, changedAt: 1 } as never);
    cleanThreads(scrubber({ ids: new Set([ID]), handles: new Set(["trailhead"]), userIds: new Set(), texts: [] }).clean);
    assert.deepEqual(threads.get("t1")!.messages.map((m) => m.content), ["What does @trailhead say?", "As (removed) wrote ((removed))."]);
    p.close();
  });
});
