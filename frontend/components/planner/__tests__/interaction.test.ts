// The planner board's pointer rules (components/planner/interaction.ts): which tool the board is
// on as the selection comes and goes (and from one page to the next), what Escape does, how thick
// the side strips are at a zoom, where a click on them is a connector's, what a connection let go of
// does, what a click or a double-click on a month, week or day page does, and when a new note may
// still take the focus. No browser: `node components/planner/__tests__/run.mjs`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const m = await import("../interaction");
const t = await import("@/lib/planner/types");
type ToolMode = import("../interaction").ToolMode;

describe("the tool the board is on", () => {
  it("starts on the hand, picked by nobody", () => {
    assert.equal(m.DEFAULT_TOOL, "hand");
    assert.deepEqual(m.INITIAL_MODE, { tool: "hand", auto: false });
  });

  it("switches the hand to an automatic Select when something gets selected", () => {
    assert.deepEqual(m.selectionStep(m.INITIAL_MODE, true), { tool: "select", auto: true });
  });

  it("goes back to the hand when an automatic Select loses its selection", () => {
    const auto = m.selectionStep(m.INITIAL_MODE, true);
    assert.deepEqual(m.selectionStep(auto, false), { tool: "hand", auto: false });
  });

  it("keeps Select picked on purpose (V or the rail) when the selection clears", () => {
    const picked = m.pickTool("select");
    assert.equal(picked.auto, false);
    assert.equal(m.selectionStep(picked, false), picked);
    assert.equal(m.selectionStep(picked, true), picked);
  });

  it("turns an automatic Select into a picked one when the user presses V", () => {
    const auto: ToolMode = m.AUTO_SELECT;
    const picked = m.pickTool("select");
    assert.deepEqual(picked, { tool: "select", auto: false });
    assert.equal(m.selectionStep(picked, false), picked, "click away: stays Select");
    assert.notDeepEqual(m.selectionStep(auto, false), auto);
  });

  it("returns the same object when nothing changes, so a state setter bails out", () => {
    const hand = m.INITIAL_MODE;
    assert.equal(m.selectionStep(hand, false), hand);
    const auto = m.AUTO_SELECT;
    assert.equal(m.selectionStep(auto, true), auto);
  });

  it("leaves the other tools alone whatever the selection", () => {
    for (const tool of ["note", "sticky", "text", "shape", "sticker", "doc", "pen", "highlighter", "eraser", "connector"] as const) {
      const mode = m.pickTool(tool);
      assert.equal(m.selectionStep(mode, true), mode, tool);
      assert.equal(m.selectionStep(mode, false), mode, tool);
    }
  });

  it("knows which tools leave the pointer to the items", () => {
    assert.equal(m.isPointerTool("hand"), true);
    assert.equal(m.isPointerTool("select"), true);
    assert.equal(m.isPointerTool("connector"), false);
    assert.equal(m.isPointerTool("note"), false);
  });

  it("turns a drawing tool off back to the default, not to Select", () => {
    assert.equal(m.toggleTool("pen", "pen"), "hand");
    assert.equal(m.toggleTool("connector", "connector"), "hand");
    assert.equal(m.toggleTool("select", "pen"), "pen");
    assert.equal(m.toggleTool("hand", "eraser"), "eraser");
  });
});

describe("the tool from one page to the next", () => {
  it("keeps Select the user picked, and nothing else", () => {
    assert.equal(m.keepsSelect(m.pickTool("select")), true);
    assert.equal(m.keepsSelect(m.AUTO_SELECT), false, "Select reached by selecting under the hand");
    assert.equal(m.keepsSelect(m.INITIAL_MODE), false);
    for (const tool of ["hand", "note", "pen", "connector", "sticker"] as const) assert.equal(m.keepsSelect(m.pickTool(tool)), false, tool);
  });

  it("opens the next page's board on Select when it was kept, else on the hand", () => {
    assert.deepEqual(m.startMode(true), { tool: "select", auto: false });
    assert.equal(m.startMode(false), m.INITIAL_MODE);
  });

  it("carries a picked Select through a page change and then a click away", () => {
    // Page 1: V. Page 2 opens from what page 1 reported, and clicking the empty board keeps it.
    const page2 = m.startMode(m.keepsSelect(m.pickTool("select")));
    assert.equal(m.selectionStep(page2, true), page2);
    assert.equal(m.selectionStep(page2, false), page2);
    assert.equal(m.keepsSelect(page2), true, "and on to page 3");
    // An automatic Select on page 1 does not follow the user to page 2.
    const after = m.startMode(m.keepsSelect(m.selectionStep(m.INITIAL_MODE, true)));
    assert.deepEqual(after, { tool: "hand", auto: false });
  });
});

