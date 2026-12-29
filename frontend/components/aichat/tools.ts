import { AI_TOOLS, TOOL_META } from "@/lib/ai/tools/catalog";
import type { ToolGroup, ToolMeta } from "@/lib/ai/tools/types";

/**
 * The tool catalogue the "@" menu offers and that tool-run cards read their icon/label from.
 *
 * It is lib/ai/tools/catalog.ts — the very list the server runs — not a copy: a hand-kept list
 * here would drift from the server's tools, and cards would lose their label or icon. The
 * descriptions are the ones the model itself is given, so they read as instructions to the
 * assistant rather than UI copy.
 *
 * `propertyScoped` tools only make sense against the selected Search Console property; the rest
 * take an explicit domain. Tools marked `menu: false` (plumbing like job_wait, X Master's own
 * tools) and the Brain tools (the chat's memory, always on with Memory) are not offered in the
 * menu, but still have their labels and icons here for the cards.
 */

export type ToolDef = ToolMeta;

/** Every tool the server knows, by name — for labels and icons on cards and chips. */
export const TOOLS_BY_NAME: Record<string, ToolDef> = TOOL_META;

export const GROUP_LABEL: Record<ToolGroup, string> = {
  seo: "SEO tools",
  reports: "Reports · Search Console",
  geo: "GEO tools",
  web: "Web",
  kb: "Knowledge base",
  brain: "Memory · Brain",
  create: "Create · Deliverables",
  plan: "Planner · Workspace",
};

export const GROUP_COLOR: Record<ToolGroup, string> = {
  seo: "#22c55e",
  reports: "#10b981",
  geo: "#eab308",
  web: "#0ea5e9",
  kb: "#7c3aed",
  brain: "#14b8a6",
  create: "#f97316",
  plan: "#6366f1",
};

/**
 * Menu order — knowledge base and web first, they're the ones people reach for. The Brain
 * tools are not in the @ menu: they are the chat's memory and always on with Memory.
 */
export const GROUP_ORDER: ToolGroup[] = ["kb", "web", "seo", "reports", "geo", "create", "plan"];

/** What the "@" menu offers: the catalog minus the Brain tools and anything marked `menu: false`. */
export const TOOLS: ToolDef[] = AI_TOOLS.filter((tool) => tool.menu !== false && GROUP_ORDER.includes(tool.group));
