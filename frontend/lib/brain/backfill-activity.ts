/**
 * Backfill for activity outside history and X Master that happened before the Brain recorded
 * it: carousels, generated thumbnails, AI Flow documents, internal-link maps, ready Brand
 * Voices and one knowledge-base node per synced website. See ./activity-backfill, which runs
 * this once per process after the per-property split.
 *
 * Each thing is folded through the same builder its live hook uses (./activity), into the
 * Brain its own row names, dated by the row's own timestamps — a carousel made in March must
 * not read as activity today. Rules that keep it cheap and safe to repeat:
 *
 *  - Every row gets a `backfill:<kind>:<id>` key in brain_ingested, and the candidate queries
 *    anti-join against it, so once everything is in each query returns nothing.
 *  - A thing that already has a node (its live hook got there first) is not folded again —
 *    only its key is written. That also keeps a Brand Voice or KB index the cron refreshed
 *    from being folded in as if the user had rebuilt it.
 *  - Work is bounded: pages of PAGE rows, at most MAX_PER_KIND per kind per process, JSON
 *    columns trimmed in SQL (a carousel's source digest, a flow's content bodies and an
 *    internal-link map's page list never leave the database), and the ingest queue is given
 *    room before each event instead of being flooded past its drop limit.
 *
 * Server-only.
 */

import { pg, type Pg } from "@/lib/db/pg";
import type { BrandVoice } from "@/lib/brand/types";
import type { CarouselSource } from "@/lib/carousels/types";
import { listKbProperties } from "@/lib/kb/store";
import { brandVoiceEvent, carouselEvent, flowEvent, ilinksEvent, kbSyncEvent, ledgerKey, thumbEvent } from "./activity";
import { ingestBacklog, recordBrainEvent, waitForEmbedRoom } from "./ingest";
import { nodeIdFor, normProperty } from "./normalize";
import { brainScopeOf, isBrainKbNamespace, scopeHost } from "./scope";
import { markIngested } from "./store";
import type { BrainEvent } from "./types";

const PAGE = 50;
const MAX_PER_KIND = 500;
/** Leave the live hooks room in the ingest queue (it drops events past 400). */
const BACKLOG_LIMIT = 100;
/** Sorts before every uuid, so the first page starts at the beginning. */
const FIRST_ID = "00000000-0000-0000-0000-000000000000";

const iso = (value: unknown): string | undefined => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
  }
  return undefined;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForRoom(): Promise<void> {
  for (let i = 0; i < 600 && ingestBacklog() > BACKLOG_LIMIT; i++) await sleep(100);
  await waitForEmbedRoom();
}

interface Candidate {
  /** The ledger key, `backfill:<kind>:<id>`. */
  key: string;
  /** The node the live hook would have made — if it exists, there is nothing to fold. */
  nodeId: string;
  event: BrainEvent | null;
}

/**
 * Fold one page. Things that already have a node (or produce no event — a demo map) only get
 * their ledger key; the rest are recorded under it. Resolves once the page's writes landed.
 */
async function fold(db: Pg, items: Candidate[]): Promise<void> {
  if (!items.length) return;
  const { rows } = await db.query<{ id: string }>("SELECT id FROM brain_nodes WHERE id = ANY($1::text[])", [
    items.map((i) => i.nodeId),
  ]);
  const have = new Set(rows.map((r) => r.id));
  await markIngested(items.filter((i) => !i.event || have.has(i.nodeId)).map((i) => i.key));
  let last: Promise<unknown> = Promise.resolve();
  for (const item of items) {
    if (!item.event || have.has(item.nodeId)) continue;
    await waitForRoom();
    last = recordBrainEvent({
      ...item.event,
      sourceKey: item.key,
      track: true,
      replace: false,
      meta: { ...(item.event.meta ?? {}), backfilled: true },
    });
  }
  await last;
}

/**
 * Page through a table by id. `query` gets the last id seen and a limit and returns candidates
 * plus the page's last id; the id cursor (not the ledger alone) guarantees progress even when a
 * row's event fails to land and so never gets its key.
 */
async function paged(
  db: Pg,
  query: (after: string, limit: number) => Promise<{ items: Candidate[]; lastId: string | null }>,
): Promise<void> {
  let after = FIRST_ID;
  for (let done = 0; done < MAX_PER_KIND; done += PAGE) {
    const { items, lastId } = await query(after, PAGE);
    await fold(db, items);
    if (!lastId || items.length < PAGE) return;
    after = lastId;
  }
}

