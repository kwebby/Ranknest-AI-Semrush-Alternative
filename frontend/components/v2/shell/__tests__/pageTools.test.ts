// What a page puts in the floating toolbar (../pageTools): the toolbar is told only about real
// changes (so no render loop is possible), handlers are always the page's latest, the newest entry
// wins for each part, and everything goes when its page closes.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

const P = await import("../pageTools");
type Props = import("../pageTools").PageToolsProps;

const Icon = () => null;
const remove: (() => void)[] = [];
/** A page: `props` can be replaced, as on a new render. */
function page(props: Props) {
  const state = { props };
  const off = P.addPageTools(() => state.props);
  remove.push(off);
  return { close: off, render: (next: Props) => ((state.props = next), P.refreshPageTools()) };
}

describe("page tools", () => {
  beforeEach(() => {
    for (const off of remove.splice(0)) off();
  });

  it("start empty, and are empty again once the page closes", () => {
    const empty = P.readPageTools();
    assert.deepEqual(empty, { views: [], view: null, canExport: false, exportLabel: "Export", exporting: false, bar: true, cornerBottom: null, cornerRight: null });
    const p = page({ views: [{ value: "a", label: "A" }], view: "a", onExport: () => {}, exportLabel: "Export CSV", ask: "Why?", bar: false, corner: 74 });
    assert.equal(P.readPageTools().exportLabel, "Export CSV");
    assert.deepEqual([P.readPageTools().bar, P.readPageTools().cornerBottom, P.readPageTools().cornerRight], [false, 74, null]);
    assert.equal(P.pageQuestion(), "Why?");
    p.close();
    assert.deepEqual(P.readPageTools(), empty);
    assert.equal(P.pageQuestion(), null);
    P.pickView("a");
    P.runExport();
  });

  it("keep the same object until something shown changes, whatever new arrays and functions a render passes", () => {
    const props = (view: string): Props => ({ views: [{ value: "a", label: "A", icon: Icon }, { value: "b", label: "B" }], view, onView: () => {}, onExport: () => {}, ask: () => `About ${Math.random()}` });
    const p = page(props("a"));
    const first = P.readPageTools();
    for (let i = 0; i < 50; i += 1) p.render(props("a"));
    assert.equal(P.readPageTools(), first);
    p.render(props("b"));
    assert.equal(P.readPageTools().view, "b");
    assert.equal(P.readPageTools().views, first.views, "the same views keep the same list");
    p.render({ ...props("b"), exporting: true });
    assert.equal(P.readPageTools().exporting, true);
  });

  it("call the page's latest handlers", () => {
    const calls: string[] = [];
    const p = page({ views: [], onView: (v) => calls.push(`old ${v}`), onExport: () => calls.push("old export"), ask: "old" });
    p.render({ views: [], onView: (v) => calls.push(`new ${v}`), onExport: () => calls.push("new export"), ask: () => "  new  " });
    P.pickView("a");
    P.runExport();
    assert.deepEqual(calls, ["new a", "new export"]);
    assert.equal(P.pageQuestion(), "new");
  });

  it("never start a second export, and open the chat even when the question fails", () => {
    let runs = 0;
    const p = page({ onExport: () => (runs += 1), exporting: true });
    P.runExport();
    assert.equal(runs, 0);
    p.render({ ask: () => { throw new Error("not ready"); } });
    assert.equal(P.pageQuestion(), null);
    p.render({ ask: () => null });
    assert.equal(P.pageQuestion(), null);
  });

  it("use the newest entry for each part, and the older one again when it closes", () => {
    page({ onExport: () => {}, exportLabel: "Export report", views: [{ value: "page", label: "Page" }], view: "page", ask: "Page?" });
    const tab = page({ views: [{ value: "map", label: "Map" }, { value: "list", label: "List" }], view: "map" });
    assert.deepEqual(P.readPageTools().views.map((v) => v.value), ["map", "list"]);
    assert.equal(P.readPageTools().exportLabel, "Export report");
    assert.equal(P.pageQuestion(), "Page?");
    tab.close();
    assert.deepEqual([P.readPageTools().view, P.readPageTools().views.length], ["page", 1]);
  });

  it("move the corner buttons only where a page asks, on its own or with bar={false}", () => {
    const corner = () => [P.readPageTools().cornerBottom, P.readPageTools().cornerRight];
    const p = page({ corner: 240 }); // Planner and AI Flow's canvas don't set `bar`
    assert.deepEqual([corner(), P.readPageTools().bar], [[240, null], true]);
    p.render({ corner: { right: 376 } });
    assert.deepEqual(corner(), [null, 376]);
    const before = P.readPageTools();
    p.render({ corner: { right: 376 } });
    assert.equal(P.readPageTools(), before, "a new object with the same numbers changes nothing");
    p.render({ corner: { bottom: 0, right: 0 } });
    assert.deepEqual(corner(), [0, 0]);
    const card = page({ corner: 90 });
    assert.deepEqual(corner(), [90, null]);
    card.close();
    assert.deepEqual(corner(), [0, 0], "a closed card gives the page's own place back");
    for (const bad of [Number.NaN, Infinity, -5]) {
      p.render({ corner: bad });
      assert.deepEqual(corner(), [null, null], String(bad));
    }
    p.render({});
    assert.deepEqual(corner(), [null, null]);
  });

  it("follow a page that opens before the old one closes", () => {
    const old = page({ onExport: () => {}, exportLabel: "Old" });
    page({ onExport: () => {}, exportLabel: "New" });
    old.close();
    old.close();
    assert.equal(P.readPageTools().exportLabel, "New");
  });
});
