/**
 * Live SERP fetches, one request builder per engine family.
 *
 * Google/Bing/Yahoo/Baidu share the /serp/{engine}/organic shape; Google's AI mode,
 * YouTube and Amazon each have their own endpoint with their own quirks (see the
 * language-code notes below).
 *
 * Server-only.
 */

import { dfsLiveTask, dfsPost, type DfsPayload } from "@/lib/dataforseo/client";
import { AI_MODE_PATHS, aiModePayload } from "./aimode";
import type { AiModeDevice } from "./aimode-types";
import type { RawSerpResult } from "./raw";

/**
 * One live SERP task's first result, with the `cost` DataForSEO reported for it — so every page that
 * shows a SERP can show what it really cost. Errors as dfsPost's: a task code ≥ 40000 throws.
 */
async function liveResult(path: string, payload: DfsPayload, opts?: { timeoutMs?: number }): Promise<RawSerpResult> {
  const task = await dfsLiveTask<RawSerpResult>(path, payload, opts);
  if (task.statusCode >= 40000) throw new Error(`dataforseo task ${task.statusCode}: ${task.statusMessage || "error"}`);
  const result = task.result[0];
  if (result == null) throw new Error("dataforseo: empty result");
  return { ...result, taskCost: task.cost };
}

export type SerpQuery = {
  locationName: string;
  languageCode: string;
  depth?: number;
};

/** google | bing | yahoo | baidu — the endpoints that share the organic shape. */
export function organicSerp(engine: string, keyword: string, query: SerpQuery): Promise<RawSerpResult> {
  // Baidu only indexes Chinese; anything else comes back empty, so force zh-CN.
  const languageCode =
    engine === "baidu" ? (/^zh/.test(query.languageCode) ? query.languageCode : "zh-CN") : query.languageCode;

  return liveResult(`/serp/${engine}/organic/live/advanced`, {
    keyword,
    location_name: query.locationName,
    language_code: languageCode,
    depth: query.depth ?? 20,
  });
}

/**
 * Google's AI mode returns a generated answer plus references, not a ranking list. The raw result,
 * for toSerpReport; the SERP service itself goes through lib/serp/aimode aiModeLive, which also
 * reports what the call cost. Same payload builder either way (language mapped, device, os).
 */
export function aiModeSerp(keyword: string, query: SerpQuery & { device?: AiModeDevice }): Promise<RawSerpResult> {
  return dfsPost<RawSerpResult>(
    AI_MODE_PATHS.live,
    aiModePayload({ keyword, locationName: query.locationName, languageCode: query.languageCode, device: query.device }),
    { timeoutMs: 120_000 },
  );
}

export function youtubeSerp(keyword: string, query: SerpQuery): Promise<RawSerpResult> {
  return liveResult("/serp/youtube/organic/live/advanced", {
    keyword,
    location_name: query.locationName,
    language_code: query.languageCode,
  });
}

/** Amazon marketplaces are keyed by locale, not language — "en" alone is rejected. */
const AMAZON_MARKETS: Record<string, string> = {
  "united states": "US",
  "united kingdom": "GB",
  canada: "CA",
  australia: "AU",
  india: "IN",
  germany: "DE",
  france: "FR",
  spain: "ES",
  brazil: "BR",
};

export function amazonSerp(keyword: string, query: SerpQuery): Promise<RawSerpResult> {
  const market = AMAZON_MARKETS[query.locationName.toLowerCase()] ?? "US";
  return liveResult("/merchant/amazon/products/live/advanced", {
    keyword,
    location_name: query.locationName,
    language_code: `${query.languageCode}_${market}`,
    depth: query.depth ?? 20,
  });
}
