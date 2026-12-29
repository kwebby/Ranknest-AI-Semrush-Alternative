import { GOOGLE_AI_MODE_PRICE, roundUsd, usd } from "@/lib/dataforseo/prices";
import { brandFromDomain } from "@/lib/geo/aivis-demo";
import { ownsHost } from "@/lib/geo/owns";
import { AI_MODE_MODEL, PROVIDERS, answerEstimate, providerMeta } from "@/lib/geo/ai-responses";
import { factsOf, hostKey, plainText, whoOf, type Who } from "@/lib/geo/visibility/parse";
import type { AiModeDevice } from "@/lib/serp/aimode-types";
import type { RowActionItem } from "@/components/actions/actionItems";

/**
 * AI Responses' data, and everything worked out from it: what a run would cost, where your site is in
 * each answer, and which sites and brands the answers share. No React, no requests, so it can be tested
 * by itself.
 */

export type ProviderId = "chat_gpt" | "gemini" | "claude" | "perplexity" | "ai_mode";

/** Every assistant, in the order they're always shown. */
export const PROVIDER_ORDER: readonly ProviderId[] = PROVIDERS;
export { AI_MODE_MODEL, providerMeta };

export interface AiModel {
  name: string;
  webSearch?: boolean;
  reasoning?: boolean;
}

export interface AiSource {
  url: string;
  title: string;
}

export interface AiAnswer {
  provider: ProviderId;
  model?: string;
  answer: string;
  reasoning?: string | null;
  fanOut: string[];
  sources: AiSource[];
  webSearch?: boolean;
  cost?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
  datetime?: string | null;
  /* Google AI Mode only */
  checkUrl?: string;
  followUps?: string[];
  ads?: { title: string; url: string; domain: string; websiteName: string }[];
  market?: string;
}

export interface AiRun {
  provider: ProviderId;
  model: string;
  status: "loading" | "done" | "error";
  answer?: AiAnswer;
  error?: string;
  /** The route's own words, when they say more than the code (an unsupported AI Mode language). */
  message?: string;
  /** The sample answer (no DataForSEO login): its "cost" is made up, so no price is shown for it. */
  demo?: boolean;
}

export interface AiBrandMention {
  name: string;
  sentiment: "positive" | "neutral" | "negative";
  mentionedBy: ProviderId[];
  note?: string;
}

export interface AiAnalysis {
  intent: string;
  intentSummary?: string;
  consensus: string[];
  divergence: string[];
  brands: AiBrandMention[];
  facts: string[];
  brainstorm: string[];
  relatedTopics: string[];
}

export interface AiBundle {
  prompt: string;
  createdAt: string;
  answers: AiAnswer[];
  analysis: AiAnalysis | null;
}

/** Where and how Google AI Mode is asked (its card's controls; the other four pick a model). */
export interface AiModeMarket {
  location: string;
  language: string;
  device: AiModeDevice;
}

export interface RunRequest {
  provider: ProviderId;
  model: string;
  webSearch: boolean;
  /** Google AI Mode only: where and how it is asked. */
  market?: AiModeMarket;
}

/* ----------------------------------------------------------------- prices */

/** One line of the cost card, and what it adds to the total (an assistant's price is a range: its tokens are billed through). */
export function priceLine(r: RunRequest, languageName: string): { provider: ProviderId; text: string; low: number; high: number } {
  const label = providerMeta(r.provider).label;
  if (r.provider === "ai_mode" && r.market) {
    const p = GOOGLE_AI_MODE_PRICE.live;
    return { provider: r.provider, text: `${label} (${r.market.device}, ${r.market.location}, ${languageName}): ${usd(p)}`, low: p, high: p };
  }
  // By the model picked: a Claude Opus answer costs many times a Haiku one (lib/dataforseo/prices).
  const est = answerEstimate(r.provider, r.model);
  return { provider: r.provider, text: `${label} (${r.model}${r.webSearch ? ", web search" : ""}): about ${usd(est.low)}–${usd(est.high)}`, low: est.low, high: est.high };
}

