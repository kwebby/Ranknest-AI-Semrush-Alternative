// Reply drafts in <data>/local-review-drafts.json: saved, edited, marked replied, discarded, kept apart by business,
// written one at a time, and read safely from a damaged file.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { describe, it } from "node:test";
import "./setup";

const drafts = await import("../drafts");

describe("reply drafts", () => {
  it("lives in the data folder", () => {
    assert.ok(drafts.draftsFile().startsWith(process.env.SEOFY_DATA_DIR!));
    assert.ok(drafts.draftsFile().endsWith("local-review-drafts.json"));
  });

  it("saves the AI's draft, then the user's edit, and keeps who wrote it", async () => {
    const a = await drafts.saveDraft("biz-1", "123|r1", { text: "Thank you, Jordan!", model: "sample/trail-writer", edited: false });
    assert.equal(a?.model, "sample/trail-writer");
    const b = await drafts.saveDraft("biz-1", "123|r1", { text: "Thank you so much, Jordan!", edited: true });
    assert.deepEqual({ text: b?.text, model: b?.model, edited: b?.edited }, { text: "Thank you so much, Jordan!", model: "sample/trail-writer", edited: true });
    assert.equal((await drafts.draftsOf("biz-1"))["123|r1"].text, "Thank you so much, Jordan!");
  });

  it("marks a review replied and back, with or without a draft", async () => {
    const marked = await drafts.markReplied("biz-1", "123|r1", true);
    assert.ok(marked?.repliedAt);
    assert.equal(marked?.text, "Thank you so much, Jordan!");
    const bare = await drafts.markReplied("biz-1", "123|r2", true);
    assert.equal(bare?.text, "");
    assert.equal((await drafts.markReplied("biz-1", "123|r1", false))?.repliedAt, null);
  });

  it("keeps each business's drafts apart, and discards one or all", async () => {
    await drafts.saveDraft("biz-2", "999|x", { text: "Hi" });
    assert.deepEqual(Object.keys(await drafts.draftsOf("biz-2")), ["999|x"]);
    assert.ok(!("999|x" in (await drafts.draftsOf("biz-1"))));
    assert.equal(await drafts.deleteDraft("biz-1", "123|r2"), true);
    assert.ok(!("123|r2" in (await drafts.draftsOf("biz-1"))));
    assert.equal(await drafts.deleteDraftsOf("biz-2"), 1);
    assert.deepEqual(await drafts.draftsOf("biz-2"), {});
  });

  it("writes one change at a time, so many at once all land", async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => drafts.saveDraft("biz-3", `1|r${i}`, { text: `draft ${i}` })));
    assert.equal(Object.keys(await drafts.draftsOf("biz-3")).length, 25);
  });

  it("refuses a key that isn't one, and caps the text", async () => {
    assert.equal(await drafts.saveDraft("biz-4", "no key here", { text: "x" }), null);
    assert.equal((await drafts.saveDraft("biz-4", "1|r", { text: "y".repeat(9000) }))?.text.length, 4000);
  });

  it("reads a damaged file as empty, and the next save replaces it", async () => {
    await writeFile(drafts.draftsFile(), "{ not json");
    assert.deepEqual(await drafts.draftsOf("biz-1"), {});
    await drafts.saveDraft("biz-5", "1|r", { text: "fresh" });
    assert.deepEqual(Object.keys(JSON.parse(await readFile(drafts.draftsFile(), "utf8"))), ["biz-5"]);
  });

  it("drops entries that aren't drafts when reading", async () => {
    await writeFile(drafts.draftsFile(), JSON.stringify({ "biz-6": { "1|ok": { text: "fine" }, "1|bad": { text: 5 }, "not a key": { text: "x" } }, "biz-7": "nope" }));
    assert.deepEqual(Object.keys(await drafts.draftsOf("biz-6")), ["1|ok"]);
    assert.deepEqual(await drafts.draftsOf("biz-7"), {});
  });
});
