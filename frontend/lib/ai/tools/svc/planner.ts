/**
 * The app services the "planner" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process: the planner store the board's own
 * routes write through (app/api/planner, …/note, …/doc), the Brain's planner recorder, and AI
 * Flow's store for documents put on a date.
 *
 * Server-only.
 */

import { recordFlow, recordPlanner } from "@/lib/brain/activity";
import { createFlowWithNodes, deleteFlow, getFlow, getFlowBySeq } from "@/lib/flow/store";
import {
  addDocCard,
  addNotes,
  deletePlannerItems,
  getPlannerItem,
  itemsByDays,
  movePlannerItem,
  patchPlannerItem,
} from "@/lib/planner/store";
import { today } from "@/lib/planner/types";

export const PLANNER_SERVICES = {
  /** The user's local today (the server runs on their machine), at local midnight. */
  plannerToday: today,
  plannerAddNotes: addNotes,
  plannerAddDocCard: addDocCard,
  plannerItem: getPlannerItem,
  plannerItemsByDays: itemsByDays,
  plannerPatchItem: patchPlannerItem,
  plannerMoveItem: movePlannerItem,
  plannerDeleteItems: deletePlannerItems,
  /** The Brain hears about a changed page (settled and gated in the recorder, as after the board's saves). */
  plannerRecordPage: recordPlanner,
  // AI Flow, for a document put on a date (the same calls POST /api/planner/doc makes).
  plannerCreateFlow: createFlowWithNodes,
  plannerDeleteFlow: deleteFlow,
  plannerFlowById: getFlow,
  plannerFlowBySeq: getFlowBySeq,
  plannerRecordFlow: recordFlow,
};
