/**
 * The report digest: the compact, checked set of facts a client report is written from.
 *
 * Built server-side from a saved run (and, when compared, the domain's previous run). The AI
 * writer sees it as text (digestPrompt) and may quote only its numbers (digestNumbers is what
 * narrative.ts checks every quoted figure against); the template renders every number in the PDF
 * from it, never from model text. So the digest is the single source of truth for a report.
 *
 * Crawled text (URLs, rule texts) rides along as data. Page titles are left out on purpose: they
 * add nothing the writer needs and are the likeliest carrier of text that tries to instruct it.
 *
 * Pure: no database, no node: imports.
 */

import type { AuditConfig } from "@/lib/audit/config";
import { leftOutLine, leftOutPages, unreadLine, unreadPages } from "@/lib/audit/outcome";
import type { AiBotKind, AuditReport, IssueCategory, RuleGroup, Severity } from "@/lib/audit/types";

export const CATEGORY_LABELS: Record<IssueCategory, string> = {
  crawlability: "Crawlability",
  indexability: "Indexability",
  onpage: "On-page",
  content: "Content",
  links: "Internal linking",
  performance: "Performance",
  https: "HTTPS",
  markup: "Markup",
  international: "International",
  "geo-access": "AI crawl access",
  "geo-llms": "llms.txt",
  "geo-schema": "Structured data",
  "geo-extract": "Extractability",
  "geo-answer": "Answerability",
  "geo-eeat": "E-E-A-T",
  "geo-entity": "Entity clarity",
};

export interface DigestHint {
  id: string;
  label: string;
  severity: Severity;
  group: RuleGroup;
  category: IssueCategory;
  categoryLabel: string;
  /** Pages that failed the rule (1 for a site-wide check). */
  count: number;
  /** % of the pages the rule applies to. */
  coverage: number;
  indexable: number;
  nonIndexable: number;
  siteLevel: boolean;
  why: string;
  how: string;
  /** Up to five affected URLs. */
  samples: string[];
  /** The same rule's page count in the previous run; null when not compared, 0 when it is new. */
  previousCount: number | null;
  trend: "new" | "better" | "worse" | "same" | null;
}

export interface AuditDigest {
  v: 1;
  domain: string;
  generatedAt: string;
  demo: boolean;
  pagesCrawled: number;
  /** Of those, the ones that could not be read: the scores say nothing about them. */
  unread: number;
  /** Addresses robots.txt kept out of the crawl. Not among pagesCrawled. */
  leftOut: number;
  siteHealth: number;
  geoScore: number;
  grade: string;
  counts: { errors: number; warnings: number; notices: number };
  buckets: { healthy: number; broken: number; issues: number; redirects: number; blocked: number };
  categories: { key: string; label: string; score: number; errors: number; warnings: number; notices: number }[];
  geoCategories: { key: string; label: string; score: number; failed: number; weight: number }[];
  /** Every triggered rule, most important first (severity, the user's focus, reach). */
  hints: DigestHint[];
  /** Rules the previous run failed that this one passes. */
  resolved: { id: string; label: string; severity: Severity; previousCount: number }[];
  aiBots: { bot: string; vendor: string; kind: AiBotKind; critical: boolean; allowed: boolean }[];
  llmsTxt: { found: boolean; valid: boolean; fullFound: boolean };
  cwv: {
    measured: boolean;
    rows: { url: string; performance: number | null; lcp: number | null; cls: number | null; tbt: number | null }[];
    /** Medians over the measured pages. */
    median: { performance: number | null; lcp: number | null; cls: number | null; tbt: number | null } | null;
  };
  links: { orphans: number; deadEnds: number; maxDepth: number; avgLinkScore: number };
  jsOnlyPages: number;
  images: { total: number; missingAlt: number };
  previous: {
    savedAt: string;
    siteHealth: number | null;
    geoScore: number | null;
    pagesCrawled: number | null;
    errors: number | null;
    warnings: number | null;
    notices: number | null;
  } | null;
  delta: { siteHealth: number | null; geoScore: number | null; errors: number | null; warnings: number | null; notices: number | null } | null;
  methodology: {
    generatedAt: string;
    pagesCrawled: number;
    jsRendered: boolean;
    durationMs: number | null;
    source: string;
    tier: string;
    maxPages: number | null;
    maxDepth: number | null;
    respectRobots: boolean | null;
    includeSubdomains: boolean | null;
    gscConnected: boolean;
    cwvPages: number;
    aiVisibility: boolean;
  };
  focus: string[];
  /**
   * Where AI answers cite the site, from the audit's AI Visibility scopes. Null (or absent, in digests
   * made before it existed) when none of them ran.
   */
  aiCitations?: AiCitationsDigest | null;
  /**
   * Google and Bing for the audited site's own property, when it has Bing connected (generate.ts adds
   * it after buildDigest). Null or absent otherwise: the report then has no Search engines section.
   */
  searchEngines?: SearchEnginesDigest | null;
}

