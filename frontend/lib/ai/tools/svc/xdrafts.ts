/**
 * The app services the "xdrafts" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process: the drafts route (saveDraft +
 * recordXDraft), the ideas routes (listIdeas, setIdeaStatus + recordXIdea, generateIdeas) and the
 * stored posts the overview reads (listPosts).
 *
 * Nothing here publishes: X has no scheduling API and the app never posts. A draft's scheduledAt
 * is an intention on the week calendar.
 *
 * Server-only.
 */

import { recordXDraft, recordXIdea } from "@/lib/brain/x-activity";
import { generateIdeas, liveTrackers } from "@/lib/x/ideas";
import { getDraft, getIdea, getProfile, listDrafts, listIdeas, saveDraft, setDraftSlot, setIdeaStatus } from "@/lib/x/profiles";
import { getOwner, listPosts } from "@/lib/x/store";

export const XDRAFTS_SERVICES = {
  /** The X Master profile a chat is about (its kbNamespace "x:@handle"), or null. */
  getXProfile: getProfile,
  getXOwner: getOwner,
  listXDrafts: listDrafts,
  getXDraft: getDraft,
  /** Create (no id) or update (id + property) a draft, as POST /api/x/drafts does. */
  saveXDraft: saveDraft,
  /** Move a draft on the calendar (status + slot only), onto the version the caller read. */
  setXDraftSlot: setDraftSlot,
  recordXDraft,
  listXPosts: listPosts,
  listXIdeas: listIdeas,
  getXIdea: getIdea,
  setXIdeaStatus: setIdeaStatus,
  recordXIdea,
  /** POST /api/x/ideas/generate's generation (AI, plus X data for the live tracker posts). */
  generateXIdeas: generateIdeas,
  /** The enabled trackers a generation would read live posts from (each one paid call). None without a provider. */
  liveXTrackers: liveTrackers,
};
