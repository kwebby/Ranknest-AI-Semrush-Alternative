/**
 * POST /api/domain/keyword-gap — keywords you and your competitors rank for,
 * bucketed into the quadrant the user picked (defaults to "missing").
 */

import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { keywordList, recordComparison } from "@/lib/brain/activity";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { keywordGap } from "@/lib/domain/service";
import type { GapQuadrant, KeywordGapResult } from "@/lib/domain/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QUADRANTS: GapQuadrant[] = ["shared", "missing", "weak", "strong", "untapped"];

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const you = String(body.you ?? "").trim();
  if (!you) return NextResponse.json({ error: "empty_you" }, { status: 400 });

  const competitors = Array.isArray(body.competitors)
    ? body.competitors
        .map(String)
        .map((c) => c.trim())
        .filter(Boolean)
    : [];
  if (!competitors.length) return NextResponse.json({ error: "no_competitors" }, { status: 400 });

  const quadrant = QUADRANTS.includes(body.quadrant as GapQuadrant) ? (body.quadrant as GapQuadrant) : "missing";

  try {
    const result = await keywordGap({
      you,
      competitors,
      quadrant,
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
    });
    // Never let remembering turn a paid, successful lookup into an error.
    await remember(you, competitors, quadrant, result).catch(() => undefined);
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}

/**
 * The gap lookup, in the selected property's Brain: the domains compared and the keywords in
 * the chosen quadrant, by volume. Demo data — no DataForSEO credentials — is never remembered.
 */
async function remember(
  you: string,
  competitors: string[],
  quadrant: GapQuadrant,
  result: KeywordGapResult,
): Promise<void> {
  if (!(await hasDataForSeoCredentials())) return;
  const rows = [...result.rows].sort((a, b) => b.volume - a.volume);
  recordComparison({
    kind: "domain",
    scope: await activeScope(),
    action: "keyword-gap",
    extra: quadrant,
    label: `Keyword gap (${quadrant}): ${you} vs ${competitors.slice(0, 3).join(", ")}${competitors.length > 3 ? "…" : ""}`,
    you,
    competitors,
    lines: [
      `Keyword gap, "${quadrant}" keywords, for ${you} against ${competitors.join(", ")}: ` +
        `${result.rows.length} keywords.`,
      rows.length
        ? `Top by volume: ${rows
            .slice(0, 10)
            .map((r) => `${r.keyword} (${r.volume}${r.kd != null ? `, KD ${Math.round(r.kd)}` : ""})`)
            .join("; ")}.`
        : "",
      result.footprint.length
        ? `Ranking keywords: ${result.footprint.map((f) => `${f.domain} ${f.keywords}`).join(", ")}.`
        : "",
    ],
    terms: keywordList(rows.map((r) => r.keyword), 12),
    // The plain page: a ?target= deep link can spend credits when no overview is saved.
    href: "/seo/domain",
  });
}
