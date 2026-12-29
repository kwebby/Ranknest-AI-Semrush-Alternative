// The History window lists every site's saved runs, so each one says which site it was saved for: its
// icon and name, or General. The whole window runs (pageRunner) against a made-up server.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createElement } from "react";
import { Page, requested, type Fiber } from "@/components/aivis/__tests__/pageRunner";
import { HistoryModal } from "@/components/history/HistoryModal";

const at = new Date(Date.now() - 3_600_000).toISOString();
const run = (id: string, title: string, scope?: string) => ({
  id, tool: "keyword", query: title, title, subtitle: "12 keywords", engine: null, location: null, language: null, createdAt: at, ...(scope === undefined ? {} : { scope }),
});
const ITEMS = [
  run("a", "trail shoes for a", "client-a.test"),
  run("b", "trail shoes for b", "client-b.test/blog"),
  run("g", "trail shoes in general", ""),
  run("old", "trail shoes from before"),
];

describe("the History window", () => {
  const calls: string[] = [];
  const real = globalThis.fetch;
  before(() => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requested(1);
      try {
        await null;
        const url = String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        return url.startsWith("/api/history?tool=keyword") ? Response.json({ items: ITEMS, counts: {} }) : Response.json({ ok: true });
      } finally {
        requested(-1);
      }
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = real;
  });

  it("says which site each saved run is for", async () => {
    const page = new Page(createElement(HistoryModal, { tool: "keyword", open: true, onClose: () => {} }));
    await page.settle();
    const rows = page.all().filter((f) => f.type === "li");
    const said = (f: Fiber) => page.text(f).replace(/\s+/g, " ").trim();
    const icon = (f: Fiber) => page.all(f).find((x) => x.props["data-site-icon"] !== undefined || x.props.title === "client-a.test");
    // The runner joins text without spaces, so the name runs up to the next part of the line.
    assert.deepEqual(rows.map((r) => said(r).match(/For (.*?)12 keywords/)?.[1] ?? null), ["client-a.test", "client-b.test/blog", "General", null]);
    assert.ok(icon(rows[0]), "with its icon");
    assert.equal(page.all(rows[2]).some((f) => f.props["data-site-icon"] !== undefined), false, "General has no site, so no icon");
    // The rest of the row is as it was.
    assert.match(said(rows[0]), /trail shoes for a.*12 keywords.* ago$/);

    await page.press(page.button(/^Delete “trail shoes for b”/));
    assert.match(page.text(page.dialog()!), /saved [^.]* ago for client-b\.test\/blog\./);
    assert.match(page.name(page.button(/^Delete “trail shoes for a”/)), /for client-a\.test$/);
    assert.deepEqual(calls, ["GET /api/history?tool=keyword"], "asking deletes nothing");
    page.close();
  });
});
