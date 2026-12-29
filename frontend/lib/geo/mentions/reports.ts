/**
 * The saved AI mentions database reports of a domain (the `aivis` rows of `history`): every paid run
 * is kept and reachable. Server-only.
 *
 * A report is found by its DOMAIN, not by its exact key (domain::brand::location::language): a
 * different brand spelling or market used to find nothing, and the page fell back to a sample, so a
 * paid report could look gone. saveReport keeps each run (`dedupe: false`, bounded per key per Brain;
 * saveHistory's default would DELETE the run before it).
 */

import { historyDb, getHistoryEntry, listHistory, pruneToolHistory, saveHistory } from "@/lib/history/store";
import { compactNumber } from "@/lib/gsc/core";
import { normalizeDomain } from "@/lib/geo/aivis-demo";
import type { AiVisBundle } from "@/lib/geo/types";
import { REPORTS_KEPT, bundleHasContent, hasContent, type SavedReportInfo } from "./types";

/** History key of a run: domain+brand+locale, all normalised (AI chat's aivisQuery files under the same key). */
export const reportKey = (domain: string, brand: string, locationName: string, languageCode: string): string =>
  `${normalizeDomain(domain)}::${brand.trim().toLowerCase()}::${locationName.trim().toLowerCase()}::${languageCode.trim().toLowerCase()}`;

/** Rows read for one domain: REPORTS_KEPT per key, across every brand and market it was ever run under. */
const ROWS_MAX = 240;

type Row = {
  id: string;
  query: string;
  at: string;
  scope: string;
  byChat: boolean;
  brand: string;
  locationName: string;
  languageCode: string;
  mentions: number;
  citations: number;
  citedPages: number;
  audience: number;
  prompts: number;
};

const num = (v: unknown): number => Number(v) || 0;
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : "");

/** The list's facts for a bundle (the buffer path: a row Postgres has not taken yet). */
function fromBundle(id: string, query: string, at: string, scope: string, byChat: boolean, b: AiVisBundle): Row {
  return {
    id,
    query,
    at,
    scope,
    byChat,
    brand: String(b.brand ?? ""),
    locationName: String(b.locationName ?? ""),
    languageCode: String(b.languageCode ?? ""),
    mentions: num(b.combined?.mentions),
    citations: num(b.combined?.citations),
    citedPages: num(b.combined?.citedPages),
    audience: num(b.combined?.audience),
    prompts: Array.isArray(b.combined?.prompts) ? b.combined.prompts.length : 0,
  };
}

/** A row's readable bundle, or null: a sample, or a shape this version cannot show, is not a report. */
const realBundle = (data: unknown): AiVisBundle | null => {
  const b = (data as { bundle?: AiVisBundle } | null)?.bundle;
  return b && b.combined && b.google && b.chatgpt && !b.demo ? b : null;
};