export interface SearchEnginesDigest {
  google: { clicks: number; impressions: number } | null;
  bing: { clicks: number; impressions: number };
  /** Bing's share of all search clicks, in percent. */
  bingShare: number | null;
  /** "Google: 28 days to 2 Dec · Bing: 4 weeks to 27 Nov". */
  window: string;
  /** Two or three plain sentences worked out from the numbers (components/reports/engines/compute). */
  sentences: string[];
}

export interface AiCitationsDigest {
  /** "United States · en". */
  market: string;
  /** Site summary; null when it didn't run. */
  mentions: number | null;
  volume: number | null;
  /** "google" (AI Overviews) or "chat_gpt", by mentions. */
  platforms: { platform: string; mentions: number }[];
  /** The most-cited pages (up to 8). */
  pages: { url: string; mentions: number; volume: number }[];
  /** The most-cited folders (up to 6). */
  sections: { path: string; mentions: number; pages: number }[];
  /** Pages ChatGPT read but didn't cite; null when that wasn't checked. */
  readNotCited: number | null;
}

/** A previous run, as much of it as is at hand: its report when it could be read, else its summary. */
export interface PreviousRun {
  savedAt: string;
  report?: AuditReport | null;
  meta?: {
    siteHealth: number | null;
    geoScore: number | null;
    pagesCrawled: number | null;
    errors: number | null;
    warnings: number | null;
    notices: number | null;
  } | null;
}

const SEVERITY_WEIGHT: Record<Severity, number> = { error: 3, warning: 2, notice: 1 };
const SAMPLES = 5;

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round1 = (v: number) => Math.round(v * 10) / 10;
const minus = (a: number | null, b: number | null) => (a === null || b === null ? null : round1(a - b));

function median(values: (number | null)[]): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return round1(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2);
}

/** Is this rule inside the user's focus? Focus keys are SEO category keys and "geo". */
export function inFocus(h: { group: RuleGroup; category: IssueCategory }, focus: string[]): boolean {
  if (!focus.length) return false;
  return focus.includes(h.category) || (focus.includes("geo") && h.group === "geo");
}

function rankScore(h: DigestHint, focus: string[]): number {
  return SEVERITY_WEIGHT[h.severity] * 1000 + (inFocus(h, focus) ? 400 : 0) + Math.min(100, h.coverage) * 3 + Math.min(99, h.count);
}

/** One URL as text: no control characters, bounded. */
function cleanUrl(u: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(u ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, "").trim().slice(0, 400);
}

