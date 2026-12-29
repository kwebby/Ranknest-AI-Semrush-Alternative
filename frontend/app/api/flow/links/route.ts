import { type NextRequest, NextResponse } from "next/server";
import { refuse, siteToChange } from "@/lib/gsc/requestSite";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type LinksBody = {
  property?: string | null;
  /** Either an explicit query or the passage being written. */
  query?: string;
  text?: string;
};

/**
 * POST /api/flow/links → { links } — internal-link suggestions for the editor.
 *
 * No knowledge base or no text returns an empty list, because this powers a sidebar that must
 * never interrupt writing. So does a property that's refused or missing, with the error too
 * (lib/gsc/requestSite): a search can use the embeddings key, so it has to name its property.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as LinksBody;
  const { property, refusal } = await siteToChange(body.property);
  if (refusal?.error === "no_property") return NextResponse.json({ links: [], error: "no_property" });
  if (refusal) return refuse(refusal, { links: [] });

  const query = (body.query || body.text || "").slice(0, 2400).trim();
  if (!query) return NextResponse.json({ links: [] });

  const hits = await searchKnowledgeBase(property, query, { k: 14 }).catch(() => []);
  const seen = new Set<string>();
  const links: { url: string; title: string; snippet: string; similarity: number }[] = [];
  for (const hit of hits) {
    if (seen.has(hit.url)) continue;
    seen.add(hit.url);
    links.push({
      url: hit.url,
      title: hit.headingPath || hit.url,
      snippet: hit.content.replace(/\s+/g, " ").slice(0, 150),
      similarity: hit.similarity,
    });
  }
  return NextResponse.json({ links });
}
