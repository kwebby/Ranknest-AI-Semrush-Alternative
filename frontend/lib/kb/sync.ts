/**
 * The Knowledge Base crawl: discover → fetch → chunk → embed → store, four URLs
 * at a time.
 *
 * Two cheap escapes before any network call for content: sitemap `lastmod` older
 * than what we stored, and (after fetching) an identical content hash. Both just
 * touch `fetched_at` so the page still counts as "seen" and survives the cleanup
 * sweep. `force` skips both.
 *
 * Pages that fail anywhere — unfetchable, noindex, <80 chars, no chunks — are
 * counted as skipped and left exactly as they are in the index. A transient
 * failure must never delete good content; that's also why the cleanup pass is
 * skipped entirely in `sourcesOnly` mode, where the URL set is deliberately partial.
 *
 * No embeddings key (a user on a ChatGPT or Claude plan) is NOT a failure: the page is kept
 * with no vectors and found by keyword search (lib/kb/retrieve). Skipping it like
 * an unreadable one would leave a plan user's knowledge base empty, and everything built on it
 * (Auto-Link, chat's knowledge-base search) would find nothing. A key that is
 * set but refused keeps the page the same way, and says so in the result. With `backfill`, a
 * sync with a key also embeds the chunks kept without vectors, a batch at a time.
 *
 * Server-only.
 */

import { embedFailure, embedMany, embeddingsConfigured } from "@/lib/ai/embeddings";
import { spendHeld } from "@/lib/ai/no-spend";
import { keptOutBy } from "@/lib/http/agent";
import { keepsUsOut } from "@/lib/http/robots";
import { discoverUrls } from "./discover";
import { fetchPage } from "./fetch";
import { chunkMarkdown } from "./chunk";
import { deleteMissingPages, getKbStats, getKnownPages, listUnembeddedChunks, setChunkEmbedding, touchPage, upsertPage } from "./store";
import type { KbSyncOptions, KbSyncProgress, KbSyncResult } from "./types";

/** Parallel fetchers. Enough to hide latency without hammering the user's own site. */
const CONCURRENCY = 4;
/** Shorter than this and the "page" is a redirect stub or an error page. */
const MIN_MARKDOWN_CHARS = 80;
/** Chunks embedded per backfill request. */
const BACKFILL_BATCH = 64;

/**
 * Embed the chunks of `property` kept without a vector, BACKFILL_BATCH at a time, until none is
 * left or the key fails. Spends the key: only for a sync the user asked for (KbSyncOptions.backfill).
 */
export async function embedMissingChunks(
  property: string,
  onProgress?: (done: number) => void,
): Promise<{ embedded: number; error?: string }> {
  let embedded = 0;
  for (;;) {
    const batch = await listUnembeddedChunks(property, BACKFILL_BATCH);
    if (!batch.length) return { embedded };
    let vectors: number[][] | null;
    try {
      // An X Master profile's own knowledge base can hold posts read from X.
      vectors = await embedMany(batch.map((c) => `${c.headingPath}\n\n${c.content}`), { xPosts: property.startsWith("x:") });
    } catch (err) {
      return { embedded, error: embedFailure(err) };
    }
    if (!vectors || vectors.length !== batch.length) return { embedded, ...(vectors ? { error: "the embeddings answer was incomplete" } : {}) };
    for (let i = 0; i < batch.length; i++) await setChunkEmbedding(batch[i].id, vectors[i]);
    embedded += batch.length;
    onProgress?.(embedded);
  }
}