describe("Escape", () => {
  const base = { flyout: false, pendingSource: false, tool: "hand" as const, hasSelection: false };

  it("closes an open flyout first, then forgets a picked connector source", () => {
    assert.equal(m.escapeStep({ ...base, flyout: true, pendingSource: true, tool: "connector" }), "flyout");
    assert.equal(m.escapeStep({ ...base, pendingSource: true, tool: "connector" }), "pending");
  });

  it("leaves any other tool for the default", () => {
    assert.equal(m.escapeStep({ ...base, tool: "pen" }), "tool");
    assert.equal(m.escapeStep({ ...base, tool: "note", hasSelection: true }), "tool");
  });

  it("deselects under Select (automatic or picked) and under the hand", () => {
    assert.equal(m.escapeStep({ ...base, tool: "select", hasSelection: true }), "deselect");
    assert.equal(m.escapeStep({ ...base, tool: "hand", hasSelection: true }), "deselect");
  });

  it("then takes a picked Select back to the hand, and does nothing more on the hand", () => {
    assert.equal(m.escapeStep({ ...base, tool: "select" }), "tool");
    assert.equal(m.escapeStep(base), "none");
  });
});

describe("the side strips", () => {
  it("are about 12 px on screen at any zoom", () => {
    for (const zoom of [0.1, 0.27, 0.5, 0.63, 1, 1.4, 2, 3]) {
      const s = m.stripMetrics(zoom);
      const onScreen = s.thick * zoom;
      assert.ok(onScreen > 11.4 && onScreen < 12.6, `zoom ${zoom}: ${onScreen}px`);
      const bar = s.bar * zoom;
      assert.ok(bar > 2.8 && bar < 3.2, `zoom ${zoom}: bar ${bar}px`);
    }
  });

  it("lie mostly outside the border: 9 of the 12 px", () => {
    const s = m.stripMetrics(1);
    assert.deepEqual(s, { thick: 12, out: 9, bar: 3 });
    const half = m.stripMetrics(0.5);
    assert.deepEqual(half, { thick: 24, out: 18, bar: 6 });
  });

  it("only change size when the zoom crosses a step, not on every frame of a pinch", () => {
    assert.equal(m.stripZoom(1), 1);
    assert.equal(m.stripZoom(1.02), 1);
    assert.equal(m.stripZoom(0.98), 1);
    assert.notEqual(m.stripZoom(1.1), 1);
    const steps = new Set<number>();
    for (let z = 0.5; z <= 1; z += 0.001) steps.add(m.stripZoom(z));
    assert.ok(steps.size <= 10, `${steps.size} sizes between half and full size`);
  });

  it("survive a zoom out of range or not a number", () => {
    assert.equal(m.stripZoom(0), 1);
    assert.equal(m.stripZoom(Number.NaN), 1);
    assert.equal(m.stripZoom(-2), 1);
    assert.ok(m.stripZoom(0.01) >= 0.1 - 1e-9);
    assert.ok(m.stripZoom(40) <= 3 + 1e-9);
  });

  it("run the full length of their side, straddling the border", () => {
    const s = m.stripMetrics(1);
    assert.deepEqual(m.stripBox("t", s), {
      width: "100%",
      height: 12,
      left: 0,
      right: "auto",
      top: -9,
      bottom: "auto",
      transform: "none",
      "--ps-out": "9px",
      "--ps-bar": "3px",
    });
    const right = m.stripBox("r", s);
    assert.equal(right.height, "100%");
    assert.equal(right.width, 12);
    assert.equal(right.right, -9);
    assert.equal(right.top, 0);
    assert.equal(m.stripBox("b", s).bottom, -9);
    assert.equal(m.stripBox("l", s).left, -9);
    for (const side of m.SIDES) assert.equal(m.stripBox(side, s).transform, "none", side);
  });
});

