// Clear on a brand voice removes everything saved for that property, and it used to do it without
// asking. Run through hookRunner with a stubbed /api/brand, pressing the page's real buttons:
//  - pressing Clear only asks, and Cancel (first, and focused) sends nothing
//  - the question names the property, and lists everything the delete removes, counting the user's own words
//  - confirming sends one DELETE, for that property
//  - the server refuses a property the account doesn't have. It used to answer for, and clear, the
//    FIRST property instead. With either server, a page opened for such a property shows none of the
//    other property's brand voice and has no Clear, and one that stops being connected while the
//    question is open clears nothing. If that happens right after the page checks, the server refuses.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { whatClearRemoves } from "../util";
import { BRAIN, MINE, button, buttons, elements, open, press, says, words } from "./page";

const FIRST = "https://first.example/";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Server = "refuses" | "uses the first property";
const SERVERS: Server[] = ["refuses", "uses the first property"];

/** /api/brand. For a property it doesn't know, it refuses, or does what it used to. Records every request. */
function stubBrand(known: Set<string>, server: Server = "refuses"): string[] {
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://app.test");
    const method = init?.method ?? "GET";
    const asked = url.searchParams.get("property") ?? "";
    const answered = known.has(asked) ? asked : FIRST;
    sent.push(`${method} ${url.pathname} ${asked}`);
    if (!known.has(asked) && server === "refuses") return Response.json({ error: "unknown_property" }, { status: 404 });
    if (method === "DELETE") return Response.json({ ok: true, property: answered });
    return Response.json({ property: answered, brain: { ...BRAIN, property: answered, name: answered === MINE ? BRAIN.name : "Another brand" } });
  }) as typeof fetch;
  return sent;
}

const clearButton = (page: ReactNode) => button(page, "Clear");
const dialog = (page: ReactNode) => elements(page).find((e) => e.type === ConfirmDialog);
const deletes = (sent: string[]) => sent.filter((s) => s.startsWith("DELETE"));

describe("Clear on a brand voice", () => {
  it("only asks when it's pressed", async () => {
    const sent = stubBrand(new Set([MINE]));
    const h = open();
    await h.settle();
    assert.equal(dialog(h.result), undefined, "no question before it's pressed");
    press(clearButton(h.result), "onClick");
    await h.settle();
    assert.ok(dialog(h.result), "it asks");
    assert.deepEqual(deletes(sent), [], "and sends nothing yet");
    h.unmount();
  });

  it("sends nothing when it's cancelled, and asks again the next time", async () => {
    const sent = stubBrand(new Set([MINE]));
    const h = open();
    await h.settle();
    for (let i = 0; i < 2; i++) {
      press(clearButton(h.result), "onClick");
      await h.settle();
      press(dialog(h.result), "onCancel");
      await h.settle();
      assert.equal(dialog(h.result), undefined);
    }
    assert.deepEqual(deletes(sent), []);
    h.unmount();
  });

  it("puts Cancel first, and names the property and everything that goes", async () => {
    stubBrand(new Set([MINE]));
    const h = open();
    await h.settle();
    press(clearButton(h.result), "onClick");
    await h.settle();
    const html = renderToStaticMarkup(dialog(h.result)!);
    assert.match(html, /role="alertdialog"/);
    const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => words(m[1]));
    assert.deepEqual(buttons, ["Cancel", "Clear"]);
    const text = words(html);
    assert.ok(text.startsWith("Clear the brand voice of example.com? This permanently removes:"), text);
    for (const item of whatClearRemoves(BRAIN)) assert.ok(text.includes(item), item);
    assert.ok(text.includes("This can't be undone."), text);
    // The exact property, as a domain and its https:// address can each have their own.
    assert.ok(text.replace(` ${MINE} .`, ` ${MINE}.`).includes(`Property: ${MINE}. Other properties’ brand voices stay as they are.`), text);
    h.unmount();
  });

  it("sends exactly one DELETE, for this property, when it's confirmed", async () => {
    const sent = stubBrand(new Set([MINE]));
    const h = open();
    await h.settle();
    press(clearButton(h.result), "onClick");
    await h.settle();
    press(dialog(h.result), "onConfirm");
    await h.settle();
    assert.deepEqual(deletes(sent), [`DELETE /api/brand ${MINE}`]);
    assert.equal(dialog(h.result), undefined, "and closes the question");
    h.unmount();
  });

  for (const server of SERVERS) it(`never shows, or offers to clear, another property's brand voice, when the server ${server}`, async () => {
    const sent = stubBrand(new Set(), server);
    const h = open("sc-domain:gone.example");
    await h.settle();
    assert.equal(clearButton(h.result), undefined, "no Clear");
    assert.deepEqual(buttons(h.result), ["All brand voices"], "and nothing else that could change it");
    const text = says(h.result);
    assert.ok(!text.includes("Another brand"), text);
    assert.ok(text.includes("gone.example isn't connected any more"), text);
    assert.deepEqual(sent, ["GET /api/brand sc-domain:gone.example"]);
    h.unmount();
  });

  for (const server of SERVERS) it(`clears nothing when the property stops being connected while it asks, when the server ${server}`, async () => {
    const known = new Set([MINE]);
    const sent = stubBrand(known, server);
    const h = open();
    await h.settle();
    press(clearButton(h.result), "onClick");
    await h.settle();
    known.delete(MINE);
    press(dialog(h.result), "onConfirm");
    await h.settle();
    assert.deepEqual(deletes(sent), [], "with the old server, a DELETE now would clear another property's brand voice");
    const text = words(renderToStaticMarkup(dialog(h.result)!));
    assert.ok(text.includes("example.com isn't connected any more, so nothing was cleared."), text);
    h.unmount();
  });

  it("says so when the property stops being connected between the check and the delete", async () => {
    const known = new Set([MINE]);
    const sent = stubBrand(known);
    const h = open();
    await h.settle();
    press(clearButton(h.result), "onClick");
    await h.settle();
    const server = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") known.delete(MINE);
      return server(input, init);
    }) as typeof fetch;
    press(dialog(h.result), "onConfirm");
    await h.settle();
    assert.deepEqual(deletes(sent), [`DELETE /api/brand ${MINE}`], "only this property was named, so the server refuses");
    const text = words(renderToStaticMarkup(dialog(h.result)!));
    assert.ok(text.includes("example.com isn't connected any more, so nothing was cleared."), text);
    h.unmount();
  });

  it("clears nothing, and says so, when the app can't check", async () => {
    stubBrand(new Set([MINE]));
    const h = open();
    await h.settle();
    press(clearButton(h.result), "onClick");
    await h.settle();
    const sent: string[] = [];
    globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
      sent.push(init?.method ?? "GET");
      throw new Error("offline");
    }) as typeof fetch;
    press(dialog(h.result), "onConfirm");
    await h.settle();
    assert.deepEqual(sent, ["GET"]);
    assert.ok(words(renderToStaticMarkup(dialog(h.result)!)).includes("That didn't work. Try again."));
    h.unmount();
  });
});

