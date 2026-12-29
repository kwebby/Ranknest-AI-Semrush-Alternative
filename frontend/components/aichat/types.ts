/**
 * Wire types for the assistant chat: what a saved conversation looks like on disk, and (for
 * older saved replies) the tool-run shapes the /api/ai/chat stream wrote into them.
 *
 * Replies are written by the server's run (lib/ai/agent/protocol.ts), which adds the
 * RunMessageExtras fields to the assistant message. Old conversations still load: they have no
 * runId, and runState.viewFromMessage reads their toolRuns as transcript lines.
 */

import type { RunMessageExtras } from "@/lib/ai/agent/protocol";
import type { ChatAttachment } from "@/lib/ai/attachments/types";
import type { PageContext, PageContextSummary } from "@/lib/ai/attachments/pageContext";

export type ToolGroup = "seo" | "reports" | "geo" | "web" | "kb" | "brain" | "create" | "plan";

export interface ToolSummaryMetric {
  label: string;
  value: string;
  delta?: number | null;
}

export interface ToolSummaryTable {
  columns: string[];
  rows: (string | number)[][];
}

export interface ToolSummarySource {
  url: string;
  title: string;
}

export interface ToolSummary {
  headline?: string;
  metrics?: ToolSummaryMetric[];
  table?: ToolSummaryTable;
  sources?: ToolSummarySource[];
  link?: { href: string; label: string };
}

export interface ToolRun {
  id: string;
  name: string;
  label: string;
  group: ToolGroup;
  icon: string;
  args: Record<string, string | number | boolean | string[] | null | undefined>;
  status: "running" | "done" | "error";
  summary?: ToolSummary;
  navHref?: string;
  error?: string;
}

export interface Memory {
  id: string;
  kind: string;
  content: string;
}

/** A tool or a past conversation the user "@"-mentioned in the composer. */
export type Reference =
  | { type: "tool"; name: string; label: string }
  | { type: "conversation"; id: string; title: string };

export interface ChatMessage extends RunMessageExtras {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Older replies only — the raw reasoning is no longer shown. */
  reasoning?: string;
  reasoningMs?: number;
  /** Older replies only — read as transcript lines. */
  toolRuns?: ToolRun[];
  memories?: Memory[];
  references?: Reference[];
  /** A user's message: its files (the chips, also after a reload). */
  attachments?: ChatAttachment[];
  /** A user's message: the page it included, summarised. */
  pageContext?: PageContextSummary;
  model?: string;
  createdAt: string;
  /**
   * On screen only, never saved: the turn never reached the server (the start request failed).
   * The text says why; Try again sends the question again.
   */
  localError?: string;
  /**
   * On screen only, never saved: the id a new chat's files were uploaded to, kept on the local
   * question so Try again after a failed start sends them to the same place.
   */
  draftConversationId?: string;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  model?: string;
  property?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A row in the history rail (the full conversation is fetched on click). */
export interface ConversationSummary {
  /** The conversation's STABLE id (the history row's `query`) — the row id changes on every save. */
  id: string;
  title: string;
  subtitle?: string;
  createdAt: string;
  /** The Brain it is filed in; "" = General. */
  scope?: string;
}

export interface ChatModel {
  id: string;
  /**
   * The picker's label when the id alone would not say it — a plan's models ("Plan default
   * (GPT-5.6 Sol)", "Sonnet"). Key sources leave it unset and are shown by id, as before.
   */
  label?: string;
  reasoning?: boolean;
}

/** "kelmio.example's Brain", "the General Brain" — how the chat names whose memory it uses. */
export const brainName = (label: string): string =>
  !label ? "this property's Brain" : label === "General" ? "the General Brain" : `${label}'s Brain`;

/** The chat's memory: the selected property's Brain (see app/api/ai/chat/memory). */
export interface MemoryState {
  /** The local database is up — all the Brain needs. */
  configured: boolean;
  dbConfigured: boolean;
  /** An embeddings key adds semantic recall (and the KB); without one the Brain works by words. */
  embeddingsConfigured: boolean;
  /** How much this property's Brain holds. */
  count: number;
  /** Whose Brain it is: "kelmio.example", "General". */
  brainLabel: string;
  pending: number;
  postgres: boolean;
}

/** What a surface sends with a message (ChatRunProvider turns it into a StartRunBody). */
export interface SendOptions {
  /** Where it was asked from — labels the run; every surface shows the same events. */
  surface?: "chat" | "dock" | "dashboard";
  /** The active source ("openrouter", "openai", "chatgpt", "claude"), sent with the model. */
  provider?: string;
  model: string;
  property: string | null;
  propertyLabel: string | null;
  references: Reference[];
  systemPrompt: string;
  useMemory: boolean;
  webSearch: boolean;
  useKb: boolean;
  reasoning: boolean;
  /** Files uploaded to this chat (or to `draftConversationId` for a new one) — ids only reach the server's check. */
  attachments?: ChatAttachment[];
  /** "Include this page" — what the page exposes, sent as data. */
  pageContext?: PageContext | null;
  /**
   * The id a new chat's files were uploaded to (the composer mints it): the first message
   * starts the conversation under it, so the run finds the files.
   */
  draftConversationId?: string | null;
  /**
   * "Continue where it stopped" — the run id of the conversation's latest reply, which the
   * app closing cut off. The server reads that saved turn itself (StartRunBody.resume).
   */
  resumeRunId?: string | null;
}

/** How a message is sent, beside what's in it. */
export interface SendHow {
  /** In a new chat, whatever is open (the dashboard's hand-off). */
  fresh?: boolean;
  /**
   * Options that take a moment, such as the header's property while its list loads. `send` waits for
   * them after it has settled which chat the message is for. Never wait before `send`: the user
   * could open another chat meanwhile, and the message would go there.
   */
  late?: () => Promise<Partial<SendOptions>>;
  /**
   * Try again: the reply this one is for. If that try never reached the server, it and its question
   * make way for this one, and come back if this one is refused.
   */
  again?: string;
}