export async function syncKnowledgeBase(
  property: string,
  onProgress?: (progress: KbSyncProgress) => void,
  opts: KbSyncOptions = {},
): Promise<KbSyncResult> {
  const startedAt = Date.now();
  onProgress?.({ phase: "Discovering URLs", done: 0, total: 0 });

  const urls = await discoverUrls(property, {
    max: opts.max ?? 500,
    extraUrls: opts.extraUrls,
    sitemaps: opts.sitemaps,
    sourcesOnly: opts.sourcesOnly,
  });
  const known = await getKnownPages(property);
  // Read once: a key added mid-sync is picked up by the next one. An unattended refresh never
  // spends it (keywordOnly / withoutSpend): its pages wait for the user's next asked sync.
  const keyed = !opts.keywordOnly && !spendHeld() && (await embeddingsConfigured().catch(() => false));

  const discovered = urls.length;
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let fetched = 0;
  let read = 0;
  let embedded = 0;
  let keywordOnly = 0;
  let embedError: string | undefined;
  const seen = new Set<string>();
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= urls.length) return;
      const { url, lastmod } = urls[index];

      seen.add(url);
      onProgress?.({ phase: "Indexing pages", done: added + updated + skipped, total: discovered });

      const existing = known.get(url);
      if (!opts.force && existing?.contentHash && existing.lastmod && lastmod && lastmod <= existing.lastmod) {
        skipped++;
        await touchPage(property, url, lastmod);
        continue;
      }

      const page = await fetchPage(url);
      fetched++;
      if (page) read++;
      if (!page || !page.ok || page.noindex || page.markdown.trim().length < MIN_MARKDOWN_CHARS) {
        skipped++;
        continue;
      }

      // a redirect means the canonical URL differs — keep both out of the cleanup sweep
      seen.add(page.finalUrl);
      if (!opts.force && existing?.contentHash && existing.contentHash === page.contentHash) {
        skipped++;
        await touchPage(property, page.finalUrl, lastmod);
        continue;
      }

      const chunks = chunkMarkdown(page.markdown, page.title);
      if (!chunks.length) {
        skipped++;
        continue;
      }

      // the breadcrumb goes into the embedded text, not just the stored row
      const embeddings =
        keyed && !embedError
          ? await embedMany(chunks.map((chunk) => `${chunk.headingPath}\n\n${chunk.content}`)).catch((err: unknown) => {
              // The key is set but refused (out of credits, revoked): keep pages keyword-only, stop asking it.
              embedError = embedFailure(err);
              return null;
            })
          : null;
      const vectors = embeddings && embeddings.length === chunks.length ? embeddings : null;
      if (vectors) embedded += chunks.length;
      else keywordOnly += chunks.length;

      await upsertPage({
        property,
        url: page.finalUrl,
        title: page.title,
        contentHash: page.contentHash,
        lastmod,
        etag: page.etag,
        wordCount: page.wordCount,
        tokenCount: chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0),
        chunks: chunks.map((chunk, i) => ({ ...chunk, embedding: vectors?.[i] ?? null })),
      });
      if (existing) updated++;
      else added++;
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // Not one page let us in: that isn't a site whose pages are all unchanged.
  if (fetched && !read && (await keepsUsOut(urls[0].url))) {
    throw new Error(`${keptOutBy(new URL(urls[0].url).hostname)}, so its pages can't be read into the knowledge base. If the site is yours, take that rule out. RanknestAI sees the change within an hour.`);
  }

  let removed = 0;
  // With no sitemap or Search Console list readable, discovery falls back to the homepage alone.
  // That list says nothing about the other pages, yet sweeping by it emptied a whole knowledge base
  // (and the vectors a user paid for) after one failed sitemap fetch — on unattended refreshes too.
  const homepageOnly = discovered <= 1 && known.size > 1;
  if (!opts.sourcesOnly && !homepageOnly) {
    onProgress?.({ phase: "Cleaning up removed pages", done: discovered, total: discovered });
    removed = await deleteMissingPages(property, [...seen]);
  }

  if (keyed && opts.backfill && !embedError) {
    onProgress?.({ phase: "Adding meaning-based search", done: 0, total: 0 });
    const filled = await embedMissingChunks(property, (done) => onProgress?.({ phase: "Adding meaning-based search", done, total: 0 }));
    embedded += filled.embedded;
    embedError = filled.error;
  }

  const stats = await getKbStats(property);
  return {
    property,
    discovered,
    fetched,
    added,
    updated,
    skipped,
    removed,
    chunks: stats.chunks,
    tookMs: Date.now() - startedAt,
    embedded,
    keywordOnly,
    unembedded: stats.unembedded ?? 0,
    // A refused key leaves the index keyword-only too (and searches cannot embed their query).
    search: keyed && !embedError ? "hybrid" : "keyword",
    ...(embedError ? { embedError } : {}),
  };
}
