/**
 * The last N hours of Search traffic, from the Search Analytics API's hourly breakdown.
 *
 * Google shipped this in April 2025 as two additions to searchAnalytics.query: a HOUR
 * dimension and a HOURLY_ALL dataState. The reference says HOURLY_ALL "should be used
 * when grouping by the HOUR API dimension" — "should", not "must", and Google documents
 * no error for the pair being wrong — so we always send them together and treat any
 * rejection defensively rather than matching on a message that isn't published.
 *
 * Three things about the response are easy to get wrong, and all three are handled here:
 *
 *  1. The hour key is a full ISO-8601 offset date-time ("2026-09-07T13:00:00-07:00"),
 *     NOT an integer 0-23. It is parsed to an absolute instant so the UI can render it
 *     in the viewer's zone; Search Console's own 24-hour view does the same, which is
 *     why our numbers would otherwise appear shifted against it.
 *  2. The offset is Pacific and therefore seasonal (-07:00 in summer, -08:00 in winter).
 *     A DST day has 23 or 25 hours, so nothing here assumes 24 rows or keys by
 *     hour-of-day — the grid is built from absolute instants.
 *  3. Google OMITS hours with no data, and publishes with a few hours' lag. Zero-filling
 *     naively turns that lag into a cliff of real-looking zeros, so `completeThrough`
 *     marks where the numbers stop being final and every slot past it is `partial`.
 *
 * Never throws: this feeds a dashboard panel, and a Google outage or a revoked token
 * must degrade to an empty panel with a reason, not a 500.
 */

import { getAccessToken, searchAnalyticsRaw } from "@/lib/gsc/google";
import type { HourlyPoint, HourlyTraffic, SearchAnalyticsMetadata, SearchAnalyticsRow } from "@/lib/gsc/types";

const HOUR_MS = 3_600_000;
/** Google returns up to 10 days of hourly data; past that the request is pointless. */
const MAX_HOURS = 10 * 24;

const empty = (status: HourlyTraffic["status"], message?: string): HourlyTraffic => ({
  status,
  points: [],
  completeThrough: null,
  timeZone: "America/Los_Angeles",
  ...(message ? { message } : {}),
});

/**
 * A Date as YYYY-MM-DD in Pacific time, which is the zone startDate/endDate are read in.
 *
 * Built from formatToParts rather than a locale format string: `toLocaleDateString`
 * with a locale like "en-CA" silently falls back to en-US on a small-ICU build and
 * yields "09/07/2026", which Google then rejects as a malformed date. Parts are
 * locale-independent, so reassembling them is safe everywhere.
 */
function pacificYmd(at: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const ymd = `${get("year")}-${get("month")}-${get("day")}`;
    return /^\d{4}-\d{2}-\d{2}$/.test(ymd) ? ymd : "";
  } catch {
    // only an invalid timeZone throws; keep the caller's failure path simple
    return "";
  }
}

/** Parse "2026-09-07T13:00:00-07:00" to epoch ms, or null if it isn't that shape. */
function parseHourKey(key: string | undefined): number | null {
  if (!key) return null;
  // Require the offset Google documents (YYYY-MM-DDThh:mm:ss[+|-]hh:mm). Without it
  // Date.parse would silently read the string as UTC and shift every point 7-8 hours.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:\d{2}|Z)$/.test(key.trim())) return null;
  const ms = Date.parse(key.trim());
  return Number.isFinite(ms) ? ms : null;
}

function toPoints(rows: SearchAnalyticsRow[]): { key: string; epochMs: number; row: SearchAnalyticsRow }[] {
  const out: { key: string; epochMs: number; row: SearchAnalyticsRow }[] = [];
  for (const row of rows) {
    const key = row.keys?.[0];
    const epochMs = parseHourKey(key);
    if (key && epochMs !== null) out.push({ key, epochMs, row });
  }
  return out.sort((a, b) => a.epochMs - b.epochMs);
}

/**
 * Where the numbers stop being final.
 *
 * The field is present only when the range actually contains incomplete points, and it
 * arrives as `firstIncompleteHour` on the wire even though the reference table calls it
 * `first_incomplete_hour` — read both, because missing it means charting hours Google is
 * still collecting as if they were settled. On this property that was a real difference:
 * the last five hours read 17 and 12 impressions against ~1,300 for the hours before
 * them, purely because Google hadn't finished processing them.
 *
 * When it is genuinely absent we do NOT conclude everything is final — Google publishes
 * with a lag of "a few hours" and simply omits the hours it hasn't processed, so the
 * newest row we received is the last hour we can vouch for.
 */
