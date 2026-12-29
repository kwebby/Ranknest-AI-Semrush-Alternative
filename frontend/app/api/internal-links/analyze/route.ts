import { type NextRequest, NextResponse } from "next/server";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { fetchPage } from "@/lib/kb/fetch";
import { brandTokens, extractKeywords } from "@/lib/internal-links/suggest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/internal-links/analyze { url, property? }
 *   → { title, wordCount, keywords, sample }
 *
 * Reads ONE arbitrary page and reports the topics it is about — the preview step of the
 * AI auto-linker, before any linking happens. Keywords come from the same phrase miner
 * the site-wide suggestion engine uses, so what's shown here matches what it would match on.
 *
 * The property is only used for its brand tokens (so "mailflow" isn't proposed as a
 * keyword on mailflow.example); with none named we use the URL itself. One that's named has to
 * be the account's (lib/gsc/requestSite).
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { url?: string; property?: string };
  const url = String(body.url ?? "");
  if (!/^https?:\/\//i.test(url)) return NextResponse.json({ error: "bad_url" }, { status: 400 });

  const site = await siteOrNone(body.property);
  if (site.refused) return site.refused;
  const property = site.property || url;
  const page = await fetchPage(url).catch(() => null);
  if (!page || !page.ok || page.markdown.trim().length < 40) {
    return NextResponse.json({ error: "fetch_failed" }, { status: 502 });
  }

  const keywords = extractKeywords(page.markdown, brandTokens(property), 12);
  return NextResponse.json({
    title: page.title,
    wordCount: page.wordCount,
    keywords,
    sample: page.markdown.replace(/\s+/g, " ").slice(0, 700),
  });
}
