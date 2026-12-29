/**
 * Profiles, samples, trackers, templates and ideas (tables `x_profiles`, `x_samples`,
 * `x_trackers`, `x_templates`, `x_ideas`).
 *
 * Every read degrades to null/[] when the embedded Postgres did not start — matching the rest
 * of the app, where a throwing store would take down the whole page instead of showing an
 * empty state.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import {
  DEFAULT_SETTINGS,
  type IndexationItem,
  type XColors,
  type XDraft,
  type XIdea,
  type XProfile,
  type XSample,
  type XSettings,
  type XTemplate,
  type XTracker,
  type XVoice,
} from "./types";

const iso = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : typeof v === "string" ? v : "";

const isoOrNull = (v: unknown): string | null => (v ? iso(v) : null);

type Row = Record<string, unknown>;

function mapProfile(r: Row): XProfile {
  return {
    id: String(r.id),
    seq: Number(r.seq ?? 0),
    property: String(r.property),
    name: String(r.name ?? ""),
    handle: String(r.handle ?? ""),
    profileUrl: (r.profile_url as string) ?? null,
    niche: (r.niche as string) ?? null,
    audience: (r.audience as string) ?? null,
    goals: (r.goals as string) ?? null,
    brandingMode: (r.branding_mode as XProfile["brandingMode"]) ?? "custom",
    brandProperty: (r.brand_property as string) ?? null,
    colors: ((r.colors as XColors) ?? {}) as XColors,
    voiceMode: (r.voice_mode as XProfile["voiceMode"]) ?? "manual",
    voice: (r.voice as XVoice) ?? null,
    // Merged so a settings key added in a later release has a value for existing rows,
    // rather than arriving as undefined and breaking the UI that reads it.
    settings: { ...DEFAULT_SETTINGS, ...((r.settings as Partial<XSettings>) ?? {}) },
    onboardingStep: Number(r.onboarding_step ?? 0),
    onboardedAt: isoOrNull(r.onboarded_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export async function listProfiles(): Promise<XProfile[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>("SELECT * FROM x_profiles ORDER BY seq");
  return rows.map(mapProfile);
}

export async function getProfile(property: string): Promise<XProfile | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("SELECT * FROM x_profiles WHERE property=$1", [property]);
  return rows[0] ? mapProfile(rows[0]) : null;
}

/**
 * Create or patch a profile. Only the keys present in `patch` are written, so the wizard can
 * save one step at a time without a later step blanking an earlier one.
 */
export async function saveProfile(
  property: string,
  patch: Partial<Omit<XProfile, "id" | "seq" | "property" | "createdAt" | "updatedAt">>,
): Promise<XProfile | null> {
  const db = await pg();
  if (!db) return null;

  const COLUMNS: Record<string, string> = {
    name: "name", handle: "handle", profileUrl: "profile_url", niche: "niche",
    audience: "audience", goals: "goals", brandingMode: "branding_mode",
    brandProperty: "brand_property", colors: "colors", voiceMode: "voice_mode",
    voice: "voice", settings: "settings", onboardingStep: "onboarding_step",
    onboardedAt: "onboarded_at",
  };
  const JSONB = new Set(["colors", "voice", "settings"]);

  const existing = await getProfile(property);
  if (!existing) {
    await db.query(
      "INSERT INTO x_profiles (property, name, handle) VALUES ($1,$2,$3) ON CONFLICT (property) DO NOTHING",
      [property, patch.name ?? property.replace(/^x:@/, ""), patch.handle ?? property.replace(/^x:@/, "")],
    );
  }

  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [key, col] of Object.entries(COLUMNS)) {
    if (!(key in patch)) continue;
    const v = (patch as Record<string, unknown>)[key];
    args.push(JSONB.has(key) ? JSON.stringify(v ?? null) : v ?? null);
    sets.push(`${col}=$${args.length}${JSONB.has(key) ? "::jsonb" : ""}`);
  }
  if (sets.length) {
    args.push(property);
    await db.query(
      `UPDATE x_profiles SET ${sets.join(", ")}, updated_at=now() WHERE property=$${args.length}`,
      args,
    );
  }
  return getProfile(property);
}

