// POST /api/audit/job re-prices the AI Visibility plan from the config it was sent and refuses an
// approval that doesn't match, before anything starts: no crawl, no job, nothing spent. Only refusals
// are sent here, so no audit runs and nothing reaches a site or DataForSEO.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(join(tmpdir(), "ranknest-ai-approval-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = join(scratch, "no-config.env.local");
for (const key of ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];
after(() => rmSync(scratch, { recursive: true, force: true }));

const route = await import("../../../app/api/audit/job/route");
const { planAiScopes } = await import("../mentions/plan");
const { DEFAULT_AUDIT_CONFIG, normalizeAuditConfig } = await import("../config");

const ORIGIN = "http://127.0.0.1:7171";
const post = (body: unknown) =>
  route.POST(
    new NextRequest(`${ORIGIN}/api/audit/job`, {
      method: "POST",
      headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    }),
  );

describe("the job route and the approved AI Visibility total", () => {
  it("refuses a stale total, and says the right one", async () => {
    const plan = planAiScopes(DEFAULT_AUDIT_CONFIG.aiScopes);
    const res = await post({ target: "never-crawled.invalid", aiApproved: 0.3 });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "price_changed", total: plan.total });
  });

  it("prices the config it was sent, not the defaults", async () => {
    const config = normalizeAuditConfig({ aiScopes: { exactPages: true, exactLimit: 500 } });
    const res = await post({ target: "never-crawled.invalid", config, aiApproved: planAiScopes(DEFAULT_AUDIT_CONFIG.aiScopes).total });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).total, planAiScopes(config.aiScopes).total);
  });

  it("refuses a total that isn't a number", async () => {
    const plan = planAiScopes(DEFAULT_AUDIT_CONFIG.aiScopes);
    // (NaN would arrive as null, which means "no approval": not sent here, as it would start a run.)
    for (const aiApproved of [String(plan.total), true, {}, [plan.total]]) {
      const res = await post({ target: "never-crawled.invalid", aiApproved });
      assert.equal(res.status, 409, JSON.stringify(aiApproved));
    }
  });

  it("with the module off the plan is $0, so any other total is refused", async () => {
    const config = normalizeAuditConfig({ modules: { aiVisibility: false } });
    const res = await post({ target: "never-crawled.invalid", config, aiApproved: 0.451 });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).total, 0);
  });
});