describe("whatClearRemoves", () => {
  // Clear's list covers every column the delete removes: the columns are read from the table's
  // definition (lib/db/pg.ts).
  it("covers every column the delete removes (a new column has to be added here, and to the list)", async () => {
    const { readFileSync } = await import("node:fs");
    const pgSource = readFileSync(new URL("../../../lib/db/pg.ts", import.meta.url), "utf8");
    const table = /CREATE TABLE IF NOT EXISTS brand_brains \(([\s\S]*?)\n\s*\);/.exec(pgSource)?.[1] ?? "";
    const added = [...pgSource.matchAll(/ALTER TABLE brand_brains ADD COLUMN IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
    const columns = [...new Set([...table.split("\n").map((l) => /^\s*([a-z_]+)\s+[A-Z]/.exec(l)?.[1]).filter((c): c is string => !!c), ...added])];
    assert.ok(columns.length >= 20, columns.join(", "));
    const said: Record<string, RegExp> = {
      one_liner: /one-line description/, voice: /voice rules/, colors: /colors/, fonts: /fonts/, logo_url: /logo/, screenshot_url: /homepage screenshot/, tokens: /design tokens/,
      design_md: /design\.md/, custom_words: /words you added/, banned_words: /blocked words/, allowed_words: /you allowed/,
      apply_voice: /Apply across AI tools/, apply_banned: /Apply across AI tools/, formats: /content formats/,
    };
    // The row's own details, and working data the page rebuilds from the parts above.
    const details = ["property", "name", "status", "extraction", "favicon_url", "built_at", "created_at", "updated_at"];
    assert.deepEqual(columns.filter((c) => !(c in said) && !details.includes(c)), [], "a column Clear deletes without saying so");
    const told = whatClearRemoves(BRAIN).join("\n");
    for (const [column, words] of Object.entries(said)) assert.match(told, words, column);
  });

  it("lists everything in the saved record, and counts what the user added", () => {
    assert.deepEqual(whatClearRemoves(BRAIN), [
      "Its colors, fonts, logo, homepage screenshot and design tokens",
      "Its one-line description",
      "Its voice rules and on-brand headlines, including any edits you made",
      "Its blocked words, including 2 words you added and 1 word you allowed",
      "Any changes you made to its content formats, which go back to the defaults",
      "design.md",
      "Both “Apply across AI tools” settings",
      "What the Brain remembers about this brand voice",
    ]);
  });

  it("leaves out what this brand doesn't have", () => {
    const items = whatClearRemoves({ ...BRAIN, oneLiner: "", colors: null, fonts: null, tokens: null, logoUrl: null, screenshotUrl: null, voice: null, designMd: null, customWords: [], allowedWords: [] });
    assert.ok(!items.some((i) => /colors|fonts|logo|one-line|voice rules|design\.md|you added|you allowed/.test(i)), items.join("\n"));
    assert.ok(items.includes("Its blocked words"));
  });
});
