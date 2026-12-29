/**
 * The audit's CSV pack: one zip a developer or a client's analyst can open in a spreadsheet.
 *
 *   issues.csv        one row per issue: severity, group, category, pages, coverage, why, how to
 *                     fix, sample URLs — plus the AI's priority, impact and effort when a client
 *                     report was written for the run
 *   issue-urls.csv    one row per issue × affected URL, from pages[].issueIds (the complete record,
 *                     not the 60-URL display sample): the developer's to-do list. Site-wide issues
 *                     get one row against the site's home page.
 *   pages.csv         every crawled page, its failed rules by name
 *   …                 every other section the audit export builds (lib/audit/export auditDatasets)
 *
 * Every file goes through lib/csv toCsv: UTF-8 BOM, CRLF, RFC 4180 quoting and formula
 * neutralising — these files carry crawled titles and URLs to third parties.
 *
 * Pure (fflate is pure JS): no database, no files.
 */

import { zipSync, strToU8 } from "fflate";
import { auditDatasets } from "@/lib/audit/export";
import type { AuditReport, Severity } from "@/lib/audit/types";
import { toCsv, type CsvRow } from "@/lib/csv";
import { CATEGORY_LABELS } from "./digest";
import type { Effort, Impact } from "./narrative";

/** What a client report decided about each featured issue, in its order. */
export interface AiFindingRank {
  hintId: string;
  impact: Impact;
  effort: Effort;
}

export interface CsvPackFile {
  name: string;
  headers: string[];
  rows: CsvRow[];
}

export interface CsvPack {
  fileName: string;
  files: CsvPackFile[];
  zip: Uint8Array;
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, notice: 2 };
const yn = (v: boolean) => (v ? "yes" : "no");
const SAMPLE_URLS = 10;

/** "7 min 20 s"; "unknown" for 0 (a run saved before durations were recorded). */
function duration(ms: number): string {
  if (!ms || ms <= 0) return "unknown";
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min ${s} s` : `${s} s`;
}

/** "kelmio.example" + "2026-10-06T…" → "kelmio.example-audit-2026-10-06.zip" (a file-safe name). */
export function csvPackFileName(domain: string, iso: string): string {
  const safe = domain.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80) || "site";
  const date = Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  return `${safe}-audit-${date}.zip`;
}

/** "SEO categories" → "seo-categories.csv". */
const fileFor = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.csv`;

export function buildCsvPack(report: AuditReport, opts: { domain?: string; aiFindings?: AiFindingRank[] | null } = {}): CsvPack {
  const domain = opts.domain || report.target;
  const hints = [...(report.hints ?? [])].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count || a.id.localeCompare(b.id),
  );
  const labelOf = new Map(hints.map((h) => [h.id, h.label]));
  const ai = new Map((opts.aiFindings ?? []).map((f, i) => [f.hintId, { priority: i + 1, impact: f.impact, effort: f.effort }]));
  const hasAi = ai.size > 0;

  // Every page's URL per rule, from the complete record.
  const urlsByRule = new Map<string, { url: string; status: number; title: string; indexable: boolean }[]>();
  for (const p of report.pages ?? []) {
    for (const id of p.issueIds ?? []) {
      const list = urlsByRule.get(id) ?? [];
      list.push({ url: p.url, status: p.statusCode, title: p.title, indexable: p.indexable });
      urlsByRule.set(id, list);
    }
  }

  const issues: CsvPackFile = {
    name: "issues.csv",
    headers: [
      "Severity",
      "Group",
      "Category",
      "Issue",
      "Issue ID",
      "Pages affected",
      "Coverage %",
      "Indexable pages",
      "Non-indexable pages",
      "Site-wide",
      "Why it matters",
      "How to fix",
      "Sample URLs",
      ...(hasAi ? ["AI priority", "AI impact", "AI effort"] : []),
    ],
    rows: hints.map((h) => {
      const sample = [...new Set([...(h.sample ?? []), ...(urlsByRule.get(h.id) ?? []).map((u) => u.url)])].slice(0, SAMPLE_URLS);
      const a = ai.get(h.id);
      return [
        h.severity,
        h.group === "geo" ? "GEO" : "SEO",
        CATEGORY_LABELS[h.category] ?? h.category,
        h.label,
        h.id,
        h.count,
        h.coverage,
        h.indexable,
        h.nonIndexable,
        yn(h.siteLevel),
        h.why,
        h.how,
        sample.join("\n"),
        ...(hasAi ? [a?.priority ?? "", a?.impact ?? "", a?.effort ?? ""] : []),
      ];
    }),
  };

  const home = `https://${domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "")}/`;
  const issueUrls: CsvPackFile = {
    name: "issue-urls.csv",
    headers: ["Severity", "Issue", "Issue ID", "Category", "URL", "Status", "Page title", "Indexable", "Site-wide", "How to fix", "Done"],
    rows: hints.flatMap((h) => {
      const pages = urlsByRule.get(h.id) ?? [];
      if (!pages.length) {
        // A site-wide rule (robots.txt, llms.txt, schema on the home page) is one task, not one per page.
        return h.siteLevel || !h.count ? [[h.severity, h.label, h.id, CATEGORY_LABELS[h.category] ?? h.category, home, "", "", "", "yes", h.how, ""]] : [];
      }
      return [...pages]
        .sort((a, b) => a.url.localeCompare(b.url))
        .map((p) => [h.severity, h.label, h.id, CATEGORY_LABELS[h.category] ?? h.category, p.url, p.status, p.title, yn(p.indexable), "no", h.how, ""]);
    }),
  };

  const pages: CsvPackFile = {
    name: "pages.csv",
    headers: [
      "URL",
      "Status",
      "Bucket",
      "Depth",
      "Title",
      "Title length",
      "Meta description",
      "H1 count",
      "Words",
      "Indexable",
      "In sitemap",
      "Link score",
      "Inbound links",
      "Outbound links",
      "Issues",
      "Failed rules",
      "Load ms",
      "LCP s",
      "CLS",
      "GEO score",
    ],
    rows: (report.pages ?? []).map((p) => [
      p.url,
      p.statusCode,
      p.bucket,
      p.depth,
      p.title,
      p.titleLen,
      p.metaDescription,
      p.h1Count,
      p.wordCount,
      yn(p.indexable),
      yn(p.inSitemap),
      p.linkScore,
      p.inbound,
      p.outbound,
      p.issues,
      (p.issueIds ?? []).map((id) => labelOf.get(id) ?? id).join("; "),
      p.loadMs,
      p.lcp,
      p.cls,
      p.geoScore,
    ]),
  };

  // The rest of what the audit export builds, one file per section. Issues and Pages are the
  // richer versions above; the summary's duration reads as time, not milliseconds.
  const rest: CsvPackFile[] = auditDatasets(report)
    .filter((s) => s.name !== "Issues" && s.name !== "Pages")
    .map((s) => ({
      name: fileFor(s.name),
      headers: s.headers,
      rows:
        s.name === "Summary"
          ? s.rows.map((r) => (r[0] === "Crawl duration (ms)" ? ["Crawl duration", duration(report.crawl?.durationMs ?? 0)] : r))
          : (s.rows as CsvRow[]),
    }));

  const files = [issues, issueUrls, pages, ...rest];
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.name] = strToU8(toCsv(f.headers, f.rows));
  const fileName = csvPackFileName(domain, report.generatedAt);
  const zip = zipSync(entries, { level: 6, mtime: Number.isFinite(Date.parse(report.generatedAt)) ? new Date(report.generatedAt) : new Date() });
  return { fileName, files, zip };
}
