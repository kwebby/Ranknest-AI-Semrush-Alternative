/**
 * POST /api/webhooks/gsc — external trigger to rebuild a property's Search Console
 * reports (e.g. from a publishing pipeline that just published new pages).
 *
 * The payload's `rows` are NOT ingested — Search Console is the source of truth, so we
 * only echo how many arrived and then re-pull from Google. `property` has to name a connected
 * site: an unknown or missing one is refused (lib/gsc/requestSite). It used to re-sync the first
 * site instead, and answer that all was well.
 *
 * Gated by the `x-seofy-webhook-secret` header when WEBHOOK_SECRET is set.
 */

import { NextResponse, type NextRequest } from "next/server";
import { siteToChange } from "@/lib/gsc/requestSite";
import { syncProperty } from "@/lib/gsc/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type WebhookPayload = {
  property?: string;
  event?: string;
  rows?: unknown[];
};

export async function POST(req: NextRequest) {
  const secret = process.env.WEBHOOK_SECRET;
  if (secret && req.headers.get("x-seofy-webhook-secret") !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let payload: WebhookPayload;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { property: siteUrl, refused } = await siteToChange(payload?.property);
  if (refused) return refused;

  const event = payload.event ?? "sync";
  const report = await syncProperty(siteUrl);

  return NextResponse.json({
    ok: true,
    event,
    property: siteUrl,
    received: Array.isArray(payload.rows) ? payload.rows.length : 0,
    generatedAt: report.generatedAt,
  });
}
