/**
 * Putting X posts into the searchable brain (kb_pages / kb_chunks).
 *
 * ⚠ NEVER route an X namespace through `syncKnowledgeBase()`. That function resolves the
 * property to an HTTP origin via `siteOrigin()` — which yields nothing for `x:@handle` — and
 * then calls `deleteMissingPages(property, seen)`, whose SQL is
 * `DELETE FROM kb_pages WHERE property=$1 AND NOT (url = ANY($2))`. A partial run would wipe
 * the entire namespace. We integrate one level lower: chunk -> embed -> upsertPage.
 *
 * Without an embeddings key (a ChatGPT or Claude plan) the posts are indexed anyway, with no
 * vector: retrieval finds them through `fts` alone (lib/kb/retrieve).
 *
 * Posts are tiny and embed poorly on their own, so each one is contextualised with a heading
 * path (`@handle › shape › date`) and a metric footer before embedding. That text also feeds
 * the generated `fts` tsvector, so the lexical arm of the RRF fusion fires on the exact phrase
 * a user searches for.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { embedForIndex } from "@/lib/ai/embeddings";
import { upsertPage } from "@/lib/kb/store";
import type { KbChunkWithEmbedding } from "@/lib/kb/types";
import type { Pay } from "./paid";
import { withoutRemoved } from "./removed";
import type { XPost } from "./shapes";

/** Rough token estimate — the KB uses the same 4-chars-per-token approximation. */
const tokens = (s: string): number => Math.ceil(s.length / 4);

const fmt = (n: number | null | undefined): string =>
  typeof n === "number" ? n.toLocaleString("en-US") : "—";

/**
 * The text that actually gets embedded. A bare post is often under ten words, which embeds
 * poorly; the handle, date and engagement give the vector something to hold onto and make the
 * row findable lexically by author or by number.
 */
export function postToMarkdown(post: XPost): string {
  const when = post.createdAt ? post.createdAt.slice(0, 10) : "unknown date";
  const lines = [`@${post.handle} — ${when}`, "", post.text];
  // Nothing at all is known about most pasted posts, and a line of dashes would only blur the vector.
  if ([post.likeCount, post.retweetCount, post.replyCount, post.viewCount, post.bookmarkCount].some((n) => n != null)) {
    lines.push(
      "",
      `Engagement: ${fmt(post.likeCount)} likes · ${fmt(post.retweetCount)} reposts · ` +
        `${fmt(post.replyCount)} replies · ${fmt(post.viewCount)} views · ${fmt(post.bookmarkCount)} bookmarks`,
    );
  }
  if (post.mediaKind !== "text") lines.push(`Media: ${post.mediaKind}`);
  if (post.extLinks.length) lines.push(`Links: ${post.extLinks.join(" ")}`);
  return lines.join("\n");
}

/** Stable synthetic URI. `kb_pages` is UNIQUE(property,url), so this makes re-indexing idempotent. */
export const tweetUri = (id: string): string => `x:tweet/${id}`;

/**
 * Index a batch of posts into one namespace.
 *
 * Returns how many were written and how many were skipped, and `search: "keyword"` when they went
 * in without vectors (no key, or the key refused — `embedError` says why), so the page can say how
 * they will be found rather than look like the feature silently did less.
 */
export async function indexPosts(
  property: string,
  given: XPost[],
  /** A paid job passes its own, which never buys the same vectors twice. */
  embed: Pay["embed"] = (texts) => embedForIndex(texts, { xPosts: true }),
): Promise<{
  indexed: number;
  skipped: number;
  reason?: string;
  retweetsExcluded?: number;
  search?: "hybrid" | "keyword";
  embedError?: string;
}> {
  const posts = await withoutRemoved(given);
  if (!posts.length) return { indexed: 0, skipped: 0 };

  // Reposts carry someone else's words. Indexing them would teach the generator to imitate
  // whoever this account happens to amplify — measured at 25% of a real timeline, which is
  // more than enough to corrupt a learned voice. They stay in x_posts as an amplification
  // signal; they never enter the brain.
  const own = posts.filter((p) => !p.isRetweet);
  const retweets = posts.length - own.length;
  if (!own.length) return { indexed: 0, skipped: posts.length, reason: "Every post read was a repost." };

  const docs = own.map((p) => ({ post: p, markdown: postToMarkdown(p) }));
  // Null: indexed for keyword search only (no key, or the key refused).
  const { vectors, error } = await embed(docs.map((d) => d.markdown));

  let indexed = 0;
  for (let i = 0; i < docs.length; i++) {
    const { post, markdown } = docs[i];
    const embedding = vectors?.[i] ?? null;

    const chunk: KbChunkWithEmbedding = {
      // Shown in retrieval results, so it must read well on its own.
      headingPath: `@${post.handle} › ${post.mediaKind} › ${post.createdAt.slice(0, 10)}`,
      content: markdown,
      tokenCount: tokens(markdown),
      chunkIndex: 0,
      embedding,
    };

    await upsertPage({
      property,
      url: tweetUri(post.id),
      title: post.text.slice(0, 120).replace(/\s+/g, " ").trim(),
      // Hash the TEXT, not the metrics: metrics change on every re-index and would make every
      // post look modified forever.
      contentHash: createHash("sha256").update(post.text).digest("hex"),
      lastmod: post.createdAt ? new Date(post.createdAt).getTime() : null,
      etag: null,
      wordCount: post.text.split(/\s+/).filter(Boolean).length,
      tokenCount: chunk.tokenCount,
      chunks: [chunk],
      sourceKind: "tweet",
      sourceRef: post.id,
      derivation: { method: "tweet_text", handle: post.handle, at: new Date().toISOString() },
    });
    indexed++;
  }
  return {
    indexed,
    skipped: posts.length - indexed,
    retweetsExcluded: retweets,
    search: vectors ? "hybrid" : "keyword",
    ...(error ? { embedError: error } : {}),
  };
}