// No FKs between these tables on purpose (PGlite migrations are additive and a broken FK would abort
// a whole migration), so the sweep is explicit. The profile itself goes last.
const PROFILE_TABLES = [
  "x_samples", "x_trackers", "x_ideas", "x_drafts", "x_chats", "x_posts", "x_accounts", "x_assets", "kb_chunks", "kb_pages", "x_profiles",
] as const;

/** Deletes everything or, if any of it can't be deleted, nothing (and throws). */
export async function deleteProfile(property: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // A table a failed migration never made has nothing to delete, and mustn't keep the profile here.
    const { rows } = await client.query<{ name: string }>(
      "SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL", [[...PROFILE_TABLES]]);
    const there = new Set(rows.map((r) => r.name));
    for (const t of PROFILE_TABLES) {
      if (there.has(t)) await client.query(`DELETE FROM ${t} WHERE property=$1`, [property]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ samples */

const mapSample = (r: Row): XSample => ({
  id: String(r.id), seq: Number(r.seq ?? 0), property: String(r.property),
  text: String(r.text), sourceUrl: (r.source_url as string) ?? null,
  note: (r.note as string) ?? null, indexedAt: isoOrNull(r.indexed_at),
  createdAt: iso(r.created_at),
});

export async function listSamples(property: string): Promise<XSample[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>(
    "SELECT * FROM x_samples WHERE property=$1 ORDER BY seq", [property]);
  return rows.map(mapSample);
}

export async function addSamples(
  property: string, texts: { text: string; sourceUrl?: string | null }[],
): Promise<XSample[]> {
  const db = await pg();
  if (!db) return [];
  const out: XSample[] = [];
  for (const t of texts) {
    if (!t.text.trim()) continue;
    const { rows } = await db.query<Row>(
      "INSERT INTO x_samples (property, text, source_url) VALUES ($1,$2,$3) RETURNING *",
      [property, t.text.trim(), t.sourceUrl ?? null],
    );
    if (rows[0]) out.push(mapSample(rows[0]));
  }
  return out;
}

/**
 * These sample posts, in this order. One that isn't saved yet is added, and one that is isn't added again,
 * even if an earlier try was cut off after saving it.
 */
export async function ensureSamples(property: string, texts: readonly string[]): Promise<XSample[]> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  const out: XSample[] = [];
  for (const text of texts) {
    const { rows } = await db.query<Row>("SELECT * FROM x_samples WHERE property=$1 AND text=$2 ORDER BY seq LIMIT 1", [property, text]);
    const sample = rows[0] ? mapSample(rows[0]) : (await addSamples(property, [{ text }]))[0];
    if (sample) out.push(sample);
  }
  return out;
}

export async function markSampleIndexed(id: string, kbUrl: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("UPDATE x_samples SET indexed_at=now(), kb_url=$2 WHERE id=$1", [id, kbUrl]);
}

/** Returns the profile the sample belonged to, so the caller can refresh that profile's Brain. */
export async function deleteSample(id: string): Promise<string | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<{ property: string }>("DELETE FROM x_samples WHERE id=$1 RETURNING property", [id]);
  return rows[0]?.property ?? null;
}

/* ----------------------------------------------------------------- trackers */

const mapTracker = (r: Row): XTracker => ({
  id: String(r.id), seq: Number(r.seq ?? 0), property: String(r.property),
  kind: (r.kind as XTracker["kind"]) ?? "topic", target: String(r.target),
  label: (r.label as string) ?? null, enabled: !!r.enabled,
  intervalMinutes: Number(r.interval_minutes ?? 1440),
  lastRunAt: isoOrNull(r.last_run_at),
  lastResult: (r.last_result as Record<string, unknown>) ?? null,
  createdAt: iso(r.created_at),
});

export async function listTrackers(property: string): Promise<XTracker[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>(
    "SELECT * FROM x_trackers WHERE property=$1 ORDER BY seq", [property]);
  return rows.map(mapTracker);
}

export async function upsertTracker(t: {
  property: string; kind: XTracker["kind"]; target: string;
  label?: string | null; enabled?: boolean; intervalMinutes?: number;
}): Promise<XTracker | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>(
    `INSERT INTO x_trackers (property, kind, target, label, enabled, interval_minutes)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (property, kind, target) DO UPDATE SET
       label=COALESCE(EXCLUDED.label, x_trackers.label),
       enabled=EXCLUDED.enabled,
       interval_minutes=EXCLUDED.interval_minutes,
       updated_at=now()
     RETURNING *`,
    [t.property, t.kind, t.target.trim(), t.label ?? null, t.enabled ?? true, t.intervalMinutes ?? 1440],
  );
  return rows[0] ? mapTracker(rows[0]) : null;
}

