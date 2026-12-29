import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { AUDIT_SETTINGS_MAX_BYTES, AuditSettingsError, getAuditSettings, saveAuditSettings } from "@/lib/audit/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The saved audit settings of one domain (lib/audit/settings): what the Site Audits page's
 * settings panel edits, and what an audit started from AI chat uses by default.
 *
 *   GET /api/audit/settings?domain=example.com
 *     200 { found: true, domain, config, updatedAt } | { found: false, domain }
 *     400 { error: "bad_domain" } · 503 { error: "db_unavailable" }
 *   PUT /api/audit/settings  { domain, config }
 *     200 { domain, config, updatedAt }   the config as stored (normalised)
 *     400 { error: "bad_domain" | "invalid_json" } · 413 { error: "too_large" } · 503 { error: "db_unavailable" }
 *
 * 503 means "the database did not answer", never "nothing saved": the page keeps its own copy
 * then and pushes it once the database is back (lib/audit/settings-sync).
 */

const NO_STORE = { "Cache-Control": "no-store" };

function failure(err: unknown) {
  if (err instanceof AuditSettingsError) {
    return NextResponse.json({ error: err.code, message: err.message }, { status: err.status, headers: NO_STORE });
  }
  console.error("[audit-settings] route:", (err as Error)?.message);
  return NextResponse.json({ error: "db_unavailable" }, { status: 503, headers: NO_STORE });
}

export async function GET(req: NextRequest) {
  const domain = String(req.nextUrl.searchParams.get("domain") ?? "");
  try {
    const saved = await getAuditSettings(domain);
    if (!saved) return NextResponse.json({ found: false, domain }, { headers: NO_STORE });
    return NextResponse.json({ found: true, ...saved }, { headers: NO_STORE });
  } catch (err) {
    return failure(err);
  }
}

export async function PUT(req: NextRequest) {
  // The settings decide what the next crawl runs, custom JavaScript included: only the app's own
  // pages may change them (the same guard as starting an audit).
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let text = "";
  try {
    text = await req.text();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  // The JSON envelope adds a little to the config itself; anything far past it is not a config.
  if (text.length > AUDIT_SETTINGS_MAX_BYTES + 4096) {
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  }
  let body: { domain?: unknown; config?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !body.config || typeof body.config !== "object") {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    const saved = await saveAuditSettings(String(body.domain ?? ""), body.config);
    return NextResponse.json(saved, { headers: NO_STORE });
  } catch (err) {
    return failure(err);
  }
}
