/**
 * Server-side shapes of a run that never leave the server (the public contract is ./protocol.ts).
 *
 * Server-only (types only).
 */

import type { ChatReference, ChatRole } from "@/lib/ai/chat";
import type { ToolGroup, ToolSummary } from "@/lib/ai/tools/types";
import type { RunSurface } from "./protocol";
import type { ChatAttachment } from "@/lib/ai/attachments/types";
import type { PageContext } from "@/lib/ai/attachments/pageContext";
import type { ResumeContext } from "./resume";

/**
 * What a run knows that its public events do not carry: full tool summaries (the transcript keeps
 * only the headline), the arguments of each call, and raw reasoning. The legacy /api/ai/chat
 * wrapper rebuilds the 0.4 event stream from these, and the saved message keeps `toolRuns` from
 * them — the Brain's chat extractor counts tool runs to decide whether an answer paraphrases
 * third-party content.
 */
export type RunTap =
  | {
      kind: "tool_start";
      id: string;
      name: string;
      label: string;
      group: ToolGroup | string;
      icon: string;
      args: Record<string, unknown>;
    }
  | { kind: "tool_result"; id: string; summary: ToolSummary; navHref?: string }
  | { kind: "reasoning"; delta: string };

/** Where a turn's property, Brain and knowledge base come from — resolved once, before the run. */
export interface RunContext {
  /** The Search Console site the tools query, or null. */
  siteUrl: string | null;
  /** Display name for the prompt and the saved conversation. */
  propertyLabel: string | null;
  /** The Brain this turn reads and records into ("" = General). Never from model arguments. */
  scope: string;
  /** An X Master chat: its profile is the subject, no website, no Brand Voice. */
  xChat: boolean;
  /** The knowledge-base namespace when it is not the site's own (`x:@handle`). */
  kbNamespace: string | null;
}

/** One turn for the loop (lib/ai/agent/loop.ts runAgent). */
export interface AgentInput {
  runId: string | null;
  conversationId: string;
  surface: RunSurface;
  /** Earlier turns, oldest first, role + content (already within the history budget). */
  history: { role: ChatRole; content: string }[];
  /** One line per earlier tool step / deliverable (prompt.ts earlierStepsMemory), or "". */
  earlierSteps: string;
  /** The user's new message. */
  message: string;
  references: ChatReference[];
  /** Files on this message, checked against this conversation's upload folder (./runs.ts). */
  attachments?: ChatAttachment[];
  /** The page the user included, cleaned (lib/ai/attachments/pageContext.ts). */
  pageContext?: PageContext | null;
  /** A model id for the active source (the picker), or undefined for the Settings default. */
  model?: string;
  systemPrompt?: string;
  ctx: RunContext;
  useMemory: boolean;
  useKb: boolean;
  webSearch: boolean;
  reasoning: boolean;
  /** Autonomous mode: more tool rounds, URL prefetch, the agent block. */
  agent: boolean;
  /** No tools at all this turn (a conversational turn, or tools: "plain"). */
  noTools: boolean;
  /** Tools the user named (@-mentions and an explicit tools list). */
  toolNames: string[];
  /** True when an earlier turn of this conversation already said the engine note. */
  engineNoteShown: boolean;
  /**
   * This turn continues a reply the app closing cut off ("Continue where it stopped"): what it
   * did and what is left, read from the saved turn by the server (./resume.ts).
   */
  resume?: ResumeContext;
}
