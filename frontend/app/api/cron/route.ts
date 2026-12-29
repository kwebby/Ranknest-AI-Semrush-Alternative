/**
 * GET|POST /api/cron — the scheduled refresh for every connected property:
 * rebuild the Search Console reports and re-crawl the knowledge base. Both verbs run
 * the same job so it can be triggered from a browser tab as easily as from a scheduler.
 *
 * Each property's steps fail independently and are reported per-property
 * (`reportError` / `kbError`) rather than aborting the run — one dead site must not
 * stop the rest from refreshing.
 *
 * `?kb=only` skips the Search Console rebuild, which is the expensive part, for a
 * quick content-only resync. `CRON_SECRET`, when set, gates the route via either an
 * `Authorization: Bearer` header or a `?secret=` query param.
 *
 * Nothing paid runs unattended: the knowledge-base refresh never calls the embeddings API
 * (keywordOnly, and the whole run sits inside withoutSpend — lib/ai/no-spend), so new and changed
 * pages are kept for keyword search and get their vectors from the user's next asked sync; the
 * Knowledge Base page says how many wait. The Brand Voice is NOT rebuilt here any more: it
 * was one AI call per property with nobody to ask, and it overwrote what the user had written
 * (one-liner, voice, banned words) — a failed build even put its error text in the one-liner and
 * switched the Brand Voice off. The user rebuilds it on the Brand Voice page.
 *
 * Nothing here is recorded in the property's Brain, on purpose: an automatic refresh is not
 * something the user did. That is why this calls syncKnowledgeBase / syncProperty
 * directly — the Brain hooks sit on the user's paths (lib/kb/jobs, the report routes),
 * which this must keep bypassing.
 */

import { NextResponse, type NextRequest } from "next/server";
import { listProperties, syncProperty } from "@/lib/gsc/service";
import { syncKnowledgeBase } from "@/lib/kb/sync";
import { withoutSpend } from "@/lib/ai/no-spend";
import { getKbStats } from "@/lib/kb/store";
import { markIngested } from "@/lib/brain/store";
import { ledgerKey } from "@/lib/brain/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PropertyResult = {
  siteUrl: string;
  rev?: number;
  generatedAt?: string;
  reportError?: string;
  kb?: { added: number; updated: number; skipped: number; removed: number; chunks: number; keywordOnly: number; unembedded: number };
  kbError?: string;
};

async function runCron(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = req.headers.get("authorization");
    const query = req.nextUrl.searchParams.get("secret");
    if (header !== `Bearer ${secret}` && query !== secret) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  const kbOnly = req.nextUrl.searchParams.get("kb") === "only";
  const { properties } = await listProperties();
  const synced: PropertyResult[] = [];

  for (const property of properties) {
    const result: PropertyResult = { siteUrl: property.siteUrl };

    if (!kbOnly) {
      try {
        const report = await syncProperty(property.siteUrl);
        result.rev = report.rev;
        result.generatedAt = report.generatedAt;
      } catch (err) {
        result.reportError = (err as Error).message;
      }
    }

    // Crawling only makes sense for a website. Search Console also
    // hands out Android app properties and, since 2026-07-29, platform properties for
    // Instagram / TikTok / X / YouTube — none of which is the user's own site to fetch.
    if (!property.crawlable) {
      result.kbError = "skipped — not a website property";
      synced.push(result);
      continue;
    }

    try {
      // A knowledge base this job builds from nothing is not one the user built: tell the
      // Brain's backfill so it never files it as the user's own sync.
      const before = await getKbStats(property.siteUrl).catch(() => null);
      const kb = await syncKnowledgeBase(property.siteUrl, undefined, { max: 500, keywordOnly: true });
      if (!before?.pages) await markIngested([ledgerKey("kbsync", property.siteUrl)]).catch(() => undefined);
      result.kb = {
        added: kb.added,
        updated: kb.updated,
        skipped: kb.skipped,
        removed: kb.removed,
        chunks: kb.chunks,
        // Passages kept for keyword search this run, and the index's total waiting for vectors.
        keywordOnly: kb.keywordOnly ?? 0,
        unembedded: kb.unembedded ?? 0,
      };
    } catch (err) {
      result.kbError = (err as Error).message;
    }

    synced.push(result);
  }

  return NextResponse.json({ ok: true, count: synced.length, synced });
}

// Unattended by definition (a scheduler, a bookmarked URL): nothing it starts may spend.
const unattended = (req: NextRequest) => withoutSpend(() => runCron(req));

export const GET = unattended;
export const POST = unattended;
