/**
 * Work out which URLs of a property belong in the Knowledge Base.
 *
 * Sources, in order: robots.txt `Sitemap:` lines plus the two conventional
 * sitemap paths, then whatever GSC's indexation report already knows about.
 * Sitemap indexes are followed one level at a time (max depth 4, max 50 children
 * per index) — big sites nest them and an unbounded walk can loop forever.
 *
 * Discovered URLs are filtered to the property's own origin, because sitemaps
 * routinely list alternates/hreflang variants on other hosts. URLs the user typed
 * in themselves (`extraUrls`/`sitemaps`) bypass that filter — if they asked for it,
 * index it.
 *
 * Only public addresses are read (lib/http/publicUrl): a robots.txt `Sitemap:` line and a
 * sitemap's <loc>s are the site's word, and could name this machine (the app's own API answers
 * GETs on loopback) or the user's network. Such an address is dropped, never fetched or queued.
 *
 * Server-only.
 */

import { isCrawlable } from "@/lib/gsc/core";
import { getIndexation } from "@/lib/gsc/indexation-service";
import { OUR_AGENT } from "@/lib/http/agent";
import { publicHttpUrl } from "@/lib/http/publicUrl";
import { fetchSite } from "@/lib/http/robots";
import type { DiscoverOptions, DiscoveredUrl } from "./types";

const MAX_SITEMAP_DEPTH = 4;
const MAX_SITEMAP_URLS = 20_000;
const MAX_NESTED_SITEMAPS = 50;
const DEFAULT_MAX_URLS = 500;
/** A robots.txt or sitemap body past this is cut there: only whole <loc>s are read from it. */
const MAX_TEXT_BYTES = 8 * 1024 * 1024;

/** An address a sitemap or robots.txt names, when it is on the public web. */
const publicOnly = (url: string): boolean => !!publicHttpUrl(url.trim());

/**
 * A GSC property ("sc-domain:example.com" or "https://example.com/") as a bare origin,
 * or "" when the property is not a website we may fetch.
 *
 * The "" case is load-bearing, not defensive tidiness. This function used to coerce
 * ANY string into an https origin, so a Search Console property we do not understand
 * became a crawl target: an Android app property "android-app://com.example" turned
 * into "https://android-app", and a platform property (Instagram/TikTok/X/YouTube —
 * global since 2026-07-29) shaped "instagram.com/username" turned into
 * "https://instagram.com". /api/cron walks every property and calls syncKnowledgeBase
 * with max: 500, so that coercion would have indexed 500 pages of instagram.com into
 * the user's own knowledge base. Callers must treat "" as "skip this property".
 */
export function siteOrigin(property: string): string {
  if (!isCrawlable(property)) return "";
  const candidate = property.replace(/^sc-domain:/, "https://").trim();
  try {
    return new URL(candidate).origin;
  } catch {
    return "";
  }
}

/** Null on any failure, and for an address (or a redirect hop) that is not public or whose robots.txt names us. Never throws. */
async function fetchText(url: string, timeoutMs = 20_000): Promise<string | null> {
  const res = await fetchSite(url, { maxBytes: MAX_TEXT_BYTES, timeoutMs, truncate: true, maxRedirects: 6, userAgent: OUR_AGENT });
  return res && res.status >= 200 && res.status < 300 ? res.buf.toString("utf8") : null;
}

/** Walk a sitemap (or sitemap index) into `out`, mapping url → lastmod epoch ms. */
async function readSitemap(url: string, out: Map<string, number | null>, depth = 0): Promise<void> {
  if (depth > MAX_SITEMAP_DEPTH || out.size > MAX_SITEMAP_URLS) return;
  const xml = await fetchText(url);
  if (!xml) return;

  const nested = [...xml.matchAll(/<sitemap>[\s\S]*?<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]).filter(publicOnly);
  if (nested.length) {
    for (const child of nested.slice(0, MAX_NESTED_SITEMAPS)) await readSitemap(child, out, depth + 1);
    return;
  }

  for (const entry of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const block = entry[1];
    const loc = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1];
    if (!loc || !publicOnly(loc)) continue;
    const lastmod = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1];
    out.set(loc.trim(), (lastmod && Date.parse(lastmod)) || null);
  }
}

export async function discoverUrls(property: string, opts: DiscoverOptions = {}): Promise<DiscoveredUrl[]> {
  // "" when the property is not a website (an Android app property, or a platform
  // property for Instagram / TikTok / X / YouTube). Everything derived FROM the origin is
  // skipped below, because guessing one would crawl someone else's site into the user's
  // knowledge base — but the URLs they typed in themselves still run, per this file's
  // contract. Those never needed an origin.
  const origin = siteOrigin(property);
  const ownOrigin = (() => {
    try {
      return new URL(origin).origin;
    } catch {
      return origin;
    }
  })();
  const found = new Map<string, number | null>();

  if (origin && !opts.sourcesOnly) {
    const collected = new Map<string, number | null>();
    const sitemaps = new Set([`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`]);
    const robots = await fetchText(`${origin}/robots.txt`);
    if (robots) {
      for (const line of robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)) if (publicOnly(line[1])) sitemaps.add(line[1].trim());
    }
    for (const sitemap of sitemaps) await readSitemap(sitemap, collected);

    // GSC knows about pages that never made it into a sitemap
    try {
      for (const page of (await getIndexation(property)).pages) {
        if (page.url && !collected.has(page.url)) collected.set(page.url, null);
      }
    } catch {
      // GSC not connected / quota — sitemaps alone are fine
    }

    for (const [url, lastmod] of collected) {
      try {
        if (new URL(url).origin === ownOrigin) found.set(url, lastmod);
      } catch {
        // unparseable <loc> — drop it
      }
    }
  }

  for (const sitemap of opts.sitemaps ?? []) {
    const extra = new Map<string, number | null>();
    await readSitemap(sitemap.trim(), extra);
    for (const [url, lastmod] of extra) {
      if (/^https?:\/\//.test(url) && !found.has(url)) found.set(url, lastmod);
    }
  }

  for (const raw of opts.extraUrls ?? []) {
    const url = raw.trim();
    if (/^https?:\/\//.test(url) && !found.has(url)) found.set(url, null);
  }

  // a site with no sitemap at all still deserves its homepage indexed
  if (origin && !found.size && !opts.sourcesOnly) found.set(origin, null);

  return [...found].map(([url, lastmod]) => ({ url, lastmod })).slice(0, opts.max ?? DEFAULT_MAX_URLS);
}
