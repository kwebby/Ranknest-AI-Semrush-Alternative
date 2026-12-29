// No unattended spends: the llms.txt daily refresh (lib/llms/scheduler.ts) reran a
// file's saved settings as they were — AI summaries included — while nobody was there to approve the
// AI model's calls. It now rebuilds with useAi false, always, and keeps the user's settings so their
// own Sync writes AI summaries again. Real PGlite (./harness) and the real llms store; the generator
// is stubbed (no crawl, no model).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./harness";
import type { LlmsDoc, LlmsJobInput } from "../../../llms/types";

const { saveLlmsDoc, getLlmsEntry, listLlmsSaved } = await import("../../../llms/store");
const { runDueLlmsSchedules, scheduledInput } = await import("../../../llms/scheduler");

const DOMAIN = "unattended-ai.example";
const FREE = "unattended-free.example";

const doc = (domain: string, aiEnhanced: boolean): LlmsDoc => ({
  domain,
  source: "sitemap",
  generatedAt: "2026-10-01T09:00:00.000Z",
  totalUrls: 3,
  fetched: 2,
  aiEnhanced,
  siteName: "Unattended",
  summary: aiEnhanced ? "Written by the AI model." : "From the pages' own descriptions.",
  intro: "",
  sectionOrder: ["Docs"],
  pages: [0, 1].map((i) => ({ url: `https://${domain}/p${i}`, title: `P${i}`, description: "", section: "Docs", include: true, optional: false, excerpt: "", wordCount: 100 })),
});

const input = (domain: string, useAi: boolean): LlmsJobInput => ({
  source: "sitemap",
  domain,
  siteUrl: `sc-domain:${domain}`,
  sitemapUrl: `https://${domain}/sitemap.xml`,
  maxPages: 20,
  useAi,
  ...(useAi ? { aiProvider: "openai", aiModel: "gpt-5-mini" } : {}),
  trustTarget: true,
});

describe("the llms.txt daily refresh never spends", () => {
  it("rebuilds a file saved with AI summaries without them, files it as a daily refresh, and keeps the user's settings", async () => {
    // Both due: the last run was two days ago.
    const old = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
    await saveLlmsDoc(doc(DOMAIN, true), input(DOMAIN, true), { daily: true, lastRunAt: old }, { scope: DOMAIN });
    await saveLlmsDoc(doc(FREE, false), input(FREE, false), { daily: true, lastRunAt: old }, { scope: FREE });

    const generated: LlmsJobInput[] = [];
    const res = await runDueLlmsSchedules({
      generate: async (i) => {
        // Other test files' saved files are not this test's business: they fail, and are not saved.
        if (i.domain !== DOMAIN && i.domain !== FREE) throw new Error("not this test's file");
        generated.push(i);
        return doc(i.domain, i.useAi);
      },
    });
    assert.deepEqual(res.ran.filter((d) => d === DOMAIN || d === FREE).sort(), [DOMAIN, FREE].sort());

    const ai = generated.find((i) => i.domain === DOMAIN);
    assert.ok(ai, "the AI file was rebuilt");
    assert.equal(ai!.useAi, false, "the scheduled rebuild never runs the AI model");
    assert.equal(ai!.maxPages, 20, "otherwise the saved settings as they were");
    assert.equal(generated.find((i) => i.domain === FREE)!.useAi, false);

    const card = (await listLlmsSaved()).find((c) => c.domain === DOMAIN)!;
    assert.equal(card.aiEnhanced, false, "the newest run is the free rebuild");
    assert.equal(card.schedule.daily, true);
    assert.ok(Date.parse(card.schedule.lastRunAt) > Date.parse(old), "and it counts as today's refresh");
    const entry = await getLlmsEntry(card.id);
    assert.equal(entry?.record.input?.useAi, true, "the user's own choice stays in the saved settings, for their next Sync");
    assert.equal(entry?.scope, DOMAIN, "filed in the file's own Brain");
  });

  it("scheduledInput switches the AI model off and leaves everything else alone", () => {
    const i = input(DOMAIN, true);
    assert.deepEqual(scheduledInput(i), { ...i, useAi: false });
    assert.equal(i.useAi, true, "the saved settings object is not changed");
  });
});
