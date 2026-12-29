/**
 * PGlite storage for "Get every mention" (tables in lib/db/pg.ts migrate, "Every mention").
 * Server-only.
 *
 *  - aivis_db_mentions: DataForSEO's rows, one per Brain × target × platform × market × folded question.
 *    Upserted: a later run refreshes a row and keeps its first_seen; a row a later run did not return
 *    stays, because the user paid for it. Bounded per Brain + target (MENTION_ROWS_KEPT): past it, the
 *    rows least recently returned go first, and of those the ones with the least AI search volume.
 *  - aivis_db_mention_runs: what each run asked, returned and really cost, with its brands and months.
 *
 * lib/geo/visibility/findings.ts reads the first table into the merged Prompts table, next to what the
 * app's own checks and searches found (./local, aivis_mentions): together, the local mentions database.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { webUrl } from "@/lib/geo/grounding/url";
import type { AiVisBundle, AiVisPrompt } from "@/lib/geo/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { wellFormed } from "./parse";
import { MENTION_PLATFORM_LABEL, MENTION_ROWS_KEPT, type MentionExtras, type MentionMonth, type MentionPlatform, type MentionRecord, type MentionRunInfo, type NamedBrand } from "./types";

async function db(): Promise<Pg> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  return client;
}

export { MENTION_ROWS_KEPT };
/** Runs kept per Brain + target. */
export const MENTION_RUNS_KEPT = 12;
const BATCH = 100;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const parsed = <T>(v: unknown, fallback: T): T => {
  if (v == null) return fallback;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
};

const COLS = [
  ["question", "text"],
  ["model_name", "text"],
  ["ai_search_volume", "int"],
  ["monthly_searches", "jsonb"],
  ["first_response_at", "timestamptz"],
  ["last_response_at", "timestamptz"],
  ["is_web_search_based", "boolean"],
  ["cited_url", "text"],
  ["cited_rank", "smallint"],
  ["named", "boolean"],
  ["read_page", "boolean"],
  ["source_count", "smallint"],
  ["sources", "jsonb"],
  ["search_results", "jsonb"],
  ["brand_entities", "jsonb"],
  ["fan_out_queries", "jsonb"],
  ["answer", "text"],
  ["excerpt", "text"],
] as const;

const small = (n: number | null): number | null => (n == null ? null : Math.min(32_767, n));

/** Save a run's rows; returns how many questions were new and how many the bound dropped. */
export async function upsertMentions(scope: string, target: string, records: MentionRecord[], at: Date = new Date()): Promise<{ fresh: number; dropped: number }> {
  const client = await db();
  let fresh = 0;
  for (let i = 0; i < records.length; i += BATCH) {
    const params: unknown[] = [scope, target, at.toISOString()];
    const tuples = records.slice(i, i + BATCH).map((r) => {
      const vals: [unknown, string][] = [
        [r.platform, "text"],
        [r.locationCode, "int"],
        [r.languageCode, "text"],
        [r.fkey, "text"],
        [r.question, "text"],
        [r.model, "text"],
        [r.aiSearchVolume, "int"],
        [JSON.stringify(r.monthly), "jsonb"],
        [r.firstResponseAt, "timestamptz"],
        [r.lastResponseAt, "timestamptz"],
        [r.webSearch, "boolean"],
        [r.citedUrl, "text"],
        [small(r.citedRank), "smallint"],
        [r.named, "boolean"],
        [r.read, "boolean"],
        [small(r.sources.length), "smallint"],
        [JSON.stringify(r.sources), "jsonb"],
        [JSON.stringify(r.searchResults), "jsonb"],
        [JSON.stringify(r.brandEntities), "jsonb"],
        [JSON.stringify(r.fanOut), "jsonb"],
        [r.answer, "text"],
        [r.excerpt, "text"],
      ];
      return `($1,$2,${vals
        .map(([v, cast]) => {
          params.push(v);
          return `$${params.length}::${cast}`;
        })
        .join(",")},$3::timestamptz,$3::timestamptz)`;
    });
    const { rows } = await client.query<{ inserted: boolean }>(
      `INSERT INTO aivis_db_mentions (scope, target, platform, location_code, language_code, fkey, ${COLS.map((c) => c[0]).join(", ")}, first_seen, last_seen)
       VALUES ${tuples.join(",")}
       ON CONFLICT (scope, target, platform, location_code, language_code, fkey) DO UPDATE SET
         ${COLS.map(([c]) => `${c} = EXCLUDED.${c}`).join(", ")},
         full_row = true,
         first_seen = LEAST(aivis_db_mentions.first_seen, EXCLUDED.first_seen),
         last_seen = GREATEST(aivis_db_mentions.last_seen, EXCLUDED.last_seen)
       RETURNING (xmax = 0) AS inserted`,
      params,
    );
    fresh += rows.filter((r) => r.inserted).length;
  }
  return { fresh, dropped: await boundRows(client, scope, target) };
}

