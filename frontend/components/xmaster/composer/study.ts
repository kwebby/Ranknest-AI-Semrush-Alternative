/**
 * The part of the fitted model the composer's Score view shows: every measured feature, and the
 * marks between Poor, Weak, Average and Strong.
 *
 * SERVER ONLY. The composer's page.tsx calls it and passes on the result, so the browser gets this
 * small table on this page alone, never the whole model (see app/api/x/model). Client files may
 * import its types, but nothing else.
 */

import { X_MODEL } from "@/lib/x/score/model.data";
import type { XPopulation } from "@/lib/x/score/types";
import type { Cuts } from "../logic";

export interface StudyFeature {
  key: string;
  label: string;
  reach: number;
  saves: number | null;
  ciLow: number;
  ciHigh: number;
  savesP: number | null;
  n: number;
  tiersPositive: number;
  tiersTotal: number;
}

export type Study = Record<XPopulation, { features: StudyFeature[]; cuts: { reach: Cuts; saves: Cuts } | null }>;

export function studyTable(): Study {
  const part = (population: XPopulation): Study[XPopulation] => {
    const cuts = X_MODEL.calibration?.[population];
    return {
      features: (X_MODEL.populations[population]?.features ?? []).map((f) => ({
        key: f.key,
        label: f.label,
        reach: f.reachLift,
        saves: f.savesLift,
        ciLow: f.ciLow,
        ciHigh: f.ciHigh,
        savesP: f.savesP,
        n: f.n,
        tiersPositive: f.tiersPositive,
        tiersTotal: f.tiersTotal,
      })),
      cuts: cuts?.reach && cuts?.saves ? { reach: cuts.reach, saves: cuts.saves } : null,
    };
  };
  return { sub25k: part("sub25k"), analysis: part("analysis") };
}
