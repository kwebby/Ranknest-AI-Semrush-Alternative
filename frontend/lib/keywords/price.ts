/**
 * What one Keyword Research lookup costs, as its price question shows it. The route checks an
 * approval against the same numbers, so the page and the route can't disagree.
 *
 * DataForSEO's list prices come from lib/dataforseo/prices (Labs: per call plus per keyword
 * returned). The AI source's search volume call (AI Optimization keyword data) has no list price
 * there, so its line says so instead of guessing.
 *
 * Client-safe (no server imports).
 */

import { LABS_PRICE, roundUsd, usd } from "@/lib/dataforseo/prices";
import type { KeywordSource } from "./types";

/** The most each call returns (lib/keywords/research: suggestions 1,000, questions 200, related 1,000). */
const SUGGESTIONS = 1000;
const QUESTIONS = 200;
const RELATED = 1000;
/** The AI source's model call (lib/keywords/expand): at most 2,000 tokens written, about 500 sent. */
export const EXPAND_SIZE = { tokens: 2_500, out: 2_000 };

const labs = (calls: number, items: number): number => roundUsd(calls * LABS_PRICE.perTask + items * LABS_PRICE.perItem);

export interface KeywordPrice {
  /** The most DataForSEO can charge, in USD, or null when it has no list price here. */
  high: number | null;
  /** What each call is and costs, as the question shows it. */
  lines: string[];
  /** The source also asks the user's AI model (one call). */
  aiCall: boolean;
}

export function keywordPrice(source: KeywordSource): KeywordPrice {
  if (source === "google") {
    return {
      high: labs(2, SUGGESTIONS + QUESTIONS),
      lines: [`DataForSEO Labs: keyword suggestions and question ideas, up to ${usd(labs(2, SUGGESTIONS + QUESTIONS))} (${usd(LABS_PRICE.perTask)} a call plus ${usd(LABS_PRICE.perItem)} a keyword returned).`],
      aiCall: false,
    };
  }
  if (source === "bing" || source === "amazon") {
    const name = source === "bing" ? "Bing" : "Amazon";
    return {
      high: labs(1, RELATED),
      lines: [`DataForSEO Labs: related ${name} keywords, up to ${usd(labs(1, RELATED))} (an estimate at the Google Labs list price).`],
      aiCall: false,
    };
  }
  return {
    high: null,
    lines: ["DataForSEO AI Optimization: AI search volume for about 30 keywords. The app has no list price for this call; your DataForSEO account shows what it cost."],
    aiCall: true,
  };
}
