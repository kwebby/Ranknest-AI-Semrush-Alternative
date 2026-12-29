/**
 * Prompt Research shaping — the category catalog, the card/category/report builders and
 * the sample report shown before a live run.
 *
 * Kept apart from lib/geo/prompts.ts (server-only) so the view can render the demo and
 * reuse the category ordering in the browser bundle.
 *
 * Difficulty is only *estimated* when DataForSEO has no SERP data for a prompt: longer
 * prompts are easier (fewer competitors chase them), buying intent is harder, and a
 * plain definition query is easier still. The estimate is always flagged on the card so
 * the UI can mark it.
 */

import type {
  MonthlySearches,
  PromptCard,
  PromptCategory,
  PromptIntent,
  PromptResearchReport,
} from "./types";

/** The buckets prompts are grouped into, in display order. */
export const PROMPT_CATEGORIES: { name: string; description: string }[] = [
  { name: "How-tos", description: "Step-by-step “how do I…” prompts" },
  { name: "Questions", description: "Who / what / why / when / which questions" },
  { name: "Pain Points", description: "Frustrations, problems & “why won’t…” prompts" },
  { name: "Comparisons", description: "“X vs Y” and head-to-head prompts" },
  { name: "Best & Alternatives", description: "“best…”, “top…” & alternative-seeking prompts" },
  { name: "Definitions", description: "“what is…” concept & meaning prompts" },
  { name: "Use Cases", description: "Applications, examples & scenarios" },
];

const CATEGORY_ORDER = PROMPT_CATEGORIES.map((c) => c.name);
const CATEGORY_DESCRIPTIONS = Object.fromEntries(PROMPT_CATEGORIES.map((c) => [c.name, c.description])) as Record<
  string,
  string
>;

/**
 * Snap a model-invented category name onto one of ours. Anything unrecognised is kept
 * but Title Cased, so a genuinely new cluster survives instead of being dropped.
 */
export function normalizeCategory(raw: string | undefined): string {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!value) return "Other";
  if (/(how[\s-]?to|how do|step|guide|tutorial|setup|install|configure)/.test(value)) return "How-tos";
  if (/(pain|problem|frustrat|won['’]?t|not working|error|issue|fix|troubleshoot|struggl)/.test(value))
    return "Pain Points";
  if (/(vs\b|versus|compar|difference|better)/.test(value)) return "Comparisons";
  if (/(best|top\b|alternativ|recommend|cheapest|leading)/.test(value)) return "Best & Alternatives";
  if (/(what is|what are|defin|meaning|explain)/.test(value)) return "Definitions";
  if (/(use case|example|scenario|application|when to use|ideas)/.test(value)) return "Use Cases";
  if (/(question|who|what|why|when|which|where)/.test(value)) return "Questions";
  return String(raw).trim().replace(/\w\S*/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
}

const INTENTS = ["informational", "navigational", "commercial", "transactional"];

/** DataForSEO's intent label, or "unknown" for anything we don't recognise. */
export function normalizeIntent(label: string | undefined | null): PromptIntent {
  const value = String(label ?? "").toLowerCase();
  return (INTENTS.includes(value) ? value : "unknown") as PromptIntent;
}

/** AI monthly volumes → a plain oldest-first series for the card sparkline. */
export function monthlyHistory(series: MonthlySearches | undefined | null): number[] {
  if (!series) return [];
  if (Array.isArray(series)) {
    return [...series]
      .sort((a, b) => a.year - b.year || a.month - b.month)
      .map((point) => Number(point.search_volume) || 0);
  }
  return Object.entries(series)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, value]) => Number(value) || 0);
}

const average = (values: number[]): number | null =>
  values.length ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length) : null;

export type PromptCardInput = {
  prompt: string;
  category: string;
  aiSearchVolume: number | null;
  intent: PromptIntent;
  intentConfidence: number | null;
  difficulty: number | null;
  difficultyEstimated?: boolean;
  history: number[];
};

/** One card, with word count and trend derived from the raw inputs. */
export function toPromptCard(input: PromptCardInput): PromptCard {
  return {
    prompt: input.prompt,
    category: input.category,
    aiSearchVolume: input.aiSearchVolume,
    intent: input.intent,
    intentConfidence: input.intentConfidence,
    difficulty: input.difficulty,
    difficultyEstimated: input.difficultyEstimated,
    wordCount: input.prompt.trim().split(/\s+/).filter(Boolean).length,
    history: input.history,
    trendPct: trendPct(input.history),
  };
}

/** First → last percentage change of the volume history. */
function trendPct(history: number[]): number | null {
  if (history.length < 2) return null;
  const first = history[0];
  const last = history[history.length - 1];
  return first ? Math.round(((last - first) / first) * 100) : null;
}

/** Bundle cards into a category, highest AI volume first. */
export function buildCategory(name: string, cards: PromptCard[], description?: string): PromptCategory {
  const sorted = [...cards].sort((a, b) => (b.aiSearchVolume ?? 0) - (a.aiSearchVolume ?? 0));
  return {
    name,
    description: description ?? CATEGORY_DESCRIPTIONS[name],
    cards: sorted,
    count: sorted.length,
    totalAiVolume: sorted.reduce((sum, card) => sum + (card.aiSearchVolume ?? 0), 0),
    avgDifficulty: average(sorted.map((card) => card.difficulty).filter((d): d is number => d != null)),
  };
}

