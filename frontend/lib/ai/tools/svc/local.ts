/**
 * The app services the "local" tool family calls — spread into the one services() table (../services.ts)
 * so tests stub them like every other service. Each is the very function the Local pages use:
 *
 *  - Reads are the Local store and the pure functions the pages and their GET routes call (free).
 *  - Paid work goes through the paid routes' own POST handlers, in-process (never an HTTP loopback):
 *    the same quote, approval, balance check, once() joining, "the run is written before anything is
 *    sent" and 409 rules as a click on the page, because it IS that code. The page sends an order
 *    without `approved` to get the price, shows it, then sends it again with the price approved; the
 *    tool does the same, with the chat's card in between.
 *  - A reply draft is lib/local/reviews/writer.ts, as the draft route calls it, kept with drafts.ts.
 *
 * Server-only.
 */

import { spendHeld } from "@/lib/ai/no-spend";
import { getBusiness, getRun, listBusinesses, listRuns } from "@/lib/local/store";

/** The paid Local routes a chat can order from, by their folder under app/api/local. */
export type LocalOrderKind = "grid" | "spot" | "tracking" | "reviews" | "ai";

/** What a route answered: its status and its JSON body ({} when it had none). */
export interface LocalOrderReply {
  status: number;
  body: Record<string, unknown>;
}

/** POST one order to a paid Local route's own handler, in-process, exactly as the page's fetch would. */
async function localOrder(kind: LocalOrderKind, body: Record<string, unknown>): Promise<LocalOrderReply> {
  const route =
    kind === "grid"
      ? await import("@/app/api/local/grid/route")
      : kind === "spot"
        ? await import("@/app/api/local/spot/route")
        : kind === "tracking"
          ? await import("@/app/api/local/tracking/route")
          : kind === "reviews"
            ? await import("@/app/api/local/reviews/route")
            : await import("@/app/api/local/ai/route");
  const res = await route.POST(new Request(`http://localhost/api/local/${kind}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {} };
}

/**
 * What the Local pages' GET routes do before they read: work a restart cut off is settled (queued work
 * carries on collecting for free; Live work in flight is marked interrupted), so a read never shows
 * "running" for something nobody runs. Best-effort, free.
 */
async function localSettle(): Promise<void> {
  const [grid, reviews, ai, paid] = await Promise.all([
    import("@/lib/local/grid/runner"),
    import("@/lib/local/reviews/runner"),
    import("@/lib/local/ai/runner"),
    import("@/lib/local/paid"),
  ]);
  await Promise.all([
    grid.resumeGridRuns().catch(() => undefined),
    reviews.resumePulls().catch(() => undefined),
    ai.resumeStale(getBusiness).catch(() => undefined),
    paid.settleStale("gaps").catch(() => undefined),
  ]);
}

export const LOCAL_SERVICES = {
  /** The property's businesses, oldest first (the Local page's list). Free. */
  localBusinesses: listBusinesses,
  /** A business's runs, newest first, without their data. Free. */
  localRuns: listRuns,
  /** One run with its data. Free. */
  localRun: getRun,
  /** Settles work a restart cut off, as the pages' GET routes do. Free. */
  localSettle,
  /** What this business's earlier runs know about the places around it (its map scans, nearby searches). Free. */
  localKnown: async (...args: Parameters<typeof import("@/lib/local/gaps/sources").knownFor>) => (await import("@/lib/local/gaps/sources")).knownFor(...args),
  /** Every review pull of a business with its data. Free. */
  localPulls: async (businessId: string) => (await import("@/lib/local/reviews/service")).pullsOf(businessId),
  /** The business's reply drafts, by `${cid}|${reviewId}`. Free. */
  localDrafts: async (businessId: string) => (await import("@/lib/local/reviews/drafts")).draftsOf(businessId),
  /** Which model writes reply drafts and how it's billed, or null with no AI set up (settings only). */
  localWriterInfo: async () => (await import("@/lib/local/reviews/writer")).writerInfo(),
  /** Drafts the owner's reply with the user's AI (one request, no tools, the Brand Voice when there is one). */
  localWriteReply: async (...args: Parameters<typeof import("@/lib/local/reviews/writer").writeReply>) => (await import("@/lib/local/reviews/writer")).writeReply(...args),
  /** Keeps a draft, as the draft route does. */
  localSaveDraft: async (...args: Parameters<typeof import("@/lib/local/reviews/drafts").saveDraft>) => (await import("@/lib/local/reviews/drafts")).saveDraft(...args),
  /** A paid order through the page's own route (no `approved`: the quote only, nothing sent). */
  localOrder,
  /** True inside unattended work (lib/ai/no-spend): nothing paid may run. */
  localSpendHeld: spendHeld,
};
