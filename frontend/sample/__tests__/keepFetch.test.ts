import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keepFetch } from "../keepFetch";

type Fetch = typeof globalThis.fetch;
type Wrapped = Fetch & { __nextPatched?: boolean };
const named = (name: string) => (async () => new Response(name)) as unknown as Wrapped;
const says = async (f: Fetch) => (await f("https://service.example/")).text();
/** What Next's patchFetch does: wraps whatever fetch is at that moment, and marks the result. */
const nextWraps = (holder: { fetch: Fetch }) => {
  const inner = holder.fetch, wrapper = ((...a: Parameters<Fetch>) => inner(...a)) as Wrapped;
  wrapper.__nextPatched = true;
  holder.fetch = wrapper;
  return wrapper;
};

describe("keepFetch", () => {
  it("survives the fetch Next saved at startup being put back, however many times", async () => {
    const real = named("REAL"), holder = { fetch: real as Fetch };
    keepFetch(named("ours"), holder);
    assert.equal(await says(holder.fetch), "ours");
    for (let i = 0; i < 5; i += 1) {
      const wrapper = nextWraps(holder); // a route loads
      assert.equal(holder.fetch, wrapper, "Next's own wrapper is kept, so its caching still works");
      assert.equal(await says(holder.fetch), "ours");
      holder.fetch = real; // a file changes: resetFetch()
      assert.equal(await says(holder.fetch), "ours");
    }
  });

  it("never goes back to a wrapper made around the real fetch before it started", async () => {
    const holder = { fetch: named("REAL") as Fetch }, old = nextWraps(holder);
    keepFetch(named("ours"), holder);
    holder.fetch = old;
    assert.equal(await says(holder.fetch), "ours");
  });

  it("anything else gives ours back, and it can't be removed or redefined", async () => {
    const holder = { fetch: named("REAL") as Fetch };
    keepFetch(named("ours"), holder);
    for (const other of [named("another"), undefined, null, "text", {}]) {
      (holder as { fetch: unknown }).fetch = other;
      assert.equal(await says(holder.fetch), "ours");
    }
    assert.throws(() => Object.defineProperty(holder, "fetch", { value: named("REAL") }), TypeError);
    assert.throws(() => { "use strict"; delete (holder as { fetch?: Fetch }).fetch; }, TypeError);
    assert.equal(await says(holder.fetch), "ours");
  });
});
