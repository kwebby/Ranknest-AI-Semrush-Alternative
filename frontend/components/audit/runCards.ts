/**
 * The arithmetic behind the Site Audits cards, kept out of the components so it can be tested
 * on its own: grouping the run list by domain, the signed change against the previous run, the
 * crawl-kind chip and the count line; and what Re-run fills in from a saved run.
 *
 * GET /api/audit/runs already returns runs domain by domain (each domain's newest run decides its
 * place, newest first inside a domain) and works out each run's delta against the previous run
 * of its domain across the WHOLE list, not just the page. So nothing here re-sorts or recomputes
 * a delta; it only walks what the server sent.
 *
 * Pure and isomorphic: no React, no fetch.
 */

import { normalizeAuditConfig, type AuditConfig, type AuditConfigPatch } from "@/lib/audit/config";
import { normalizeDomain } from "@/lib/audit/domain";
import type { AuditRunSummary } from "@/lib/audit/runs";
import type { AuditRunMeta } from "@/lib/history/meta";

export type { AuditRunSummary };

export interface DomainGroup<T extends { domain: string }> {
  domain: string;
  /** Newest first, as the list sent them. */
  runs: T[];
}

/**
 * Runs gathered under their domain, domains in the order they first appear.
 *
 * The server sends each domain's runs together, but a page joined to the next page (a domain can
 * straddle the cut) or a just-finished run put in front of the list would otherwise open a second
 * group for the same domain. Merging by domain, not by adjacency, keeps one group per domain.
 */
export function groupRunsByDomain<T extends { domain: string }>(runs: readonly T[]): DomainGroup<T>[] {
  const groups: DomainGroup<T>[] = [];
  const index = new Map<string, DomainGroup<T>>();
  for (const run of runs) {
    let group = index.get(run.domain);
    if (!group) {
      group = { domain: run.domain, runs: [] };
      index.set(run.domain, group);
      groups.push(group);
    }
    group.runs.push(run);
  }
  return groups;
}

/** One more page of runs after the ones already shown, without repeating any (by id). */
export function appendRuns<T extends { id: string }>(shown: readonly T[], next: readonly T[]): T[] {
  const seen = new Set(shown.map((r) => r.id));
  return [...shown, ...next.filter((r) => !seen.has(r.id))];
}

export interface DeltaView {
  direction: "up" | "down" | "flat";
  /** "+4", "−3" (a real minus sign), "No change". */
  text: string;
  /** Read out in place of the arrow: "Up 4 since the previous run". */
  label: string;
}

/**
 * A score's change since the previous run, as an arrow, a signed number and a sentence: the
 * colour is the third way of saying it, never the only one. Null when there is nothing to
 * compare (no previous run, or a score that either run did not record).
 *
 * Scores are whole numbers on screen, so the change is rounded the same way: 81.6 → 82 next to
 * 80.4 → 80 reads "+2", and a difference that rounds away is "no change", not "+0".
 */
export function scoreDelta(delta: number | null | undefined): DeltaView | null {
  if (typeof delta !== "number" || !Number.isFinite(delta)) return null;
  const n = Math.round(delta);
  // Words, not "0" beside a dash: "— 0" reads as minus zero.
  if (n === 0) return { direction: "flat", text: "No change", label: "No change since the previous run" };
  if (n > 0) return { direction: "up", text: `+${n}`, label: `Up ${n} since the previous run` };
  return { direction: "down", text: `−${-n}`, label: `Down ${-n} since the previous run` };
}

/**
 * The run's own change for one score, worked out from its rounded shown values when both are
 * there. The server's delta is the raw difference; the card shows rounded scores, so a raw +0.4
 * between 80 and 80 must not print "+0" beside two equal numbers.
 */
export function shownDelta(current: number | null, previous: number | null | undefined): number | null {
  if (current === null || previous === null || previous === undefined) return null;
  return Math.round(current) - Math.round(previous);
}

/**
 * "JS-rendered" when the pages were rendered in a browser, "HTML only" when they were fetched
 * raw by a known crawler, nothing when the run does not say (saved before crawls recorded it).
 */
