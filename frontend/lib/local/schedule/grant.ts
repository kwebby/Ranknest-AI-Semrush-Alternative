/**
 * The one exception to "nothing paid runs unattended" (lib/ai/no-spend), kept as narrow as it can be.
 *
 * A scheduled Local tracking run (./runner, and nothing else: a test checks that no other file calls
 * `withScheduledSpend`) places its orders inside `withScheduledSpend(grant, …)`. That is withoutSpend
 * as everywhere else, so embeddings, AI chat's paid tools, the Brain, Lighthouse and every other check
 * of spendHeld() still hold back. On top of it the grant carries a budget: what is left under the
 * user's monthly cap for this one run. The Local routes' checkApproval (lib/local/paid) refuses every
 * order made inside withoutSpend, unless a grant is open and the order's price fits what it has left;
 * each approved order takes its price out of it. Once the run has placed its orders the grant is
 * closed, so work those orders set off can't approve more.
 *
 * So only DataForSEO orders through the Local section's own paid routes can spend unattended, only from
 * a run of an enabled schedule with a cap, and only up to the cap.
 *
 * On globalThis: Next evaluates a module once per route bundle, and checkApproval may be another copy.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { withoutSpend } from "@/lib/ai/no-spend";

export interface ScheduledSpendGrant {
  readonly businessId: string;
  /** The ledger row this run writes (lib/local/schedule/store). */
  readonly ledgerId: string;
  /** USD this run may still approve: the cap minus the month's scheduled spend so far. */
  left: number;
  /** False once the run has placed its orders. */
  open: boolean;
  /** Every price approved under it, in order. */
  readonly taken: number[];
  /** What was given back, in order: approved, but the order wasn't sent (joined, refused, left out). */
  readonly returned: number[];
  /** For each give-back, the mark it was against (so a mark never gets back more than was taken after it). */
  readonly returnedAt: number[];
}

type GrantGlobal = typeof globalThis & { __rnLocalScheduledSpend?: AsyncLocalStorage<ScheduledSpendGrant> };
const g = globalThis as GrantGlobal;
const store = (): AsyncLocalStorage<ScheduledSpendGrant> => (g.__rnLocalScheduledSpend ??= new AsyncLocalStorage<ScheduledSpendGrant>());

/** A grant for one run, open, with `left` USD to approve. */
export function grantFor(businessId: string, ledgerId: string, left: number): ScheduledSpendGrant {
  return { businessId, ledgerId, left: Number.isFinite(left) && left > 0 ? left : 0, open: true, taken: [], returned: [], returnedAt: [] };
}

/**
 * Runs `fn` unattended (withoutSpend), with Local DataForSEO orders allowed up to `grant.left`.
 * Only the Local schedule's runner may call this.
 */
export function withScheduledSpend<T>(grant: ScheduledSpendGrant, fn: () => Promise<T>): Promise<T> {
  return withoutSpend(() => store().run(grant, fn));
}

/**
 * For checkApproval, inside withoutSpend: true when an open grant covers `price`, which is then taken
 * from it. False everywhere else: no grant (AI chat, /api/cron, the other schedules, a background
 * catch-up), a closed one, or a price above what is left.
 */
export function takeScheduledSpend(price: number): boolean {
  const grant = store().getStore();
  if (!grant || !grant.open) return false;
  if (!Number.isFinite(price) || price < 0 || price > grant.left + 1e-9) return false;
  grant.left = Math.max(0, Math.round((grant.left - price) * 1e6) / 1e6);
  grant.taken.push(price);
  return true;
}

/**
 * checkApproval takes a price before the route's balance check and paid.once, so an order that was then
 * joined or refused (or partly left out) bought less than it took. The runner gives that back: at most
 * `amount` of what was taken since `mark` (grant.taken.length before the order). Returns what came back.
 */
export function giveBack(grant: ScheduledSpendGrant, mark: number, amount = Number.POSITIVE_INFINITY): number {
  const since = grant.taken.slice(mark).reduce((t, p) => t + p, 0);
  const already = grant.returned.reduce((t, r, i) => t + (grant.returnedAt[i] >= mark ? r : 0), 0);
  const back = Math.round(Math.max(0, Math.min(since - already, amount)) * 1e6) / 1e6;
  if (!(back > 0)) return 0;
  grant.left = Math.round((grant.left + back) * 1e6) / 1e6;
  grant.returned.push(back);
  grant.returnedAt.push(mark);
  return back;
}

/** The grant in scope, if any (tests; the runner closing it). */
export const currentGrant = (): ScheduledSpendGrant | null => store().getStore() ?? null;
