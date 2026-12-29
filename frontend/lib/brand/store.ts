/**
 * Persistence for Brand Voice profiles — one `brand_brains` row per GSC property.
 *
 * pg() returns null whenever the embedded Postgres can't start, so every read
 * degrades to a sensible empty value and every write becomes a no-op rather than
 * throwing: the Brand screen stays usable (with built-in formats) on a broken DB.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { DESIGN_MD_KIT_SENTENCE } from "./export";
import { defaultFormats } from "./formats";
import type {
  BrandBrain,
  BrandBrainInput,
  BrandContext,
  BrandStatus,
  BrandSummary,
  BrandUpdate,
  ContentFormat,
} from "./types";

/** Raw column shape of `brand_brains` (JSONB columns come back already parsed). */
interface BrandBrainRow {
  property: string;
  name: string | null;
  status: BrandStatus | null;
  one_liner: string | null;
  voice: BrandBrain["voice"];
  colors: BrandBrain["colors"];
  fonts: BrandBrain["fonts"];
  tokens: BrandBrain["tokens"];
  extraction: BrandBrain["extraction"];
  banned_words: string[] | null;
  custom_words: string[] | null;
  allowed_words: string[] | null;
  logo_url: string | null;
  favicon_url: string | null;
  screenshot_url: string | null;
  design_md: string | null;
  apply_voice: boolean;
  apply_banned: boolean;
  formats: ContentFormat[] | null;
  built_at: Date | null;
  updated_at: Date | null;
}

/**
 * design.md is rendered once, at build time, and stored, so template fixes only reach new
 * profiles. Older ones are corrected on the way out — the design.md tab, its Copy button and
 * the zip all read through here — by swapping exactly the retired template lines:
 *   - the feature used to be called Brand Brain (three lines);
 *   - the intro used to list the zip's files by name, including a SKILL.md that was
 *     not in it (see DESIGN_MD_KIT_SENTENCE in ./export).
 * Anything else in the document — including a brand's own copy that happens to say "Brand
 * Brain" — is left alone.
 */
const OLD_KIT_SENTENCE =
  "This file plus `colors_and_type.css`, `_ds_manifest.json`, the `assets/` and `preview/` folders, and `SKILL.md` are everything an agent or designer needs to create on-brand work for this site.";

function currentDesignMd(md: string | null): string | null {
  if (!md || (!md.includes("Brand Brain") && !md.includes(OLD_KIT_SENTENCE))) return md;
  return md
    .replace(/^(# .*) — Brand Brain$/m, "$1 — Brand Voice")
    .replace("Auto-extracted by **RanknestAI Brand Brain** from", "Auto-extracted by **RanknestAI Brand Voice** from")
    .replace("edit the list in Brand Brain settings.", "edit the list on the Blocked words tab in Brand Voice.")
    .replace(OLD_KIT_SENTENCE, DESIGN_MD_KIT_SENTENCE);
}

function toBrain(row: BrandBrainRow): BrandBrain {
  return {
    property: row.property,
    name: row.name ?? row.property,
    status: row.status ?? "empty",
    oneLiner: row.one_liner ?? "",
    voice: row.voice,
    colors: row.colors,
    fonts: row.fonts,
    tokens: row.tokens,
    extraction: row.extraction,
    bannedWords: row.banned_words ?? [],
    customWords: row.custom_words ?? [],
    allowedWords: row.allowed_words ?? [],
    logoUrl: row.logo_url,
    faviconUrl: row.favicon_url,
    screenshotUrl: row.screenshot_url,
    designMd: currentDesignMd(row.design_md),
    applyVoice: row.apply_voice,
    applyBanned: row.apply_banned,
    formats: row.formats?.length ? row.formats : defaultFormats(),
    builtAt: row.built_at ? row.built_at.toISOString() : null,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  };
}

/** A property's formats, falling back to the built-ins when unset or DB-less. */
export async function getFormats(property: string): Promise<ContentFormat[]> {
  const db = await pg();
  if (!db) return defaultFormats();
  const { rows } = await db.query<{ formats: ContentFormat[] | null }>(
    "SELECT formats FROM brand_brains WHERE property=$1",
    [property],
  );
  return rows[0]?.formats?.length ? rows[0].formats : defaultFormats();
}

/**
 * Save per-property formats. Upserts a bare row when the property has no brain yet,
 * deriving a display name from the property string (formats are editable pre-build).
 */
export async function saveFormats(property: string, formats: ContentFormat[]): Promise<ContentFormat[]> {
  const db = await pg();
  if (db) {
    await db.query(
      `INSERT INTO brand_brains (property, name, formats, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (property) DO UPDATE SET formats=EXCLUDED.formats, updated_at=now()`,
      [
        property,
        property.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, ""),
        JSON.stringify(formats),
      ],
    );
  }
  return formats;
}

export async function getBrain(property: string): Promise<BrandBrain | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<BrandBrainRow>("SELECT * FROM brand_brains WHERE property = $1", [property]);
  return rows[0] ? toBrain(rows[0]) : null;
}

