/**
 * What Storage & cleanup can remove, and what removing it costs the user.
 *
 * The consequence line is shown in the confirm dialog, so it has to be true: it names what
 * disappears, what is kept on purpose, and what the user would have to do (or pay) to get it
 * back. The filters a target honours are declared here too, so the page only offers a tool,
 * date or property filter where the server actually applies it.
 *
 * Pure: safe to import from client and server.
 */

import type { CleanupTargetDef, CleanupTargetId, StorageAreaId } from "@/lib/backup/types";
import type { HistoryTool } from "@/lib/history/types";

/**
 * Every history tool with the name the user knows it by. A Record over HistoryTool, so a new
 * tool fails the type check here instead of silently missing from the filter.
 */
const HISTORY_TOOL_LABELS: Record<HistoryTool, string> = {
  keyword: "Keyword Research",
  serp: "SERP Analyzer",
  backlinks: "Backlink Analyzer",
  domain: "Competitor Analysis",
  audit: "Site Audit",
  aivis: "AI Visibility",
  brandperf: "Brand Performance",
  promptresearch: "Prompt Research",
  airesponses: "AI Responses",
  llms: "llms.txt",
  chat: "AI Chat",
};

export const HISTORY_TOOLS: { id: HistoryTool; label: string }[] = (
  Object.keys(HISTORY_TOOL_LABELS) as HistoryTool[]
).map((id) => ({ id, label: HISTORY_TOOL_LABELS[id] }));

export function historyToolLabel(tool: string): string {
  return (HISTORY_TOOL_LABELS as Record<string, string>)[tool] ?? tool;
}

export function isHistoryTool(value: unknown): value is HistoryTool {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(HISTORY_TOOL_LABELS, value);
}

/** Each feed keeps its newest items whatever the date, so the RSS panel never opens empty. */
export const RSS_KEEP_PER_FEED = 20;

export const CLEANUP_TARGETS: CleanupTargetDef[] = [
  {
    id: "history",
    label: "Tool history",
    area: "history",
    byTool: true,
    byDate: true,
    byProperty: true,
    consequence:
      "The saved runs disappear from History and can only come back by running them again, which spends API credits again. The Brain forgets them too, so AI chat stops recalling them.",
  },
  {
    id: "planner",
    label: "Planner pages",
    area: "planner",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "Every note, sticker, drawing and connector on those pages is removed, with files you uploaded onto them that nothing else uses. The Brain forgets the pages.",
  },
  {
    id: "flows",
    label: "AI Flow documents",
    area: "flows",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "The flows are deleted with everything on their canvas, including uploaded files nothing else uses. The Brain forgets them. Documents you made from the Planner are AI Flow documents too: their cards stay on the board and show the document as deleted.",
  },
  {
    id: "carousels",
    label: "Carousels",
    area: "carousels",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "The carousels are deleted with their slide images. An image another carousel, template or thumbnail still uses is kept. The Brain forgets them.",
  },
  {
    id: "thumbs",
    label: "Thumbnail projects",
    area: "thumbs",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "The projects are deleted with every generated variant and the images only they use. Your template library is kept. The Brain forgets them.",
  },
  {
    id: "x_posts",
    label: "Indexed X posts",
    area: "x_master",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "Posts published before the date leave the Index and top-post lists, with their engagement snapshots. Their text stays in the profile's voice index, so your learned voice is unchanged. Re-indexing an account brings recent posts back.",
  },
  {
    id: "x_ideas",
    label: "X Master ideas",
    area: "x_master",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "Unsaved ideas are removed, including ones you dismissed, so a dismissed idea can be suggested again. Saved ideas and ideas already turned into drafts are kept.",
  },
  {
    id: "rss_items",
    label: "RSS archive",
    area: "trends",
    byTool: false,
    byDate: true,
    byProperty: false,
    consequence: `Older items leave the RSS archive and "Load more" stops before them. Each feed keeps its ${RSS_KEEP_PER_FEED} newest items and every feed you follow stays.`,
  },
  {
    id: "gsc_cache",
    label: "Search Console cache",
    area: "gsc",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "Cached Search Console and Analytics reports are rebuilt from Google the next time you open them, which takes a moment and uses API quota. Your Google sign-in, property list and URL inspection results are kept.",
  },
  {
    id: "kb",
    label: "Knowledge bases",
    area: "kb",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "The whole index of each site is deleted, so AI chat and writing tools stop citing its pages until you sync it again, which fetches and embeds every page again. X Master and the Brain keep their own indexes.",
  },
  {
    id: "brain",
    label: "Brain activity",
    area: "brain",
    byTool: false,
    byDate: true,
    byProperty: true,
    consequence:
      "The Brain forgets activity last seen before the date, with topics and sites nothing else mentions, and AI chat stops recalling it. The saved runs themselves stay in History. Notes you asked chat to remember are kept.",
  },
  {
    id: "orphan_files",
    label: "Unused files",
    area: "carousels",
    byTool: false,
    byDate: true,
    byProperty: false,
    consequence:
      "Images and uploads that no carousel, thumbnail, template, flow, planner page, X Master asset or draft refers to any more are deleted. Files added in the last 24 hours are always kept.",
  },
  {
    id: "safety_copies",
    label: "Safety copies from restores",
    area: "safety_copies",
    byTool: false,
    byDate: true,
    byProperty: false,
    consequence:
      "The copies of your data a restore kept from before it replaced them are deleted, so you can no longer go back to them. Your current data is not touched, and a database you set aside by hand is never deleted from here.",
  },
  {
    id: "old_backups",
    label: "Old backups on this computer",
    area: "backups",
    byTool: false,
    byDate: true,
    byProperty: false,
    consequence:
      "Those backup files are deleted from your backups folder — and from every computer that folder syncs to, if it's a shared or synced folder — and can no longer be restored. Only backups this computer made are included, the newest of them is always kept, and copies in Google Drive or Supabase are not touched.",
  },
  {
    id: "temp",
    label: "Temporary files",
    area: "temp",
    byTool: false,
    byDate: true,
    byProperty: false,
    consequence:
      "Leftovers from backups, restores and uploads that did not finish are deleted. Anything from the last hour, and a restore waiting for a restart, is kept.",
  },
];

