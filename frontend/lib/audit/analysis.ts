/**
 * Turns a finished `AuditReport` into a written verdict + prioritized action list.
 *
 * Two independent LLM calls run in parallel — one technical-SEO, one GEO — because a
 * single prompt asking for both reliably produced a shallow answer on each. Both are
 * asked for strict JSON and parsed defensively (models still wrap JSON in prose or
 * fences), and ANY failure degrades to a deterministic heuristic summary built from
 * the rule hits, so the Audit screen always has something to show.
 *
 * Only the aggregate figures go to the model — never page content or URLs beyond the
 * target — which keeps the prompt small enough to stay well inside context limits on
 * a 2,000-page crawl.
 *
 * Server-only.
 */

import { leftOutLine, leftOutPages, NO_PAGE_READ, readNothing, unreadLine, unreadPages, whyNothingRead } from "./outcome";
import { activeConfig, complete } from "@/lib/ai/provider";
import { isPlanError } from "@/lib/ai/plans";
import type { AuditAnalysis, AuditPriority, AuditReport } from "./types";

const IMPACTS = ["high", "medium", "low"] as const;

const stringList = (value: unknown, max = 12): string[] =>
  Array.isArray(value)
    ? value
        .map((v) => String(v).trim())
        .filter(Boolean)
        .slice(0, max)
    : [];

/** Deterministic fallback — the rule engine already knows what matters and why. */
function heuristicAnalysis(report: AuditReport): AuditAnalysis {
  const priorities: AuditPriority[] = report.hints
    .filter((hint) => hint.severity !== "notice")
    .slice(0, 8)
    .map((hint) => ({
      title: hint.label + (hint.siteLevel ? "" : ` (${hint.count} pages)`),
      impact: hint.severity === "error" ? "high" : "medium",
      detail: hint.how,
    }));

  const geoActions = report.hints
    .filter((hint) => hint.group === "geo")
    .slice(0, 8)
    .map((hint) => hint.how);

  return {
    target: report.target,
    seoVerdict: `Site Health is ${report.siteHealth}/100 (${report.grade}). ${report.counts.errors} errors and ${report.counts.warnings} warnings across ${report.pagesCrawled} pages; the highest-impact fixes are listed below.`,
    geoVerdict: `GEO readiness is ${report.geoScore}/100. ${report.aiBots.filter((bot) => !bot.allowed && bot.critical).length} critical AI search crawlers are blocked and llms.txt is ${report.llmsTxt.found ? "present" : "missing"}.`,
    priorities,
    geoActions,
    model: "heuristic",
    note: "Pick an AI model in Settings → API keys & models for a written analysis.",
  };
}

/**
 * Pull the first complete JSON object out of a model reply: unwrap a fenced block if
 * present, then brace-match from the first `{` while ignoring braces inside strings.
 */
function extractJson<T>(raw: string): T | null {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1)) as T;
      } catch {
        break;
      }
    }
  }
  return null;
}

/** The figures both prompts reason over — compact enough to send twice. */
function promptContext(report: AuditReport): string {
  const unread = unreadLine(unreadPages(report), report.pagesCrawled);
  const left = leftOutLine(leftOutPages(report));
  const topIssues = report.hints
    .slice(0, 16)
    .map((hint) => `${hint.severity.toUpperCase()} ${hint.label} — ${hint.count} pages (${hint.coverage}%)`)
    .join("\n");
  const blockedBots =
    report.aiBots
      .filter((bot) => !bot.allowed)
      .map((bot) => bot.bot)
      .join(", ") || "none";
  const geoCategories = report.geoCategories.map((c) => `${c.label} ${c.score}/100`).join(", ");

  return `Target: ${report.target} · ${report.pagesCrawled} pages crawled${unread ? ` · ${unread}; the scores cover the others` : ""}${left ? ` · ${left}` : ""}
Site Health: ${report.siteHealth}/100 (${report.grade}) · GEO Score: ${report.geoScore}/100
Issues: ${report.counts.errors} errors, ${report.counts.warnings} warnings, ${report.counts.notices} notices
Page buckets: ${report.buckets.healthy} healthy, ${report.buckets.broken} broken, ${report.buckets.issues} with issues, ${report.buckets.redirects} redirects, ${report.buckets.blocked} blocked
Internal linking: ${report.internalLinks.orphans} orphans, ${report.internalLinks.deadEnds} dead-ends, max depth ${report.internalLinks.maxDepth}, avg Link Score ${report.internalLinks.avgLinkScore}
GEO categories: ${geoCategories}
AI crawlers blocked: ${blockedBots}
llms.txt: ${report.llmsTxt.found ? "present" : "missing"} · pages with JS-only content: ${report.jsDiff.affected}

Top issues:
${topIssues}`;
}

