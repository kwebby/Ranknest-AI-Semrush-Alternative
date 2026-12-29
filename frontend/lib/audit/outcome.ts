/**
 * What a crawl could read, which decides whether its report has a score at all.
 *
 * Every rule passes on a page nobody could open, so a site that never answered used to score in the 90s,
 * "Excellent". An audit that read no page has no score: the report says what went wrong instead. One that read
 * some pages keeps its score and says how many it could not read.
 *
 * Pure: no database, no node: imports. The report page, the history summary and the AI tools all ask here.
 */

import { keptOutBy } from "@/lib/http/agent";
import type { AuditReport, LeftOut } from "./types";

/** A report, or whatever an old row holds in its place: no part of it is taken for granted. */
type Crawled = { pages?: unknown; pagesCrawled?: unknown; demo?: unknown; crawl?: unknown };

const statuses = (report: Crawled): number[] =>
  Array.isArray(report.pages) ? report.pages.map((p: { statusCode?: unknown } | null) => Number(p?.statusCode) || 0) : [];

/** Said in place of a score. */
export const NO_SCORE = "No score";
export const NO_PAGE_READ = "No page could be read";

/** A run that read nothing, in the one line lists show under its name. */
export const NOTHING_LINE = `${NO_SCORE} · ${NO_PAGE_READ.toLowerCase()}`;

const isRead = (status: number): boolean => status >= 200 && status < 300;
const REFUSED = new Set([401, 403, 407, 408, 425, 429, 451]);
/** No answer, a refusal or a server error: nothing is known about the page. A 404 is known: it isn't there. */
const isUnread = (status: number): boolean => !status || status >= 500 || REFUSED.has(status);

/** The crawl loaded no page at all. A page list that wasn't kept says nothing when the crawl counted some. */
export function readNothing(report: Crawled): boolean {
  if (report.demo) return false;
  if (report.pagesCrawled === 0) return true;
  if (!Array.isArray(report.pages) || (!report.pages.length && Number(report.pagesCrawled) > 0)) return false;
  return !statuses(report).some(isRead);
}

/** Whether a crawl read a page at all: only then is anything paid for. */
export const readAny = (pages: { statusCode: number }[]): boolean => pages.some((p) => isRead(p.statusCode));

/** How many of the crawled addresses could not be read. */
export function unreadPages(report: Crawled): number {
  return report.demo ? 0 : statuses(report).filter(isUnread).length;
}

const robotsOf = (report: Crawled): Partial<LeftOut> => (report.crawl as { robots?: Partial<LeftOut> } | null | undefined)?.robots ?? {};

/** How many addresses the crawl left out because of robots.txt. They aren't among the crawled pages. */
export function leftOutPages(report: Crawled): number {
  return report.demo ? 0 : Math.max(0, Number(robotsOf(report).skipped) || 0);
}

/** What went wrong with an audit that read no page, in words for the user. */
export function whyNothingRead(report: Crawled, domain: string): string {
  // The home page is in every crawl: closed, or sending on to one that is, it says why nothing else was read either.
  if (robotsOf(report).home === true && statuses(report).every((s) => s >= 300 && s < 400)) {
    return robotsOf(report).named
      ? `${keptOutBy(domain)}, so the audit read no page. If the site is yours, take that rule out. RanknestAI sees the change within an hour.`
      : `The robots.txt of ${domain} closes the site to crawlers, so the audit read no page. If the site is yours, switch "Respect robots.txt" off in the audit's settings and run it again.`;
  }
  const seen = new Map<number, number>();
  for (const s of statuses(report)) seen.set(s, (seen.get(s) ?? 0) + 1);
  const status = [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  if (!status) return `${domain} didn't answer. Check that the address is right and the site is online. Audits open sites over https, so one that only runs on plain http can't be read.`;
  if (REFUSED.has(status)) return `${domain} refused the audit (HTTP ${status}). Its firewall or bot protection may be blocking it.`;
  if (status >= 500) return `${domain} answered with a server error (HTTP ${status}). Try again when the site is working.`;
  if (status >= 300 && status < 400) return `${domain} only sent the audit on to another address (HTTP ${status}). Audit the address it leads to.`;
  return `${domain} answered, but had no page at any address the audit tried (HTTP ${status}).`;
}

/** "12 of 150 pages could not be read", or null when all were. */
export function unreadLine(unread: number | null | undefined, crawled: number | null | undefined): string | null {
  if (!unread) return null;
  const all = Math.max(unread, crawled ?? 0);
  return `${unread.toLocaleString("en-US")} of ${all.toLocaleString("en-US")} ${all === 1 ? "page" : "pages"} could not be read`;
}

/** "12 addresses were left out because of robots.txt", or null when none was. */
export function leftOutLine(left: number | null | undefined): string | null {
  return left ? `${left.toLocaleString("en-US")} ${left === 1 ? "address was" : "addresses were"} left out because of robots.txt` : null;
}

/**
 * The report without anything worked out from pages nobody read: no scores, no issues, and no word on which AI bots
 * are let in. Reports saved before this rule are read through it too (normalizeReport).
 */
export function withoutScore(report: AuditReport): AuditReport {
  return {
    ...report,
    siteHealth: null,
    geoScore: null,
    grade: null,
    counts: { errors: 0, warnings: 0, notices: 0 },
    categories: [],
    geoCategories: [],
    hints: [],
    aiBots: [],
    pages: (report.pages ?? []).map((p) => ({ ...p, geoScore: 0, issues: 0, issueIds: [] })),
  };
}

/** A finished run in one line, for lists, notifications and the Brain. */
export function auditLine(report: Pick<AuditReport, "target" | "siteHealth" | "geoScore" | "pages" | "pagesCrawled" | "counts" | "demo"> & { crawl?: unknown }): string {
  if (report.siteHealth === null || report.geoScore === null) return NOTHING_LINE;
  const n = (v: number, one: string) => `${v.toLocaleString("en-US")} ${v === 1 ? one : `${one}s`}`;
  const unread = unreadLine(unreadPages(report), report.pagesCrawled);
  return [`Health ${report.siteHealth}`, `GEO ${report.geoScore}`, n(report.pagesCrawled, "page"), n(report.counts.errors, "error"), ...(unread ? [unread] : [])].join(" · ");
}
