// Full screen, and which AI each search came from. Every map and list map on Query Fan-Out's pages opens over
// the whole window from a button beside its zoom buttons: the same view, fitted, as a dialog that Close or
// Escape shuts, handing the focus back to that button. And wherever a search shows (the Queries maps, the
// Opportunities map, list, table and details, a keyword's map), the AI that ran it is named, with its logo.
// These check the real pages. How it looks was checked in a browser.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickView } from "@/components/v2/shell/pageTools";
import type { Fiber, Page } from "@/components/aivis/__tests__/pageRunner";
import { COVERAGE } from "./server";
import { open } from "./pages";

const fullView = (page: Page): Fiber | null => page.all().find((f) => f.props["data-full-view"] !== undefined) ?? null;
const opener = (page: Page): Fiber | undefined => page.buttons().find((b) => b.props.title === "Full screen" && /full screen$/.test(page.name(b)));
const zoomOf = (stage: Fiber): number => Number(stage.props["data-zoom"]);
const stagesIn = (page: Page, from?: Fiber): Fiber[] => page.all(from).filter((f) => f.props["data-map-stage"] !== undefined);
const marksIn = (page: Page, from?: Fiber): Fiber[] => page.all(from).filter((f) => f.props["data-mark"] !== undefined);

/** Each map: its page, its view, and what the full screen is called. */
const MAPS: [string, string | null, string][] = [
  ["", null, "Map from your keywords to the searches they share"],
  ["", "map", "Map of your keywords and the searches they led to"],
  ["/opportunities", "map", "Map from weak and uncovered queries to what to write"],
  ["/keyword?q=tents", null, "Map of this run: from each engine to its searches, and the pages of yours that cover them"],
  ["/keyword?q=tents", "map", "Map from the keyword to its engines, their searches and your pages"],
];

describe("full screen", () => {
  it("opens each map over the whole window, as a dialog that Escape or Close shuts, and gives the focus back", async () => {
    for (const [at, view, title] of MAPS)
      for (const how of ["Escape", "Close"]) {
        const page = await open(at);
        if (view) {
          pickView(view);
          await page.settle();
        }
        const button = opener(page);
        assert.ok(button, `${at} ${view}: a full screen button`);
        assert.equal(fullView(page), null, "closed until it's pressed");
        const inline = marksIn(page).length;
        await page.press(button);
        const box = fullView(page);
        assert.ok(box, `${at} ${view}: it opens`);
        assert.deepEqual([box.props.role, box.props["aria-modal"], box.props["aria-label"]], ["dialog", "true", title]);
        assert.equal(marksIn(page, box).length, inline, `${at} ${view}: the same cards`);
        assert.ok(!page.all(box).some((f) => f.props.title === "Full screen"), "no second full screen button inside it");
        const close = page.button("Close", box);
        assert.equal(document.activeElement, close.node, "the focus moves in");
        if (how === "Escape") await page.key(box, "Escape");
        else await page.press(close);
        assert.equal(fullView(page), null, `${how} shuts it`);
        assert.equal(document.activeElement, opener(page)!.node, `${at} ${view}: the focus is back on its button`);
      }
  });

  it("opens readable, as wide as the window from the map's top left, and Fit shows all of it", async () => {
    // A map taller than its window: on the page and in full screen it opens readable; only Fit shows all of it.
    const page = await open("?view=map", { many: true });
    assert.equal(zoomOf(stagesIn(page)[0]), 92);
    await page.press(opener(page)!);
    const full = () => stagesIn(page, fullView(page)!)[0];
    const world = () => String((page.all(fullView(page)!).find((f) => f.props["data-map-world"] !== undefined)!.props.style as { transform: string }).transform);
    assert.ok(zoomOf(full()) >= 92, `readable, at ${zoomOf(full())}%`);
    assert.match(world(), /^translate\(16px, 52px\)/, "from its top left, clear of the zoom buttons");
    await page.press(page.button(/Fit$/, fullView(page)!));
    const fitted = zoomOf(full());
    assert.ok(fitted < 60, `Fit shows all of it, at ${fitted}%`);
    await page.key(full(), "+");
    assert.ok(zoomOf(full()) > fitted, "+ zooms in");
    assert.equal(zoomOf(stagesIn(page)[0]), 92, "the map on the page is left as it was");
  });

  it("picks on the page what's picked in full screen", async () => {
    const page = await open("?view=map");
    await page.press(opener(page)!);
    const card = marksIn(page, fullView(page)!).find((m) => page.name(m).startsWith("tent weight comparison"))!;
    await page.press(card);
    const onPage = marksIn(page).filter((m) => page.name(m).startsWith("tent weight comparison"));
    assert.ok(onPage.length >= 2 && onPage.every((m) => m.props["aria-pressed"] === true), "lit on the page and in full screen");
  });
});

