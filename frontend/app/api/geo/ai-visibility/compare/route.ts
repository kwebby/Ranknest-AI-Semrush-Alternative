import { type NextRequest, NextResponse } from "next/server";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { recordComparison } from "@/lib/brain/activity";
import { brainScopeOf } from "@/lib/brain/scope";
import { namesProperty } from "@/lib/gsc/resolve";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { aiVisibilityCompare } from "@/lib/geo/aivis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CompareBody = {
  property?: unknown;
  you?: unknown;
  competitors?: unknown;
  brand?: unknown;
  platform?: unknown;
  locationName?: unknown;
  languageCode?: unknown;
};

/**
 * POST /api/geo/ai-visibility/compare → { rows, … }
 * Not cached in history: comparisons are ad-hoc and the competitor set changes per run. It is
 * remembered in the property's Brain, though — who was compared and the scores — unless it is the
 * demo answer. The property (the selected one, when none is named) is checked before anything is paid for.
 */
export async function POST(req: NextRequest) {
  let body: CompareBody = {};
  try {
    body = (await req.json()) as CompareBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const you = String(body.you ?? "").trim();
  const competitors = Array.isArray(body.competitors) ? body.competitors.map((c) => String(c)) : [];
  if (!you) return NextResponse.json({ error: "empty_target" }, { status: 400 });
  if (!competitors.length) return NextResponse.json({ error: "no_competitors" }, { status: 400 });
  const { property, refused } = await siteOrNone(namesProperty(body.property) ? body.property : await selectedPropertyFromCookie());
  if (refused) return refused;

  try {
    const result = await aiVisibilityCompare({
      you,
      competitors,
      brand: body.brand ? String(body.brand) : undefined,
      platform: body.platform === "chat_gpt" ? "chat_gpt" : "google",
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
    });
    if (!result.demo) {
      recordComparison({
        kind: "aivis",
        scope: brainScopeOf(property),
        action: "compare",
        extra: result.platform,
        label: `AI visibility: ${you} vs ${competitors.slice(0, 3).join(", ")}${competitors.length > 3 ? "…" : ""}`,
        you,
        competitors,
        lines: [
          `AI visibility comparison on ${result.platform === "chat_gpt" ? "ChatGPT" : "Google AI"} ` +
            `(${result.locationName}): ${result.rows
              .map((r) => `${r.label}${r.isYou ? " (you)" : ""} — score ${r.score}, ${r.mentions} mentions`)
              .join("; ")}.`,
        ],
        brands: result.rows.map((r) => r.brand).filter(Boolean),
        href: "/geo/ai-visibility",
      });
    }
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message;
    // the service can also reject after filtering the competitor list down to nothing
    const error = /not_configured/.test(message)
      ? "not_configured"
      : /no_competitors/.test(message)
        ? "no_competitors"
        : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