const text = (v: unknown, max: number) =>
  // eslint-disable-next-line no-control-regex
  String(v ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * The digest of one run. `report` should already be normalized (getAuditRun does it).
 * `previous` turns on the comparison; `config` adds the crawl settings to the methodology.
 */
export function buildDigest(
  report: AuditReport,
  opts: { domain?: string; previous?: PreviousRun | null; config?: AuditConfig | null; focus?: string[] } = {},
): AuditDigest {
  const focus = [...new Set(opts.focus ?? [])];
  const prevReport = opts.previous?.report ?? null;
  const prevCounts = new Map<string, number>();
  if (prevReport) for (const h of prevReport.hints ?? []) prevCounts.set(h.id, num(h.count));

  // Samples from the complete per-page record where the display sample is short: AuditHint.sample
  // is capped for display, pages[].issueIds is complete.
  const pagesByRule = new Map<string, string[]>();
  for (const p of report.pages ?? []) {
    for (const id of p.issueIds ?? []) {
      const list = pagesByRule.get(id) ?? [];
      if (list.length < SAMPLES) list.push(cleanUrl(p.url));
      pagesByRule.set(id, list);
    }
  }

  const hints: DigestHint[] = (report.hints ?? []).map((h) => {
    const fromHint = (h.sample ?? []).map(cleanUrl).filter(Boolean);
    const samples = [...new Set([...fromHint, ...(pagesByRule.get(h.id) ?? [])])].slice(0, h.siteLevel ? 0 : SAMPLES);
    const prev = prevReport ? (prevCounts.get(h.id) ?? 0) : null;
    const count = num(h.count);
    return {
      id: String(h.id),
      label: text(h.label, 160),
      severity: h.severity,
      group: h.group,
      category: h.category,
      categoryLabel: CATEGORY_LABELS[h.category] ?? text(h.category, 40),
      count,
      coverage: round1(num(h.coverage)),
      indexable: num(h.indexable),
      nonIndexable: num(h.nonIndexable),
      siteLevel: !!h.siteLevel,
      why: text(h.why, 600),
      how: text(h.how, 600),
      samples,
      previousCount: prev,
      trend: prev === null ? null : prev === 0 ? "new" : count < prev ? "better" : count > prev ? "worse" : "same",
    };
  });
  hints.sort((a, b) => rankScore(b, focus) - rankScore(a, focus) || a.id.localeCompare(b.id));

  const current = new Set(hints.map((h) => h.id));
  const resolved = prevReport
    ? (prevReport.hints ?? [])
        .filter((h) => !current.has(h.id))
        .map((h) => ({ id: String(h.id), label: text(h.label, 160), severity: h.severity, previousCount: num(h.count) }))
        .sort((a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] || b.previousCount - a.previousCount)
    : [];

  const cwvRows = (report.cwv ?? []).map((c) => ({
    url: cleanUrl(c.url),
    performance: numOrNull(c.performance),
    lcp: numOrNull(c.lcp),
    cls: numOrNull(c.cls),
    tbt: numOrNull(c.tbt),
  }));
  const measured = cwvRows.some((r) => r.performance !== null || r.lcp !== null);

  const prevMeta = opts.previous
    ? prevReport
      ? {
          siteHealth: numOrNull(prevReport.siteHealth),
          geoScore: numOrNull(prevReport.geoScore),
          pagesCrawled: numOrNull(prevReport.pagesCrawled),
          errors: numOrNull(prevReport.counts?.errors),
          warnings: numOrNull(prevReport.counts?.warnings),
          notices: numOrNull(prevReport.counts?.notices),
        }
      : (opts.previous.meta ?? null)
    : null;
  const previous = prevMeta && opts.previous ? { savedAt: opts.previous.savedAt, ...prevMeta } : null;

  const duration = num(report.crawl?.durationMs);
  const crawl = opts.config?.crawl;
  return {
    v: 1,
    domain: text(opts.domain || report.target, 200),
    generatedAt: String(report.generatedAt ?? ""),
    demo: !!report.demo,
    pagesCrawled: num(report.pagesCrawled),
    unread: unreadPages(report),
    leftOut: leftOutPages(report),
    siteHealth: num(report.siteHealth),
    geoScore: num(report.geoScore),
    grade: text(report.grade, 20),
    counts: { errors: num(report.counts?.errors), warnings: num(report.counts?.warnings), notices: num(report.counts?.notices) },
    buckets: {
      healthy: num(report.buckets?.healthy),
      broken: num(report.buckets?.broken),
      issues: num(report.buckets?.issues),
      redirects: num(report.buckets?.redirects),
      blocked: num(report.buckets?.blocked),
    },
    categories: (report.categories ?? []).map((c) => ({
      key: c.key,
      label: CATEGORY_LABELS[c.key] ?? text(c.label, 40),
      score: num(c.score),
      errors: num(c.errors),
      warnings: num(c.warnings),
      notices: num(c.notices),
    })),
    geoCategories: (report.geoCategories ?? []).map((c) => ({
      key: c.key,
      label: CATEGORY_LABELS[c.key] ?? text(c.label, 40),
      score: num(c.score),
      failed: num(c.failed),
      weight: num(c.weight),
    })),
    hints,
    resolved,
    aiBots: (report.aiBots ?? []).map((b) => ({
      bot: text(b.bot, 60),
      vendor: text(b.vendor, 60),
      kind: b.kind,
      critical: !!b.critical,
      allowed: !!b.allowed,
    })),
    llmsTxt: { found: !!report.llmsTxt?.found, valid: !!report.llmsTxt?.valid, fullFound: !!report.llmsTxt?.fullFound },
    cwv: {
      measured,
      rows: cwvRows.slice(0, 12),
      median: measured
        ? {
            performance: median(cwvRows.map((r) => r.performance)),
            lcp: median(cwvRows.map((r) => r.lcp)),
            cls: median(cwvRows.map((r) => r.cls)),
            tbt: median(cwvRows.map((r) => r.tbt)),
          }
        : null,
    },
    links: {
      orphans: num(report.internalLinks?.orphans),
      deadEnds: num(report.internalLinks?.deadEnds),
      maxDepth: num(report.internalLinks?.maxDepth),
      avgLinkScore: num(report.internalLinks?.avgLinkScore),
    },
    jsOnlyPages: num(report.jsDiff?.affected),
    images: { total: num(report.images?.total), missingAlt: num(report.images?.missingAlt) },
    previous,
    delta: previous
      ? {
          siteHealth: minus(num(report.siteHealth), previous.siteHealth),
          geoScore: minus(num(report.geoScore), previous.geoScore),
          errors: minus(num(report.counts?.errors), previous.errors),
          warnings: minus(num(report.counts?.warnings), previous.warnings),
          notices: minus(num(report.counts?.notices), previous.notices),
        }
      : null,
    methodology: {
      generatedAt: String(report.generatedAt ?? ""),
      pagesCrawled: num(report.pagesCrawled),
      jsRendered: !!report.crawl?.jsRendered,
      durationMs: duration > 0 ? duration : null,
      source: text(report.crawl?.source ?? "unknown", 20),
      tier: text(report.tier, 20),
      maxPages: crawl ? numOrNull(crawl.maxPages) : null,
      maxDepth: crawl ? numOrNull(crawl.maxDepth) : null,
      respectRobots: crawl ? !!crawl.respectRobots : null,
      includeSubdomains: crawl ? !!crawl.includeSubdomains : null,
      gscConnected: !!report.gscCoverage?.connected,
      cwvPages: cwvRows.length,
      aiVisibility: !!report.aiVisibility?.available,
    },
    focus,
    aiCitations: aiCitationsOf(report),
  };
}

/** The AI Visibility scopes' findings, short enough for a client report. */
function aiCitationsOf(report: AuditReport): AiCitationsDigest | null {
  const s = report.aiVisibility?.scopes;
  if (!s) return null;
  const pages = (s.pages ?? []).filter((p) => num(p.mentions) > 0);
  const sections = (s.sections ?? []).filter((x) => num(x.mentions) > 0);
  if (!s.summary && !pages.length && !sections.length) return null;
  return {
    market: text(`${s.market?.locationName ?? ""} · ${s.market?.languageCode ?? ""}`, 60),
    mentions: s.summary ? num(s.summary.mentions) : null,
    volume: s.summary ? num(s.summary.volume) : null,
    platforms: (s.summary?.platforms ?? []).map((p) => ({ platform: text(p.platform, 20), mentions: num(p.mentions) })),
    pages: pages.slice(0, 8).map((p) => ({ url: text(p.url, 300), mentions: num(p.mentions), volume: num(p.volume) })),
    sections: [...sections].sort((a, b) => num(b.mentions) - num(a.mentions)).slice(0, 6).map((x) => ({ path: text(x.path, 200), mentions: num(x.mentions), pages: num(x.pages) })),
    readNotCited: Array.isArray(s.readNotCited) ? s.readNotCited.length : null,
  };
}

/* ───────────────────────────── numbers ───────────────────────────── */

/** Every figure in a piece of text: "1,234", "59.5%", "-4", "2.5s". Hint ids like "4xx" are not figures. */
export function numbersIn(s: string): number[] {
  const out: number[] = [];
  const re = /(?<![\w.])[-+−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])[-+−]?\d+(?:\.\d+)?(?![\dxX])/g;
  for (const m of s.matchAll(re)) {
    const v = Number(m[0].replace(/,/g, "").replace("−", "-"));
    if (Number.isFinite(v)) out.push(Math.abs(v));
  }
  return out;
}