interface SeoVerdictJson {
  verdict?: unknown;
  priorities?: unknown;
}

interface GeoVerdictJson {
  verdict?: unknown;
  actions?: unknown;
}

export async function analyzeAudit(report: AuditReport): Promise<AuditAnalysis> {
  if (readNothing(report)) throw new Error(`${NO_PAGE_READ}, so there is nothing to analyse. ${whyNothingRead(report, report.target)}`);
  const model = await activeConfig();
  const fallback = heuristicAnalysis(report);
  if (!model) return fallback;

  const modelId = `${model.provider}:${model.model}`;
  const context = promptContext(report);

  /** A plan's own words when one of the calls failed on it (its limit and when it resets, a sign-out). */
  let planFailure = null as string | null; // set inside ask(), so not narrowed to null
  const ask = async <T>(system: string, instruction: string): Promise<T | null> => {
    try {
      const reply = await complete(
        [
          { role: "system", content: system },
          { role: "user", content: `${context}\n\n${instruction}` },
        ],
        { maxTokens: 8000, temperature: 0.4 },
      );
      return reply ? extractJson<T>(reply) : null;
    } catch (err) {
      if (isPlanError(err)) planFailure ??= err.message;
      return null;
    }
  };

  const [seo, geo] = await Promise.all([
    ask<SeoVerdictJson>(
      "You are a senior technical SEO auditor. Judge the crawl from the figures. Be specific, cite numbers, prioritize ruthlessly. Output strictly valid JSON, no prose, no markdown fences.",
      'Assess this site audit. Return ONLY JSON: { "verdict": string (3-5 sentences on overall technical health, what is dragging the score, and crawl/index risk), "priorities": [ { "title": string, "impact": "high"|"medium"|"low", "detail": string (how to fix, 1-2 sentences) } ] (6-8 items, ordered by impact) }',
    ),
    ask<GeoVerdictJson>(
      "You are a Generative Engine Optimization (GEO/AEO) specialist. Judge how ready this site is to be cited by AI answer engines (ChatGPT, Perplexity, Google AI Overviews). Output strictly valid JSON, no prose, no markdown fences.",
      'Assess AI-search readiness. Return ONLY JSON: { "verdict": string (3-5 sentences: can AI engines crawl, parse, and cite this site; what blocks it), "actions": string[] (6-8 specific GEO improvements — AI-bot access, llms.txt, schema depth, extractability, answerability, E-E-A-T) }',
    ),
  ]);

  if (!seo && !geo) {
    return {
      ...fallback,
      model: modelId,
      // "Try another model" is the wrong advice for a plan limit that resets in two hours: say what the plan said.
      note: planFailure ?? "The AI model returned no usable analysis — try again or pick another model.",
    };
  }

  const rawPriorities: unknown = seo?.priorities;
  const priorities: AuditPriority[] = (Array.isArray(rawPriorities) ? rawPriorities : [])
    .slice(0, 8)
    .map((item: { title?: unknown; impact?: unknown; detail?: unknown }) => ({
      title: String(item.title ?? "").trim(),
      impact: (IMPACTS as readonly string[]).includes(String(item.impact))
        ? (String(item.impact) as AuditPriority["impact"])
        : "medium",
      detail: String(item.detail ?? "").trim(),
    }))
    .filter((item) => item.title);

  const geoActions = stringList(geo?.actions, 8);

  return {
    target: report.target,
    seoVerdict: String(seo?.verdict ?? "").trim() || fallback.seoVerdict,
    geoVerdict: String(geo?.verdict ?? "").trim() || fallback.geoVerdict,
    priorities: priorities.length ? priorities : fallback.priorities,
    geoActions: geoActions.length ? geoActions : fallback.geoActions,
    model: modelId,
    // One half ran on the plan and the other hit its limit (or a sign-out): the built-in half says why.
    ...(planFailure ? { note: planFailure } : {}),
  };
}
