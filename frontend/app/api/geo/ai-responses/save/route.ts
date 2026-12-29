import { type NextRequest, NextResponse } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { isSampleAnswer, providerMeta, type AiBundle } from "@/lib/geo/ai-responses";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { pruneToolHistory } from "@/lib/history/store";
import { saveOrKeep } from "../kept";

/** Runs kept per prompt: answers change between runs, but a prompt asked daily must not grow without end. */
const KEEP_RUNS = 10;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SaveBody = {
  bundle?: AiBundle;
  /** The property selected when the question was asked. */
  property?: unknown;
};

/**
 * POST /api/geo/ai-responses/save → { id }.
 * Explicitly `dedupe: false` — the same prompt asked twice is two runs worth keeping,
 * since the assistants' answers change between them.
 *
 * Sample answers are never saved, whatever the page sends: History and the Brain have no label for
 * them, so they would look real. A run with only samples is refused, and one with any sample loses
 * its comparison, which is a sample too.
 *
 * `property` is the site it's saved for, and the only one whose older runs of this prompt it may remove.
 * It has to be the account's (lib/gsc/requestSite). Without it, the property selected in the app.
 *
 * These answers are paid for. If they can't be saved, they're kept (../kept) and the answer is
 * `{ unsaved: { id, onDisk } }`, so they can be saved again for free (../unsaved). `unsaved: null`: they
 * couldn't be kept either.
 */
export async function POST(req: NextRequest) {
  let body: SaveBody = {};
  try {
    body = (await req.json()) as SaveBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const sent = body.bundle;
  if (!sent?.prompt || !Array.isArray(sent.answers) || sent.answers.length === 0)
    return NextResponse.json({ error: "empty_bundle" }, { status: 400 });

  const answers = sent.answers.filter((answer) => !isSampleAnswer(answer));
  if (answers.length === 0) return NextResponse.json({ error: "sample_answers" }, { status: 400 });
  const bundle: AiBundle = answers.length === sent.answers.length ? sent : { ...sent, answers, analysis: null };

  // One site's Brain, fixed before anything is written: saving one client's run never removes another's.
  let scope: string;
  if (body.property === undefined) scope = await activeScope().catch(() => "");
  else {
    const { property, refused } = await siteOrNone(body.property);
    if (refused) return refused;
    scope = brainScopeOf(property ?? "");
  }

  const labels = bundle.answers.map((answer) => providerMeta(answer.provider).label);
  try {
    const saved = await saveOrKeep("airesponses", scope, bundle.prompt, {
      tool: "airesponses",
      query: bundle.prompt.slice(0, 300),
      title: bundle.prompt.slice(0, 120),
      subtitle: `${bundle.answers.length} model${bundle.answers.length === 1 ? "" : "s"} · ${labels.join(", ")}`,
      data: { bundle },
      dedupe: false,
      scope,
    });
    if ("unsaved" in saved) return NextResponse.json({ error: "save_failed", unsaved: saved.unsaved });
    await pruneToolHistory("airesponses", bundle.prompt.slice(0, 300), KEEP_RUNS, scope).catch(() => {});
    return NextResponse.json({ id: saved.id });
  } catch (err) {
    return NextResponse.json({ error: "save_failed", message: (err as Error).message }, { status: 500 });
  }
}
