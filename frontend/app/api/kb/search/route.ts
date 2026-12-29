/**
 * POST /api/kb/search → hybrid (vector + full-text) retrieval over a property's index.
 *
 * Body: { property: string; query: string; k?: number }
 *
 * A missing property or empty query returns an empty hit list rather than a 400 —
 * this is called on every keystroke of the KB search box and from the chat tool
 * loop, where an error response would be noise. A search can use the embeddings key and
 * goes in the Brain, so with no property named nothing is searched. One that's named and
 * refused has the empty list too, beside its error (lib/gsc/requestSite).
 */

import { NextResponse, type NextRequest } from "next/server";
import { brainScopeOf, isBrainKbNamespace } from "@/lib/brain/scope";
import { refuse } from "@/lib/gsc/requestSite";
import { isNotSiteKb, kbToUse } from "@/lib/kb/property";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import type { KbSearchReport } from "@/lib/kb/types";
import { recordSearch } from "@/lib/brain/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface SearchBody {
  property?: string | null;
  query?: string;
  k?: number;
}

export async function POST(req: NextRequest) {
  const body: SearchBody = await req.json().catch(() => ({}));
  if (typeof body.property === "string" && isNotSiteKb(body.property)) return NextResponse.json({ property: null, hits: [] });
  const { property, refusal } = await kbToUse(body.property);
  if (refusal) return refusal.error === "no_property" ? NextResponse.json({ property: null, hits: [] }) : refuse(refusal, { property: null, hits: [] });
  const query = String(body.query ?? "").trim();
  if (!query) return NextResponse.json({ property, hits: [] });
  // A Brain's own namespace is searched by chat retrieval, not by the user.
  if (!isBrainKbNamespace(property)) recordSearch(query, { scope: brainScopeOf(property), source: "kb" });

  const report: KbSearchReport = {};
  // The user typed this: "quoted phrases" and -words mean what they mean in a search box.
  const hits = await searchKnowledgeBase(property, query, { k: Number(body.k) || 6, report, websearch: true });
  // "keyword": matched by words alone (no embeddings key), so there is no similarity to show.
  return NextResponse.json({ property, hits, mode: report.mode ?? "keyword" });
}
