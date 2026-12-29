/**
 * What AI chat did on the Planner, turned into the open board's live events.
 *
 * The planner page stays open while the user chats in the Dock, and its board keeps a copy of
 * the page it shows. A planner tool's result card (a run `artifact` carrying `planner`, see
 * lib/ai/agent/protocol.ts) is followed here, from ChatRunProvider:
 *  - notes chat ADDED arrive as the dock's quick notes do — "planner:item-added" with each new
 *    record, read back from GET /api/planner, so only what is really there now is added (a run's
 *    events replayed after a reload never bring back a note deleted since);
 *  - anything chat CHANGED, moved or deleted is "planner:changed" `{ pages }`: the board reads the
 *    page again (PlannerCanvasHandle.reloadPage). Without it the stale copy would come back — the
 *    board's next autosave of a note chat moved files it on its old day again, and of one chat
 *    deleted, inserts it again.
 *
 * Only on the planner page: anywhere else there is no board to tell.
 *
 * No React; `fetch`, `dispatch` and the path are injectable so the tests drive it without a browser.
 */

import { PLANNER_CHANGED, PLANNER_ITEM_ADDED } from "@/components/minichat/frame";
import { parsePageId, type PlannerItemRecord } from "@/lib/planner/types";

export interface PlannerChange {
  pages: string[];
  added?: string[];
}

export interface PlannerLiveDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  dispatch: (name: string, detail: unknown) => void;
  /** The window's path: only the planner page has a board to tell. */
  path: () => string;
}

const browserDeps = (): PlannerLiveDeps => ({
  fetch: (url, init) => fetch(url, init),
  dispatch: (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail })),
  path: () => window.location.pathname,
});

export const PLANNER_PATH = "/dashboard/planner";

/** Tell an open planner board what a planner tool did. Never throws. */
export async function followPlannerChange(change: PlannerChange | null | undefined, deps: PlannerLiveDeps = browserDeps()): Promise<void> {
  try {
    if (!change || !Array.isArray(change.pages)) return;
    if (!deps.path().startsWith(PLANNER_PATH)) return;
    const pages = [...new Set(change.pages.filter((p) => typeof p === "string" && parsePageId(p)?.id === p))];
    if (!pages.length) return;
    const added = new Set((change.added ?? []).filter((id) => typeof id === "string"));
    if (!added.size) {
      deps.dispatch(PLANNER_CHANGED, { pages });
      return;
    }
    for (const page of pages) {
      let items: PlannerItemRecord[] | null = null;
      try {
        const res = await deps.fetch(`/api/planner?page=${encodeURIComponent(page)}`, { cache: "no-store" });
        const json = (await res.json().catch(() => null)) as { items?: PlannerItemRecord[] } | null;
        items = res.ok && Array.isArray(json?.items) ? json.items : null;
      } catch {
        items = null;
      }
      // Unreadable just now: the board reads the page itself, merging only once its own edits are saved.
      if (!items) {
        deps.dispatch(PLANNER_CHANGED, { pages: [page] });
        continue;
      }
      for (const record of items) if (added.has(record.id)) deps.dispatch(PLANNER_ITEM_ADDED, record);
    }
  } catch {
    // A courtesy: the board catches up when it next loads the page.
  }
}
