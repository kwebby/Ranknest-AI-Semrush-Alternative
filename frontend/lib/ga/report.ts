/**
 * Builds the Google Analytics half of the app: traffic totals, channels, and the
 * AI / social / referral breakdowns for one Search Console property.
 *
 * The user never picks a GA4 property — we match it automatically by comparing the
 * host of the Search Console site against the hosts of every GA4 web stream the token
 * can see (see matchGaProperty). That means a GA report is addressed by siteUrl, the
 * same key the rest of the app uses.
 *
 * Everything that can go wrong here is a *configuration* problem the user has to fix
 * in Google, not a bug, so failures return a typed `{ ok: false, reason, message }`
 * instead of throwing — the UI renders the message and the route still answers 200.
 * `api_disabled` is detected by sniffing Google's error text, because the Admin/Data
 * APIs answer 403 with a prose message rather than a machine-readable code.
 *
 * Results are cached in the GSC store keyed by (siteUrl, range) and reused until they
 * go stale (24h), unless the caller passes { force: true }.
 *
 * Server-only.
 */

import { getAccessToken } from "@/lib/gsc/google";
import { readTokens, readGa, saveGa, isStale } from "@/lib/gsc/store";
import { isConnected } from "@/lib/gsc/service";
import { propertyDisplayName, pctChange } from "@/lib/gsc/core";
import { rangeWindows } from "@/lib/gsc/ranges";
import type { RangeKey } from "@/lib/gsc/types";
import { listGaProperties, listGaStreamHosts, runGaReport, type GaRow } from "@/lib/ga/api";
import {
  isAiSource,
  isSocialSource,
  mergeDetection,
  sourceBrand,
  AI_ASSISTANT_MEDIUM,
  AI_SOURCE_PATTERN,
  SOCIAL_SOURCE_PATTERN,
  type AiDetection,
  type SourceBrand,
} from "@/lib/ga/sources";

const API_DISABLED_MESSAGE =
  "The Google Analytics Data/Admin API isn't enabled in your Google Cloud project. Enable it (console.cloud.google.com → APIs & Services → Library), then retry.";

export type GaFailureReason = "not_connected" | "no_scope" | "api_disabled" | "no_property" | "error";

export type GaSourceRow = {
  source: string;
  sessions: number;
  totalUsers: number;
  engagementRate: number;
  keyEvents: number;
};

export type GaBrandedSourceRow = GaSourceRow & {
  brand: SourceBrand | null;
  /** Only set on AI rows. Absent on older cached reports. */
  detection?: AiDetection;
};

/**
 * How the AI list was arrived at, so the UI can say which it is instead of implying
 * Google vouched for every row.
 *
 * `googleLabelQueried` false means the medium filter itself was refused — a different
 * situation from a window Google simply put no label on, and the two must not print the
 * same sentence.
 */
export type GaAiClassification = {
  googleLabelQueried: boolean;
  googleLabelSeen: boolean;
  googleSessions: number;
  /** False when the landing-page table was built from our pattern alone. */
  googlePagesQueried?: boolean;
};

export type GaChannelRow = {
  channel: string;
  sessions: number;
  totalUsers: number;
  engagementRate: number;
  keyEvents: number;
};

export type GaPageRow = {
  page: string;
  total: number;
  sources: { source: string; sessions: number }[];
};

export type GaReport =
  | { ok: false; reason: GaFailureReason; message: string }
  | {
      ok: true;
      gaProperty: { id: string; displayName: string };
      range: RangeKey;
      generatedAt: string;
      totals: {
        sessions: number;
        totalUsers: number;
        engagementRate: number;
        keyEvents: number;
        screenPageViews: number;
      };
      /** % change vs the immediately preceding window of the same length. */
      delta: { sessions: number; totalUsers: number; engagementRate: number; keyEvents: number };
      daily: { date: string; sessions: number; users: number }[];
      channels: GaChannelRow[];
      social: GaBrandedSourceRow[];
      ai: GaBrandedSourceRow[];
      /** Absent on older cached reports — treat as "unknown", not "false". */
      aiClassification?: GaAiClassification;
      referrals: GaBrandedSourceRow[];
      aiPages: GaPageRow[];
      socialPages: GaPageRow[];
      referralPages: GaPageRow[];
    };

/** Only successful reports are ever cached, so the cache is typed to that branch. */
type GaReportOk = Extract<GaReport, { ok: true }>;

