// brain_forget (lib/ai/tools/brain.ts) on a REAL PGlite Brain: it forgets ONE item of the chat's own
// Brain the way the Brain page's Forget does (DELETE /api/brain/node/[id]: held writes settled, then
// the node, its edges and its indexed text), only after the user approves a card that names it.
// An item of another Brain reads as not found; topic hubs, forgetting a whole Brain and pausing stay
// on the page; where no card can be shown nothing is forgotten; the call records nothing itself.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertWithinBudget, ctxFor, reporter } from "./harness";
import type { RunChoice } from "../../agent/protocol";
import type { ToolContext } from "../types";

const { runTool, BRAIN_TOOL_NAMES } = await import("../registry");
const { TOOL_META } = await import("../catalog");
const ui = await import("../../../../components/aichat/tools");
const { recordBrainEvent } = await import("../../../brain/ingest");
const { getBrainNode } = await import("../../../brain/graph");

const MINE = "forget-mine.example";
const THEIRS = "forget-theirs.example";

const note = (scope: string, key: string, label: string, topic?: string) =>
  recordBrainEvent({
    sourceKey: `note:${scope}:${key}`,
    kind: "note",
    scope,
    runKey: key,
    label,
    summary: `In the user's words: ${label}`,
    href: "/brain",
    meta: { source: "test" },
    entities: topic ? [{ kind: "term", label: topic, edge: "about" }] : [],
  });

type Card = Omit<RunChoice, "id" | "tool">;

function chat(scope: string, answer: (c: Card) => Record<string, string> | null = () => ({ decision: "approve" })) {
  const r = reporter(true);
  const shown: Card[] = [];
  const report = {
    ...r.report,
    async choose(c: Card) {
      shown.push(c);
      return answer(c);
    },
  };
  const ctx = (over: Partial<ToolContext> = {}): ToolContext => ctxFor({ siteUrl: `sc-domain:${scope}`, property: scope, scope, report, ...over });
  return { ctx, shown, log: r.log };
}

describe("brain_forget", () => {
  it("is a Brain tool: offered with memory on, out of the @ menu, free", () => {
    assert.ok(BRAIN_TOOL_NAMES.includes("brain_forget"));
    assert.equal(TOOL_META.brain_forget.group, "brain");
    assert.equal(TOOL_META.brain_forget.cost ?? "free", "free");
    assert.ok(!ui.TOOLS.some((t) => t.name === "brain_forget"));
    assert.match(TOOL_META.brain_forget.description, /approves a card/);
  });

  it("names the item on a card; closed forgets nothing; approved forgets it (and records nothing)", async () => {
    const id = (await note(MINE, "short-intros", "Prefers short intros", "intros"))!;
    assert.ok(id);
    const closed = chat(MINE, () => null);
    const kept = await runTool("brain_forget", { id: `[${id}]` }, closed.ctx());
    assert.equal(closed.shown.length, 1);
    const card = closed.shown[0];
    assert.equal(card.title, "Forget this from forget-mine.example's Brain?");
    assert.match(card.detail ?? "", /^Remembered note: “Prefers short intros”\. Future chats about this property stop seeing it, and it cannot be brought back\. The note is gone for good\.$/);
    assert.match(card.preview?.markdown ?? "", /In the user's words: Prefers short intros/);
    assert.equal(card.spend, undefined, "forgetting is not a spend");
    assert.deepEqual(card.fields.map((f) => f.key), ["decision"]);
    assert.match(kept.summary.headline, /^Not continued/);
    assert.ok(await getBrainNode(id, MINE), "still remembered");

    const yes = chat(MINE);
    const res = await runTool("brain_forget", { id }, yes.ctx());
    assertWithinBudget(res);
    assert.equal(res.summary.headline, "Forgot “Prefers short intros” (remembered note) from forget-mine.example's Brain");
    assert.match(res.summary.note ?? "", /Forgetting everything, or pausing what the Brain records, stays on the Brain page\./);
    assert.equal(res.raw, undefined, "the forget itself is not recorded");
    assert.equal(await getBrainNode(id, MINE), null, "gone");
    const twice = await runTool("brain_forget", { id }, yes.ctx());
    assert.match(twice.summary.headline, /^That is not in forget-mine\.example's Brain — nothing was forgotten$/);
  });

  it("an item of another Brain reads as not found and stays; a hub is refused; no card possible forgets nothing", async () => {
    const theirs = (await note(THEIRS, "their-note", "Their secret plan"))!;
    const c = chat(MINE);
    const res = await runTool("brain_forget", { id: theirs }, c.ctx());
    assert.match(res.summary.headline, /^That is not in forget-mine\.example's Brain — nothing was forgotten$/);
    assert.equal(c.shown.length, 0);
    assert.ok(await getBrainNode(theirs, THEIRS), "the other Brain's item stays");

    // The note's topic is a hub in MY Brain: refused, with no card.
    const mine = (await note(MINE, "geo-note", "Track GEO weekly", "geo tracking"))!;
    const node = (await getBrainNode(mine, MINE))!;
    const hub = node.neighbors.find((n) => n.kind === "term")!;
    assert.ok(hub, "the note links its topic");
    const refused = await runTool("brain_forget", { id: hub.id }, c.ctx());
    assert.match(refused.summary.headline, /^Not forgotten: Topic: “geo tracking” is a topic hub, linked to 1 item$/);
    assert.equal(c.shown.length, 0);
    assert.ok(await getBrainNode(hub.id, MINE));

    // A legacy stream with no cards: nothing is forgotten.
    const r = reporter(true);
    const none = await runTool("brain_forget", { id: mine }, ctxFor({ siteUrl: `sc-domain:${MINE}`, property: MINE, scope: MINE, report: r.report }));
    assert.match(none.summary.headline, /^Not run: .* this chat cannot ask for it\.$/);
    assert.ok(await getBrainNode(mine, MINE));

    const empty = await runTool("brain_forget", {}, c.ctx());
    assert.match(empty.summary.headline, /^Which Brain item should I forget\?/);
  });
});
