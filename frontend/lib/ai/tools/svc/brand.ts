/**
 * The app services the "brand" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process: /api/brand/update (updateBrain +
 * recordBrandVoice), /api/brand/formats (getFormats, saveFormats), /api/brand/lint (lintText
 * against effectiveBannedWords or the built-in list) and /api/brand/build (startBrandBuild, polled
 * with getBrandJob). Reading the profile is services().getBrain, which the carousel and thumbnail
 * brand pickers already use.
 *
 * Server-only.
 */

import { recordBrandVoice } from "@/lib/brain/activity";
import { effectiveBannedWords } from "@/lib/brand/banned-words";
import { findRunningBrandJob, getBrandJob, startBrandBuild } from "@/lib/brand/jobs";
import { lintText, ROBOTIC_WORDS } from "@/lib/brand/lint";
import { getFormats, saveFormats, updateBrain } from "@/lib/brand/store";
import { getFlowBySeq } from "@/lib/flow/store";

export const BRAND_SERVICES = {
  updateBrain,
  recordBrandVoice,
  getFormats,
  saveFormats,
  lintText,
  effectiveBannedWords,
  /** The built-in robotic-word list /api/brand/lint uses when a brand has no list of its own. */
  roboticWords: (): string[] => ROBOTIC_WORDS,
  startBrandBuild,
  getBrandJob,
  findRunningBrandJob,
  /** An AI Flow canvas by its #number, for brand_lint (the caller checks it is this property's). */
  lintFlowBySeq: getFlowBySeq,
};