/**
 * The slice every AI writing feature needs. Only "ready" brains qualify — a half-built
 * or errored brain must never leak into a generation prompt.
 */
export async function getBrandContext(property: string): Promise<BrandContext | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<
    Pick<
      BrandBrainRow,
      | "name"
      | "one_liner"
      | "voice"
      | "colors"
      | "fonts"
      | "banned_words"
      | "custom_words"
      | "allowed_words"
      | "apply_voice"
      | "apply_banned"
    >
  >(
    `SELECT name, one_liner, voice, colors, fonts, banned_words, custom_words, allowed_words, apply_voice, apply_banned
     FROM brand_brains WHERE property = $1 AND status = 'ready'`,
    [property],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    name: row.name ?? property,
    oneLiner: row.one_liner ?? "",
    voice: row.voice,
    colors: row.colors,
    fonts: row.fonts,
    bannedWords: row.banned_words ?? [],
    customWords: row.custom_words ?? [],
    allowedWords: row.allowed_words ?? [],
    applyVoice: row.apply_voice,
    applyBanned: row.apply_banned,
  };
}

/** Ready brains first, then most recently built/updated. */
export async function listBrains(): Promise<BrandSummary[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<BrandBrainRow>(
    `SELECT property, name, status, one_liner, colors, fonts, logo_url, voice, built_at
     FROM brand_brains ORDER BY (status='ready') DESC, built_at DESC NULLS LAST, updated_at DESC`,
  );
  return rows.map((row) => ({
    property: row.property,
    name: row.name ?? row.property,
    status: row.status ?? "empty",
    oneLiner: row.one_liner ?? "",
    swatch: (row.colors?.brand ?? []).map((c) => c.hex).slice(0, 5),
    font: row.fonts?.sans ?? null,
    tone: row.voice?.tone ?? [],
    logoUrl: row.logo_url,
    builtAt: row.built_at ? row.built_at.toISOString() : null,
  }));
}

/** Flip to "building" at the start of a job, keeping any name the user already set. */
export async function markBuilding(property: string, name: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query(
    `INSERT INTO brand_brains (property, name, status, updated_at)
     VALUES ($1, $2, 'building', now())
     ON CONFLICT (property) DO UPDATE SET status='building', name=COALESCE(brand_brains.name, EXCLUDED.name), updated_at=now()`,
    [property, name],
  );
}

/** Failure parks the message in one_liner so the UI can show why without a second table. */
export async function markError(property: string, message: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("UPDATE brand_brains SET status='error', one_liner=$2, updated_at=now() WHERE property=$1", [
    property,
    message.slice(0, 300),
  ]);
}

/**
 * Persist a completed build. Deliberately does NOT touch custom_words / allowed_words /
 * apply_* / formats — a rebuild must not wipe the user's own edits.
 */