/** Returns the removed tracker (the route needs its profile and target to forget it). */
export async function deleteTracker(id: string): Promise<XTracker | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("DELETE FROM x_trackers WHERE id=$1 RETURNING *", [id]);
  return rows[0] ? mapTracker(rows[0]) : null;
}

export async function touchTracker(id: string, result: Record<string, unknown>): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query(
    "UPDATE x_trackers SET last_run_at=now(), last_result=$2::jsonb, updated_at=now() WHERE id=$1",
    [id, JSON.stringify(result)],
  );
}

/* ---------------------------------------------------------------- templates */

const mapTemplate = (r: Row): XTemplate => ({
  id: String(r.id), seq: Number(r.seq ?? 0), slug: String(r.slug), name: String(r.name),
  shape: String(r.shape), description: (r.description as string) ?? null,
  skeleton: String(r.skeleton), example: (r.example as string) ?? null,
  bestFormat: (r.best_format as string) ?? null,
  reachLift: r.reach_lift == null ? null : Number(r.reach_lift),
  savesLift: r.saves_lift == null ? null : Number(r.saves_lift),
  sampleN: r.sample_n == null ? null : Number(r.sample_n),
  significant: !!r.significant,
});

export async function listTemplates(): Promise<XTemplate[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>("SELECT * FROM x_templates ORDER BY seq");
  return rows.map(mapTemplate);
}

/** Idempotent seeding — safe to run on every boot. */
export async function seedTemplates(
  seeds: Omit<XTemplate, "id" | "seq">[],
): Promise<number> {
  const db = await pg();
  if (!db || !seeds.length) return 0;
  let n = 0;
  for (const t of seeds) {
    await db.query(
      `INSERT INTO x_templates
         (slug, name, shape, description, skeleton, example, best_format,
          reach_lift, saves_lift, sample_n, significant, builtin)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true)
       ON CONFLICT (slug) DO UPDATE SET
         name=EXCLUDED.name, shape=EXCLUDED.shape, description=EXCLUDED.description,
         skeleton=EXCLUDED.skeleton, example=EXCLUDED.example, best_format=EXCLUDED.best_format,
         reach_lift=EXCLUDED.reach_lift, saves_lift=EXCLUDED.saves_lift,
         sample_n=EXCLUDED.sample_n, significant=EXCLUDED.significant`,
      [t.slug, t.name, t.shape, t.description, t.skeleton, t.example, t.bestFormat,
       t.reachLift, t.savesLift, t.sampleN, t.significant],
    );
    n++;
  }
  return n;
}

/* -------------------------------------------------------------------- ideas */

const mapIdea = (r: Row): XIdea => ({
  id: String(r.id), seq: Number(r.seq ?? 0), property: String(r.property),
  source: (r.source as XIdea["source"]) ?? "trend", title: String(r.title),
  angle: (r.angle as string) ?? null, body: (r.body as string) ?? null,
  shape: (r.shape as string) ?? null,
  evidence: (r.evidence as XIdea["evidence"]) ?? [],
  relevance: r.relevance == null ? null : Number(r.relevance),
  status: (r.status as XIdea["status"]) ?? "new",
  saved: !!r.saved, templateId: (r.template_id as string) ?? null,
  createdAt: iso(r.created_at),
});

export async function listIdeas(
  property: string, opts: { savedOnly?: boolean; limit?: number } = {},
): Promise<XIdea[]> {
  const db = await pg();
  if (!db) return [];
  const where = opts.savedOnly ? "property=$1 AND saved=true" : "property=$1 AND status <> 'dismissed'";
  const { rows } = await db.query<Row>(
    `SELECT * FROM x_ideas WHERE ${where} ORDER BY saved DESC, relevance DESC NULLS LAST, seq DESC LIMIT $2`,
    [property, Math.min(opts.limit ?? 50, 200)],
  );
  return rows.map(mapIdea);
}

