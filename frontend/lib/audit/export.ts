/**
 * Turns an `AuditReport` into exportable tables.
 *
 * Each tab exports its own view, but a client deliverable needs the whole audit in one
 * file. `fullAuditExport` stacks every section into a single table with a leading
 * "Section" column, which is the one shape that works for both a CSV download and the
 * flat headers/rows the Sheets endpoint accepts.
 */
import { leftOutPages, NO_PAGE_READ, NO_SCORE, readNothing, unreadPages, whyNothingRead } from "./outcome";
import type { ExportRow } from "@/lib/export";
import { unknownCostText } from "./mentions/plan";
import { snippetColumns } from "./snippet-columns";
import type { AuditReport } from "./types";

export interface ExportDataset {
  name: string;
  headers: string[];
  rows: ExportRow[];
}

const yn = (v: boolean): string => (v ? "yes" : "no");

/** Every section as its own table, in the order a reader would want them. */
export function auditDatasets(report: AuditReport): ExportDataset[] {
  const sets: ExportDataset[] = [];

  sets.push({
    name: "Summary",
    headers: ["Metric", "Value"],
    rows: [
      ["Target", report.target],
      ["Generated at", report.generatedAt],
      ["Pages crawled", report.pagesCrawled],
      ["Pages that could not be read", unreadPages(report)],
      ["Left out because of robots.txt", leftOutPages(report)],
      ["Site Health", report.siteHealth ?? NO_SCORE],
      ["GEO Score", report.geoScore ?? NO_SCORE],
      ["Grade", report.grade ?? NO_SCORE],
      ...(readNothing(report) ? [["What went wrong", `${NO_PAGE_READ}. ${whyNothingRead(report, report.target)}`]] : []),
      ["Errors", report.counts.errors],
      ["Warnings", report.counts.warnings],
      ["Notices", report.counts.notices],
      ["Crawl source", report.crawl.source],
      ["JavaScript rendered", yn(report.crawl.jsRendered)],
      ["Crawl duration (ms)", report.crawl.durationMs],
      ["Healthy pages", report.buckets.healthy],
      ["Pages with issues", report.buckets.issues],
      ["Broken pages", report.buckets.broken],
      ["Redirects", report.buckets.redirects],
      ["Blocked pages", report.buckets.blocked],
    ],
  });

  sets.push({
    name: "Issues",
    headers: ["Severity", "Category", "Issue", "Pages affected", "Coverage %", "Indexable", "Non-indexable", "Why", "How to fix"],
    rows: report.hints.map((h) => [
      h.severity,
      h.category,
      h.label,
      h.count,
      h.coverage,
      h.indexable,
      h.nonIndexable,
      h.why,
      h.how,
    ]),
  });

  sets.push({
    name: "Pages",
    headers: ["URL", "Status", "Bucket", "Depth", "Title", "Title length", "Meta description", "H1 count", "Words", "Indexable", "In sitemap", "Link score", "Inbound", "Outbound", "Issues", "Failed rules", "Load ms", "LCP", "CLS", "GEO score"],
    rows: report.pages.map((p) => [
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
      // The complete list, not the 60-URL display sample.
      (p.issueIds ?? []).join(" "),
      p.loadMs,
      p.lcp,
      p.cls,
      p.geoScore,
    ]),
  });

  sets.push({
    name: "SEO categories",
    headers: ["Category", "Score", "Errors", "Warnings", "Notices"],
    rows: report.categories.map((c) => [c.label, c.score, c.errors, c.warnings, c.notices]),
  });

  sets.push({
    name: "GEO categories",
    headers: ["Category", "Score", "Weight", "Failed checks"],
    rows: report.geoCategories.map((c) => [c.label, c.score, c.weight, c.failed]),
  });

  sets.push({
    name: "AI crawler access",
    headers: ["Bot", "Vendor", "Kind", "Critical", "Allowed"],
    rows: report.aiBots.map((b) => [b.bot, b.vendor, b.kind, yn(b.critical), yn(b.allowed)]),
  });

  sets.push({
    name: "Images",
    headers: ["Image", "Alt text", "Missing alt", "Uses", "First seen on"],
    rows: report.images.rows.map((r) => [r.src, r.alt ?? "", yn(r.missingAlt), r.uses, r.firstSeenOn]),
  });

  sets.push({
    name: "Anchors",
    headers: ["Anchor", "Target", "Links", "Nofollow", "Positions"],
    rows: report.anchors.rows.map((r) => [
      r.anchor,
      r.target,
      r.count,
      r.nofollow,
      Object.entries(r.positions)
        .map(([p, n]) => `${p}:${n}`)
        .join(" "),
    ]),
  });

  sets.push({
    name: "Sitemap",
    headers: ["URL", "In sitemap", "In crawl", "Indexable"],
    rows: report.sitemap.rows.map((r) => [r.url, yn(r.inSitemap), yn(r.inCrawl), yn(r.indexable)]),
  });

  sets.push({
    name: "Security",
    headers: ["URL", "HTTPS", "HSTS", "Mixed content"],
    rows: report.security.rows.map((r) => [r.url, yn(r.https), yn(r.hsts), yn(r.mixedContent)]),
  });

  if (report.snippetRuns?.length) {
    // The Custom JS tab builds its columns from the same helper, so both files carry the same headers.
    const cols = snippetColumns(report.snippetRuns, report.pages);
    sets.push({
      name: "Custom JavaScript",
      headers: ["URL", ...cols.map((c) => c.label)],
      rows: report.pages
        .filter((p) => p.snippets && Object.keys(p.snippets).length)
        .map((p) => [
          p.url,
          ...cols.map((c) => {
            const res = p.snippets?.[c.id];
            if (!res) return "";
            if (!res.ok) return c.index === 0 ? `error: ${res.error ?? ""}` : "";
            return String(res.values?.[c.index] ?? "");
          }),
        ]),
    });
  }

  if (report.cwv.length) {
    sets.push({
      name: "Core Web Vitals",
      headers: ["URL", "Performance", "Accessibility", "Best practices", "SEO", "LCP", "CLS", "TBT"],
      rows: report.cwv.map((c) => [
        c.url,
        c.performance,
        c.accessibility,
        c.bestPractices,
        c.seo,
        c.lcp,
        c.cls,
        c.tbt,
      ]),
    });
  }

  if (report.gscCoverage.connected) {
    sets.push({
      name: "GSC coverage",
      headers: ["URL", "In crawl", "In GSC", "Clicks", "Impressions", "Position", "Bucket"],
      rows: report.gscCoverage.rows.map((r) => [
        r.url,
        yn(r.inCrawl),
        yn(r.inGsc),
        r.clicks,
        r.impressions,
        r.position,
        r.bucket,
      ]),
    });
  }

  const scopes = report.aiVisibility.scopes;
  if (scopes) {
    const count = (platforms: { platform: string; mentions: number }[], key: string) => platforms.find((p) => p.platform === key)?.mentions ?? 0;
    const platformName = (key: string) => (key === "google" ? "AI Overviews" : key === "chat_gpt" ? "ChatGPT" : key);
    const scopeRows: ExportRow[] = Object.entries(scopes.scopes).map(([id, state]) => {
      const parts = [state?.state ?? "", state?.cost ? `$${state.cost}` : "", state?.unknownCalls ? unknownCostText(state.unknownCost ?? 0) : "", state?.error ?? state?.note ?? ""].filter(Boolean);
      return [`Scope: ${id}`, parts.join(", ")];
    });
    const summaryRows: ExportRow[] = scopes.summary
      ? [
          ["Cited mentions", scopes.summary.mentions],
          ["AI search volume", scopes.summary.volume],
          ...scopes.summary.platforms.map((p): ExportRow => [`Mentions: ${platformName(p.platform)}`, p.mentions]),
          ...(scopes.summary.read ? [["Answers where ChatGPT read the site", scopes.summary.read.mentions] as ExportRow] : []),
        ]
      : [];
    sets.push({
      name: "AI visibility summary",
      headers: ["Metric", "Value"],
      rows: [
        ["Market", `${scopes.market.locationName} · ${scopes.market.languageCode}`],
        ["Platforms", scopes.market.chatGpt ? "Google AI Overviews, ChatGPT" : "Google AI Overviews"],
        ["Approved (USD, at most)", scopes.approved],
        ["Spent (USD, as DataForSEO reported)", scopes.spent],
        ...(scopes.unknownCalls ? [[`Calls with no cost reported (${scopes.unknownCalls})`, unknownCostText(scopes.unknownCost ?? 0)] as ExportRow] : []),
        ...summaryRows,
        ...scopeRows,
      ],
    });
    if (scopes.pages.length) {
      sets.push({
        name: "AI pages",
        headers: ["URL", "Cited mentions", "AI search volume", "AI Overviews", "ChatGPT", "Read by ChatGPT", "Read but not cited", "Found by"],
        rows: scopes.pages.map((p) => [p.url, p.mentions, p.volume, count(p.platforms, "google"), count(p.platforms, "chat_gpt"), p.read ?? "", yn(p.readNotCited), p.from.join(" ")]),
      });
    }
    if (scopes.sections.length) {
      sets.push({
        name: "AI sections",
        headers: ["Folder", "URL", "Pages crawled", "Cited mentions", "AI search volume", "AI Overviews", "ChatGPT", "Read by ChatGPT"],
        rows: scopes.sections.map((x) => [x.path, x.url, x.pages, x.mentions, x.volume, count(x.platforms, "google"), count(x.platforms, "chat_gpt"), x.read ?? ""]),
      });
    }
    if (scopes.readNotCited?.length) {
      sets.push({
        name: "AI read but not cited",
        headers: ["URL", "Answers where ChatGPT read it", "AI search volume"],
        rows: scopes.readNotCited.map((x) => [x.url, x.read, x.volume]),
      });
    }
    if (scopes.prompts.some((p) => p.prompts.length)) {
      sets.push({
        name: "AI prompts behind pages",
        headers: ["Page", "Question", "Platform", "AI search volume", "Place in sources", "Answer (start)"],
        rows: scopes.prompts.flatMap((p) => p.prompts.map((q): ExportRow => [p.url, q.question, platformName(q.platform), q.volume, q.rank ?? "", q.answer])),
      });
    }
  }

  if (report.aiVisibility.available) {
    sets.push({
      name: "AI visibility",
      headers: ["Query", "Platform", "Position", "URL", "Volume"],
      rows: report.aiVisibility.mentions.map((m) => [
        m.query,
        m.platform,
        m.position,
        m.url,
        m.volume,
      ]),
    });
  }

  return sets;
}

/**
 * One table containing every section.
 *
 * Sections have different column counts, so each row is prefixed with its section name
 * and padded to the widest row; a per-section header row keeps it readable.
 */
export function fullAuditExport(report: AuditReport): { headers: string[]; rows: ExportRow[] } {
  const sets = auditDatasets(report);
  const width = Math.max(...sets.map((s) => s.headers.length));
  const pad = (cells: ExportRow): ExportRow => [...cells, ...Array(width - cells.length).fill("")];

  const rows: ExportRow[] = [];
  for (const set of sets) {
    if (rows.length) rows.push(pad([]));
    rows.push(pad([`── ${set.name} ──`]));
    rows.push(pad(set.headers));
    for (const row of set.rows) rows.push(pad(row));
  }

  return {
    headers: ["Section", ...Array.from({ length: width - 1 }, (_, i) => `Column ${i + 2}`)],
    rows,
  };
}
