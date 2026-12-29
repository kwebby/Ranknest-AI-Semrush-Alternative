// Covered, Weak and Not covered, Cited, and Tracked mean the same thing on every page: the app's own
// result, in the same words and with the same mark.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COVERAGE_LABEL, levelOf, type BrandState, type CoverageLevel } from "@/lib/geo/fanout/model";
import type { Fiber, Page } from "@/components/aivis/__tests__/pageRunner";
import { BRAND_WORD } from "../ui";
import { brandOfAnswer, sinceLastRun } from "../keywordData";
import { COVERAGE, calls } from "./server";
import { open } from "./pages";

const WORDS = [...Object.values(COVERAGE_LABEL), "Not checked", "Checking"];
/** Each shape is drawn for one tone only (components/v2/StatusMark.tsx). */
const MARK: Record<string, string> = { Covered: "var(--ok)", Weak: "var(--mid)", "Not covered": "var(--bad)", "Not checked": "var(--ink3)", Cited: "var(--ok)", "Named, not cited": "var(--mid)", "Not mentioned": "var(--bad)", Tracked: "var(--ok)", "Not tracked": "var(--ink3)" };

/** The marks inside an element: each one's words, and the colour its shape is drawn in. */
function marks(page: Page, from?: Fiber): { word: string; color: string }[] {
  return page
    .all(from)
    .filter((f) => f.type === "svg" && f.props.viewBox === "0 0 12 12" && f.props.width === 12)
    .map((svg) => ({ word: page.text(svg.parent!.parent!.children.length ? svg.parent! : svg), color: page.all(svg).map((c) => String(c.props.fill ?? "") + String(c.props.stroke ?? "")).join(" ") }));
}

describe("coverage", () => {
  it("is the app's own, in the same words, everywhere a search is shown", async () => {
    const PAGES = ["", "?view=map", "?view=engines", "/opportunities", "/opportunities?view=map", "/keyword?q=tents", "/keyword?q=tents&view=map", "/keyword?q=tents&view=board"];
    for (const at of PAGES) {
      const seen = new Map<string, number>();
      for (const [query, level] of Object.entries(COVERAGE) as [string, CoverageLevel][]) {
        const page = await open(at);
        // Rows, cards and list items that show this search and no other one.
        const places = page.all().filter((f) => (f.type === "tr" || f.type === "button") && page.text(f).includes(query) && Object.keys(COVERAGE).every((q) => q === query || !page.text(f).includes(q)));
        for (const place of places) {
          const words = marks(page, place).map((m) => m.word).filter((w) => WORDS.includes(w));
          if (!words.length) continue;
          assert.deepEqual([...new Set(words)], [COVERAGE_LABEL[level]], `${at}: ${query}`);
          seen.set(query, (seen.get(query) ?? 0) + 1);
        }
      }
      // The Opportunities map only has the searches there's something to write for. Its table has them all.
      for (const query of Object.keys(COVERAGE)) if (at !== "/keyword?q=tents&view=board") assert.ok(seen.get(query), `${at} shows ${query}`);
    }
  });

  it("puts each search in its own lane, and counts them once", async () => {
    const page = await open("/keyword?q=tents&view=board");
    for (const [query, level] of Object.entries(COVERAGE) as [string, CoverageLevel][]) {
      const lane = page.all().find((f) => f.type === "section" && f.props["aria-label"] === `${COVERAGE_LABEL[level]}: 1 search`);
      assert.ok(lane && page.text(lane).includes(query), `${query} is in ${COVERAGE_LABEL[level]}`);
    }
    // ChatGPT and Gemini listed the same two, and Google's two include one of them: six listed, three different.
    assert.ok(page.text().includes("6 searches, 2 predicted. Your site covers 1 of the 3 different ones."));
    const answers = await open("/keyword?q=tents");
    for (const words of ["1 covered", "1 weak", "1 not covered"]) assert.ok(answers.text().includes(words), words);
  });

  it("shows the same for the search that's selected", async () => {
    for (const at of ["", "/keyword?q=tents", "/opportunities"])
      for (const [query, level] of Object.entries(COVERAGE) as [string, CoverageLevel][]) {
        const page = await open(at);
        await page.press(page.button(new RegExp(`^${query}$`)));
        const panel = page.all().find((f) => f.type === "aside")!;
        assert.ok(page.text(panel).includes(query), `${at}: ${query} is selected`);
        assert.ok(marks(page, panel).some((m) => m.word === COVERAGE_LABEL[level]), `${at}: ${query}`);
        assert.ok(!marks(page, panel).some((m) => WORDS.includes(m.word) && m.word !== COVERAGE_LABEL[level] && at === ""), `${at}: ${query} has no other`);
      }
  });

  it("says Not checked, never Not covered, when it isn't known", async () => {
    const page = await open("", { covered: false });
    const panel = page.all().find((f) => f.type === "aside")!;
    assert.ok(marks(page, panel).some((m) => m.word === "Not checked"));
    assert.ok(!page.text().includes("Not covered"));
  });

  it("is never worked out on the pages", async () => {
    // The app's own thresholds, so a change to them is seen here.
    assert.deepEqual([levelOf(0.75, true), levelOf(0.74, true), levelOf(0.4, true), levelOf(0.39, true), levelOf(1, false)], ["covered", "weak", "weak", "none", "none"]);
    await open("/keyword?q=tents&view=map");
    assert.ok(calls.some((c) => c.path.endsWith("/keyword/coverage")), "a keyword's page asks the app");
  });
});

