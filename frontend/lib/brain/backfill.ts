/**
 * Backfilling the Brain from existing history.
 *
 * Users upgrading from a release without the brain already have months of runs. Those are
 * folded in here in small batches the UI drives ("ingest 25, report, ingest 25 …") rather than
 * in one pass: a single request that loads hundreds of report payloads — audits are megabytes
 * each — would hold the one PGlite connection for minutes and freeze every other screen.
 *
 * Resumability comes from brain_ingested: the candidate query is an anti-join against it, so a
 * batch interrupted half way simply leaves its tail for the next call, and running the whole
 * thing twice is a no-op. Rows still sitting in the node:sqlite write buffer (Postgres was down
 * when they were saved) are considered too, once the database rows are exhausted.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { withoutSpend } from "@/lib/ai/no-spend";
import { readSites } from "@/lib/gsc/store";
import { getHistoryEntry, listHistory } from "@/lib/history/store";
import { listKbProperties } from "@/lib/kb/store";
import type { BrainBackfillResult } from "./types";
import { embedBacklog, ingestBacklog, ingestHistoryRow, waitForEmbedRoom } from "./ingest";
import { nodeIdFor, normProperty, normTerm, normUrl } from "./normalize";
import { brainScopeOf, isBrainKbNamespace, scopeHost } from "./scope";
import { ensureScopesMigrated } from "./migrate";
import { BRAIN_KB_SQL, isIngested, markIngested, upsertEdges, upsertNodes, type EdgeWrite, type NodeWrite } from "./store";
import type { BrainHistoryRow } from "./extract";

/** One seed per Brain: its property hub, created the first time that property is seen. */
const seedKey = (scope: string) => `seed:property:${scope}`;
const MAX_BATCH = 100;

type BackfillGlobal = typeof globalThis & { __brainBackfillRunning?: boolean };
const g = globalThis as BackfillGlobal;

interface CandidateRow {
  id: string;
  scope: string | null;
  tool: BrainHistoryRow["tool"];
  query: string;
  engine: string | null;
  location: string | null;
  language: string | null;
  title: string | null;
  subtitle: string | null;
  created_at: unknown;
}

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : typeof value === "string" ? value : new Date().toISOString();

/**
 * Each website property's Brain gets its hub: a property node linked to its site node, both
 * inside that Brain. Seeded from the connected Search Console list and from indexed KB sites,
 * once per Brain — a property connected later is seeded the next time the Brain is filled.
 * X Master namespaces and the Brains' own KB namespaces are not websites and are skipped.
 */
export async function seedProperties(): Promise<void> {
  const raw = [
    ...(await readSites().catch(() => [])).map((s) => ({ property: s.siteUrl, pages: null, chunks: null, at: null })),
    ...(await listKbProperties().catch(() => [])).map((p) => ({
      property: p.property,
      pages: p.pages,
      chunks: p.chunks,
      at: p.lastSync ?? null,
    })),
  ].filter((p) => !isBrainKbNamespace(p.property) && !p.property.startsWith("x:@"));
  const nodes: NodeWrite[] = [];
  const edges: EdgeWrite[] = [];
  const seeded: string[] = [];
  for (const p of raw) {
    const scope = brainScopeOf(p.property);
    const key = normProperty(p.property);
    if (!scope || !key || seeded.includes(seedKey(scope)) || (await isIngested(seedKey(scope)))) continue;
    seeded.push(seedKey(scope));
    const id = nodeIdFor("property", key, scope);
    nodes.push({
      id,
      scope,
      kind: "property",
      label: p.property,
      href: "/properties",
      property: p.property,
      meta: p.pages != null ? { pages: p.pages, chunks: p.chunks } : {},
      at: p.at ?? undefined,
    });
    const host = scopeHost(scope);
    if (host) {
      const siteId = nodeIdFor("site", host, scope);
      nodes.push({ id: siteId, scope, kind: "site", label: host, href: `https://${host}`, property: host });
      // Contract: `within` runs site → property.
      edges.push({ source: siteId, target: id, kind: "within" });
    }
  }
  if (!nodes.length) return;
  await upsertNodes(nodes, { countHit: false });
  await upsertEdges(edges);
  await markIngested(seeded);
}