/**
 * The tables each target can change, directly or through the Brain / KB bookkeeping its delete
 * path does (deleteHistoryEntry forgets the run's Brain node, whose summary lives in kb_pages /
 * kb_chunks, and so on). File-only targets change none. lib/cleanup/compact compacts, of these,
 * the ones a run actually changed.
 */
export const CLEANUP_TARGET_TABLES: Record<CleanupTargetId, RegExp[]> = {
  history: [/^history$/, /^brain_/, /^kb_/],
  planner: [/^planner_items$/, /^brain_/, /^kb_/],
  flows: [/^flows$/, /^brain_/, /^kb_/],
  carousels: [/^carousel/, /^brain_/, /^kb_/],
  thumbs: [/^thumb_/, /^brain_/, /^kb_/],
  x_posts: [/^x_posts$/, /^x_post_metrics$/],
  x_ideas: [/^x_ideas$/],
  rss_items: [/^rss_items$/],
  gsc_cache: [/^gsc_store$/],
  kb: [/^kb_/, /^brain_/],
  brain: [/^brain_/, /^kb_/],
  orphan_files: [],
  safety_copies: [],
  old_backups: [],
  temp: [],
};

/**
 * Tables with a vector (HNSW) search index that cleanups reach. Rewriting one rebuilds that
 * index, and RanknestAI pauses while it does. The server reads the real list from pg_indexes;
 * this copy only decides whether the confirm dialog mentions the pause.
 */
const SEARCH_INDEX_TABLES = ["kb_chunks", "brain_nodes"];

/** Whether cleaning this target can end in rebuilding a search index (see lib/cleanup/compact). */
export function canRebuildSearchIndex(target: CleanupTargetId): boolean {
  return CLEANUP_TARGET_TABLES[target].some((re) => SEARCH_INDEX_TABLES.some((t) => re.test(t)));
}

/**
 * The storage area for database folders a user set aside by hand (lib/cleanup/disk-targets
 * isSetAsideDatabaseName: `pgdata.corrupt-backup`, `RanknestAI-database-set-aside-…`). It is never
 * reclaimable, so it can't be filed under Safety copies, and no other area describes it. The
 * contract's StorageAreaId has no user for it yet (lib/backup/types.ts is the backup module's),
 * so the id is widened here; the page takes the label and note from the area the server sends.
 */
export const SET_ASIDE_AREA_ID = "set_aside" as unknown as StorageAreaId;
export const SET_ASIDE_AREA_LABEL = "Database set aside by hand";

export function isCleanupTargetId(value: unknown): value is CleanupTargetId {
  return typeof value === "string" && CLEANUP_TARGETS.some((t) => t.id === value);
}

export function targetDef(id: CleanupTargetId): CleanupTargetDef {
  const def = CLEANUP_TARGETS.find((t) => t.id === id);
  if (!def) throw new Error(`Unknown cleanup target: ${id}`);
  return def;
}
