// The Traffic Overview's channel buckets (lib/overview/buckets.ts), which /api/overview sends with
// the GA4 report. Channels are matched by their exact GA4 names: the old substring test filed
// "Paid Search", "Paid Shopping" and "Affiliates" under AI because those names contain "ai". AI is
// what the AI Traffic report counts (GA4's AI Assistant channel, or its source list when larger).
// Checked on hand-sized rows, then through buildOverview on a cached GA4 report with every Google
// call refused (nothing reaches the network).
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { bucketChannels } from "@/lib/overview/buckets";
import type { GaChannelRow, GaReport } from "@/lib/ga/report";

const ch = (channel: string, sessions: number): GaChannelRow => ({ channel, sessions, totalUsers: sessions, engagementRate: 0.5, keyEvents: 0 });

describe("bucketChannels", () => {
  it("files every GA4 default channel by its exact name; nothing paid or affiliate lands in AI", () => {
    const b = bucketChannels([
      ch("Organic Search", 1000),
      ch("Direct", 400),
      ch("Referral", 300),
      ch("Organic Social", 120),
      ch("Paid Search", 200),
      ch("Paid Shopping", 50),
      ch("Paid Social", 40),
      ch("Paid Video", 10),
      ch("Paid Other", 5),
      ch("Display", 30),
      ch("Cross-network", 20),
      ch("Affiliates", 60),
      ch("Email", 25),
      ch("Organic Video", 15),
      ch("Unassigned", 5),
    ]);
    assert.deepEqual(b, { total: 2280, organic: 1000, direct: 400, referral: 300, social: 120, ai: 0, paid: 355, other: 105 });
  });

  it("GA4's AI Assistant channel is AI; names are matched case- and space-insensitively", () => {
    const b = bucketChannels([ch("AI Assistant", 70), ch(" organic search ", 10), ch("PAID SEARCH", 5)]);
    assert.equal(b.ai, 70);
    assert.equal(b.organic, 10);
    assert.equal(b.paid, 5);
    assert.equal(b.other, 0);
  });

  it("AI is the AI Traffic report's count when that is larger; referral stays GA4's own number", () => {
    // chatgpt.com 90 (GA4 labelled 70 of them) + perplexity.ai 30 (GA4 never labels it, files it under Referral).
    const b = bucketChannels([ch("AI Assistant", 70), ch("Referral", 300), ch("Direct", 100)], [{ sessions: 90 }, { sessions: 30 }]);
    assert.equal(b.ai, 120);
    assert.equal(b.referral, 300, "the Referral tile matches GA4 and the Referrals report");
    assert.equal(b.total, 470);
    // An older cached report without the AI list: GA4's channel alone.
    assert.equal(bucketChannels([ch("AI Assistant", 70)]).ai, 70);
    // Google's label counting more than the pattern list: never less than the channel.
    assert.equal(bucketChannels([ch("AI Assistant", 70)], [{ sessions: 10 }]).ai, 70);
  });

  it("an unknown or new channel is other, never AI by its spelling", () => {
    const b = bucketChannels([ch("Mail campaigns", 9), ch("Trains", 3), ch("Retail media", 4)]);
    assert.deepEqual([b.ai, b.other, b.total], [0, 16, 16]);
  });
});

describe("buildOverview buckets a cached GA4 report", () => {
  const realFetch = globalThis.fetch;
  after(() => {
    globalThis.fetch = realFetch;
  });

  it("Paid Search and Affiliates stay out of AI in the /api/overview payload", async () => {
    // Every Google call is refused: Search Console is answered null, GA4 comes from the cache.
    globalThis.fetch = (async () => Response.json({ error: { code: 403, message: "refused in tests" } }, { status: 403 })) as typeof fetch;
    const SITE = "sc-domain:buckets.example";
    const store = await import("../store");
    const report: Extract<GaReport, { ok: true }> = {
      ok: true,
      gaProperty: { id: "properties/1", displayName: "buckets.example" },
      range: "28d",
      generatedAt: new Date().toISOString(),
      totals: { sessions: 1000, totalUsers: 800, engagementRate: 0.6, keyEvents: 10, screenPageViews: 2000 },
      delta: { sessions: 5, totalUsers: 4, engagementRate: 0, keyEvents: 0 },
      daily: [],
      channels: [ch("Organic Search", 500), ch("Paid Search", 200), ch("Affiliates", 100), ch("Paid Shopping", 50), ch("Referral", 100), ch("AI Assistant", 50)],
      social: [],
      ai: [{ source: "chatgpt.com", brand: "chatgpt", sessions: 50, totalUsers: 40, engagementRate: 0.7, keyEvents: 1, detection: "both" }],
      referrals: [],
      aiPages: [],
      socialPages: [],
      referralPages: [],
    };
    await store.saveGa(SITE, "28d", report);
    const { buildOverview } = await import("@/lib/overview/build");
    const overview = await buildOverview(SITE, "28d");
    assert.equal(overview.ga.ok, true);
    assert.deepEqual(overview.buckets, { total: 1000, organic: 500, direct: 0, referral: 100, social: 0, ai: 50, paid: 250, other: 100 });
    assert.equal(overview.totalDelta, 5);
  });
});
