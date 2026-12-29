/**
 * What every /api/geo/query-fan-out route shares: the request's property and Brain (the header
 * picker's selection, as AI Visibility resolves it — never a property of its own), the property's
 * own AI Visibility set, and the error answers. Server-only.
 */

import { NextResponse } from "next/server";
import { trackContext, type TrackContext } from "@/lib/geo/visibility/http";
import { findSet } from "@/lib/geo/visibility/service";
import { lookUp } from "@/lib/geo/visibility/store";
import { SiteRefused, refuse } from "@/lib/gsc/requestSite";
import type { VisSet } from "@/lib/geo/visibility/types";
import { AnalyzeRefused, marketFor } from "./analyze";
import { FanoutRefused } from "./service";

export interface FanoutContext extends TrackContext {
  /** The property's own AI Visibility keyword set, when it has one. */
  set: VisSet | null;
}

/**
 * The property's context (a competitor `target` is never taken: fan-out is about the user's own brand).
 * `opts` is trackContext's: `change: true` for anything that saves, runs or pays, and false for a read.
 *
 * When the set can't be read it throws db_unavailable, for a read too. Without the set, a paid lookup
 * would use the default market and brand, and a page would say AI Visibility tracks nothing.
 */
export async function fanoutContext(property: unknown, opts: { change?: boolean } = {}): Promise<FanoutContext> {
  const ctx = await trackContext({ property, target: null }, opts);
  const set = ctx.ownTarget ? await lookUp(() => findSet(ctx.scope, ctx.ownTarget)) : null;
  return { ...ctx, set };
}

export { marketFor };

export const bad = (error: string, message: string, status = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error, message, ...extra }, { status });

export function failure(err: unknown): NextResponse {
  if (err instanceof SiteRefused) return refuse(err.refusal);
  if (err instanceof FanoutRefused) return bad(err.code, err.message, err.code === "price_changed" || err.code === "not_ready" ? 409 : 400, err.quote ? { quote: err.quote } : {});
  if (err instanceof AnalyzeRefused) return bad(err.code, err.message, err.code === "ai_failed" ? 502 : 409, err.detail);
  const message = String((err as Error)?.message ?? err).slice(0, 300);
  if (/db_unavailable/.test(message)) return bad("db_unavailable", "The app's database is not available right now. Restart the app and try again.", 503);
  // Never the raw error: on a database failure it is SQL.
  console.error("[fanout] request failed:", message);
  return bad("failed", "Something went wrong on this computer. Try again, and restart the app if it keeps happening.", 500);
}
