// What AI chat's backlinks tool says about referring domains by authority: the real overview's groups,
// on the same 0-100 scale as the DR beside them, and that they only cover the top 1,000 domains.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { ctxFor, reporter, setToolServiceOverrides } from "./harness";
import type { RawReferringDomainItem } from "../../../backlinks/types";

const { runTool } = await import("../registry");
const { toBacklinkOverview } = await import("../../../backlinks/mappers");

const RANKS = [95, 150, 412, 480, 730, 950];

describe("backlinks_overview: referring domains by authority", () => {
  after(() => setToolServiceOverrides(null));

  it("gives each group on the DR scale, and says which domains they cover", async () => {
    const overview = toBacklinkOverview({
      target: "authority-home.example",
      mode: "domain",
      generatedAt: "2026-12-01T00:00:00.000Z",
      summary: { rank: 523, backlinks: 9_000, referring_domains: 4_000 },
      timeseries: [],
      newLost: [],
      newLostTotals: { newBacklinks: 0, lostBacklinks: 0, newReferringDomains: 0, lostReferringDomains: 0 },
      refDomainsSample: RANKS.map((rank, i): RawReferringDomainItem => ({ domain: `d${i}.example`, rank })),
      competitors: [],
      topPages: [],
      anchors: [],
    });
    setToolServiceOverrides({ hasDataForSeoCredentials: async () => true, backlinksOverview: async () => overview });
    const res = await runTool("backlinks_overview", { domain: "authority-home.example" }, ctxFor({ report: reporter(true).report }));
    const note = res.summary.note ?? "";
    assert.match(note, /^DR 52\/100/m);
    assert.equal(
      /^Referring domains by authority.*$/m.exec(note)?.[0],
      "Referring domains by authority (DR, top 1,000 by rank): 91 - 100 1, 81 - 90 0, 71 - 80 1, 61 - 70 0, 51 - 60 0, 41 - 50 2, 31 - 40 0, 21 - 30 0, 11 - 20 1, 0 - 10 1",
    );
  });
});
