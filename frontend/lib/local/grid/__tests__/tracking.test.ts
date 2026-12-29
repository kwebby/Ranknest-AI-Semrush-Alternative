// Tracking: every scanned or checked keyword joins the tracked list (once, whatever its case), "Update
// all" re-scans each at its last settings and leaves out one still running, and the tracking view
// gives each keyword's history and each competitor's metrics on the same scans. Pure functions.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { withTracked, MAX_TRACKED } = await import("../track");
const { planUpdate, trackingOf, DEFAULT_SETTINGS } = await import("../tracking");

const summary = (label: string, status: string, at: string, s: Record<string, unknown> | null) => ({ id: `${label}-${at}`, businessId: "b", kind: "grid" as const, label, status: status as "done", cost: 0, note: null, createdAt: at, finishedAt: at, summary: s });

describe("tracking", () => {
  it("adds keywords once, keeps order, and stops at the limit", () => {
    assert.deepEqual(withTracked(["dentist"], ["Dentist", " emergency  dentist ", "dentist austin", ""]), ["dentist", "emergency dentist", "dentist austin"]);
    const full = Array.from({ length: MAX_TRACKED }, (_, i) => `k${i}`);
    assert.equal(withTracked(full, ["one more"]).length, MAX_TRACKED);
  });

  it("plans Update all at each keyword's last settings, leaving out one still running", () => {
    const runs = [
      summary("dentist", "done", "2026-12-05T10:00:00Z", { size: 5, radiusKm: 3, shape: "square" }),
      summary("emergency dentist", "running", "2026-12-06T10:00:00Z", { size: 9, radiusKm: 5, shape: "circle" }),
      summary("dentist", "done", "2026-12-01T10:00:00Z", { size: 13, radiusKm: 10, shape: "circle" }),
    ];
    const plan = planUpdate(["dentist", "emergency dentist", "kids dentist"], runs, "standard");
    assert.deepEqual(plan.items.map((i) => [i.keyword, i.size, i.radiusKm, i.shape]), [
      ["dentist", 5, 3, "square"],
      ["kids dentist", 5, 3, "square"],
    ], "the latest settings; a never-scanned keyword takes the latest used");
    assert.deepEqual(plan.skipped, [{ keyword: "emergency dentist", why: "a scan of it is still running" }]);
    assert.equal(plan.total, Math.round(2 * 25 * 0.0006 * 1e6) / 1e6);
    assert.deepEqual(planUpdate(["x"], [], "live").items[0], { keyword: "x", ...DEFAULT_SETTINGS, points: 49, price: Math.round(49 * 0.002 * 1e6) / 1e6 });
  });

  it("gives each keyword's history and each competitor's metrics on the same scans", () => {
    const point = (cids: string[]) => ({ key: "c", row: 1, col: 1, ring: 0, lat: 0, lng: 0, tag: null, taskId: null, status: "done" as const, cids, cost: 0, note: null, postedAt: null });
    const run = (id: string, at: string, points: string[][]) => ({
      id, businessId: "b", kind: "grid" as const, label: "dentist", status: "done" as const, cost: 0, note: null, createdAt: at, finishedAt: at,
      data: { v: 1 as const, keyword: "dentist", size: 1, radiusKm: 1, shape: "square" as const, queue: "live" as const, zoom: 14, languageCode: "en", center: { lat: 0, lng: 0 }, cid: "me", approved: 0, points: points.map(point),
        places: { me: { name: "Me" }, a: { name: "A" }, b: { name: "B" } } as never },
    });
    const newer = run("r2", "2026-12-06T00:00:00Z", [["me", "a"], ["a", "me"]]);
    const older = run("r1", "2026-12-05T00:00:00Z", [["a", "b"], ["a", "me"]]);
    const runs = [newer, older].map(({ data: _d, ...r }) => ({ ...r, summary: null }));
    const t = trackingOf({ cid: "me", tracked: ["dentist", "kids dentist"], watched: ["zzz"], runs, data: { r1: older, r2: newer } });
    const dentist = t.keywords.find((k) => k.keyword === "dentist")!;
    assert.deepEqual(dentist.scans.map((s) => [s.runId, s.m.top1, s.m.solv]), [["r2", 1, 1], ["r1", 0, 0.5]]);
    assert.deepEqual(t.keywords.find((k) => k.keyword === "kids dentist")!.scans, [], "a tracked keyword with no scan yet is listed");
    const a = t.competitors.find((c) => c.cid === "a")!;
    assert.deepEqual(a.byKeyword.dentist.map((x) => x.m.top1), [1, 2]);
    assert.equal(a.place?.name, "A");
    assert.ok(t.competitors.some((c) => c.cid === "zzz" && c.followed), "followed ones are kept");
    assert.ok(!t.competitors.some((c) => c.cid === "me"), "not the business itself");
  });
});
