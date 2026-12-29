// The queue the list's canvas previews read documents through (components/flow/queue).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { createQueue } = await import("../queue");
const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));

describe("the preview queue", () => {
  it("finishes everything, in order, with no more than the limit at once", async () => {
    const inTurn = createQueue(3);
    const started: number[] = [];
    let now = 0;
    let most = 0;
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        inTurn(async () => {
          started.push(i);
          most = Math.max(most, (now += 1));
          await tick(1 + ((i * 7) % 5));
          now -= 1;
          return i;
        }),
      ),
    );
    assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(started, results);
    assert.equal(most, 3);
  });
  it("keeps to the limit when a task is added just as another ends", async () => {
    const inTurn = createQueue(1);
    let now = 0;
    const task = async () => {
      assert.equal((now += 1), 1);
      await tick();
      now -= 1;
    };
    const first = inTurn(task);
    const second = inTurn(task);
    await first;
    await Promise.all([second, inTurn(task), inTurn(task)]);
  });
  it("carries on after one fails", async () => {
    const inTurn = createQueue(1);
    const results = await Promise.allSettled([inTurn(async () => { throw new Error("gone"); }), inTurn(async () => "second"), inTurn(async () => "third")]);
    assert.deepEqual(results.map((r) => r.status), ["rejected", "fulfilled", "fulfilled"]);
    assert.equal(await inTurn(async () => "later"), "later");
  });
});
