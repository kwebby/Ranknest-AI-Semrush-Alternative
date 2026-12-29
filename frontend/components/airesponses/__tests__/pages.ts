// Opens the three pages for the tests, against the made-up server, and presses everything on them.
// Never pass an element (Fiber) to assert.equal: when that fails, Node tries to print the whole page.
import assert from "node:assert/strict";
import { createElement } from "react";
import { Page, followed, go, setWide, type Fiber } from "@/components/aivis/__tests__/pageRunner";
import { pickProperty } from "./stubs/property";
import { brandReport, calls, gate, onlyReads, reset, spends, unknown, world, type World } from "./server";

// Where text is measured for the charts' labels. There's no canvas here, so they guess.
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle ??= () => ({ fontFamily: "sans-serif", getPropertyValue: () => "" });

// After the runner and the server, which set up the browser's parts and fetch.
const { AiResponsesView } = await import("@/components/airesponses/AiResponsesView");
const { PromptResearchView } = await import("@/components/prompts/PromptResearchView");
const { BrandPerfView } = await import("@/components/brandperf/BrandPerfView");
const { SavedReportView, ReportMissing } = await import("@/components/brandperf/SavedReportView");

const PAGES: Record<string, () => unknown> = {
  "/geo/ai-responses": AiResponsesView,
  "/geo/prompt-research": PromptResearchView,
  "/geo/brand-performance": BrandPerfView,
  // The server reads these two before the page opens ([id]/page.tsx).
  "/geo/brand-performance/brand-2": () => createElement(SavedReportView, { scope: "example.com", sameProperty: true, report: brandReport(), used: ["Rival", "Other"], saved: "Saved report · Nov 28", tab: "Example Outdoors, Nov 28" }),
  "/geo/brand-performance/gone": ReportMissing,
};

const USUAL: World = { ...world };
let last: Page | null = null;

/** Opens a page at its address. Closes the one before, and forgets its requests. `hold` keeps some waiting. */
export async function open(at: string, options: Partial<World> & { narrow?: boolean; hold?: typeof gate } = {}): Promise<Page> {
  last?.close();
  const { narrow, hold, ...state } = options;
  Object.assign(world, USUAL, state);
  pickProperty("example.com");
  setWide(!narrow);
  reset();
  // Brand Performance remembers the run it was following, and the last test's isn't this one's.
  window.localStorage.removeItem("rn.brandperf.run:example.com");
  if (hold) Object.assign(gate, hold);
  followed.length = 0;
  go(at);
  last = new Page(createElement(PAGES[at.split("?")[0]] as () => null));
  await last.settle();
  return last;
}

const list = (found: typeof calls) => found.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`);
export const onlyRead = (what: string) => {
  assert.deepEqual(unknown, [], what);
  assert.deepEqual(list(calls.filter((c) => !onlyReads(c))), [], what);
};
export const nothingSpent = (what: string) => {
  assert.deepEqual(unknown, [], what);
  assert.deepEqual(list(calls.filter(spends)), [], what);
};
export const nothingDeleted = (what: string) => assert.deepEqual(list(calls.filter((c) => c.method === "DELETE")), [], what);

export const field = (page: Page, test: (f: Fiber) => boolean): Fiber => {
  const found = page.all().find((f) => (f.type === "input" || f.type === "textarea") && test(f));
  assert.ok(found, "the field is on the page");
  return found;
};
export const placeholder = (page: Page, start: string): Fiber => field(page, (f) => String(f.props.placeholder ?? "").startsWith(start));
export const dialogOf = (page: Page): Fiber => {
  const dialog = page.dialog();
  assert.ok(dialog, "it asks first");
  return dialog;
};
/** The button that says yes: the one that isn't Cancel. */
export const yes = (page: Page): Fiber => page.buttons(dialogOf(page)).find((b) => page.name(b) !== "Cancel")!;

/**
 * Presses everything on the page, with the keyboard too, and cancels each question that opens. It leaves
 * out `starts`: the controls that are meant to start a run with no question, which have tests of their own.
 */
export async function pressEverything(page: Page, what: string, starts: (f: Fiber) => boolean = () => false): Promise<{ pressed: number; asked: Set<string> }> {
  const asked = new Set<string>();
  const done = new Set<string>();
  let pressed = 0;
  // Its place on the page and its name, so the same button in another row is pressed too, but each only once.
  const placeOf = (f: Fiber | null): string => (f ? `${placeOf(f.parent)}/${f.id}` : "");
  const idOf = (f: Fiber) => `${f.type} ${page.name(f)} ${f.props.placeholder ?? ""} ${placeOf(f)}`;
  const check = async (action: string) => {
    nothingSpent(`${what}: ${action}`);
    nothingDeleted(`${what}: ${action}`);
    const dialog = page.dialog();
    if (!dialog) return;
    asked.add(page.text(page.all(dialog).find((f) => f.type === "h2")));
    await page.press(page.button("Cancel", dialog));
    assert.ok(!page.dialog(), `${what}: Cancel closes it`);
    nothingSpent(`${what}: Cancel after ${action}`);
    nothingDeleted(`${what}: Cancel after ${action}`);
  };
  for (let i = 0; i < 900; i += 1) {
    const left = page.all().filter((f) => {
      const control = f.type === "button" || f.type === "input" || f.type === "select" || f.type === "textarea";
      return control && !f.props.disabled && !done.has(idOf(f)) && !starts(f);
    });
    // What's inside a window or a panel is pressed before it's closed.
    const next = left.find((f) => !page.name(f).startsWith("Close")) ?? left[0];
    if (!next) return { pressed, asked };
    if (process.env.SHOW_PRESSES) console.error(`${next.type} ${page.name(next)}`);
    const action = `${next.type} "${page.name(next)}"`;
    done.add(idOf(next));
    pressed += 1;
    if (next.type === "button") {
      await page.press(next);
      await check(action);
    } else {
      if (next.props.onChange) await page.type(next, next.type === "select" ? String(next.props.value ?? "") : "rival.example");
      await check(`${action}, typed`);
    }
    for (const key of ["Enter", "ArrowRight", "Escape"]) {
      if (next.gone) break;
      await page.key(next, key);
      await check(`${action}, ${key}`);
    }
  }
  return { pressed, asked };
}
