/**
 * Which stored files the database still refers to — the question every file deletion in
 * cleanup has to answer first.
 *
 * Every file the app stores is handed out as a URL carrying `name=<file>`
 * (/api/carousels/img, /api/carousels/file, /api/thumbs/file) and that URL is what gets saved:
 * in carousel slides, template covers, thumbnail specs, flow and planner nodes, X drafts. The
 * JSON shapes differ and keep changing, so instead of parsing each one this scans EVERY text,
 * JSON and text[] column of every table for `name=…` and treats any hit as a reference. A false
 * hit (a crawled page that happens to say "?name=x") can only keep a file, never delete one.
 * Only gsc_store is skipped: it holds Google's API data and nothing the app stores files for.
 *
 * Two references are structural rather than URLs:
 *  - X Master assets are content-addressed (`<sha256>.<ext>`) and named by x_assets.file_name,
 *    in any property: identical bytes uploaded to two profiles share one file.
 *  - A carousel template's slides live together in carousel-files/<shortcode>/ and only the
 *    cover is referenced by URL; the folder is kept whole while the template exists or while
 *    anything refers to one of its files.
 *
 * Measured on a 108 MB user snapshot: 242 columns, ~250 ms for the whole scan.
 *
 * Server-only.
 */

import type { Pg } from "@/lib/db/pg";

/** Rows a scan skips (exclude) or is limited to (only): `idColumn::text = ANY(ids)`. */
export interface RowSet {
  table: string;
  idColumn: string;
  ids: string[];
}

export interface FileRefs {
  /** Referenced names, relative to their store folder ("abc.png", "generated/abc.png"). */
  names: Set<string>;
  /** carousel-files sub-folders to keep whole (template shortcodes, folders a name points into). */
  groups: Set<string>;
}

/** `name=` up to the next character no stored name contains. Passed as a parameter, never inlined. */
const NAME_REF_RE = String.raw`name=([^&"\\\s)'<>#]+)`;

/** Tables that never hold a file reference and are too big to scan for nothing. */
const SKIP_TABLES = new Set(["gsc_store"]);

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** A captured value → a safe relative name, or null. Decodes %2F and drops anything path-like. */
export function cleanRef(raw: string): string | null {
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch {
    // keep the raw text; the character filter below still applies
  }
  const m = /^[A-Za-z0-9_./-]+/.exec(value);
  if (!m) return null;
  const name = m[0].replace(/^\/+/, "");
  if (!name || name.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return name;
}

async function scanColumns(db: Pg): Promise<{ table: string; column: string }[]> {
  const { rows } = await db.query<{ table_name: string; column_name: string }>(
    `SELECT c.table_name, c.column_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.is_generated = 'NEVER'
        AND (c.data_type IN ('text', 'jsonb', 'json', 'character varying')
             OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar')))
      ORDER BY c.table_name, c.ordinal_position`,
  );
  return rows.filter((r) => !SKIP_TABLES.has(r.table_name)).map((r) => ({ table: r.table_name, column: r.column_name }));
}

/**
 * Scan for `name=` references. "exclude" reads every table except the listed rows; "only"
 * reads nothing but the listed rows. Returns each reference with the id (the RowSet's
 * idColumn value) of the row it came from — "" in exclude mode, where nobody asks.
 */
async function scan(
  db: Pg,
  mode: { exclude: RowSet[] } | { only: RowSet[] },
): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = [];
  const only = "only" in mode;
  const sets = only ? mode.only : mode.exclude;
  const byTable = new Map<string, RowSet[]>();
  for (const s of sets) byTable.set(s.table, [...(byTable.get(s.table) ?? []), s]);
  const columns = await scanColumns(db);
  for (const { table, column } of columns) {
    const limits = byTable.get(table) ?? [];
    if (only && !limits.length) continue;
    const params: unknown[] = [NAME_REF_RE];
    const where: string[] = [`t.${ident(column)}::text LIKE '%name=%'`];
    for (const set of limits) {
      params.push(set.ids);
      where.push(`t.${ident(set.idColumn)}::text ${only ? "=" : "<>"} ${only ? "ANY" : "ALL"}($${params.length}::text[])`);
    }
    // In "only" mode a table has exactly one RowSet (its own id column), which names the row.
    const idExpr = only ? `t.${ident(limits[0].idColumn)}::text` : "''";
    try {
      const { rows } = await db.query<{ id: string; ref: string }>(
        `SELECT DISTINCT ${idExpr} AS id, rm.arr[1] AS ref
           FROM ${ident(table)} t CROSS JOIN LATERAL regexp_matches(t.${ident(column)}::text, $1, 'g') AS rm(arr)
          WHERE ${where.join(" AND ")}`,
        params,
      );
      for (const r of rows) {
        const name = cleanRef(r.ref);
        if (name) out.push({ id: r.id, name });
      }
      // PGlite settles queries as microtasks; yield so ~250 queries do not stall every request.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } catch (err) {
      // A column we cannot read is a column we cannot prove holds no reference: stop here
      // rather than let a cleanup delete files on an incomplete picture.
      throw new Error(`Could not check ${table}.${column} for file references: ${(err as Error).message}`);
    }
  }
  return out;
}

/**
 * Every file reference in the database, skipping `exclude` rows (the rows a cleanup is about to
 * delete — what is left is what still needs their files).
 */
export async function referencedFiles(db: Pg, exclude: RowSet[] = []): Promise<FileRefs> {
  const names = new Set((await scan(db, { exclude })).map((r) => r.name));
  const assets = await db.query<{ file_name: string | null }>("SELECT DISTINCT file_name FROM x_assets WHERE file_name IS NOT NULL");
  for (const r of assets.rows) if (r.file_name) names.add(r.file_name);
  const groups = new Set<string>();
  const templates = await db.query<{ shortcode: string }>("SELECT shortcode FROM carousel_templates");
  for (const r of templates.rows) if (r.shortcode) groups.add(r.shortcode);
  for (const name of names) {
    const slash = name.indexOf("/");
    if (slash > 0) groups.add(name.slice(0, slash));
  }
  return { names, groups };
}

/**
 * The names the given rows refer to (what deleting them could free), per row id. A RowSet on a
 * child table (thumb_variants by project_id) reports under the parent's id.
 */
export async function filesByRow(db: Pg, rows: RowSet[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const sets = rows.filter((r) => r.ids.length);
  if (!sets.length) return out;
  for (const { id, name } of await scan(db, { only: sets })) {
    const names = out.get(id) ?? new Set<string>();
    names.add(name);
    out.set(id, names);
  }
  return out;
}

/** Union of filesByRow. */
export async function filesInRows(db: Pg, rows: RowSet[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const names of (await filesByRow(db, rows)).values()) for (const n of names) out.add(n);
  return out;
}