export function crawlKindOf(meta: Pick<AuditRunMeta, "jsRendered" | "source">): "JS-rendered" | "HTML only" | null {
  if (meta.jsRendered === true) return "JS-rendered";
  if (meta.jsRendered === false && meta.source && meta.source !== "unknown" && meta.source !== "demo") return "HTML only";
  return null;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Why the client report can't be made for a run with no score. */
export const NO_CLIENT_REPORT = "This audit read no page, so there is nothing to report on";

/** "120 pages · 3 errors · 18 warnings"; counts a run did not record are left out, not shown as 0. */
export function countsLine(meta: Pick<AuditRunMeta, "pagesCrawled" | "errors" | "warnings"> & { unread?: number | null }): string {
  const parts: string[] = [];
  if (meta.pagesCrawled !== null) parts.push(plural(meta.pagesCrawled, "page", "pages"));
  if (meta.errors !== null) parts.push(plural(meta.errors, "error", "errors"));
  if (meta.warnings !== null) parts.push(plural(meta.warnings, "warning", "warnings"));
  if (meta.unread) parts.push(`${meta.unread.toLocaleString("en-US")} not read`);
  return parts.join(" · ");
}

/**
 * A domain's Site Health over its runs, oldest first, for the trend line beside the domain's
 * name. Runs that recorded no score are skipped rather than drawn as zero.
 */
export function healthTrend(runs: readonly { meta: Pick<AuditRunMeta, "siteHealth"> }[]): number[] {
  const points: number[] = [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const v = runs[i].meta.siteHealth;
    if (typeof v === "number" && Number.isFinite(v)) points.push(v);
  }
  return points;
}

/**
 * Where Re-run on a saved report sends the user: the Site Audits page, which fills in the run's
 * domain and the switches it was crawled with and waits for the user to start it. The address
 * names the run, never a domain to crawl: any page can open a URL, so a URL must never start one.
 */
export function rerunHref(runId: string): string {
  return `/seo/audit?rerun=${encodeURIComponent(runId)}`;
}

/** A saved run as GET /api/audit/runs/<id>?only=config answers it. */
export interface RerunSource {
  found?: boolean;
  domain?: unknown;
  savedAt?: unknown;
  config?: unknown;
}

/** What `?rerun=<runId>` fills in on the Site Audits page. */
export interface RerunPlan {
  runId: string;
  /** The normalized domain the run audited. */
  domain: string;
  savedAt: string | null;
  /** The switches the run was crawled with, normalized; null for a run that didn't record them. */
  config: AuditConfig | null;
}

/**
 * The plan for re-running a saved run, or null when the answer isn't a run (not found, or no
 * domain to crawl). The config goes through normalizeAuditConfig like any POST's would, so a run
 * saved by an older build gets today's defaults for switches it never had.
 */
export function rerunPlanOf(runId: string, source: RerunSource | null | undefined): RerunPlan | null {
  if (!source?.found || typeof source.domain !== "string") return null;
  const domain = normalizeDomain(source.domain);
  if (!domain) return null;
  const config =
    source.config && typeof source.config === "object" && !Array.isArray(source.config)
      ? normalizeAuditConfig(source.config as AuditConfigPatch)
      : null;
  return { runId, domain, savedAt: typeof source.savedAt === "string" ? source.savedAt : null, config };
}

/**
 * The Run button while a Re-run is filled in. It says whose switches it uses: the run's own, or —
 * for a run saved before runs kept them — the ones this site has now.
 */
export function rerunLabel(plan: Pick<RerunPlan, "domain" | "config">): string {
  return `Re-run ${plan.domain} with ${plan.config ? "its saved settings" : "this site's current settings"}`;
}

/** "Oct 6, 2026, 5:19 PM": when a run was saved, for titles and headers. The raw value if unreadable. */
export function savedLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** "Nov 28": the day a run was saved, for its tab and the timeline. Empty if unreadable. */
export function shortDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The permalink of one saved run. */
export function runHref(id: string): string {
  return `/seo/audit/${encodeURIComponent(id)}`;
}