function completeThroughOf(
  metadata: SearchAnalyticsMetadata | undefined,
  newestReturned: number | null,
): number | null {
  const firstIncomplete = parseHourKey(
    metadata?.firstIncompleteHour ?? metadata?.first_incomplete_hour,
  );
  if (firstIncomplete !== null) return firstIncomplete - HOUR_MS;
  return newestReturned;
}

export async function getHourlyTraffic(
  siteUrl: string,
  opts: { hours?: number } = {},
): Promise<HourlyTraffic> {
  const hours = Math.max(1, Math.min(MAX_HOURS, Math.floor(opts.hours ?? 24)));

  // getAccessToken() throws on a failed refresh grant (revoked token, password change,
  // six months idle) and on a network failure — normal when the computer
  // is offline — so it cannot sit outside the guard.
  let token: string | null = null;
  try {
    token = await getAccessToken();
  } catch {
    token = null;
  }
  if (!token) return empty("not_connected", "Connect Google on the Properties page first.");

  const now = new Date();
  // The API takes plain PT dates; hour granularity comes only from the dimension. Ask
  // for one extra day so a window that straddles midnight PT is fully covered.
  const endDate = pacificYmd(now);
  const startDate = pacificYmd(new Date(now.getTime() - (hours + 24) * HOUR_MS));
  if (!endDate || !startDate) {
    return empty("failed", "Could not resolve the Pacific date range for hourly data.");
  }

  let rows: SearchAnalyticsRow[];
  let metadata: SearchAnalyticsMetadata | undefined;
  try {
    ({ rows, metadata } = await searchAnalyticsRaw(token, siteUrl, {
      startDate,
      endDate,
      dimensions: ["HOUR"],
      dataState: "HOURLY_ALL",
      // Well clear of the range rather than snug against it. A 240-hour request spans 12
      // Pacific dates, which is 288 slots — 289 when the span contains a fall-back day —
      // so a limit of exactly 288 would silently drop a row, and the API sorts by clicks,
      // so the row lost would be a quiet hour in the middle of the chart. Asking for more
      // than we can possibly need costs nothing.
      rowLimit: 5000,
    }));
  } catch (err) {
    const status = (err as { status?: number }).status;
    const body = (err as { body?: string }).body ?? (err as Error).message;
    // Only treat a 400 as "this property can't do hourly" when Google's body actually
    // names the dimension or dataState. searchAnalytics.query 400s for plenty of
    // mundane reasons, and relabelling those as "unsupported" would hide real bugs.
    if (status === 400 && /HOUR|hourly|dataState|dimension/i.test(body)) {
      return empty("unsupported", "Google doesn't offer hourly data for this property.");
    }
    if (status === 429 || /quota/i.test(body)) {
      return empty("failed", "Search Console quota exceeded — try again in a few minutes.");
    }
    return empty("failed", (err as Error).message);
  }

  const parsed = toPoints(rows);
  if (!parsed.length) {
    // A valid request that returned nothing: no traffic in the window, not a failure.
    return { ...empty("ok"), completeThrough: null };
  }

  const newest = parsed[parsed.length - 1].epochMs;
  const completeThrough = completeThroughOf(metadata, newest);

  // Build the grid from absolute instants, and clamp it at BOTH ends to hours Google
  // actually returned. Running to "now" would manufacture zeros out of the publication
  // lag; running back past the oldest row would manufacture them out of the retention
  // window. Either reads as a traffic collapse rather than as missing data. Gaps in the
  // middle are still zero-filled — there a missing row genuinely means no traffic.
  const oldest = parsed[0].epochMs;
  const first = Math.max(newest - (hours - 1) * HOUR_MS, oldest);
  const byHour = new Map(parsed.map((p) => [p.epochMs, p]));
  const points: HourlyPoint[] = [];
  for (let at = first; at <= newest; at += HOUR_MS) {
    const hit = byHour.get(at);
    const partial = completeThrough === null ? true : at > completeThrough;
    if (hit) {
      points.push({
        key: hit.key,
        epochMs: at,
        clicks: hit.row.clicks ?? 0,
        impressions: hit.row.impressions ?? 0,
        ctr: hit.row.ctr ?? 0,
        position: hit.row.position ?? 0,
        filled: false,
        partial,
      });
    } else {
      points.push({
        key: new Date(at).toISOString(),
        epochMs: at,
        clicks: 0,
        impressions: 0,
        ctr: 0,
        // null, not 0: there were no impressions, so there is no average position. Zero
        // would sort as better than rank #1 and drag any average through the floor.
        // (NaN would serialise to null anyway, so say so in the type.)
        position: null,
        filled: true,
        partial,
      });
    }
  }

  return { status: "ok", points, completeThrough, timeZone: "America/Los_Angeles" };
}
