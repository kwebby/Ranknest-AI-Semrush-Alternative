/**
 * Local AI visibility for one business.
 *
 * GET ?business=<id>[&run=<runId>][&nudge=1]: free. Suggested prompts, the places answers are matched
 * against, each engine's price, the earlier checks, one check with its answers (the asked one, else the
 * newest), and each question's history across the last finished checks. It also picks up collecting for checks a restart cut off (free), and `nudge` collects a
 * running check now instead of at its next round.
 *
 * POST { business, prompts: string[], engines: string[], mode: "standard" | "live", approved? }: the paid
 * check. Without `approved` it answers { quote } and sends nothing. Then: approval, balance, one run per
 * identical order, the run (with every task's tag) written before anything is sent, and the questions asked
 * kept on the business (`prompts`: always tracked). It answers
 * { runId } at once; the page follows GET /api/local/runs/<runId>. While another AI check of this business
 * is running it answers 409 and buys nothing.
 */
import { NextResponse } from "next/server";
import { GOOGLE_AI_MODE_PRICE, LLM_SCRAPER_PRICE, llmAnswerRange } from "@/lib/dataforseo/prices";
import { knownBusinesses } from "@/lib/local/ai/analyse";
import { mergeTracked, questionHistory } from "@/lib/local/ai/history";
import { ignoreWords } from "@/lib/local/ai/match";
import { aiQuote, modelsFor } from "@/lib/local/ai/engines";
import { cleanPrompts, suggestPrompts } from "@/lib/local/ai/prompts";
import { nudge, resumeStale, startAi } from "@/lib/local/ai/runner";
import { AI_ENGINES, ANSWER_ENGINES, isEngine, type AiEngine, type AiMode, type AiRunData } from "@/lib/local/ai/types";
import { countryOf, knownFor } from "@/lib/local/gaps/sources";
import { bodyOf, checkApproval, checkBalance } from "@/lib/local/paid";
import { getBusiness, getRun, listRuns, updateBusiness } from "@/lib/local/store";
import type { LocalBusiness, LocalRunSummary } from "@/lib/local/types";

export const runtime = "nodejs";

/** How many finished checks the question history reads. */
const HISTORY_CHECKS = 6;
export const dynamic = "force-dynamic";

function pick(runs: LocalRunSummary[]): LocalRunSummary | undefined {
  return runs.find((r) => r.status === "running") ?? runs.find((r) => r.status === "done") ?? runs[0];
}

/** Where the engines are asked from. */
const whereOf = (b: LocalBusiness): AiRunData["where"] => ({
  country: countryOf(b.locationName),
  countryCode: b.countryCode ? b.countryCode.toUpperCase() : null,
  coordinate: b.lat !== null && b.lng !== null ? `${b.lat.toFixed(6)},${b.lng.toFixed(6)},12z` : null,
  city: b.city,
  language: "en",
});

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const business = await getBusiness(params.get("business") ?? "");
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // Picking cut-off checks back up is free and best-effort: a failure there never breaks the page.
  await resumeStale(getBusiness).catch(() => undefined);
  const runs = await listRuns(business.id);
  const checks = runs.filter((r) => r.kind === "ai");
  const asked = params.get("run");
  const chosen = asked ? checks.find((r) => r.id === asked) : pick(checks);
  if (chosen && params.get("nudge") === "1") nudge(chosen.id);
  const run = chosen ? await getRun<AiRunData>(chosen.id) : null;
  const known = await knownFor(business, runs);
  const places = knownBusinesses(known.places, business.cid);
  // Each question across the last few finished checks (free: read from the saved answers).
  const past: { id: string; createdAt: string; data: AiRunData }[] = [];
  for (const r of checks.filter((c) => c.status === "done").slice(0, HISTORY_CHECKS)) {
    const full = r.id === run?.id ? run : await getRun<AiRunData>(r.id);
    if (full) past.push({ id: full.id, createdAt: full.createdAt, data: full.data });
  }
  const history = questionHistory(past, { known: places, you: { name: business.name, domain: business.domain }, ignore: ignoreWords(business), tracked: business.prompts, max: HISTORY_CHECKS });
  // Prices per answer, for the engine choices. Perplexity and Claude: the cheapest family's range (the model is picked when quoting).
  const prices = Object.fromEntries(
    AI_ENGINES.map((e) => {
      if (e === "chatgpt" || e === "gemini") return [e, { standard: LLM_SCRAPER_PRICE.standard, live: LLM_SCRAPER_PRICE.live, estimate: false }];
      if (e === "ai_mode") return [e, { standard: GOOGLE_AI_MODE_PRICE.standard, live: GOOGLE_AI_MODE_PRICE.live, estimate: false }];
      const r = llmAnswerRange(e);
      return [e, { standard: r.high, live: r.high, low: r.low, estimate: true }];
    }),
  );
  return NextResponse.json({
    suggestions: suggestPrompts(business),
    known: places,
    history,
    scans: known.grids.length,
    prices,
    runs: checks,
    run,
    where: whereOf(business),
  });
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = await getBusiness(typeof body.business === "string" ? body.business : "");
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const prompts = cleanPrompts(body.prompts);
  if (!prompts.length) return NextResponse.json({ error: "prompts", message: "Add at least one prompt." }, { status: 400 });
  const engines = AI_ENGINES.filter((e) => Array.isArray(body.engines) && body.engines.some((x) => isEngine(x) && x === e));
  if (!engines.length) return NextResponse.json({ error: "engines", message: "Pick at least one AI engine." }, { status: 400 });
  const mode: AiMode = body.mode === "live" ? "live" : "standard";

  // The model Perplexity and Claude answer with is chosen before quoting, so the price is that model's.
  const models = await modelsFor(engines);
  const missing = engines.filter((e): e is AiEngine => (ANSWER_ENGINES as readonly string[]).includes(e) && !models[e]);
  if (missing.length) return NextResponse.json({ error: "models", message: "Couldn't find a model that searches the web for Perplexity or Claude. Leave them out and try again." }, { status: 502 });
  const quote = aiQuote(prompts.length, engines, mode, models);
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  // Checks a restart cut off get their worker back first, so a check that's still collecting counts as running.
  await resumeStale(getBusiness).catch(() => undefined);
  const { runId, joined, busy } = await startAi({ business, prompts, engines, mode, where: whereOf(business), models });
  if (busy) return NextResponse.json({ error: "running", runId: busy, message: "An AI check for this business is still running. Wait for its answers to come back, then ask again. Nothing was bought." }, { status: 409 });
  if (!runId) return NextResponse.json({ error: "db", message: "Couldn't start it: the database isn't ready. Nothing was bought." }, { status: 503 });
  // Always tracked: every question asked is kept on the business, so the next check can ask them all again.
  if (!joined) await updateBusiness(business.id, { prompts: mergeTracked(prompts, business.prompts) }).catch(() => null);
  return NextResponse.json({ runId, joined, quote });
}
