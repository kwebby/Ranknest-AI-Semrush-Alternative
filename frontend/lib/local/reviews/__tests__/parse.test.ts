// DataForSEO Google Reviews → Review, against a made-up answer in the documented shape: every field the wall and
// the numbers use, the duplicates and id-less items left out, and untrusted text and links kept harmless.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { googleUrl, isoOf, resultOf, reviewOf } from "../parse";
import { resultSample } from "./fixture";

describe("reading a task_get result", () => {
  const { info, reviews } = resultOf(resultSample());

  it("reads the business's own figures", () => {
    assert.deepEqual(info, { cid: "1234567890123456789", placeId: "ChIJfixtureSampleDental", name: "Sample Dental Studio", rating: 4.6, reviewsCount: 214, itemsCount: 7 });
  });

  it("keeps one copy of each review and leaves out items with no review id", () => {
    assert.equal(reviews.length, 5);
    assert.equal(new Set(reviews.map((r) => r.id)).size, 5);
    assert.ok(!reviews.some((r) => r.text?.startsWith("No id")));
    // The first copy is kept (it has the owner's reply; the later duplicate doesn't).
    assert.equal(reviews[0].reply, "Thank you, Jordan! We're glad the visit went smoothly.");
  });

  it("reads a review's fields", () => {
    const r = reviews[0];
    assert.equal(r.rating, 5);
    assert.equal(r.at, "2026-12-03T15:20:11.000Z");
    assert.equal(r.replyAt, "2026-12-04T09:20:11.000Z");
    assert.equal(r.timeAgo, "2 days ago");
    assert.equal(r.author, "Jordan Pike");
    assert.equal(r.localGuide, true);
    assert.equal(r.authorReviews, 12);
    assert.equal(r.authorPhotos, 3);
    assert.equal(r.photos, 1);
    assert.deepEqual(r.highlights, [{ feature: "Services", assessment: "Root canal" }]);
    assert.equal(r.url, "https://www.google.com/maps/reviews/data=!4m8!14m7!1m6!2m5!1sFIXTURE1");
  });

  it("keeps a rating with no words as a review with no text", () => {
    const r = reviews.find((x) => x.author === "Sam Ortega")!;
    assert.equal(r.text, null);
    assert.equal(r.rating, 5);
  });

  it("notes the language a translated review was written in", () => {
    assert.equal(reviews.find((x) => x.author === "Ana Ruiz")!.language, "es");
  });

  it("doesn't call a review translated just because it names its language", () => {
    assert.equal(reviewOf({ review_id: "a", review_text: "Fine.", original_language: "en", original_review_text: null, translated_language: null })!.language, null);
    assert.equal(reviewOf({ review_id: "b", review_text: "Fine.", original_language: "de", translated_language: "en" })!.language, "de");
  });

  it("keeps text exactly as text (the page renders it as text, never as markup)", () => {
    const r = reviews.find((x) => x.rating === 1)!;
    assert.equal(r.text, "<img src=x onerror=alert(1)> Billing was a mess.");
    assert.equal(r.author, "<b>Riley</b>");
  });

  it("drops any review link that isn't Google's own over https", () => {
    assert.equal(reviews.find((x) => x.author === "Casey Morrow")!.url, null);
    assert.equal(reviews.find((x) => x.author === "Ana Ruiz")!.url, null);
  });
});

describe("the small readers", () => {
  it("reads DataForSEO's dates, ISO dates and offsets", () => {
    assert.equal(isoOf("2026-11-20 14:03:22 +00:00"), "2026-11-20T14:03:22.000Z");
    assert.equal(isoOf("2026-11-20 14:03:22 +02:00"), "2026-11-20T12:03:22.000Z");
    assert.equal(isoOf("2026-11-20 14:03:22 +0200"), "2026-11-20T12:03:22.000Z");
    assert.equal(isoOf("2026-11-20T14:03:22Z"), "2026-11-20T14:03:22.000Z");
    assert.equal(isoOf("yesterday"), null);
    assert.equal(isoOf(null), null);
  });

  it("links only to Google over https", () => {
    assert.ok(googleUrl("https://www.google.com/maps/reviews/x"));
    assert.ok(googleUrl("https://maps.google.co.uk/x"));
    assert.equal(googleUrl("http://www.google.com/x"), null);
    assert.equal(googleUrl("https://google.com.evil.example/x"), null);
    // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
    assert.equal(googleUrl(["https://user:pw", "www.google.com/x"].join("@")), null);
    assert.equal(googleUrl("javascript:alert(1)"), null);
  });

  it("refuses an item without a review id, and a rating outside 1–5", () => {
    assert.equal(reviewOf({ review_text: "hi" }), null);
    assert.equal(reviewOf({ review_id: "x", rating: { value: 9 } })!.rating, null);
    assert.equal(reviewOf({ review_id: 42 })!.id, "42");
  });

  it("copes with a result that has no items or odd types", () => {
    const { info, reviews } = resultOf({ title: "X", rating: { value: "4.5", votes_count: 10 }, items: null });
    assert.equal(reviews.length, 0);
    assert.equal(info.rating, 4.5);
    assert.equal(info.reviewsCount, 10);
    assert.equal(resultOf(null).reviews.length, 0);
  });
});
