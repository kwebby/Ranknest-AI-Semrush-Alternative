/**
 * POST /api/gsc/indexation/recommend → crawl one URL and diagnose why it isn't
 * indexed, returning the updated report plus the single updated page.
 *
 * Body: { url, property }, and one of:
 *  - `quote: true`: what the diagnosis costs, and nothing else. Free: nothing is crawled or asked.
 *    With an AI model set up, the answer has `card`, an approval for this page, this site and this
 *    model, which the page sends back when the user says yes.
 *  - `card`: that approval. The diagnosis is one completion of the user's AI model, so it never
 *    runs without one: opening a page must never spend. A card is used once, so every diagnosis is
 *    asked for. With no AI model the built-in rules answer, which costs nothing and needs no card.
 * A request for a page whose diagnosis is already running joins it (`joined: true`), so nothing
 * more is spent. Costs no Search Console quota either way.
 *
 * AI chat's indexation_diagnose asks the user itself (lib/ai/tools/insight) and calls
 * recommendUrl directly, not through here.
 */

import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { spendHeld } from "@/lib/ai/no-spend";
import { activeConfig } from "@/lib/ai/provider";
import { recordRecommendation } from "@/lib/brain/activity";
import { aiCallsText } from "@/lib/geo/fanout/answers";
import { recommendUrl } from "@/lib/gsc/indexation-service";
import { siteToChange } from "@/lib/gsc/requestSite";
import { gscErrorResponse } from "@/lib/gsc/errors";
import type { IndexationPage, IndexationReport } from "@/lib/gsc/types";
import { aiLabel } from "@/lib/internal-links/readiness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The diagnosis's size, as lib/gsc/indexation-ai asks for it: at most 4,000 tokens written, about 1,000 sent. */
const SIZE = { tokens: 5_000, out: 4_000 };
/** How long a price shown stays approvable, and how many can wait at once. */
const CARD_MS = 30 * 60_000;
const CARDS_MAX = 500;

type Diagnosis = { report: IndexationReport; page: IndexationPage };
interface Card {
  site: string;
  url: string;
  model: string;
  until: number;
}
// On globalThis, like lib/ai/no-spend: a module evaluated again must not forget a running diagnosis.
const g = globalThis as typeof globalThis & { __rnRecommend?: { cards: Map<string, Card>; running: Map<string, Promise<Diagnosis>> } };
const state = (g.__rnRecommend ??= { cards: new Map(), running: new Map() });

function issueCard(card: Omit<Card, "until">): string {
  const now = Date.now();
  for (const [id, old] of state.cards) if (old.until <= now) state.cards.delete(id);
  while (state.cards.size >= CARDS_MAX) state.cards.delete(state.cards.keys().next().value as string);
  const id = randomUUID();
  state.cards.set(id, { ...card, until: now + CARD_MS });
  return id;
}

async function answer(job: Promise<Diagnosis>, joined: boolean): Promise<NextResponse> {
  try {
    return NextResponse.json({ ...(await job), ...(joined ? { joined: true } : {}) });
  } catch (err) {
    return gscErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  let body: { property?: string; url?: string; quote?: unknown; card?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    /* handled by the no_url guard below */
  }

  if (!body?.url) return NextResponse.json({ error: "no_url" }, { status: 400 });
  const url = body.url;

  const { property: siteUrl, refused } = await siteToChange(body.property);
  if (refused) return refused;

  // A failed lookup never means "no AI model": that would skip the question.
  let cfg: Awaited<ReturnType<typeof activeConfig>>;
  try {
    cfg = await activeConfig();
  } catch {
    return NextResponse.json({ error: "ai_unknown", message: "Couldn't tell which AI model is set up, so nothing was spent. Try again." }, { status: 503 });
  }
  const ai = { ready: !!cfg, label: aiLabel(cfg), plan: cfg?.kind === "plan" };
  const key = `${siteUrl}\n${url}`;

  if (body.quote === true) {
    const running = state.running.has(key);
    return NextResponse.json({
      quote: {
        ai,
        running,
        price: ai.ready ? aiCallsText(1, ai, SIZE) : "Free: no AI model is set up, so the built-in rules answer.",
        ...(ai.ready && !running ? { card: issueCard({ site: siteUrl, url, model: ai.label }) } : {}),
      },
    });
  }

  // From here to the start, nothing is awaited: two requests for one page start one diagnosis.
  const running = state.running.get(key);
  if (running) return answer(running, true);
  if (ai.ready) {
    const card = typeof body.card === "string" ? state.cards.get(body.card) : undefined;
    if (!card || card.until <= Date.now() || card.site !== siteUrl || card.url !== url || card.model !== ai.label) {
      return NextResponse.json(
        { error: "approval_required", message: "This asks your AI model, so its price has to be approved first. Nothing was spent." },
        { status: 409 },
      );
    }
    if (spendHeld()) return NextResponse.json({ error: "held", message: "Nothing paid runs unattended. Nothing was spent." }, { status: 409 });
    state.cards.delete(body.card as string);
  }
  const job = recommendUrl(siteUrl, url);
  state.running.set(key, job);
  void job.then(
    (result) => {
      state.running.delete(key);
      try {
        recordRecommendation(siteUrl, url, result.page);
      } catch {
        // the Brain is best-effort
      }
    },
    () => state.running.delete(key),
  );
  return answer(job, false);
}