/* ------------------------------------------------------------------ carousels */

interface CarouselRow {
  id: string;
  seq: number;
  property: string | null;
  title: string;
  ratio: string | null;
  source: Partial<CarouselSource> | null;
  brand_name: string | null;
  slides: { headline?: string; rendered?: boolean }[] | null;
  updated_at: unknown;
}

const backfillCarousels = (db: Pg) =>
  paged(db, async (after, limit) => {
    const { rows } = await db.query<CarouselRow>(
      `SELECT c.id::text AS id, c.seq, c.property, c.title, c.ratio,
              c.source - 'digest' AS source, c.brand->>'brandName' AS brand_name,
              (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'headline', s->>'headline',
                        'rendered', coalesce(s->>'imageUrl', '') <> '')), '[]'::jsonb)
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.slides) = 'array' THEN c.slides ELSE '[]'::jsonb END) s
              ) AS slides,
              c.updated_at
         FROM carousels c
        WHERE c.id > $1::uuid
          AND NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'backfill:carousel:' || c.id::text)
        ORDER BY c.id
        LIMIT $2`,
      [after, limit],
    );
    return {
      lastId: rows[rows.length - 1]?.id ?? null,
      items: rows.map((row) => ({
        key: ledgerKey("carousel", row.id),
        nodeId: nodeIdFor("carousel", `carousel:${row.id}`, brainScopeOf(row.property)),
        event: carouselEvent(
          {
            id: row.id,
            seq: row.seq,
            property: row.property,
            title: row.title,
            ratio: row.ratio,
            source: row.source ?? {},
            brand: { brandName: row.brand_name },
            slides: row.slides ?? [],
          },
          { at: iso(row.updated_at), sourceKey: ledgerKey("carousel", row.id) },
        ),
      })),
    };
  });

/* ------------------------------------------------------------------ thumbnails */

interface ThumbRow {
  id: string;
  title: string | null;
  property: string | null;
  template_id: string | null;
  subject: unknown;
  background: { prompt?: string } | null;
  text_style: { subtitle?: string } | null;
  extras: { aspectRatio?: string; modelId?: string } | null;
  variants: number;
  updated_at: unknown;
}

/** Only projects that were generated — a wizard draft nobody rendered is not activity. */
const backfillThumbs = (db: Pg) =>
  paged(db, async (after, limit) => {
    const { rows } = await db.query<ThumbRow>(
      `SELECT p.id::text AS id, p.title, p.property, p.template_id::text AS template_id, p.subject,
              p.background, p.text_style, p.extras, p.updated_at,
              (SELECT count(*)::int FROM thumb_variants v WHERE v.project_id = p.id) AS variants
         FROM thumb_projects p
        WHERE p.id > $1::uuid
          AND EXISTS (SELECT 1 FROM thumb_variants v WHERE v.project_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'backfill:thumb:' || p.id::text)
        ORDER BY p.id
        LIMIT $2`,
      [after, limit],
    );
    return {
      lastId: rows[rows.length - 1]?.id ?? null,
      items: rows.map((row) => {
        const scope = brainScopeOf(row.property);
        return {
          key: ledgerKey("thumb", row.id),
          nodeId: nodeIdFor("thumb", `thumb:${row.id}`, scope),
          event: thumbEvent(
            {
              id: row.id,
              title: row.title ?? "",
              variants: Number(row.variants) || 0,
              spec: {
                title: row.title ?? "",
                templateId: row.template_id,
                // One person per project before multi-person support; a list since.
                persons: Array.isArray(row.subject) ? row.subject : row.subject ? [row.subject] : [],
                background: row.background,
                textStyle: row.text_style,
                aspectRatio: row.extras?.aspectRatio,
                modelId: row.extras?.modelId,
              },
            },
            scope,
            { at: iso(row.updated_at), sourceKey: ledgerKey("thumb", row.id), property: row.property },
          ),
        };
      }),
    };
  });

/* ------------------------------------------------------------------ AI Flow */

interface FlowRow {
  id: string;
  seq: number | string;
  name: string;
  property: string | null;
  nodes: unknown[] | null;
  updated_at: unknown;
}

