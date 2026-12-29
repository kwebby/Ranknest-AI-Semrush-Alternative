/**
 * POST /api/domain/compare — traffic / keywords / authority / backlinks for a
 * set of domains side by side. → { rows: DomainCompareRow[] }
 */

import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { recordComparison } from "@/lib/brain/activity";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { compareDomains } from "@/lib/domain/service";
import type { DomainCompareRow } from "@/lib/domain/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const targets = Array.isArray(body.targets)
    ? body.targets
        .map(String)
        .map((t) => t.trim())
        .filter(Boolean)
    : [];
  if (!targets.length) return NextResponse.json({ error: "no_targets" }, { status: 400 });

  try {
    const rows = await compareDomains({
      targets,
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
    });
    // Remembered in the selected property's Brain — never the demo rows (no credentials).
    if (await hasDataForSeoCredentials().catch(() => false)) {
      const [you, ...others] = targets;
      recordComparison({
        kind: "domain",
        scope: await activeScope(),
        action: "compare",
        label: `Compared ${targets.slice(0, 4).join(", ")}${targets.length > 4 ? "…" : ""}`,
        you,
        competitors: others,
        lines: [`Domain comparison: ${rows.map(describe).join("; ")}.`],
        href: "/seo/domain",
      });
    }
    return NextResponse.json({ rows });
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}

const fmtCount = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : String(Math.round(n));

/** One compared domain as our own numbers — no third-party text. */
const describe = (r: DomainCompareRow): string =>
  [
    `${r.domain} — ${fmtCount(r.organicTraffic)} organic traffic`,
    `${fmtCount(r.organicKeywords)} keywords`,
    r.authority != null ? `authority ${r.authority}` : "",
    r.referringDomains != null ? `${fmtCount(r.referringDomains)} referring domains` : "",
  ]
    .filter(Boolean)
    .join(", ");
