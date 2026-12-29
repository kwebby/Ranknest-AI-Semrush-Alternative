/**
 * Does live X data really work?
 *
 * GET /api/x/provider-status           what the last check found, for free
 * GET /api/x/provider-status?again=1   checks now, with one small paid look-up
 *
 * The first step of a new profile offers this, because every later step that reads X needs a working key:
 * a wrong one is caught here, not as "no posts found" while indexing. `/api/x/provider` is the other free
 * question, whether a provider is set up at all.
 */

import { NextResponse } from "next/server";
import { envValue } from "@/lib/env-file";
import { X_DATA_GUIDE, xDataState, XOutOfCreditError, type XProfileRead } from "@/lib/x/data-provider";
import { hashOf, sharedAnswer, sharedCheck } from "@/lib/x/paid";

export const dynamic = "force-dynamic";

/** For this long, a check that worked still counts. */
const KEEP_MS = 10 * 60_000;

export async function GET(req: Request) {
  const { provider, why } = await xDataState();
  if (!provider) return NextResponse.json({ configured: false, working: false, state: "off", message: why, guide: X_DATA_GUIDE });

  const about = { configured: true, label: provider.label, site: provider.site };
  try {
    const key = `x key ${hashOf([provider.id, ...(await Promise.all(provider.envKeys.map(envValue)))])}`;
    const probe = new URL(req.url).searchParams.has("again")
      // X's own account, which is always there. Two windows asking at once share one look-up.
      ? await sharedCheck(key, KEEP_MS, () => provider.getUser("x"), (read) => !!read.user, true)
      : await sharedAnswer<XProfileRead>(key, KEEP_MS);
    if (!probe) return NextResponse.json({ ...about, working: false, state: "unchecked", message: "It's set up, but hasn't been checked." });
    return NextResponse.json({
      ...about,
      working: !!probe.user,
      state: probe.user ? "ok" : "unexpected",
      message: probe.user ? "Connected." : `It answered, but not with the profile it was asked for. ${probe.why}`,
    });
  } catch (err) {
    return NextResponse.json({
      ...about,
      working: false,
      state: err instanceof XOutOfCreditError ? "out_of_credit" : "error",
      message: (err as Error).message.slice(0, 200),
    });
  }
}
