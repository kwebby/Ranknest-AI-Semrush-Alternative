// lib/llm-prompt/aiVisibility.ts: the AI citation gap prompt (AI Visibility → Competitors).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAiVisibilityGapPrompt, groupGaps, type AiVisGapInput } from "../aiVisibility";
import { HOSTILE, assertNeutralised, assertSkeleton, dataBlock } from "./helpers";

const gap = (key: string, platform: string, impressions: number | null, competitors: [string, number][]): AiVisGapInput => ({
  key,
  keyword: key,
  platform,
  impressions,
  position: impressions ? 4.2 : null,
  competitors: competitors.map(([d, p]) => ({ d, p, u: `https://${d}/${key.replace(/\s+/g, "-")}` })),
});

const base = {
  target: "kelmio.example",
  property: "sc-domain:kelmio.example",
  checkedAt: "2026-10-28T10:00:00Z",
  platforms: ["Google AI Mode", "ChatGPT"],
  locationName: "United States",
  languageCode: "en",
  keywordsChecked: 120,
};

describe("AI citation gap prompt", () => {
  const gaps = [
    gap("seo audit", "Google AI Mode", 300, [["rival.com", 1], ["other.org", 3]]),
    gap("seo audit", "ChatGPT", 300, [["rival.com", 2]]),
    gap("ai seo tools", "ChatGPT", 900, [["tools.io", 1]]),
    gap("pasted idea", "Google AI Mode", null, [["rival.com", 4]]),
  ];

  it("one item per keyword, platforms gathered, most impressions first", () => {
    const groups = groupGaps(gaps, {});
    assert.deepEqual(groups.map((g) => [g.keyword, g.platforms]), [["ai seo tools", ["ChatGPT"]], ["seo audit", ["Google AI Mode", "ChatGPT"]], ["pasted idea", ["Google AI Mode"]]]);
    const audit = groups[1];
    // The same competitor page cited on two platforms is one row, best position kept.
    assert.deepEqual(audit.competitors.map((c) => [c.d, c.p, c.on]), [["rival.com", 1, ["Google AI Mode", "ChatGPT"]], ["other.org", 3, ["Google AI Mode"]]]);
  });

  it("covers every keyword with the competitor pages and the user's best page", () => {
    const doc = buildAiVisibilityGapPrompt({ ...base, gaps, bestPages: { "seo audit": "https://kelmio.example/audit-guide" } });
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 3);
    assert.equal(doc.sourceId, "ai-visibility:gaps");
    assert.match(doc.fileName, /\.md$/);
    const data = dataBlock(doc.markdown);
    assert.match(data, /### 1\. “ai seo tools”/);
    assert.match(data, /\*\*Missed on:\*\* Google AI Mode, ChatGPT/);
    assert.match(data, /<https:\/\/kelmio\.example\/audit-guide>/);
    assert.match(data, /none found — no page of yours is cited or ranks for it/);
    assert.match(data, /<https:\/\/rival\.com\/seo-audit> \| #1 \| Google AI Mode, ChatGPT/);
    assert.match(data, /no Search Console data for this keyword/);
    assert.match(doc.markdown, /The data is complete: 3 keywords, not a sample/);
    assert.match(doc.markdown, /^# Earn AI citations for 3 keywords where competitors are cited instead of kelmio\.example/);
  });

  it("the empty state, and hostile values stay data", () => {
    const empty = buildAiVisibilityGapPrompt({ ...base, gaps: [], bestPages: {} });
    assertSkeleton(empty.markdown);
    assert.match(empty.markdown, /No gap: wherever an AI platform answered/);
    const md = buildAiVisibilityGapPrompt({ ...base, gaps: [{ ...gap("x", "ChatGPT", 5, [["evil.example", 1]]), keyword: HOSTILE }], bestPages: { x: "javascript:alert(1)" } }).markdown;
    assertNeutralised(md);
    assert.ok(!md.includes("<javascript:"), "a non-http URL is text, never a link");
  });
});