/**
 * Thresholds every SEO writer quotes (Core Web Vitals, title and description lengths, the 0–100
 * score scale). Quoting one is not inventing a fact about the site.
 */
const STANDARD_FIGURES = [0, 100, 2.5, 4, 0.1, 0.25, 200, 600, 90, 50, 75, 60, 160, 120, 155, 70, 3, 1.5, 2, 1];

/**
 * Strings in the digest that are names or addresses, not statements: their digits are never
 * figures a writer may quote. A sample URL such as /blog/2019/10-tips would otherwise make "10"
 * and "2019" look like facts about the site.
 */
const NOT_PROSE = new Set(["domain", "id", "samples", "url", "bot", "vendor", "kind", "key", "source", "tier", "focus"]);

/** The digest's own statements (rule labels, why, how, category labels, the grade). */
function proseStrings(d: AuditDigest): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key = ""): void => {
    if (typeof v === "string") {
      if (!NOT_PROSE.has(key) && key !== "generatedAt" && key !== "savedAt") out.push(v);
    } else if (Array.isArray(v)) for (const x of v) walk(x, key);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(d);
  return out;
}

/**
 * The figures a writer may quote: every number in the digest, numbers inside its rule texts
 * (thresholds such as "<200 words"), durations in seconds and minutes, page shares of the
 * crawl, and the standard thresholds. Never digits from a URL, an id or a crawler's name.
 */
