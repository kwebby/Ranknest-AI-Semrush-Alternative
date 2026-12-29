import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { length, link, node, stage, type Stage } from "./stage";

let s: Stage;

const DAY = 86_400_000;
/** Midday, some days into June 2026. */
const day = (n: number) => new Date(2026, 5, 1 + n, 12).getTime();
/** The places of every node mark in a frame, in order. */
const places = (stageNow: Stage) => JSON.stringify(stageNow.draw().fills.map(([x, y]) => [x.toFixed(6), y.toFixed(6)]));
const grid = (n: number) => Array.from({ length: n }, (_, i) => node(`n${i}`));
const ring = (n: number) => Array.from({ length: n }, (_, i) => link(`n${i}`, `n${(i + 1) % n}`));

describe("the graph engine", () => {
  // In here, not at the top: every test file runs in one process, and this must not run after theirs.
  afterEach(() => s.done());

  describe("a highlighted link that grew in", () => {
    // The bug: a link that grew from its target was drawn from that end for good, so highlighting it
    // (which ends its line at the arrowhead, by the target) drew it from the target to the target.
    const cases = [
      { name: "the newcomer points at a node already there", from: "new", to: "old" },
      { name: "a node already there points at the newcomer", from: "old", to: "new" },
    ];
    for (const { name, from, to } of cases) {
      it(`runs all the way between its nodes: ${name}`, () => {
        s = stage();
        const there = [node("old"), node("other")];
        s.engine.sync(there, []);
        s.frames(200);
        s.engine.sync([...there, node("new")], [link(from, to, { kind: "derived", directed: true })]);
        s.frames(200);
        s.props.current = { ...s.props.current, selectedId: "new" };
        const lit = s.draw().lines.filter((l) => l.alpha === 0.9);
        assert.equal(lit.length, 1, "one highlighted line");
        // The two nodes settle about 80 apart.
        assert.ok(length(lit[0]) > 40, `the line is ${length(lit[0]).toFixed(1)} long`);
      });
    }

    it("also when it was still growing as motion was switched off", () => {
      s = stage();
      const there = [node("old"), node("other")];
      s.engine.sync(there, []);
      s.frames(200);
      s.engine.sync([...there, node("new")], [link("new", "old", { kind: "derived", directed: true })]);
      s.frames(60); // past the spreading out, before anything else
      s.setReduced(true);
      s.props.current = { ...s.props.current, selectedId: "new" };
      const lit = s.draw().lines.filter((l) => l.alpha === 0.9);
      assert.equal(lit.length, 1);
      assert.ok(length(lit[0]) > 40, `the line is ${length(lit[0]).toFixed(1)} long`);
    });
  });

  describe("moving", () => {
    it("drifts and sends signals while it plays, and reports them", () => {
      s = stage({ motion: { signals: true } });
      s.engine.sync(grid(30), ring(30));
      s.frames(600);
      const before = places(s);
      s.frames(30);
      assert.notEqual(places(s), before);
      const r = s.readings.get();
      assert.equal(r.nodes, 30);
      assert.equal(r.links, 30);
      assert.equal(r.fps, 60);
      assert.ok(r.signals > 60 && r.signals < 200, `${r.signals} signals a minute`);
    });

    it("pauses at once, stops asking for frames, and goes on from the same place", () => {
      s = stage({ motion: { signals: true } });
      s.engine.sync(grid(30), ring(30));
      s.frames(400);
      s.setMotion({ play: false });
      const still = places(s);
      s.frames(60);
      assert.equal(s.awake(), false, "a paused graph costs no frames");
      const count = s.drawn();
      s.frames(60);
      assert.equal(s.drawn(), count);
      assert.equal(places(s), still);
      s.setMotion({ play: true });
      assert.equal(s.awake(), true);
      s.frames(60);
      assert.notEqual(places(s), still);
    });

    it("runs the animation at half and double speed", () => {
      // A newcomer takes 0.7 s to grow at normal speed. Until then its new link is shorter.
      const grownAfter = (speed: 0.5 | 1 | 2) => {
        const st = stage({ motion: { speed } });
        st.engine.sync(grid(3), []);
        st.frames(300);
        st.engine.sync([...grid(3), node("new")], [link("n0", "new")]);
        let n = 0;
        // The link is drawn part of the way until it has grown.
        for (; n < 300; n += 1) {
          const frame = st.draw();
          const [line] = frame.lines;
          const end = line && frame.fills.some(([x, y]) => Math.hypot(x - line.to[0], y - line.to[1]) < 0.001);
          if (end) break;
        }
        st.done();
        return n;
      };
      const normal = grownAfter(1);
      assert.ok(Math.abs(grownAfter(0.5) / normal - 2) < 0.15);
      assert.ok(Math.abs(grownAfter(2) / normal - 0.5) < 0.1);
      s = stage();
    });

    it("stops completely in a hidden tab and when scrolled out of view", () => {
      s = stage({ motion: { signals: true } });
      s.engine.sync(grid(10), ring(10));
      s.frames(60);
      s.setHidden(true);
      assert.equal(s.awake(), false);
      const count = s.drawn();
      s.engine.invalidate();
      s.frames(60);
      assert.equal(s.drawn(), count, "nothing is drawn in a hidden tab");
      s.setHidden(false);
      assert.equal(s.awake(), true);
      s.frames(5);
      s.setOnScreen(false);
      assert.equal(s.awake(), false);
      s.engine.sync(grid(12), ring(10));
      assert.equal(s.awake(), false, "new data doesn't wake it");
      s.setOnScreen(true);
      assert.equal(s.awake(), true);
    });

    it("keeps going when its window never had a size", () => {
      s = stage();
      s.engine.sync([], []);
      s.engine.zoomToFit();
      s.engine.focusNode("nothing");
      s.frames(10);
      assert.equal(s.readings.get().nodes, 0);
    });
  });

  describe("drawing a paused graph again", () => {
    // The page draws it again whenever it updates, such as after each check for new items.
    const same = (what: string) => {
      const first = JSON.stringify(s.draw());
      for (let i = 0; i < 10; i += 1) {
        s.frames(5);
        assert.equal(JSON.stringify(s.draw()), first, `${what}: drawing ${i + 2} is different`);
      }
      assert.equal(s.awake(), false, `${what}: and it goes back to sleep`);
    };

    for (const cloud of [true, false]) {
      it(`changes nothing: every drawing call is the same, glows included (cloud ${cloud ? "on" : "off"})`, () => {
        s = stage({ motion: { signals: true, cloud } });
        s.engine.sync(grid(30), ring(30));
        s.frames(400);
        s.setMotion({ play: false });
        s.frames(60);
        assert.ok(s.draw().calls.some((c) => c.startsWith(cloud ? "drawImage(" : "fill(")), "the nodes are drawn");
        same("as it is");
        s.props.current = { ...s.props.current, selectedId: "n3" };
        s.draw();
        s.frames(120);
        same("with a node selected");
        s.props.current = { ...s.props.current, selectedId: null, highlight: new Set(["n5", "n6"]) };
        s.draw();
        s.frames(120);
        same("with search matches");
      });
    }

    it("finishes a fade it was paused in the middle of, and then changes nothing", () => {
      s = stage({ motion: { signals: true } });
      s.engine.sync(grid(30), ring(30));
      s.frames(400);
      s.props.current = { ...s.props.current, selectedId: "n3" };
      s.draw();
      s.frames(2);
      s.setMotion({ play: false });
      assert.equal(s.awake(), true, "the fade is still going");
      s.frames(120);
      assert.equal(s.awake(), false, "it finishes by itself");
      same("after the fade");
    });
  });

  describe("with reduced motion", () => {
    it("lays everything out unseen, then nothing moves", () => {
      s = stage({ reduced: true, motion: { signals: true, lean: true } });
      s.engine.sync(grid(60), ring(60));
      // The stand-in clock doesn't move while the engine works, so it all settles in the first go.
      const first = places(s);
      assert.equal(JSON.parse(first).length >= 60, true);
      s.frames(120);
      assert.equal(places(s), first);
      s.frames(10);
      assert.equal(s.awake(), false);
      s.frames(20);
      const r = s.readings.get();
      assert.equal(r.fps, 0);
      assert.equal(r.signals, 0);
    });

    it("stops at once when it's switched on, and the replay can't start", () => {
      s = stage({ motion: { signals: true } });
      s.engine.sync([node("a", { at: day(0) }), node("b", { at: day(3) })], [link("a", "b")]);
      s.frames(100);
      s.setReduced(true);
      const first = places(s);
      s.engine.replay();
      s.frames(120);
      assert.equal(places(s), first);
      assert.equal(s.readings.get().growing, false);
      assert.equal(s.readings.get().still, true);
    });

    it("the timeline hides later nodes and leaves the rest where they are", () => {
      s = stage({ reduced: true });
      const all = Array.from({ length: 10 }, (_, i) => node(`n${i}`, { at: day(i) }));
      s.engine.sync(all, ring(10));
      s.frames(5);
      const everything = JSON.parse(places(s)) as string[][];
      s.engine.setDay(4);
      assert.equal(s.readings.get().nodes, 4);
      const early = JSON.parse(places(s)) as string[][];
      assert.equal(early.length, (everything.length / 10) * 4);
      for (const at of early) assert.ok(everything.some((e) => e.join() === at.join()), "a node moved");
      s.engine.setDay(null);
      assert.equal(places(s), JSON.stringify(everything));
    });
  });

  describe("the growth timeline", () => {
    const all = Array.from({ length: 40 }, (_, i) => node(`n${i}`, { at: day(0) + i * DAY }));

    it("shows what was there on a day, and Live brings it all back", () => {
      s = stage();
      s.engine.sync(all, ring(40));
      s.frames(60);
      assert.equal(s.readings.get().span?.days, 40);
      s.engine.setDay(10);
      assert.deepEqual([s.readings.get().nodes, s.readings.get().day], [10, 10]);
      s.engine.setDay(40);
      assert.deepEqual([s.readings.get().nodes, s.readings.get().day], [40, null]);
      s.engine.setDay(3);
      s.engine.setDay(null);
      assert.deepEqual([s.readings.get().nodes, s.readings.get().day], [40, null]);
    });

    it("replays from nothing to now, in date order, and can be paused on the way", () => {
      s = stage();
      s.engine.sync(all, ring(40));
      s.frames(60);
      s.engine.replay();
      assert.deepEqual([s.readings.get().nodes, s.readings.get().growing], [0, true]);
      s.frames(480); // half of the 16 seconds
      const half = s.readings.get();
      assert.ok(half.nodes > 14 && half.nodes < 26, `${half.nodes} nodes half-way`);
      s.setMotion({ play: false });
      s.frames(200);
      assert.equal(s.awake(), false, "a paused replay costs no frames");
      assert.equal(s.readings.get().nodes, half.nodes);
      s.setMotion({ play: true });
      s.frames(520);
      const end = s.readings.get();
      assert.deepEqual([end.nodes, end.day, end.growing], [40, null, false]);
    });

    it("while paused, a node that goes and comes back returns to the same place", () => {
      s = stage();
      s.engine.sync(all, ring(40));
      s.frames(300);
      s.setMotion({ play: false });
      const before = JSON.parse(places(s)) as string[][];
      s.engine.setDay(5);
      assert.equal((JSON.parse(places(s)) as string[][]).length < before.length, true);
      s.engine.setDay(null);
      const after = JSON.parse(places(s)) as string[][];
      assert.deepEqual(after.map((p) => p.join()).sort(), before.map((p) => p.join()).sort());
    });

    it("takes in new data without leaving the day being shown", () => {
      s = stage();
      s.engine.sync(all, ring(40));
      s.frames(60);
      s.engine.setDay(10);
      s.engine.sync([...all, node("late", { at: day(0) + 41 * DAY })], ring(40));
      s.frames(20);
      assert.equal(s.readings.get().nodes, 10);
      s.engine.setDay(null);
      assert.equal(s.readings.get().nodes, 41);
    });

    it("jumping to a node that isn't there yet goes back to now", () => {
      s = stage();
      s.engine.sync(all, ring(40));
      s.frames(60);
      s.engine.setDay(2);
      s.engine.focusNode("n30");
      assert.deepEqual([s.readings.get().nodes, s.readings.get().day], [40, null]);
    });

    it("isn't offered when a node has no date", () => {
      s = stage();
      s.engine.sync([...all, node("undated")], ring(40));
      s.frames(30);
      assert.equal(s.readings.get().span, null);
      s.engine.setDay(3);
      s.engine.replay();
      s.frames(30);
      assert.equal(s.readings.get().nodes, 41);
    });
  });

  describe("naming and keys", () => {
    it("names the selected node, with its kind and its links", () => {
      s = stage({ props: { groupLabels: { g: "Topic" } }, motion: { labels: false } });
      s.engine.sync([node("tents"), node("stoves"), node("boots")], [link("tents", "stoves"), link("tents", "boots"), link("tents", "boots", { kind: "similar" })]);
      s.frames(60);
      assert.deepEqual(s.draw().texts, [], "Labels is off");
      s.props.current = { ...s.props.current, selectedId: "tents" };
      assert.deepEqual(s.draw().texts, ["tents", "Topic, 2 links"]);
      s.setMotion({ labels: true });
      assert.ok(s.draw().texts.includes("boots"));
    });

    it("Escape clears the selection, and the arrow keys and zoom keys move the view", () => {
      const picked: (string | null)[] = [];
      s = stage({ props: { selectedId: "n0", onSelect: (id) => picked.push(id) } });
      s.engine.sync(grid(5), ring(5));
      s.frames(60);
      s.key("Escape");
      assert.deepEqual(picked, [null]);
      const before = s.readings.get().zoom;
      s.key("+");
      s.frames(30);
      assert.ok(s.readings.get().zoom > before);
      s.key("ArrowLeft");
      s.key("f");
      s.frames(60);
    });
  });
});
