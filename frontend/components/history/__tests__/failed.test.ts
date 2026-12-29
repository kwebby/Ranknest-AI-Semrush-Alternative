// A delete in the History window that doesn't happen is never shown as done: the row stays, the question
// stays open and says it wasn't deleted, and Delete tries again. The same for "Empty bin". The whole window
// runs (pageRunner) against a made-up server that can fail in each way a delete can.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createElement } from "react";
import { Page, requested } from "@/components/aivis/__tests__/pageRunner";
import { HistoryModal } from "@/components/history/HistoryModal";

const at = new Date(Date.now() - 3_600_000).toISOString();
const run = (id: string) => ({ id, tool: "keyword", query: `run ${id}`, title: `run ${id}`, subtitle: null, createdAt: at, scope: "client-a.test" });

/** How the made-up server answers a delete: it works, or it doesn't and says "ok" anyway, or 500, or never answers. */
type Answer = "works" | "ok but kept" | "500" | "no answer";
let saved: ReturnType<typeof run>[] = [];
let answer: Answer = "works";
let listing: "works" | "500" = "works";
const calls: string[] = [];
const real = globalThis.fetch;

async function open() {
  const page = new Page(createElement(HistoryModal, { tool: "keyword", open: true, onClose: () => {} }));
  await page.settle();
  const rows = () => page.all().filter((f) => f.type === "li").map((f) => page.text(f).replace(/^\/\d+/, "").split("For")[0]);
  const question = () => {
    const d = page.dialog();
    return d ? page.text(d).replace(/\s+/g, " ") : null;
  };
  return { page, rows, question };
}

describe("a delete in the History window that doesn't happen", () => {
  beforeEach(() => {
    saved = [run("1"), run("2"), run("3")];
    answer = "works";
    listing = "works";
    calls.length = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requested(1);
      try {
        await null;
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url}`);
        if (method === "GET") return listing === "works" ? Response.json({ items: saved, counts: {} }) : Response.json({ error: "db_error" }, { status: 500 });
        if (answer === "no answer") throw new TypeError("Failed to fetch");
        if (answer === "500") return Response.json({ error: "db_error" }, { status: 500 });
        if (answer === "works") saved = url.startsWith("/api/history?") ? [] : saved.filter((r) => url !== `/api/history/${r.id}`);
        return Response.json(url.startsWith("/api/history?") ? { ok: true, removed: answer === "works" ? 3 : 0 } : { ok: true });
      } finally {
        requested(-1);
      }
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
  });

  for (const failure of ["ok but kept", "500", "no answer"] as const) {
    it(`BUG: keeps the row and says it wasn't deleted, and Delete tries again (${failure})`, async () => {
      const { page, rows, question } = await open();
      await page.press(page.button(/^Delete “run 2”/));
      answer = failure;
      await page.press(page.button("Delete", page.dialog()!));
      assert.deepEqual(rows(), ["run 1", "run 2", "run 3"], "the row is still there");
      assert.match(question() ?? "", /It wasn’t deleted\. Please try again\./, "the question stays open and says so");
      assert.doesNotMatch(page.text(), /No history yet/);

      answer = "works";
      await page.press(page.button("Delete", page.dialog()!));
      assert.deepEqual(rows(), ["run 1", "run 3"]);
      assert.equal(question(), null, "done, so the question closes");
      assert.equal(calls.filter((c) => c.startsWith("DELETE")).length, 2);
      page.close();
    });
  }

  it("BUG: Empty bin keeps every run and says the bin wasn't emptied, and trying again works", async () => {
    const { page, rows, question } = await open();
    await page.press(page.button(/Empty bin/));
    answer = "ok but kept";
    await page.press(page.button("Empty bin", page.dialog()!));
    assert.deepEqual(rows(), ["run 1", "run 2", "run 3"]);
    assert.match(question() ?? "", /The bin wasn’t emptied\. Please try again\./);
    answer = "works";
    await page.press(page.button("Empty bin", page.dialog()!));
    assert.deepEqual(rows(), []);
    assert.equal(question(), null);
    assert.match(page.text(), /No history yet/);
    page.close();
  });

  it("BUG: a list that can't be read afterwards keeps what was shown, and never says it was deleted", async () => {
    const { page, rows, question } = await open();
    await page.press(page.button(/^Delete “run 2”/));
    answer = "500";
    listing = "500";
    await page.press(page.button("Delete", page.dialog()!));
    assert.deepEqual(rows(), ["run 1", "run 2", "run 3"]);
    assert.match(question() ?? "", /It wasn’t deleted/);
    assert.doesNotMatch(page.text(), /No history yet/);
    page.close();
  });

  it("a delete that works closes the question, and asking about another run starts with no alert", async () => {
    const { page, rows, question } = await open();
    await page.press(page.button(/^Delete “run 1”/));
    answer = "500";
    await page.press(page.button("Delete", page.dialog()!));
    await page.press(page.button("Cancel", page.dialog()!));
    await page.press(page.button(/^Delete “run 3”/));
    assert.doesNotMatch(question() ?? "", /wasn’t deleted/);
    answer = "works";
    await page.press(page.button("Delete", page.dialog()!));
    assert.deepEqual(rows(), ["run 1", "run 2"]);
    assert.equal(question(), null);
    page.close();
  });
});
