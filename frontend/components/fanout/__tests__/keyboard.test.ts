// With only the keyboard, every card on every map, board and timeline can be reached, and a map can be
// moved, zoomed and fitted. These check the real pages. How it feels was checked in a browser.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moveBetweenMarks } from "@/components/reports/kit";
import { pickView } from "@/components/v2/shell/pageTools";
import type { Fiber, Page } from "@/components/aivis/__tests__/pageRunner";
import { open } from "./pages";

/** The group whose arrow keys move between these marks. */
function groupOf(f: Fiber): Fiber | null {
  for (let at = f.parent; at; at = at.parent) if (at.props.onKeyDown === moveBetweenMarks) return at;
  return null;
}
const marksIn = (page: Page, from?: Fiber) => page.all(from).filter((f) => f.props["data-mark"] !== undefined);

describe("the keyboard", () => {
  it("reaches every card and list item, with one Tab stop for each group", async () => {
    const PAGES: Record<string, number> = {
      "": 7, "?view=map": 7, "/opportunities?view=board": 2, "/opportunities?view=map": 4, "/grounding?view=board": 8,
      "/grounding/compare?keyword=tents": 2, "/grounding/compare?keyword=tents&view=depth": 2, "/history?view=timeline": 2,
      "/keyword?q=tents": 9, "/keyword?q=tents&view=map": 10, "/keyword?q=tents&view=board": 3,
    };
    for (const [at, least] of Object.entries(PAGES))
      for (const narrow of [false, true]) {
        const page = await open(at, { narrow });
        const marks = marksIn(page);
        assert.ok(marks.length >= least, `${at}: ${marks.length} cards`);
        for (const group of new Set(marks.map(groupOf))) {
          assert.ok(group, `${at}: ${marks.filter((m) => !groupOf(m)).map((m) => page.name(m)).join(", ")} can't be reached with the arrow keys`);
          const own = marksIn(page, group).filter((m) => groupOf(m) === group);
          const stops = own.filter((m) => m.props.tabIndex === 0);
          assert.ok(stops.length === 1 || (stops.length > 1 && stops.every((s) => s.props["aria-pressed"] === true)), `${at}: Tab stops at ${stops.length} of ${own.length} cards`);
        }
        for (const m of marks) {
          assert.equal(m.type, "button", `${at}: Enter and Space pick it`);
          assert.ok(page.name(m).length > 1, `${at}: it has a name`);
          assert.notEqual(m.props["aria-pressed"], undefined, `${at}: it says whether it's selected`);
        }
      }
  });

  it("moves around the Grounding matrix, which is one Tab stop", async () => {
    const page = await open("/grounding?view=matrix");
    const cells = page.all().filter((f) => f.props["data-r"] !== undefined);
    assert.equal(cells.length, 8);
    assert.equal(cells.filter((c) => c.props.tabIndex === 0).length, 1);
    assert.deepEqual([...new Set(cells.map((c) => `${String(c.props["data-r"])},${String(c.props["data-c"])}`))].length, 8, "each has its own place");
  });

  it("moves and zooms with the keyboard, and Fit shows the whole map", async () => {
    for (const at of ["", "/opportunities", "/keyword?q=tents"]) {
      const page = await open(at);
      pickView("map");
      await page.settle();
      const stage = () => page.all().find((f) => f.props["data-map-stage"] !== undefined)!;
      const transform = () => String((page.all().find((f) => f.props["data-map-world"] !== undefined)!.props.style as { transform: string }).transform);
      assert.equal(stage().props.tabIndex, 0);
      assert.ok(Number(stage().props["data-zoom"]) >= 92, `${at} opens at ${String(stage().props["data-zoom"])}%`);
      let before = transform();
      for (const key of ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "+", "-"]) {
        await page.key(stage(), key);
        assert.notEqual(transform(), before, `${at}: ${key}`);
        before = transform();
      }
      await page.press(page.button(/Fit$/));
      const fitted = Number(stage().props["data-zoom"]);
      await page.key(stage(), "+");
      assert.ok(Number(stage().props["data-zoom"]) > fitted);
      await page.press(page.button(/Fit$/));
      assert.equal(Number(stage().props["data-zoom"]), fitted, "Fit comes back to the same view");
    }
    // A map that's taller than its window: it opens readable, and only Fit makes it smaller.
    const page = await open("?view=map", { many: true });
    const zoom = () => Number(page.all().find((f) => f.props["data-map-stage"] !== undefined)!.props["data-zoom"]);
    assert.equal(zoom(), 92);
    await page.press(page.button(/Fit$/));
    assert.ok(zoom() < 60, `Fit shows all of it, at ${zoom()}%`);
  });
});
