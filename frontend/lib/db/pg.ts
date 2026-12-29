/**
 * The app's database: an EMBEDDED Postgres (PGlite + pgvector), not a server.
 *
 * RanknestAI runs on your own computer, so there is no Postgres to connect to — PGlite
 * runs Postgres compiled to WASM against a local data directory. The exported `pg()`
 * deliberately resolves to `null` instead of throwing when init fails: history, chat
 * memory and the knowledge base then degrade to "unavailable" rather than taking the
 * whole app down. EVERY caller must handle null.
 *
 * Two non-obvious details:
 *  - PGlite is single-connection, so concurrent `query()` calls would interleave and
 *    corrupt a transaction. A promise chain serialises every query and every
 *    connect()/release() block, which is what makes `BEGIN … COMMIT` safe.
 *  - The instance is cached on `globalThis`, not a module-level `let`. Next.js can
 *    evaluate a module more than once (dev HMR, separate route bundles), and a second
 *    PGlite on the same dataDir would fail to take the lock.
 *
 * The pg-like surface (query/connect/end/on) exists so call sites read like `pg` and
 * could be pointed at a real Postgres without touching them.
 *
 * Server-only.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { EMBEDDING_DIM } from "@/lib/ai/embeddings";
import { NOTHING_LINE } from "@/lib/audit/outcome";
import { auditMetaSql, auditMetaStale } from "@/lib/history/meta";

export type QueryResult<T = Record<string, unknown>> = {
  rows: T[];
  rowCount: number;
};

export interface PgPoolClient {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  release(): void;
}

export interface Pg {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Checks out the (single) connection for a transaction — release() when done. */
  connect(): Promise<PgPoolClient>;
  end(): Promise<void>;
  on(): void;
  /**
   * Run `fn` against the raw PGlite instance while holding the same gate every query takes,
   * so nothing else touches the database until it returns. For what the pg-like surface
   * cannot express — COPY through `/dev/blob` (backups), the `{ blob }` query option. Never
   * call this handle's `query()` inside `fn`: it waits for the gate `fn` holds and deadlocks.
   */
  exclusive<T>(fn: (raw: PGlite) => Promise<T>): Promise<T>;
}

type PgGlobal = typeof globalThis & {
  __seofyPg?: Pg | null;
  __seofyPgInit?: Promise<Pg | null>;
};

const g = globalThis as PgGlobal;

/** <SEOFY_DATA_DIR>/pgdata, or ~/.ranknestai-dev/pgdata when Next runs without the launcher: never the real data. */
function dataDir(): string {
  const base = process.env.SEOFY_DATA_DIR || path.join(os.homedir(), ".ranknestai-dev");
  return path.join(base, "pgdata");
}

/** Cheap "is the database usable" probe for diagnostics/status routes. */
export async function dbReady(): Promise<boolean> {
  return (await pg()) !== null;
}

/**
 * The shared database handle, or null when PGlite could not start.
 * Concurrent callers all await the same init promise.
 */
export async function pg(): Promise<Pg | null> {
  if (g.__seofyPg !== undefined) return g.__seofyPg;
  if (!g.__seofyPgInit) {
    g.__seofyPgInit = init().then((db) => {
      g.__seofyPg = db;
      return db;
    });
  }
  return g.__seofyPgInit;
}

async function init(): Promise<Pg | null> {
  try {
    const { handle } = await openAt(dataDir(), { migrate: true });
    console.log("[db] PGlite ready at", dataDir());
    return handle;
  } catch (err) {
    console.error("[db] PGlite init failed — memory/history degraded:", (err as Error).message);
    return null;
  }
}

/**
 * A second, private database at `dir`: never cached, never the app's own `pg()`. Restore builds
 * the replacement database in a staging folder with it while the live one keeps serving the
 * app, so both run the same migrate() and end up with the same schema. PGlite holds a lock on
 * the directory until `close()`. Throws when PGlite cannot start there (unlike `pg()`).
 */
export async function openDatabaseAt(dir: string): Promise<{ handle: Pg; raw: PGlite; close(): Promise<void> }> {
  const { handle, raw } = await openAt(dir, { migrate: true });
  return {
    handle,
    raw,
    close: async () => {
      if (!raw.closed) await raw.close();
    },
  };
}

/** Open PGlite at `dir` and wrap it in the serialised pg-like handle. */
async function openAt(dir: string, opts: { migrate: boolean }): Promise<{ handle: Pg; raw: PGlite }> {
  fs.mkdirSync(dir, { recursive: true });

  const db = await PGlite.create({
    dataDir: dir,
    // fsync off between statements — an order of magnitude faster, and a crash at
    // worst loses the last few writes of a local cache.
    relaxedDurability: true,
    extensions: { vector },
  });

  // Serialise access: each acquire() waits for the previous holder's gate to open.
  let chain: Promise<void> = Promise.resolve();
  const acquire = (): Promise<() => void> => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const previous = chain;
    chain = chain.then(() => gate);
    return previous.then(() => open);
  };

  const run = async <T>(text: string, params?: unknown[]): Promise<QueryResult<T>> => {
    const res = await db.query<T>(text, params as unknown[]);
    return {
      rows: res.rows ?? [],
      // PGlite reports writes as affectedRows; reads only have rows.
      rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0),
    };
  };

  const handle: Pg = {
    query: async <T>(text: string, params?: unknown[]) => {
      const release = await acquire();
      try {
        return await run<T>(text, params);
      } finally {
        release();
      }
    },
    connect: async () => {
      const release = await acquire();
      return {
        query: <T>(text: string, params?: unknown[]) => run<T>(text, params),
        release: () => release(),
      };
    },
    end: async () => {
      await db.close();
    },
    on: () => {},
    exclusive: async <T>(fn: (raw: PGlite) => Promise<T>) => {
      const release = await acquire();
      try {
        return await fn(db);
      } finally {
        release();
      }
    },
  };

  try {
    if (opts.migrate) await migrate(handle);
  } catch (err) {
    await db.close().catch(() => undefined);
    throw err;
  }
  return { handle, raw: db };
}

/**
 * Idempotent schema — runs on every boot, so new columns land on existing installs.
 *
 * EVERY STATEMENT IS INDIVIDUALLY GUARDED. This used to be a bare sequence of awaits, so
 * one failing DDL aborted init(), `pg()` returned null for the life of the process, and
 * every store degraded to "empty" — which is indistinguishable from "you have no data".
 * That is the durable half of the "my RSS feeds keep disappearing" report: a table
 * declared LATER in this function never gets created at all if an earlier one throws.
 * A schema step that fails must cost you that one table, not the whole database.
 */
