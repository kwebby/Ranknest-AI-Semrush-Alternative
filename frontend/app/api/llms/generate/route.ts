/**
 * POST /api/llms/generate — kick off an llms.txt build, return a job id to poll.
 *
 * Generation can take minutes, so this route only validates and hands off to the job
 * store; /api/llms/status reports progress. Unknown sources fall back to "crawl"
 * because that's the one source needing no Google connection and no sitemap.
 *
 * The file is kept with `siteUrl`, its AI summary is written with that property's Brand Voice (with
 * none named, no brand), and with the gsc source its pages are used too. So one that's
 * named has to be the account's (lib/gsc/requestSite) and the same site as `domain`, and the gsc
 * source has to name one. It used to be the first site, so one site's pages went into another's file.
 */

import { type NextRequest, NextResponse } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { startLlmsJob } from "@/lib/llms/jobs";
import { llmsDomain } from "@/lib/llms/site";
import { llmsScope } from "@/lib/llms/store";
import { siteOrNone, siteToChange } from "@/lib/gsc/requestSite";
import { isPlanSource } from "@/lib/ai/plans";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import type { LlmsSource } from "@/lib/llms/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SOURCES: LlmsSource[] = ["sitemap", "gsc", "crawl"];

const DEFAULT_MAX_PAGES = 120;
const MAX_PAGES_CAP = 2000;

interface GenerateBody {
  source?: string;
  domain?: string;
  siteUrl?: string;
  sitemapUrl?: string;
  maxPages?: number;
  useAi?: boolean;
  aiProvider?: string;
  aiModel?: string;
}

export async function POST(req: NextRequest) {
  // A page on another site must not be able to start AI runs (which may spend the user's own
  // plan): lib/http/sameOrigin. Every in-app caller sends JSON from the same origin.
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: GenerateBody = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const source: LlmsSource = SOURCES.includes(body.source as LlmsSource)
    ? (body.source as LlmsSource)
    : "crawl";
  const { property: siteUrl, refused: notTheirs } = await (source === "gsc" ? siteToChange : siteOrNone)(body.siteUrl);
  if (notTheirs) return notTheirs;
  const domain = llmsDomain(String(body.domain ?? "") || siteUrl || "");
  if (siteUrl && domain !== llmsDomain(siteUrl)) {
    return NextResponse.json({ error: "site_mismatch", message: `${domain} and ${llmsDomain(siteUrl)} are different sites. Nothing was started.` }, { status: 400 });
  }

  // A sitemap job can start from the sitemap URL alone, so it's exempt from this check.
  if (!domain && source !== "sitemap") {
    return NextResponse.json({ error: "empty_target" }, { status: 400 });
  }
  if (source === "sitemap" && !body.sitemapUrl) {
    return NextResponse.json({ error: "no_sitemap_url" }, { status: 400 });
  }

  const sitemapUrl = body.sitemapUrl ? String(body.sitemapUrl) : undefined;
  const maxPages =
    typeof body.maxPages === "number"
      ? Math.min(Math.max(body.maxPages, 1), MAX_PAGES_CAP)
      : DEFAULT_MAX_PAGES;

  // Fixed now, while the request is alive: the doc is saved after this response has gone.
  const scope = llmsScope({ siteUrl }, await activeScope());
  const jobId = startLlmsJob(
    {
      source,
      // Sitemap-only jobs derive the domain from the sitemap host.
      domain: domain || llmsDomain(sitemapUrl ?? ""),
      siteUrl,
      brandSite: siteUrl,
      sitemapUrl,
      maxPages,
      useAi: body.useAi !== false,
      // Only a provider we actually support (a key, or a ChatGPT / Claude plan); anything else
      // falls back to the Settings default.
      aiProvider:
        body.aiProvider === "openai" || body.aiProvider === "openrouter" || isPlanSource(body.aiProvider)
          ? body.aiProvider
          : undefined,
      aiModel: body.aiModel ? String(body.aiModel) : undefined,
      // The user typed this site on the llms.txt page (refuseCrossSite above), so their own dev
      // box may be read: that one host, nothing its pages link or redirect to.
      trustTarget: true,
    },
    scope,
  );

  return NextResponse.json({ jobId });
}
