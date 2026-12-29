// Shared fixtures for the client-report tests. Not a test file: run.mjs only runs *.test.ts.
import { demoAuditReport } from "@/lib/audit/demo";
import { normalizeReport } from "@/lib/audit/report";
import type { AuditReport } from "@/lib/audit/types";
import { setPlanTestOverrides } from "@/lib/ai/plans/index";
import type { BrandBrainInput } from "@/lib/brand/types";
import { PLAN_CAPABILITIES } from "@/lib/ai/plans/types";
import type { PlanProvider, PlanRequest } from "@/lib/ai/plans/types";
import type { AuditDigest } from "../audit/digest";

export const AUDITED_AT = "2026-10-01T09:00:00.000Z";

/**
 * A saved run as the app stores it (the demo crawl: 44 pages, 31 rules across SEO and GEO, Core
 * Web Vitals on 6 pages), with a fixed date and the demo flag off.
 */
export function sampleReport(domain = "acme-outdoor.example", o: Partial<AuditReport> = {}): AuditReport {
  const r = normalizeReport(demoAuditReport(domain));
  return { ...r, generatedAt: AUDITED_AT, demo: false, ...o };
}

/** The same site a month earlier: lower scores, more errors, a rule since fixed, counts that moved. */
export function previousReport(current: AuditReport): AuditReport {
  return {
    ...current,
    generatedAt: "2026-09-01T09:00:00.000Z",
    siteHealth: current.siteHealth! - 9,
    geoScore: current.geoScore! - 4,
    counts: { errors: current.counts.errors + 7, warnings: current.counts.warnings + 3, notices: current.counts.notices },
    hints: [
      ...current.hints
        .filter((h) => h.id !== "geo-content-in-js") // new in the current run
        .map((h) => (h.id === "title-duplicate" ? { ...h, count: h.count + 5 } : h.id === "desc-duplicate" ? { ...h, count: h.count - 2 } : h)),
      { ...current.hints[0], id: "mixed-content", label: "Mixed content on checkout pages", severity: "error" as const, count: 4, siteLevel: false },
    ],
  };
}

/* ───────────────────────────── a fake Claude plan ───────────────────────────── */

export type Reply = string | Error | ((req: PlanRequest) => Promise<string>);

/** A Claude plan that answers from a script and records every request. */
export function fakePlan(
  replies: Reply[],
  readiness: Awaited<ReturnType<PlanProvider["readiness"]>> = { ready: true },
): PlanProvider & { calls: PlanRequest[] } {
  const calls: PlanRequest[] = [];
  return {
    id: "claude",
    capabilities: PLAN_CAPABILITIES.claude,
    readiness: async () => readiness,
    models: async () => [{ id: "default", name: "Default", live: true, isDefault: true }],
    complete: async (req) => {
      calls.push(req);
      const next = replies.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next(req);
      return next ?? "";
    },
    stream: async () => {
      throw new Error("not used");
    },
    calls,
  };
}

export function usePlan(plan: PlanProvider): void {
  process.env.AI_PROVIDER = "claude";
  process.env.AI_MODEL = "default";
  setPlanTestOverrides({ providers: { claude: plan } });
}

export function noPlan(): void {
  setPlanTestOverrides(null);
  delete process.env.AI_PROVIDER;
  delete process.env.AI_MODEL;
}

/** A well-formed answer that quotes only the digest's own figures and hint ids. */
export function goodNarrative(d: AuditDigest, n = 6): Record<string, unknown> {
  const hints = d.hints.slice(0, n);
  return {
    executiveSummary: `${d.domain} scores ${d.siteHealth}/100 for site health and ${d.geoScore}/100 for AI-search readiness across ${d.pagesCrawled} pages.\n\nThe audit found ${d.counts.errors} errors. Fix the crawler block first.`,
    keyFindings: hints.map((h) => ({
      hintId: h.id,
      title: `Fix ${h.label}`,
      whyItMatters: `It affects ${h.siteLevel ? "the whole site" : `${h.count} pages`}.`,
      fix: "Change the setting and check again.",
      impact: "high",
      effort: "small",
    })),
    geoSummary: `AI-search readiness is ${d.geoScore}/100.`,
    performanceSummary: "Core Web Vitals were measured on a few pages.",
    roadmap: {
      now: [{ action: "Allow PerplexityBot in robots.txt.", hintId: hints[0]?.id ?? null }],
      next: [{ action: "Give each page a distinct title.", hintId: hints[1]?.id ?? null }],
      later: [{ action: "Add structured data.", hintId: null }],
    },
    closing: "A follow-up audit will confirm the fixes.",
  };
}

/* ───────────────────────────── Brand Voice profiles ───────────────────────────── */

/**
 * A ready Brand Voice profile as lib/brand/store saveBrain takes it: one brand colour, a voice
 * whose summary is `marker` (so a prompt can be searched for it), no fonts, no logo by default.
 */
export function brandProfile(property: string, name: string, hex: string, marker: string, o: Partial<BrandBrainInput> = {}): BrandBrainInput {
  return {
    property,
    name,
    oneLiner: `${name} makes things.`,
    voice: { summary: marker, tone: ["direct"], casing: "sentence", sentenceShape: "short", person: "you-first", emoji: "none", do: [], dont: [], headlines: [] },
    colors: { brand: [{ name: "Brand", hex, role: "primary" }], neutrals: [], semantic: [], gradients: [] },
    fonts: { sans: "", families: [] },
    tokens: { radii: [], shadows: [], spacing: [], type: [] },
    extraction: { url: `https://${property.replace(/^sc-domain:/, "")}/`, ok: true, source: "fallback" },
    bannedWords: [],
    logoUrl: null,
    faviconUrl: null,
    screenshotUrl: null,
    designMd: "",
    ...o,
  };
}
