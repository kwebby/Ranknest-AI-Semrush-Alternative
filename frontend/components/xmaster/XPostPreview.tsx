"use client";

/**
 * A post, laid out as X lays it out, from a draft or from a post X Master has read.
 *
 * Hand-rolled on purpose. Every library that renders a real post resolves it by its ID from X's
 * servers — a draft has no id and no row there, so they cannot render one at all, and they would
 * contact X from the page.
 *
 * X asks that a post of its own is shown with its author's picture, name and @handle linking to their
 * profile, the text unchanged, the time linking to the post, and X named as the source. `live` does
 * that. A draft isn't on X, so it's called a draft (`draft`) and links nowhere.
 *
 * The colours are the app's, so a post reads well in both themes. What X decides stays X's:
 * - A single picture is never cropped. It's capped at 510 px tall, and the block gets NARROWER
 *   when the picture is too tall. (The "2:1 to 3:4 or it crops" rule was removed from X in 2021.)
 * - Two to four pictures ARE cropped, into a 16:9 grid.
 * - Links show as host and path, cut at 30 characters, never as the raw t.co.
 * - New lines are kept exactly as they're typed.
 * Measured from x.com's live page on 2026-08-30.
 *
 * The words can be an AI's, or a stranger's, so a site they name shows only an icon the app
 * already has. Pictures on a post follow the same rule (./pictures).
 */

import { useMemo, type ReactNode } from "react";
import { BadgeCheck, Bookmark, ChartNoAxesColumn, Heart, MessageCircle, Repeat2, Share } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { statWords, type PostStats } from "./logic";
import { FOCUS } from "./ui";
import { PostPicture, XAvatar } from "./pictures";
import { AuthorLink, ViewOnX } from "./XLinks";

export interface XPreviewAuthor {
  name: string;
  handle: string;
  /** The account's photo on X. */
  avatarUrl?: string | null;
  verified?: boolean;
}

export interface XPostPreviewProps {
  author: XPreviewAuthor;
  text: string;
  /** Shown as X shows them: 1 picture uncropped, 2 to 4 cropped into a 16:9 grid. */
  images?: { url: string; alt?: string }[];
  timestamp?: string;
  /** Where the post is on X. Always given for a post that's on X, whoever wrote it. */
  live?: string | null;
  /** It was written here, and isn't on X. */
  draft?: boolean;
  stats?: PostStats;
  /** How the counts show: X's own row of icons, or words. */
  counts?: "icons" | "words";
  /** A line down to the next post in a thread. */
  connectedBelow?: boolean;
  /** Beside the counts, such as row actions. */
  aside?: ReactNode;
  className?: string;
}

/** X caps a single picture's height and NARROWS the block rather than cropping it. */
const MEDIA_MAX_HEIGHT = 510;

const compact = (n: number | null | undefined): string => {
  if (n == null) return "";
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
};

/** Split into plain text and X entities: mentions, hashtags, cashtags and links. */
function tokenize(text: string): { t: "text" | "entity"; v: string }[] {
  const re = /(@[A-Za-z0-9_]{1,15}\b|#[\p{L}\p{N}_]+|\$[A-Za-z]{1,6}\b|https?:\/\/[^\s]+)/gu;
  const out: { t: "text" | "entity"; v: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ t: "text", v: text.slice(last, i) });
    out.push({ t: "entity", v: m[0] });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out;
}

