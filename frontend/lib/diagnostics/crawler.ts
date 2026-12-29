/**
 * What the launcher last said about the advanced (crawl4ai) crawler's setup, from
 * <SEOFY_DATA_DIR>/crawler-status.json, which scripts/launcher/crawler.mjs writes.
 *
 * Read by Settings → System status (GET /api/diagnostics) and by AI chat's app_status, so both
 * say the same thing. Whether the sidecar is actually answering is a separate question (its
 * /health: lib/kb/fetch sidecarAvailable); this file only says why it might not be.
 *
 * Server-only.
 */

import fs from "node:fs";
import path from "node:path";

/**
 * Mirrors every state the launcher writes. One missing here falls through, and the panel then says
 * "ok" while advanced crawling is not working.
 */
export type CrawlerState =
  | "checking"
  | "installing"
  | "running"
  | "ready"
  | "needs-python"
  | "declined"
  | "unavailable"
  | "failed";

export type CrawlerStatus = { state?: CrawlerState; detail?: string };

/** The launcher's last word, or null when it has written none (a dev server, a first launch). */
export function readCrawlerStatus(): CrawlerStatus | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.SEOFY_DATA_DIR || "", "crawler-status.json"), "utf8")) as CrawlerStatus;
  } catch {
    return null;
  }
}