describe("strips over a connector", () => {
  // Elements under the pointer, as document.elementsFromPoint gives them (topmost first).
  const el = (name: string, inside: string[]) => ({ name, closest: (sel: string) => (inside.includes(sel) ? name : null) });
  const strip = (name: string) => el(name, [".planner-side", ".react-flow__node"]);
  const edgePath = el("edge-path", [".react-flow__edge"]);
  const body = el("note-body", [".react-flow__node"]);
  const pane = el("pane", []);
  const names = (r: { strips: { name: string }[]; edge: { name: string } } | null) => r && { strips: r.strips.map((x) => x.name), edge: r.edge.name };

  it("tells a strip, a connector and anything else apart", () => {
    assert.equal(m.hitLayer(strip("a:r")), "strip");
    assert.equal(m.hitLayer(edgePath), "edge");
    assert.equal(m.hitLayer(body), "other");
    assert.equal(m.hitLayer(pane), "other");
    assert.equal(m.hitLayer(null), "other");
    assert.equal(m.hitLayer({}), "other", "a text node or a document has no closest()");
  });

  it("find the connector that is the first thing under them", () => {
    const one = m.stripsOverEdge([strip("a:r"), edgePath, pane], m.hitLayer);
    assert.deepEqual(names(one), { strips: ["a:r"], edge: "edge-path" });
    // Two items close together: both strips lie over the connector between them.
    const both = m.stripsOverEdge([strip("b:l"), strip("a:r"), edgePath, pane], m.hitLayer);
    assert.deepEqual(names(both), { strips: ["b:l", "a:r"], edge: "edge-path" });
  });

  it("find none over an item's body, the empty board, or with no connector below", () => {
    assert.equal(m.stripsOverEdge([strip("a:r"), body, edgePath, pane], m.hitLayer), null, "the strip's inner band, over its own item");
    assert.equal(m.stripsOverEdge([strip("a:r"), pane], m.hitLayer), null);
    assert.equal(m.stripsOverEdge([strip("a:r"), strip("b:l")], m.hitLayer), null);
    assert.equal(m.stripsOverEdge([edgePath, pane], m.hitLayer), null, "no strip in the way");
    assert.equal(m.stripsOverEdge([body, strip("a:r"), edgePath], m.hitLayer), null, "a strip under an item is not the one hit");
    assert.equal(m.stripsOverEdge([], m.hitLayer), null);
  });

  it("reach the middle of a connector between items as close as neighbouring month cells", () => {
    // Two items side by side with a gap of `gap` px on screen, a connector across it. At the
    // connector's middle, which strips reach it? Any of them hid it from a click before the board
    // handed such clicks to the connector.
    for (const zoom of [1, 0.57, 0.5]) {
      const s = m.stripMetrics(zoom);
      const out = s.out * zoom;
      for (const gap of [5, 6, 10, 12, 12.5, 15.7]) {
        const mid = gap / 2;
        const stack = [];
        if (mid <= out) stack.push(strip("b:l"));
        if (gap - mid <= out) stack.push(strip("a:r"));
        assert.ok(stack.length > 0, `zoom ${zoom} gap ${gap}: a strip covers the middle`);
        const hit = m.stripsOverEdge([...stack, edgePath, pane], m.hitLayer);
        assert.ok(hit && hit.strips.length === stack.length, `zoom ${zoom} gap ${gap}: the connector is found under every strip there`);
      }
    }
  });
});

