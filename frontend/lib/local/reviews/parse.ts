/**
 * DataForSEO Google Reviews → Review. Reads what the real API sends (business_data/google/reviews/task_get):
 * `result[0] = { title, cid, place_id, rating{value,votes_count}, reviews_count, items_count, items[] }`, each item a
 * `google_reviews_search` (review_id, review_text, original_review_text, timestamp "2026-11-20 14:03:22 +00:00",
 * time_ago, rating{value}, profile_name, local_guide, reviews_count, photos_count, owner_answer, owner_timestamp,
 * review_highlights[{feature,assessment}], images[], original_language, review_url). Client-safe, pure.
 *
 * Nothing here is trusted: text stays text, and an address is kept only when it's Google's own over https.
 */

import type { Review, ReviewsInfo } from "./types";

type Item = Record<string, unknown>;

const record = (v: unknown): Item => (v && typeof v === "object" && !Array.isArray(v) ? (v as Item) : {});
const text = (v: unknown, max = 8000): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const idOf = (v: unknown): string | null => text(v, 200) ?? (typeof v === "number" && Number.isFinite(v) ? String(v) : null);

/**
 * DataForSEO's "2026-11-20 14:03:22 +00:00" (or an ISO string) → ISO, or null. Read by hand, because Safari's
 * Date doesn't read the space-separated form.
 */
export function isoOf(v: unknown): string | null {
  const s = text(v, 64);
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!m) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  const [, y, mo, d, h, mi, se = "00", zone = "Z"] = m;
  const z = zone === "Z" ? "Z" : zone.includes(":") ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${se}${z}`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Only Google's own review pages, over https: nothing else from a result is ever linked. */
export function googleUrl(v: unknown): string | null {
  const s = text(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return /^(www\.|maps\.)?google\.[a-z.]{2,8}$/i.test(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** One `google_reviews_search` item, or null when it has no review id (it can't be merged without one). */
export function reviewOf(raw: unknown): Review | null {
  const item = record(raw);
  const id = idOf(item.review_id);
  if (!id) return null;
  const stars = number(record(item.rating).value);
  const highlights = Array.isArray(item.review_highlights)
    ? item.review_highlights
        .map((h) => record(h))
        .map((h) => ({ feature: text(h.feature, 80) ?? "", assessment: text(h.assessment, 80) ?? "" }))
        .filter((h) => h.feature && h.assessment)
        .slice(0, 8)
    : [];
  const images = Array.isArray(item.images) ? item.images.length : 0;
  // `original_language` can be set on reviews that weren't translated: only an original text or a translated
  // language says Google translated it.
  const translated = !!text(item.original_review_text) || !!text(item.translated_language, 20);
  return {
    id,
    rating: stars !== null && stars >= 1 && stars <= 5 ? stars : null,
    text: text(item.review_text) ?? text(item.original_review_text),
    at: isoOf(item.timestamp),
    timeAgo: text(item.time_ago, 60),
    author: text(item.profile_name, 120),
    localGuide: item.local_guide === true,
    authorReviews: number(item.reviews_count),
    authorPhotos: number(item.photos_count),
    reply: text(item.owner_answer) ?? text(item.original_owner_answer),
    replyAt: isoOf(item.owner_timestamp),
    photos: Math.max(images, 0),
    highlights,
    language: translated ? text(item.original_language, 20) : null,
    url: googleUrl(item.review_url),
  };
}

/** A task_get result (`result[0]`): the business's figures and its reviews, newest first as asked. */
export function resultOf(raw: unknown): { info: ReviewsInfo; reviews: Review[] } {
  const r = record(raw);
  const rating = record(r.rating);
  const items = Array.isArray(r.items) ? r.items : [];
  const seen = new Set<string>();
  const reviews: Review[] = [];
  for (const item of items) {
    const review = reviewOf(item);
    if (review && !seen.has(review.id)) {
      seen.add(review.id);
      reviews.push(review);
    }
  }
  return {
    info: {
      cid: idOf(r.cid),
      placeId: text(r.place_id, 200),
      name: text(r.title, 200),
      rating: number(rating.value),
      reviewsCount: number(r.reviews_count) ?? number(rating.votes_count),
      itemsCount: number(r.items_count) ?? reviews.length,
    },
    reviews,
  };
}
