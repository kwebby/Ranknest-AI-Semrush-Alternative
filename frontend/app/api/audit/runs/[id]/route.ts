import { NextResponse, type NextRequest } from "next/server";
import { auditScopesFor, deleteAuditRun, getAuditRun } from "@/lib/audit/runs";
import { activeScope } from "@/lib/brain/active";
import { bufferGet } from "@/lib/history/buffer";
import { historyDb } from "@/lib/history/store";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** History ids are uuids; older rows may differ, but never contain anything path- or SQL-like. */
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/*
 * Who may see a run: the rule GET /api/audit/history?id= has always used (lib/audit/runs
 * auditScopesFor), and the one /report and /csv under this route use too. Seen from the property
 * selected now, a run is visible when it is filed under that property's Brain, or under the
 * audited domain's own Brain, whichever property is selected — an audit of a connected property
 * belongs to that property wherever it was started from. So a run of other.com filed in
 * other.com's Brain opens with kelmio.example selected. Only a run filed under a third Brain (neither
 * the selected one nor the domain's own) is that property's and stays out.
 *
 * This route used to accept the selected Brain only, so the same run opened from the history
 * menu and 404'd at its own permalink, and the Brain's link to an audit of kelmio.example broke as
 * soon as another property was selected.
 */

/**
 * Where a run is filed, read without its report (megabytes): the light columns from Postgres,
 * else the write buffer. Null when there is no such row.
 */
async function runPlace(id: string): Promise<{ tool: string; domain: string; scope: string } | null> {
  const db = await historyDb();
  if (db) {
    try {
      const { rows } = await db.query<{ tool: string; query: string; scope: string }>(
        "SELECT tool, query, COALESCE(scope,'') AS scope FROM history WHERE id = $1",
        [id],
      );
      if (rows[0]) return { tool: rows[0].tool, domain: rows[0].query, scope: rows[0].scope ?? "" };
    } catch {
      // fall through to the buffer
    }
  }
  try {
    const pending = bufferGet(id);
    if (pending) return { tool: pending.tool, domain: pending.query, scope: pending.scope ?? "" };
  } catch {
    // no buffer either
  }
  return null;
}

/**
 * GET /api/audit/runs/<id>[?siteUrl=…]
 *   → { found: true, id, domain, title, savedAt, scope, meta, report, analysis, config }
 *   → 404 { found: false } for no such run, or one filed under neither the selected property's
 *     Brain nor the audited domain's own (the rule above).
 *
 * The full run for /seo/audit/<id>: the report is normalized server-side, so a run saved by an
 * older build opens with every section the current one renders.
 *
 * GET /api/audit/runs/<id>?only=config[&siteUrl=…] → { found: true, id, domain, savedAt, config }
 * under the same rule: what Re-run fills in on Site Audits, without the report (megabytes).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ID_RE.test(id)) return NextResponse.json({ found: false, error: "bad_id" }, { status: 400 });
  const selected = await activeScope(req.nextUrl.searchParams.get("siteUrl"));
  try {
    const run = await getAuditRun(id, null);
    if (!run || !auditScopesFor(selected, run.domain).includes(run.scope)) {
      return NextResponse.json({ found: false }, { status: 404 });
    }
    if (req.nextUrl.searchParams.get("only") === "config") {
      return NextResponse.json(
        { found: true, id: run.id, domain: run.domain, savedAt: run.savedAt, config: run.config },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json({ found: true, ...run }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ found: false }, { status: 404 });
  }
}

/**
 * DELETE /api/audit/runs/<id>[?siteUrl=…] → { ok: true }, or 404 { ok: false } when there is no
 * such run the selected property can see (the same rule as GET: a run that opens can be deleted
 * from its page). The Brain forgets the run as well; Library files made from it stay. Send it as
 * JSON (`Content-Type: application/json`, any body or none) like every write: refuseCrossSite
 * turns away anything a page on another site could send.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  if (!ID_RE.test(id)) return NextResponse.json({ ok: false, error: "bad_id" }, { status: 400 });
  const selected = await activeScope(req.nextUrl.searchParams.get("siteUrl"));
  try {
    const place = await runPlace(id);
    const ok = place && place.tool === "audit" ? await deleteAuditRun(id, auditScopesFor(selected, place.domain)) : false;
    return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  } catch {
    return NextResponse.json({ ok: false, error: "delete_failed" }, { status: 500 });
  }
}
