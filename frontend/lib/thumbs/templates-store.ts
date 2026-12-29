/**
 * The user's Thumb AI template library (table `thumb_templates`).
 *
 * Follows the carousel_templates idiom exactly: upsert on a natural key so re-adding the
 * same source video refreshes the row instead of duplicating it, and every read degrades
 * to empty when the embedded Postgres did not start — a missing library must not take the
 * page down.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import type { ThumbOrigin, ThumbTemplate } from "./types";

interface Row {
  id: string;
  source_key: string;
  origin: string;
  name: string | null;
  channel: string | null;
  topic: string | null;
  style: string | null;
  colors: string[] | null;
  cover: string | null;
  source_url: string | null;
  views: string | number | null;
  image_prompt: string | null;
  created_at: Date | string | null;
}

function mapRow(row: Row): ThumbTemplate {
  const created = row.created_at;
  return {
    id: row.id,
    sourceKey: row.source_key,
    origin: (row.origin as ThumbOrigin) ?? "upload",
    name: row.name ?? "Untitled",
    channel: row.channel,
    topic: row.topic,
    style: row.style,
    colors: Array.isArray(row.colors) ? row.colors : [],
    cover: row.cover ?? "",
    sourceUrl: row.source_url,
    // BIGINT comes back as a string from node-postgres-style drivers; normalise it here
    // so the UI never has to think about it.
    views: row.views == null ? null : Number(row.views),
    imagePrompt: row.image_prompt ?? "",
    createdAt:
      created instanceof Date ? created.toISOString() : typeof created === "string" ? created : "",
  };
}

export async function listThumbTemplates(): Promise<ThumbTemplate[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>("SELECT * FROM thumb_templates ORDER BY created_at DESC");
  return rows.map(mapRow);
}

export async function saveThumbTemplate(input: {
  sourceKey: string;
  origin: ThumbOrigin;
  name: string;
  channel?: string | null;
  topic?: string | null;
  style?: string | null;
  colors?: string[];
  cover: string;
  sourceUrl?: string | null;
  views?: number | null;
  imagePrompt?: string;
}): Promise<ThumbTemplate | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>(
    `INSERT INTO thumb_templates
       (source_key, origin, name, channel, topic, style, colors, cover, source_url, views, image_prompt)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11)
     ON CONFLICT (source_key) DO UPDATE SET
       origin=EXCLUDED.origin, name=EXCLUDED.name, channel=EXCLUDED.channel,
       topic=EXCLUDED.topic, style=EXCLUDED.style, colors=EXCLUDED.colors,
       cover=EXCLUDED.cover, source_url=EXCLUDED.source_url, views=EXCLUDED.views,
       image_prompt=EXCLUDED.image_prompt
     RETURNING *`,
    [
      input.sourceKey,
      input.origin,
      input.name,
      input.channel ?? null,
      input.topic ?? null,
      input.style ?? null,
      JSON.stringify(input.colors ?? []),
      input.cover,
      input.sourceUrl ?? null,
      input.views ?? null,
      input.imagePrompt ?? "",
    ],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** Accepts the row uuid or the source key, so the UI can delete by whichever it holds. */
export async function removeThumbTemplate(idOrKey: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM thumb_templates WHERE id::text=$1 OR source_key=$1", [idOrKey]);
}