describe("a new note taking the focus", () => {
  // A tiny element tree: page > board > note box > editor root > editor, plus a field elsewhere.
  type Fake = { tagName: string; parent: Fake | null; contains(other: Fake): boolean };
  const node = (tagName: string, parent: Fake | null): Fake => ({
    tagName,
    parent,
    contains(other) {
      for (let x: Fake | null = other; x; x = x.parent) if (x === this) return true;
      return false;
    },
  });
  const html = node("HTML", null);
  const body = node("BODY", html);
  const board = node("DIV", body);
  const noteBox = node("DIV", board);
  const root = node("DIV", noteBox);
  const editor = node("DIV", root);
  const field = node("INPUT", body);
  const menuItem = node("BUTTON", root);

  it("may take it while nothing holds it, or only the note's own box", () => {
    assert.equal(m.focusUnclaimed(root, null), true);
    assert.equal(m.focusUnclaimed(root, body), true);
    assert.equal(m.focusUnclaimed(root, html), true);
    assert.equal(m.focusUnclaimed(root, noteBox), true, "xyflow's node wrapper");
  });

  it("leaves it where the user has put it since", () => {
    assert.equal(m.focusUnclaimed(root, field), false, "another field");
    assert.equal(m.focusUnclaimed(root, menuItem), false, "a menu inside the editor");
    assert.equal(m.focusUnclaimed(root, editor), false, "it already has it");
    assert.equal(m.focusUnclaimed(null, field), false);
  });
});

describe("where a connection ends", () => {
  const drop = (o: Partial<Parameters<typeof m.dropDecision>[0]>) =>
    m.dropDecision({ connected: false, source: "a", hit: null, onBoard: true, ...o });

  it("leaves a connection xyflow already made (it ended on a strip)", () => {
    assert.deepEqual(drop({ connected: true, hit: "b" }), { kind: "done" });
    assert.deepEqual(drop({ connected: true, hit: null }), { kind: "done" });
  });

  it("connects to another item dropped anywhere on its body", () => {
    assert.deepEqual(drop({ hit: "b" }), { kind: "connect", target: "b" });
  });

  it("asks what to create when let go of on the empty board", () => {
    assert.deepEqual(drop({}), { kind: "menu" });
  });

  it("drops it back on its own item, off the board, or without a source", () => {
    assert.deepEqual(drop({ hit: "a" }), { kind: "cancel" });
    assert.deepEqual(drop({ onBoard: false }), { kind: "cancel" });
    assert.deepEqual(drop({ source: null }), { kind: "cancel" });
  });

  it("reads the end point of a mouse or a touch", () => {
    assert.deepEqual(m.eventPoint({ clientX: 10, clientY: 20 }), { x: 10, y: 20 });
    assert.deepEqual(m.eventPoint({ changedTouches: [{ clientX: 3, clientY: 4 }] }), { x: 3, y: 4 });
    assert.deepEqual(m.eventPoint({ clientX: 1, clientY: 2, changedTouches: [] }), { x: 1, y: 2 });
    assert.equal(m.eventPoint({}), null);
    assert.equal(m.eventPoint(null), null);
  });
});

