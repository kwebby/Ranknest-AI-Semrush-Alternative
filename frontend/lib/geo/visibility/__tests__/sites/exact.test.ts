// Analyze looks for a saved report of the same lookup (`exact=1`) first, and pays only when there isn't
// one. So a report that's listed but can't be opened, or a database that's down, must answer
// "unavailable", never "none". On the route as it was (SWAPS, see run.mjs), "unavailable" tests fail.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { db } from "../setup";
import * as report from "@/app/api/geo/ai-visibility/route";
import { demoAiVisBundle } from "@/lib/geo/aivis-demo";
import { saveReport } from "@/lib/geo/mentions/reports";

const look = async (brand: string, domain = "exact.example") =>
  (await (await report.GET(new NextRequest(`http://127.0.0.1:7171/x?${new URLSearchParams({ exact: "1", domain, brand, location: "United States", language: "en" })}`))).json()) as { found: boolean; unavailable?: boolean; bundle?: unknown };

describe("the check for a saved report", () => {
  it("opens the saved report, and says there's none only when there isn't one", async () => {
    await saveReport({ ...demoAiVisBundle("exact.example", "Saved", "United States", "en", new Date().toISOString()), demo: false }, "United States", "en", "");
    const saved = await look("Saved");
    assert.ok(saved.found && saved.bundle);
    assert.deepEqual([(await look("Another")).found, (await look("Another")).unavailable], [false, undefined]);
  });

  it("is unavailable when the report is listed but can't be opened", async () => {
    const query = db.query;
    db.query = ((text: string, params?: unknown[]) => (/SELECT \* FROM history WHERE id=/.test(text) ? Promise.reject(new Error("disk full")) : query.call(db, text, params))) as typeof db.query;
    try {
      const saved = await look("Saved");
      assert.deepEqual([saved.found, saved.unavailable], [false, true]);
    } finally {
      db.query = query;
    }
  });

  it("is unavailable when the database is down", async () => {
    const g = globalThis as { __seofyPg?: unknown };
    const real = g.__seofyPg;
    g.__seofyPg = null;
    try {
      const saved = await look("Saved");
      assert.deepEqual([saved.found, saved.unavailable], [false, true]);
    } finally {
      g.__seofyPg = real;
    }
  });
});