async function migrate(db: Pg): Promise<void> {
  const step = async (sql: string, label: string): Promise<boolean> => {
    try {
      await db.query(sql);
      return true;
    } catch (err) {
      console.error(`[db] schema step failed (${label}) — continuing:`, (err as Error).message);
      return false;
    }
  };

  await step("CREATE EXTENSION IF NOT EXISTS vector;", "vector");

  await step(`
    CREATE TABLE IF NOT EXISTS history (
      id          TEXT PRIMARY KEY,
      tool        TEXT NOT NULL,
      query       TEXT NOT NULL,
      engine      TEXT,
      location    TEXT,
      language    TEXT,
      title       TEXT,
      subtitle    TEXT,
      data        JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "history");
  await step("CREATE INDEX IF NOT EXISTS idx_history_tool_created ON history (tool, created_at DESC);", "idx_history_tool_created");

  await step(`
    CREATE TABLE IF NOT EXISTS gsc_store (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "gsc_store");

  await step(`
    CREATE TABLE IF NOT EXISTS chat_memories (
      id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id                TEXT NOT NULL DEFAULT 'local',
      property               TEXT,
      kind                   TEXT NOT NULL DEFAULT 'fact',
      content                TEXT NOT NULL,
      embedding              vector(${EMBEDDING_DIM}) NOT NULL,
      source_conversation_id TEXT,
      importance             REAL NOT NULL DEFAULT 0.5,
      last_used_at           TIMESTAMPTZ,
      created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "chat_memories");
  await step("CREATE INDEX IF NOT EXISTS idx_mem_scope ON chat_memories (user_id, property);", "idx_mem_scope");
  await step(
    "CREATE INDEX IF NOT EXISTS idx_mem_embedding_hnsw ON chat_memories USING hnsw (embedding vector_cosine_ops);",
    "idx_mem_embedding_hnsw",
  );
  // Keyword-only memory, built the way kb_chunks is: a user with no embeddings key keeps
  // memories with no vector, recalled through `fts` (lib/ai/memory). Both are no-ops once applied,
  // and the HNSW index above skips NULL rows.
  await step("ALTER TABLE chat_memories ALTER COLUMN embedding DROP NOT NULL;", "chat_memories.embedding nullable");
  await step(
    "ALTER TABLE chat_memories ADD COLUMN IF NOT EXISTS fts tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;",
    "chat_memories.fts",
  );
  await step("CREATE INDEX IF NOT EXISTS idx_mem_fts ON chat_memories USING gin (fts);", "idx_mem_fts");

  await step(`
    CREATE TABLE IF NOT EXISTS kb_pages (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      property     TEXT NOT NULL,
      url          TEXT NOT NULL,
      title        TEXT,
      content_hash TEXT,
      lastmod      TIMESTAMPTZ,
      etag         TEXT,
      status       TEXT NOT NULL DEFAULT 'ok',
      token_count  INT NOT NULL DEFAULT 0,
      word_count   INT NOT NULL DEFAULT 0,
      chunk_count  INT NOT NULL DEFAULT 0,
      deleted_at   TIMESTAMPTZ,
      fetched_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (property, url)
    );
  `, "kb_pages");
  await step("CREATE INDEX IF NOT EXISTS idx_kb_pages_prop ON kb_pages (property);", "idx_kb_pages_prop");

  await step(`
    CREATE TABLE IF NOT EXISTS kb_chunks (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      page_id      UUID NOT NULL REFERENCES kb_pages(id) ON DELETE CASCADE,
      property     TEXT NOT NULL,
      url          TEXT NOT NULL,
      heading_path TEXT,
      chunk_index  INT NOT NULL,
      content      TEXT NOT NULL,
      token_count  INT NOT NULL DEFAULT 0,
      embedding    vector(${EMBEDDING_DIM}) NOT NULL,
      fts          tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(heading_path,'') || ' ' || content)) STORED,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "kb_chunks");
  await step("CREATE INDEX IF NOT EXISTS idx_kb_chunks_prop ON kb_chunks (property);", "idx_kb_chunks_prop");
  await step("CREATE INDEX IF NOT EXISTS idx_kb_chunks_page ON kb_chunks (page_id);", "idx_kb_chunks_page");
  await step("CREATE INDEX IF NOT EXISTS idx_kb_chunks_fts ON kb_chunks USING gin (fts);", "idx_kb_chunks_fts");
  // A user on a ChatGPT or Claude plan has no embeddings key: their pages are kept with no
  // vector and found by keyword search alone (lib/kb/retrieve), and a later sync with a key fills
  // the vectors in. Older databases have the column NOT NULL; dropping it is a no-op
  // once dropped, and the HNSW indexes below skip NULL rows (pgvector indexes only non-null vectors).
  await step("ALTER TABLE kb_chunks ALTER COLUMN embedding DROP NOT NULL;", "kb_chunks.embedding nullable");

  // halfvec halves the index size and is much faster to build; older pgvector builds
  // in the wild don't have it, so fall back to a plain vector HNSW index.
  {
    const ok = await step(
      `CREATE INDEX IF NOT EXISTS idx_kb_chunks_hnsw ON kb_chunks USING hnsw ((embedding::halfvec(${EMBEDDING_DIM})) halfvec_cosine_ops) WITH (m = 16, ef_construction = 200);`,
      "idx_kb_chunks_hnsw_halfvec",
    );
    if (!ok) {
      await step(
        "CREATE INDEX IF NOT EXISTS idx_kb_chunks_hnsw ON kb_chunks USING hnsw (embedding vector_cosine_ops);",
        "idx_kb_chunks_hnsw_fallback",
      );
    }
  }

  await step(`
    CREATE TABLE IF NOT EXISTS brand_brains (
      property        TEXT PRIMARY KEY,
      name            TEXT,
      status          TEXT NOT NULL DEFAULT 'empty',
      one_liner       TEXT,
      voice           JSONB,
      colors          JSONB,
      fonts           JSONB,
      tokens          JSONB,
      extraction      JSONB,
      banned_words    TEXT[] NOT NULL DEFAULT '{}',
      custom_words    TEXT[] NOT NULL DEFAULT '{}',
      allowed_words   TEXT[] NOT NULL DEFAULT '{}',
      logo_url        TEXT,
      favicon_url     TEXT,
      screenshot_url  TEXT,
      design_md       TEXT,
      apply_voice     BOOLEAN NOT NULL DEFAULT true,
      apply_banned    BOOLEAN NOT NULL DEFAULT true,
      formats         JSONB,
      built_at        TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "brand_brains");
  await step("ALTER TABLE brand_brains ADD COLUMN IF NOT EXISTS formats JSONB;", "brand_brains");

  await step(`
    CREATE TABLE IF NOT EXISTS flows (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      property    TEXT,
      name        TEXT NOT NULL DEFAULT 'Untitled flow',
      nodes       JSONB NOT NULL DEFAULT '[]',
      edges       JSONB NOT NULL DEFAULT '[]',
      viewport    JSONB,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "flows");
  await step("CREATE INDEX IF NOT EXISTS idx_flows_prop ON flows (property, updated_at DESC);", "idx_flows_prop");
  // `seq` is the short, human-friendly id shown in the UI; added after the fact.
  await step("ALTER TABLE flows ADD COLUMN IF NOT EXISTS seq SERIAL;", "flows");
  await step("CREATE UNIQUE INDEX IF NOT EXISTS idx_flows_seq ON flows (seq);", "idx_flows_seq");

  await step(`
    CREATE TABLE IF NOT EXISTS carousels (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq         SERIAL,
      property    TEXT,
      title       TEXT NOT NULL DEFAULT 'Untitled carousel',
      preset_id   TEXT NOT NULL DEFAULT 'bold-editorial',
      ratio       TEXT NOT NULL DEFAULT '4:5',
      quality     TEXT NOT NULL DEFAULT 'medium',
      source      JSONB NOT NULL DEFAULT '{}',
      brand       JSONB NOT NULL DEFAULT '{}',
      credit      JSONB NOT NULL DEFAULT '{}',
      slides      JSONB NOT NULL DEFAULT '[]',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "carousels");
  await step("CREATE INDEX IF NOT EXISTS idx_carousels_prop ON carousels (property, updated_at DESC);", "idx_carousels_prop");
  // Added after the fact: a carousel can now be painted by any reference-capable model,
  // not just gpt-image-2 on the OpenAI key. Nullable, so existing decks keep the old path.
  await step("ALTER TABLE carousels ADD COLUMN IF NOT EXISTS model_id TEXT;", "carousels.model_id");
  await step("ALTER TABLE carousels ADD COLUMN IF NOT EXISTS provider TEXT;", "carousels.provider");

  await step("CREATE UNIQUE INDEX IF NOT EXISTS idx_carousels_seq ON carousels (seq);", "idx_carousels_seq");

  await step(`
    CREATE TABLE IF NOT EXISTS carousel_templates (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      shortcode    TEXT UNIQUE NOT NULL,
      name         TEXT,
      handle       TEXT,
      topic        TEXT,
      hook         TEXT,
      style        TEXT,
      colors       JSONB NOT NULL DEFAULT '[]',
      slides       INT NOT NULL DEFAULT 0,
      cover        TEXT,
      image_prompt TEXT NOT NULL DEFAULT '',
      body_prompt  TEXT,
      preset       TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "carousel_templates");
  await step("CREATE INDEX IF NOT EXISTS idx_carousel_templates_created ON carousel_templates (created_at DESC);", "idx_carousel_templates_created");

  // Thumb AI's template library. Mirrors carousel_templates: a natural key with an
  // ON CONFLICT upsert, so re-adding the same YouTube video refreshes its row instead of
  // duplicating it. `source_key` is the video id for fetched templates and an "upload-…"
  // id for manual ones, which is what lets both kinds share one grid.
  await step(`
    CREATE TABLE IF NOT EXISTS thumb_templates (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source_key   TEXT UNIQUE NOT NULL,
      origin       TEXT NOT NULL DEFAULT 'upload',
      name         TEXT,
      channel      TEXT,
      topic        TEXT,
      style        TEXT,
      colors       JSONB NOT NULL DEFAULT '[]',
      cover        TEXT NOT NULL DEFAULT '',
      source_url   TEXT,
      views        BIGINT,
      image_prompt TEXT NOT NULL DEFAULT '',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "thumb_templates");
  await step("CREATE INDEX IF NOT EXISTS idx_thumb_templates_created ON thumb_templates (created_at DESC);", "idx_thumb_templates_created");

  // One cached run per Trends tab. The dashboard hits paid upstreams (DataForSEO for
  // news/trends, an X data provider for X), so re-running the same search on every mount was
  // spending money to redraw a screen the user had already seen. `tab` is the primary key
  // because the product rule is "show the last run, a new search replaces it" — there is
  // deliberately no history here; lib/history/store.ts owns that.
  await step(`
    CREATE TABLE IF NOT EXISTS trend_runs (
      tab         TEXT PRIMARY KEY,
      query       TEXT NOT NULL DEFAULT '',
      params      JSONB NOT NULL DEFAULT '{}',
      items       JSONB NOT NULL DEFAULT '[]',
      meta        JSONB NOT NULL DEFAULT '{}',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "trend_runs");

  // A Thumb AI job: the whole wizard spec, kept as JSONB because these blocks are
  // authored together and always read together.
  await step(`
    CREATE TABLE IF NOT EXISTS thumb_projects (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq         SERIAL,
      property    TEXT,
      title       TEXT NOT NULL DEFAULT '',
      template_id UUID,
      subject     JSONB NOT NULL DEFAULT '{}',
      background  JSONB NOT NULL DEFAULT '{}',
      text_style  JSONB NOT NULL DEFAULT '{}',
      extras      JSONB NOT NULL DEFAULT '{}',
      status      TEXT NOT NULL DEFAULT 'draft',
      error       TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "thumb_projects");
  await step("CREATE INDEX IF NOT EXISTS idx_thumb_projects_updated ON thumb_projects (updated_at DESC);", "idx_thumb_projects_updated");

  // Variants are ROWS, not a JSON array on the project: "customise this one" forks from a
  // specific variant, so the lineage (`parent_id`) has to be addressable.
  await step(`
    CREATE TABLE IF NOT EXISTS thumb_variants (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id UUID NOT NULL REFERENCES thumb_projects(id) ON DELETE CASCADE,
      idx        INT NOT NULL DEFAULT 0,
      image_url  TEXT NOT NULL DEFAULT '',
      prompt     TEXT NOT NULL DEFAULT '',
      spec       JSONB NOT NULL DEFAULT '{}',
      parent_id  UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "thumb_variants");
  await step("CREATE INDEX IF NOT EXISTS idx_thumb_variants_project ON thumb_variants (project_id, idx);", "idx_thumb_variants_project");

  await step(`
    CREATE TABLE IF NOT EXISTS rss_feeds (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      url        TEXT UNIQUE NOT NULL,
      title      TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "rss_feeds");

  // ---------------------------------------------------------------- X Master
  //
  // The searchable brain reuses kb_pages/kb_chunks under `property = 'x:@handle'` — one
  // namespace per owner, holding their posts, their inspiration accounts, and every asset
  // they drag in. These columns say WHAT a row is and HOW its text was produced, so the
  // corpus can be re-captioned later without guessing which model wrote which caption.
  await step("ALTER TABLE kb_pages  ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'url';", "kb_pages.source_kind");
  await step("ALTER TABLE kb_pages  ADD COLUMN IF NOT EXISTS source_ref  TEXT;", "kb_pages.source_ref");
  await step("ALTER TABLE kb_pages  ADD COLUMN IF NOT EXISTS media_meta  JSONB;", "kb_pages.media_meta");
  await step("ALTER TABLE kb_pages  ADD COLUMN IF NOT EXISTS derivation  JSONB;", "kb_pages.derivation");
  // Denormalised onto chunks deliberately: the hot retrieval CTE must filter without a join.
  await step("ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'url';", "kb_chunks.source_kind");
  await step("CREATE INDEX IF NOT EXISTS idx_kb_chunks_prop_kind ON kb_chunks (property, source_kind);", "idx_kb_chunks_prop_kind");
  // Generation used to re-retrieve the same top-k chunks forever, so asking twice produced the
  // same post twice. A source is marked used once it has informed a draft, and excluded from
  // MATERIAL retrieval afterwards. Voice retrieval still sees everything: style does not run out.
  await step("ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;", "kb_pages.used_at");
  await step("ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS use_count INT NOT NULL DEFAULT 0;", "kb_pages.use_count");
  await step("CREATE INDEX IF NOT EXISTS idx_kb_pages_used ON kb_pages (property, used_at);", "idx_kb_pages_used");

  await step(`
    CREATE TABLE IF NOT EXISTS x_accounts (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      property        TEXT NOT NULL,
      handle          TEXT NOT NULL,
      x_user_id       TEXT,
      role            TEXT NOT NULL DEFAULT 'inspiration',
      display_name    TEXT,
      avatar_url      TEXT,
      bio             TEXT,
      followers       INT NOT NULL DEFAULT 0,
      following       INT NOT NULL DEFAULT 0,
      statuses        INT NOT NULL DEFAULT 0,
      is_verified     BOOLEAN NOT NULL DEFAULT false,
      tier            TEXT,
      blurb           TEXT,
      settings        JSONB NOT NULL DEFAULT '{}'::jsonb,
      style_card      JSONB,
      last_indexed_at TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (property, handle)
    );
  `, "x_accounts");

  // Numeric post facts. kb_pages has nowhere to put metrics you must sort and filter on.
  await step(`
    CREATE TABLE IF NOT EXISTS x_posts (
      id               TEXT PRIMARY KEY,
      property         TEXT NOT NULL,
      handle           TEXT NOT NULL,
      author_followers INT NOT NULL DEFAULT 0,
      tier             TEXT,
      conversation_id  TEXT,
      in_reply_to_id   TEXT,
      is_reply         BOOLEAN NOT NULL DEFAULT false,
      is_thread_root   BOOLEAN NOT NULL DEFAULT false,
      thread_len       INT NOT NULL DEFAULT 1,
      text             TEXT NOT NULL,
      lang             TEXT,
      source_app       TEXT,
      url              TEXT NOT NULL,
      created_at       TIMESTAMPTZ NOT NULL,
      hour_utc         SMALLINT,
      like_count       INT NOT NULL DEFAULT 0,
      retweet_count    INT NOT NULL DEFAULT 0,
      reply_count      INT NOT NULL DEFAULT 0,
      quote_count      INT NOT NULL DEFAULT 0,
      view_count       BIGINT,
      bookmark_count   INT,
      media_kind       TEXT,
      media            JSONB NOT NULL DEFAULT '[]'::jsonb,
      ext_links        JSONB NOT NULL DEFAULT '[]'::jsonb,
      features         JSONB NOT NULL DEFAULT '{}'::jsonb,
      hook_pattern     TEXT,
      content_shape    TEXT,
      origin           TEXT NOT NULL DEFAULT 'indexed',
      draft_id         UUID,
      raw              JSONB,
      indexed_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_posts");
  // Retweets are someone else's words. They are kept (what an account amplifies is a real
  // signal) but must never reach the voice index — see lib/x/ingest.ts.
  await step("ALTER TABLE x_posts ADD COLUMN IF NOT EXISTS is_retweet BOOLEAN NOT NULL DEFAULT false;", "x_posts.is_retweet");
  // A pasted or uploaded post comes without counts. Unknown is null, never 0: nobody counted isn't nobody liked.
  for (const count of ["like_count", "retweet_count", "reply_count", "quote_count"]) {
    await step(`ALTER TABLE x_posts ALTER COLUMN ${count} DROP NOT NULL, ALTER COLUMN ${count} DROP DEFAULT;`, `x_posts.${count}`);
  }
  await step("CREATE INDEX IF NOT EXISTS idx_x_posts_prop_handle ON x_posts (property, handle, created_at DESC);", "idx_x_posts_prop_handle");
  await step("CREATE INDEX IF NOT EXISTS idx_x_posts_likes ON x_posts (property, like_count DESC);", "idx_x_posts_likes");

  // Velocity beats a snapshot, and it is what a per-user refit needs.
  await step(`
    CREATE TABLE IF NOT EXISTS x_post_metrics (
      post_id       TEXT NOT NULL,
      captured_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      age_minutes   INT,
      like_count    INT,
      retweet_count INT,
      reply_count   INT,
      quote_count   INT,
      view_count    BIGINT,
      bookmark_count INT,
      PRIMARY KEY (post_id, captured_at)
    );
  `, "x_post_metrics");

  await step(`
    CREATE TABLE IF NOT EXISTS x_assets (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      property   TEXT NOT NULL,
      kind       TEXT NOT NULL,
      label      TEXT,
      file_name  TEXT,
      source_url TEXT,
      sha256     TEXT NOT NULL,
      bytes      BIGINT,
      kb_url     TEXT,
      meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
      derivation JSONB,
      status     TEXT NOT NULL DEFAULT 'pending',
      error      TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (property, kind, sha256)
    );
  `, "x_assets");

  // One row is one post or thread. `scheduled_at` is an INTENTION on the planning board —
  // this app creates assets and hands off; it does not publish. The column exists so adding
  // a scheduler later is additive rather than a migration.
  await step(`
    CREATE TABLE IF NOT EXISTS x_drafts (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      property     TEXT NOT NULL,
      title        TEXT,
      kind         TEXT NOT NULL DEFAULT 'single',
      tweets       JSONB NOT NULL DEFAULT '[]'::jsonb,
      status       TEXT NOT NULL DEFAULT 'draft',
      scheduled_at TIMESTAMPTZ,
      timezone     TEXT,
      posted_at    TIMESTAMPTZ,
      score        JSONB,
      idea_id      UUID,
      model        TEXT,
      prompt       TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_drafts");
  await step("CREATE INDEX IF NOT EXISTS idx_x_drafts_sched ON x_drafts (property, status, scheduled_at);", "idx_x_drafts_sched");

  // Provenance: which retrieved chunks informed this draft. `snapshot` is denormalised so the
  // trail survives the chunk being re-indexed or deleted.
  await step(`
    CREATE TABLE IF NOT EXISTS x_draft_sources (
      id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      draft_id  UUID NOT NULL REFERENCES x_drafts(id) ON DELETE CASCADE,
      chunk_id  UUID,
      kb_url    TEXT,
      rank      INT,
      rrf_score DOUBLE PRECISION,
      used      BOOLEAN NOT NULL DEFAULT true,
      snapshot  TEXT NOT NULL
    );
  `, "x_draft_sources");

  // A PROFILE is the workspace: one owner handle plus its niche, branding, voice, trackers and
  // settings. Everything else in X Master hangs off a profile id, so a user can run several
  // (a personal account and a company account) without their brains bleeding into each other.
  await step(`
    CREATE TABLE IF NOT EXISTS x_profiles (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq             SERIAL,
      property        TEXT UNIQUE NOT NULL,
      name            TEXT NOT NULL,
      handle          TEXT NOT NULL,
      profile_url     TEXT,
      niche           TEXT,
      audience        TEXT,
      goals           TEXT,
      -- 'brand' pulls colours from brand_brains; 'custom' uses the inline palette.
      branding_mode   TEXT NOT NULL DEFAULT 'custom',
      brand_property  TEXT,
      colors          JSONB NOT NULL DEFAULT '{}'::jsonb,
      -- 'manual' = the user wrote it; 'learned' = distilled from indexed posts.
      voice_mode      TEXT NOT NULL DEFAULT 'manual',
      voice           JSONB,
      settings        JSONB NOT NULL DEFAULT '{}'::jsonb,
      onboarding_step INT NOT NULL DEFAULT 0,
      onboarded_at    TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_profiles");
  await step("CREATE UNIQUE INDEX IF NOT EXISTS idx_x_profiles_seq ON x_profiles (seq);", "idx_x_profiles_seq");

  // Incremental numbering everywhere, so every object has a short human-quotable id (#12)
  // alongside its uuid.
  await step("ALTER TABLE x_accounts ADD COLUMN IF NOT EXISTS seq SERIAL;", "x_accounts.seq");
  await step("ALTER TABLE x_drafts   ADD COLUMN IF NOT EXISTS seq SERIAL;", "x_drafts.seq");
  await step("ALTER TABLE x_assets   ADD COLUMN IF NOT EXISTS seq SERIAL;", "x_assets.seq");
  await step("ALTER TABLE x_drafts   ADD COLUMN IF NOT EXISTS media_kind TEXT NOT NULL DEFAULT 'text';", "x_drafts.media_kind");

  // Sample posts the user pastes during onboarding, before any account is indexed. They are
  // the only voice signal available on a brand-new account with no history worth indexing.
  await step(`
    CREATE TABLE IF NOT EXISTS x_samples (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq        SERIAL,
      property   TEXT NOT NULL,
      text       TEXT NOT NULL,
      source_url TEXT,
      note       TEXT,
      indexed_at TIMESTAMPTZ,
      kb_url     TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_samples");

  // What to watch and how often. `interval_minutes` runs only while the app is open — a
  // local-first app has no server to fire a job on a closed laptop, and the UI says so.
  await step(`
    CREATE TABLE IF NOT EXISTS x_trackers (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq              SERIAL,
      property         TEXT NOT NULL,
      kind             TEXT NOT NULL,
      target           TEXT NOT NULL,
      label            TEXT,
      enabled          BOOLEAN NOT NULL DEFAULT true,
      interval_minutes INT NOT NULL DEFAULT 1440,
      last_run_at      TIMESTAMPTZ,
      last_result      JSONB,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (property, kind, target)
    );
  `, "x_trackers");
  // Profiles read from X, so an account's id is only paid for once (lib/x/people).
  await step(`
    CREATE TABLE IF NOT EXISTS x_people (
      handle  TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      profile JSONB NOT NULL,
      read_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_people");
  // Posts and people someone removed from this copy, which must not come back (lib/x/removed).
  await step(`
    CREATE TABLE IF NOT EXISTS x_removed (
      kind       TEXT NOT NULL,
      ref        TEXT NOT NULL,
      user_id    TEXT,
      removed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, ref)
    );
  `, "x_removed");

  // Post templates distilled from the X-virality corpus. Structural only — the corpus's
  // word-level artifacts are a 2026 AI news vocabulary and do not transfer to other niches.
  await step(`
    CREATE TABLE IF NOT EXISTS x_templates (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq          SERIAL,
      slug         TEXT UNIQUE NOT NULL,
      name         TEXT NOT NULL,
      shape        TEXT NOT NULL,
      description  TEXT,
      skeleton     TEXT NOT NULL,
      example      TEXT,
      best_format  TEXT,
      reach_lift   REAL,
      saves_lift   REAL,
      sample_n     INT,
      significant  BOOLEAN NOT NULL DEFAULT false,
      builtin      BOOLEAN NOT NULL DEFAULT true,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_templates");

  // Chat threads. Indexed like anything else the user writes: what they ask the agent is a
  // real signal about what they care about, and losing it on refresh made the agent amnesiac
  // between sessions even though the underlying endpoint supports memory.
  await step(`
    CREATE TABLE IF NOT EXISTS x_chats (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq        SERIAL,
      property   TEXT NOT NULL,
      title      TEXT,
      messages   JSONB NOT NULL DEFAULT '[]'::jsonb,
      indexed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "x_chats");
  await step("CREATE INDEX IF NOT EXISTS idx_x_chats_prop ON x_chats (property, updated_at DESC);", "idx_x_chats_prop");

  await step(`
    CREATE TABLE IF NOT EXISTS x_ideas (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      property    TEXT NOT NULL,
      source      TEXT NOT NULL,
      dedupe_hash TEXT NOT NULL,
      title       TEXT NOT NULL,
      angle       TEXT,
      body        TEXT,
      shape       TEXT,
      evidence    JSONB NOT NULL DEFAULT '[]'::jsonb,
      relevance   REAL,
      status      TEXT NOT NULL DEFAULT 'new',
      expires_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (property, dedupe_hash)
    );
  `, "x_ideas");
  // These must come AFTER the CREATE above: step() deliberately swallows failures so one bad
  // statement cannot abort the whole migration, which also means an ALTER emitted too early
  // fails silently and the column is simply never there. Runtime then 500s on a missing column.
  await step("ALTER TABLE x_ideas ADD COLUMN IF NOT EXISTS seq SERIAL;", "x_ideas.seq");
  await step("ALTER TABLE x_ideas ADD COLUMN IF NOT EXISTS saved BOOLEAN NOT NULL DEFAULT false;", "x_ideas.saved");
  await step("ALTER TABLE x_ideas ADD COLUMN IF NOT EXISTS template_id UUID;", "x_ideas.template_id");

  // ---------------------------------------------------------------- RSS archive
  //
  // A feed only ever ships its newest window (often 10 items), so "load more" has nothing to
  // page through unless we keep what we have already seen. Every refresh upserts here, and the
  // archive grows past the publisher's window over time. `guid` is the entry's guid, falling
  // back to its link, so a re-titled post is updated in place rather than duplicated.
  await step(`
    CREATE TABLE IF NOT EXISTS rss_items (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      feed_id       UUID NOT NULL REFERENCES rss_feeds(id) ON DELETE CASCADE,
      guid          TEXT NOT NULL,
      title         TEXT NOT NULL,
      url           TEXT,
      snippet       TEXT,
      image         TEXT,
      author        TEXT,
      published_at  TIMESTAMPTZ,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (feed_id, guid)
    );
  `, "rss_items");
  // Newest-first paging per feed. COALESCE mirrors the ORDER BY the reader uses, so an entry
  // with no date sorts by when we first saw it instead of falling to the bottom forever.
  await step(
    "CREATE INDEX IF NOT EXISTS idx_rss_items_feed_order ON rss_items (feed_id, (COALESCE(published_at, first_seen_at)) DESC);",
    "idx_rss_items_feed_order",
  );
  // Which remote page to try next when the archive runs out, and whether the publisher has any.
  await step("ALTER TABLE rss_feeds ADD COLUMN IF NOT EXISTS next_page INT NOT NULL DEFAULT 2;", "rss_feeds.next_page");
  await step("ALTER TABLE rss_feeds ADD COLUMN IF NOT EXISTS exhausted BOOLEAN NOT NULL DEFAULT false;", "rss_feeds.exhausted");

  // ---------------------------------------------------------------- Brain
  //
  // One graph over everything the user does in the app. A node is anything worth
  // remembering — a tool run, a keyword, a domain, a page, a chat, a search — and an edge is a
  // reason two of them belong together. Nodes are keyed by a DETERMINISTIC id
  // (`kind:normalised-label`) so the same keyword seen by Keyword Research and mentioned in a
  // chat collapses into one node: shared entities are what turn a list of runs into a graph.
  //
  // The node text also goes into kb_pages/kb_chunks under property 'brain', so AI chat can
  // retrieve it with the same hybrid search as everything else. This table is the map; the KB
  // is the memory.
  await step(`
    CREATE TABLE IF NOT EXISTS brain_nodes (
      id           TEXT PRIMARY KEY,
      kind         TEXT NOT NULL,
      label        TEXT NOT NULL,
      summary      TEXT,
      ref          TEXT,
      href         TEXT,
      property     TEXT,
      weight       REAL NOT NULL DEFAULT 1,
      hits         INT  NOT NULL DEFAULT 1,
      meta         JSONB NOT NULL DEFAULT '{}'::jsonb,
      embedding    vector(${EMBEDDING_DIM}),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "brain_nodes");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_nodes_kind ON brain_nodes (kind);", "idx_brain_nodes_kind");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_nodes_created ON brain_nodes (created_at DESC);", "idx_brain_nodes_created");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_nodes_seen ON brain_nodes (last_seen_at DESC);", "idx_brain_nodes_seen");
  await step(
    "CREATE INDEX IF NOT EXISTS idx_brain_nodes_label_trgm ON brain_nodes (lower(label));",
    "idx_brain_nodes_label",
  );
  await step(
    "CREATE INDEX IF NOT EXISTS idx_brain_nodes_hnsw ON brain_nodes USING hnsw (embedding vector_cosine_ops);",
    "idx_brain_nodes_hnsw",
  );

  await step(`
    CREATE TABLE IF NOT EXISTS brain_edges (
      source     TEXT NOT NULL REFERENCES brain_nodes(id) ON DELETE CASCADE,
      target     TEXT NOT NULL REFERENCES brain_nodes(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL,
      weight     REAL NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (source, target, kind),
      CHECK (source <> target)
    );
  `, "brain_edges");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_edges_target ON brain_edges (target);", "idx_brain_edges_target");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_edges_created ON brain_edges (created_at DESC);", "idx_brain_edges_created");

  // Two clocks, on purpose. created_at / last_seen_at are when the THING happened — a backfilled
  // audit from March must not count as today's growth. touched_at is when the BRAIN last wrote
  // the row, and it is what the live view follows: without it a backfill writes hundreds of
  // nodes stamped in the past and a "what changed since my cursor" poll never sees one of them.
  await step("ALTER TABLE brain_nodes ADD COLUMN IF NOT EXISTS touched_at TIMESTAMPTZ NOT NULL DEFAULT now();", "brain_nodes.touched_at");
  await step("ALTER TABLE brain_edges ADD COLUMN IF NOT EXISTS touched_at TIMESTAMPTZ NOT NULL DEFAULT now();", "brain_edges.touched_at");
  // Millisecond precision: the cursor round-trips through a JavaScript Date, which drops
  // microseconds. Stored at full precision, `touched_at > cursor` would re-send the newest rows
  // on every poll forever.
  await step("ALTER TABLE brain_nodes ALTER COLUMN touched_at SET DEFAULT date_trunc('milliseconds', now());", "brain_nodes.touched_at.default");
  await step("ALTER TABLE brain_edges ALTER COLUMN touched_at SET DEFAULT date_trunc('milliseconds', now());", "brain_edges.touched_at.default");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_nodes_touched ON brain_nodes (touched_at);", "idx_brain_nodes_touched");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_edges_touched ON brain_edges (touched_at);", "idx_brain_edges_touched");

  // Which history rows have already been folded into the graph, so a backfill is resumable and
  // never double-counts `hits`.
  // Deletions a live view has to hear about (forgotten nodes, pruned entities, edges a refreshed
  // run dropped). Swept after a day.
  await step(`
    CREATE TABLE IF NOT EXISTS brain_tombstones (
      kind       TEXT NOT NULL,
      key        TEXT NOT NULL,
      touched_at TIMESTAMPTZ NOT NULL DEFAULT date_trunc('milliseconds', now()),
      PRIMARY KEY (kind, key)
    );
  `, "brain_tombstones");
  await step("CREATE INDEX IF NOT EXISTS idx_brain_tombstones_touched ON brain_tombstones (touched_at);", "idx_brain_tombstones_touched");

  // User preferences for the Brain — currently just "pause remembering".
  await step(`
    CREATE TABLE IF NOT EXISTS brain_prefs (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "brain_prefs");

  // Lexical search over the graph. Computed per query, the tsvector cost ~250 ms at 5,000 nodes
  // and blocked the event loop before every chat turn; stored and indexed it is sub-millisecond.
  await step(
    "ALTER TABLE brain_nodes ADD COLUMN IF NOT EXISTS fts tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(label,'') || ' ' || coalesce(summary,''))) STORED;",
    "brain_nodes.fts",
  );
  await step("CREATE INDEX IF NOT EXISTS idx_brain_nodes_fts ON brain_nodes USING gin (fts);", "idx_brain_nodes_fts");
  // brainContextFor excludes the current conversation's tool calls; the chat linker finds them.
  await step(
    "CREATE INDEX IF NOT EXISTS idx_brain_nodes_conv ON brain_nodes ((meta->>'conversationId')) WHERE kind = 'tool';",
    "idx_brain_nodes_conv",
  );

  await step(`
    CREATE TABLE IF NOT EXISTS brain_ingested (
      source_key  TEXT PRIMARY KEY,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "brain_ingested");

  // One Brain per property (lib/brain/scope). `scope` is the Brain a node lives in ('' is
  // General). Deliberately nullable with no default: NULL marks a node written before Brains
  // were split, which lib/brain/migrate.ts moves into the right Brain once and then fills in.
  await step("ALTER TABLE brain_nodes ADD COLUMN IF NOT EXISTS scope TEXT;", "brain_nodes.scope");
  await step(
    "CREATE INDEX IF NOT EXISTS idx_brain_nodes_scope ON brain_nodes (scope, kind, last_seen_at DESC);",
    "idx_brain_nodes_scope",
  );
  await step(
    "CREATE INDEX IF NOT EXISTS idx_brain_nodes_scope_touched ON brain_nodes (scope, touched_at);",
    "idx_brain_nodes_scope_touched",
  );
  // The Brain each saved run belongs to, so re-extracting history lands every row back in its
  // own Brain and the same lookup for two sites is two rows. NULL = saved before this existed.
  // Notes saved from a chat link back to it the same way its tool calls do (ingest.ts).
  await step(
    "CREATE INDEX IF NOT EXISTS idx_brain_nodes_conv_note ON brain_nodes ((meta->>'conversationId')) WHERE kind = 'note';",
    "idx_brain_nodes_conv_note",
  );
  await step("ALTER TABLE history ADD COLUMN IF NOT EXISTS scope TEXT;", "history.scope");
  await step("CREATE INDEX IF NOT EXISTS idx_history_scope ON history (scope, created_at DESC);", "idx_history_scope");
  // A run's list summary (lib/history/meta): the scores, counts and duration an audit card shows,
  // so listing runs never detoasts their multi-MB reports. NULL for tools that keep none.
  await step("ALTER TABLE history ADD COLUMN IF NOT EXISTS meta JSONB;", "history.meta");
  // Fill it in once for audits saved before the column, or this version of the summary, existed. auditMetaStale is
  // what makes it once: every audit row gets an object here — '{}' for a row with no report, so a malformed
  // row is not detoasted again on every boot — and saves write their own from then on. A row
  // restored from an older backup arrives with NULL and is picked up on the next boot.
  await step(
    `UPDATE history SET meta = CASE WHEN jsonb_typeof(data->'report') = 'object' THEN ${auditMetaSql("data")} ELSE '{}'::jsonb END
      WHERE tool = 'audit' AND ${auditMetaStale("meta")};`,
    "history.meta.backfill",
  );
  // The line under a run's name was written with the score too.
  await step(`UPDATE history SET subtitle = '${NOTHING_LINE}' WHERE tool = 'audit' AND meta->'nothingRead' = 'true'::jsonb AND subtitle LIKE 'Health %';`, "history.subtitle.nothing");

  // ---------------------------------------------------------------- Planner
  //
  // One row per object on a planner page (lib/planner/types): a note, a sticker, a stroke, a
  // connector. Not one JSONB blob per page like `flows`, for two reasons. The board saves a
  // DIFF, so a quick note added from the dock while that page is open in another window is
  // never overwritten by the board's next save. And month and week pages list what is on each
  // day across every page, which is a query over `day`, not a scan inside blobs.
  //
  // `id` is the xyflow node/edge id the board minted, globally unique, so moving an item to
  // another day's page is an upsert that rewrites its `page`. `day` is the user's LOCAL
  // calendar day, never an instant. `data` is the serialised node or edge itself. `property`
  // is the site selected when the item was made; the planner is not filtered by it.
  await step(`
    CREATE TABLE IF NOT EXISTS planner_items (
      id          TEXT PRIMARY KEY,
      page        TEXT NOT NULL,
      kind        TEXT NOT NULL,
      day         DATE,
      data        JSONB NOT NULL DEFAULT '{}',
      property    TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "planner_items");
  await step("CREATE INDEX IF NOT EXISTS idx_planner_items_page ON planner_items (page);", "idx_planner_items_page");
  await step("CREATE INDEX IF NOT EXISTS idx_planner_items_day ON planner_items (day);", "idx_planner_items_day");

  // ---------------------------------------------------------------- Library
  //
  // Every file the app GENERATES for the user to keep or send — an audit PDF or CSV pack, a
  // report CSV saved from a table, a chat deliverable, an upload (lib/library). Carousels,
  // thumbnails, flows and X Master files are not copied in here: the Library lists them straight
  // from their own tables (a read-time union), so deleting one on its own page removes it here
  // too and nothing dangles.
  //
  // The bytes live in <data>/library/<yyyy-mm>/<sha256>.<ext>, content-addressed so the same
  // bytes saved twice are one file; `rel_path` is that path under library/, and `url` the
  // /api/library/file link, kept as a column because Storage & cleanup finds a file's users by
  // scanning for `name=` references (lib/cleanup/refs). `seq` is the short #id users quote.
  // `scope` is the Brain the file belongs to ('' = General), captured when it was made.
  // Created here rather than lazily: a restore builds its database through this function.
  await step(`
    CREATE TABLE IF NOT EXISTS library_items (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq         SERIAL,
      scope       TEXT NOT NULL DEFAULT '',
      property    TEXT,
      kind        TEXT NOT NULL,
      title       TEXT NOT NULL DEFAULT '',
      origin      TEXT NOT NULL DEFAULT 'upload',
      source_kind TEXT,
      source_id   TEXT,
      file_name   TEXT NOT NULL,
      rel_path    TEXT NOT NULL,
      url         TEXT,
      mime        TEXT NOT NULL DEFAULT 'application/octet-stream',
      bytes       BIGINT NOT NULL DEFAULT 0,
      sha256      TEXT NOT NULL,
      preview     JSONB NOT NULL DEFAULT '{}'::jsonb,
      meta        JSONB NOT NULL DEFAULT '{}'::jsonb,
      status      TEXT NOT NULL DEFAULT 'ready',
      pinned      BOOLEAN NOT NULL DEFAULT false,
      deleted_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "library_items");
  await step("CREATE UNIQUE INDEX IF NOT EXISTS idx_library_items_seq ON library_items (seq);", "idx_library_items_seq");
  await step(
    "CREATE INDEX IF NOT EXISTS idx_library_items_scope ON library_items (scope, created_at DESC);",
    "idx_library_items_scope",
  );
  await step("CREATE INDEX IF NOT EXISTS idx_library_items_kind ON library_items (kind);", "idx_library_items_kind");
  await step(
    "CREATE INDEX IF NOT EXISTS idx_library_items_source ON library_items (source_kind, source_id);",
    "idx_library_items_source",
  );
  // Registering the same bytes twice in one Brain returns the item already there (an agent that
  // retries, a double click), and this is what makes that atomic. Deleted rows are left out, so a
  // file deleted and saved again is a new item.
  await step(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_library_items_live_sha ON library_items (scope, sha256) WHERE deleted_at IS NULL;",
    "idx_library_items_live_sha",
  );
  await step("CREATE INDEX IF NOT EXISTS idx_library_items_rel ON library_items (rel_path);", "idx_library_items_rel");

  // AI chat runs: one row per turn the server runs on its own, so a
  // reload can replay it and the next launch can mark a run the app quit in the middle of as
  // `interrupted`. `events` is the run's event log (content deltas are dropped once the message is
  // saved); the conversation itself stays a `history` row (tool 'chat').
  await step(`
    CREATE TABLE IF NOT EXISTS chat_runs (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      scope           TEXT NOT NULL DEFAULT '',
      property        TEXT,
      surface         TEXT NOT NULL DEFAULT 'chat',
      status          TEXT NOT NULL DEFAULT 'running',
      model           TEXT,
      events          JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_seq        INTEGER NOT NULL DEFAULT 0,
      error           TEXT,
      started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "chat_runs");
  await step(
    "CREATE INDEX IF NOT EXISTS idx_chat_runs_conv ON chat_runs (conversation_id, started_at DESC);",
    "idx_chat_runs_conv",
  );
  await step("CREATE INDEX IF NOT EXISTS idx_chat_runs_status ON chat_runs (status, updated_at DESC);", "idx_chat_runs_status");

  // Dashboard AI Insights: one row per property per data-through day, so the ticker shows
  // instantly on open, keeps a history for its sparklines and "what changed this week", and is
  // recomputed only when Search Console has a newer day. Kept out of gsc_store on purpose: Storage
  // cleanup may delete gsc_store report blobs, and that would wipe the first-seen history.
  await step(`
    CREATE TABLE IF NOT EXISTS gsc_insights (
      property     TEXT NOT NULL,
      data_through DATE NOT NULL,
      dataset_rev  TEXT,
      computed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      status       TEXT NOT NULL DEFAULT 'ready',
      cards        JSONB NOT NULL DEFAULT '[]'::jsonb,
      narrative    JSONB,
      PRIMARY KEY (property, data_through)
    );
  `, "gsc_insights");
  // When a query, a page or a sitemap URL was first and last seen for a property: what makes "new
  // keyword", "new page" and "new page not indexed" honest beyond a single 28-day comparison.
  await step(`
    CREATE TABLE IF NOT EXISTS gsc_seen (
      property   TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('query', 'page', 'url')),
      key        TEXT NOT NULL,
      first_seen DATE NOT NULL,
      last_seen  DATE NOT NULL,
      source     TEXT,
      PRIMARY KEY (property, kind, key)
    );
  `, "gsc_seen");
  await step("CREATE INDEX IF NOT EXISTS idx_gsc_seen_first ON gsc_seen (property, kind, first_seen DESC);", "idx_gsc_seen_first");

  // ---------------------------------------------------------------- Schedules and reminders
  //
  // Free tasks the user scheduled from AI chat (an audit crawl, an internal-links crawl, a
  // Search Console refresh, a local backup, an llms.txt rebuild without AI) and reminders on
  // planner notes (kind 'reminder', one time). lib/schedule/ticker runs what is due every minute
  // while the app is open. Times are the user's LOCAL wall clock: cadence + weekday / month_day /
  // once_date + time_of_day 'HH:MM'; next_run is the instant that works out to, recomputed from
  // "now" after every run, so a week the app was closed costs one catch-up run, not seven.
  // `scope` is the Brain (lib/brain/scope) a chat may see and change it from.
  await step(`
    CREATE TABLE IF NOT EXISTS schedules (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      seq          SERIAL,
      property     TEXT NOT NULL,
      scope        TEXT NOT NULL DEFAULT '',
      kind         TEXT NOT NULL,
      params       JSONB NOT NULL DEFAULT '{}'::jsonb,
      cadence      TEXT NOT NULL,
      weekday      SMALLINT,
      month_day    SMALLINT,
      once_date    DATE,
      time_of_day  TEXT NOT NULL,
      next_run     TIMESTAMPTZ,
      last_run     TIMESTAMPTZ,
      last_result  JSONB,
      enabled      BOOLEAN NOT NULL DEFAULT true,
      created_by   TEXT NOT NULL DEFAULT 'chat',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "schedules");
  await step("CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_seq ON schedules (seq);", "idx_schedules_seq");
  await step("CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules (enabled, next_run);", "idx_schedules_due");
  await step("CREATE INDEX IF NOT EXISTS idx_schedules_scope ON schedules (scope, next_run);", "idx_schedules_scope");

  // What the app shell's notification layer shows: a reminder that came due, a scheduled task that
  // finished. `dedupe_key` (schedule + the run's due time) keeps one event to one row however many
  // ticks see it; read rows are pruned after 30 days.
  await step(`
    CREATE TABLE IF NOT EXISTS notifications (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      dedupe_key   TEXT NOT NULL UNIQUE,
      kind         TEXT NOT NULL,
      tone         TEXT NOT NULL DEFAULT 'info',
      title        TEXT NOT NULL,
      body         TEXT NOT NULL DEFAULT '',
      href         TEXT,
      property     TEXT,
      scope        TEXT NOT NULL DEFAULT '',
      schedule_id  UUID,
      due_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      read_at      TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "notifications");
  await step("CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (read_at, due_at DESC);", "idx_notifications_unread");

  // ---------------------------------------------------------------- AI Visibility tracking
  //
  // lib/geo/visibility/store.ts. A keyword set per Brain and target domain (aivis_sets +
  // aivis_keywords), runs over it (aivis_runs) and one row per keyword × platform check
  // (aivis_checks) holding the DataForSEO task id — so a closed app or a restart resumes collecting
  // (results are kept 30 days) — and only the parsed facts of each answer, never the raw answer.
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_sets (
      id          TEXT PRIMARY KEY,
      scope       TEXT NOT NULL DEFAULT '',
      target      TEXT NOT NULL,
      own         BOOLEAN NOT NULL DEFAULT false,
      brand       TEXT NOT NULL DEFAULT '',
      brand_terms JSONB NOT NULL DEFAULT '[]'::jsonb,
      gsc_range   JSONB,
      selection   JSONB NOT NULL DEFAULT '{"mode":"top","top":100}'::jsonb,
      filter      JSONB NOT NULL DEFAULT '{}'::jsonb,
      labs_total  INTEGER,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (scope, target)
    );
  `, "aivis_sets");
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_keywords (
      set_id      TEXT NOT NULL,
      key         TEXT NOT NULL,
      keyword     TEXT NOT NULL,
      sources     JSONB NOT NULL DEFAULT '[]'::jsonb,
      branded     BOOLEAN NOT NULL DEFAULT false,
      lang        TEXT,
      impressions INTEGER,
      clicks      INTEGER,
      position    REAL,
      checked_impressions INTEGER,
      volume      INTEGER,
      rank        INTEGER,
      url         TEXT,
      aio_cited   BOOLEAN,
      seq         SERIAL,
      PRIMARY KEY (set_id, key)
    );
  `, "aivis_keywords");
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_runs (
      id            TEXT PRIMARY KEY,
      set_id        TEXT NOT NULL,
      scope         TEXT NOT NULL DEFAULT '',
      target        TEXT NOT NULL,
      brand         TEXT NOT NULL DEFAULT '',
      status        TEXT NOT NULL DEFAULT 'posting',
      queue         TEXT NOT NULL DEFAULT 'standard',
      platforms     JSONB NOT NULL DEFAULT '[]'::jsonb,
      location_name TEXT NOT NULL DEFAULT 'United States',
      language_code TEXT NOT NULL DEFAULT 'en',
      kind          TEXT NOT NULL DEFAULT 'all',
      keyword_count INTEGER NOT NULL DEFAULT 0,
      estimate      DOUBLE PRECISION NOT NULL DEFAULT 0,
      extra_cost    DOUBLE PRECISION NOT NULL DEFAULT 0,
      models        JSONB NOT NULL DEFAULT '{}'::jsonb,
      summary       JSONB,
      error         TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at   TIMESTAMPTZ
    );
  `, "aivis_runs");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_runs_set ON aivis_runs (set_id, created_at DESC);", "idx_aivis_runs_set");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_runs_status ON aivis_runs (status);", "idx_aivis_runs_status");
  // One active run per keyword set, enforced by the database: three simultaneous starts on one
  // approval used to create three runs (and pay three times). A paused run is still active — it is
  // continued, not started again.
  await step(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_aivis_runs_one_active ON aivis_runs (set_id) WHERE status IN ('posting','running','stopping','paused');",
    "idx_aivis_runs_one_active",
  );
  // Columns added after the tables themselves.
  await step("ALTER TABLE aivis_runs ADD COLUMN IF NOT EXISTS extra_cost DOUBLE PRECISION NOT NULL DEFAULT 0;", "aivis_runs.extra_cost");
  await step("ALTER TABLE aivis_sets ADD COLUMN IF NOT EXISTS labs_fetched INTEGER;", "aivis_sets.labs_fetched");
  await step("ALTER TABLE aivis_keywords ADD COLUMN IF NOT EXISTS gsc_stale BOOLEAN NOT NULL DEFAULT false;", "aivis_keywords.gsc_stale");
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_checks (
      run_id    TEXT NOT NULL,
      platform  TEXT NOT NULL,
      key       TEXT NOT NULL,
      status    TEXT NOT NULL DEFAULT 'pending',
      tag       TEXT,
      task_id   TEXT,
      state     SMALLINT,
      position  SMALLINT,
      cost      DOUBLE PRECISION NOT NULL DEFAULT 0,
      error     TEXT,
      facts     JSONB,
      posted_at TIMESTAMPTZ,
      done_at   TIMESTAMPTZ,
      PRIMARY KEY (run_id, platform, key)
    );
  `, "aivis_checks");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_checks_status ON aivis_checks (run_id, status);", "idx_aivis_checks_status");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_checks_task ON aivis_checks (task_id);", "idx_aivis_checks_task");

  // ---------------------------------------------------------------- Query Fan-Out
  //
  // lib/geo/fanout/store.ts. The searches an AI ran to answer a keyword, kept apart from
  // aivis_checks so they outlive pruneOldChecks: one row per Brain × folded query × engine × the
  // keyword it came from, with the brand state of the newest answer that produced it and the last
  // sources (run or answer ids) counted, so a task collected twice is counted once. The on-demand
  // answers ("get fan-out for a keyword") and the Opportunities analyses have their own tables.
  await step(`
    CREATE TABLE IF NOT EXISTS fanout_queries (
      scope      TEXT NOT NULL DEFAULT '',
      qkey       TEXT NOT NULL,
      query      TEXT NOT NULL,
      engine     TEXT NOT NULL,
      kw_key     TEXT NOT NULL,
      keyword    TEXT NOT NULL,
      brand      TEXT NOT NULL DEFAULT 'none',
      kind       TEXT,
      times      INTEGER NOT NULL DEFAULT 1,
      srcs       TEXT[] NOT NULL DEFAULT '{}',
      first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, qkey, engine, kw_key)
    );
  `, "fanout_queries");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_queries_scope ON fanout_queries (scope, last_seen DESC);", "idx_fanout_queries_scope");
  await step(`
    CREATE TABLE IF NOT EXISTS fanout_answers (
      id         TEXT PRIMARY KEY,
      scope      TEXT NOT NULL DEFAULT '',
      kw_key     TEXT NOT NULL,
      keyword    TEXT NOT NULL,
      engine     TEXT NOT NULL,
      data       JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "fanout_answers");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_answers_scope ON fanout_answers (scope, kw_key, created_at DESC);", "idx_fanout_answers_scope");
  await step(`
    CREATE TABLE IF NOT EXISTS fanout_analyses (
      id         TEXT PRIMARY KEY,
      scope      TEXT NOT NULL DEFAULT '',
      kind       TEXT NOT NULL,
      data       JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "fanout_analyses");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_analyses_scope ON fanout_analyses (scope, kind, created_at DESC);", "idx_fanout_analyses_scope");
  // Which Brains had their existing AI Visibility checks read into fanout_queries (once each).
  await step("CREATE TABLE IF NOT EXISTS fanout_backfill (scope TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now());", "fanout_backfill");

  // ---------------------------------------------------------------- AI Visibility: done keywords + mentions
  //
  // lib/geo/visibility/findings.ts. Check rows are pruned (KEEP_RUNS_WITH_CHECKS), so what a check
  // FOUND is copied out as results arrive: per keyword, when a result was last saved on each platform
  // (checked_on: platform → time; the next batch skips keywords done on every chosen platform), and
  // every keyword × platform where the answer cited or named the target (aivis_mentions, shown in
  // the Mentions tab). findings_upto / findings_done mark how far each run's check rows were read.
  await step("ALTER TABLE aivis_keywords ADD COLUMN IF NOT EXISTS checked_on JSONB NOT NULL DEFAULT '{}'::jsonb;", "aivis_keywords.checked_on");
  await step("ALTER TABLE aivis_keywords ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ;", "aivis_keywords.checked_at");
  await step("ALTER TABLE aivis_runs ADD COLUMN IF NOT EXISTS findings_upto TIMESTAMPTZ;", "aivis_runs.findings_upto");
  await step("ALTER TABLE aivis_runs ADD COLUMN IF NOT EXISTS findings_done BOOLEAN NOT NULL DEFAULT false;", "aivis_runs.findings_done");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_checks_done_at ON aivis_checks (run_id, done_at);", "idx_aivis_checks_done_at");
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_mentions (
      scope       TEXT NOT NULL DEFAULT '',
      target      TEXT NOT NULL,
      key         TEXT NOT NULL,
      keyword     TEXT NOT NULL,
      platform    TEXT NOT NULL,
      cited       BOOLEAN NOT NULL DEFAULT false,
      named       BOOLEAN NOT NULL DEFAULT false,
      position    SMALLINT,
      url         TEXT,
      excerpt     TEXT NOT NULL DEFAULT '',
      run_id      TEXT,
      first_found TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
      gone_at     TIMESTAMPTZ,
      PRIMARY KEY (scope, target, platform, key)
    );
  `, "aivis_mentions");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_mentions_target ON aivis_mentions (scope, target, last_seen DESC);", "idx_aivis_mentions_target");

  // ---------------------------------------------------------------- Grounding: compare with the cited pages
  //
  // lib/geo/grounding/analysis.ts. One row per reading of a keyword's cited pages next to the
  // user's (the free facts, the clipped page text the AI report reads, and the report once
  // written), newest few per Brain and keyword.
  await step(`
    CREATE TABLE IF NOT EXISTS grounding_compares (
      id         TEXT PRIMARY KEY,
      scope      TEXT NOT NULL DEFAULT '',
      kw_key     TEXT NOT NULL,
      keyword    TEXT NOT NULL,
      data       JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "grounding_compares");
  await step("CREATE INDEX IF NOT EXISTS idx_grounding_compares_kw ON grounding_compares (scope, kw_key, created_at DESC);", "idx_grounding_compares_kw");

  // AI Visibility whole-set report: the latest result per keyword × platform across a set's
  // runs, and pruning that keeps it (store.ts pruneOldChecks) look rows up by keyword × platform.
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_checks_key ON aivis_checks (key, platform);", "idx_aivis_checks_key");

  // ---------------------------------------------------------------- Query Fan-Out: bounds and the chunked backfill
  //
  // lib/geo/fanout/store.ts. Per Brain: where the one-time backfill of stored AI Visibility checks
  // has got to (it runs in short steps, never one long request), and how many fan-out rows the
  // per-Brain bound has dropped, so the page can say so.
  await step(`
    CREATE TABLE IF NOT EXISTS fanout_state (
      scope       TEXT PRIMARY KEY,
      bf_run_at   TIMESTAMPTZ,
      bf_run      TEXT NOT NULL DEFAULT '',
      bf_platform TEXT NOT NULL DEFAULT '',
      bf_key      TEXT NOT NULL DEFAULT '',
      bf_done     INTEGER NOT NULL DEFAULT 0,
      bf_total    INTEGER,
      pruned      INTEGER NOT NULL DEFAULT 0,
      pruned_at   TIMESTAMPTZ,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "fanout_state");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_queries_bound ON fanout_queries (scope, last_seen, times);", "idx_fanout_queries_bound");

  // ---------------------------------------------------------------- AI Visibility: every mention
  //
  // lib/geo/mentions/store.ts. "Get every mention" (DataForSEO's search_mentions): one row per Brain ×
  // target × platform × market × folded question, upserted so a later run refreshes a row and keeps its
  // first_seen, and a row it did not return stays (paid for). Bounded per Brain + target in the store
  // (MENTION_ROWS_KEPT). source_count and excerpt are their own columns so the merged table and the
  // search never read the clipped answer or sources to list a row. A saved report's prompts are rows here
  // too, with full_row false (no answer to open). The runs table keeps what each run asked, returned and
  // really cost, with its brands and months. New tables only: nothing that exists changes.
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_db_mentions (
      scope               TEXT NOT NULL DEFAULT '',
      target              TEXT NOT NULL,
      platform            TEXT NOT NULL,
      location_code       INTEGER NOT NULL DEFAULT 2840,
      language_code       TEXT NOT NULL DEFAULT 'en',
      fkey                TEXT NOT NULL,
      question            TEXT NOT NULL,
      model_name          TEXT NOT NULL DEFAULT '',
      ai_search_volume    INTEGER,
      monthly_searches    JSONB NOT NULL DEFAULT '[]'::jsonb,
      first_response_at   TIMESTAMPTZ,
      last_response_at    TIMESTAMPTZ,
      is_web_search_based BOOLEAN,
      cited_url           TEXT,
      cited_rank          SMALLINT,
      named               BOOLEAN NOT NULL DEFAULT false,
      read_page           BOOLEAN NOT NULL DEFAULT false,
      source_count        SMALLINT NOT NULL DEFAULT 0,
      sources             JSONB NOT NULL DEFAULT '[]'::jsonb,
      search_results      JSONB NOT NULL DEFAULT '[]'::jsonb,
      brand_entities      JSONB NOT NULL DEFAULT '[]'::jsonb,
      fan_out_queries     JSONB NOT NULL DEFAULT '[]'::jsonb,
      answer              TEXT NOT NULL DEFAULT '',
      excerpt             TEXT NOT NULL DEFAULT '',
      full_row            BOOLEAN NOT NULL DEFAULT true,
      first_seen          TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen           TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, target, platform, location_code, language_code, fkey)
    );
  `, "aivis_db_mentions");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_db_mentions_target ON aivis_db_mentions (scope, target, fkey);", "idx_aivis_db_mentions_target");
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_db_mention_runs (
      id         TEXT PRIMARY KEY,
      scope      TEXT NOT NULL DEFAULT '',
      target     TEXT NOT NULL,
      data       JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "aivis_db_mention_runs");
  await step("CREATE INDEX IF NOT EXISTS idx_aivis_db_mention_runs ON aivis_db_mention_runs (scope, target, created_at DESC);", "idx_aivis_db_mention_runs");

  // ---------------------------------------------------------------- The local mentions database
  //
  // lib/geo/mentions/local.ts. aivis_mentions now holds what EVERY search of the app found, not only
  // keyword checks: `origins` is a bit mask of where a row was seen (ORIGIN_BIT, a row's bits are ORed in
  // on each sighting), and every row that exists so far came from a keyword check, which is the default.
  // The state row keeps what the bound dropped, so the page can say so, and that the one-time copy of
  // earlier answers has run.
  await step("ALTER TABLE aivis_mentions ADD COLUMN IF NOT EXISTS origins SMALLINT NOT NULL DEFAULT 1;", "aivis_mentions.origins");
  await step(`
    CREATE TABLE IF NOT EXISTS aivis_mention_state (
      scope         TEXT NOT NULL DEFAULT '',
      target        TEXT NOT NULL,
      dropped       INTEGER NOT NULL DEFAULT 0,
      dropped_at    TIMESTAMPTZ,
      backfilled_at TIMESTAMPTZ,
      PRIMARY KEY (scope, target)
    );
  `, "aivis_mention_state");

  // ---------------------------------------------------------------- Query Fan-Out: a keyword's page and history
  //
  // lib/geo/fanout/runs.ts. One lookup asks several engines, so its answers now carry the run they
  // belong to (run_id; an older answer has none and is grouped by keyword within the minute). fanout_runs
  // keeps what an answer cannot: the market and which engines failed, so a run reads back exactly as it
  // happened, even one where every engine failed. Only additions: no existing row is touched.
  await step("ALTER TABLE fanout_answers ADD COLUMN IF NOT EXISTS run_id TEXT;", "fanout_answers.run_id");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_answers_created ON fanout_answers (scope, created_at DESC);", "idx_fanout_answers_created");
  await step(`
    CREATE TABLE IF NOT EXISTS fanout_runs (
      id         TEXT PRIMARY KEY,
      scope      TEXT NOT NULL DEFAULT '',
      kw_key     TEXT NOT NULL,
      keyword    TEXT NOT NULL,
      data       JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "fanout_runs");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_runs_scope ON fanout_runs (scope, created_at DESC);", "idx_fanout_runs_scope");
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_runs_kw ON fanout_runs (scope, kw_key, created_at DESC);", "idx_fanout_runs_kw");
  // A keyword's searches, by keyword: the primary key leads with the query.
  await step("CREATE INDEX IF NOT EXISTS idx_fanout_queries_kw ON fanout_queries (scope, kw_key);", "idx_fanout_queries_kw");
  // What the per-Brain limits on saved answers have dropped, so the page can say so.
  await step("ALTER TABLE fanout_state ADD COLUMN IF NOT EXISTS answers_dropped INTEGER NOT NULL DEFAULT 0;", "fanout_state.answers_dropped");
  await step("ALTER TABLE fanout_state ADD COLUMN IF NOT EXISTS predicted_dropped INTEGER NOT NULL DEFAULT 0;", "fanout_state.predicted_dropped");

  // Local: businesses (each inside one Search Console property) and the paid work done for them.
  // No foreign key: a backup restores tables one at a time, and deleteBusiness() removes the runs itself.
  await step(`
    CREATE TABLE IF NOT EXISTS local_businesses (
      id         TEXT PRIMARY KEY,
      seq        INTEGER NOT NULL,
      property   TEXT NOT NULL,
      cid        TEXT NOT NULL,
      data       JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "local_businesses");
  await step("CREATE UNIQUE INDEX IF NOT EXISTS idx_local_businesses_cid ON local_businesses (property, cid);", "idx_local_businesses_cid");
  await step(`
    CREATE TABLE IF NOT EXISTS local_runs (
      id          TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      kind        TEXT NOT NULL,
      label       TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'running',
      cost        DOUBLE PRECISION,
      data        JSONB NOT NULL DEFAULT '{}'::jsonb,
      summary     JSONB,
      note        TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ
    );
  `, "local_runs");
  await step("CREATE INDEX IF NOT EXISTS idx_local_runs_business ON local_runs (business_id, kind, created_at DESC);", "idx_local_runs_business");

  // Local tracking schedules (lib/local/schedule): one row per business, off by default, with the
  // monthly cap the user set; and the ledger of scheduled runs (one row each: the runs it wrote, its
  // quote and the cost DataForSEO reported), by the user's local month, which the cap is checked
  // against. lib/local/schedule/store.ts makes the same tables if they're missing (idempotent).
  await step(`
    CREATE TABLE IF NOT EXISTS local_schedules (
      business_id TEXT PRIMARY KEY,
      enabled     BOOLEAN NOT NULL DEFAULT false,
      settings    JSONB NOT NULL DEFAULT '{}'::jsonb,
      anchor      TEXT,
      next_run    TIMESTAMPTZ,
      last_run    TIMESTAMPTZ,
      paused      JSONB,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `, "local_schedules");
  await step("CREATE INDEX IF NOT EXISTS idx_local_schedules_due ON local_schedules (enabled, next_run);", "idx_local_schedules_due");
  await step(`
    CREATE TABLE IF NOT EXISTS local_schedule_runs (
      id          TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      month       TEXT NOT NULL,
      trigger     TEXT NOT NULL DEFAULT 'schedule',
      status      TEXT NOT NULL,
      phase       TEXT NOT NULL DEFAULT 'finished',
      parts       JSONB NOT NULL DEFAULT '[]'::jsonb,
      quoted      DOUBLE PRECISION NOT NULL DEFAULT 0,
      cost        DOUBLE PRECISION,
      note        TEXT,
      due_at      TIMESTAMPTZ,
      started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ
    );
  `, "local_schedule_runs");
  await step("CREATE INDEX IF NOT EXISTS idx_local_schedule_runs_month ON local_schedule_runs (business_id, month, started_at DESC);", "idx_local_schedule_runs_month");
}