export type PromptReportInput = {
  seed: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  categories: PromptCategory[];
  demo?: boolean;
  note?: string;
};

/**
 * Order the categories (known ones first, in catalog order; anything invented after
 * them by volume), drop the empty ones and roll up the totals.
 */
export function buildPromptReport(input: PromptReportInput): PromptResearchReport {
  const categories = [...input.categories]
    .filter((category) => category.cards.length > 0)
    .sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a.name);
      const ib = CATEGORY_ORDER.indexOf(b.name);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b.totalAiVolume - a.totalAiVolume;
    });
  const cards = categories.flatMap((category) => category.cards);
  return {
    seed: input.seed,
    locationName: input.locationName,
    languageCode: input.languageCode,
    generatedAt: input.generatedAt,
    demo: !!input.demo,
    note: input.note,
    categories,
    totals: {
      prompts: cards.length,
      categories: categories.length,
      totalAiVolume: cards.reduce((sum, card) => sum + (card.aiSearchVolume ?? 0), 0),
      avgDifficulty: average(cards.map((card) => card.difficulty).filter((d): d is number => d != null)),
    },
  };
}

/** Difficulty guess for prompts DataForSEO has no SERP data for. 5…92. */
export function estimateDifficulty(prompt: string, intent: PromptIntent): number {
  let score = 70 - (prompt.trim().split(/\s+/).filter(Boolean).length - 3) * 7;
  if (intent === "transactional" || intent === "commercial") score += 12;
  if (/^(what is|what are|define)/i.test(prompt.trim())) score -= 8;
  return Math.max(5, Math.min(92, Math.round(score)));
}

/** Seed prompts for the sample report, one template set per category. */
const DEMO_TEMPLATES: { category: string; intent: PromptIntent; prompts: (seed: string) => string[] }[] = [
  {
    category: "How-tos",
    intent: "informational",
    prompts: (s) => [
      `how to get started with ${s}`,
      `how to set up ${s} for a small business`,
      `how do I improve my ${s} strategy`,
      `how to measure ${s} results`,
      `how to automate ${s}`,
    ],
  },
  {
    category: "Questions",
    intent: "informational",
    prompts: (s) => [
      `what does ${s} cost`,
      `is ${s} worth it`,
      `why is ${s} important`,
      `which ${s} tool should I use`,
      `when should I invest in ${s}`,
    ],
  },
  {
    category: "Pain Points",
    intent: "informational",
    prompts: (s) => [
      `why isn't my ${s} working`,
      `common ${s} mistakes to avoid`,
      `${s} not delivering results`,
      `how to fix ${s} problems`,
      `troubleshooting ${s}`,
    ],
  },
  {
    category: "Comparisons",
    intent: "commercial",
    prompts: (s) => [
      `${s} vs competitors`,
      `best ${s} compared`,
      `${s} alternatives compared`,
      `is ${s} better than the alternatives`,
    ],
  },
  {
    category: "Best & Alternatives",
    intent: "commercial",
    prompts: (s) => [
      `best ${s} tools in 2026`,
      `top ${s} solutions for startups`,
      `cheapest ${s} options`,
      `${s} alternatives for enterprises`,
    ],
  },
  {
    category: "Definitions",
    intent: "informational",
    prompts: (s) => [`what is ${s}`, `${s} meaning explained`, `${s} for beginners`, `how does ${s} work`],
  },
  {
    category: "Use Cases",
    intent: "commercial",
    prompts: (s) => [
      `${s} examples for ecommerce`,
      `${s} use cases for agencies`,
      `when to use ${s}`,
      `${s} for content marketing`,
    ],
  },
];

/**
 * The sample report. Volumes are pseudo-random but seeded off the topic string, so the
 * same topic always renders the same numbers — a demo that reshuffles on every keystroke
 * looks broken.
 */
export function demoPromptResearch(
  seedInput: string,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): PromptResearchReport {
  const seed = seedInput.trim() || "generative engine optimization";
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (31 * hash + seed.charCodeAt(i)) >>> 0;
  const rand = (n: number): number => {
    const x = 1e4 * Math.sin(hash + 99.7 * n);
    return x - Math.floor(x);
  };

  let index = 0;
  const categories = DEMO_TEMPLATES.map((template) => {
    const cards = template.prompts(seed).map((prompt) => {
      const n = index++;
      const volume = Math.round(200 + 9e3 * rand(n));
      const history = Array.from({ length: 12 }, (_, month) =>
        Math.max(0, Math.round(volume * (0.65 + 0.5 * Math.sin((month + n) / 2 + rand(n))))),
      );
      return toPromptCard({
        prompt,
        category: template.category,
        aiSearchVolume: volume,
        intent: template.intent,
        intentConfidence: 0.8 + 0.19 * rand(n),
        difficulty: estimateDifficulty(prompt, template.intent),
        history,
      });
    });
    return buildCategory(template.category, cards);
  });

  return buildPromptReport({
    seed,
    locationName,
    languageCode,
    generatedAt,
    categories,
    demo: true,
    note: "Demo data — add your Keyword & SERP Data (DataForSEO) credentials in Settings → API Keys to run live prompt research.",
  });
}
