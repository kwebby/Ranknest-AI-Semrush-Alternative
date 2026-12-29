/**
 * The hand-offs to Query Fan-Out: when a check's answer is saved with fan-out queries (ChatGPT's
 * `fan_out_queries`), and when "Get every mention" stores a row with them, they go into fanout_queries
 * with the brand state of that answer. Only the property's own site counts — a competitor's answer says
 * nothing about the user's brand. Server-only; never throws into the run that called it.
 */

import { pg } from "@/lib/db/pg";
import type { CheckFacts, VisPlatform, VisRun } from "@/lib/geo/visibility/types";
import { brandOfFacts, type BrandState } from "./model";
import { engineOfPlatform, recordHits, type HitInput } from "./store";

type G = typeof globalThis & { __rnFanoutOwnSets?: Map<string, boolean> };
const ownCache = (): Map<string, boolean> => ((globalThis as G).__rnFanoutOwnSets ??= new Map());

export async function recordCheckFanout(run: Pick<VisRun, "id" | "scope" | "setId">, platform: VisPlatform, key: string, facts: CheckFacts): Promise<void> {
  try {
    const engine = engineOfPlatform(platform);
    if (!engine || !facts.f?.length) return;
    const client = await pg();
    if (!client) return;
    let own = ownCache().get(run.setId);
    if (own === undefined) {
      const { rows } = await client.query<{ own: boolean }>("SELECT own FROM aivis_sets WHERE id=$1", [run.setId]);
      own = !!rows[0]?.own;
      ownCache().set(run.setId, own);
      if (ownCache().size > 50) ownCache().delete(ownCache().keys().next().value as string);
    }
    if (!own) return;
    const { rows } = await client.query<{ keyword: string }>("SELECT keyword FROM aivis_keywords WHERE set_id=$1 AND key=$2", [run.setId, key]);
    const keyword = rows[0]?.keyword ?? key;
    const brand = brandOfFacts(facts);
    await recordHits(run.scope, facts.f.map((query) => ({ query, engine, keyword, brand })), run.id);
  } catch (err) {
    // The check itself is saved; losing its fan-out is not worth failing the run for.
    console.error("[fanout] could not record a check's fan-out:", (err as Error)?.message ?? err);
  }
}

/** One row of "Get every mention" (ChatGPT's: the docs give fan-out for no other platform): free extra data. */
export async function recordMentionFanout(scope: string, rows: { question: string; fanOut: string[]; brand: BrandState }[], src: string, at: Date): Promise<void> {
  const items: HitInput[] = rows.flatMap((r) => r.fanOut.map((query) => ({ query, engine: "chatgpt" as const, keyword: r.question, brand: r.brand })));
  if (!items.length) return;
  try {
    await recordHits(scope, items, src, at);
  } catch (err) {
    console.error("[fanout] could not record a mention's fan-out:", (err as Error)?.message ?? err);
  }
}