/** History rows not yet in the graph — of one Brain, or of all of them. */
async function countRemaining(scope?: string): Promise<number> {
  const db = await pg();
  if (!db) return 0;
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM history h
      WHERE NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'history:' || h.id)
        AND ($1::text IS NULL OR COALESCE(h.scope, '') = $1)`,
    [scope ?? null],
  );
  return Number(rows[0]?.n) || 0;
}

/** Buffered (not yet flushed) history rows that the brain has not seen. */
async function bufferedCandidates(limit: number, scope?: string): Promise<BrainHistoryRow[]> {
  if (limit <= 0) return [];
  const db = await pg();
  if (!db) return [];
  const recent = await listHistory(undefined, 500).catch(() => []);
  if (!recent.length) return [];
  // Both lookups compare an indexed column against a computed value, so each of the up to 500
  // ids is a primary-key probe rather than a scan of the whole history table.
  const { rows } = await db.query<{ hid: string }>(
    `SELECT u.hid
       FROM unnest($1::text[]) AS u(hid)
      WHERE NOT EXISTS (SELECT 1 FROM history h WHERE h.id = u.hid)
        AND NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'history:' || u.hid)`,
    [recent.map((r) => r.id)],
  );
  const wanted = new Set(rows.map((r) => r.hid));
  return recent
    .filter((r) => wanted.has(r.id) && (scope === undefined || (r.scope ?? "") === scope))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    .slice(0, limit);
}

/**
 * Fold a batch of not-yet-ingested history in. With `scope`, only that Brain's runs — so the
 * Brain page's "grow" button fills the Brain it is showing and its count is that Brain's.
 */
export async function backfillBrain(opts: { batch?: number; scope?: string } = {}): Promise<BrainBackfillResult> {
  const batch = Math.min(MAX_BATCH, Math.max(1, Math.floor(Number(opts.batch) || 25)));
  const db = await pg();
  // Nothing can be ingested without the database; report done so a UI loop stops.
  if (!db) return { processed: 0, skipped: 0, remaining: 0, done: true };

  if (g.__brainBackfillRunning) {
    // Another batch (another window) is running: not stuck, just not this caller's turn.
    const remaining = await countRemaining(opts.scope).catch(() => 0);
    return { processed: 0, skipped: 0, remaining, done: remaining === 0, busy: true };
  }
  g.__brainBackfillRunning = true;
  await ensureScopesMigrated();

  let processed = 0;
  let skipped = 0;
  try {
    await seedProperties().catch(() => {});

    const { rows } = await db.query<CandidateRow>(
      `SELECT id, scope, tool, query, engine, location, language, title, subtitle, created_at
         FROM history h
        WHERE NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'history:' || h.id)
          AND ($2::text IS NULL OR COALESCE(h.scope, '') = $2)
        ORDER BY created_at ASC
        LIMIT $1`,
      [batch, opts.scope ?? null],
    );
    const candidates: BrainHistoryRow[] = rows.map((r) => ({
      id: r.id,
      scope: r.scope ?? "",
      tool: r.tool,
      query: r.query,
      engine: r.engine,
      location: r.location,
      language: r.language,
      title: r.title,
      subtitle: r.subtitle,
      createdAt: iso(r.created_at),
    }));
    if (candidates.length < batch) {
      candidates.push(...(await bufferedCandidates(batch - candidates.length, opts.scope).catch(() => [])));
    }

    // Sequential on purpose: each row loads its (possibly huge) payload, is ingested, and is
    // released before the next one is read.
    // Embeddings trail the writes. A batch waits for them rather than overflow their queue, but
    // only for so long: it hands back what it managed so the page can show progress, and always
    // manages at least one row so the page never mistakes waiting for being stuck.
    const deadline = Date.now() + 15_000;
    for (const candidate of candidates) {
      // Live activity has priority: stop early rather than let a full queue drop events.
      if (ingestBacklog() > 100) break;
      if (embedBacklog() > 100) {
        if (processed + skipped > 0 && Date.now() >= deadline) break;
        await waitForEmbedRoom(100, Math.max(0, deadline - Date.now()));
      }
      const sourceKey = `history:${candidate.id}`;
      try {
        const entry = await getHistoryEntry(candidate.id);
        if (!entry) {
          skipped++;
          continue;
        }
        const nodeId = await ingestHistoryRow({ ...candidate, data: entry.data });
        if (nodeId) {
          processed++;
        } else {
          skipped++;
          // An event the brain cannot use must not be offered again on every call.
          if (!(await isIngested(sourceKey))) await markIngested([sourceKey]);
        }
      } catch {
        skipped++;
      }
    }

    const remaining = await countRemaining(opts.scope).catch(() => 0);
    return { processed, skipped, remaining, done: remaining === 0 };
  } catch {
    return { processed, skipped, remaining: 0, done: true };
  } finally {
    g.__brainBackfillRunning = false;
  }
}

/* ------------------------------------------------------------------ re-extraction */

/**
 * Bump this whenever lib/brain/extract.ts or normalize.ts changes what a history row turns
 * into. v2: related keywords ranked by relevance to the seed instead of raw volume, and
 * bracketed qualifiers stripped from topics ("slow html load (>1.5s)" → "slow html load").
 * v3: no third-party text in summaries — SERP titles, AI answers, brand-performance
 * prose, llms.txt site descriptions and tool-grounded chat answers are gone; runs re-read into
 * their own property's Brain.
 * v4: a chat's answer is dropped when ANY turn used a tool or a link, not just the last;
 * SERP intent and free-form related keywords and the backlinks AI verdict are gone. Re-reading
 * only refreshes nodes that still exist (BrainEvent.refreshOnly).
 * v5: an audit run links to its own report, /seo/audit/<id> (/seo/audit is now the list of
 * runs), so audit nodes saved with the old link are re-read to pick the new one up.
 */
export const EXTRACTOR_VERSION = 5;
const VERSION_PREF = "extractorVersion";

const TREND_SCRUB_PREF = "trendScrub";

/**
 * Trends are recorded live, not from history, so re-extraction never reaches them. In
 * older rows an analysed headline, post or video is the node's label and its AI analysis the
 * summary — somebody else's words. Once: rewrite those to what recordTrend says now (the
 * address), drop their vectors and KB text, and do the same in the scope split's safety copy.
 * Trending searches keep their term but lose the AI analysis; topic edges from the headline and
 * the AI's angles go too (pref 3; earlier passes skipped those).
 */
async function scrubTrendText(): Promise<void> {
  const db = await pg();
  if (!db) return;
  const { getBrainPref, pruneOrphanEntities, setBrainPref } = await import("./store");
  if (Number(await getBrainPref(TREND_SCRUB_PREF).catch(() => null)) >= 3) return;
  const { trendText } = await import("./ingest");
  const { rows } = await db.query<{
    id: string;
    scope: string | null;
    href: string | null;
    source: string | null;
    label: string;
  }>(`SELECT id, scope, href, meta->>'source' AS source, label FROM brain_nodes WHERE kind = 'trend'`);
  for (const r of rows) {
    // A trending search keeps its term; its old summary was the AI's take on the headlines.
    const term = r.source === "trends" ? normTerm(r.label.replace(/^Trending search:\s*/i, "")) : null;
    const { label, summary } = trendText(r.source, normUrl(r.href ?? ""), term);
    const meta = JSON.stringify(r.source ? { source: r.source } : {});
    await db.query("UPDATE brain_nodes SET label = $2, summary = $3, meta = $4::jsonb, embedding = NULL WHERE id = $1", [
      r.id,
      label,
      summary,
      meta,
    ]);
    await db
      .query(`DELETE FROM kb_pages WHERE ${BRAIN_KB_SQL} AND url = $1`, [`brain://${r.id}`])
      .catch(() => undefined);
    // Its topics came from the headline and the AI's angles on it; only a trending search's own
    // term stays. Topics nothing else points at any more are pruned.
    const keepTerm = term ? nodeIdFor("term", term, r.scope ?? "") : "";
    const dropped = await db
      .query<{ target: string }>(
        `DELETE FROM brain_edges e USING brain_nodes t
          WHERE e.source = $1 AND t.id = e.target AND t.kind = 'term' AND t.id <> $2
        RETURNING e.target`,
        [r.id, keepTerm],
      )
      .catch(() => ({ rows: [] as { target: string }[] }));
    if (dropped.rows.length) await pruneOrphanEntities(dropped.rows.map((d) => d.target)).catch(() => 0);
    const legacy = r.scope && r.id.startsWith(`${r.scope}::`) ? r.id.slice(r.scope.length + 2) : r.id;
    await db
      .query("UPDATE brain_nodes_pre_scope SET label = $2, summary = $3, meta = $4::jsonb WHERE id = $1", [
        legacy,
        label,
        summary,
        meta,
      ])
      .catch(() => undefined);
  }
  await setBrainPref(TREND_SCRUB_PREF, 3);
}

