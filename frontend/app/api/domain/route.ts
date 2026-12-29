/**
 * Domain Research overview.
 *
 *   GET  /api/domain?target=example.com  → the last saved run, if any
 *   POST /api/domain                     → run it live and save it to history
 *
 * The GET lets the UI restore a previous report without re-spending API credits;
 * it answers { found: false } for anything it can't serve rather than erroring.
 */

import { NextResponse, type NextRequest } from "next/server";
import { domainOverview, normalizeDomain } from "@/lib/domain/service";
import type { DomainOverview } from "@/lib/domain/types";
import { findHistoryEntry, saveHistory } from "@/lib/history/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const target = String(req.nextUrl.searchParams.get("target") ?? "").trim();
  if (!target) return NextResponse.json({ found: false });

  try {
    const saved = (await findHistoryEntry("domain", normalizeDomain(target), null)) as {
      createdAt: string;
      data: { overview?: DomainOverview } | null;
    } | null;
    if (!saved?.data?.overview) return NextResponse.json({ found: false });
    return NextResponse.json({ found: true, savedAt: saved.createdAt, overview: saved.data.overview });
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

  try {
    const overview = await domainOverview({
      target,
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
    });

    try {
      await saveHistory({
        tool: "domain",
        query: overview.target,
        location: overview.locationName,
        language: overview.languageCode,
        title: overview.target,
        subtitle: `${Math.round(overview.organicTraffic).toLocaleString()} traffic · ${overview.organicKeywords.toLocaleString()} keywords · auth ${overview.authority ?? "—"}`,
        data: { overview },
      });
    } catch {
      // History is a convenience; never fail a finished report over it.
    }

    return NextResponse.json(overview);
  } catch (err) {
    const message = (err as Error).message;
    // missing API keys is a 409 the UI turns into "add your credentials"
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
