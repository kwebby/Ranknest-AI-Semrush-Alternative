// A keyword check whose answer cites the site is a mention, even when it never names the brand.
// On the real pages, against the made-up server: the Overview's headline and the Mentions tab say
// how many of the checks' finds cite and how many only name the site (a mark and a word each); the report's
// totals show what the checks found on top, and open them in Prompts; Mention Keywords lists the keywords
// the checks find the site cited in, for the source picked; nothing here spends.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Fiber, Page } from "./pageRunner";
import { CITED_BY_CHECK, calls, onlyReads, unknown } from "./server";
import { open } from "./pages";

const API = "/api/geo/ai-visibility";

/** The cited / named split: each a mark (an svg shape) and a word. */
function split(page: Page, from?: Fiber): { cited: string; named: string } {
  const marks = page.all(from).filter((f) => f.type === "span" && page.all(f).some((c) => c.type === "svg") && /^\d[\d,]* (cited|named)$/.test(page.text(f).trim()));
  const word = (w: string) => page.text(marks.find((f) => page.text(f).trim().endsWith(w))!).trim();
  assert.ok(marks.length >= 2, `no cited / named marks in: ${page.text(from).slice(0, 300)}`);
  return { cited: word("cited"), named: word("named") };
}

describe("cited counts as mentioned", () => {
  it("the Overview's headline says how many of the checks' finds cite and how many only name the site", async () => {
    const page = await open("");
    const box = page.all().find((f) => f.type === "section" && f.props["aria-labelledby"] === "aivis-mentions")!;
    assert.match(page.text(box), /3 more found by your keyword checks and searches/);
    assert.deepEqual(split(page, box), { cited: "1 cited", named: "2 named" });
    assert.deepEqual(unknown, []);
  });

  it("the report's totals on the Mentions tab show what the checks found on top, and open it in Prompts", async () => {
    const page = await open("/mentions");
    const line = page.all().find((f) => f.type === "section" && f.props["aria-label"] === "Found by your keyword checks and searches");
    assert.ok(line, "the line under the report's numbers");
    assert.match(page.text(line), /1 more found by your keyword checks and searches/);
    assert.deepEqual(split(page, line), { cited: "1 cited", named: "0 named" });
    await page.press(page.button(/See them in Prompts/, line));
    const prompts = page.buttons().find((f) => page.text(f) === "Prompts")!;
    assert.equal(prompts.props["aria-pressed"], true, "Prompts is open");
    assert.match(page.text(), /Prompts mentioning/);
    assert.ok(calls.every(onlyReads), "it only reads");
    assert.deepEqual(unknown, []);
  });

  it("a sample report's totals don't get the line (they aren't the site's numbers); its notice splits the checks' finds", async () => {
    const page = await open("/mentions?tab=overview", { report: false });
    assert.match(page.text(), /AI Visibility Score/, "the sample report's totals are on screen");
    assert.ok(!page.all().some((f) => f.props["aria-label"] === "Found by your keyword checks and searches"));
    const notice = page.all().find((f) => f.type === "p" && /^Sample report:/.test(page.text(f)))!;
    assert.match(page.text(notice), /Your checks and searches found you in 1 prompt, free\./);
    assert.deepEqual(split(page, notice), { cited: "1 cited", named: "0 named" });
  });

  it("the Prompts table's header splits what the checks found into cited and named", async () => {
    const page = await open("/mentions?tab=prompts");
    const head = page.all().find((f) => f.type === "h2" && f.props.id === "aivis-prompts")!;
    const box = page.all().find((f) => f.type === "section" && f.props["aria-labelledby"] === "aivis-prompts")!;
    assert.ok(head);
    assert.match(page.text(box), /1 found by your checks and searches/);
    assert.deepEqual(split(page, box), { cited: "1 cited", named: "0 named" });
  });

  it("Mention Keywords lists the keywords the checks find the site cited in, for the source picked", async () => {
    const page = await open("/mentions?tab=mentions");
    const panel = page.all().find((f) => f.type === "section" && f.props["aria-label"] === "Cited in your keyword checks and searches (1)");
    assert.ok(panel, "the checks' panel, under the report's own keywords");
    assert.match(page.text(), /Keywords where/, "the report's own table is still there");
    assert.match(page.text(panel), new RegExp(CITED_BY_CHECK.question.replace("?", "\\?")));
    assert.match(page.text(panel), /#2/);
    assert.match(page.text(panel), /\/page-1/);
    assert.match(page.text(panel), /Found by your keyword check/);
    const asked = calls.filter((c) => c.path === `${API}/track/mentions` && c.params.cited === "own");
    assert.ok(asked.length > 0);
    assert.ok(asked.every((c) => !c.params.family), "Both: every platform");
    // Picking it shows it in the details panel, as a mention.
    await page.press(page.button(CITED_BY_CHECK.question, panel));
    assert.match(page.text(), /Cites you/);
    // Another source asks for that source's.
    await page.press(page.buttons().find((f) => page.text(f).trim() === "ChatGPT" && f.props["aria-pressed"] !== undefined)!);
    assert.ok(calls.some((c) => c.path === `${API}/track/mentions` && c.params.cited === "own" && c.params.family === "chatgpt"));
    assert.ok(calls.every(onlyReads), "it only reads");
    assert.deepEqual(unknown, []);
  });
});