const sourceFilter = (pattern: string) => ({
  filter: {
    fieldName: "sessionSource",
    stringFilter: { matchType: "PARTIAL_REGEXP", value: pattern },
  },
});

/** GA4's own AI-assistant marker, set on sessionMedium since 2026-05-13. */
const aiMediumFilter = {
  filter: {
    fieldName: "sessionMedium",
    stringFilter: { matchType: "EXACT", value: AI_ASSISTANT_MEDIUM, caseSensitive: false },
  },
};

/**
 * Everything either Google or we call an AI assistant. Google's list is unpublished and
 * demonstrably narrower than ours (Perplexity, you.com, poe.com, mistral and meta.ai are
 * named in no Google doc), and the label does not exist on data collected before
 * 2026-05-13 — so the union is the only honest answer, not belt-and-braces.
 */
const aiUnionFilter = {
  orGroup: { expressions: [aiMediumFilter, sourceFilter(AI_SOURCE_PATTERN)] },
};

const channelFilter = (channel: string) => ({
  filter: {
    fieldName: "sessionDefaultChannelGroup",
    stringFilter: { matchType: "EXACT", value: channel },
  },
});

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");
const named = (...names: string[]) => names.map((name) => ({ name }));

/** Did the saved Google grant include analytics.readonly? */
async function analyticsScopeGranted(): Promise<boolean> {
  const tokens = await readTokens();
  return (tokens?.scope ?? "").includes("/auth/analytics");
}

/** Google reports a disabled API as prose, not a code — sniff for it. */
function isApiDisabled(message: string): boolean {
  return /SERVICE_DISABLED|has not been used in project|is disabled|accessNotConfigured/i.test(message);
}

/**
 * The GA4 property whose web stream serves this Search Console site.
 * "disabled" means the Admin API itself is off in the Cloud project.
 */
async function matchGaProperty(
  token: string,
  siteUrl: string,
): Promise<{ id: string; displayName: string } | "disabled" | null> {
  let properties;
  try {
    properties = await listGaProperties(token);
  } catch (err) {
    if (isApiDisabled((err as Error).message)) return "disabled";
    throw err;
  }

  const wanted = bareHost(propertyDisplayName(siteUrl));
  for (const property of properties) {
    const hosts = await listGaStreamHosts(token, property.property);
    if (hosts.some((host) => bareHost(host) === wanted)) {
      return { id: property.property, displayName: property.displayName };
    }
  }
  return null;
}

/** "20260729" → "2026-07-29"; anything else is passed through untouched. */
function isoDate(gaDate: string): string {
  return gaDate.length === 8 ? `${gaDate.slice(0, 4)}-${gaDate.slice(4, 6)}-${gaDate.slice(6, 8)}` : gaDate;
}

/** Roll (landingPage, sessionSource, sessions) rows up into a page-first tree. */
function pagesBySource(rows: GaRow[]): GaPageRow[] {
  const byPage = new Map<string, { total: number; sources: Map<string, number> }>();
  for (const row of rows) {
    const [page, source] = row.dims;
    const sessions = row.metrics[0];
    if (sessions <= 0) continue;
    const entry = byPage.get(page) ?? { total: 0, sources: new Map<string, number>() };
    entry.total += sessions;
    entry.sources.set(source, (entry.sources.get(source) ?? 0) + sessions);
    byPage.set(page, entry);
  }
  return [...byPage.entries()]
    .map(([page, entry]) => ({
      page,
      total: entry.total,
      sources: [...entry.sources.entries()]
        .map(([source, sessions]) => ({ source, sessions }))
        .sort((a, b) => b.sessions - a.sessions),
    }))
    .sort((a, b) => b.total - a.total);
}

