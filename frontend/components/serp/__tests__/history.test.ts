// The History windows, which seven tools share: opening a saved run never runs it again, and nothing is
// deleted until its question is answered. Tools that draw their own reports get the saved run handed back.
import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, describe, it } from "node:test";
import type { HistoryTool } from "@/lib/history/types";
import { HistoryModal, open, windowKey, type Page } from "./page";

const pages: Page[] = [];
afterEach(() => {
  for (const p of pages.splice(0)) p.close();
});

async function drawer(tool: HistoryTool = "keyword", opts?: Parameters<typeof open>[2]) {
  const did = { closed: 0, handed: [] as string[] };
  const View = () =>
    createElement(HistoryModal, { tool, open: true, onClose: () => void (did.closed += 1), onOpenReport: (record) => void did.handed.push(record.id) });
  const p = await open(View, "", opts);
  pages.push(p);
  const requests = () => p.requests.filter((r) => r.path.startsWith("/api/history")).map((r) => `${r.method} ${r.path}${r.query.size ? `?${r.query}` : ""}`);
  const escape = async () => {
    windowKey("Escape");
    await p.settle();
  };
  return { p, did, requests, escape };
}

const LIST = "GET /api/history?tool=keyword";

describe("History", () => {
  it("lists a tool's saved runs, and opens one without running it again", async () => {
    const { p, requests, did } = await drawer();
    assert.deepEqual(requests(), [LIST]);
    await p.click(/^\/1\s*tents/);
    assert.deepEqual(requests(), [LIST, "GET /api/history/run-1"]);
    assert.deepEqual(p.paid(), [], "nothing is bought");
    assert.ok(p.tree.root.text.includes("“tents”"), "the saved run shows");
    assert.deepEqual(did.handed, [], "over the drawer, since it isn't a tool that draws its own");
  });

  // A Record, so a tool added to the list needs its name here too, or this doesn't compile.
  const NAMES: Record<HistoryTool, string> = {
    keyword: "Keyword Research",
    serp: "SERP Analyzer",
    backlinks: "Backlink Analyzer",
    domain: "Competitor Analysis",
    audit: "Site Audit",
    aivis: "AI Visibility",
    brandperf: "Brand Performance",
    promptresearch: "Prompt Research",
    airesponses: "AI Responses",
    llms: "llms.txt",
    chat: "AI Chat",
  };
  it("names every tool, llms.txt included", async () => {
    for (const [tool, name] of Object.entries(NAMES) as [HistoryTool, string][]) {
      const { p } = await drawer(tool);
      assert.ok(p.find("h3").some((h) => h.text.trim() === `${name} history`), `${tool}: ${p.find("h3").map((h) => h.text).join(" | ")}`);
      p.close();
    }
  });

  for (const tool of ["backlinks", "domain", "promptresearch", "airesponses"] as const) {
    it(`hands a saved ${tool} run back to its page`, async () => {
      const { p, did } = await drawer(tool, { replace: (r) => (r.path === "/api/history/run-1" ? { id: "run-1", tool, query: "x", createdAt: "", data: {} } : undefined) });
      await p.click(/^\/1\s*tents/);
      assert.deepEqual([did.handed, did.closed], [["run-1"], 1]);
      assert.deepEqual(p.paid(), []);
    });
  }

  it("asks before deleting a run, and deletes nothing on Cancel or Escape", async () => {
    const { p, did, requests, escape } = await drawer();
    const ask = () => p.click(/^Delete “boots”/);
    await ask();
    assert.match(p.tree.root.text, /Delete “boots”\?.*This can’t be undone, and running it again may cost money\./);
    await p.click("Cancel");
    await ask();
    await escape();
    assert.equal(p.find("button", "Cancel").length, 0, "Escape cancels the question");
    assert.equal(did.closed, 0, "and only the question");
    assert.deepEqual(requests(), [LIST]);
    await ask();
    await p.click("Delete");
    assert.deepEqual(requests(), [LIST, "DELETE /api/history/run-2", LIST], "one run goes, and the list is read again");
  });

  it("asks before emptying the bin, which only empties this tool's", async () => {
    const { p, requests } = await drawer();
    await p.click("Empty bin");
    assert.match(p.tree.root.text, /Empty the Keyword Research bin\?.*all 2 saved runs/);
    assert.deepEqual(requests(), [LIST]);
    const [, confirm] = p.find("button", "Empty bin");
    await p.press(confirm);
    assert.deepEqual(requests(), [LIST, "DELETE /api/history?tool=keyword", LIST]);
  });

  it("Escape closes the saved run first, and then the drawer", async () => {
    const { p, did, escape } = await drawer();
    await p.click(/^\/1\s*tents/);
    await escape();
    assert.equal(did.closed, 0);
    assert.ok(!p.tree.root.text.includes("“tents”"));
    await escape();
    assert.equal(did.closed, 1);
  });
});
