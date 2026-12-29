/**
 * POST /api/keywords/research — expand a seed keyword against one of the four
 * sources (ai / google / bing / amazon) and save the report to history.
 *
 * Every lookup is paid (DataForSEO, and for the ai source one call to the user's AI model), so it
 * runs only after the user approves its price:
 *  - `quote: true` says what it costs, and spends nothing. Its `card` is the approval for this seed,
 *    source, market and site (and for the ai source, this AI model), which the page sends back on yes.
 *  - The lookup itself needs that `card`, and uses it up: every lookup is asked for.
 *  - A saved run of the same lookup for the same site from the last 7 days (as AI chat reuses one)
 *    answers instead, free, with `saved` (when it was made). Nothing is asked or spent. `fresh: true`
 *    passes it over ("Run again"), and is asked for like any other.
 *  - If the saved runs can't be read, nothing is paid: a failed lookup isn't "none saved".
 * Without a DataForSEO login every source is sample data: free, so nothing is asked.
 * A request for the same lookup while it runs joins it (`joined: true`), and nothing more is spent.
 *
 * `property` (optional) is whose Brand Voice goes to the model (the ai source), and whose Brain the run
 * is filed in. It has to be the account's (lib/gsc/requestSite), which is checked before anything is
 * spent. With none, there's no brand, and the run is filed under the property selected in the app.
 */

import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { spendHeld } from "@/lib/ai/no-spend";
import { activeConfig } from "@/lib/ai/provider";
import { brandMeta, brandUsed, canReuse } from "@/lib/brand/used";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { aiCallsText } from "@/lib/geo/fanout/answers";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { findHistoryRun, historyDb, saveHistory } from "@/lib/history/store";
import { aiLabel } from "@/lib/internal-links/readiness";
import { EXPAND_SIZE, keywordPrice } from "@/lib/keywords/price";
import { researchKeywords } from "@/lib/keywords/research";
import type { KeywordReport, KeywordSource } from "@/lib/keywords/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SOURCES: KeywordSource[] = ["ai", "google", "bing", "amazon"];
/** How old a saved run may be and still answer (lib/ai/tools/saved, FRESH_DAYS.keyword). */
const FRESH_MS = 7 * 86_400_000;
/** How long a price shown stays approvable, and how many can wait at once. */
const CARD_MS = 30 * 60_000;
const CARDS_MAX = 500;

interface Lookup {
  seed: string;
  source: KeywordSource;
  locationName: string;
  languageCode: string;
  property: string | null;
}
interface Card {
  key: string;
  model: string;
  until: number;
}
// On globalThis: a module evaluated again must not forget a running lookup.
const g = globalThis as typeof globalThis & { __rnKeywordResearch?: { cards: Map<string, Card>; running: Map<string, Promise<KeywordReport>> } };
const state = (g.__rnKeywordResearch ??= { cards: new Map(), running: new Map() });

const keyOf = (l: Lookup): string => JSON.stringify([l.property ?? "", l.seed, l.source, l.locationName, l.languageCode]);

function issueCard(key: string, model: string): string {
  const now = Date.now();
  for (const [id, old] of state.cards) if (old.until <= now) state.cards.delete(id);
  while (state.cards.size >= CARDS_MAX) state.cards.delete(state.cards.keys().next().value as string);
  const id = randomUUID();
  state.cards.set(id, { key, model, until: now + CARD_MS });
  return id;
}

/** The same lookup saved for the same site lately, or null. Throws when the saved runs can't be read. */
async function savedRun(l: Lookup): Promise<{ data: KeywordReport; at: string } | null> {
  if (!l.property) return null;
  if (!(await historyDb())) throw new Error("history_unknown");
  const row = await findHistoryRun("keyword", l.seed, { scope: l.property, engine: l.source, location: l.locationName, language: l.languageCode });
  if (!row) return null;
  const data = row.data as KeywordReport | null;
  const at = Date.parse(row.createdAt);
  const fresh = Number.isFinite(at) && Date.now() - at <= FRESH_MS;
  const readable = !!data && typeof data === "object" && Array.isArray(data.rows) && !data.demo;
  // The ai source's keywords were suggested in a Brand Voice: only one this site may use is reused.
  const sameBrand = l.source !== "ai" || canReuse(brandUsed(row.meta), l.property);
  return fresh && readable && sameBrand ? { data: data as KeywordReport, at: row.createdAt } : null;
}

