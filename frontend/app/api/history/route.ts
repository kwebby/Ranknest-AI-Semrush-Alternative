/**
 * GET  /api/history[?tool=…] — the history list, plus per-tool counts for the tabs.
 * DELETE /api/history[?tool=…] — clear one tool's history, or everything.
 *
 * When listing, an unrecognised `tool` is treated as "no filter" rather than an error, so a stale
 * bookmark still returns a usable list. When clearing, a `tool` that is empty, unrecognised or
 * given more than once is refused (400 unknown_tool) before anything is deleted or stopped: "no
 * filter" there means every tool's history, chats included. Only leaving `tool` out clears
 * everything.
 *
 * The chat list waits for run recovery (lib/ai/agent/recovery) the first time after a restart,
 * so a chat whose reply the closed app was writing is listed as interrupted, not working.
 *
 * Clearing the chats (tool "chat", or everything) stops every chat run first and forgets their
 * runs (lib/ai/agent/forget forgetAllConversations): a run still working would save its chat
 * back right after the clear, and keep spending.
 */

import { type NextRequest, NextResponse } from "next/server";
import { forgetAllConversations } from "@/lib/ai/agent/forget";
import { ensureRecovered } from "@/lib/ai/agent/recovery";
import { isHistoryTool } from "@/lib/cleanup/targets";
import { clearHistory, countHistory, listHistory } from "@/lib/history/store";
import type { HistoryTool } from "@/lib/history/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** By the list in lib/cleanup/targets, which fails the type check if it misses a HistoryTool. */
function parseTool(value: string | null): HistoryTool | undefined {
  return isHistoryTool(value) ? value : undefined;
}

export async function GET(req: NextRequest) {
  const tool = parseTool(req.nextUrl.searchParams.get("tool"));
  try {
    // Once per process, and it never throws (it logs).
    if (tool === "chat") await ensureRecovered();
    // Counts are always for the four tabbed tools, independent of the active filter.
    const [items, keyword, serp, backlinks, domain] = await Promise.all([
      listHistory(tool),
      countHistory("keyword"),
      countHistory("serp"),
      countHistory("backlinks"),
      countHistory("domain"),
    ]);
    return NextResponse.json({
      items,
      counts: { keyword, serp, backlinks, domain },
    });
  } catch (err) {
    return NextResponse.json(
      { error: "db_error", message: (err as Error).message },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const asked = req.nextUrl.searchParams.getAll("tool");
  const tool = asked.length === 1 ? parseTool(asked[0]) : undefined;
  // Below, no tool means everything, so a request that names anything but one known tool stops here.
  if (asked.length > 0 && !tool) {
    return NextResponse.json(
      { error: "unknown_tool", message: "`tool` must name one history tool. Nothing was deleted." },
      { status: 400 },
    );
  }
  try {
    if (!tool || tool === "chat") await forgetAllConversations();
    const removed = await clearHistory(tool, { orThrow: true });
    return NextResponse.json({ ok: true, removed });
  } catch (err) {
    return NextResponse.json(
      { error: "db_error", message: (err as Error).message },
      { status: 500 },
    );
  }
}