/** Canvases with something on them; an empty "Untitled flow" is not worth remembering. */
const backfillFlows = (db: Pg) =>
  paged(db, async (after, limit) => {
    const { rows } = await db.query<FlowRow>(
      `SELECT f.id::text AS id, f.seq, f.name, f.property, f.updated_at,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('data', jsonb_build_object(
                        'kind', n->'data'->'kind',
                        'title', n->'data'->'title',
                        'topic', n->'data'->'topic',
                        'links', n->'data'->'links',
                        'formatName', n->'data'->'formatName',
                        'platform', n->'data'->'platform'))), '[]'::jsonb)
                 FROM jsonb_array_elements(f.nodes) n) AS nodes
         FROM flows f
        WHERE f.id > $1::uuid
          AND jsonb_typeof(f.nodes) = 'array' AND jsonb_array_length(f.nodes) > 0
          AND NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'backfill:flow:' || f.id::text)
        ORDER BY f.id
        LIMIT $2`,
      [after, limit],
    );
    return {
      lastId: rows[rows.length - 1]?.id ?? null,
      items: rows.map((row) => ({
        key: ledgerKey("flow", row.id),
        nodeId: nodeIdFor("flow", `flow:${row.id}`, brainScopeOf(row.property)),
        event: flowEvent(
          { id: row.id, seq: Number(row.seq), name: row.name, property: row.property, nodes: row.nodes ?? [] },
          { at: iso(row.updated_at), sourceKey: ledgerKey("flow", row.id) },
        ),
      })),
    };
  });

/* ------------------------------------------------------------------ internal links */

interface IlRow {
  id: string;
  property: string;
  source: string;
  pages: number;
  orphans: number;
  opportunities: number;
  created_at: unknown;
}

interface IlExtract {
  stats: Record<string, number> | null;
  demo: string | null;
  generated_at: string | null;
  orphan_urls: string[] | null;
  targets: string[] | null;
}

/**
 * The newest map of each property (older runs would only be overwritten by it). The table is
 * created lazily by lib/internal-links/store, so it may not exist at all.
 */
async function backfillInternalLinks(db: Pg): Promise<void> {
  const { rows: exists } = await db.query<{ ok: boolean }>("SELECT to_regclass('il_runs') IS NOT NULL AS ok");
  if (!exists[0]?.ok) return;
  const { rows } = await db.query<IlRow>(
    `SELECT * FROM (
       SELECT DISTINCT ON (property) id::text AS id, property, source, pages, orphans, opportunities, created_at
         FROM il_runs ORDER BY property, created_at DESC
     ) latest
     WHERE NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'backfill:ilinks:' || latest.id)
     LIMIT $1`,
    [MAX_PER_KIND],
  );
  const items: Candidate[] = [];
  for (const row of rows) {
    const key = normProperty(row.property);
    if (!key) continue;
    // Counts and page addresses only, worked out in SQL — the map itself can be megabytes.
    const extract = await db
      .query<IlExtract>(
        `SELECT r.map->'stats' AS stats, r.map->>'demo' AS demo, r.map->>'generatedAt' AS generated_at,
                (SELECT coalesce(jsonb_agg(o.url), '[]'::jsonb) FROM (
                   SELECT p->>'url' AS url
                     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.map->'pages') = 'array' THEN r.map->'pages' ELSE '[]'::jsonb END) p
                    WHERE p->>'isOrphan' = 'true'
                    ORDER BY (p->>'authority')::float8 DESC NULLS LAST
                    LIMIT 8) o) AS orphan_urls,
                (SELECT coalesce(jsonb_agg(t.url ORDER BY t.score DESC NULLS LAST), '[]'::jsonb) FROM (
                   SELECT s->>'targetUrl' AS url, max((s->>'score')::float8) AS score
                     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.map->'suggestions') = 'array' THEN r.map->'suggestions' ELSE '[]'::jsonb END) s
                    WHERE s->>'targetUrl' IS NOT NULL
                    GROUP BY 1 ORDER BY 2 DESC NULLS LAST
                    LIMIT 6) t) AS targets
           FROM il_runs r WHERE r.id = $1::uuid`,
        [row.id],
      )
      .then((res) => res.rows[0] ?? null)
      .catch(() => null);
    items.push({
      key: ledgerKey("ilinks", row.id),
      nodeId: nodeIdFor("ilinks", `ilinks:${key}`, brainScopeOf(row.property)),
      event: ilinksEvent(
        {
          property: row.property,
          source: row.source,
          runId: row.id,
          generatedAt: extract?.generated_at ?? iso(row.created_at) ?? null,
          demo: extract?.demo === "true",
          stats: extract?.stats ?? { pages: row.pages, orphans: row.orphans, opportunities: row.opportunities },
          orphans: extract?.orphan_urls ?? [],
          targets: extract?.targets ?? [],
        },
        { at: iso(row.created_at), sourceKey: ledgerKey("ilinks", row.id) },
      ),
    });
  }
  await fold(db, items);
}

