"use client";

/**
 * One review on the wall: stars, words, the reviewer's first letter (no pictures are loaded), when, and the owner's
 * reply. Everything a reviewer, Google or an AI wrote is rendered as text. The business's own reviews also get the
 * reply tools (`kit`, ./ReplyBox.tsx).
 */

import { memo, useState } from "react";
import { Camera, ExternalLink, Languages, MessageSquareReply } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { Review } from "@/lib/local/reviews/types";
import { FOCUS } from "../ui";
import { Marked, StarMarks, dateOf, initialOf, plural, waitOf } from "./parts";
import { ReplyBox, ReplyState, type ReplyKit } from "./ReplyBox";

const LONG = 420;

export const ReviewCard = memo(function ReviewCard({ review, query = "", compact = false, kit }: { review: Review; query?: string; compact?: boolean; kit?: ReplyKit | null }) {
  const [open, setOpen] = useState(false);
  const text = review.text ?? "";
  const long = !compact && text.length > LONG;
  const shown = long && !open ? `${text.slice(0, LONG).replace(/\s+\S*$/, "")}…` : text;
  const replyHours = review.reply && review.at && review.replyAt ? (Date.parse(review.replyAt) - Date.parse(review.at)) / 3_600_000 : null;
  const name = review.author ?? "A Google user";
  return (
    <article
      tabIndex={-1}
      aria-label={`${name}, ${review.rating ?? "no"} stars, ${dateOf(review.at)}`}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-panel p-3 text-xs text-ink outline-acc focus-visible:outline-2 data-[flash]:outline-2 data-[flash]:outline-offset-2"
    >
      <header className="flex min-w-0 items-start gap-2.5">
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full border border-line2 bg-raise text-[13px] font-semibold text-ink2">
          {initialOf(review.author)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={name}>{name}</div>
          <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] leading-4 text-ink2">
            {review.localGuide && <span className="font-medium text-ink">Local Guide</span>}
            {review.authorReviews != null && <span>{plural(review.authorReviews, "review")}</span>}
          </div>
        </div>
        <time dateTime={review.at ?? undefined} className="shrink-0 text-[11px] leading-4 text-ink2 tabular-nums" title={review.timeAgo ?? undefined}>
          {dateOf(review.at)}
        </time>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StarMarks rating={review.rating} />
        {kit && <ReplyState review={review} kit={kit} />}
      </div>
      {text ? (
        <p className={`leading-[18px] whitespace-pre-line [overflow-wrap:anywhere] ${compact ? "line-clamp-3" : ""}`}>
          <Marked text={shown} query={query} />
          {long && (
            <>
              {" "}
              <button type="button" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                {open ? "Less" : "More"}
              </button>
            </>
          )}
        </p>
      ) : (
        <p className="text-ink2">A rating with no words.</p>
      )}
      {(review.language || review.photos > 0 || review.highlights.length > 0) && !compact && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink2">
          {review.language && (
            <span className="inline-flex items-center gap-1">
              <Languages className="size-3" aria-hidden /> Translated by Google (written in “{review.language}”)
            </span>
          )}
          {review.photos > 0 && (
            <span className="inline-flex items-center gap-1">
              <Camera className="size-3" aria-hidden /> {plural(review.photos, "photo")}, not shown
            </span>
          )}
          {review.highlights.map((h) => (
            <span key={`${h.feature}:${h.assessment}`} className="rn-tag">
              {h.feature}: {h.assessment}
            </span>
          ))}
        </div>
      )}
      {review.reply && (
        <div className="flex flex-col gap-1 rounded-md border-l-2 border-line2 bg-sunk px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium text-ink2">
            <MessageSquareReply className="size-3" aria-hidden /> Owner’s reply
            {replyHours !== null && replyHours >= 0 && <span className="font-normal">· {waitOf(replyHours).toLowerCase()} later</span>}
          </div>
          <p className={`leading-[18px] whitespace-pre-line [overflow-wrap:anywhere] ${compact ? "line-clamp-2" : ""}`}>
            <Marked text={review.reply} query={query} />
          </p>
        </div>
      )}
      {kit && !compact && <ReplyBox review={review} kit={kit} />}
      {!kit && review.url && !compact && (
        <a href={review.url} target="_blank" rel="noopener noreferrer" className={`inline-flex w-fit items-center gap-1 rounded-sm text-[11px] text-ink2 hover:text-ink ${FOCUS}`}>
          <SiteIcon site="google.com" size={12} /> On Google <ExternalLink className="size-3" aria-hidden />
        </a>
      )}
    </article>
  );
});