export function digestNumbers(d: AuditDigest): number[] {
  const set = new Set<number>(STANDARD_FIGURES);
  const add = (v: unknown) => {
    if (typeof v === "number" && Number.isFinite(v)) {
      set.add(Math.abs(v));
      set.add(Math.round(Math.abs(v)));
    }
  };
  const walk = (v: unknown, key = ""): void => {
    if (typeof v === "number") add(v);
    else if (typeof v === "string" && (key === "generatedAt" || key === "savedAt")) {
      const t = Date.parse(v);
      if (Number.isFinite(t)) {
        const dt = new Date(t);
        add(dt.getUTCFullYear());
        add(dt.getUTCDate());
        add(dt.getUTCMonth() + 1);
      }
    } else if (Array.isArray(v)) for (const x of v) walk(x, key);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(d);
  for (const text of proseStrings(d)) for (const n of numbersIn(text)) add(n);
  if (d.methodology.durationMs) {
    add(d.methodology.durationMs / 1000);
    add(Math.round(d.methodology.durationMs / 60000));
  }
  const pages = d.pagesCrawled;
  if (pages > 0) {
    for (const n of [d.buckets.healthy, d.buckets.broken, d.buckets.issues, d.buckets.redirects, d.buckets.blocked, ...d.hints.map((h) => h.count)]) {
      add(round1((n / pages) * 100));
    }
  }
  for (const h of d.hints) if (h.previousCount !== null) add(h.count - h.previousCount);
  return [...set];
}

/* ───────────────────────────── claims ───────────────────────────── */

/**
 * Figures that are promises rather than measurements, which no audit can hold: a multiple ("2x",
 * "10×", "3 times"), a time frame ("within 3 months", "in 90 days", "24 hours"), money ("$5",
 * "25,000 dollars", "5k"), or a business outcome ("47 positions", "300 visitors", "12 leads",
 * "traffic"). The writer may only repeat one the digest's own rule texts state, word for word.
 */
const OUTCOME_UNIT =
  "minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|fortnights?|months?|quarters?|years?|yrs?|" +
  // "3 times" as a multiple ("3 times more visitors"), not as a count ("appears 3 times").
  "times(?=\\s+(?:more|less|fewer|higher|lower|faster|slower|greater|bigger|larger|better|as|over)\\b)|" +
  "fold|k|bn|mn|million|billion|thousand|dollars?|euros?|pounds?|rupees?|" +
  // Not "clicks": "3 clicks deep" is click depth, a measurement (narrative.ts checks it as one).
  "positions?|rankings?|visitors?|visits?|sessions?|leads?|impressions?|conversions?|sales|customers?|sign-?ups?|enquiries|inquiries|bookings?|orders?|traffic|revenue";
const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const MULTIPLE_RE = new RegExp(String.raw`(?<![\w.])(${NUMBER})\s?[x×](?![\w])`, "gi");
const MONEY_RE = new RegExp(String.raw`(?:[$€£¥₹]|\b(?:usd|eur|gbp|aud|cad|inr)\b)\s?(${NUMBER})`, "gi");
const OUTCOME_RE = new RegExp(String.raw`(?<![\w.])(${NUMBER})(?:\s|-)?(?:more\s|extra\s|additional\s|new\s|organic\s)?(${OUTCOME_UNIT})\b`, "gi");

/*
 * The same promises in words, which an AI writer reaches for once digits are refused: "double your
 * traffic", "triple the leads", "twice as many visitors", "tenfold", "within three months", "in a few
 * weeks", "overnight", "guaranteed rankings". Ordinary wording stays: "double-check the canonical",
 * "double quotes", "the title appears twice" are instructions and measurements, not promises.
 */
const OUTCOME_WORDS =
  "traffic|visitors?|visits?|sessions?|leads?|clicks?|impressions?|rankings?|positions?|conversions?|sales|revenue|customers?|sign-?ups?|enquiries|inquiries|bookings?|orders?|reach|visibility|growth";
const SPELLED = "a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a few|a couple of|several|some";
const WORD_PROMISE_RE = new RegExp(
  [
    String.raw`\b(?:double|doubles|doubled|doubling|triple|triples|tripled|tripling|quadruple|quadrupled|quadrupling)\s+(?:your|the|its|their|our|this|that)?\s*(?:\w+\s+)?(?:${OUTCOME_WORDS})\b`,
    String.raw`\b(?:twice|thrice)\s+(?:as\s+(?:many|much|fast|likely|often|high)|the\s+(?:${OUTCOME_WORDS}))\b`,
    String.raw`\b(?:two|three|four|five|ten|hundred)-?fold\b`,
    String.raw`\b(?:within|in|after|over)\s+(?:the\s+next\s+)?(?:${SPELLED})\s+(?:days?|weeks?|months?|quarters?|years?)\b`,
    String.raw`\bovernight\b`,
    String.raw`\bguarantee(?:d|s)?\b`,
  ].join("|"),
  "gi",
);

const claimValue = (raw: string) => String(Number(raw.replace(/,/g, "")));
const claimUnit = (raw: string) => raw.toLowerCase().replace(/-/g, "").replace(/s$/, "");

/** Every claim in a piece of text, normalized: "2x", "money:25000", "3 month", "47 position". */
export function claimsIn(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(MULTIPLE_RE)) out.push(`${claimValue(m[1])}x`);
  for (const m of s.matchAll(MONEY_RE)) out.push(`money:${claimValue(m[1])}`);
  for (const m of s.matchAll(OUTCOME_RE)) {
    const unit = claimUnit(m[2]);
    out.push(unit === "time" ? `${claimValue(m[1])}x` : `${claimValue(m[1])} ${unit}`);
  }
  for (const m of s.matchAll(WORD_PROMISE_RE)) out.push(`words:${m[0].toLowerCase().replace(/\s+/g, " ")}`);
  return out;
}