async function boundRows(client: Pg, scope: string, target: string, keep = MENTION_ROWS_KEPT): Promise<number> {
  const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM aivis_db_mentions WHERE scope=$1 AND target=$2", [scope, target]);
  const over = Number(rows[0]?.n ?? 0) - keep;
  if (over <= 0) return 0;
  const res = await client.query(
    `DELETE FROM aivis_db_mentions WHERE ctid IN (
       SELECT ctid FROM aivis_db_mentions WHERE scope=$1 AND target=$2 ORDER BY last_seen ASC, ai_search_volume ASC NULLS FIRST LIMIT $3)`,
    [scope, target, over],
  );
  await noteDropped(client, scope, target, res.rowCount);
  return res.rowCount;
}

/** The bound took rows of a Brain + target: the page says so. */
export async function noteDropped(client: Pg, scope: string, target: string, n: number): Promise<void> {
  if (n <= 0) return;
  await client.query(
    `INSERT INTO aivis_mention_state (scope, target, dropped, dropped_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (scope, target) DO UPDATE SET dropped = aivis_mention_state.dropped + EXCLUDED.dropped, dropped_at = now()`,
    [scope, target, n],
  );
}

/**
 * A saved report's prompts as rows of the one store, so a later report that no longer has one doesn't
 * take it off the table. They have no answer to open (full_row false), and they never overwrite what
 * "Get every mention" fetched for the same question: they only fill what it lacks.
 */
export async function storeReportPrompts(scope: string, target: string, bundle: AiVisBundle, at: Date): Promise<number> {
  const client = await db();
  const byKey = new Map<string, { platform: MentionPlatform; fkey: string; p: AiVisPrompt }>();
  for (const [platform, report] of [["google", bundle.google], ["chat_gpt", bundle.chatgpt]] as const) {
    for (const p of report?.prompts ?? []) {
      const fkey = keywordKey(p?.question);
      if (fkey && !byKey.has(`${platform}|${fkey}`)) byKey.set(`${platform}|${fkey}`, { platform, fkey, p });
    }
  }
  const list = [...byKey.values()];
  for (let i = 0; i < list.length; i += BATCH) {
    const params: unknown[] = [scope, target, at.toISOString(), wellFormed(String(bundle.languageCode ?? "").slice(0, 12)) || "en"];
    const tuples = list.slice(i, i + BATCH).map(({ platform, fkey, p }) => {
      const b = params.length;
      params.push(platform, fkey, wellFormed(String(p.question).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 700)), wellFormed(String(p.model ?? "").slice(0, 80)), Math.round(Number(p.volume) || 0), webUrl(p.citedUrl).slice(0, 800) || null, typeof p.position === "number" ? small(p.position) : null, small(Math.round(Number(p.sources) || 0)));
      return `($1,$2,$${b + 1},0,$4,$${b + 2},$${b + 3},$${b + 4},$${b + 5}::int,$${b + 6},$${b + 7}::smallint,$${b + 8}::smallint,false,$3::timestamptz,$3::timestamptz)`;
    });
    await client.query(
      `INSERT INTO aivis_db_mentions (scope, target, platform, location_code, language_code, fkey, question, model_name, ai_search_volume, cited_url, cited_rank, source_count, full_row, first_seen, last_seen)
       VALUES ${tuples.join(",")}
       ON CONFLICT (scope, target, platform, location_code, language_code, fkey) DO UPDATE SET
         ai_search_volume = COALESCE(EXCLUDED.ai_search_volume, aivis_db_mentions.ai_search_volume),
         cited_url = COALESCE(aivis_db_mentions.cited_url, EXCLUDED.cited_url),
         cited_rank = COALESCE(aivis_db_mentions.cited_rank, EXCLUDED.cited_rank),
         first_seen = LEAST(aivis_db_mentions.first_seen, EXCLUDED.first_seen),
         last_seen = GREATEST(aivis_db_mentions.last_seen, EXCLUDED.last_seen)`,
      params,
    );
  }
  if (list.length) await boundRows(client, scope, target);
  return list.length;
}

