import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { inlinksFor, type InlinkAnswer, type InlinkRequest } from "@/lib/internal-links/inlinks";
import { autolinkReadiness } from "@/lib/internal-links/readiness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/internal-links/inlinks { property, target, title?, hints?, run? } → InlinkAnswer
 *
 * The Internal Links page's "Link to a page": paragraphs on the site's other pages where a link TO
 * `target` (an orphan, typically) fits, and — with `run` — the words in each to link, picked by the
 * user's AI model (ONE call) and checked by the auto-linker's guard. Without `run` no model is asked (one
 * embedding at most): the page shows what a run would read, then asks before it runs. Suggestions only —
 * nothing on the site changes. Always a 200; an empty answer carries its `reason`, as it does for a
 * property that isn't the account's.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => ({}))) as Partial<InlinkRequest>;
  const requested = typeof body.property === "string" ? body.property : null;
  // inlinksFor would call every refused property "no_property", even when the sites couldn't be checked.
  const { property, reason, detail, ai, search } = await autolinkReadiness(requested);
  if (!property) {
    const refusal: InlinkAnswer = { target: null, sources: [], suggestions: [], ai, search, reason, ...(detail ? { detail } : {}) };
    return NextResponse.json(refusal);
  }
  return NextResponse.json(
    await inlinksFor({
      property,
      target: typeof body.target === "string" ? body.target : "",
      title: typeof body.title === "string" ? body.title : undefined,
      hints: Array.isArray(body.hints) ? body.hints : [],
      run: body.run === true,
      signal: req.signal,
    }),
  );
}
