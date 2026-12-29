import type { RowActionItem } from "@/components/actions/actionItems";
import type { AuditHint, AuditPage, PageBucket } from "@/lib/audit/types";

/**
 * What the Site Audits list and the reports both use: durations, page status names, and the row-action
 * items for an issue and a page. A report's own parts are in reportParts.
 */

export const BUCKET_LABELS: Record<PageBucket, string> = {
  healthy: "Healthy",
  issues: "Has issues",
  broken: "Broken",
  redirects: "Redirects",
  blocked: "Blocked",
};

/** "7 min 20 s", "45 s", "1 hr 5 min"; a one-page crawl that rounds to nothing reads "under 1 s". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
  if (minutes) return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
  return seconds ? `${seconds} s` : "under 1 s";
}

/**
 * One triggered rule as a row-actions item (the issues lists and the details panel): the rule,
 * its reach, a few affected URLs, and why/how as the excerpt so "Ask AI" has the whole story.
 */
export function issueRowItem(hint: AuditHint, site: string): RowActionItem {
  const pageLevel = !hint.siteLevel;
  return {
    source: "Site audit (issues)",
    title: hint.label,
    fields: [
      ["Site", site],
      ["Severity", hint.severity === "error" ? "Error" : hint.severity === "warning" ? "Warning" : "Notice"],
      ["Group", hint.group.toUpperCase()],
      ["Affected pages", pageLevel ? hint.count : "Site-wide"],
      ["Coverage", pageLevel ? `${hint.coverage}% of pages` : null],
      ["Indexable", pageLevel ? hint.indexable : null],
      ["Non-indexable", pageLevel ? hint.nonIndexable : null],
      ["Example URLs", pageLevel ? hint.sample.slice(0, 5).join(", ") : null],
    ],
    text: `Why it matters: ${hint.why} How to fix: ${hint.how}`,
  };
}

/** One crawled page as a row-actions item, with the issues found on it. */
export function pageRowItem(page: AuditPage, hints: readonly AuditHint[]): RowActionItem {
  return {
    source: "Site audit (crawled pages)",
    title: page.url,
    fields: [
      ["Page title", page.title],
      ["Status", page.statusCode || null],
      ["Depth", page.depth],
      ["Link Score", page.linkScore],
      ["Inbound internal links", page.inbound],
      ["Issues", hints.length ? `${hints.length} (${hints.map((h) => h.label).join("; ")})` : 0],
      ["Words", page.wordCount],
      ["GEO score", page.geoScore],
    ],
    url: page.url,
  };
}