export interface StoredRun extends MentionRunInfo {
  brands: NamedBrand[] | null;
  history: { platform: MentionPlatform; months: MentionMonth[] }[];
}

export async function saveRun(scope: string, target: string, run: StoredRun): Promise<void> {
  const client = await db();
  await client.query("INSERT INTO aivis_db_mention_runs (id, scope, target, data, created_at) VALUES ($1,$2,$3,$4::jsonb,$5::timestamptz) ON CONFLICT (id) DO NOTHING", [run.id, scope, target, JSON.stringify(run), run.at]);
  await client.query(
    `DELETE FROM aivis_db_mention_runs WHERE scope=$1 AND target=$2 AND id IN (
       SELECT id FROM aivis_db_mention_runs WHERE scope=$1 AND target=$2 ORDER BY created_at DESC OFFSET $3)`,
    [scope, target, MENTION_RUNS_KEPT],
  );
}

async function runs(scope: string, target: string): Promise<StoredRun[]> {
  const client = await db();
  const { rows } = await client.query<{ data: unknown }>("SELECT data FROM aivis_db_mention_runs WHERE scope=$1 AND target=$2 ORDER BY created_at DESC", [scope, target]);
  return rows.map((r) => parsed<StoredRun | null>(r.data, null)).filter((r): r is StoredRun => !!r && typeof r.id === "string");
}

/** The newest run (what the page says it last fetched) and the newest brands and months of any run. */
export async function runSummary(scope: string, target: string): Promise<{ last: MentionRunInfo | null; extras: MentionExtras }> {
  const list = await runs(scope, target);
  const withBrands = list.find((r) => r.brands);
  const history: MentionExtras["history"] = [];
  for (const platform of Object.keys(MENTION_PLATFORM_LABEL) as MentionPlatform[]) {
    for (const r of list) {
      const hit = r.history?.find((h) => h.platform === platform);
      if (hit) {
        history.push({ platform, months: hit.months, at: r.at, brand: r.brand });
        break;
      }
    }
  }
  const stripped = list[0] ? (({ brands: _b, history: _h, ...info }) => info)(list[0]) : null;
  return { last: stripped, extras: { brands: withBrands?.brands ? { rows: withBrands.brands, at: withBrands.at, brand: withBrands.brand } : null, history } };
}

export interface StoredStats {
  rows: number;
  cited: number;
  pages: number;
  volume: number;
  /** Rows whose answer cites or names you, and a saved report's prompts (a fetched row can match without either: ChatGPT read a page of yours). */
  mentions: number;
  lastAt: string | null;
}

