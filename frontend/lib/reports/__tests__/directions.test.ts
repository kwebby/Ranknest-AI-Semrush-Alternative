// What the Client report sheet remembers between reports (lib/reports/audit/directions
// recallDirections / rememberDirections): the style per property, "Prepared for" and the writer
// notes only per property AND audited domain. Storage is a Map standing in for localStorage.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultDirections,
  directionsSiteKey,
  directionsStyleKey,
  recallDirections,
  rememberDirections,
  type DirectionsStore,
  type ReportDirections,
} from "../audit/directions";

function memoryStore(seed: Record<string, string> = {}): DirectionsStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

const PROPERTY = "sc-domain:agency.example";
const forA: ReportDirections = {
  ...defaultDirections(),
  clientName: "A Corp",
  notes: "A is relaunching the blog in March.",
  audience: "marketing",
  depth: "full",
  appendix: true,
  tone: "friendly",
  language: "German",
  pageSize: "Letter",
  builtIn: true,
};

describe("remembered directions", () => {
  it("the same site starts where the last report ended, all of it", () => {
    const store = memoryStore();
    rememberDirections(store, PROPERTY, "prospect-a.example", forA);
    const back = recallDirections(store, PROPERTY, "prospect-a.example")!;
    assert.equal(back.clientName, "A Corp");
    assert.equal(back.notes, "A is relaunching the blog in March.");
    assert.equal(back.audience, "marketing");
    assert.equal(back.builtIn, undefined, "the built-in choice is per report, never remembered");
    assert.equal(recallDirections(store, PROPERTY, "https://www.Prospect-A.example/")?.clientName, "A Corp", "the same domain, however spelt");
  });

  it("another domain under the same property keeps the style, never A's name or notes", () => {
    const store = memoryStore();
    rememberDirections(store, PROPERTY, "prospect-a.example", forA);
    const b = recallDirections(store, PROPERTY, "prospect-b.example")!;
    assert.equal(b.clientName, undefined);
    assert.equal(b.notes, undefined);
    assert.equal(b.audience, "marketing");
    assert.equal(b.depth, "full");
    assert.equal(b.tone, "friendly");
    assert.equal(b.language, "German");
    assert.equal(b.pageSize, "Letter");
    assert.ok(!JSON.stringify([...store.data.entries()].filter(([k]) => k === directionsStyleKey(PROPERTY))).includes("A Corp"));
  });

  it("General (no property) is one property like any other: domains still kept apart", () => {
    const store = memoryStore();
    rememberDirections(store, null, "prospect-a.example", forA);
    assert.equal(recallDirections(store, null, "prospect-a.example")?.clientName, "A Corp");
    assert.equal(recallDirections(store, null, "prospect-b.example")?.clientName, undefined);
    assert.equal(recallDirections(store, "sc-domain:other.example", "prospect-a.example"), null, "nothing from another property");
  });

  it("directions kept before (per property only) lend their style, not their name or notes", () => {
    const store = memoryStore({ [`ranknest.reportDirections.v1:${PROPERTY}`]: JSON.stringify({ ...forA, builtIn: undefined }) });
    const b = recallDirections(store, PROPERTY, "prospect-b.example")!;
    assert.equal(b.clientName, undefined);
    assert.equal(b.notes, undefined);
    assert.equal(b.audience, "marketing");
  });

  it("broken or refused storage: nothing remembered, nothing thrown", () => {
    const broken = memoryStore({ [directionsSiteKey(PROPERTY, "a.example")]: "{not json", [directionsStyleKey(PROPERTY)]: "[1,2]" });
    assert.equal(recallDirections(broken, PROPERTY, "a.example"), null);
    const refusing: DirectionsStore = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    assert.equal(recallDirections(refusing, PROPERTY, "a.example"), null);
    assert.doesNotThrow(() => rememberDirections(refusing, PROPERTY, "a.example", forA));
  });
});
