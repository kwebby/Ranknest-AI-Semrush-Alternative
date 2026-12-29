/**
 * The fixed words of a client report (section titles, table headers, units), in English. When a
 * report is written in another language the AI writer returns them translated alongside the
 * narrative (narrative.ts), checked like the rest: plain short strings, no figures.
 *
 * Pure.
 */

export const REPORT_LABELS = {
  coverEyebrow: "Website audit",
  coverSubtitle: "Technical SEO health and readiness for AI search",
  preparedFor: "Prepared for",
  preparedBy: "Prepared by",
  date: "Date",
  executiveSummary: "Executive summary",
  siteHealth: "Site health",
  aiReadiness: "AI-search readiness",
  pagesCrawled: "Pages crawled",
  errors: "Errors",
  warnings: "Warnings",
  notices: "Notices",
  sinceLast: "since the last audit",
  unchanged: "No change",
  seoCategories: "SEO categories",
  geoCategories: "AI-search (GEO) categories",
  fixedSinceLast: "Fixed since the last audit",
  more: "more",
  keyFindings: "Key findings",
  keyFindingsIntro: "The changes that matter most, in order of priority.",
  whatWeFound: "What we found",
  whyItMatters: "Why it matters",
  howToFix: "How to fix",
  affectedPages: "Affected pages",
  pages: "pages",
  page: "page",
  ofPagesChecked: "of the pages checked",
  siteWide: "Site-wide",
  newSinceLast: "New since the last audit",
  previously: "previously",
  impact: "Impact",
  effort: "Effort",
  high: "High",
  medium: "Medium",
  low: "Low",
  small: "Small",
  large: "Large",
  error: "Error",
  warning: "Warning",
  notice: "Notice",
  aiCrawlers: "AI crawler access",
  crawler: "Crawler",
  company: "Company",
  usedFor: "Used for",
  access: "Access",
  allowed: "Allowed",
  blocked: "Blocked",
  critical: "Critical",
  search: "Search answers",
  user: "User requests",
  training: "Model training",
  llmsTxt: "llms.txt",
  llmsPresent: "llms.txt published",
  llmsValid: "Follows the llms.txt format",
  llmsFull: "llms-full.txt published",
  yes: "Yes",
  no: "No",
  performance: "Performance",
  coreWebVitals: "Core Web Vitals (lab data, medians)",
  performanceScore: "Performance score",
  good: "Good",
  needsWork: "Needs work",
  poor: "Poor",
  url: "URL",
  roadmap: "Roadmap",
  roadmapIntro: "What to do, in order.",
  now: "Now",
  next: "Next",
  later: "Later",
  nowHint: "Highest impact or quickest",
  nextHint: "Plan in next",
  laterHint: "Larger or ongoing work",
  questions: "Questions about this report",
  appendix: "Appendix",
  allIssues: "All issues",
  methodology: "Methodology",
  severity: "Severity",
  issue: "Issue",
  category: "Category",
  coverage: "Coverage",
  auditDate: "Audit date",
  rendering: "Rendering",
  jsRendered: "JavaScript rendered in a headless browser",
  htmlOnly: "HTML only (no JavaScript)",
  crawlTime: "Crawl time",
  crawlLimits: "Crawl limits",
  maxDepth: "depth",
  robotsTxt: "robots.txt",
  respected: "Respected",
  ignored: "Ignored",
  subdomains: "Subdomains",
  included: "Included",
  excluded: "Excluded",
  searchConsole: "Search Console data",
  connected: "Connected",
  notConnected: "Not connected",
  notMeasured: "Not measured",
  unknown: "Unknown",
  scoring: "Scoring",
  scoringText: "Both scores run from 0 to 100. Each issue lowers them by its severity and by the share of pages it affects.",
  excellent: "Excellent",
  fair: "Fair",
  criticalGrade: "Critical",
  sampleData: "Sample data",
  aiCitations: "Where AI answers cite the site",
  citedMentions: "Cited mentions",
  aiSearchVolume: "AI search volume",
  aiOverviews: "Google AI Overviews",
  chatGpt: "ChatGPT",
  mostCitedPages: "Most-cited pages",
  citedFolders: "Most-cited folders",
  folder: "Folder",
  mentions: "Mentions",
  readNotCited: "Pages ChatGPT read but didn't cite",
  searchEngines: "Search engines",
  searchEnginesIntro: "Clicks and impressions from Google and Bing for the same 28 days.",
  searchEngine: "Search engine",
  clicks: "Clicks",
  impressions: "Impressions",
  bingShare: "Bing's share of clicks",
  whatStandsOut: "What stands out",
  madeWith: "Made with RanknestAI",
  pageOf: "of",
  pageWord: "Page",
} as const;

export type ReportLabelKey = keyof typeof REPORT_LABELS;
export type ReportLabels = Record<ReportLabelKey, string>;

/** English, with any checked translations laid over it. */
export function labelsWith(translated: Partial<Record<string, string>> | null | undefined): ReportLabels {
  const out: Record<string, string> = { ...REPORT_LABELS };
  if (translated) {
    for (const [k, v] of Object.entries(translated)) {
      if (k in REPORT_LABELS && typeof v === "string" && v.trim()) out[k] = v;
    }
  }
  return out as ReportLabels;
}

/** Names that stay as they are in every language. */
export const UNTRANSLATED_LABELS: ReadonlySet<string> = new Set(["madeWith", "llmsTxt", "aiOverviews", "chatGpt"]);

/** The English labels a writer is asked to translate. */
export function translatableLabels(): Record<string, string> {
  return Object.fromEntries(Object.entries(REPORT_LABELS).filter(([k]) => !UNTRANSLATED_LABELS.has(k)));
}

/**
 * A translated label as the template will print it, or null when it does not look like one: too
 * long, markup, or a figure the English label does not have (scoringText's "0 to 100" may stay).
 */
export function cleanLabel(key: string, v: unknown): string | null {
  if (!(key in REPORT_LABELS) || UNTRANSLATED_LABELS.has(key) || typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/[*_`#<>{}]/g, "").replace(/\s+/g, " ").trim();
  const english = REPORT_LABELS[key as ReportLabelKey];
  const max = Math.max(60, english.length * 3);
  if (!s || s.length > max) return null;
  const figures = s.match(/\d+/g) ?? [];
  const allowed = new Set(english.match(/\d+/g) ?? []);
  if (figures.some((f) => !allowed.has(f))) return null;
  return s;
}
