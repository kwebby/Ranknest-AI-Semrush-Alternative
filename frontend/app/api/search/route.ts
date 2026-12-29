/**
 * GET /api/search?q=… — the topbar command-palette search.
 *
 * Two result groups: saved chats, and "documents" (AI Flow docs + every other tool run
 * from history). An empty `q` matches everything, so opening the palette shows the most
 * recent work rather than a blank panel.
 *
 * Errors are swallowed into an empty 200 on purpose: a search box that returns 500 when
 * the database is still warming up is worse than one that finds nothing.
 */

import { type NextRequest, NextResponse } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { listHistory } from "@/lib/history/store";
import { listFlows } from "@/lib/flow/store";
import type { HistoryTool } from "@/lib/history/types";
import { recordSearch } from "@/lib/brain/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOOL_LABELS: Record<HistoryTool, string> = {
  keyword: "Keyword Research",
  serp: "SERP Analyzer",
  backlinks: "Backlink Analyzer",
  domain: "Competitor Analysis",
  audit: "Site Audit",
  aivis: "AI Visibility",
  brandperf: "Brand Performance",
  promptresearch: "Prompt Research",
  airesponses: "AI Responses",
  llms: "llms.txt Generator",
  chat: "AI Chat",
};

interface SearchHit {
  id: string;
  title: string;
  subtitle: string;
  ts: string | null;
  href: string;
}

/** Only the fields of a flow summary this endpoint reads. */
interface FlowListItem {
  id: string;
  name: string;
  updatedAt: string | null;
}

export async function GET(req: NextRequest) {
  const raw = (req.nextUrl.searchParams.get("q") || "").trim();
  const q = raw.toLowerCase();
  // Debounced inside: only the query the user settles on reaches the Brain.
  if (raw) recordSearch(raw, { scope: await activeScope(), source: "palette" });
  const matches = (...fields: (string | null | undefined)[]): boolean =>
    !q || fields.some((f) => (f || "").toLowerCase().includes(q));

  try {
    const [history, flows] = await Promise.all([
      listHistory(undefined, 200),
      listFlows(undefined).catch(() => []) as Promise<FlowListItem[]>,
    ]);

    const chats: SearchHit[] = history
      .filter((h) => h.tool === "chat" && matches(h.title, h.query, h.subtitle))
      .slice(0, 8)
      .map((h) => ({
        id: h.id,
        title: h.title || h.query || "Untitled chat",
        subtitle: h.subtitle || "Conversation",
        ts: h.createdAt,
        href: "/ai/chat",
      }));

    const flowDocs: SearchHit[] = flows
      .filter((f) => matches(f.name))
      .slice(0, 8)
      .map((f) => ({
        id: f.id,
        title: f.name || "Untitled flow",
        subtitle: "AI Flow document",
        ts: f.updatedAt,
        href: `/flow?id=${encodeURIComponent(f.id)}`,
      }));

    const runs: SearchHit[] = history
      .filter((h) => h.tool !== "chat" && matches(h.title, h.query))
      .slice(0, 8)
      .map((h) => ({
        id: h.id,
        title: h.title || h.query,
        subtitle: `${TOOL_LABELS[h.tool] ?? h.tool} report`,
        ts: h.createdAt,
        href: "/history",
      }));

    const documents = [...flowDocs, ...runs]
      .sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? "")))
      .slice(0, 10);

    return NextResponse.json({ chats, documents });
  } catch (err) {
    return NextResponse.json({ chats: [], documents: [], error: (err as Error).message });
  }
}
