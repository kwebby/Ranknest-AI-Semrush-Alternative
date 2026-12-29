// The schedule's page says plainly that the cap is per business.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

describe("the page", () => {
  it("says plainly that the cap is per business, and what all the schedules may spend together", () => {
    const page = readFileSync(path.join(frontend, "components/local/schedule/ScheduleSection.tsx"), "utf8");
    assert.match(page, /label="Monthly cap for this business"/);
    assert.match(page, /of your DataForSEO credit for \{business\.name\} without asking each time\. The cap is for this business only\./);
    assert.match(page, /together, scheduled tracking can spend up to/);
    assert.match(page, /Each business has its own cap\./);
  });
});