export async function saveBrain(input: BrandBrainInput): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query(
    `INSERT INTO brand_brains
       (property, name, status, one_liner, voice, colors, fonts, tokens, extraction,
        banned_words, logo_url, favicon_url, screenshot_url, design_md, built_at, updated_at)
     VALUES ($1,$2,'ready',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now(), now())
     ON CONFLICT (property) DO UPDATE SET
       name=EXCLUDED.name, status='ready', one_liner=EXCLUDED.one_liner, voice=EXCLUDED.voice,
       colors=EXCLUDED.colors, fonts=EXCLUDED.fonts, tokens=EXCLUDED.tokens, extraction=EXCLUDED.extraction,
       banned_words=EXCLUDED.banned_words, logo_url=EXCLUDED.logo_url, favicon_url=EXCLUDED.favicon_url,
       screenshot_url=EXCLUDED.screenshot_url, design_md=EXCLUDED.design_md, built_at=now(), updated_at=now()`,
    [
      input.property,
      input.name,
      input.oneLiner,
      JSON.stringify(input.voice),
      JSON.stringify(input.colors),
      JSON.stringify(input.fonts),
      JSON.stringify(input.tokens),
      JSON.stringify(input.extraction),
      input.bannedWords,
      input.logoUrl,
      input.faviconUrl,
      input.screenshotUrl,
      input.designMd,
    ],
  );
}

/** updateBrain's `ifUpdatedAt` did not match: the profile changed since the caller read it. */
export class StaleBrandError extends Error {
  constructor() {
    super("stale");
  }
}

/**
 * Patch the user-editable fields; `undefined` keys are skipped entirely.
 *
 * `ifUpdatedAt` (the `updatedAt` the caller's copy was read at, null for a row that never had one)
 * writes only onto that version and throws StaleBrandError otherwise: AI chat's Brand Voice edit is
 * approved on a card that can wait an hour, and must not put its older copy of the voice back over
 * what the user saved on the page meanwhile. Every write moves `updated_at` on by at least a
 * millisecond, so two writes never share the millisecond the comparison sees.
 */
export async function updateBrain(
  property: string,
  patch: BrandUpdate,
  opts: { ifUpdatedAt?: string | null } = {},
): Promise<BrandBrain | null> {
  const db = await pg();
  if (!db) return null;

  const sets: string[] = [];
  const values: unknown[] = [property];
  const set = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column}=$${values.length}`);
  };

  if (patch.name !== undefined) set("name", patch.name);
  if (patch.customWords !== undefined) set("custom_words", patch.customWords);
  if (patch.allowedWords !== undefined) set("allowed_words", patch.allowedWords);
  if (patch.applyVoice !== undefined) set("apply_voice", patch.applyVoice);
  if (patch.applyBanned !== undefined) set("apply_banned", patch.applyBanned);
  if (patch.voice !== undefined) set("voice", JSON.stringify(patch.voice));

  const guarded = opts.ifUpdatedAt !== undefined;
  if (sets.length) {
    let where = "property=$1";
    if (guarded) {
      const at = opts.ifUpdatedAt && !Number.isNaN(Date.parse(opts.ifUpdatedAt)) ? new Date(opts.ifUpdatedAt).toISOString() : null;
      values.push(at);
      where += at ? ` AND date_trunc('milliseconds', updated_at) = $${values.length}::timestamptz` : ` AND updated_at IS NULL AND $${values.length}::timestamptz IS NULL`;
    }
    const { rows } = await db.query<{ property: string }>(
      `UPDATE brand_brains SET ${sets.join(", ")}, updated_at=GREATEST(now(), updated_at + interval '1 millisecond') WHERE ${where} RETURNING property`,
      values,
    );
    if (guarded && !rows.length) throw new StaleBrandError();
  }
  return getBrain(property);
}

export async function deleteBrain(property: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM brand_brains WHERE property = $1", [property]);
}