export async function addIdeas(
  property: string, ideas: Omit<XIdea, "id" | "seq" | "property" | "createdAt" | "saved" | "status">[],
): Promise<XIdea[]> {
  const db = await pg();
  if (!db) return [];
  const out: XIdea[] = [];
  for (const i of ideas) {
    // Dedupe on the title and the kind, so a re-run of the same trend does not stack duplicates, and a
    // thread is never dropped for a post with its title. Ideas saved before the kind was part of the key
    // have only the title (which never has a line break in it), so they're matched first, by their kind.
    const title = i.title.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 180);
    const before = await db.query<Row>(
      "UPDATE x_ideas SET relevance=$4 WHERE property=$1 AND dedupe_hash=$2 AND shape IS NOT DISTINCT FROM $3 RETURNING *",
      [property, title, i.shape, i.relevance],
    );
    if (before.rows[0]) {
      out.push(mapIdea(before.rows[0]));
      continue;
    }
    const hash = `${i.shape ?? ""}\n${title}`;
    const { rows } = await db.query<Row>(
      `INSERT INTO x_ideas (property, source, dedupe_hash, title, angle, body, shape, evidence, relevance, template_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
       ON CONFLICT (property, dedupe_hash) DO UPDATE SET relevance=EXCLUDED.relevance
       RETURNING *`,
      [property, i.source, hash, i.title, i.angle, i.body, i.shape,
       JSON.stringify(i.evidence ?? []), i.relevance, i.templateId],
    );
    if (rows[0]) out.push(mapIdea(rows[0]));
  }
  return out;
}

/** One idea by id (dismissed ones included) — AI chat checks it belongs to its profile before a patch. */
export async function getIdea(id: string): Promise<XIdea | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("SELECT * FROM x_ideas WHERE id::text=$1", [id]);
  return rows[0] ? mapIdea(rows[0]) : null;
}

/**
 * Patch one idea. Returns the idea as it now stands — it carries the profile, which an
 * id-only PATCH never names — or null when nothing matched.
 */
export async function setIdeaStatus(
  id: string,
  patch: { saved?: boolean; status?: XIdea["status"]; title?: string; body?: string },
): Promise<XIdea | null> {
  const db = await pg();
  if (!db) return null;
  const sets: string[] = []; const args: unknown[] = [];
  if (patch.saved !== undefined) { args.push(patch.saved); sets.push(`saved=$${args.length}`); }
  if (patch.status !== undefined) { args.push(patch.status); sets.push(`status=$${args.length}`); }
  // The saved list edits ideas in place, so title and body are patchable too.
  if (patch.title !== undefined) { args.push(patch.title); sets.push(`title=$${args.length}`); }
  if (patch.body !== undefined) { args.push(patch.body); sets.push(`body=$${args.length}`); }
  if (!sets.length) return null;
  args.push(id);
  const { rows } = await db.query<Row>(
    `UPDATE x_ideas SET ${sets.join(", ")} WHERE id=$${args.length} RETURNING *`, args);
  return rows[0] ? mapIdea(rows[0]) : null;
}

/**
 * Delete ideas the user never kept. Nothing else removes x_ideas rows, so the backlog only
 * grows. Saved ideas and ideas already turned into a draft (x_drafts.idea_id points at them)
 * are never deleted, whatever ids the caller passes. Unsaved ideas have no Brain node of their
 * own (only saved ones do — lib/brain/x-activity ideaEvent), so nothing is left to forget.
 * Returns rows removed. Used by Storage & cleanup.
 */
export async function deleteUnsavedIdeas(ids: string[]): Promise<number> {
  const db = await pg();
  if (!db || !ids.length) return 0;
  const res = await db.query(
    "DELETE FROM x_ideas WHERE id::text = ANY($1::text[]) AND saved = false AND status <> 'used'",
    [ids],
  );
  return res.rowCount;
}

/* ------------------------------------------------------------- indexation */

/**
 * One row per thing that can be indexed, with whether it actually IS.
 *
 * "Indexed" is computed from kb_pages rather than from a flag, because a flag can drift out of
 * sync with the brain and the whole point of this list is to tell the user the truth.
 */
