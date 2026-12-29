/**
 * POST /api/backlinks/gap — prospects that link to your competitors but not to
 * you, at domain or page level. → BacklinkGapResult + optional `compare` block.
 *
 * The compare call is opt-in (`compare: true`) because it costs four extra bulk
 * requests; both run in parallel so enabling it doesn't slow the gap down.
 */

import { NextResponse, type NextRequest } from "next/server";
import { backlinksCompare, backlinksGap } from "@/lib/backlinks/service";
import type { BacklinkGapResult, BacklinkMode } from "@/lib/backlinks/types";
import { activeScope } from "@/lib/brain/active";
import { recordComparison } from "@/lib/brain/activity";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MODES: BacklinkMode[] = ["domain", "subdomain", "url"];

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const target = String(body.target ?? "").trim();
  if (!target) return NextResponse.json({ error: "empty_target" }, { status: 400 });

  const competitors = Array.isArray(body.competitors)
    ? body.competitors
        .map(String)
        .map((c) => c.trim())
        .filter(Boolean)
    : [];
  if (!competitors.length) return NextResponse.json({ error: "no_competitors" }, { status: 400 });

  const mode = MODES.includes(body.mode as BacklinkMode) ? (body.mode as BacklinkMode) : "domain";
  const level = body.level === "page" ? "page" : "domain";

  try {
    const [gap, compare] = await Promise.all([
      backlinksGap({
        target,
        competitors,
        mode,
        level,
        limit: typeof body.limit === "number" ? body.limit : 100,
      }),
      body.compare ? backlinksCompare({ target, competitors }) : Promise.resolve(undefined),
    ]);
    // Never let remembering turn a paid, successful lookup into an error.
    await remember(target, competitors, level, gap).catch(() => undefined);
    return NextResponse.json({ ...gap, compare });
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}

/**
 * The gap lookup, in the selected property's Brain: who was compared and the prospect domains
 * it found (our numbers only). Demo data — no DataForSEO credentials — is never remembered.
 */
async function remember(target: string, competitors: string[], level: string, gap: BacklinkGapResult): Promise<void> {
  if (!(await hasDataForSeoCredentials())) return;
  const rows = [...gap.rows].sort((a, b) => b.rank - a.rank);
  const prospects = level === "page" ? [...new Set(gap.pageRows.map((r) => r.domain))] : rows.map((r) => r.domain);
  recordComparison({
    kind: "backlinks",
    scope: await activeScope(),
    action: "gap",
    extra: level,
    label: `Backlink gap: ${target} vs ${competitors.slice(0, 3).join(", ")}${competitors.length > 3 ? "…" : ""}`,
    you: target,
    competitors,
    lines: [
      `Backlink gap (${level} level) for ${target} against ${competitors.join(", ")}: ` +
        `${level === "page" ? gap.pageRows.length : gap.rows.length} prospects link to the competitors but not to ${target}.`,
      rows.length
        ? `Strongest prospects: ${rows.slice(0, 8).map((r) => `${r.domain} (rank ${r.rank})`).join(", ")}.`
        : "",
    ],
    sites: prospects.slice(0, 10),
    // The plain page: a ?target= deep link can spend credits when no overview is saved.
    href: "/seo/backlinks",
  });
}
