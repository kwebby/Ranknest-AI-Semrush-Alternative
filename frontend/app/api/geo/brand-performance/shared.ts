import { NextResponse } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { usedCompetitors } from "@/components/brandperf/model";
import { NO_ROOM, brandPerfKey, type BrandPerfChoices } from "@/lib/geo/brandperf-jobs";
import { savedReports } from "@/lib/geo/brandperf-saved";
import { KEPT_MAX, waitingBySubject } from "@/lib/geo/brandperf-unsaved";
import type { BrandPerfReport } from "@/lib/geo/types";
import { siteOrNone } from "@/lib/gsc/requestSite";

/** What these routes share. Server-only, and everything here only reads. */

/**
 * The Brain a request is about, or the answer that refuses it. The page names its property ("" for
 * none), because the cookie can be wrong: it's set after the page's own requests start when another
 * property is picked, and another window can change it. A named one has to be the account's
 * (lib/gsc/requestSite). Without a name (an older page), it's the cookie's.
 */
export async function siteOf(property: unknown): Promise<{ scope: string; refused?: undefined } | { scope?: undefined; refused: NextResponse }> {
  if (property === undefined || property === null) return { scope: await activeScope() };
  const { property: site, refused } = await siteOrNone(property);
  return refused ? { refused } : { scope: brainScopeOf(site ?? "") };
}

/** A report that opens for free, with the competitors it was asked for (null: not known). */
export interface FreeReport {
  /** Its History id, or null when it isn't saved yet. */
  id: string | null;
  savedAt: string;
  report: BrandPerfReport;
  competitors: string[] | null;
  /** Not saved yet: the job it's kept under, so it can be saved. */
  unsaved?: { id: string; onDisk: boolean };
}

/**
 * What Analyze opens for free: this Brain's newest report of the same site, brand and market, whichever
 * competitors it used. It can be one that isn't saved yet. It's never another Brain's. It throws
 * SavedUnavailable or KeptUnavailable when it can't tell, which never means there's none.
 */
export async function freeReport(choices: BrandPerfChoices, scope: string): Promise<FreeReport | null> {
  const subject = brandPerfKey(choices.domain, choices.brand, choices.locationName, choices.languageCode);
  const waiting = waitingBySubject(subject, scope);
  const [saved] = await savedReports(subject, scope);
  if (waiting && (!saved || Date.parse(saved.savedAt) < waiting.kept.finishedAt)) {
    const { id, report, finishedAt, choices: asked } = waiting.kept;
    return { id: null, savedAt: new Date(finishedAt).toISOString(), report, competitors: asked.competitors, unsaved: { id, onDisk: waiting.onDisk } };
  }
  return saved ? { id: saved.id, savedAt: saved.savedAt, report: saved.report, competitors: usedCompetitors(saved.meta) } : null;
}

const refuse = (status: number, error: string, message: string) => NextResponse.json({ error, message }, { status, headers: { "Cache-Control": "no-store" } });

/** The answer when nothing can be started, because it isn't clear what's already been paid for or there's no room. */
export function refusal(err: unknown): NextResponse {
  console.error("[brandperf] nothing was started:", String((err as Error)?.cause ?? err).slice(0, 200));
  return (err as Error)?.message === NO_ROOM
    ? refuse(409, NO_ROOM, `Reports you’ve paid for are waiting to be saved, and there’s only room for ${KEPT_MAX}. Nothing was started or charged. Save them first.`)
    : refuse(503, "saved_unavailable", "RanknestAI couldn’t check the reports you already have, so nothing was started or charged. Please try again.");
}