/** X shows the entity's display_url, never the raw t.co: strip scheme and www, keep host+path. */
const displayUrl = (u: string): string => {
  const bare = u.replace(/^https?:\/\//, "").replace(/^www\./, "");
  return bare.length > 30 ? `${bare.slice(0, 30)}…` : bare;
};

/** A post's words, with its links, mentions and hashtags picked out. */
export function XText({ children }: { children: string }) {
  const tokens = useMemo(() => tokenize(children), [children]);
  return (
    <>
      {tokens.map((tk, i) =>
        tk.t === "text" ? (
          <span key={i}>{tk.v}</span>
        ) : (
          <span key={i} className="text-acc-ink">
            {tk.v.startsWith("http") ? (
              <>
                <SiteIcon site={tk.v} size={14} untrusted className="mr-1" />
                {displayUrl(tk.v)}
              </>
            ) : (
              tk.v
            )}
          </span>
        ),
      )}
    </>
  );
}

/** The app's own symbols: X's drawings of these are X's. */
const COUNT_ICONS = { reply: MessageCircle, repost: Repeat2, like: Heart, views: ChartNoAxesColumn };

/**
 * X's row of counts. Screen readers get the words. It's one line tall: where there isn't room, Bookmark
 * and Share (which have no counts) move to a second line and aren't seen.
 */
function CountIcons({ stats }: { stats: PostStats }) {
  const words = statWords(stats);
  return (
    <div className="flex h-4 flex-wrap items-center gap-x-3 gap-y-1 overflow-hidden text-[11px] leading-4 text-ink2 tabular-nums">
      {words && <span className="sr-only">{words}</span>}
      {/* Together, so a count is never the one that's left out. */}
      <span aria-hidden className="flex flex-auto justify-between gap-1">
        {([["reply", stats.replies], ["repost", stats.reposts], ["like", stats.likes], ["views", stats.views]] as const).map(([key, n]) => {
          const Icon = COUNT_ICONS[key];
          return (
            <span key={key} className="flex flex-auto items-center gap-1">
              <Icon className="size-4 shrink-0" />
              {compact(n)}
            </span>
          );
        })}
      </span>
      <span aria-hidden className="flex items-center gap-3">
        <Bookmark className="size-4 shrink-0" />
        <Share className="size-4 shrink-0" />
      </span>
    </div>
  );
}

export function XPostPreview({ author, text, images = [], timestamp, live, draft = false, stats = {}, counts = "icons", connectedBelow = false, aside, className = "" }: XPostPreviewProps) {
  const words = statWords(stats);
  return (
    <article className={`flex min-w-0 gap-3 text-xs text-ink ${className}`}>
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        <AuthorLink handle={live ? author.handle : null} label={`${author.name}'s profile on X`}>
          <XAvatar src={author.avatarUrl} name={author.name} />
        </AuthorLink>
        {connectedBelow && <span aria-hidden className="w-0.5 flex-1 bg-line2" />}
      </div>

      <div className={`flex min-w-0 flex-1 flex-col gap-2 ${connectedBelow ? "pb-3" : ""}`}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <AuthorLink handle={live ? author.handle : null}>
            <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{author.name}</span>
          </AuthorLink>
          {author.verified && (
            <span className="inline-flex items-center gap-1 text-[11px] text-ink2">
              <BadgeCheck className="size-3.5 shrink-0 text-acc-ink" aria-hidden /> Verified
            </span>
          )}
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
            <BrandIcon name="x" size={16} showTitle={false} />
            <AuthorLink handle={live ? author.handle : null}>
              <span className="min-w-0 [overflow-wrap:anywhere]">@{author.handle}</span>
            </AuthorLink>
          </span>
          {timestamp &&
            (live ? (
              <a href={live} target="_blank" rel="noopener noreferrer" className={`text-[11px] text-ink3 hover:underline ${FOCUS}`}>
                {timestamp}
              </a>
            ) : (
              <span className="text-[11px] text-ink3">{timestamp}</span>
            ))}
          {draft && <span className="rn-tag">Draft</span>}
        </div>

        {/* pre-wrap is the whole whitespace rule on X: new lines are kept exactly. */}
        <p className="text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <XText>{text}</XText>
        </p>

        {images.length === 1 && (
          <PostPicture
            url={images[0].url}
            alt={images[0].alt ?? "The post's picture"}
            className="block h-auto w-auto max-w-full self-start rounded-lg border border-line"
            style={{ maxHeight: MEDIA_MAX_HEIGHT }}
          />
        )}
        {images.length > 1 && (
          <div
            className="grid aspect-video w-full grid-cols-2 gap-0.5 overflow-hidden rounded-lg border border-line"
            style={{ gridTemplateRows: images.length === 2 ? "1fr" : "1fr 1fr" }}
          >
            {images.slice(0, 4).map((img, i) => (
              <div key={i} className={`min-h-0 overflow-hidden ${images.length === 3 && i === 0 ? "row-span-2" : ""}`}>
                <PostPicture url={img.url} alt={img.alt ?? `Picture ${i + 1}`} className="block h-full w-full object-cover" />
              </div>
            ))}
          </div>
        )}

        {counts === "icons" ? (
          <CountIcons stats={stats} />
        ) : (
          (words || aside) && (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
              <span className="text-[11px] text-ink2 tabular-nums">{words}</span>
              {aside}
            </div>
          )
        )}
        {counts === "icons" && aside}
        {live && <ViewOnX url={live} className="self-start" />}
      </div>
    </article>
  );
}
