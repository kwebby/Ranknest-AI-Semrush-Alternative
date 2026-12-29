/**
 * Turn one trending item into a content plan: why it is trending, angles, content ideas and
 * ready-to-edit social posts, grounded on the news stories behind it.
 *
 * Shared by POST /api/trends/analyze (the Trends dashboard's "analyze" drawer) and AI chat's
 * trend_to_plan (lib/ai/tools/trends.ts). Moved out of the route so both make the same plan from
 * the same prompt. The two differ only in the news top-up: the page tops up silently, while chat
 * asks the user first (it is a DataForSEO call), so the top-up is its own step here.
 *
 * Server-only.
 */

import { complete } from "@/lib/ai/provider";
import { ABOUT_PEOPLE } from "@/lib/x/shapes";
import { searchGoogleNews } from "./google-news";
import type { RelatedNews, TrendItem } from "./types";

export interface ContentIdeaGroup {
  category: string;
  ideas: string[];
}

export interface TrendAnalysis {
  summary: string;
  angles: string[];
  contentIdeas: ContentIdeaGroup[];
  social: {
    x_post: string[];
    x_thread: string[];
    instagram_carousel: string[];
    linkedin: string[];
  };
  /** The headlines the model was grounded on — rendered as citations in the drawer. */
  sources: RelatedNews[];
}

/** Fewer stories than this and the plan is topped up from Google News first. */
export const NEWS_TOP_UP_BELOW = 3;
/** The most stories the model is shown. */
export const MAX_SOURCES = 8;

/** What the "couldn't analyze" fallback says, so a caller can tell it from a real plan. */
export const NO_PLAN_SUMMARY = "Couldn't analyze this item — try again.";

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((v) => String(v)).filter(Boolean) : [];

/** Models fence their JSON as often as not — take the fence, else the outermost braces. */
function parseJson(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? raw;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(fenced.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The item's own stories, the ones with a headline. */
export const storiesOf = (item: TrendItem): RelatedNews[] => (item.related ?? []).filter((n) => n.title);

/**
 * Google Trends items already carry the news stories behind the spike; X and RSS items never do,
 * and a thin item makes the model invent reasons. So an item with fewer than three stories is
 * worth a Google News top-up — except X and RSS, where the item IS the post and a news search
 * would drift off-topic.
 */
export const wantsNewsTopUp = (item: TrendItem, sources: RelatedNews[] = storiesOf(item)): boolean =>
  sources.length < NEWS_TOP_UP_BELOW && !!item.title && item.source !== "x" && item.source !== "rss";

/**
 * The item's stories topped up from Google News (past week, up to 10 articles read, 6 kept),
 * de-duplicated by headline and capped at MAX_SOURCES. Never throws: no news is fine, the model
 * just gets less grounding. `search` is searchGoogleNews unless a caller passes its own (AI chat
 * passes the one its tests can stub).
 */
export async function topUpNews(
  item: TrendItem,
  sources: RelatedNews[],
  opts: { country?: string; search?: typeof searchGoogleNews } = {},
): Promise<RelatedNews[]> {
  const out = [...sources];
  try {
    const fresh = (
      await (opts.search ?? searchGoogleNews)({ keyword: item.title, locationName: opts.country, date: "week", depth: 10 })
    )
      .slice(0, 6)
      .map((n) => ({ title: n.title, url: n.url, source: n.subtitle, image: n.image ?? null }));
    const seen = new Set(out.map((n) => n.title));
    for (const n of fresh) if (!seen.has(n.title)) out.push(n);
  } catch {
    // no news is fine — the model just gets less grounding
  }
  return out.slice(0, MAX_SOURCES);
}

function planPrompt(item: TrendItem, sources: RelatedNews[]): string {
  const newsBlock = sources.length
    ? `
Recent news about it (use this to explain WHY it's trending and ground the ideas in real facts):
${sources.map((n) => `- ${n.title}${n.source ? ` (${n.source})` : ""}`).join("\n")}`
    : "";

  const facts = [
    `Title: ${item.title}`,
    item.subtitle && `Source/Channel: ${item.subtitle}`,
    item.snippet && `Snippet: ${item.snippet}`,
    item.metric && `Signal: ${item.metric}`,
  ]
    .filter(Boolean)
    .join("\n");

  return `A trending item from "${item.source}":
${facts}${newsBlock}

Return ONLY this JSON:
{
 "summary": "2-3 sentences — what it is, why it's trending now, and the opportunity for a creator/brand",
 "angles": ["3-5 distinct angles or takes worth covering"],
 "contentIdeas": [
   {"category": "Blog / SEO", "ideas": ["2-3 concrete article ideas with a working title"]},
   {"category": "Video / Shorts", "ideas": ["2-3 short-form video ideas"]},
   {"category": "Newsletter / Email", "ideas": ["1-2 ideas"]}
 ],
 "social": {
   "x_post": ["2-3 ready-to-post X posts, each <=280 chars"],
   "x_thread": ["1-2 thread outlines — a hook line then 4-6 numbered beats"],
   "instagram_carousel": ["1-2 carousel concepts — a 3-4 word negative hook, then 5-7 slide bullet lines"],
   "linkedin": ["1-2 LinkedIn post angles with an opening hook"]
 }
}`;
}

/**
 * The plan for one item.
 *
 * `news` (default true, the page's behaviour) tops the stories up from Google News first when
 * wantsNewsTopUp says so; AI chat passes false and does the top-up itself, after asking. `strict`
 * lets a provider failure throw (chat reports the reason) instead of coming back as the empty
 * NO_PLAN_SUMMARY plan the drawer shows.
 */
export async function analyzeTrend(
  item: TrendItem,
  opts: { country?: string; news?: boolean; strict?: boolean } = {},
): Promise<TrendAnalysis> {
  let sources = storiesOf(item);
  if (opts.news !== false && wantsNewsTopUp(item, sources)) sources = await topUpNews(item, sources, { country: opts.country });
  sources = sources.slice(0, MAX_SOURCES);

  let raw = "";
  try {
    raw =
      (await complete(
        [
          {
            role: "system",
            content:
              "You are a senior content strategist for brands and creators. Given a trending topic and recent news about it, produce sharp, specific, immediately-usable content ideas. Return ONLY valid JSON, no prose." +
              (item.source === "x" ? ` ${ABOUT_PEOPLE}` : ""),
          },
          { role: "user", content: planPrompt(item, sources) },
        ],
        { maxTokens: 2400, temperature: 0.7 },
      )) ?? "";
  } catch (err) {
    if (opts.strict) throw err;
    // no AI key, or the provider blew up — fall through to the empty-analysis shape
    raw = "";
  }

  const parsed = parseJson(raw) ?? {};
  const social = (parsed.social ?? {}) as Record<string, unknown>;
  const contentIdeas = Array.isArray(parsed.contentIdeas)
    ? (parsed.contentIdeas as unknown[])
        .map((group) => {
          const g = (group ?? {}) as Record<string, unknown>;
          return { category: String(g.category ?? ""), ideas: strings(g.ideas) };
        })
        .filter((g) => g.category || g.ideas.length)
    : [];

  return {
    summary: String(parsed.summary ?? NO_PLAN_SUMMARY),
    angles: strings(parsed.angles),
    contentIdeas,
    social: {
      x_post: strings(social.x_post),
      x_thread: strings(social.x_thread),
      instagram_carousel: strings(social.instagram_carousel),
      linkedin: strings(social.linkedin),
    },
    sources,
  };
}