describe("which AI each search came from", () => {
  it("is in every search card's name on the maps, and their key names each logo", async () => {
    for (const [at, view] of [["", null], ["", "map"], ["/opportunities", "map"], ["/keyword?q=tents", null], ["/keyword?q=tents", "map"]] as const) {
      const page = await open(at);
      if (view) {
        pickView(view);
        await page.settle();
      }
      const searches = marksIn(page).filter((m) => Object.keys(COVERAGE).some((q) => page.name(m).startsWith(`${q}:`) || page.name(m).startsWith(`${q},`) || page.name(m) === q));
      assert.ok(searches.length > 0, `${at} ${view}: searches on the map`);
      for (const s of searches) assert.match(page.name(s), /searched by (ChatGPT|Gemini|Claude|Perplexity|Google \(predicted\))/, `${at} ${view}: ${page.name(s)}`);
      if (!at.startsWith("/keyword")) assert.match(page.text(), /Searched by:(ChatGPT|Gemini|Google \(predicted\))/, `${at} ${view}: the map's key`);
    }
  });

  it("is a column of the Opportunities coverage table, and in its details", async () => {
    const page = await open("/opportunities");
    const table = page.all().find((f) => f.type === "table" && page.text(f).includes("Your best page"))!;
    assert.ok(page.text(table).includes("Searched by"));
    // "tents for wind" came from ChatGPT and Gemini, "tent weight comparison" from ChatGPT, "tent poles for snow" was predicted.
    const row = (q: string) => page.all(table).find((f) => f.type === "tr" && page.text(f).startsWith(q))!;
    assert.match(page.text(row("tents for wind")), /ChatGPT.*Gemini/);
    assert.match(page.text(row("tent poles for snow")), /GooglePredicted/);
    await page.press(page.all(row("tent weight comparison")).find((f) => f.type === "button")!);
    assert.match(page.text(), /Searched byChatGPT/, "the details say it too");
  });

  it("the Queries page can be filtered by it", async () => {
    const page = await open("");
    const select = page.all().find((f) => f.type === "select" && f.props.id === "fo-engine")!;
    const options = page.all(select).filter((f) => f.type === "option").map((o) => page.text(o));
    assert.deepEqual(options, ["Every engine", "Real searches only", "ChatGPT", "Gemini", "Claude", "Perplexity", "Google (predicted)"]);
  });

  it("Get fan-out offers every AI with its price, and says which are available", async () => {
    const page = await open("/keyword?q=a%20new%20keyword", { saved: "nothing" });
    const chips = page.all().find((f) => f.props["aria-label"] === "Engines" && f.props.role === "group")!;
    assert.deepEqual(page.buttons(chips).map((b) => page.name(b)), ["ChatGPT $0.004", "Gemini about $0.03–$0.12", "Claude about $0.02–$0.10", "Perplexity about $0.006–$0.02", "GooglePredicted 1 AI call"]);
    assert.ok(page.text().includes("5 are available: ChatGPT, Gemini, Claude, Perplexity and Google (predicted)."));
  });
});