/** The headline numbers of what was fetched: one count per question × platform, whatever markets it came in. */
export async function storedStats(scope: string, target: string): Promise<StoredStats> {
  const client = await db();
  const { rows } = await client.query<Record<string, unknown>>(
    `WITH one AS (
       SELECT DISTINCT ON (fkey, platform) fkey, platform, cited_url, named, full_row, ai_search_volume, last_seen
         FROM aivis_db_mentions WHERE scope=$1 AND target=$2
        ORDER BY fkey, platform, (cited_url IS NOT NULL) DESC, ai_search_volume DESC NULLS LAST
     )
     SELECT count(*)::int AS n, count(cited_url)::int AS cited, count(DISTINCT cited_url)::int AS pages, COALESCE(sum(ai_search_volume), 0)::bigint AS volume,
            count(*) FILTER (WHERE named OR cited_url IS NOT NULL OR NOT full_row)::int AS mentions, max(last_seen) AS last_at
       FROM one`,
    [scope, target],
  );
  const r = rows[0] ?? {};
  return { rows: Number(r.n ?? 0), cited: Number(r.cited ?? 0), pages: Number(r.pages ?? 0), volume: Number(r.volume ?? 0), mentions: Number(r.mentions ?? 0), lastAt: iso(r.last_at) };
}

const toRecord = (r: Record<string, unknown>): MentionRecord & { firstSeen: string | null; lastSeen: string | null } => ({
  fkey: String(r.fkey),
  question: String(r.question),
  platform: r.platform === "chat_gpt" ? "chat_gpt" : "google",
  model: String(r.model_name ?? ""),
  locationCode: Number(r.location_code ?? 2840),
  languageCode: String(r.language_code ?? "en"),
  aiSearchVolume: r.ai_search_volume == null ? null : Number(r.ai_search_volume),
  monthly: parsed(r.monthly_searches, []),
  firstResponseAt: iso(r.first_response_at),
  lastResponseAt: iso(r.last_response_at),
  webSearch: typeof r.is_web_search_based === "boolean" ? r.is_web_search_based : null,
  citedUrl: (r.cited_url as string | null) ?? null,
  citedRank: r.cited_rank == null ? null : Number(r.cited_rank),
  named: !!r.named,
  read: !!r.read_page,
  sources: parsed(r.sources, []),
  searchResults: parsed(r.search_results, []),
  brandEntities: parsed(r.brand_entities, []),
  fanOut: parsed(r.fan_out_queries, []),
  answer: String(r.answer ?? ""),
  excerpt: String(r.excerpt ?? ""),
  firstSeen: iso(r.first_seen),
  lastSeen: iso(r.last_seen),
});

export type StoredMention = ReturnType<typeof toRecord>;

/** Every stored row of one question on one platform family (one per market), the most useful first. */
export async function mentionDetail(scope: string, target: string, fkey: string, family: string): Promise<StoredMention[]> {
  const client = await db();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT * FROM aivis_db_mentions WHERE scope=$1 AND target=$2 AND fkey=$3 AND platform=$4 AND full_row
      ORDER BY (cited_url IS NOT NULL) DESC, named DESC, last_response_at DESC NULLS LAST`,
    [scope, target, fkey.slice(0, 800), family === "chatgpt" ? "chat_gpt" : "google"],
  );
  return rows.map(toRecord);
}

/** The questions fetched for a target, highest AI search volume first (Keywords → "Questions AI already answers"). */
export async function storedQuestions(scope: string, target: string, limit = 2000): Promise<string[]> {
  const client = await db();
  const { rows } = await client.query<{ question: string }>(
    "SELECT question FROM aivis_db_mentions WHERE scope=$1 AND target=$2 ORDER BY ai_search_volume DESC NULLS LAST LIMIT $3",
    [scope, target, limit],
  );
  return rows.map((r) => String(r.question));
}

/** What the bound has dropped for a Brain + target. */
export async function droppedCount(client: Pg, scope: string, target: string): Promise<number> {
  const { rows } = await client.query<{ dropped: number }>("SELECT dropped FROM aivis_mention_state WHERE scope=$1 AND target=$2", [scope, target]);
  return Number(rows[0]?.dropped ?? 0);
}

export async function hasStored(client: Pg, scope: string, target: string): Promise<boolean> {
  const { rows } = await client.query("SELECT 1 FROM aivis_db_mentions WHERE scope=$1 AND target=$2 LIMIT 1", [scope, target]);
  return rows.length > 0;
}