export async function indexationList(property: string): Promise<IndexationItem[]> {
  const db = await pg();
  if (!db) return [];
  const out: IndexationItem[] = [];

  const { rows: accounts } = await db.query<Row>(
    `SELECT a.id, a.seq, a.handle, a.role, a.followers, a.last_indexed_at,
            (SELECT count(*) FROM x_posts p WHERE p.property=a.property AND lower(p.handle)=lower(a.handle)) AS n
       FROM x_accounts a WHERE a.property=$1 ORDER BY (a.role='owner') DESC, a.seq`,
    [property],
  );
  for (const r of accounts) {
    const n = Number(r.n ?? 0);
    out.push({
      kind: "account", id: String(r.id), seq: Number(r.seq ?? 0),
      label: `@${r.handle}`,
      detail: `${r.role === "owner" ? "Your account" : "Inspiration"}${Number(r.followers ?? 0) ? ` · ${Number(r.followers).toLocaleString()} followers` : ""}`,
      indexed: n > 0, indexedAt: isoOrNull(r.last_indexed_at), count: n,
    });
  }

  const { rows: samples } = await db.query<Row>(
    "SELECT id, seq, text, indexed_at FROM x_samples WHERE property=$1 ORDER BY seq", [property]);
  for (const r of samples) {
    out.push({
      kind: "sample", id: String(r.id), seq: Number(r.seq ?? 0),
      label: String(r.text).slice(0, 60).replace(/\s+/g, " "),
      detail: "Sample post", indexed: !!r.indexed_at,
      indexedAt: isoOrNull(r.indexed_at), count: r.indexed_at ? 1 : 0,
    });
  }

  // `used_at` is joined from kb_pages, not stored on the asset: the flag lives with the
  // indexed page because that is what retrieval actually filters on.
  const { rows: assets } = await db.query<Row>(
    `SELECT a.id, a.seq, a.kind, a.label, a.file_name, a.status, p.used_at
       FROM x_assets a
       LEFT JOIN kb_pages p ON p.property = a.property AND p.url = a.kb_url
      WHERE a.property=$1 ORDER BY a.seq`,
    [property],
  );
  for (const r of assets) {
    const used = !!r.used_at;
    out.push({
      kind: "asset", id: String(r.id), seq: Number(r.seq ?? 0),
      label: String(r.label ?? r.file_name ?? r.kind),
      detail: used ? `${r.kind} · already used for a draft` : String(r.kind),
      indexed: r.status === "ready", indexedAt: null,
      used,
      count: r.status === "ready" ? 1 : 0,
    });
  }
  return out;
}

/* ------------------------------------------------------------------- drafts */