type ReextractGlobal = typeof globalThis & { __brainReextract?: Promise<void> };
const rg = globalThis as ReextractGlobal;

/**
 * Bring history already in the brain up to the current extractor, once per version, quietly.
 *
 * The ingest ledger means a backfilled row is never read again, so an improved extractor would
 * otherwise only ever apply to new work, and the user's existing graph would keep whatever
 * noise the old one produced. History events carry `replace`, so re-ingesting a row refreshes
 * its run node without counting another hit: edges to topics it no longer has are dropped and
 * entities nothing points at any more are pruned — the graph comes out as if the new extractor
 * had built it. Sequential through the ingest queue, so it never crowds out live activity; the
 * version is recorded only after every row went through, so an interrupted pass resumes.
 */
export function ensureExtractorCurrent(): Promise<void> {
  // Fired by a page load or a chat turn, with nobody asked: nothing in here may spend, so re-read
  // runs are indexed for keyword search only (lib/ai/no-spend) and get their vectors from the
  // Brain page's "Add meaning-based search", which asks first.
  rg.__brainReextract ??= withoutSpend(async () => {
    try {
      const db = await pg();
      if (!db) return;
      await scrubTrendText().catch(() => undefined);
      const { getBrainPref } = await import("./store");
      const { brainPaused, indexMissing } = await import("./ingest");
      const current = Number(await getBrainPref(VERSION_PREF).catch(() => null)) || 1;
      // Paused means record nothing; try again on a later start.
      if (current < EXTRACTOR_VERSION && !(await brainPaused())) await reextract(db);
      // Then every run with a summary is in its Brain's keyword index (see indexMissing). This used
      // to embed up to 2,000 runs on the user's key at every start; that now waits to be asked.
      await indexMissing();
    } catch {
      // Leave the version unrecorded so the next start tries again.
      rg.__brainReextract = undefined;
    }
  });
  return rg.__brainReextract;
}

