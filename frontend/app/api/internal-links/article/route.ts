import { type NextRequest, NextResponse } from "next/server";
import { envValue } from "@/lib/env-file";
import { keptOutBy, OUR_AGENT } from "@/lib/http/agent";
import { checkPublicUrl } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut } from "@/lib/http/robots";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { sidecarHeaders } from "@/lib/http/sidecar";
import { dropShareLinks, htmlToRichMarkdown, pageTitle } from "@/lib/internal-links/article-markdown";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** HTML past this is cut: an article's text comes long before it. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
/** Markdown handed to the editor at most (the sidecar answers up to 200 000 characters). */
const MAX_MARKDOWN = 150_000;

/**
 * The crawl4ai sidecar's reading of the page: its MAIN content as Markdown (menus, footers and
 * cookie banners dropped, links and images kept), after a real browser ran the page's scripts.
 * Null when the sidecar is not running, could not read it, or it landed somewhere not public;
 * "refused" when the sidecar would not open the address at all.
 */
async function readViaSidecar(url: string): Promise<{ markdown: string; title: string; url: string } | "refused" | null> {
  const svc = (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(/\/$/, "");
  if (!svc) return null;
  try {
    const res = await fetch(`${svc}/extract`, {
      method: "POST",
      headers: sidecarHeaders(svc),
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; url?: string; title?: string; markdown?: string; error?: string | null };
    if (/^refused\b/i.test(String(j.error ?? ""))) return "refused";
    const markdown = String(j.markdown ?? "");
    if (!j.ok || markdown.trim().length < 40 || /^\s*Crawl4AI Error:/.test(markdown)) return null;
    if (!(await checkPublicUrl(j.url || url))) return null;
    return { markdown: dropShareLinks(markdown).slice(0, MAX_MARKDOWN), title: j.title || "", url: j.url || url };
  } catch {
    return null;
  }
}

/**
 * The page's HTML read directly, where it landed and its title; null when the address (or a
 * redirect) is not public — the direct read checks each hop as it connects (lib/http/publicUrl).
 */
async function fetchHtml(url: string): Promise<{ html: string; finalUrl: string; title: string } | null> {
  const res = await fetchSite(url, { maxBytes: MAX_PAGE_BYTES, timeoutMs: 20_000, truncate: true, maxRedirects: 6, userAgent: OUR_AGENT });
  if (!res) return null;
  const html = res.buf.toString("utf8");
  const title = pageTitle(html);
  return { html, finalUrl: res.url || url, title };
}

/** Why a page wasn't opened: its site's robots.txt, which has words of its own, or its address. */
const notRead = async (url: string): Promise<{ error: string; message?: string }> =>
  (await keepsUsOut(url)) ? { error: "kept_out", message: `${keptOutBy(new URL(url).hostname)}, so the page can't be read here. You can paste its text instead.` } : { error: "not_public" };

/**
 * POST /api/internal-links/article { url } → { markdown, title, url } (`url`: where it landed)
 * Rich markdown (headings, bullets, links, hotlinked images) for the AI auto-linker editor: the
 * crawl4ai sidecar's main-content reading when it runs, else the page read directly and converted
 * here.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { url } = (await req.json().catch(() => ({}))) as { url?: string };
  if (!url || !/^https?:\/\//i.test(url)) return NextResponse.json({ error: "bad_url" }, { status: 400 });
  try {
    // Only a public address is read at all; the sidecar is only handed one that is.
    if (!(await checkPublicUrl(url))) return NextResponse.json({ error: "not_public" }, { status: 400 });
    const rendered = await readViaSidecar(url);
    if (rendered === "refused") return NextResponse.json(await notRead(url), { status: 400 });
    if (rendered) return NextResponse.json(rendered);
    const page = await fetchHtml(url);
    if (!page) return NextResponse.json(await notRead(url), { status: 400 });
    const { html, finalUrl, title } = page;
    if (!html || html.length < 200) return NextResponse.json({ error: "fetch_failed" }, { status: 502 });
    const markdown = dropShareLinks(htmlToRichMarkdown(html, finalUrl));
    if (markdown.trim().length < 40) return NextResponse.json({ error: "fetch_failed" }, { status: 502 });
    return NextResponse.json({ markdown, title, url: finalUrl });
  } catch {
    return NextResponse.json({ error: "fetch_failed" }, { status: 502 });
  }
}
