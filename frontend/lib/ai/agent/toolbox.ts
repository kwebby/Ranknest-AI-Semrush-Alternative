/**
 * The tools a run can call, behind one small interface: the real registry (lib/ai/tools/registry)
 * everywhere, a scripted set in tests.
 *
 * Tests need tools that block until cancelled, ask to spend, or emit artifacts on cue, and the
 * registry's list is fixed. The override lives on globalThis (route bundles each hold their own
 * copy of this module) and is refused in production, so a stray call can never swap the user's
 * tools in a normal start.
 *
 * Server-only.
 */

import { BRAIN_TOOL_NAMES, buildToolSpecs, getToolMeta, runTool } from "@/lib/ai/tools/registry";
import type { ToolArgs, ToolContext, ToolMeta, ToolResult, ToolSpec } from "@/lib/ai/tools/types";

export interface Toolbox {
  /** Function specs: all tools, or exactly `names`. */
  specs(names?: string[]): ToolSpec[];
  meta(name: string): ToolMeta | undefined;
  /** Never throws (runTool's contract): a failure comes back as a one-line summary. */
  run(name: string, args: ToolArgs, ctx: ToolContext): Promise<ToolResult>;
  /** The Brain tools — the chat's memory, offered whenever memory is on. */
  brainToolNames: readonly string[];
}

export const registryToolbox: Toolbox = {
  specs: (names) => buildToolSpecs(names),
  meta: getToolMeta,
  run: runTool,
  brainToolNames: BRAIN_TOOL_NAMES,
};

const KEY = Symbol.for("ranknest.ai.agent.testToolbox");
type Slot = { [KEY]?: Toolbox | null };

/** Replace the tools every run uses (tests only). `null` restores the registry. */
export function setToolboxForTests(toolbox: Toolbox | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setToolboxForTests is not available in production");
  (globalThis as Slot)[KEY] = toolbox;
}

export function activeToolbox(): Toolbox {
  if (process.env.NODE_ENV !== "production") {
    const fake = (globalThis as Slot)[KEY];
    if (fake) return fake;
  }
  return registryToolbox;
}