describe("marks", () => {
  it("go with one word each, on every page", async () => {
    const colors = new Map<string, Set<string>>();
    for (const at of ["", "?view=map", "/opportunities", "/keyword?q=tents", "/keyword?q=tents&view=board", "/history"])
      for (const m of marks(await open(at))) if (m.word in MARK) colors.set(m.word, (colors.get(m.word) ?? new Set()).add(m.color));
    for (const word of ["Covered", "Weak", "Not covered", "Cited", "Named, not cited", "Tracked", "Not tracked"]) {
      assert.equal(colors.get(word)?.size, 1, `${word} always has the same mark`);
      assert.ok([...colors.get(word)!][0].includes(MARK[word]), `${word}: ${[...colors.get(word)!][0]}`);
    }
  });
});

describe("your brand in an answer", () => {
  const base = { predicted: false, text: "An answer", citations: [], brand: { cited: false, mentioned: false, position: null } };
  const of = (over: object) => brandOfAnswer({ ...base, ...over } as unknown as Parameters<typeof brandOfAnswer>[0]);

  it("follows the app's rule: cited, then named, then not mentioned, and never for a predicted list", () => {
    const states: [object, BrandState][] = [
      [{ brand: { cited: true, mentioned: true, position: 1 } }, "cited"],
      [{ brand: { cited: false, mentioned: true, position: null } }, "named"],
      [{}, "absent"],
      [{ predicted: true, brand: { cited: true, mentioned: true, position: 1 } }, "none"],
      [{ text: "" }, "none"],
    ];
    for (const [over, state] of states) assert.equal(of(over), state, JSON.stringify(over));
    assert.deepEqual(BRAND_WORD, { cited: "Cited", named: "Named, not cited", absent: "Not mentioned", none: "No answer to check" });
  });
});

describe("what changed since the previous run", () => {
  const change = (engine: string, status: string, over = {}) => ({ engine, predicted: false, status, previous: null, added: [], gone: [], reworded: [], same: 0, brandBefore: null, brandAfter: null, brandChanged: false, ...over }) as unknown as Parameters<typeof sinceLastRun>[0][number];

  it("is each engine's own, and nothing when it can't be compared", () => {
    const changes = [change("chatgpt", "compared", { added: ["Tents  for wind"], reworded: [{ from: "x", to: "tent weight" }] }), change("gemini", "first"), change("claude", "failed"), change("perplexity", "no_searches")];
    assert.deepEqual(sinceLastRun(changes, "tents for wind", ["chatgpt", "gemini", "claude", "perplexity"]), [{ engine: "chatgpt", word: "New" }, { engine: "gemini", word: "First run" }]);
    assert.deepEqual(sinceLastRun(changes, "tent weight", ["chatgpt"]), [{ engine: "chatgpt", word: "Reworded" }]);
    assert.deepEqual(sinceLastRun(changes, "tent poles", ["chatgpt"]), [{ engine: "chatgpt", word: "The same" }]);
  });
});
