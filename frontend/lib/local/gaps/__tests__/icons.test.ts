// Every site icon on the keyword gap pages is drawn `untrusted`: the sites are other businesses', found on
// Google Maps or typed in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

describe("site icons on the keyword gap pages", () => {
  it("are all untrusted", () => {
    const files = ["components/local/KeywordsPage.tsx", "components/local/keywords/CompetitorPicker.tsx", "components/local/keywords/GapTable.tsx", "components/local/keywords/MapPackGaps.tsx", "components/local/keywords/OpportunityChart.tsx"];
    let seen = 0;
    for (const file of files) {
      for (const m of readFileSync(path.join(frontend, file), "utf8").matchAll(/<SiteIcon\b[^>]*>/g)) {
        seen += 1;
        assert.match(m[0], /\buntrusted\b/, `${file}: ${m[0]}`);
      }
    }
    assert.ok(seen >= 4, String(seen));
  });
});
