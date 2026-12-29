/**
 * Raw SERP payload → SerpReport, plus the demo report.
 *
 * DataForSEO returns EVERY block on the page in one flat `items` array — organic
 * results, PAA, shopping carousels, ads, knowledge panels. We keep only the rows
 * that belong in the ranking table for the current engine and turn everything else
 * into the `features` chip row, which is why each branch below both filters and
 * collects types.
 */

import { SERP_ENGINES, type SerpEngineKey, type SerpReport, type SerpRow } from "./types";
import type { RawSerpItem, RawSerpResult } from "./raw";
import { demoAiModeAnswer, parseAiMode } from "./aimode";
import type { AiModeAnswer, AiModeDevice } from "./aimode-types";

export function engineLabel(engine: string): string {
  return SERP_ENGINES.find((e) => e.key === engine)?.label ?? engine;
}

const numOrUndef = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** DFS item type → the label shown in the SERP-features chip row. */
const FEATURE_LABELS: Record<string, string> = {
  featured_snippet: "Featured snippet",
  answer_box: "Answer box",
  people_also_ask: "People Also Ask",
  people_also_search: "People also search",
  related_searches: "Related searches",
  knowledge_graph: "Knowledge panel",
  ai_overview: "AI Overview",
  local_pack: "Local pack",
  hotels_pack: "Hotels pack",
  map: "Map",
  video: "Video pack",
  images: "Image pack",
  shopping: "Shopping",
  popular_products: "Popular products",
  commercial_units: "Shopping ads",
  top_stories: "Top stories",
  twitter: "X / Twitter",
  perspectives: "Perspectives",
  discussions_and_forums: "Discussions & forums",
  questions_and_answers: "Q&A",
  recipes: "Recipes",
  paid: "Paid ads",
  amazon_paid: "Sponsored products",
  editorial_recommendations: "Editorial picks",
  top_rated_from_our_brands: "Amazon brands",
  /* the blocks of a Google AI Mode answer (lib/serp/aimode) */
  ai_mode_answer: "Google AI Mode answer",
  ai_mode_table: "Table in the answer",
  ai_mode_video: "Videos in the answer",
  ai_mode_shopping: "Shopping in the answer",
  ai_mode_ads: "Ads in the answer",
  ai_mode_code: "Code in the answer",
  ai_mode_follow_ups: "Follow-up suggestions",
};

/**
 * A Google AI Mode answer as a SerpReport: the answer itself in `aiMode`, its Markdown as `aiSummary`
 * and its sources as the rows (every reader of the report uses these), and one feature
 * chip per kind of block it holds.
 */
export function aiModeSerpReport(
  answer: AiModeAnswer,
  keyword: string,
  locationName: string,
  languageCode: string,
  generatedAt: string,
  extra: { device?: AiModeDevice; cost?: number | null; demo?: boolean } = {},
): SerpReport {
  const features = new Set<string>();
  if (!answer.empty) features.add("ai_mode_answer");
  for (const part of answer.parts) {
    if (part.kind !== "text" && part.kind !== "expanded") features.add(`ai_mode_${part.kind === "ads" ? "ads" : part.kind}`);
  }
  if (answer.followUps.length) features.add("ai_mode_follow_ups");
  return {
    engine: "ai_mode",
    keyword,
    locationName,
    languageCode,
    generatedAt,
    totalResults: null,
    features: [...features].map((f) => FEATURE_LABELS[f] ?? f),
    aiSummary: answer.markdown || undefined,
    rows: answer.references.map((ref) => ({
      rank: ref.position,
      type: "reference" as const,
      title: ref.title,
      url: ref.url,
      domain: ref.domain,
      description: ref.text,
      extra: { websiteName: ref.source || undefined },
    })),
    demo: !!extra.demo,
    aiMode: answer,
    device: extra.device ?? "desktop",
    ...(extra.cost !== undefined ? { cost: extra.cost } : {}),
  };
}

function toOrganicRow(item: RawSerpItem): SerpRow {
  const url = str(item.url);
  return {
    rank: numOrUndef(item.rank_absolute) ?? numOrUndef(item.rank_group) ?? 0,
    type: "organic",
    title: str(item.title),
    url,
    domain: str(item.domain) || hostOf(url),
    description:
      str(item.description) ||
      str(item.extended_snippet) ||
      str(item.pre_snippet) ||
      str(item.snippet) ||
      str(item.text),
    extra: {
      breadcrumb: str(item.breadcrumb) || undefined,
      websiteName: str(item.website_name) || undefined,
      isFeaturedSnippet: !!item.is_featured_snippet,
      isVideo: !!item.is_video,
      rating: item.rating?.value,
    },
  };
}

function toVideoRow(item: RawSerpItem): SerpRow {
  return {
    rank: numOrUndef(item.rank_absolute) ?? 0,
    type: "video",
    title: str(item.title),
    url: str(item.url),
    domain: "youtube.com",
    description: str(item.description),
    extra: {
      channel: str(item.channel_name) || undefined,
      channelUrl: str(item.channel_url) || undefined,
      views: numOrUndef(item.views_count),
      published: str(item.publication_date) || undefined,
      duration: str(item.duration_time) || undefined,
      isShorts: !!item.is_shorts,
      thumbnail: str(item.thumbnail_url) || undefined,
    },
  };
}

