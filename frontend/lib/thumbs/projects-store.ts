/**
 * Thumb AI projects and their variants (tables `thumb_projects`, `thumb_variants`).
 *
 * The wizard spec is stored as JSONB blocks because those blocks are authored together
 * and always read together; variants are separate ROWS because "customise this one" forks
 * from a specific variant and that lineage has to be addressable.
 *
 * Every read degrades to null/[] when the embedded Postgres did not start.
 *
 * Server-only.
 */

import { forgetPaidImages } from "@/lib/ai/paid-images";
import { pg } from "@/lib/db/pg";
import type {
  BackgroundSpec,
  ExtrasSpec,
  PersonSpec,
  TextStyleSpec,
  ThumbProject,
  ThumbSpec,
  ThumbVariant,
  VariantMeta,
} from "./types";
import { emptySpec } from "./types";

interface ProjectRow {
  id: string;
  seq: number | null;
  title: string | null;
  template_id: string | null;
  subject: PersonSpec[] | PersonSpec | null;
  background: BackgroundSpec | null;
  text_style: TextStyleSpec | null;
  extras: ExtrasSpec | null;
  status: string | null;
  error: string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}

interface VariantRow {
  id: string;
  project_id: string;
  idx: number;
  image_url: string;
  prompt: string;
  spec: VariantMeta | null;
  parent_id: string | null;
  created_at: Date | string | null;
}

const iso = (v: Date | string | null): string =>
  v instanceof Date ? v.toISOString() : typeof v === "string" ? v : "";

/** Read a value out of the extras blob, falling back when it is absent or the wrong type. */
function pick<T>(bag: Record<string, unknown>, key: string, fallback: T): T {
  const v = bag[key];
  return typeof v === typeof fallback && v !== null ? (v as T) : fallback;
}

