/**
 * The AI diagnosis for a single not-indexed page.
 *
 * Optional by design: with no provider configured it returns the built-in heuristic
 * unchanged, and every failure path (no key, empty completion, unparseable JSON, HTTP
 * error) also degrades to the heuristic — annotated with a `note` so the UI can say
 * why the smarter answer is missing. A model outage must never break the report.
 *
 * Server-only.
 */

import { activeConfig, complete } from "@/lib/ai/provider";
import { heuristicRecommendation } from "@/lib/gsc/indexation";
import type { CrawlSnapshot, IndexationPage, PageRecommendation } from "@/lib/gsc/types";

const SYSTEM_PROMPT =
  'You are an expert technical SEO. Given Google Search Console inspection data and a crawled page snapshot, explain why a page is likely not indexed and give specific, prioritized fixes. Respond with ONLY a JSON object, no prose: { "whyNotIndexed": string, "recommendations": string[], "priority": "high"|"medium"|"low" }. Keep whyNotIndexed to 1-2 sentences and give 3-6 concrete recommendations.';

/** Both sides of the story: what Google reports, and what the page actually contains. */
function buildUserPrompt(page: IndexationPage, crawl: CrawlSnapshot): string {
  return [
    "URL: " + page.url,
    "In sitemap: " + page.inSitemap,
    "GSC coverageState: " + (page.coverageState ?? "(not inspected)"),
    "GSC verdict: " + (page.verdict ?? "-"),
    "robotsTxtState: " + (page.robotsTxtState ?? "-"),
    "indexingState: " + (page.indexingState ?? "-"),
    "Google-selected canonical: " + (page.googleCanonical ?? "-"),
    "User-declared canonical: " + (page.userCanonical ?? "-"),
    "Last crawl: " + (page.lastCrawlTime ?? "-"),
    "\nCrawled snapshot:",
    "  HTTP status: " + crawl.statusCode,
    "  title: " + (crawl.title || "(none)"),
    "  meta description: " + (crawl.metaDescription || "(none)"),
    "  h1: " + (crawl.h1 || "(none)"),
    "  declared canonical tag: " + (crawl.canonical || "(none)"),
    "  robots meta: " + (crawl.robotsMeta || "(none)"),
    "  has noindex: " + crawl.hasNoindex,
    "  word count: " + crawl.wordCount,
    "  content excerpt: " + (crawl.excerpt || "(empty)").slice(0, 1500),
  ].join("\n");
}

interface ModelAnswer {
  whyNotIndexed?: unknown;
  recommendations?: unknown;
  priority?: unknown;
}

/**
 * Pull the first complete JSON object out of a completion. Models wrap answers in
 * ```json fences, prepend prose, or trail commentary, so we strip fences and then
 * brace-match (string- and escape-aware) rather than trusting JSON.parse on the whole
 * response.
 */
function extractJson(raw: string): ModelAnswer | null {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  text = text.replace(/^`+/, "").replace(/`+$/, "").trim();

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
        return JSON.parse(text.slice(start, i + 1)) as ModelAnswer;
      } catch {
        break;
      }
    }
  }
  return null;
}

export async function recommendForPage(
  page: IndexationPage,
  crawl: CrawlSnapshot,
): Promise<PageRecommendation> {
  const config = await activeConfig();
  if (!config) return heuristicRecommendation(page, crawl);

  const messages = [
    { role: "system" as const, content: SYSTEM_PROMPT },
    { role: "user" as const, content: buildUserPrompt(page, crawl) },
  ];

  try {
    const raw = await complete(messages, { maxTokens: 4000, temperature: 0.2 });
    if (!raw || !raw.trim()) throw new Error("empty model response");

    const parsed = extractJson(raw);
    if (!parsed) throw new Error(`could not parse model output (${raw.length} chars)`);

    // fall back field-by-field: a partial answer still beats no answer
    const fallback = heuristicRecommendation(page, crawl);
    return {
      whyNotIndexed: String(parsed.whyNotIndexed ?? "").trim() || fallback.whyNotIndexed,
      recommendations: Array.isArray(parsed.recommendations)
        ? parsed.recommendations.map((r) => String(r)).filter(Boolean).slice(0, 8)
        : fallback.recommendations,
      priority: parsed.priority === "high" || parsed.priority === "low" ? parsed.priority : "medium",
      generatedAt: new Date().toISOString(),
      model: `${config.provider}:${config.model}`,
    };
  } catch (err) {
    const message = (err as Error).message;
    console.error("[recommend] AI call failed, using heuristic:", message);
    return {
      ...heuristicRecommendation(page, crawl),
      note: `AI model ${config.provider}:${config.model} unavailable (${message}) — showing built-in recommendations.`,
    };
  }
}
