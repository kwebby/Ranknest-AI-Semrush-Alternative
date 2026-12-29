/**
 * Backlink profile overview.
 *
 *   GET  /api/backlinks?target=…&mode=domain → the last saved run, if any
 *   POST /api/backlinks                      → run it live and save it to history
 *
 * History is keyed by target + mode, so a domain run and a url run for the same
 * site don't overwrite each other.
 */

import { NextResponse, type NextRequest } from "next/server";
import { backlinksOverview, normalizeTarget } from "@/lib/backlinks/service";
import type { BacklinkAnalysis } from "@/lib/backlinks/analyze";
import type { BacklinkMode, BacklinkOverview } from "@/lib/backlinks/types";
import { findHistoryEntry, saveHistory } from "@/lib/history/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MODES: BacklinkMode[] = ["domain", "subdomain", "url"];

export async function GET(req: NextRequest) {
  const target = String(req.nextUrl.searchParams.get("target") ?? "").trim();
  if (!target) return NextResponse.json({ found: false });

  const raw = req.nextUrl.searchParams.get("mode");
  const mode = MODES.includes(raw as BacklinkMode) ? (raw as BacklinkMode) : "domain";

  try {
    const saved = (await findHistoryEntry("backlinks", normalizeTarget(target, mode), mode)) as {
      createdAt: string;
      data: { overview?: BacklinkOverview; analysis?: BacklinkAnalysis | null } | null;
    } | null;
    if (!saved?.data?.overview) return NextResponse.json({ found: false });
    return NextResponse.json({
      found: true,
      savedAt: saved.createdAt,
      overview: saved.data.overview,
      analysis: saved.data.analysis ?? null,
    });
  } catch {
    return NextResponse.json({ found: false });
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const target = String(body.target ?? "").trim();
  if (!target) return NextResponse.json({ error: "empty_target" }, { status: 400 });

  const mode = MODES.includes(body.mode as BacklinkMode) ? (body.mode as BacklinkMode) : "domain";

  try {
    const overview = await backlinksOverview({
      target,
      mode,
      includeSubdomains: body.includeSubdomains !== false,
      excludeInternal: body.excludeInternal !== false,
    });

    try {
      await saveHistory({
        tool: "backlinks",
        query: overview.target,
        engine: overview.mode,
        title: overview.target,
        subtitle: `${overview.referringDomains.toLocaleString()} ref domains · rank ${overview.rank ?? "—"} · spam ${overview.spamScore ?? "—"}`,
        data: { overview },
      });
    } catch {
      // History is a convenience; never fail a finished report over it.
    }

    return NextResponse.json(overview);
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