/** Re-read every remembered history row with the current extractor; records the version when done. */
async function reextract(db: NonNullable<Awaited<ReturnType<typeof pg>>>): Promise<void> {
  const { setBrainPref } = await import("./store");
  const { waitForEmbedRoom } = await import("./ingest");
  // History must know its Brains before it is re-read into them.
  await ensureScopesMigrated();
  const { rows } = await db.query<CandidateRow>(
    `SELECT h.id, h.scope, h.tool, h.query, h.engine, h.location, h.language, h.title, h.subtitle, h.created_at
       FROM history h
      WHERE EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'history:' || h.id)
        -- Automatic runs (a scheduled refresh) were saved but never remembered as visits.
        AND NOT EXISTS (SELECT 1 FROM brain_ingested a WHERE a.source_key = 'auto:history:' || h.id)
      ORDER BY h.created_at ASC`,
  );
  const { brainPaused } = await import("./ingest");
  for (const r of rows) {
    // Paused mid-pass: stop without recording the version, so the rest is re-read later
    // (a paused ingest would mark each remaining row handled and skip it for good).
    if (await brainPaused()) return;
    const entry = await getHistoryEntry(r.id).catch(() => null);
    if (!entry) continue;
    await waitForEmbedRoom();
    // Refresh only: a run the user forgot, or saved while remembering was paused, stays gone.
    await ingestHistoryRow(
      {
        id: r.id,
        scope: r.scope ?? "",
        tool: r.tool,
        query: r.query,
        engine: r.engine,
        location: r.location,
        language: r.language,
        title: r.title,
        subtitle: r.subtitle,
        createdAt: iso(r.created_at),
        data: entry.data,
      },
      { refreshOnly: true },
    );
  }
  await setBrainPref(VERSION_PREF, EXTRACTOR_VERSION);
}