/** What all the answers together should cost: "$0.004", or "about $0.034–$0.304". */
export function totalPrice(lines: readonly { low: number; high: number }[]): string {
  const low = roundUsd(lines.reduce((n, l) => n + l.low, 0));
  const high = roundUsd(lines.reduce((n, l) => n + l.high, 0));
  return low === high ? usd(low) : `about ${usd(low)}–${usd(high)}`;
}

/** What DataForSEO said these answers cost, summed (its own money_spent / cost); null when none said, or any was a sample. */
export function spentOf(runs: readonly AiRun[]): number | null {
  const done = runs.filter((r) => r.answer);
  if (!done.length || done.some((r) => r.demo)) return null;
  const costs = done.map((r) => r.answer?.cost).filter((c): c is number => typeof c === "number");
  return costs.length ? Math.round(costs.reduce((n, c) => n + c, 0) * 1e6) / 1e6 : null;
}

export function formatCost(cost: number | null | undefined): string {
  if (cost == null) return "—";
  if (cost === 0) return "$0";
  if (cost < 0.001) return "<$0.001";
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

/* ----------------------------------------------------------------- saved runs */

/** A saved run's answers as they were. Runs saved by older versions may have no lists. */
export function runsOfBundle(bundle: AiBundle): AiRun[] {
  return bundle.answers.map((answer) => ({
    provider: answer.provider,
    model: answer.model ?? "",
    status: "done",
    answer: { ...answer, fanOut: answer.fanOut ?? [], sources: answer.sources ?? [] },
  }));
}

/** The bundle in a saved run, or null when it doesn't hold one. */
export function bundleOf(data: unknown): AiBundle | null {
  const bundle = (data as { bundle?: AiBundle } | null | undefined)?.bundle;
  return bundle && typeof bundle.prompt === "string" && Array.isArray(bundle.answers) && bundle.answers.length ? bundle : null;
}

/* ----------------------------------------------------------- what they share */

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Whose site and name to look for: the property picked in the sidebar. Null without one. */
export function youOf(siteUrl: string | null | undefined): Who | null {
  const host = hostKey(siteUrl ?? "");
  return host.includes(".") ? whoOf(host, brandFromDomain(host)) : null;
}

/** Where your site is in an answer: the same rules as AI Visibility's checks and the saved mentions. */
export interface Standing {
  state: "cited" | "named" | "absent";
  /** Your first place in its sources. */
  place: number | null;
}

/** An answer with what was worked out from it. */
export interface Read {
  provider: ProviderId;
  answer: AiAnswer;
  /** The sites it cites, each with its first place in the sources and that page. */
  sites: { host: string; place: number; url: string }[];
  /** Null when no property is picked. */
  you: Standing | null;
  /** Your name is in its text, whether or not it cites you. */
  named: boolean;
}

const NOBODY: Who = { domain: "", brand: "", re: null };

export function readAnswers(runs: readonly AiRun[], who: Who | null): Read[] {
  return runs.flatMap((run) => {
    if (!run.answer || run.status !== "done") return [];
    const { answer } = run;
    const facts = factsOf({ answered: true, text: plainText(answer.answer), sources: answer.sources, who: who ?? NOBODY });
    return [
      {
        provider: run.provider,
        answer,
        sites: facts.d.map((d) => ({ host: d.d, place: d.p, url: d.u })),
        you: who ? { state: facts.c ? ("cited" as const) : facts.m ? ("named" as const) : ("absent" as const), place: facts.p } : null,
        named: !!who && facts.m,
      },
    ];
  });
}

/** "You: cited #1", with its mark. */
export function standingText(s: Standing): { tone: "ok" | "mid" | "bad"; text: string } {
  if (s.state === "cited") return { tone: "ok", text: `You: cited #${s.place}` };
  if (s.state === "named") return { tone: "mid", text: "You: named, not linked" };
  return { tone: "bad", text: "You: absent" };
}

/** A site and where it is in each answer (null: that answer doesn't cite it). */
export interface SiteRow {
  host: string;
  you: boolean;
  places: (number | null)[];
  pages: { provider: ProviderId; url: string }[];
  count: number;
}

/** Every site the answers cite: the ones most answers share first, then by their best place. */
export function siteRows(reads: readonly Read[], who: Who | null): SiteRow[] {
  const hosts = new Set(reads.flatMap((r) => r.sites.map((s) => s.host)));
  const rows = [...hosts].map((host): SiteRow => {
    const found = reads.map((r) => r.sites.find((s) => s.host === host));
    return {
      host,
      you: !!who && ownsHost(who.domain, host),
      places: found.map((s) => s?.place ?? null),
      pages: found.flatMap((s, i) => (s?.url ? [{ provider: reads[i].provider, url: s.url }] : [])),
      count: found.filter(Boolean).length,
    };
  });
  const best = (r: SiteRow) => Math.min(...r.places.map((p) => p ?? Infinity));
  return rows.sort((a, b) => b.count - a.count || best(a) - best(b) || a.host.localeCompare(b.host));
}

/** The answers at a glance: how many cite you, how many name you, and how many sites they cite between them. */
export function together(reads: readonly Read[], sites: readonly SiteRow[]): [label: string, value: string][] {
  const of = (n: number) => `${n} of ${reads.length}`;
  const yours = reads.filter((r) => r.you);
  return [
    ...(yours.length
      ? ([
          ["Cite your site", of(yours.filter((r) => r.you!.state === "cited").length)],
          ["Name your brand", of(reads.filter((r) => r.named).length)],
        ] as [string, string][])
      : []),
    ["Different sites cited", String(sites.length)],
  ];
}

/* ------------------------------------------------------------- row actions */

/** An answer's markdown as plain prose: notes and the clipboard escape markdown, so `**` would show literally. */
export function plainAnswer(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/(\*\*|__|`)/g, "");
}

const SOURCE = "AI responses";

export const answerItem = (answer: AiAnswer, label: string, prompt: string): RowActionItem => ({
  source: SOURCE,
  title: `${label}: ${prompt}`,
  fields: [
    ["Model", answer.model],
    ["Web search", !!answer.webSearch],
    ["Searched", answer.fanOut.join("; ")],
    ["Sources", answer.sources.map((src) => hostOf(src.url)).join(", ")],
  ],
  text: plainAnswer(answer.answer),
  thirdParty: true,
});

export const sourceItem = (s: AiSource, label: string, prompt: string): RowActionItem => {
  const host = hostOf(s.url);
  return {
    source: SOURCE,
    title: s.title || host,
    fields: [
      ["Cited by", label],
      ["Prompt", prompt],
      ["Site", host],
    ],
    url: s.url,
    thirdParty: true,
  };
};

export const brandItem = (brand: AiBrandMention, total: number, prompt: string): RowActionItem => ({
  source: SOURCE,
  title: brand.name,
  fields: [
    ["Sentiment", brand.sentiment],
    ["Mentioned by", `${brand.mentionedBy.map((id) => providerMeta(id).label).join(", ")} (${brand.mentionedBy.length}/${total})`],
    ["Prompt", prompt],
  ],
  text: brand.note,
  thirdParty: true,
});

export const analysisItem = (analysis: AiAnalysis, total: number, prompt: string): RowActionItem => ({
  source: SOURCE,
  title: `Collective AI analysis: ${prompt}`,
  fields: [
    ["Intent", analysis.intent],
    ["Consensus", analysis.consensus.join("; ")],
    ["Where they differ", analysis.divergence.join("; ")],
    ["Brands mentioned", analysis.brands.map((b) => b.name).join(", ")],
    ["Key facts", analysis.facts.join("; ")],
    ["Brainstorm next", analysis.brainstorm.join("; ")],
    ["Related topics", analysis.relatedTopics.join(", ")],
    ["Models compared", total],
  ],
  text: analysis.intentSummary,
  thirdParty: true,
});

/** A site in the "which sites each answer cites" table, with its place in each answer. */
export const siteItem = (row: SiteRow, reads: readonly Read[], prompt: string): RowActionItem => ({
  source: SOURCE,
  title: row.host,
  fields: [
    ["Cited by", `${row.count} of ${reads.length}`],
    ...reads.map((r, i) => [providerMeta(r.provider).label, row.places[i] ? `#${row.places[i]}` : "No"] as const),
    ["Prompt", prompt],
  ],
  url: row.pages[0]?.url,
  thirdParty: true,
});