async function research(l: Lookup, limit: number | undefined): Promise<KeywordReport> {
  const report = await researchKeywords({
    seed: l.seed,
    source: l.source,
    locationName: l.locationName,
    languageCode: l.languageCode,
    limit,
    brandSite: l.property,
  });
  try {
    await saveHistory({
      tool: "keyword",
      query: report.seed,
      engine: report.source,
      location: report.locationName,
      language: report.languageCode,
      title: report.seed,
      subtitle: `${report.totals.count} keywords · ${report.source}`,
      data: report,
      scope: l.property ?? undefined,
      ...(report.source === "ai" ? { meta: brandMeta(l.property) } : {}),
    });
  } catch {
    // History is a convenience; never fail a finished report over it.
  }
  return report;
}

async function answer(job: Promise<KeywordReport>, joined: boolean): Promise<NextResponse> {
  try {
    return NextResponse.json({ ...(await job), ...(joined ? { joined: true } : {}) });
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const seed = String(body.seed ?? "").trim();
  if (!seed) return NextResponse.json({ error: "empty_seed" }, { status: 400 });

  const { property, refused } = await siteOrNone(body.property);
  if (refused) return refused;

  const lookup: Lookup = {
    seed,
    source: SOURCES.includes(body.source as KeywordSource) ? (body.source as KeywordSource) : "ai",
    // The same defaults as researchKeywords, so a lookup is the same whichever way it's named.
    locationName: String(body.locationName ?? "").trim() || "United States",
    languageCode: String(body.languageCode ?? "").trim() || "en",
    property,
  };
  const limit = typeof body.limit === "number" ? body.limit : undefined;

  // Whether this is paid, and on which AI model. Not knowing never means "free".
  let dfs: boolean;
  let cfg: Awaited<ReturnType<typeof activeConfig>> = null;
  try {
    [dfs, cfg] = await Promise.all([hasDataForSeoCredentials(), lookup.source === "ai" ? activeConfig() : Promise.resolve(null)]);
  } catch {
    return NextResponse.json({ error: "spend_unknown", message: "Couldn't tell what this lookup would cost, so nothing was spent. Try again." }, { status: 503 });
  }
  // Sample data: nothing to pay for, so nothing to ask.
  if (!dfs) return answer(research(lookup, limit), false);

  if (body.fresh !== true) {
    try {
      const saved = await savedRun(lookup);
      if (saved) return NextResponse.json({ ...saved.data, saved: { at: saved.at } });
    } catch {
      return NextResponse.json({ error: "history_unknown", message: "Couldn't check your saved results, so nothing was spent. Try again." }, { status: 503 });
    }
  }

  const ai = { ready: !!cfg, label: aiLabel(cfg), plan: cfg?.kind === "plan" };
  const key = keyOf(lookup);
  if (body.quote === true) {
    const price = keywordPrice(lookup.source);
    const running = state.running.has(key);
    const aiLine = !price.aiCall
      ? []
      : [ai.ready ? `Your AI model suggests the keywords: ${aiCallsText(1, ai, EXPAND_SIZE)}.` : "No AI model is set up, so only the seed itself is priced."];
    return NextResponse.json({
      quote: { site: property, running, high: price.high, lines: [...price.lines, ...aiLine], ...(running ? {} : { card: issueCard(key, ai.label) }) },
    });
  }

  // From here to the start, nothing is awaited: two requests for one lookup start one.
  const running = state.running.get(key);
  if (running) return answer(running, true);
  const card = typeof body.card === "string" ? state.cards.get(body.card) : undefined;
  if (!card || card.until <= Date.now() || card.key !== key || card.model !== ai.label) {
    return NextResponse.json(
      { error: "approval_required", message: "This lookup is paid, so its price has to be approved first. Nothing was spent." },
      { status: 409 },
    );
  }
  if (spendHeld()) return NextResponse.json({ error: "held", message: "Nothing paid runs unattended. Nothing was spent." }, { status: 409 });
  state.cards.delete(body.card as string);
  const job = research(lookup, limit);
  state.running.set(key, job);
  void job.then(
    () => state.running.delete(key),
    () => state.running.delete(key),
  );
  return answer(job, false);
}
