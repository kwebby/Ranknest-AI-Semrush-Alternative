/**
 * Reviews: the shapes a review pull keeps and the wall reads. Client-safe: no server imports.
 *
 * A pull is one `reviews` run (lib/local/store). Its data holds one target per business asked for (the
 * user's own and up to three competitors), each one DataForSEO Google Reviews task. The task id is saved
 * the moment DataForSEO gives it, so collecting after a restart is free (results are kept 30 days). The
 * wall is every pull of a business merged by review id, newest pull winning (a reply may come later).
 */

/** One review as Google shows it, read from a DataForSEO `google_reviews_search` item. Every text field is untrusted. */
export interface Review {
  /** `review_id`: what pulls are merged by. */
  id: string;
  /** 1–5, or null when Google gave none. */
  rating: number | null;
  /** What the reviewer wrote (Google's translation when it translated). Null for a rating with no words. */
  text: string | null;
  /** When it was posted (ISO), from `timestamp`. */
  at: string | null;
  /** "a week ago", as Google said it on the day it was pulled. */
  timeAgo: string | null;
  author: string | null;
  localGuide: boolean;
  /** How many reviews and photos the reviewer has posted anywhere. */
  authorReviews: number | null;
  authorPhotos: number | null;
  /** The owner's reply, and when (ISO). */
  reply: string | null;
  replyAt: string | null;
  /** How many photos the review has. They're never loaded. */
  photos: number;
  /** "Service: 5/5" and the like, when Google shows them. */
  highlights: { feature: string; assessment: string }[];
  /** The language it was written in, when Google translated it. */
  language: string | null;
  /** The review on Google, only when it's a Google address. */
  url: string | null;
}

/** What a reviews result says about the business itself. */
export interface ReviewsInfo {
  cid: string | null;
  placeId: string | null;
  name: string | null;
  /** Google's rating (rounded to one decimal) and its review count, on the day of the pull. */
  rating: number | null;
  reviewsCount: number | null;
  /** How many reviews this result carried. */
  itemsCount: number;
}

export type Queue = "standard" | "priority";

/**
 * posting      written before sending; looked for by its tag if the answer to the POST never came
 * posted       DataForSEO gave it a task id (it's paid for)
 * done         collected
 * failed       DataForSEO refused or failed it; `note` says why and whether it was charged
 * unconfirmed  the POST's answer never came and the task never showed up: it may have been charged
 */
export type TargetStatus = "posting" | "posted" | "done" | "failed" | "unconfirmed";

/** One business in a pull: one Google Reviews task. */
export interface PullTarget {
  cid: string;
  name: string;
  /** The user's own business (the rest are competitors). */
  own: boolean;
  /** How many of the newest reviews were asked for (tens). */
  depth: number;
  /** "new": a later pull that fetches only the newest few, to merge into what's there. */
  mode: "first" | "new";
  /** Sent with the task, so a POST whose answer was lost can be found in tasks_ready. */
  tag: string;
  taskId: string | null;
  status: TargetStatus;
  postedAt: string;
  /** What DataForSEO reported charging for this task (posting and collecting). */
  cost: number;
  note: string | null;
  info: ReviewsInfo | null;
  reviews: Review[];
  collectedAt: string | null;
}

/** A reviews run's `data`. */
export interface PullData {
  version: 1;
  queue: Queue;
  locationName: string;
  languageCode: string;
  targets: PullTarget[];
}

/** How much of a business's history the merged pulls cover, for counts over time. */
export interface Coverage {
  /** Every review the business had was pulled at some point. */
  complete: boolean;
  /** Without gaps from this date (ISO) to the newest pull. Null when complete or nothing was pulled. */
  since: string | null;
  /** A later small pull didn't reach back to the earlier ones: reviews in between are missing. */
  gap: boolean;
}

/** One business's merged reviews, as the wall shows them. */
export interface ReviewSet {
  cid: string;
  /** Google's place id, when a pull gave one (for "Reply on Google" when a review has no link of its own). */
  placeId: string | null;
  name: string;
  own: boolean;
  /** Google's figures from the newest pull. */
  rating: number | null;
  reviewsCount: number | null;
  /** Newest first. */
  reviews: Review[];
  coverage: Coverage;
  pulledAt: string | null;
  pulls: number;
}

/** A business that can be pulled as a competitor, and where it was found. */
export interface Candidate {
  cid: string;
  name: string;
  rating: number | null;
  reviews: number | null;
  source: "grid" | "nearby" | "watched" | "pulled";
  /** Already pulled before: a later pull can fetch only the new ones. */
  pulled: boolean;
  /** In the newest map grid scan: at how many points it was in the top 3, of how many. Null when it wasn't scanned. */
  top3: { points: number; of: number } | null;
}

/** A pull while it runs, for the page's progress line. */
export interface ActivePull {
  id: string;
  label: string;
  status: "running" | "done" | "failed" | "interrupted";
  createdAt: string;
  finishedAt: string | null;
  cost: number | null;
  /** Why part of it failed, when it did. */
  note: string | null;
  targets: Pick<PullTarget, "cid" | "name" | "own" | "depth" | "status" | "note">[];
}

/**
 * The owner's reply to a review, drafted with AI and edited here, kept until it's posted on Google. Stored in
 * <data>/local-review-drafts.json, by business and then by `${cid}|${reviewId}`.
 */
export interface ReplyDraft {
  text: string;
  /** Which model wrote the last version ("" when the user wrote or replaced it all). */
  model: string;
  /** When it was written or last saved. */
  at: string;
  /** The user changed the AI's words. */
  edited: boolean;
  /** The user said they posted it on Google. Shown until a pull brings Google's own answer. */
  repliedAt: string | null;
}

/** Which AI writes drafts, and what that costs, in words (the app has no price list for text models). */
export interface ReplyWriter {
  model: string;
  line: string;
}

/** GET /api/local/reviews?business=… */
export interface ReviewsReply {
  /** The business's reply drafts, by `${cid}|${reviewId}`. */
  drafts: Record<string, ReplyDraft>;
  /** Null when no AI is set up. */
  writer: ReplyWriter | null;
  sets: ReviewSet[];
  candidates: Candidate[];
  /** Pulls still being collected, newest first. */
  active: ActivePull[];
  /** The newest finished pull. */
  last: ActivePull | null;
}

/** GET /api/local/reviews?business=…&progress=1: only what a page needs while a pull is collected. */
export interface ReviewsProgress {
  active: ActivePull[];
  /** The newest finished pull: when it changes, the page loads the reviews again. */
  lastId: string | null;
  /** A running pull nobody here is collecting (the app stopped): the route resumes it. */
  unowned: boolean;
}

/** The summary a finished pull leaves for the overview: responseRate 0–1, perMonth reviews a month. */
export interface ReviewsSummary {
  count: number;
  average: number | null;
  responseRate: number | null;
  perMonth: number | null;
}

/** DataForSEO's most reviews per task. */
export const MAX_DEPTH = 4490;
/** First-pull sizes offered, and the "only new ones" sizes. */
export const FIRST_DEPTHS = [50, 100, 200] as const;
export const NEW_DEPTHS = [20, 50] as const;
export const MAX_COMPETITORS = 3;