const mapDraft = (r: Row): XDraft => ({
  id: String(r.id), seq: Number(r.seq ?? 0), property: String(r.property),
  title: (r.title as string) ?? null,
  kind: (r.kind as XDraft["kind"]) ?? "single",
  mediaKind: (r.media_kind as XDraft["mediaKind"]) ?? "text",
  tweets: (r.tweets as XDraft["tweets"]) ?? [],
  status: (r.status as XDraft["status"]) ?? "draft",
  scheduledAt: isoOrNull(r.scheduled_at),
  postedAt: isoOrNull(r.posted_at),
  score: (r.score as Record<string, unknown>) ?? null,
  ideaId: (r.idea_id as string) ?? null,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export async function listDrafts(property: string, limit = 300): Promise<XDraft[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>(
    "SELECT * FROM x_drafts WHERE property=$1 ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT $2",
    [property, Math.min(limit, 500)],
  );
  return rows.map(mapDraft);
}

/** One draft by id — the drafts route reads it before a save to know what the save changed. */
export async function getDraft(id: string): Promise<XDraft | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("SELECT * FROM x_drafts WHERE id=$1", [id]);
  return rows[0] ? mapDraft(rows[0]) : null;
}

/**
 * Save a draft. Without an id, it's a new one. With one, that draft is updated, whatever it holds now,
 * unless one of these says otherwise. Each gives null, and changes nothing, when it doesn't apply:
 * - `create`: it's new, under this id. The composer picks the id before the first save, so sending
 *   that save again can never make a second draft.
 * - `expect`: only if it hasn't changed since this time (its `updatedAt`), so an old copy can't undo
 *   a newer edit or move, and a deleted draft stays deleted.
 */
export async function saveDraft(input: {
  id?: string | null;
  create?: boolean;
  expect?: string | null;
  property: string;
  title?: string | null;
  kind?: XDraft["kind"];
  mediaKind?: XDraft["mediaKind"];
  tweets?: XDraft["tweets"];
  status?: XDraft["status"];
  scheduledAt?: string | null;
  score?: Record<string, unknown> | null;
  ideaId?: string | null;
}): Promise<XDraft | null> {
  const db = await pg();
  if (!db) return null;
  const tweets = JSON.stringify(input.tweets ?? []);
  const score = input.score ? JSON.stringify(input.score) : null;

  const { rows } = input.id && input.create
    ? await db.query<Row>(
        `INSERT INTO x_drafts (id, property, title, kind, media_kind, tweets, status, scheduled_at, score, idea_id)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10) ON CONFLICT (id) DO NOTHING RETURNING *`,
        [input.id, input.property, input.title || null, input.kind ?? "single", input.mediaKind ?? "text",
         tweets, input.status ?? "draft", input.scheduledAt ?? null, score, input.ideaId ?? null],
      )
    : input.id
    ? await db.query<Row>(
        `UPDATE x_drafts SET
           -- Null leaves the title alone, and an empty one clears it.
           title=CASE WHEN $2::text IS NULL THEN title ELSE NULLIF($2::text, '') END,
           kind=COALESCE($3, kind), media_kind=COALESCE($4, media_kind),
           tweets=$5::jsonb, status=COALESCE($6, status),
           -- scheduled_at is nullable on purpose: passing null CLEARS the slot, which is how a
           -- draft is dragged off the calendar, so it must not be COALESCEd away.
           scheduled_at=$7, score=COALESCE($8::jsonb, score),
           -- Stamped the first time a draft becomes 'posted' and never cleared afterwards, so
           -- the calendar can show when something actually went out.
           posted_at=CASE WHEN $6 = 'posted' THEN COALESCE(posted_at, now()) ELSE posted_at END,
           updated_at=now()
         WHERE id=$1 AND property=$9
           AND ($10::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $10::timestamptz)
         RETURNING *`,
        [input.id, input.title ?? null, input.kind ?? null, input.mediaKind ?? null, tweets,
         input.status ?? null, input.scheduledAt ?? null, score, input.property, input.expect ?? null],
      )
    : await db.query<Row>(
        `INSERT INTO x_drafts (property, title, kind, media_kind, tweets, status, scheduled_at, score, idea_id)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9) RETURNING *`,
        [input.property, input.title || null, input.kind ?? "single", input.mediaKind ?? "text",
         tweets, input.status ?? "draft", input.scheduledAt ?? null, score, input.ideaId ?? null],
      );
  return rows[0] ? mapDraft(rows[0]) : null;
}

/**
 * Move a draft on the calendar, or take it off: ONLY its status and slot change. saveDraft writes
 * the tweets on every save, so a move made from an old copy (AI chat's card can wait an hour) would
 * put back the text the user has edited since. `expect` is the status and slot the caller's copy
 * had: the move lands only on that version, else null (moved, posted or deleted meanwhile — or no
 * database; getDraft tells them apart).
 */
export async function setDraftSlot(
  id: string,
  property: string,
  next: { status: "draft" | "scheduled"; scheduledAt: string | null },
  expect: { status: XDraft["status"]; scheduledAt: string | null },
): Promise<XDraft | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>(
    `UPDATE x_drafts SET status=$3, scheduled_at=$4, updated_at=now()
      WHERE id=$1 AND property=$2 AND status=$5
        AND date_trunc('milliseconds', scheduled_at) IS NOT DISTINCT FROM $6::timestamptz
      RETURNING *`,
    [id, property, next.status, next.scheduledAt, expect.status, expect.scheduledAt],
  );
  return rows[0] ? mapDraft(rows[0]) : null;
}

/**
 * Mark a draft published, or not: ONLY its status changes. Publishing indexes first, which can take a
 * while, and saveDraft would then put back the words and time it started with, over anything the user
 * has changed since. Null when the draft isn't there.
 */
