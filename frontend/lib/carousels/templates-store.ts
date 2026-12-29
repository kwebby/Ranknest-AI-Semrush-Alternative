/**
 * Postgres persistence for USER-added carousel templates (uploaded slides that were
 * vision-analyzed into a reusable style) — the `carousel_templates` table.
 *
 * Rows map to the same CarouselTemplate shape as the ones that come with the app, so the UI
 * treats both alike; `custom: true` is what earns a saved template its delete affordance.
 * A template's id is its `shortcode` column, which also names its folder of slides.
 * Degrades to null/[] when `pg()` is unavailable, like every other store.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import type { CarouselTemplate } from "./types";

export type SavedTemplate = CarouselTemplate & { custom: true };

export type SaveTemplateInput = {
  id: string;
  name: string;
  topic: string;
  hook: string;
  style: string;
  colors: string[];
  slides: number;
  cover: string | null;
  imagePrompt: string;
  bodyPrompt: string;
  preset: string;
};

interface TemplateRow {
  shortcode: string;
  name: string | null;
  handle: string | null;
  topic: string | null;
  hook: string | null;
  style: string | null;
  colors: string[] | null;
  slides: number;
  cover: string | null;
  image_prompt: string;
  body_prompt: string | null;
  preset: string | null;
}

function mapRow(row: TemplateRow): SavedTemplate {
  return {
    id: row.shortcode,
    // Templates saved by earlier versions can have a handle and no name.
    name: row.name || row.handle || row.topic || "Custom template",
    topic: row.topic ?? "",
    hook: row.hook ?? "",
    style: row.style ?? "custom style",
    colors: row.colors ?? [],
    slides: row.slides,
    cover: row.cover,
    imagePrompt: row.image_prompt,
    bodyPrompt: row.body_prompt ?? undefined,
    preset: row.preset ?? undefined,
    custom: true,
  };
}

/** Upsert by id, so analyzing the same slides again refreshes the template instead of duplicating it. */
export async function saveTemplate(input: SaveTemplateInput): Promise<SavedTemplate | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<TemplateRow>(
    `INSERT INTO carousel_templates (shortcode, name, topic, hook, style, colors, slides, cover, image_prompt, body_prompt, preset)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11)
     ON CONFLICT (shortcode) DO UPDATE SET
       name=EXCLUDED.name, topic=EXCLUDED.topic, hook=EXCLUDED.hook, style=EXCLUDED.style,
       colors=EXCLUDED.colors, slides=EXCLUDED.slides, cover=EXCLUDED.cover, image_prompt=EXCLUDED.image_prompt,
       body_prompt=EXCLUDED.body_prompt, preset=EXCLUDED.preset
     RETURNING *`,
    [
      input.id,
      input.name,
      input.topic,
      input.hook,
      input.style,
      JSON.stringify(input.colors),
      input.slides,
      input.cover,
      input.imagePrompt,
      input.bodyPrompt,
      input.preset,
    ],
  );
  const row = rows[0];
  return row ? mapRow(row) : null;
}

export async function listTemplates(): Promise<SavedTemplate[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<TemplateRow>("SELECT * FROM carousel_templates ORDER BY created_at DESC");
  return rows.map(mapRow);
}

export async function deleteTemplate(id: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM carousel_templates WHERE shortcode=$1", [id]);
}
