// The made-up task_get answer in ./fixtures, and small builders for reviews. Imported by the tests, not run.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Coverage, Review, ReviewSet } from "../types";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The fixture's whole task_get answer (a fresh copy each time). */
export function taskGetSample(): { tasks: { id: string; status_code: number; status_message: string; cost: number; result: Record<string, unknown>[] }[] } {
  const parsed = JSON.parse(readFileSync(path.join(here, "fixtures", "reviews-task-get.sample.json"), "utf8")) as { _fixture: string; response: never };
  if (!/^made up, in the shape of DataForSEO's documented/.test(parsed._fixture)) throw new Error("the fixture must say it's made up");
  return structuredClone(parsed.response);
}

/** The fixture's result[0], optionally for another business. */
export function resultSample(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...taskGetSample().tasks[0].result[0], ...over };
}

export const NOW = Date.parse("2026-12-05T12:00:00Z");
export const DAY = 86_400_000;

let n = 0;
/** A review `daysAgo` days before NOW. */
export function review(over: Partial<Review> & { daysAgo?: number } = {}): Review {
  const { daysAgo = 1, ...rest } = over;
  n++;
  return {
    id: `r${n}`,
    rating: 5,
    text: null,
    at: new Date(NOW - daysAgo * DAY).toISOString(),
    timeAgo: null,
    author: `Person ${n}`,
    localGuide: false,
    authorReviews: null,
    authorPhotos: null,
    reply: null,
    replyAt: null,
    photos: 0,
    highlights: [],
    language: null,
    url: null,
    ...rest,
  };
}

export const COMPLETE: Coverage = { complete: true, since: null, gap: false };

export function set(over: Partial<ReviewSet> = {}): ReviewSet {
  return { cid: "c1", placeId: null, name: "Sample Dental Studio", own: true, rating: null, reviewsCount: null, reviews: [], coverage: COMPLETE, pulledAt: null, pulls: 1, ...over };
}