export async function buildGaReport(
  siteUrl: string,
  range: RangeKey,
  opts: { force?: boolean } = {},
): Promise<GaReport> {
  if (!opts.force) {
    const cached = await readGa<GaReportOk>(siteUrl, range);
    if (cached && !isStale(cached)) return cached;
  }

  if (!(await isConnected())) {
    return { ok: false, reason: "not_connected", message: "Connect Google on the Properties page first." };
  }
  if (!(await analyticsScopeGranted())) {
    return {
      ok: false,
      reason: "no_scope",
      message:
        "Your Google login hasn't granted Analytics access. Reconnect (Properties → Disconnect → Authorize).",
    };
  }

  // isConnected() above already refreshed and proved a token exists
  const token = (await getAccessToken())!;

  let matched: { id: string; displayName: string } | "disabled" | null;
  try {
    matched = await matchGaProperty(token, siteUrl);
  } catch (err) {
    const message = (err as Error).message;
    if (isApiDisabled(message)) return { ok: false, reason: "api_disabled", message: API_DISABLED_MESSAGE };
    return { ok: false, reason: "error", message };
  }
  if (matched === "disabled") {
    return { ok: false, reason: "api_disabled", message: API_DISABLED_MESSAGE };
  }
  if (!matched) {
    return {
      ok: false,
      reason: "no_property",
      message: `No GA4 property is linked to ${propertyDisplayName(siteUrl)}. Create/connect a GA4 web stream for this domain.`,
    };
  }

  const window = rangeWindows(range);
  const baseMetrics = named("sessions", "totalUsers", "engagementRate", "keyEvents");

  let currentTotals: GaRow[];
  let previousTotals: GaRow[];
  let channelRows: GaRow[];
  let sourceRows: GaRow[];
  let dailyRows: GaRow[];
  let aiPageRows: GaRow[];
  let socialPageRows: GaRow[];
  let referralRows: GaRow[];
  let referralPageRows: GaRow[];
  /** null = the medium filter was refused, which is NOT the same as "no AI traffic". */
  let googleAiRows: GaRow[] | null;
  /** Cleared if the landing-page union filter had to fall back to the pattern alone. */
  let aiPagesUsedUnion = true;

  try {
    [
      currentTotals,
      previousTotals,
      channelRows,
      sourceRows,
      dailyRows,
      aiPageRows,
      socialPageRows,
      referralRows,
      referralPageRows,
      googleAiRows,
    ] = await Promise.all([
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        metrics: named("sessions", "totalUsers", "engagementRate", "keyEvents", "screenPageViews"),
      }),
      runGaReport(token, matched.id, { dateRanges: [window.prev], metrics: baseMetrics }),
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("sessionDefaultChannelGroup"),
        metrics: baseMetrics,
        limit: 50,
      }),
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("sessionSource"),
        metrics: baseMetrics,
        limit: 500,
      }),
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("date"),
        metrics: named("sessions", "totalUsers"),
        limit: 500,
      }),
      // The union of Google's label and our own classifier. If GA4 rejects the orGroup
      // (an older API surface, a field name it doesn't know) fall back to the pattern
      // alone rather than losing the AI landing pages entirely — all nine calls share
      // one Promise.all, so an unhandled rejection blanks the whole report.
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("landingPage", "sessionSource"),
        metrics: named("sessions"),
        limit: 1000,
        dimensionFilter: aiUnionFilter,
      }).catch(() => {
        aiPagesUsedUnion = false;
        return runGaReport(token, matched.id, {
          dateRanges: [window.cur],
          dimensions: named("landingPage", "sessionSource"),
          metrics: named("sessions"),
          limit: 1000,
          dimensionFilter: sourceFilter(AI_SOURCE_PATTERN),
        });
      }),
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("landingPage", "sessionSource"),
        metrics: named("sessions"),
        limit: 1000,
        dimensionFilter: sourceFilter(SOCIAL_SOURCE_PATTERN),
      }),
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("sessionSource"),
        metrics: baseMetrics,
        limit: 300,
        dimensionFilter: channelFilter("Referral"),
      }),
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("landingPage", "sessionSource"),
        metrics: named("sessions"),
        limit: 1000,
        dimensionFilter: channelFilter("Referral"),
      }),
      // Which sources GA4 ITSELF marked ai-assistant. Separate from the top-500
      // sessionSource list on purpose: an assistant that sits below that cut would
      // otherwise be invisible, and adding an orderBys to the shared call would change
      // which rows survive it for the social and referral lists too.
      runGaReport(token, matched.id, {
        dateRanges: [window.cur],
        dimensions: named("sessionSource"),
        metrics: baseMetrics,
        limit: 300,
        dimensionFilter: aiMediumFilter,
      }).catch(() => null),
    ]);
  } catch (err) {
    const message = (err as Error).message;
    if (isApiDisabled(message)) return { ok: false, reason: "api_disabled", message: API_DISABLED_MESSAGE };
    return { ok: false, reason: "error", message };
  }

  const cur = currentTotals[0]?.metrics ?? [0, 0, 0, 0, 0];
  const prev = previousTotals[0]?.metrics ?? [0, 0, 0, 0];

  const totals = {
    sessions: cur[0],
    totalUsers: cur[1],
    engagementRate: cur[2],
    keyEvents: cur[3],
    screenPageViews: cur[4],
  };
  const delta = {
    sessions: pctChange(prev[0], cur[0]),
    totalUsers: pctChange(prev[1], cur[1]),
    engagementRate: pctChange(prev[2], cur[2]),
    keyEvents: pctChange(prev[3], cur[3]),
  };

  const channels: GaChannelRow[] = channelRows
    .map((row) => ({
      channel: row.dims[0] || "(unassigned)",
      sessions: row.metrics[0],
      totalUsers: row.metrics[1],
      engagementRate: row.metrics[2],
      keyEvents: row.metrics[3],
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const allSources: GaSourceRow[] = sourceRows.map((row) => ({
    source: row.dims[0],
    sessions: row.metrics[0],
    totalUsers: row.metrics[1],
    engagementRate: row.metrics[2],
    keyEvents: row.metrics[3],
  }));

  const social = allSources
    .filter((row) => isSocialSource(row.source))
    .map((row) => ({ ...row, brand: sourceBrand(row.source) }))
    .sort((a, b) => b.sessions - a.sessions);

  /**
   * The AI list is the union of two disagreeing authorities, keyed by source so a source
   * both of them recognise appears once and its sessions are counted once.
   *
   * For a source in both, the numbers come from `allSources` — the source's full row —
   * not from the medium-filtered row, which is only the ai-assistant slice of it. That
   * keeps the figures identical to what this report showed before GA4 had a label, so
   * upgrading doesn't silently move anyone's numbers.
   */
  const googleAiSources = new Map<string, GaSourceRow>();
  for (const row of googleAiRows ?? []) {
    const source = row.dims[0];
    if (!source) continue;
    googleAiSources.set(source, {
      source,
      sessions: row.metrics[0],
      totalUsers: row.metrics[1],
      engagementRate: row.metrics[2],
      keyEvents: row.metrics[3],
    });
  }

  // When the medium call failed we never learned what Google thinks, so every row is
  // "unknown" rather than "ranknest" — the latter would assert that GA4 looked and did
  // not tag it, which is exactly what we failed to find out.
  const googleAnswered = googleAiRows !== null;

  const aiBySource = new Map<string, GaBrandedSourceRow>();
  for (const row of allSources) {
    if (!isAiSource(row.source)) continue;
    aiBySource.set(row.source, {
      ...row,
      brand: sourceBrand(row.source),
      detection: googleAnswered ? mergeDetection(googleAiSources.has(row.source), true) : "unknown",
    });
  }
  for (const [source, row] of googleAiSources) {
    if (aiBySource.has(source)) continue;
    aiBySource.set(source, { ...row, brand: sourceBrand(source), detection: "google" });
  }

  const ai = [...aiBySource.values()].sort((a, b) => b.sessions - a.sessions);

  const aiClassification: GaAiClassification = {
    googleLabelQueried: googleAnswered,
    googleLabelSeen: googleAiSources.size > 0,
    googleSessions: [...googleAiSources.values()].reduce((sum, r) => sum + r.sessions, 0),
    // The landing-page query is a separate call with its own fallback, so the two tables
    // on the AI screen can be built from different filters. Recorded rather than assumed,
    // because otherwise the note above one table would describe a state the other is not in.
    googlePagesQueried: aiPagesUsedUnion,
  };

  const referrals = referralRows
    .map((row) => ({
      source: row.dims[0],
      brand: sourceBrand(row.dims[0]),
      sessions: row.metrics[0],
      totalUsers: row.metrics[1],
      engagementRate: row.metrics[2],
      keyEvents: row.metrics[3],
    }))
    .filter((row) => row.sessions > 0)
    .sort((a, b) => b.sessions - a.sessions);

  const daily = dailyRows
    .map((row) => ({ date: isoDate(row.dims[0]), sessions: row.metrics[0], users: row.metrics[1] }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const report: GaReportOk = {
    ok: true,
    gaProperty: matched,
    range,
    generatedAt: new Date().toISOString(),
    totals,
    delta,
    daily,
    channels,
    social,
    ai,
    aiClassification,
    referrals,
    aiPages: pagesBySource(aiPageRows),
    socialPages: pagesBySource(socialPageRows),
    referralPages: pagesBySource(referralPageRows),
  };

  await saveGa(siteUrl, range, report);
  return report;
}
