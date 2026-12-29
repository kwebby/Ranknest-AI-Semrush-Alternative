/**
 * "Already checked" and the next batch: checked keywords are marked and skipped, and a run takes
 * the next ones. Server-only (the language lists come from ./platforms).
 *
 * A keyword is checked on a platform once a RESULT for it was saved there (aivis_keywords.checked_on,
 * written by ./findings from the check rows — never when a check is merely sent, and kept after
 * pruneOldChecks drops the rows). A keyword is DONE for a run choice when every chosen platform that
 * answers its language has a result: a platform that cannot answer it would only skip it again (never
 * charged), so it must not keep the keyword "to do" forever and drag it into every next batch.
 *
 * The run plan (runner.ts planRun), both priced options (service.ts estimate) and the Keywords table's
 * "Unchecked only / Checked only" filter all draw from these functions, so the count on the card is
 * the count that is sent.
 */

import { keywordLanguage, languageSupported } from "./platforms";
import type { VisKeyword, VisPlatform } from "./types";

/** Whether `platform` answers `keyword` in the run's market (its script, else the market's language). */
export type Answers = (keyword: VisKeyword, platform: VisPlatform) => boolean;

/** Every platform answers every keyword: what a run assumes when no language list is known. */
export const ANSWERS_ALL: Answers = () => true;

/**
 * The language rule planRun applies, as a predicate: a platform whose list lacks the market's language
 * answers nothing; otherwise it answers a keyword in a supported script. `languages` is the same
 * lookup planRun uses (null = unknown, nothing skipped).
 */
export async function answersFor(
  platforms: readonly VisPlatform[],
  languageCode: string,
  languages: (p: VisPlatform) => Promise<Set<string> | null>,
): Promise<Answers> {
  const lists = new Map<VisPlatform, Set<string> | null>();
  for (const p of platforms) lists.set(p, await languages(p).catch(() => null));
  return answersFrom(lists, languageCode);
}

/** The predicate from lists already fetched (planRun fetches them once for both uses). */
export function answersFrom(lists: Map<VisPlatform, Set<string> | null>, languageCode: string): Answers {
  const marketOk = new Map([...lists].map(([p, l]) => [p, languageSupported(languageCode, l)] as const));
  return (k, p) => {
    const list = lists.get(p) ?? null;
    return (marketOk.get(p) ?? true) && languageSupported(keywordLanguage(k.lang, languageCode), list);
  };
}

/** The platforms a keyword has a saved result on, oldest-checked last. */
export function checkedPlatforms(k: Pick<VisKeyword, "checkedOn">): VisPlatform[] {
  const on = k.checkedOn ?? {};
  return (Object.keys(on) as VisPlatform[]).filter((p) => !!on[p]).sort((a, b) => String(on[b]).localeCompare(String(on[a])));
}

/**
 * Still to do for this run choice: some chosen platform that answers the keyword has no saved result
 * for it. A keyword no chosen platform answers is not "to do" (there is nothing to send).
 */
export function needsCheck(k: VisKeyword, platforms: readonly VisPlatform[], answers: Answers = ANSWERS_ALL): boolean {
  return platforms.some((p) => answers(k, p) && !k.checkedOn?.[p]);
}

/** Done for this run choice: answered somewhere among the chosen platforms, and checked on each of those. */
export function isDone(k: VisKeyword, platforms: readonly VisPlatform[], answers: Answers = ANSWERS_ALL): boolean {
  return platforms.some((p) => answers(k, p)) && !needsCheck(k, platforms, answers);
}

/**
 * The keywords a run may draw from. By default the ones still to do; `recheck` (the user's "Re-check
 * keywords already checked") and the "impressions changed" re-check draw from every keyword, as before.
 */
export function batchPool(
  keywords: VisKeyword[],
  platforms: readonly VisPlatform[],
  answers: Answers,
  opts: { recheck?: boolean; kind?: "all" | "changed" },
): VisKeyword[] {
  if (opts.recheck || opts.kind === "changed") return keywords;
  return keywords.filter((k) => needsCheck(k, platforms, answers));
}

/** "120 checked · 380 to go" over the given (already filtered) keywords for the chosen platforms. */
export function batchProgress(
  keywords: VisKeyword[],
  platforms: readonly VisPlatform[],
  answers: Answers = ANSWERS_ALL,
): { checked: number; toGo: number; unanswered: number } {
  let checked = 0;
  let toGo = 0;
  let unanswered = 0;
  for (const k of keywords) {
    if (needsCheck(k, platforms, answers)) toGo++;
    else if (platforms.some((p) => answers(k, p))) checked++;
    else unanswered++;
  }
  return { checked, toGo, unanswered };
}
