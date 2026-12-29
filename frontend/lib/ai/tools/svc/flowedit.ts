/**
 * The app services the "flowedit" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process.
 *
 * What the flowedit tools also call and other families already spread (patchFlowNode,
 * createFlowWithNodes, recordFlow, runResearch, internalLinkTargets, runInternalLinks, the
 * "is it configured" checks, the docs family's flow lookups) is not repeated here.
 *
 * Server-only.
 */

import { runFactCheck } from "@/lib/flow/factcheck";
import { runFlowEdit, runRepurpose } from "@/lib/flow/generate";
import { exportFlowPdf } from "@/lib/flow/pdf";
import { scoreContent } from "@/lib/flow/score";
import { appendFlowNodes, getFlowNode } from "@/lib/flow/store";
import { registerLibraryFile } from "@/lib/library/store";

export const FLOWEDIT_SERVICES = {
  // one node of a canvas re-read before a change is saved (the planner's document card reads the same way)
  getFlowNode,
  // nodes added to a canvas in one statement (repurposed posts, a research node)
  appendFlowNodes,
  // the writers: an edit in the Brand Voice, a repurpose into one social format (the canvas's job)
  runFlowEdit,
  runRepurpose,
  // the canvas's fact-check (free web search only) and score badge
  runFactCheck,
  scoreContent,
  // exports: a file into the Library, and a PDF through lib/pdf/print.ts
  registerLibraryFile,
  exportFlowPdf,
};
