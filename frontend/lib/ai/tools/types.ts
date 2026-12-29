/**
 * Shared shapes for the AI chat tool layer.
 *
 * The catalog (metadata) is deliberately split from the registry (implementations):
 * the chat UI renders tool chips/@-mentions from the catalog, so the catalog must stay
 * importable from client components, while the registry pulls in every server-only
 * service. Keep this file free of runtime imports so both sides can use it.
 */

import type { RunConfirm, ToolCost, ToolReporter } from "@/lib/ai/agent/protocol";

/**
 * Which section of the app a tool belongs to — drives the chip colour/grouping. "brain" is the
 * chat's memory: the user's Brain for the property the chat is about. "create" is the
 * tools that make something the user keeps: a Flow doc, a carousel, a Library file.
 */
export type ToolGroup = "seo" | "reports" | "geo" | "kb" | "web" | "brain" | "create" | "plan";

/** Client-safe description of one tool. `icon` is a lucide-react icon name. */
export interface ToolMeta {
  name: string;
  label: string;
  /** Sent verbatim to the model as the OpenAI function description. */
  description: string;
  group: ToolGroup;
  icon: string;
  /** Page the "Open tool" link in a tool result points at. */
  navHref: string;
  /** True when the tool only works with a Search Console property selected. */
  propertyScoped: boolean;
  /**
   * What a call spends: anything but "free" asks the user first (a
   * `confirm` event), every time, and counts toward the answer's paid calls. Omitted = free.
   */
  cost?: ToolCost;
  /** Starts or waits on a job and reports progress through ctx.report.status. */
  long?: boolean;
  /** Produces a deliverable (a file in the Library, a Flow doc, a carousel) via ctx.report.artifact. */
  creates?: boolean;
  /**
   * False keeps the tool out of the composer's @ menu: plumbing the model calls on its own
   * (job_wait) and X Master's tools, which cost X data credits or belong to X
   * Master chats. Omitted = offered.
   */
  menu?: boolean;
  /**
   * Free tools this one's result tells the model to call next (audit_start: "call job_wait, then
   * audit_report"). A turn narrowed to @-mentioned tools offers these with it: picking "Run site
   * audit" from the menu used to offer audit_start alone, so the audit started and its result
   * never came back. Only free tools belong here — a companion is never asked about by the menu.
   */
  companions?: readonly string[];
}

/** Minimal JSON Schema subset — exactly what we hand to the provider as `parameters`. */
export interface ToolParameterSchema {
  type: "object";
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
}

/** One parameter. An object's fields, and an array's object items, use the same shape (planner_add's notes). */
export interface ToolParameterProperty {
  type: "string" | "number" | "boolean" | "array" | "object";
  description?: string;
  enum?: readonly string[];
  items?:
    | { type: "string" | "number" }
    | { type: "object"; properties: Record<string, ToolParameterProperty>; required?: string[] };
  /** An object parameter's fields. */
  properties?: Record<string, ToolParameterProperty>;
  required?: string[];
}

export interface ToolMetric {
  label: string;
  value: string;
  /** Period-over-period change, already normalised by the underlying service. */
  delta?: number;
}

export interface ToolTable {
  columns: string[];
  rows: (string | number)[][];
}

export interface ToolLink {
  href: string;
  label: string;
}

export interface ToolSource {
  title: string;
  url: string;
}

/**
 * What the chat streams back to the browser AND (JSON-stringified, truncated to 4 000
 * chars) feeds to the model as the `tool` message. `note` is the field that carries
 * actual content for the model to reason over — headline/metrics/table are for the UI.
 */
export interface ToolSummary {
  headline: string;
  metrics?: ToolMetric[];
  table?: ToolTable;
  sources?: ToolSource[];
  note?: string;
  link?: ToolLink;
}

export interface ToolResult {
  /** Full service payload — kept for debugging, never sent to the model. */
  raw?: unknown;
  summary: ToolSummary;
  /**
   * The whole table behind `summary.table` (which the UI and the model see clipped to a few
   * rows), kept server-side for the rest of the conversation so export_table can save it to the
   * Library without the model retyping it. Never sent to the model or the browser.
   */
  export?: ToolExportTable;
}

export interface ToolExportTable {
  title: string;
  headers: string[];
  rows: (string | number | boolean | null)[][];
  /**
   * Only the rows the result showed, not the whole list: the tool keeps no table of its own, so
   * runTool kept the summary's (clipped) table. export_table says so instead of "all rows".
   */
  partial?: boolean;
  /**
   * The tool's latest result in this chat was sample data (no DataForSEO login): there is nothing
   * real to save, and export_table says that instead of filing made-up rows in the Library.
   */
  demo?: boolean;
}

/** What a confirm card asks (RunConfirm without the ids the run fills in). */
export type SpendAsk = Omit<RunConfirm, "id" | "tool">;

/** Ambient state a tool run inherits from the chat request. */
export interface ToolContext {
  /** Search Console site URL for the selected property, or null. */
  siteUrl: string | null;
  /** Human label of the selected property — also the default `domain` argument. */
  property: string | null;
  demo: boolean;
  signal?: AbortSignal;
  /** The chat this call belongs to, so the Brain can link the call back to the conversation. */
  conversationId?: string | null;
  /**
   * The Brain this chat reads and records into (lib/brain/scope; "" = General). Bound by the
   * chat route from the request, never from model arguments, so a tool can only ever see the
   * Brain of the property the chat is about.
   */
  scope?: string;
  /**
   * The knowledge-base namespace search_knowledge_base reads when it is not the selected
   * site's — an X Master chat searches its profile's own namespace (`x:@handle`).
   */
  kbNamespace?: string | null;
  /** The server-side run this call belongs to, when it runs inside one. */
  runId?: string | null;
  /**
   * Progress lines, deliverables and confirm-before-spend for the run. Absent when a tool
   * runs outside a run (tests, the legacy route): tools must work without it and treat a missing
   * reporter's confirm as "not allowed" for anything that spends.
   */
  report?: ToolReporter;
  /**
   * urlKey()s (lib/ai/agent/urlGuard) of the addresses this answer was given: the ones the user
   * typed and the sources tools returned. A crawl or fetch the model aims anywhere else must not
   * be shaped to carry data (kit offLimits). Absent outside a run: nothing is trusted.
   */
  trustedUrls?: ReadonlySet<string>;
  /**
   * What this answer has taken in so far, for a tool that writes the user's memory
   * (brain_remember). `outside()` is true once text the user did not write has entered the
   * answer — a page, search results, a crawl, a tool's or the Brain's read-back — so a note may be
   * a page's words in the model's mouth. `memberText` is the user's own message. Absent outside
   * a run.
   */
  turn?: { outside: () => boolean; memberText: string };
}

export type ToolArgs = Record<string, unknown>;

export interface ToolDefinition {
  meta: ToolMeta;
  parameters: ToolParameterSchema;
  run: (args: ToolArgs, ctx: ToolContext) => Promise<ToolResult>;
  /**
   * For a metered tool that does not ask on its own: what runTool's confirm card says before
   * `run` spends (null = this call spends nothing). Tools whose spend depends on what they find
   * (an audit that joins a running crawl, a write that may also research) ask inside `run`.
   */
  spend?: (args: ToolArgs, ctx: ToolContext) => SpendAsk | null | Promise<SpendAsk | null>;
}

/** OpenAI-style function spec, as sent in the `tools` array of a completion request. */
export interface ToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: ToolParameterSchema;
  };
}