describe("a click on a day", () => {
  // October 2026 starts on a Thursday: its five-row grid opens on Monday 28 September and runs to
  // Sunday 1 November. The week of Monday 5 October.
  const month = t.pageFor("month", new Date(2026, 9, 14));
  const week = t.pageFor("week", new Date(2026, 9, 7));
  const day = t.pageFor("day", new Date(2026, 9, 14));
  const monthLayout = t.templateFor(month);
  const weekLayout = t.templateFor(week);
  const dayLayout = t.templateFor(day);
  const centre = (layout: typeof monthLayout, key: string) => {
    const c = layout.cells.find((x) => x.day === key)!;
    return { x: c.x + c.w / 2, y: c.y + c.h / 2 };
  };
  const dayIn = (page: typeof month, layout: typeof monthLayout, p: { x: number; y: number }) => t.dayAt(page, layout, p.x, p.y);

  const base: Parameters<typeof m.boardClick>[0] = {
    view: "month",
    tool: "hand",
    double: false,
    target: "board",
    day: "2026-10-14",
    moved: false,
    count: 1,
    modifier: false,
    spacePan: false,
    busy: false,
    ownPresses: true,
  };
  const click = (o: Partial<typeof base>) => m.boardClick({ ...base, ...o });

  it("tells a click from a drag by how far the press travelled", () => {
    const at = { x: 100, y: 100 };
    assert.equal(m.CLICK_SLOP_PX, 4);
    assert.equal(m.movedPast(at, at), false);
    assert.equal(m.movedPast(at, { x: 103, y: 102 }), false, "a trackpad wobble is still a click");
    assert.equal(m.movedPast(at, { x: 104, y: 100 }), false, "exactly the allowance");
    assert.equal(m.movedPast(at, { x: 104, y: 101 }), true);
    assert.equal(m.movedPast(at, { x: 60, y: 100 }), true, "a pan");
    assert.equal(m.movedPast(null, at), false, "no press seen: xyflow already drops a click after a pan");
    assert.equal(m.movedPast(at, { x: 110, y: 100 }, 20), false, "another allowance");
  });

  it("tells what a click landed on: a control, an item, the board, or something else", () => {
    // closest() as the browser answers it, for an element inside `inside`.
    const el = (inside: string[], classes: string[] = []) => ({
      closest: (sel: string) => (sel.split(",").some((s) => inside.includes(s.trim())) ? {} : null),
      classList: { contains: (c: string) => classes.includes(c) },
    });
    assert.equal(m.clickTarget(el(["button"])), "control", "a day number or a note line");
    assert.equal(m.clickTarget(el(["button", ".react-flow__node"])), "control", "a note's checkbox");
    assert.equal(m.clickTarget(el([".react-flow__node"])), "item");
    assert.equal(m.clickTarget(el([".react-flow__edge"])), "item", "a connector");
    assert.equal(m.clickTarget(el([".react-flow__edgelabel-renderer"])), "item", "a connector's label");
    assert.equal(m.clickTarget(el([".react-flow__nodesselection"])), "item", "a multi-selection's box");
    assert.equal(m.clickTarget(el([], ["react-flow__pane", "draggable"])), "board", "the paper, any day cell");
    assert.equal(m.clickTarget(el([])), "other", "the rail, a toast");
    assert.equal(m.clickTarget(null), "other");
    assert.equal(m.clickTarget({}), "other", "a text node or a document has no closest()");
  });

  it("finds the day under any point of its cell, the greyed days included", () => {
    assert.equal(dayIn(month, monthLayout, centre(monthLayout, "2026-10-14")), "2026-10-14");
    const c = monthLayout.cells.find((x) => x.day === "2026-10-14")!;
    assert.equal(t.dayAt(month, monthLayout, c.x + 1, c.y + 1), "2026-10-14", "the cell's corner, by its number");
    assert.equal(t.dayAt(month, monthLayout, c.x + c.w - 1, c.y + c.h - 1), "2026-10-14", "the far corner");
    assert.equal(dayIn(month, monthLayout, centre(monthLayout, "2026-09-28")), "2026-09-28", "September's tail");
    assert.equal(dayIn(month, monthLayout, centre(monthLayout, "2026-11-01")), "2026-11-01", "November's head");
    assert.equal(monthLayout.cells.find((x) => x.day === "2026-11-01")!.inPeriod, false);
    assert.equal(monthLayout.cells.length, 35);
    assert.equal(t.dayAt(month, monthLayout, 500, 40), null, "the title band");
    assert.equal(t.dayAt(month, monthLayout, -200, 400), null, "the board beside the page");
    // A week's column runs from the weekday heading to the bottom of the page.
    const sat = weekLayout.cells.find((x) => x.day === "2026-10-10")!;
    assert.equal(t.dayAt(week, weekLayout, sat.x + 10, sat.y + 10), "2026-10-10", "the weekday heading");
    assert.equal(t.dayAt(week, weekLayout, sat.x + 10, sat.y + sat.h - 10), "2026-10-10");
  });

  it("opens the day from a plain click on a month or a week, under the hand and under Select", () => {
    for (const view of ["month", "week"] as const) {
      for (const tool of ["hand", "select"] as const) {
        assert.deepEqual(click({ view, tool, day: "2026-10-07" }), { kind: "open", day: "2026-10-07" }, `${view} ${tool}`);
      }
    }
    assert.deepEqual(click({ day: "2026-11-01" }), { kind: "open", day: "2026-11-01" }, "a greyed day of the next month");
  });

  it("does not open a day from a pan, or from a press that selects or pans whatever is under it", () => {
    assert.deepEqual(click({ moved: true }), { kind: "none" }, "a drag from a cell pans and stays");
    assert.deepEqual(click({ modifier: true }), { kind: "none" }, "Shift/⌘ + drag selects several");
    assert.deepEqual(click({ spacePan: true }), { kind: "none" });
  });

  it("leaves items, connectors, day numbers, note lines and the rest their own clicks", () => {
    for (const target of ["item", "control", "other"] as const) assert.deepEqual(click({ target }), { kind: "none" }, target);
    assert.deepEqual(click({ day: null }), { kind: "none" }, "the title band, or the board round the page");
  });

  it("leaves the click to a placing or drawing tool (N, then click a day, places a note there)", () => {
    for (const tool of ["note", "sticky", "text", "shape", "sticker", "doc", "image", "pen", "highlighter", "eraser", "connector"] as const) {
      assert.deepEqual(click({ tool }), { kind: "none" }, tool);
      assert.equal(m.opensDayOnClick({ view: "month", tool, busy: false, spacePan: false }), false, tool);
    }
  });

  it("first puts away a selection, a note being written or an open menu — then a click opens the day", () => {
    assert.deepEqual(click({ busy: true }), { kind: "none" });
    assert.deepEqual(click({ busy: false }), { kind: "open", day: "2026-10-14" });
  });

  it("opens the day once from a double-click: its second click is left to the double-click", () => {
    assert.deepEqual(click({ count: 2 }), { kind: "none" });
    assert.deepEqual(click({ double: true, count: 2 }), { kind: "open", day: "2026-10-14" });
    // A double-click opens the day even when its first click only put something away.
    assert.deepEqual(click({ double: true, busy: true }), { kind: "open", day: "2026-10-14" });
    assert.deepEqual(click({ double: true, moved: true }), { kind: "none" });
    assert.deepEqual(click({ double: true, target: "item" }), { kind: "none" }, "a double-click on a note edits it");
  });

  it("never writes a note on a month or week page", () => {
    for (const view of ["month", "week"] as const) {
      for (const double of [false, true]) {
        for (const busy of [false, true]) assert.notEqual(click({ view, double, busy }).kind, "note", `${view} double=${double} busy=${busy}`);
      }
    }
  });

  it("writes a note from a double-click on a day page, and does nothing on a single click there", () => {
    const at = centre(dayLayout, day.key);
    const onDay = { view: "day" as const, day: dayIn(day, dayLayout, at) };
    assert.equal(onDay.day, day.key, "a day page owns everything on it");
    assert.deepEqual(click({ ...onDay, double: true }), { kind: "note" });
    assert.deepEqual(click({ ...onDay, double: true, busy: true }), { kind: "note" }, "with an item selected, as before");
    assert.deepEqual(click({ ...onDay }), { kind: "none" });
    assert.deepEqual(click({ ...onDay, double: true, target: "item" }), { kind: "none" });
    assert.deepEqual(click({ ...onDay, double: true, tool: "pen" }), { kind: "none" });
  });

  it("does not let a day page take the double-click whose first click opened it", () => {
    // Click 1 opened the day on the month page; click 2 lands on the new day page's board.
    assert.deepEqual(click({ view: "day", day: day.key, double: true, ownPresses: false }), { kind: "none" });
    assert.deepEqual(click({ double: true, ownPresses: false }), { kind: "none" });
  });

  it("lights the day under the pointer exactly when a click there would open it", () => {
    const on = (o: Partial<Parameters<typeof m.opensDayOnClick>[0]>) => m.opensDayOnClick({ view: "month", tool: "hand", busy: false, spacePan: false, ...o });
    assert.equal(on({}), true);
    assert.equal(on({ view: "week", tool: "select" }), true);
    assert.equal(on({ view: "day" }), false, "a day page is the day");
    assert.equal(on({ busy: true }), false);
    assert.equal(on({ spacePan: true }), false);
    for (const view of ["month", "week", "day"] as const) {
      for (const tool of ["hand", "select", "note"] as const) {
        for (const busy of [false, true]) {
          const lit = on({ view, tool, busy });
          const opens = click({ view, tool, busy, day: "2026-10-14" }).kind === "open";
          assert.equal(lit, opens, `${view} ${tool} busy=${busy}`);
        }
      }
    }
  });
});