async function readRows(domain: string): Promise<Row[]> {
  const prefix = `${normalizeDomain(domain)}::`;
  const client = await historyDb();
  if (!client) {
    // Postgres is down: whatever the write buffer holds is still the user's.
    const rows = (await listHistory("aivis", ROWS_MAX)).filter((r) => r.query.startsWith(prefix));
    const out: Row[] = [];
    for (const r of rows) {
      const entry = await getHistoryEntry(r.id);
      const b = realBundle(entry?.data);
      if (b) out.push(fromBundle(r.id, r.query, r.createdAt, r.scope ?? "", r.meta?.via === "ai-chat", b));
    }
    return out;
  }
  // The bundle is lifted out once per row (OFFSET 0 keeps it from being re-read per field): a bundle is
  // a few hundred KB, and this runs on every AI Visibility page open.
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT h.id, h.query, h.created_at, h.scope, h.meta->>'via' AS via, x.b->>'brand' AS brand, x.b->>'locationName' AS loc, x.b->>'languageCode' AS lang,
            x.b->'combined'->>'mentions' AS mentions, x.b->'combined'->>'citations' AS citations, x.b->'combined'->>'citedPages' AS pages,
            x.b->'combined'->>'audience' AS audience,
            CASE WHEN jsonb_typeof(x.b->'combined'->'prompts') = 'array' THEN jsonb_array_length(x.b->'combined'->'prompts') ELSE 0 END AS prompts
       FROM history h, LATERAL (SELECT h.data->'bundle' AS b OFFSET 0) x
      WHERE h.tool = 'aivis' AND starts_with(h.query, $1)
        AND jsonb_typeof(x.b->'combined') = 'object' AND jsonb_typeof(x.b->'google') = 'object' AND jsonb_typeof(x.b->'chatgpt') = 'object'
        AND COALESCE(x.b->>'demo', 'false') <> 'true'
      ORDER BY h.created_at DESC LIMIT ${ROWS_MAX}`,
    [prefix],
  );
  return rows.map((r) => ({
    id: String(r.id),
    query: String(r.query),
    at: iso(r.created_at),
    scope: String(r.scope ?? ""),
    byChat: r.via === "ai-chat",
    brand: String(r.brand ?? ""),
    locationName: String(r.loc ?? ""),
    languageCode: String(r.lang ?? ""),
    mentions: num(r.mentions),
    citations: num(r.citations),
    citedPages: num(r.pages),
    audience: num(r.audience),
    prompts: num(r.prompts),
  }));
}

/**
 * Every saved report of a domain, newest first, whichever Brain it was filed under (the same domain looked
 * up while another property was selected is still a report of that domain): the picker's order.
 * `change` is against the previous report of the domain that found something, even under another brand or
 * market, and says so (`sameLookup`): the numbers then answer different questions.
 */
export async function listReports(domain: string, scope: string): Promise<SavedReportInfo[]> {
  const rows = await readRows(domain);
  const byNewest = [...rows].sort((a, b) => (a.at < b.at ? 1 : -1));
  return byNewest.map((r, i) => {
    const empty = !hasContent(r);
    const before = empty ? undefined : byNewest.slice(i + 1).find((x) => hasContent(x));
    return {
      id: r.id,
      at: r.at,
      key: r.query,
      brand: r.brand,
      locationName: r.locationName,
      languageCode: r.languageCode,
      mentions: r.mentions,
      citations: r.citations,
      citedPages: r.citedPages,
      audience: r.audience,
      prompts: r.prompts,
      byChat: r.byChat,
      otherBrain: r.scope !== scope,
      empty,
      change: before
        ? { mentions: r.mentions - before.mentions, citations: r.citations - before.citations, since: before.at, sameLookup: before.query === r.query, brand: before.brand, locationName: before.locationName }
        : null,
    };
  });
}

/**
 * The report a page opens: the newest with something in it, this Brain's first, else any Brain's. One that
 * found nothing (an outage or a misspelling, filed before those stopped being filed) is never the default:
 * null then, and the page says there is no report.
 */
export function defaultReport(reports: SavedReportInfo[]): SavedReportInfo | null {
  const real = reports.filter((r) => !r.empty);
  return real.find((r) => !r.otherBrain) ?? real[0] ?? null;
}

/** One saved report's bundle; only when it is a real report of this domain (an id never opens another site's). */
export async function reportBundle(id: string, domain: string): Promise<{ bundle: AiVisBundle; at: string } | null> {
  const entry = await getHistoryEntry(id);
  if (!entry || entry.tool !== "aivis" || !entry.query.startsWith(`${normalizeDomain(domain)}::`)) return null;
  const bundle = realBundle(entry.data);
  return bundle ? { bundle, at: entry.createdAt } : null;
}

/**
 * Keep a paid run: the earlier ones stay. Best-effort: a report that could not be saved never fails the
 * run. A run that found nothing is not filed: it would be the newest, take over the page and, a dozen of
 * them, push the real reports out.
 */
export async function saveReport(bundle: AiVisBundle, locationName: string, languageCode: string, scope: string): Promise<string | null> {
  // A sample is not a report: filing one would push real ones out of the bound and look paid for in History.
  if (bundle.demo || !bundleHasContent(bundle)) return null;
  const c = bundle.combined;
  const query = reportKey(bundle.domain, bundle.brand, locationName, languageCode);
  try {
    const id = await saveHistory({
      tool: "aivis",
      query,
      location: locationName,
      language: languageCode,
      title: bundle.domain,
      subtitle: `Score ${c.score} · ${compactNumber(c.citations)} citations · ${compactNumber(c.mentions)} mentions`,
      data: { bundle },
      dedupe: false,
      scope,
    });
    await pruneToolHistory("aivis", query, REPORTS_KEPT, scope);
    return id;
  } catch {
    return null;
  }
}
