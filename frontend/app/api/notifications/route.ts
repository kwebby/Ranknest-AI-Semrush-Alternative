import { type NextRequest, NextResponse } from "next/server";
import { badHostResponse, crossSiteResponse, isAllowedHost, isCrossSiteRequest, refuseCrossSite } from "@/lib/http/sameOrigin";
import { ensureScheduleTicker, tick } from "@/lib/schedule/ticker";
import type { NotificationsResponse } from "@/lib/schedule/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** The services' clock (tests set it), imported when called like the ticker does. */
const nowMs = async (): Promise<number> => (await import("@/lib/ai/tools/services")).services().now();

/**
 * GET /api/notifications — the due, unread in-app notifications (reminders that came due, scheduled
 * tasks that finished), newest first, for the app shell's notification layer
 * (components/notifications/NotificationCenter), which polls it every minute from every page.
 *
 * It also arms the schedule ticker (lib/schedule/ticker) if the server start did not, and fires any
 * reminder already due before answering, so a reminder shows within one poll of its time rather
 * than up to a minute later.
 *
 * Same-origin only: a reminder is the user's own text, so no other page may read it (403
 * `cross_site`; `bad_host` for a rebound name). → NotificationsResponse. 503 `no_db`.
 */
export async function GET(req: NextRequest) {
  if (!isAllowedHost(req)) return badHostResponse();
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  ensureScheduleTicker();
  await tick({ tasks: false }).catch(() => undefined);
  const { dueNotifications } = await import("@/lib/schedule/store");
  const found = await dueNotifications(await nowMs());
  if (!found) return NextResponse.json({ error: "no_db" }, { status: 503, headers: NO_STORE });
  return NextResponse.json(found satisfies NotificationsResponse, { headers: NO_STORE });
}

/**
 * POST /api/notifications `{ action: "read", ids: string[] }` — the user dismissed or opened them.
 * → `{ ok: true, changed }`. 400 `bad_request`. 403 for anything but a same-site JSON request.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { action?: unknown; ids?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? body.ids.filter((v): v is string => typeof v === "string") : [];
  if (body?.action !== "read" || !ids.length) return NextResponse.json({ error: "bad_request" }, { status: 400, headers: NO_STORE });
  const { markNotificationsRead } = await import("@/lib/schedule/store");
  const changed = await markNotificationsRead(ids, await nowMs());
  if (changed === null) return NextResponse.json({ error: "no_db" }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true, changed }, { headers: NO_STORE });
}
