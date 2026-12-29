// useVisit: the old state must be gone in the very render where the key changes, not one later (a button
// for the old one could be pressed in between), and an old visit can never change a newer one.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { Page } from "@/components/aivis/__tests__/pageRunner";
import { useVisit, type Visit } from "../useVisit";

interface Held {
  about: string | null;
  presses: number;
}
const START: Held = { about: null, presses: 0 };

/** A component that uses it. `renders` has the key and the state of every single render. */
async function start(first: string) {
  const { useSyncExternalStore } = await import("react");
  let key = first;
  const listeners = new Set<() => void>();
  const subscribe = (tell: () => void) => {
    listeners.add(tell);
    return () => void listeners.delete(tell);
  };
  const renders: [key: string, about: string | null][] = [];
  const visits: Visit<Held>[] = [];
  const Test = () => {
    const now = useSyncExternalStore(subscribe, () => key, () => key);
    const visit = useVisit(now, START);
    renders.push([now, visit.state.about]);
    visits.push(visit);
    return null;
  };
  const page = new Page(createElement(Test));
  await page.settle();
  return {
    page,
    renders,
    now: () => visits[visits.length - 1],
    async to(next: string) {
      key = next;
      for (const tell of [...listeners]) tell();
      await page.settle();
    },
  };
}

describe("state that belongs to one visit", () => {
  it("is cleared in the same render as its key changes", async () => {
    const t = await start("a");
    t.now().update({ about: "a" });
    await t.page.settle();
    assert.equal(t.now().state.about, "a");
    // Nothing is loaded or changed for the new one, so only the render itself can clear it.
    await t.to("b");
    assert.ok(t.renders.some(([key]) => key === "b"));
    assert.deepEqual(t.renders.filter(([key, about]) => about !== null && about !== key), []);
    assert.deepEqual(t.now().state, START);
    t.page.close();
  });

  it("can't be changed by an earlier visit, even to the same thing (A, B, then A)", async () => {
    const t = await start("a");
    const first = t.now();
    first.update({ about: "a" });
    await t.to("b");
    const second = t.now();
    await t.to("a");
    const third = t.now();
    assert.deepEqual([first.isCurrent(), second.isCurrent(), third.isCurrent()], [false, false, true]);
    third.update({ about: "a", presses: 3 });
    await t.page.settle();
    for (const old of [first, second]) {
      old.update({ presses: 99 });
      old.update(() => ({ presses: 99 }));
    }
    await t.page.settle();
    assert.deepEqual(t.now().state, { about: "a", presses: 3 });
    assert.equal(t.now().update, third.update, "they stay the same for a whole visit");
    t.page.close();
  });

  it("isn't shown when an earlier visit changes it before the new one has any", async () => {
    const t = await start("a");
    const first = t.now();
    await t.to("b");
    first.update({ about: "a", presses: 1 });
    await t.page.settle();
    assert.deepEqual(t.now().state, START);
    t.now().update((now) => ({ presses: now.presses + 1 }));
    await t.page.settle();
    assert.deepEqual(t.now().state, { about: null, presses: 1 }, "it starts from the beginning, not from the old one");
    assert.deepEqual(START, { about: null, presses: 0 });
    t.page.close();
    assert.equal(t.now().isCurrent(), false, "nor is it current once the page is closed");
  });
});