/* ------------------------------------------------------------------ Brand Voice */

interface BrandRow {
  property: string;
  name: string | null;
  status: string;
  one_liner: string | null;
  voice: Partial<BrandVoice> | null;
  built_at: unknown;
  updated_at: unknown;
}

async function backfillBrandVoices(db: Pg): Promise<void> {
  const { rows } = await db.query<BrandRow>(
    `SELECT b.property, b.name, b.status, b.one_liner, b.voice, b.built_at, b.updated_at
       FROM brand_brains b
      WHERE b.status = 'ready'
        AND NOT EXISTS (SELECT 1 FROM brain_ingested i WHERE i.source_key = 'backfill:brandvoice:' || b.property)
      LIMIT $1`,
    [MAX_PER_KIND],
  );
  await fold(
    db,
    rows.map((row) => {
      const builtAt = iso(row.built_at) ?? iso(row.updated_at) ?? null;
      return {
        key: ledgerKey("brandvoice", row.property),
        nodeId: nodeIdFor("brandvoice", "brandvoice", brainScopeOf(row.property)),
        event: brandVoiceEvent(
          {
            property: row.property,
            name: row.name ?? "",
            status: row.status,
            oneLiner: row.one_liner,
            voice: row.voice,
            builtAt,
          },
          { at: builtAt ?? undefined, sourceKey: ledgerKey("brandvoice", row.property), backfilled: true },
        ),
      };
    }),
  );
}

/* ------------------------------------------------------------------ knowledge base */

/** One node per synced WEBSITE — X Master namespaces and the Brains' own indexes are not. */
async function backfillKb(db: Pg): Promise<void> {
  const props = (await listKbProperties().catch(() => [])).filter(
    (p) => !isBrainKbNamespace(p.property) && !p.property.startsWith("x:@") && !!scopeHost(brainScopeOf(p.property)),
  );
  if (!props.length) return;
  const keys = props.map((p) => ledgerKey("kbsync", p.property));
  const { rows } = await db.query<{ source_key: string }>(
    "SELECT source_key FROM brain_ingested WHERE source_key = ANY($1::text[])",
    [keys],
  );
  const done = new Set(rows.map((r) => r.source_key));
  await fold(
    db,
    props
      .filter((p) => !done.has(ledgerKey("kbsync", p.property)))
      .slice(0, MAX_PER_KIND)
      .map((p) => ({
        key: ledgerKey("kbsync", p.property),
        nodeId: nodeIdFor("kbsync", "kbsync", brainScopeOf(p.property)),
        event: kbSyncEvent(
          { property: p.property, pages: p.pages, chunks: p.chunks },
          { at: p.lastSync ?? undefined, sourceKey: ledgerKey("kbsync", p.property), backfilled: true },
        ),
      })),
  );
}

/* ------------------------------------------------------------------ entry point */

/** Fold not-yet-recorded activity rows into their Brains. Idempotent, bounded per call. */
export async function backfillOtherActivity(): Promise<void> {
  const db = await pg();
  if (!db) return;
  // Each source on its own: a table that is missing or malformed must not stop the others.
  const steps: [string, (db: Pg) => Promise<void>][] = [
    ["carousels", backfillCarousels],
    ["thumbnails", backfillThumbs],
    ["flows", backfillFlows],
    ["internal links", backfillInternalLinks],
    ["brand voices", backfillBrandVoices],
    ["knowledge base", backfillKb],
  ];
  for (const [name, step] of steps) {
    await step(db).catch((err) => console.warn(`[brain] ${name} backfill failed`, (err as Error)?.message ?? err));
  }
}