/** The claims the digest itself makes (in its rule texts): the only ones a writer may repeat. */
export function digestClaims(d: AuditDigest): string[] {
  return [...new Set(proseStrings(d).flatMap(claimsIn))];
}

/** Whether `value` is one of `allowed`, allowing for the rounding a writer does ("59.5" as "60"). */
export function isKnownNumber(value: number, allowed: number[]): boolean {
  return allowed.some((a) => Math.abs(a - value) <= (a >= 10 ? 0.5 : 0.05) || (a >= 1000 && Math.abs(a - value) / a < 0.01));
}

/* ───────────────────────────── prompt text ───────────────────────────── */

const yn = (b: boolean) => (b ? "yes" : "no");

/** The digest as compact text for the writer, its rules and samples marked as data. */
export function digestPrompt(d: AuditDigest, opts: { maxHints?: number; samples?: number } = {}): string {
  const maxHints = opts.maxHints ?? 24;
  const samples = opts.samples ?? 3;
  const lines: string[] = [];
  lines.push(`Site: ${d.domain}${d.demo ? " (sample data)" : ""}`);
  lines.push(`Audited: ${d.generatedAt.slice(0, 10)} · ${d.pagesCrawled} pages crawled · ${d.methodology.jsRendered ? "JavaScript rendered" : "HTML only (no JavaScript)"}`);
  lines.push(`Site Health: ${d.siteHealth}/100 (${d.grade}) · GEO (AI-search readiness): ${d.geoScore}/100`);
  if (d.unread) lines.push(`${unreadLine(d.unread, d.pagesCrawled)} (no answer, refused or a server error); the scores cover the others`);
  if (d.leftOut) lines.push(`${leftOutLine(d.leftOut)}; the scores don't cover them`);
  lines.push(`Issues: ${d.counts.errors} errors, ${d.counts.warnings} warnings, ${d.counts.notices} notices`);
  lines.push(
    `Pages: ${d.buckets.healthy} healthy, ${d.buckets.issues} with issues, ${d.buckets.broken} broken, ${d.buckets.redirects} redirects, ${d.buckets.blocked} blocked`,
  );
  if (d.previous && d.delta) {
    const sign = (v: number | null) => (v === null ? "n/a" : v > 0 ? `+${v}` : `${v}`);
    lines.push(
      `Previous audit ${d.previous.savedAt.slice(0, 10)}: Site Health ${d.previous.siteHealth ?? "n/a"} (change ${sign(d.delta.siteHealth)}), GEO ${d.previous.geoScore ?? "n/a"} (change ${sign(d.delta.geoScore)}), errors ${d.previous.errors ?? "n/a"} (change ${sign(d.delta.errors)}), warnings ${d.previous.warnings ?? "n/a"} (change ${sign(d.delta.warnings)})`,
    );
    if (d.resolved.length) lines.push(`Fixed since then: ${d.resolved.slice(0, 8).map((r) => `${r.label} [${r.id}] (was ${r.previousCount} pages)`).join("; ")}`);
  }
  lines.push(`SEO categories: ${d.categories.map((c) => `${c.label} ${c.score}`).join(", ") || "none"}`);
  lines.push(`GEO categories: ${d.geoCategories.map((c) => `${c.label} ${c.score}`).join(", ") || "none"}`);
  const blocked = d.aiBots.filter((b) => !b.allowed);
  lines.push(
    `AI crawlers blocked in robots.txt: ${blocked.length ? blocked.map((b) => `${b.bot} (${b.vendor}, ${b.kind}${b.critical ? ", critical" : ""})`).join(", ") : "none"}`,
  );
  lines.push(`llms.txt: ${d.llmsTxt.found ? (d.llmsTxt.valid ? "present and valid" : "present but invalid") : "missing"}; llms-full.txt: ${yn(d.llmsTxt.fullFound)}`);
  lines.push(
    `Internal links: ${d.links.orphans} orphan pages, ${d.links.deadEnds} dead ends, max click depth ${d.links.maxDepth}; pages whose content only appears after JavaScript: ${d.jsOnlyPages}`,
  );
  if (d.cwv.measured && d.cwv.median) {
    const m = d.cwv.median;
    lines.push(
      `Core Web Vitals (lab, ${d.cwv.rows.length} pages, medians): performance ${m.performance ?? "n/a"}, LCP ${m.lcp ?? "n/a"} s, CLS ${m.cls ?? "n/a"}, TBT ${m.tbt ?? "n/a"} ms`,
    );
  } else {
    lines.push("Core Web Vitals: not measured in this audit");
  }
  if (d.focus.length) lines.push(`User's focus areas: ${d.focus.join(", ")}`);
  lines.push("");
  lines.push(`Issues (hint id in brackets; the only ids you may use), most important first:`);
  for (const h of d.hints.slice(0, maxHints)) {
    const reach = h.siteLevel ? "site-wide" : `${h.count} pages (${h.coverage}%)`;
    const trend = h.trend ? ` · vs previous: ${h.trend}${h.previousCount ? ` (was ${h.previousCount})` : ""}` : "";
    lines.push(`- [${h.id}] ${h.severity.toUpperCase()} · ${h.categoryLabel} · ${h.label} · ${reach}${trend}`);
    lines.push(`  why: ${h.why}`);
    lines.push(`  fix: ${h.how}`);
    if (h.samples.length && samples > 0) lines.push(`  e.g. ${h.samples.slice(0, samples).join("  ")}`);
  }
  if (d.hints.length > maxHints) lines.push(`(${d.hints.length - maxHints} lower-priority issues not listed)`);
  return lines.join("\n");
}