function toProductRow(item: RawSerpItem): SerpRow {
  return {
    rank: numOrUndef(item.rank_absolute) ?? 0,
    type: item.type === "amazon_paid" ? "sponsored" : "product",
    title: str(item.title),
    url: str(item.url),
    domain: "amazon.com",
    description: "",
    extra: {
      price: numOrUndef(item.price_from),
      currency: str(item.currency) || undefined,
      rating: item.rating?.value,
      votes: item.rating?.votes_count,
      asin: str(item.data_asin) || undefined,
      isAmazonChoice: !!item.is_amazon_choice,
      boughtPastMonth: numOrUndef(item.bought_past_month),
      sponsored: item.type === "amazon_paid",
      image: str(item.image_url) || undefined,
    },
  };
}

const WEB_ROW_TYPES = new Set(["organic"]);
const AMAZON_ROW_TYPES = new Set(["amazon_serp", "amazon_paid"]);

export function toSerpReport(
  engine: SerpEngineKey,
  keyword: string,
  locationName: string,
  languageCode: string,
  generatedAt: string,
  result: RawSerpResult,
): SerpReport {
  const items = result.items ?? [];
  const features = new Set<string>();
  let rows: SerpRow[] = [];

  if (engine === "ai_mode") {
    // The generated answer IS the result: one reader (lib/serp/aimode) for every AI Mode caller.
    return aiModeSerpReport(parseAiMode(result), keyword, locationName, languageCode, generatedAt);
  } else if (engine === "youtube") {
    rows = items.filter((i) => i.type === "youtube_video").map(toVideoRow);
  } else if (engine === "amazon") {
    rows = items.filter((i) => AMAZON_ROW_TYPES.has(String(i.type))).map(toProductRow);
    for (const item of items) {
      if (item.type && !AMAZON_ROW_TYPES.has(String(item.type)) && FEATURE_LABELS[String(item.type)]) {
        features.add(String(item.type));
      }
    }
    if (rows.some((r) => r.extra.sponsored)) features.add("amazon_paid");
  } else {
    rows = items.filter((i) => WEB_ROW_TYPES.has(String(i.type))).map(toOrganicRow);
    for (const item of items) {
      if (item.type && !WEB_ROW_TYPES.has(String(item.type)) && FEATURE_LABELS[String(item.type)]) {
        features.add(String(item.type));
      }
    }
    // a featured snippet is flagged ON the organic row, it isn't a separate item
    if (rows.some((r) => r.extra.isFeaturedSnippet)) features.add("featured_snippet");
  }

  rows.sort((a, b) => a.rank - b.rank);

  return {
    engine,
    keyword,
    locationName,
    languageCode,
    generatedAt,
    totalResults: numOrUndef(result.se_results_count) ?? null,
    features: [...features].map((f) => FEATURE_LABELS[f] ?? f),
    rows,
    demo: false,
  };
}

const DEMO_DOMAINS = [
  "harborlane.example",
  "trailnotes.example",
  "kelmio.example",
  "oakfield.example",
  "cedarmarket.example",
  "northpier.example",
  "millstone.example",
  "brightloft.example",
  "fernhill.example",
  "stonebridge.example",
];

export function demoSerpReport(
  engine: SerpEngineKey,
  keyword: string,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): SerpReport {
  if (engine === "ai_mode") return aiModeSerpReport(demoAiModeAnswer(keyword), keyword, locationName, languageCode, generatedAt, { demo: true });
  const rows: SerpRow[] = Array.from({ length: 10 }, (_, i) => {
    const domain = DEMO_DOMAINS[i % DEMO_DOMAINS.length];
    if (engine === "youtube") {
      return {
        rank: i + 1,
        type: "video" as const,
        title: `${keyword} — review ${i + 1}`,
        url: `https://youtube.com/watch?v=demo${i}`,
        domain: "youtube.com",
        description: "Demo video result.",
        extra: {
          channel: `Channel ${i + 1}`,
          views: 100_000 - 8_000 * i,
          duration: "12:0" + (i % 6),
          published: "2 weeks ago",
        },
      };
    }
    if (engine === "amazon") {
      return {
        rank: i + 1,
        type: (i === 2 ? "sponsored" : "product") as SerpRow["type"],
        title: `${keyword} model ${i + 1}`,
        url: `https://amazon.com/dp/DEMO${i}`,
        domain: "amazon.com",
        description: "",
        extra: {
          price: 49 + 10 * i,
          currency: "USD",
          rating: 4.6 - 0.1 * i,
          votes: 3_200 - 200 * i,
          asin: `DEMO${i}`,
          isAmazonChoice: i === 0,
          sponsored: i === 2,
          boughtPastMonth: 1_000 - 50 * i,
        },
      };
    }
    return {
      rank: i + 1,
      type: "organic" as const,
      title: `${keyword} — ${domain}`,
      url: `https://${domain}/${keyword.replace(/\s+/g, "-")}`,
      domain,
      description: `Demo organic result for “${keyword}” from ${domain}.`,
      extra: {
        isFeaturedSnippet: i === 0,
        breadcrumb: domain,
        rating: i % 3 === 0 ? 4.5 : undefined,
      },
    };
  });

  return {
    engine,
    keyword,
    locationName,
    languageCode,
    generatedAt,
    totalResults: 12_400_000,
    features:
      engine === "amazon"
        ? ["Sponsored products", "Related searches"]
        : engine === "youtube"
          ? []
          : ["Featured snippet", "People Also Ask", "Shopping", "Related searches"],
    rows,
    demo: true,
  };
}
