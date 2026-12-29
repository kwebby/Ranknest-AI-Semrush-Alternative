/**
 * What every /api/geo/ai-visibility/track route shares: which property and Brain the request is
 * for (the header picker's selection — the `property` the page sends, else the rn_property
 * cookie), which target domain (the property's own site unless a competitor is typed), and the
 * error answers. Server-only.
 */

import { NextResponse, type NextRequest } from "next/server";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { ownsHost } from "@/lib/geo/owns";
import { exactProperty, namesProperty } from "@/lib/gsc/resolve";
import { SiteRefused, refuse, siteFrom, siteToChange } from "@/lib/gsc/requestSite";
import { resumeRuns } from "./runner";
import { getRun, listRuns, lookUp } from "./store";
import { ContinuePriceChanged, LookAgainFailed } from "./runner";
import { RunRefused, cleanTarget, domainOfProperty, findSet, setFor } from "./service";
import { setViewRun } from "./setview";
import type { VisRun, VisSet } from "./types";

export interface TrackContext {
  /** The Search Console property (siteUrl), when one is selected: always one the account has. */
  property: string | null;
  scope: string;
  /** The property's own domain ("" with none selected). */
  ownTarget: string;
  target: string;
  own: boolean;
}

const PICK_A_SITE = "Pick a property in the sidebar first, then try again. Nothing was read, changed or paid for.";

/**
 * The request's property, when the account has it, and the one whose saved work it's about (`home`).
 * They differ only when a read can't check the account's sites.
 */
async function siteOf(requested: unknown, change: boolean | undefined): Promise<{ property: string | null; home: string | null }> {
  if (change) {
    const { property, refusal } = await siteToChange(requested);
    if (refusal) throw new SiteRefused(refusal.error === "no_property" ? { ...refusal, message: PICK_A_SITE } : refusal);
    return { property, home: property };
  }
  const named = namesProperty(requested);
  const asked = named ? requested : await selectedPropertyFromCookie();
  if (!namesProperty(asked)) return { property: null, home: null };
  const { property, refusal } = await siteFrom(exactProperty, asked);
  if (property !== undefined) return { property, home: property };
  // A cookie can name a site the account no longer has. That's no site, and never another one.
  if (refusal.error === "unknown_property" && !named) return { property: null, home: null };
  if (refusal.error === "sites_unavailable" && change === false) return { property: null, home: String(asked).trim().slice(0, 300) };
  throw new SiteRefused(refusal);
}

/**
 * Resolve the request's property, Brain and target, or throw SiteRefused (`failure` answers it). A
 * property that's named has to be one the account has.
 *
 *   change: true    saves, runs or pays. The property has to be named, so a typed competitor needs one
 *                   too, and it's refused when the account's sites can't be checked. The cookie isn't
 *                   used: another tab can have changed it, and this would pay for that site
 *   change: false   only reads. Offline, what's saved for exactly that property still opens. With none
 *                   named, it's the one selected (the cookie's), if the account has it
 *   left out        as for a read, but also refused when the sites can't be checked. A route that doesn't
 *                   say can't pay for a site nobody could check
 */
export async function trackContext(input: { property?: unknown; target?: unknown }, opts: { change?: boolean } = {}): Promise<TrackContext> {
  // Every track route arms the resume once: runs the app was in the middle of keep collecting. That's
  // already paid for, so it doesn't depend on this request's property.
  void resumeRuns().catch(() => undefined);
  const { property, home } = await siteOf(input.property, opts.change);
  const scope = brainScopeOf(home);
  const ownTarget = domainOfProperty(home ?? "");
  const typed = cleanTarget(input.target);
  // A target that isn't a domain is refused: falling back to the property would run (and charge) a
  // lookup about a site the user didn't ask about.
  if (!typed && typeof input.target === "string" && input.target.trim()) throw new RunRefused("bad_target", `"${input.target.trim().slice(0, 80)}" isn't a domain. Type one like example.com.`);
  const target = typed || ownTarget;
  return { property, scope, ownTarget, target, own: !!target && !!ownTarget && ownsHost(ownTarget, target, false) };
}

/** The request's set, read only: a GET or a price never creates one. null only when there isn't one (store lookUp). */
export async function contextSet(ctx: TrackContext): Promise<VisSet | null> {
  if (!ctx.target) return null;
  return lookUp(() => findSet(ctx.scope, ctx.own ? ctx.ownTarget : ctx.target));
}

/** The request's set, created if needed — only for an explicit action (load, paste, count, run). */
export async function contextSetForAction(ctx: TrackContext): Promise<VisSet | null> {
  if (!ctx.target) return null;
  return lookUp(() => setFor(ctx.scope, ctx.own ? ctx.ownTarget : ctx.target, ctx.own));
}

export const bad = (error: string, message: string, status = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error, message, ...extra }, { status });

/** A thrown error as the route's answer: refusals keep their code; Google/DataForSEO trouble is upstream. */
export function failure(err: unknown): NextResponse {
  if (err instanceof SiteRefused) return refuse(err.refusal);
  if (err instanceof RunRefused) {
    const status = err.code === "balance_short" ? 402 : ["price_changed", "not_configured", "run_active", "needs_count", "catching_up"].includes(err.code) ? 409 : 400;
    return NextResponse.json({ error: err.code, message: err.message, ...err.detail }, { status });
  }
  if (err instanceof ContinuePriceChanged) {
    return NextResponse.json({ error: "price_changed", message: "The price of what is left changed. Review it again.", total: err.total }, { status: 409 });
  }
  if (err instanceof LookAgainFailed) {
    return bad("look_failed", "Some checks may already have been charged, and DataForSEO couldn't be asked about them. Nothing was sent or charged. Try again in a few minutes.", 503);
  }
  const message = String((err as Error)?.message ?? err).slice(0, 300);
  if (/not_connected/.test(message)) return bad("not_connected", "Connect Search Console in Properties to read this site's keywords.", 409);
  if (/not_configured/.test(message)) return bad("not_configured", "This needs DataForSEO credentials (Settings → API Keys).", 409);
  if (/db_unavailable/.test(message)) return bad("db_unavailable", "The app's database is not available right now. Restart the app and try again.", 503);
  if (/searchAnalytics\.query failed: 403/.test(message)) return bad("no_permission", "This Google account cannot read that property's Search Console data.", 403);
  return bad("upstream_failed", message, 502);
}

/**
 * The run asked for (`run`), else the whole set (./setview: the latest result of every keyword ×
 * platform across its runs — runs check batches, so the newest alone is part of the set). Always
 * this property's Brain.
 */
export async function reportRun(req: NextRequest): Promise<{ run: VisRun | null; error?: NextResponse }> {
  const p = req.nextUrl.searchParams;
  const ctx = await trackContext({ property: p.get("property"), target: p.get("target") }, { change: false });
  const id = p.get("run");
  if (id) {
    const run = await getRun(id);
    if (!run || run.scope !== ctx.scope) return { run: null, error: bad("unknown_run", "No such run for this property.", 404) };
    return { run };
  }
  const set = await contextSet(ctx);
  if (!set) return { run: null };
  const runs = await listRuns(set.id, 200);
  return { run: runs.length ? setViewRun(set, runs) : null };
}