export async function setDraftPublished(id: string, property: string, published: boolean): Promise<XDraft | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>(
    `UPDATE x_drafts SET
       status=CASE WHEN $3::boolean THEN 'posted' WHEN scheduled_at IS NULL THEN 'draft' ELSE 'scheduled' END,
       posted_at=CASE WHEN $3::boolean THEN COALESCE(posted_at, now()) ELSE posted_at END,
       updated_at=now()
     WHERE id=$1 AND property=$2 RETURNING *`,
    [id, property, published],
  );
  return rows[0] ? mapDraft(rows[0]) : null;
}

/** Returns the profile the draft belonged to, or null when there was no such draft. */
export async function deleteDraft(id: string): Promise<string | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<{ property: string }>("DELETE FROM x_drafts WHERE id=$1 RETURNING property", [id]);
  return rows[0]?.property ?? null;
}

/* -------------------------------------------------------------------- chats */

export interface XChatMessage {
  role: "user" | "assistant";
  content: string;
  tools?: { id: string; name: string; headline: string }[];
}

export interface XChat {
  id: string;
  seq: number;
  property: string;
  title: string | null;
  messages: XChatMessage[];
  indexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One conversation by id. */
export async function getChat(id: string): Promise<XChat | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("SELECT * FROM x_chats WHERE id=$1", [id]);
  return rows[0] ? mapChat(rows[0]) : null;
}

const mapChat = (r: Row): XChat => ({
  id: String(r.id),
  seq: Number(r.seq ?? 0),
  property: String(r.property),
  title: (r.title as string) ?? null,
  messages: (r.messages as XChatMessage[]) ?? [],
  indexedAt: isoOrNull(r.indexed_at),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export async function listChats(property: string, limit = 50): Promise<XChat[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>(
    "SELECT * FROM x_chats WHERE property=$1 ORDER BY updated_at DESC LIMIT $2",
    [property, Math.min(limit, 200)],
  );
  return rows.map(mapChat);
}

/**
 * Create or update a thread.
 *
 * The id may come from the client: the chat page picks it before the first turn and sends the
 * same value to /api/ai/chat as the conversation id, so the tool calls of a thread's very first
 * turn — which run before it is ever saved — land on the thread they belong to. A new id is
 * inserted, a known one updated, and an id owned by another profile matches nothing.
 *
 * `create` and `expect` work as they do in saveDraft: a new thread never replaces one already there,
 * an old copy never replaces a newer one, and a reply that ends late can't bring back a deleted thread.
 */
export async function saveChat(input: {
  id?: string | null;
  create?: boolean;
  expect?: string | null;
  property: string;
  title?: string | null;
  messages: XChatMessage[];
}): Promise<XChat | null> {
  const db = await pg();
  if (!db) return null;
  const payload = JSON.stringify(input.messages ?? []);
  const { rows } = input.id && input.expect
    ? await db.query<Row>(
        `UPDATE x_chats SET messages=$2::jsonb, title=COALESCE($3, title), updated_at=now()
         WHERE id=$1 AND property=$4 AND date_trunc('milliseconds', updated_at) = $5::timestamptz RETURNING *`,
        [input.id, payload, input.title ?? null, input.property, input.expect],
      )
    : input.id && input.create
    ? await db.query<Row>(
        "INSERT INTO x_chats (id, property, title, messages) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (id) DO NOTHING RETURNING *",
        [input.id, input.property, input.title ?? null, payload],
      )
    : input.id
    ? await db.query<Row>(
        `INSERT INTO x_chats (id, property, title, messages) VALUES ($1,$4,$3,$2::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           messages=EXCLUDED.messages, title=COALESCE(EXCLUDED.title, x_chats.title), updated_at=now()
         WHERE x_chats.property = EXCLUDED.property
         RETURNING *`,
        [input.id, payload, input.title ?? null, input.property],
      )
    : await db.query<Row>(
        "INSERT INTO x_chats (property, title, messages) VALUES ($1,$2,$3::jsonb) RETURNING *",
        [input.property, input.title ?? null, payload],
      );
  return rows[0] ? mapChat(rows[0]) : null;
}

export async function markChatIndexed(id: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("UPDATE x_chats SET indexed_at=now() WHERE id=$1", [id]);
}

/** Returns the profile the thread belonged to, or null when there was no such thread. */
export async function deleteChat(id: string): Promise<string | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<{ property: string }>("DELETE FROM x_chats WHERE id=$1 RETURNING property", [id]);
  return rows[0]?.property ?? null;
}