function mapProject(row: ProjectRow, variants: ThumbVariant[]): ThumbProject {
  const base = emptySpec();
  // The `subject` column held ONE person before multi-person support; rows written then are
  // still readable, so an older project opens with that person as the first of the list
  // rather than losing them.
  const stored = row.subject;
  const persons = Array.isArray(stored)
    ? stored
    : stored && typeof stored === "object"
      ? [{ ...base.persons[0], ...(stored as PersonSpec) }]
      : base.persons;

  const extras = { ...base.extras, ...(row.extras ?? {}) } as Record<string, unknown>;
  const spec: ThumbSpec = {
    title: row.title ?? "",
    templateId: row.template_id,
    persons: persons.length ? persons : base.persons,
    background: { ...base.background, ...(row.background ?? {}) },
    textStyle: { ...base.textStyle, ...(row.text_style ?? {}) },
    extras: extras as unknown as ThumbSpec["extras"],
    // These three ride along in `extras` rather than getting their own columns: they are
    // small, always read with the rest of the spec, and adding columns for each new knob
    // would mean a migration per setting.
    variationCount: pick(extras, "variationCount", base.variationCount),
    modelId: pick(extras, "modelId", base.modelId),
    provider: pick(extras, "provider", base.provider),
    aspectRatio: pick(extras, "aspectRatio", base.aspectRatio),
    matchTemplate: { ...base.matchTemplate, ...((extras.matchTemplate as object) ?? {}) },
    quality: pick(extras, "quality", base.quality),
    resolution: pick(extras, "resolution", base.resolution),
  };
  return {
    id: row.id,
    seq: row.seq ?? undefined,
    title: row.title ?? "",
    templateId: row.template_id,
    spec,
    status: (row.status as ThumbProject["status"]) ?? "draft",
    error: row.error,
    variants,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const mapVariant = (row: VariantRow): ThumbVariant => ({
  id: row.id,
  projectId: row.project_id,
  idx: row.idx,
  imageUrl: row.image_url,
  prompt: row.prompt,
  // The `spec` column holds how THIS image was made — see VariantMeta.
  meta: row.spec ?? {},
  parentId: row.parent_id,
  createdAt: iso(row.created_at),
});

/**
 * A page of projects, newest first, with the total so the UI can build a pager.
 *
 * Paginated in SQL rather than by slicing a full read: every project carries its variants,
 * and a history page that fetched all of them would grow without bound.
 */
export async function listProjects(
  opts: { limit?: number; offset?: number; search?: string } = {},
): Promise<{ projects: ThumbProject[]; total: number }> {
  const db = await pg();
  if (!db) return { projects: [], total: 0 };

  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const search = (opts.search ?? "").trim();
  const where = search ? "WHERE title ILIKE $1" : "";
  const args: unknown[] = search ? [`%${search}%`] : [];

  const { rows: countRows } = await db.query<{ n: string | number }>(
    `SELECT count(*)::int AS n FROM thumb_projects ${where}`,
    args,
  );
  const total = Number(countRows[0]?.n ?? 0);

  const { rows } = await db.query<ProjectRow>(
    `SELECT * FROM thumb_projects ${where} ORDER BY updated_at DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, limit, offset],
  );
  if (!rows.length) return { projects: [], total };
  // One query for every variant rather than N — a recent list is usually 30 projects.
  const { rows: vrows } = await db.query<VariantRow>(
    `SELECT * FROM thumb_variants WHERE project_id = ANY($1::uuid[]) ORDER BY idx`,
    [rows.map((r) => r.id)],
  );
  const byProject = new Map<string, ThumbVariant[]>();
  for (const v of vrows) {
    const list = byProject.get(v.project_id);
    if (list) list.push(mapVariant(v));
    else byProject.set(v.project_id, [mapVariant(v)]);
  }
  return { projects: rows.map((r) => mapProject(r, byProject.get(r.id) ?? [])), total };
}

export async function getProject(id: string): Promise<ThumbProject | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<ProjectRow>("SELECT * FROM thumb_projects WHERE id=$1", [id]);
  if (!rows[0]) return null;
  const { rows: vrows } = await db.query<VariantRow>(
    "SELECT * FROM thumb_variants WHERE project_id=$1 ORDER BY idx",
    [id],
  );
  return mapProject(rows[0], vrows.map(mapVariant));
}

/** Create or update in one call — the wizard saves on every step. */
export async function saveProject(input: {
  id?: string | null;
  spec: ThumbSpec;
  status?: ThumbProject["status"];
  error?: string | null;
}): Promise<ThumbProject | null> {
  const db = await pg();
  if (!db) return null;
  const { spec } = input;
  const args = [
    spec.title,
    spec.templateId ?? null,
    JSON.stringify(spec.persons),
    JSON.stringify(spec.background),
    JSON.stringify(spec.textStyle),
    JSON.stringify({
      ...spec.extras,
      variationCount: spec.variationCount,
      modelId: spec.modelId,
      provider: spec.provider,
      aspectRatio: spec.aspectRatio,
      matchTemplate: spec.matchTemplate,
      quality: spec.quality,
      resolution: spec.resolution,
    }),
    input.status ?? "draft",
    input.error ?? null,
  ];

  // On UPDATE, status/error are only written when the caller actually supplies them.
  // The wizard autosaves on every step with no status, and unconditionally writing
  // "draft" there would reset a finished project back to draft and wipe its error —
  // so a generated project would look unfinished the moment the user edited a field.
  const { rows } = input.id
    ? await db.query<ProjectRow>(
        `UPDATE thumb_projects SET
           title=$1, template_id=$2, subject=$3::jsonb, background=$4::jsonb,
           text_style=$5::jsonb, extras=$6::jsonb,
           status=COALESCE($7, status), error=CASE WHEN $7 IS NULL THEN error ELSE $8 END,
           updated_at=now()
         WHERE id=$9 RETURNING *`,
        [...args.slice(0, 6), input.status ?? null, input.error ?? null, input.id],
      )
    : await db.query<ProjectRow>(
        `INSERT INTO thumb_projects
           (title, template_id, subject, background, text_style, extras, status, error)
         VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8) RETURNING *`,
        args,
      );

  if (!rows[0]) return null;
  const { rows: vrows } = await db.query<VariantRow>(
    "SELECT * FROM thumb_variants WHERE project_id=$1 ORDER BY idx",
    [rows[0].id],
  );
  return mapProject(rows[0], vrows.map(mapVariant));
}

/**
 * File the project under the property selected when it was first generated, and return the
 * property it is filed under. The first generate wins: making more variants later with a
 * different site selected does not move the project to that site's Brain.
 */
export async function claimProjectProperty(id: string, property: string | null): Promise<string | null> {
  const db = await pg();
  if (!db) return property;
  const { rows } = await db.query<{ property: string | null }>(
    "UPDATE thumb_projects SET property = COALESCE(property, $2) WHERE id = $1 RETURNING property",
    [id, property],
  );
  return rows[0]?.property ?? null;
}

export async function setProjectStatus(
  id: string,
  status: ThumbProject["status"],
  error?: string | null,
): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("UPDATE thumb_projects SET status=$1, error=$2, updated_at=now() WHERE id=$3", [
    status,
    error ?? null,
    id,
  ]);
}

export async function addVariants(
  projectId: string,
  variants: {
    idx: number;
    imageUrl: string;
    prompt: string;
    meta?: VariantMeta;
    parentId?: string | null;
  }[],
): Promise<ThumbVariant[]> {
  const db = await pg();
  if (!db) return [];
  const out: ThumbVariant[] = [];
  for (const v of variants) {
    const { rows } = await db.query<VariantRow>(
      `INSERT INTO thumb_variants (project_id, idx, image_url, prompt, spec, parent_id)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING *`,
      [projectId, v.idx, v.imageUrl, v.prompt, JSON.stringify(v.meta ?? {}), v.parentId ?? null],
    );
    if (rows[0]) out.push(mapVariant(rows[0]));
  }
  return out;
}

/**
 * Replace one variant in place — what "customise this one" produces.
 *
 * `projectId` is part of the WHERE clause, not just a lookup: the id arrives from the
 * client, so without it a request could overwrite a variant belonging to a different
 * project entirely.
 */
export async function replaceVariant(
  variantId: string,
  projectId: string,
  next: { imageUrl: string; prompt: string; meta?: VariantMeta },
): Promise<ThumbVariant | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<VariantRow>(
    `UPDATE thumb_variants SET image_url=$1, prompt=$2, spec=$3::jsonb,
       parent_id=COALESCE(parent_id, id)
     WHERE id=$4 AND project_id=$5 RETURNING *`,
    [next.imageUrl, next.prompt, JSON.stringify(next.meta ?? {}), variantId, projectId],
  );
  return rows[0] ? mapVariant(rows[0]) : null;
}

/**
 * Saves a paid image as a variation, and only once: `id` is its own for good, so saving it again changes
 * nothing. With `replaces`, it takes that variation's place. If that has been given another image since,
 * or has gone, it's added as another variation instead, so it never replaces a newer image.
 *
 * Null means the database says the project has gone. When the database can't say, it throws.
 */
export async function placeVariant(
  projectId: string,
  v: { id: string; idx: number; imageUrl: string; prompt: string; meta: VariantMeta; replaces: { variantId: string; had: string } | null },
): Promise<ThumbVariant | null> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  if (v.replaces) {
    const { rows } = await db.query<VariantRow>(
      `UPDATE thumb_variants SET image_url=$1, prompt=$2, spec=$3::jsonb, parent_id=COALESCE(parent_id, id)
       WHERE id=$4 AND project_id=$5 AND image_url IN ($6, $1) AND NOT EXISTS (SELECT 1 FROM thumb_variants WHERE id=$7)
       RETURNING *`,
      [v.imageUrl, v.prompt, JSON.stringify(v.meta), v.replaces.variantId, projectId, v.replaces.had, v.id],
    );
    if (rows[0]) return mapVariant(rows[0]);
  }
  // With the next free number when its own has been taken.
  const { rows: added } = await db.query<VariantRow>(
    `INSERT INTO thumb_variants (id, project_id, idx, image_url, prompt, spec, parent_id)
     SELECT $1, p.id,
            CASE WHEN EXISTS (SELECT 1 FROM thumb_variants WHERE project_id=p.id AND idx=$3::int)
                 THEN (SELECT MAX(idx) + 1 FROM thumb_variants WHERE project_id=p.id)
                 ELSE $3::int END,
            $4, $5, $6::jsonb, $7::uuid
       FROM thumb_projects p WHERE p.id=$2
     ON CONFLICT (id) DO NOTHING RETURNING *`,
    [v.id, projectId, v.idx, v.imageUrl, v.prompt, JSON.stringify(v.meta), v.replaces?.variantId ?? null],
  );
  if (added[0]) return mapVariant(added[0]);
  const { rows: before } = await db.query<VariantRow>("SELECT * FROM thumb_variants WHERE id=$1 AND project_id=$2", [v.id, projectId]);
  if (before[0]) return mapVariant(before[0]);
  if (!(await projectSite(projectId))) return null;
  throw new Error("the image couldn't be added");
}

/** The site a project belongs to. Null means the database says there's no such project. When it can't say, it throws. */
export async function projectSite(id: string): Promise<{ site: string | null } | null> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  const { rows } = await db.query<{ property: string | null }>("SELECT property FROM thumb_projects WHERE id=$1", [id]);
  return rows[0] ? { site: rows[0].property } : null;
}

export async function deleteProject(id: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  // thumb_variants cascades on the FK.
  await db.query("DELETE FROM thumb_projects WHERE id=$1", [id]);
  // Every clean-up that deletes projects does it here, so what was kept for them goes too.
  forgetPaidImages({ tool: "thumb", id: id.toLowerCase() });
}
