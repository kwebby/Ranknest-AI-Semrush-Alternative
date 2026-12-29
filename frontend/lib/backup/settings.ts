/**
 * Settings transfer: build, read, unlock, compare and apply `.rnsettings` files
 * (SettingsEnvelope in lib/backup/types.ts). Used by the Settings → Backup & restore export and
 * import, by team settings on Supabase, and by restore when a backup carries settings.
 *
 * Where each section's values live:
 *   api_keys        .env.local — the keys in API_KEY_PROVIDERS, only the ones that have a value
 *   ai_prefs        .env.local AI_PROVIDER / AI_MODEL / EMBEDDING_MODEL + localStorage seofy.chat.*
 *                   — never AI_PROVIDER when it names a plan ("chatgpt" / "claude"), nor the AI_MODEL
 *                   that goes with it: a plan is one person's sign-in on one machine (see
 *                   carriesAiPref below). The plan login itself lives in <data>/ai-plans, which no
 *                   settings file or backup reads.
 *   brand_voice     brand_brains rows: what the user set and what a build produced, never the
 *                   inline screenshot data URL or the raw capture (`extraction`)
 *   x_master        x_profiles: identity, voice, colours, branding and settings — never the
 *                   samples, posts, drafts or chats that hang off a profile
 *   audit_defaults  localStorage ranknest:audit-config:<domain>
 *   app_prefs       localStorage (CLIENT_PREF_PREFIXES)
 *   supabase        .env.local SUPABASE_URL / SUPABASE_ANON_KEY only. The login saved on this
 *                   machine belongs to its project URL: an import or a restore that moves the URL
 *                   signs this machine out (lib/supabase/config.ts SIGN_IN_FIELDS) rather than
 *                   letting a file choose where the saved password is sent.
 *
 * The same allow-lists are applied on the way IN, not just on the way out: a settings file is
 * input from wherever the user got it, and without that a crafted file could write any
 * .env.local key (SEOFY_SECRETS_KEY, CRAWL_SERVICE_URL…) or any localStorage key
 * (seofy.user, seofy.apikeys) on this machine.
 *
 * Import is three steps so nothing is written before the user has seen it:
 *   inspect  (no passphrase) → token + the file's plaintext summary
 *   preview  (passphrase)    → every item compared with this machine: empty / same / different
 *   apply    (passphrase)    → per section Merge (fill only what is empty here), Replace
 *                              (overwrite what the file has, never delete anything else) or Skip
 * The token keeps the parsed file in memory, so what is applied is exactly what was previewed
 * even if the file on disk changes or disappears in between.
 *
 * Never logged: passphrases, payloads, env values. Server-only.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pg, type Pg, type PgPoolClient } from "@/lib/db/pg";
import { readEnvFile, writeEnvValues } from "@/lib/env-file";
import { forgetSignIn } from "@/lib/supabase/client";
import { SIGN_IN_ENV_KEYS, projectOrigin, sameProject } from "@/lib/supabase/config";
import { checkNewPassphrase, checkSealed, seal, unseal, unsealSync, type Sealed } from "./crypto";
import { activeJob, BackupError } from "./jobs";
import { appVersion, ensureDir, exportsDir, incomingDir, isInside, safeId } from "./paths";
import {
  API_KEY_PROVIDERS,
  CLIENT_PREF_NEVER,
  CLIENT_PREF_PREFIXES,
  SETTINGS_EXT,
  SETTINGS_FORMAT,
  SETTINGS_FORMAT_VERSION,
  SETTINGS_SECTIONS,
  SUPABASE_SHARED_ENV_KEYS,
  pickClientPrefs,
  type ApiKeyProvider,
  type ImportMode,
  type SettingsApplyResult,
  type SettingsEnvelope,
  type SettingsImportPreview,
  type SettingsInspectResult,
  type SettingsPayload,
  type SettingsPreviewItem,
  type SettingsSectionId,
  type SettingsSelection,
  type SettingsSource,
  type SettingsSummarySection,
} from "./types";

/* ───────────────────────────── sections and keys ───────────────────────────── */

const SECTION_ORDER: SettingsSectionId[] = SETTINGS_SECTIONS.map((s) => s.id);
const sectionDef = (id: SettingsSectionId) => SETTINGS_SECTIONS.find((s) => s.id === id)!;

type ClientSection = "ai_prefs" | "audit_defaults" | "app_prefs";
const CLIENT_SECTIONS: ClientSection[] = ["ai_prefs", "audit_defaults", "app_prefs"];

/** .env.local keys the `ai_prefs` section carries. */
export const AI_PREF_ENV_KEYS = ["AI_PROVIDER", "AI_MODEL", "EMBEDDING_MODEL"];

/** AI_PROVIDER values that name the user's own plan rather than an API key (lib/ai/plans). */
const PLAN_PROVIDERS = new Set(["chatgpt", "claude"]);

/**
 * Whether a settings file may carry this AI preference, given the AI_PROVIDER beside it. A plan
 * ("Use my ChatGPT plan" / "Use my Claude plan") is one person's sign-in on one machine: carried
 * to a teammate, or to a machine without that sign-in or without Claude Code, it would switch
 * text AI off there with no word why — and an older RanknestAI reads an unknown AI_PROVIDER as
 * OpenRouter and would send it a plan's model id. So neither the plan value nor its model (a
 * plan's bare id, meaningless to a key provider) ever leaves or enters through a settings file.
 * Applied in cleanPayload, the one gate for export, import, team settings and restore.
 */
function carriesAiPref(key: string, provider: string | undefined): boolean {
  const planChosen = !!provider && PLAN_PROVIDERS.has(provider);
  if (key === "AI_PROVIDER" || key === "AI_MODEL") return !planChosen;
  return true;
}

const API_ENV_KEYS = API_KEY_PROVIDERS.flatMap((p) => p.envKeys);

/** Every .env.local key a settings file may carry — anything else in a file is dropped. */
const TRANSFER_ENV_KEYS = new Set([...API_ENV_KEYS, ...AI_PREF_ENV_KEYS, ...SUPABASE_SHARED_ENV_KEYS]);

function envSection(key: string): SettingsSectionId | null {
  if (API_ENV_KEYS.includes(key)) return "api_keys";
  if (AI_PREF_ENV_KEYS.includes(key)) return "ai_prefs";
  if (SUPABASE_SHARED_ENV_KEYS.includes(key)) return "supabase";
  return null;
}

function clientSection(key: string): ClientSection | null {
  if (CLIENT_PREF_NEVER.includes(key)) return null;
  for (const id of CLIENT_SECTIONS) {
    if (CLIENT_PREF_PREFIXES[id].some((p) => key === p || key.startsWith(p))) return id;
  }
  return null;
}

/** The Settings → API keys form field for each env key (app/api/settings/env SECRET_KEYS). */
const FORM_FIELD: Record<string, string> = {
  GOOGLE_CLIENT_ID: "gscClientId",
  GOOGLE_CLIENT_SECRET: "gscClientSecret",
  DATAFORSEO_USERNAME: "dataforseoLogin",
  DATAFORSEO_PASSWORD: "dataforseoPassword",
  OPENROUTER_API_KEY: "openrouter",
  OPENAI_API_KEY: "openai",
  GOOGLE_API_KEY: "googleApiKey",
  BING_WEBMASTER_API_KEY: "bingWebmaster",
  GOOGLE_MAPS_API_KEY: "googleMaps",
  X_BEARER_TOKEN: "xApi",
};

const ENV_LABEL: Record<string, string> = {
  OPENROUTER_API_KEY: "OpenRouter API key",
  OPENAI_API_KEY: "OpenAI API key",
  DATAFORSEO_USERNAME: "DataForSEO login",
  DATAFORSEO_PASSWORD: "DataForSEO password",
  GOOGLE_API_KEY: "Google API key (YouTube)",
  GOOGLE_CLIENT_ID: "Google OAuth client ID",
  GOOGLE_CLIENT_SECRET: "Google OAuth client secret",
  BING_WEBMASTER_API_KEY: "Bing Webmaster Tools API key",
  GOOGLE_MAPS_API_KEY: "Google Maps Platform API key",
  X_BEARER_TOKEN: "X API token",
  AI_PROVIDER: "AI provider",
  AI_MODEL: "Chat model",
  EMBEDDING_MODEL: "Embedding model",
  SUPABASE_URL: "Project URL",
  SUPABASE_ANON_KEY: "Public (anon) key",
};

const CLIENT_LABEL: Record<string, string> = {
  "seofy.chat.model": "AI chat: model",
  "seofy.chat.system": "AI chat: system prompt",
  "seofy.chat.avatar": "AI chat: avatar",
  "seofy.chat.brainMemory": "AI chat: use the Brain",
  "seofy.chat.websearch": "AI chat: web search",
  "seofy.chat.kb": "AI chat: knowledge base",
  "seofy.theme": "Theme",
  "ranknest.sidebar.mini": "Sidebar: collapsed",
  "seofy.sidebar.float": "Sidebar: floating",
  "seofy.planner.view": "Planner: last view",
  "seofy.planner.pen": "Planner: pen",
  "seofy.planner.highlighter": "Planner: highlighter",
  "seofy.planner.stickerTab": "Planner: sticker tab",
  "seofy.planner.stickerRecent": "Planner: recent stickers",
  "seofy.rss.view": "RSS: view",
  "seofy.rss.collapsed": "RSS: collapsed feeds",
  "seofy.shapeLibrary.tab": "AI Flow: shape library tab",
  "ranknest.brain.hiddenKinds": "Brain: hidden kinds",
  "ranknest.brain.legend": "Brain: legend",
};

function clientLabel(key: string): string {
  const audit = CLIENT_PREF_PREFIXES.audit_defaults.find((p) => key.startsWith(p));
  if (audit) return key.slice(audit.length) || key;
  return CLIENT_LABEL[key] ?? key;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ───────────────────────────── value hygiene ───────────────────────────── */

type Row = Record<string, unknown>;

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_ENV_VALUE = 8 * 1024;
const MAX_CLIENT_VALUE = 512 * 1024;
const MAX_CLIENT_ENTRIES = 5000;
const MAX_ROWS = 2000;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const isObject = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** An env value that survives lib/env-file's line format: one line, no NUL, bounded. */
function cleanEnvValue(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > MAX_ENV_VALUE || CONTROL.test(s)) return null;
  return s;
}

function cleanClient(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObject(input)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(input)) {
    if (typeof v !== "string" || v.length > MAX_CLIENT_VALUE || !clientSection(k)) continue;
    out[k] = v;
    if (++n >= MAX_CLIENT_ENTRIES) break;
  }
  return out;
}

function parseJson(text: string, what: "file" | "payload"): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Never pass the parser's message on: V8 quotes the text around the error, and here that
    // text can be a decrypted API key.
    throw new BackupError(
      "corrupt",
      what === "file"
        ? "This is not a RanknestAI settings file, or it is damaged."
        : "The settings inside this file are damaged and cannot be read.",
    );
  }
}

/** Stable JSON: object keys sorted, so JSONB's own key order never reads as a difference. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObject(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

const blank = (v: unknown): boolean =>
  v == null || v === "" || (Array.isArray(v) && v.length === 0) || (isObject(v) && Object.keys(v).length === 0);

/* ───────────────────────────── database sections ───────────────────────────── */

type ColKind = "text" | "json" | "texts" | "bool" | "int" | "time";

interface ColSpec {
  kind: ColKind;
  /** For NOT NULL columns: what an INSERT or a null value falls back to. */
  fallback?: unknown;
  /** NOT NULL with no sensible fallback: a null in a file is dropped, never written. */
  notNull?: boolean;
}

interface RowGroup {
  cols: string[];
  /** Merge fills the group only when this machine has nothing there. */
  empty(current: Row, incoming: Row): boolean;
  /** Merge a JSON object key by key instead, this machine's keys winning. */
  objectMerge?: boolean;
}

interface TableSpec {
  table: "brand_brains" | "x_profiles";
  section: "brand_voice" | "x_master";
  cols: Record<string, ColSpec>;
  /** "When" columns: carried and restored, but never what makes two rows differ. */
  volatile: string[];
  groups: RowGroup[];
  /** NOT NULL columns an INSERT needs when the file leaves them out. */
  required(property: string): Row;
  /** A row that exists but holds nothing yet reads as "empty" in the preview. */
  isBlank(current: Row): boolean;
  label(row: Row): string;
  /** Last word on an incoming row, after type checks. */
  normalize?(row: Row): Row;
}

const siteName = (property: string) =>
  property.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");

/** A Brand Voice row that has never been built, or whose last build failed. */
const unbuilt = (row: Row) => row.status == null || row.status === "empty" || row.status === "error";

const BRAND_BUILD_COLS = [
  "status",
  "one_liner",
  "voice",
  "colors",
  "fonts",
  "tokens",
  "banned_words",
  "logo_url",
  "favicon_url",
  "design_md",
  "built_at",
];

/**
 * brand_brains. A build's output (status → built_at) is merged as one unit — half of one
 * site's build next to half of another's is not a brand. The user's own edits (word lists,
 * formats) are separate groups, and the two apply_* switches are never "empty", so merge
 * leaves them to this machine.
 */
const BRAND: TableSpec = {
  table: "brand_brains",
  section: "brand_voice",
  cols: {
    name: { kind: "text" },
    status: { kind: "text", fallback: "empty" },
    one_liner: { kind: "text" },
    voice: { kind: "json" },
    colors: { kind: "json" },
    fonts: { kind: "json" },
    tokens: { kind: "json" },
    banned_words: { kind: "texts", fallback: [] },
    custom_words: { kind: "texts", fallback: [] },
    allowed_words: { kind: "texts", fallback: [] },
    logo_url: { kind: "text" },
    favicon_url: { kind: "text" },
    design_md: { kind: "text" },
    apply_voice: { kind: "bool", fallback: true },
    apply_banned: { kind: "bool", fallback: true },
    formats: { kind: "json" },
    built_at: { kind: "time" },
  },
  volatile: ["built_at"],
  groups: [
    { cols: ["name"], empty: (c) => blank(c.name) },
    { cols: BRAND_BUILD_COLS, empty: (c) => unbuilt(c) },
    { cols: ["custom_words"], empty: (c) => blank(c.custom_words) },
    { cols: ["allowed_words"], empty: (c) => blank(c.allowed_words) },
    { cols: ["formats"], empty: (c) => blank(c.formats) },
  ],
  required: (property) => ({ name: siteName(property) }),
  isBlank: (c) => unbuilt(c) && blank(c.custom_words) && blank(c.allowed_words) && blank(c.formats),
  label: (r) => (typeof r.name === "string" && r.name) || String(r.property),
  normalize(row) {
    // A file saved mid-rebuild still holds the previous build; "building" would park it
    // forever on a machine where no build is running.
    if (row.status === "building") row.status = row.voice ? "ready" : "empty";
    if (row.status !== undefined && !["empty", "ready", "error"].includes(String(row.status))) delete row.status;
    return row;
  },
};

/**
 * x_profiles. Identity fields merge one by one; branding and voice merge as units; settings
 * merge key by key (keys this machine already has win), so a newer release's defaults on
 * either side survive.
 */
const XPROFILE: TableSpec = {
  table: "x_profiles",
  section: "x_master",
  cols: {
    name: { kind: "text", notNull: true },
    handle: { kind: "text", notNull: true },
    profile_url: { kind: "text" },
    niche: { kind: "text" },
    audience: { kind: "text" },
    goals: { kind: "text" },
    branding_mode: { kind: "text", fallback: "custom" },
    brand_property: { kind: "text" },
    colors: { kind: "json", fallback: {} },
    voice_mode: { kind: "text", fallback: "manual" },
    voice: { kind: "json" },
    settings: { kind: "json", fallback: {} },
    onboarding_step: { kind: "int", fallback: 0 },
    onboarded_at: { kind: "time" },
  },
  volatile: ["onboarded_at"],
  groups: [
    { cols: ["name"], empty: (c) => blank(c.name) },
    { cols: ["handle"], empty: (c) => blank(c.handle) },
    { cols: ["profile_url"], empty: (c) => blank(c.profile_url) },
    { cols: ["niche"], empty: (c) => blank(c.niche) },
    { cols: ["audience"], empty: (c) => blank(c.audience) },
    { cols: ["goals"], empty: (c) => blank(c.goals) },
    { cols: ["branding_mode", "brand_property", "colors"], empty: (c) => blank(c.colors) && blank(c.brand_property) },
    { cols: ["voice_mode", "voice"], empty: (c) => blank(c.voice) },
    { cols: ["settings"], empty: () => true, objectMerge: true },
    // Only a finished setup is carried over a half-finished one, never the other way round.
    { cols: ["onboarding_step", "onboarded_at"], empty: (c, i) => blank(c.onboarded_at) && !blank(i.onboarded_at) },
  ],
  required: (property) => ({ name: property.replace(/^x:@/, ""), handle: property.replace(/^x:@/, "") }),
  isBlank: () => false,
  label: (r) => (typeof r.handle === "string" && r.handle ? `@${r.handle.replace(/^@/, "")}` : String(r.name || r.property)),
};

const TABLES: Record<"brand_voice" | "x_master", TableSpec> = { brand_voice: BRAND, x_master: XPROFILE };

function cleanCol(spec: ColSpec, v: unknown): { ok: true; value: unknown } | { ok: false } {
  if (v === null) return spec.notNull ? { ok: false } : { ok: true, value: null };
  switch (spec.kind) {
    case "text":
      return typeof v === "string" ? { ok: true, value: v } : { ok: false };
    case "json":
      return v === undefined ? { ok: false } : { ok: true, value: v };
    case "texts":
      return Array.isArray(v) && v.every((s) => typeof s === "string") ? { ok: true, value: v } : { ok: false };
    case "bool":
      return typeof v === "boolean" ? { ok: true, value: v } : { ok: false };
    case "int":
      return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1000 ? { ok: true, value: v } : { ok: false };
    case "time": {
      const t = v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(v) : NaN;
      return Number.isFinite(t) ? { ok: true, value: new Date(t).toISOString() } : { ok: false };
    }
  }
}

/** Keep the table's columns with the right types; drop everything else. Null = unusable row. */
function cleanRow(spec: TableSpec, raw: unknown): Row | null {
  if (!isObject(raw)) return null;
  const property = raw.property;
  if (typeof property !== "string" || !property.trim() || property.length > 2000 || CONTROL.test(property)) return null;
  const row: Row = { property };
  for (const [col, cs] of Object.entries(spec.cols)) {
    if (!(col in raw)) continue;
    const c = cleanCol(cs, raw[col]);
    if (c.ok) row[col] = c.value;
  }
  return spec.normalize ? spec.normalize(row) : row;
}

function cleanRows(spec: TableSpec, raw: unknown): Row[] {
  if (!Array.isArray(raw)) return [];
  const byProperty = new Map<string, Row>();
  for (const r of raw.slice(0, MAX_ROWS)) {
    const row = cleanRow(spec, r);
    if (row) byProperty.set(row.property as string, row);
  }
  return [...byProperty.values()];
}

type Queryable = Pick<Pg, "query"> | PgPoolClient;

async function readRows(db: Queryable, spec: TableSpec, properties?: string[]): Promise<Row[]> {
  const cols = ["property", ...Object.keys(spec.cols)].join(", ");
  const where = properties ? " WHERE property = ANY($1::text[])" : "";
  const { rows } = await db.query<Row>(
    `SELECT ${cols} FROM ${spec.table}${where} ORDER BY property`,
    properties ? [properties] : undefined,
  );
  return rows.map((r) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) out[k] = v instanceof Date ? v.toISOString() : v;
    return out;
  });
}

/** Rows for a new file. Inline images (data: URLs) are capture artifacts, not settings. */
async function exportRows(spec: TableSpec): Promise<Row[]> {
  const db = await pg();
  if (!db) return [];
  let rows: Row[];
  try {
    rows = await readRows(db, spec);
  } catch (err) {
    const code = (err as { code?: string }).code;
    // A table whose migration step failed simply has nothing to carry (lib/db/pg.ts migrate()).
    if (code === "42P01") return [];
    console.error(`[settings-transfer] could not read ${spec.table}:`, code ?? "error");
    throw new BackupError("internal", `Could not read ${sectionDef(spec.section).label} from the database.`);
  }
  return rows
    .map((r) => {
      for (const col of ["logo_url", "favicon_url"]) {
        if (typeof r[col] === "string" && (r[col] as string).startsWith("data:")) delete r[col];
      }
      return cleanRow(spec, r);
    })
    .filter((r): r is Row => !!r);
}

const CAST: Record<ColKind, string> = {
  text: "::text",
  json: "::jsonb",
  texts: "::text[]",
  bool: "::boolean",
  int: "::int",
  time: "::timestamptz",
};

function dbValue(cs: ColSpec, v: unknown): unknown {
  const value = v == null && cs.fallback !== undefined ? cs.fallback : v;
  if (value == null) return null;
  return cs.kind === "json" ? JSON.stringify(value) : value;
}

async function insertRow(c: PgPoolClient, spec: TableSpec, row: Row): Promise<void> {
  const full: Row = { ...row };
  for (const [k, v] of Object.entries(spec.required(row.property as string))) if (blank(full[k])) full[k] = v;
  const cols = Object.keys(spec.cols).filter((k) => full[k] !== undefined || spec.cols[k].fallback !== undefined);
  const args: unknown[] = [full.property];
  const values = cols.map((k) => {
    args.push(dbValue(spec.cols[k], full[k]));
    return `$${args.length}${CAST[spec.cols[k].kind]}`;
  });
  await c.query(
    `INSERT INTO ${spec.table} (property${cols.map((k) => `, ${k}`).join("")}, updated_at)
     VALUES ($1${values.map((v) => `, ${v}`).join("")}, now())`,
    args,
  );
}

async function updateRow(c: PgPoolClient, spec: TableSpec, property: string, sets: Row): Promise<void> {
  const args: unknown[] = [property];
  const parts = Object.entries(sets).map(([k, v]) => {
    args.push(dbValue(spec.cols[k], v));
    return `${k} = $${args.length}${CAST[spec.cols[k].kind]}`;
  });
  await c.query(`UPDATE ${spec.table} SET ${parts.join(", ")}, updated_at = now() WHERE property = $1`, args);
}

const differs = (a: unknown, b: unknown) => canonical(a) !== canonical(b);

/*
 * What each mode writes, defined once: preview's `mergeChanges` and apply both call these, so
 * the preview can never promise a different outcome from the one apply produces.
 */

/** An env key is written when it differs — under Merge only where nothing is set here. */
const envWrites = (mode: "merge" | "replace", current: string, incoming: string) =>
  current !== incoming && (mode === "replace" || !current);

/**
 * A client entry is handed back to the renderer unless Merge meets a value this machine already
 * has. `local` is the renderer's localStorage as sent at preview (undefined: not sent).
 */
const clientWrites = (mode: "merge" | "replace", local: Record<string, string> | undefined, key: string) => {
  const here = local?.[key];
  return !(mode === "merge" && local && here != null && here !== "");
};

/** A row's columns the mode sets, or null when the row is missing here and gets inserted. */
function rowWrites(spec: TableSpec, mode: "merge" | "replace", cur: Row | undefined, inc: Row): Row | null {
  if (!cur) return null;
  return mode === "replace" ? replaceSets(spec, cur, inc) : mergeSets(spec, cur, inc);
}

/** Replace: every column the file has, where it differs. */
function replaceSets(spec: TableSpec, cur: Row, inc: Row): Row {
  const sets: Row = {};
  for (const col of Object.keys(spec.cols)) {
    if (inc[col] !== undefined && differs(cur[col], inc[col])) sets[col] = inc[col];
  }
  return sets;
}

/** Merge: only the groups this machine has nothing in. */
function mergeSets(spec: TableSpec, cur: Row, inc: Row): Row {
  const sets: Row = {};
  for (const g of spec.groups) {
    if (g.objectMerge) {
      const col = g.cols[0];
      if (inc[col] === undefined) continue;
      const next = isObject(cur[col]) && isObject(inc[col]) ? { ...inc[col], ...cur[col] } : blank(cur[col]) ? inc[col] : cur[col];
      if (differs(cur[col], next)) sets[col] = next;
      continue;
    }
    if (!g.empty(cur, inc)) continue;
    for (const col of g.cols) {
      if (inc[col] !== undefined && differs(cur[col], inc[col])) sets[col] = inc[col];
    }
  }
  return sets;
}

function rowState(spec: TableSpec, cur: Row | undefined, inc: Row): SettingsPreviewItem["current"] {
  if (!cur) return "empty";
  const same = Object.keys(spec.cols).every(
    (col) => spec.volatile.includes(col) || inc[col] === undefined || !differs(cur[col], inc[col]),
  );
  if (same) return "same";
  return spec.isBlank(cur) ? "empty" : "different";
}

/** One section's rows in one transaction: all of them land, or none. Returns rows changed. */
async function applyRows(db: Pg, spec: TableSpec, rows: Row[], mode: "merge" | "replace"): Promise<number> {
  if (!rows.length) return 0;
  const c = await db.connect();
  let changed = 0;
  try {
    await c.query("BEGIN");
    const current = new Map((await readRows(c, spec, rows.map((r) => r.property as string))).map((r) => [r.property, r]));
    for (const inc of rows) {
      const sets = rowWrites(spec, mode, current.get(inc.property), inc);
      if (!sets) {
        await insertRow(c, spec, inc);
        changed++;
        continue;
      }
      if (Object.keys(sets).length) {
        await updateRow(c, spec, inc.property as string, sets);
        changed++;
      }
    }
    await c.query("COMMIT");
    return changed;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    if (err instanceof BackupError) throw err;
    // The pg code only: Postgres messages can quote the offending value.
    console.error(`[settings-transfer] ${spec.table} apply failed:`, (err as { code?: string }).code ?? "error");
    throw new BackupError(
      "internal",
      `Could not save ${sectionDef(spec.section).label}: the database refused the change. Nothing in that section was changed.`,
    );
  } finally {
    c.release();
  }
}

/* ───────────────────────────── payload ───────────────────────────── */

function cleanSections(input: unknown): SettingsSectionId[] {
  if (!Array.isArray(input)) return [];
  const set = new Set(input.filter((s): s is SettingsSectionId => SECTION_ORDER.includes(s as SettingsSectionId)));
  return SECTION_ORDER.filter((id) => set.has(id));
}

/**
 * The one gate every payload passes, whether it was just built or just decrypted: allow-listed
 * env keys with single-line values, allow-listed localStorage keys, typed rows. When the file
 * says which sections it holds, anything outside them is dropped too.
 */
function cleanPayload(raw: unknown): SettingsPayload {
  if (!isObject(raw)) throw new BackupError("corrupt", "The settings inside this file are damaged and cannot be read.");
  const sections = raw.sections === undefined ? undefined : cleanSections(raw.sections);
  const allowed = (id: SettingsSectionId | null) => !!id && (!sections || sections.includes(id));

  const env: Record<string, string> = {};
  if (isObject(raw.env)) {
    const provider = cleanEnvValue(raw.env.AI_PROVIDER) || undefined;
    for (const [k, v] of Object.entries(raw.env)) {
      const value = cleanEnvValue(v);
      if (value && TRANSFER_ENV_KEYS.has(k) && allowed(envSection(k)) && carriesAiPref(k, provider)) env[k] = value;
    }
  }
  const client: Record<string, string> = {};
  for (const [k, v] of Object.entries(cleanClient(raw.client))) if (allowed(clientSection(k))) client[k] = v;

  const payload: SettingsPayload = { env, client };
  if (sections) payload.sections = sections;
  if (raw.brandVoice !== undefined && allowed("brand_voice")) payload.brandVoice = cleanRows(BRAND, raw.brandVoice);
  if (raw.xMaster !== undefined && allowed("x_master")) payload.xMaster = cleanRows(XPROFILE, raw.xMaster);
  return payload;
}

/** The sections a payload holds: as recorded, or read off its content for older files. */
function payloadSections(p: SettingsPayload): SettingsSectionId[] {
  if (p.sections) return p.sections;
  const has = new Set<SettingsSectionId>();
  for (const k of Object.keys(p.env)) {
    const s = envSection(k);
    if (s) has.add(s);
  }
  for (const k of Object.keys(p.client)) {
    const s = clientSection(k);
    if (s) has.add(s);
  }
  if (p.brandVoice) has.add("brand_voice");
  if (p.xMaster) has.add("x_master");
  return SECTION_ORDER.filter((id) => has.has(id));
}

const envOf = (p: SettingsPayload, id: SettingsSectionId) => Object.keys(p.env).filter((k) => envSection(k) === id);
const clientOf = (p: SettingsPayload, id: SettingsSectionId) =>
  Object.keys(p.client)
    .filter((k) => clientSection(k) === id)
    .sort();

/** Counts and names for the plaintext summary. Never a value. */
export function summarize(payload: SettingsPayload): SettingsSummarySection[] {
  return payloadSections(payload).map((id) => {
    const def = sectionDef(id);
    const count = (items: number, detail: string) => ({
      id,
      label: def.label,
      items,
      secret: def.secret,
      ...(detail ? { detail } : {}),
    });
    switch (id) {
      case "api_keys": {
        const providers = API_KEY_PROVIDERS.filter((p) => p.envKeys.some((k) => payload.env[k]));
        return count(providers.length, providers.map((p) => p.label).join(", "));
      }
      case "ai_prefs": {
        const env = envOf(payload, id);
        const client = clientOf(payload, id);
        const parts = [...env.map((k) => ENV_LABEL[k]), ...(client.length ? [plural(client.length, "chat preference")] : [])];
        return count(env.length + client.length, parts.join(", "));
      }
      case "brand_voice": {
        const n = payload.brandVoice?.length ?? 0;
        return count(n, plural(n, "property", "properties"));
      }
      case "x_master": {
        const n = payload.xMaster?.length ?? 0;
        return count(n, plural(n, "profile"));
      }
      case "audit_defaults":
      case "app_prefs": {
        const n = clientOf(payload, id).length;
        return count(n, plural(n, id === "audit_defaults" ? "site" : "preference"));
      }
      case "supabase": {
        const env = envOf(payload, id);
        return count(env.length, env.map((k) => ENV_LABEL[k]).join(", "));
      }
    }
  });
}

/* ───────────────────────────── envelope ───────────────────────────── */

const aadFor = (formatVersion: number) => `${SETTINGS_FORMAT}/${formatVersion}`;

/** The current value of an env key as the app sees it: the process env wins, then the file. */
const effective = (file: Record<string, string>, key: string) => process.env[key] || file[key] || "";

/**
 * Build a settings envelope from this machine. A passphrase is required when a secret section
 * is ticked (or when `opts.forceEncrypt`, which backups use), and any passphrase given must be
 * at least 10 characters; without one the file is plain JSON.
 */
export async function buildSettingsEnvelope(
  sel: SettingsSelection,
  opts: { forceEncrypt?: boolean } = {},
): Promise<SettingsEnvelope> {
  const sections = cleanSections(sel?.sections);
  if (!sections.length) throw new BackupError("internal", "No settings sections were chosen.");
  const passphrase = typeof sel.passphrase === "string" && sel.passphrase.length ? sel.passphrase : undefined;
  const secret = sections.some((id) => sectionDef(id).secret);
  if (!passphrase && (secret || opts.forceEncrypt)) {
    throw new BackupError(
      "passphrase_required",
      "Choose a passphrase: API keys and the Supabase key are only ever saved encrypted.",
    );
  }
  if (passphrase) checkNewPassphrase(passphrase);

  const file = await readEnvFile();
  const env: Record<string, string> = {};
  const take = (keys: string[]) => {
    for (const k of keys) {
      const v = cleanEnvValue(effective(file, k));
      if (v) env[k] = v;
    }
  };
  if (sections.includes("api_keys")) {
    const wanted = Array.isArray(sel.providers) && sel.providers.length ? new Set<ApiKeyProvider>(sel.providers) : null;
    take(API_KEY_PROVIDERS.filter((p) => !wanted || wanted.has(p.id)).flatMap((p) => p.envKeys));
  }
  if (sections.includes("ai_prefs")) take(AI_PREF_ENV_KEYS);
  if (sections.includes("supabase")) take(SUPABASE_SHARED_ENV_KEYS);

  // Re-filtered here whatever the renderer sent: never seofy.apikeys / seofy.user.
  const client = pickClientPrefs(cleanClient(sel.client), sections);

  const payload: SettingsPayload = cleanPayload({
    sections,
    env,
    client,
    brandVoice: sections.includes("brand_voice") ? await exportRows(BRAND) : undefined,
    xMaster: sections.includes("x_master") ? await exportRows(XPROFILE) : undefined,
  });

  const label = typeof sel.label === "string" ? sel.label.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "";
  const envelope: SettingsEnvelope = {
    format: SETTINGS_FORMAT,
    formatVersion: SETTINGS_FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    appVersion: appVersion(),
    ...(label ? { label } : {}),
    summary: summarize(payload),
    encrypted: !!passphrase,
    payload: "",
  };
  const text = JSON.stringify(payload);
  if (passphrase) {
    const sealed = await seal(text, passphrase, aadFor(envelope.formatVersion));
    envelope.kdf = sealed.kdf;
    envelope.cipher = sealed.cipher;
    envelope.payload = sealed.data;
  } else {
    envelope.payload = text;
  }
  return envelope;
}

/**
 * Validate an envelope's outer shape (the payload stays sealed). Throws "corrupt" for anything
 * that is not a settings file and "incompatible" for one from a newer RanknestAI.
 */
export function parseSettingsEnvelope(input: string | Uint8Array): SettingsEnvelope {
  const text = typeof input === "string" ? input : Buffer.from(input).toString("utf8");
  const raw = parseJson(text.replace(/^\uFEFF/, ""), "file");
  const notOurs = () => new BackupError("corrupt", "This is not a RanknestAI settings file, or it is damaged.");
  if (!isObject(raw) || raw.format !== SETTINGS_FORMAT) throw notOurs();
  const version = raw.formatVersion;
  if (!Number.isInteger(version) || (version as number) < 1) throw notOurs();
  if ((version as number) > SETTINGS_FORMAT_VERSION) {
    throw new BackupError(
      "incompatible",
      "This settings file was made by a newer version of RanknestAI. Update RanknestAI first, then import it.",
    );
  }
  if (typeof raw.createdAt !== "string" || !Number.isFinite(Date.parse(raw.createdAt))) throw notOurs();
  if (typeof raw.encrypted !== "boolean" || typeof raw.payload !== "string") throw notOurs();

  const summary: SettingsSummarySection[] = [];
  if (Array.isArray(raw.summary)) {
    for (const s of raw.summary) {
      if (!isObject(s) || !SECTION_ORDER.includes(s.id as SettingsSectionId)) continue;
      const def = sectionDef(s.id as SettingsSectionId);
      const items = Number.isInteger(s.items) && (s.items as number) >= 0 ? (s.items as number) : 0;
      const detail = typeof s.detail === "string" ? s.detail.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 300) : undefined;
      summary.push({ id: def.id, label: def.label, items, secret: def.secret, ...(detail ? { detail } : {}) });
    }
  }

  const envelope: SettingsEnvelope = {
    format: SETTINGS_FORMAT,
    formatVersion: version as number,
    createdAt: raw.createdAt,
    appVersion: typeof raw.appVersion === "string" ? raw.appVersion.slice(0, 40) : "",
    summary,
    encrypted: raw.encrypted,
    payload: raw.payload,
  };
  // A plain file can be read in full right away: fail now if its payload is damaged, and
  // describe what it really holds rather than what its summary claims.
  if (!raw.encrypted) envelope.summary = summarize(cleanPayload(parseJson(raw.payload, "payload")));
  if (typeof raw.label === "string" && raw.label.trim()) {
    envelope.label = raw.label.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
  }
  if (raw.encrypted) {
    envelope.kdf = raw.kdf as SettingsEnvelope["kdf"];
    envelope.cipher = raw.cipher as SettingsEnvelope["cipher"];
    // Throws "corrupt" now, at inspect, rather than after the user typed a passphrase.
    checkSealed(sealedOf(envelope));
  }
  return envelope;
}

function sealedOf(env: SettingsEnvelope): Sealed {
  return { kdf: env.kdf!, cipher: env.cipher!, data: env.payload };
}

/** Read and validate a `.rnsettings` file (regular file, at most 64 MB). */
export async function readSettingsEnvelope(filePath: string): Promise<SettingsEnvelope> {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    throw new BackupError("not_found", "That settings file is no longer there.");
  }
  if (!stat.isFile()) throw new BackupError("corrupt", "That is not a settings file.");
  if (stat.size > MAX_FILE_BYTES) throw new BackupError("corrupt", "That file is far too large to be a settings file.");
  return parseSettingsEnvelope(await fs.readFile(filePath));
}

function needPassphrase(): BackupError {
  return new BackupError("passphrase_required", "This file is protected with a passphrase. Enter it to continue.");
}

/**
 * The payload inside an envelope, checked against the allow-lists. Synchronous (restore staging
 * calls it without awaiting); it holds the event loop for one scrypt, so request handlers use
 * decryptSettingsAsync instead.
 */
export function decryptSettings(env: SettingsEnvelope, passphrase?: string): SettingsPayload {
  if (!env.encrypted) return cleanPayload(parseJson(env.payload, "payload"));
  if (!passphrase) throw needPassphrase();
  const bytes = unsealSync(sealedOf(env), passphrase, aadFor(env.formatVersion));
  return cleanPayload(parseJson(bytes.toString("utf8"), "payload"));
}

/** decryptSettings with scrypt on the thread pool — for request handlers. */
export async function decryptSettingsAsync(env: SettingsEnvelope, passphrase?: string): Promise<SettingsPayload> {
  if (!env.encrypted) return cleanPayload(parseJson(env.payload, "payload"));
  if (!passphrase) throw needPassphrase();
  const bytes = await unseal(sealedOf(env), passphrase, aadFor(env.formatVersion));
  return cleanPayload(parseJson(bytes.toString("utf8"), "payload"));
}

/* ───────────────────────────── restore: staged .env.local ───────────────────────────── */

// Same header and quoting as lib/env-file.ts writeEnvValues, so the staged file is exactly what
// the app itself would have written.
const ENV_HEADER =
  "# Managed by RanknestAI's Settings: values saved from the in-app API Keys form.\n" +
  "# You can also edit this by hand; env vars set in the shell take precedence.\n\n";

/**
 * The `.env.local` a restore puts in place: this machine's current file with the payload's
 * values laid over it. Keys the payload does not carry — including this machine's Supabase
 * password and anything the app manages itself — stay as they are.
 */
export async function stagedEnvText(payload: SettingsPayload): Promise<string> {
  const current = await readEnvFile();
  const incoming = cleanPayload(payload).env;
  // Except the Supabase login when the backup names another project: it belongs to this
  // machine's project URL, so the restored app starts signed out of the backup's project
  // instead of sending this machine's password to it. (The session in memory ends with the
  // restart that applies this file.)
  if (incoming.SUPABASE_URL && !sameProject(current.SUPABASE_URL, incoming.SUPABASE_URL)) {
    for (const k of SIGN_IN_ENV_KEYS) delete current[k];
  }
  for (const [k, v] of Object.entries(incoming)) current[k] = v;
  const body = Object.entries(current)
    .map(([k, v]) => `${k}=${/[\s#"']/.test(v) ? JSON.stringify(v) : v}`)
    .join("\n");
  return `${ENV_HEADER}${body}\n`;
}

/* ───────────────────────────── export to a file ───────────────────────────── */

function exportName(n: number): string {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `RanknestAI-settings-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${n > 1 ? `-${n}` : ""}${SETTINGS_EXT}`;
}

/** POST /api/settings-transfer/export: build the envelope and write it into exportsDir(). */
export async function exportSettingsFile(
  sel: SettingsSelection,
): Promise<{ ref: string; name: string; bytes: number; path: string; summary: SettingsSummarySection[] }> {
  const envelope = await buildSettingsEnvelope(sel);
  const text = `${JSON.stringify(envelope, null, 2)}\n`;
  const dir = ensureDir(exportsDir());
  for (let n = 1; n < 1000; n++) {
    const name = exportName(n);
    const full = path.join(dir, name);
    try {
      // wx: never overwrite an export a save dialog may still be copying.
      await fs.writeFile(full, text, { flag: "wx", mode: 0o600 });
      return { ref: name, name, bytes: Buffer.byteLength(text), path: full, summary: envelope.summary };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      if ((err as NodeJS.ErrnoException).code === "ENOSPC") throw new BackupError("disk_full", "The disk is full.");
      throw err;
    }
  }
  throw new BackupError("internal", "Could not pick a name for the settings file.");
}

/* ───────────────────────────── import sessions ───────────────────────────── */

interface ImportSession {
  envelope: SettingsEnvelope;
  openedAt: number;
  /** This machine's localStorage for the client sections, as the renderer sent it at preview. */
  clientKeys?: Record<string, string>;
}

const SESSION_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 20;

const g = globalThis as typeof globalThis & { __rnSettingsImports?: Map<string, ImportSession> };
function sessions(): Map<string, ImportSession> {
  if (!g.__rnSettingsImports) g.__rnSettingsImports = new Map();
  const now = Date.now();
  for (const [token, s] of g.__rnSettingsImports) if (now - s.openedAt > SESSION_MS) g.__rnSettingsImports.delete(token);
  return g.__rnSettingsImports;
}

function openSession(envelope: SettingsEnvelope): string {
  const map = sessions();
  while (map.size >= MAX_SESSIONS) map.delete(map.keys().next().value as string);
  const token = randomUUID();
  map.set(token, { envelope, openedAt: Date.now() });
  return token;
}

function session(token: unknown): ImportSession {
  const s = typeof token === "string" ? sessions().get(token) : undefined;
  if (!s) throw new BackupError("not_found", "This settings file is no longer open. Choose it again.");
  return s;
}

/** POST /api/settings-transfer/inspect: locate the file, check its shape, open a session. */
export async function inspectSettings(source: SettingsSource): Promise<SettingsInspectResult> {
  let envelope: SettingsEnvelope;
  if (source?.kind === "path") {
    const p = typeof source.path === "string" ? source.path : "";
    if (!p || !path.isAbsolute(p)) throw new BackupError("not_found", "Choose a settings file.");
    if (!p.toLowerCase().endsWith(SETTINGS_EXT)) throw new BackupError("corrupt", `Choose a ${SETTINGS_EXT} file.`);
    envelope = await readSettingsEnvelope(p);
  } else if (source?.kind === "upload") {
    // A ref is a bare file name in incomingDir(). One that safeId would have to change is not
    // one the upload route handed out, so it is refused rather than "corrected" into another file.
    let ref = "";
    try {
      ref = safeId(source.ref);
    } catch {
      /* refused below */
    }
    const p = path.join(incomingDir(), ref);
    if (!ref || ref !== source.ref || !isInside(incomingDir(), p) || p === incomingDir()) {
      throw new BackupError("not_found", "That upload is no longer there. Choose the file again.");
    }
    envelope = await readSettingsEnvelope(p);
  } else if (source?.kind === "team") {
    const tmp = path.join(ensureDir(incomingDir()), `team-settings-${randomUUID()}${SETTINGS_EXT}`);
    try {
      // Loaded on demand: the Supabase client is only needed for this one source.
      const { downloadTeamSettings } = await import("@/lib/supabase/team");
      await downloadTeamSettings(tmp);
      envelope = await readSettingsEnvelope(tmp);
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  } else {
    throw new BackupError("not_found", "Choose where to import settings from.");
  }
  return {
    token: openSession(envelope),
    createdAt: envelope.createdAt,
    appVersion: envelope.appVersion,
    ...(envelope.label ? { label: envelope.label } : {}),
    encrypted: envelope.encrypted,
    summary: envelope.summary,
  };
}

/* ───────────────────────────── preview ───────────────────────────── */

function compare(current: string | undefined, incoming: string): SettingsPreviewItem["current"] {
  if (!current) return "empty";
  return current === incoming ? "same" : "different";
}

/**
 * An env item's label. The project URL is not a secret, and where a file points Supabase is
 * the one value the user has to see before choosing Replace — plus the consequence when a
 * login is saved here for another project (apply signs this machine out, see applySettingsImport).
 */
function envItemLabel(key: string, incoming: string, file: Record<string, string>): string {
  const label = ENV_LABEL[key] ?? key;
  if (key !== "SUPABASE_URL") return label;
  const current = effective(file, key);
  const signedIn = SIGN_IN_ENV_KEYS.some((k) => effective(file, k));
  const signsOut = !!current && signedIn && !sameProject(current, incoming);
  return `${label}: ${projectOrigin(incoming).slice(0, 200)}${signsOut ? " (replacing it signs you out of Supabase here)" : ""}`;
}

/**
 * POST /api/settings-transfer/preview: unlock the file and compare every item with this
 * machine. `clientKeys` is the renderer's localStorage; only the client-section keys are kept
 * (in the session, so apply can narrow a merge to the keys that were empty). `mergeChanges`
 * says whether Merge would write anything to the item — from the same rules apply runs
 * (envWrites / clientWrites / rowWrites), so a row that reads "different" but has empty parts
 * Merge would fill is counted.
 */
export async function previewSettingsImport(
  token: string,
  passphrase: string | undefined,
  clientKeys: unknown,
): Promise<SettingsImportPreview> {
  const s = session(token);
  const payload = await decryptSettingsAsync(s.envelope, passphrase);
  const local = pickClientPrefs(cleanClient(clientKeys), CLIENT_SECTIONS);
  s.clientKeys = local;

  const file = await readEnvFile();
  const db = await pg();
  const currentRows = async (spec: TableSpec, rows: Row[] | undefined) => {
    if (!db || !rows?.length) return new Map<unknown, Row>();
    const found = await readRows(db, spec, rows.map((r) => r.property as string)).catch(() => [] as Row[]);
    return new Map(found.map((r) => [r.property, r]));
  };

  const out: SettingsImportPreview = { sections: [] };
  for (const id of payloadSections(payload)) {
    const items: SettingsPreviewItem[] = [];
    for (const k of envOf(payload, id)) {
      const here = effective(file, k);
      items.push({
        key: k,
        label: envItemLabel(k, payload.env[k], file),
        current: compare(here, payload.env[k]),
        mergeChanges: envWrites("merge", here, payload.env[k]),
      });
    }
    for (const k of clientOf(payload, id)) {
      items.push({
        key: k,
        label: clientLabel(k),
        current: compare(local[k], payload.client[k]),
        mergeChanges: clientWrites("merge", local, k) && local[k] !== payload.client[k],
      });
    }
    if (id === "brand_voice" || id === "x_master") {
      const spec = TABLES[id];
      const rows = id === "brand_voice" ? payload.brandVoice : payload.xMaster;
      const cur = await currentRows(spec, rows);
      for (const r of rows ?? []) {
        const here = cur.get(r.property);
        const sets = rowWrites(spec, "merge", here, r);
        items.push({
          key: r.property as string,
          label: spec.label(r),
          current: rowState(spec, here, r),
          mergeChanges: !sets || Object.keys(sets).length > 0,
        });
      }
    }
    out.sections.push({ id, label: sectionDef(id).label, items, defaultMode: "merge" });
  }
  return out;
}

/* ───────────────────────────── apply ───────────────────────────── */

function cleanChoices(input: unknown): Partial<Record<SettingsSectionId, ImportMode>> {
  const out: Partial<Record<SettingsSectionId, ImportMode>> = {};
  if (!isObject(input)) return out;
  for (const [k, v] of Object.entries(input)) {
    if (SECTION_ORDER.includes(k as SettingsSectionId) && (v === "merge" || v === "replace" || v === "skip")) {
      out[k as SettingsSectionId] = v;
    }
  }
  return out;
}

/**
 * POST /api/settings-transfer/apply. A section without a choice is skipped. Database sections
 * run first, each in its own transaction; .env.local is written once at the end. Client entries
 * come back for the renderer to write (it owns localStorage), with `apiKeysForForm` for the
 * API-keys form cache.
 */
export async function applySettingsImport(
  token: string,
  passphrase: string | undefined,
  choicesInput: unknown,
): Promise<SettingsApplyResult> {
  const busy = activeJob();
  if (busy?.kind === "restore-stage") {
    throw new BackupError("busy", "A restore is being prepared. Import settings after it finishes or is discarded.");
  }
  const s = session(token);
  const payload = await decryptSettingsAsync(s.envelope, passphrase);
  const choices = cleanChoices(choicesInput);
  const present = payloadSections(payload);
  const modeOf = (id: SettingsSectionId): "merge" | "replace" | null => {
    const m = choices[id];
    return present.includes(id) && (m === "merge" || m === "replace") ? m : null;
  };

  const result: SettingsApplyResult = { applied: [], client: [] };
  const changedBy = new Map<SettingsSectionId, number>();
  const bump = (id: SettingsSectionId, n: number) => changedBy.set(id, (changedBy.get(id) ?? 0) + n);

  // Database sections.
  const done: string[] = [];
  for (const id of ["brand_voice", "x_master"] as const) {
    const mode = modeOf(id);
    const rows = id === "brand_voice" ? payload.brandVoice : payload.xMaster;
    if (!mode) continue;
    if (rows?.length) {
      const db = await pg();
      if (!db) throw new BackupError("internal", "The database is not available, so nothing was imported.");
      try {
        bump(id, await applyRows(db, TABLES[id], rows, mode));
      } catch (err) {
        if (done.length && err instanceof BackupError) {
          throw new BackupError(err.code, `${err.message} (${done.join(" and ")} ${done.length > 1 ? "were" : "was"} already saved.)`);
        }
        throw err;
      }
    }
    bump(id, 0);
    done.push(sectionDef(id).label);
  }

  // .env.local, one write.
  const file = await readEnvFile();
  const updates: Record<string, string> = {};
  const apiKeysForForm: Record<string, string> = {};
  for (const id of ["api_keys", "ai_prefs", "supabase"] as const) {
    const mode = modeOf(id);
    if (!mode) continue;
    bump(id, 0);
    for (const k of envOf(payload, id)) {
      const incoming = payload.env[k];
      const current = effective(file, k);
      if (envWrites(mode, current, incoming)) {
        updates[k] = incoming;
        bump(id, 1);
      }
      // The form cache gets every key the file brought that is now in effect — values that
      // came from the file the user just unlocked, never one only this machine had.
      if (id === "api_keys" && FORM_FIELD[k] && (updates[k] ?? current) === incoming) apiKeysForForm[FORM_FIELD[k]] = incoming;
    }
  }
  // A file that moves the Supabase project URL — Replace, or Merge filling an empty one — signs
  // this machine out first: the saved e-mail, password and access token were for the old URL, and
  // the next status check or scheduled backup would otherwise send them to the one the file
  // names. Before the write, so a failure in between leaves this machine signed out, never
  // pointed at the new host with the old login.
  if (updates.SUPABASE_URL && !sameProject(effective(file, "SUPABASE_URL"), updates.SUPABASE_URL)) {
    try {
      await forgetSignIn();
    } catch {
      const saved = done.length ? ` (${done.join(" and ")} ${done.length > 1 ? "were" : "was"} already saved.)` : "";
      throw new BackupError("internal", `Could not sign out of the previous Supabase project, so no keys were written.${saved}`);
    }
  }
  if (Object.keys(updates).length) {
    try {
      await writeEnvValues(updates);
    } catch (err) {
      const full = (err as NodeJS.ErrnoException).code === "ENOSPC";
      const saved = done.length ? ` (${done.join(" and ")} ${done.length > 1 ? "were" : "was"} already saved.)` : "";
      throw new BackupError(full ? "disk_full" : "internal", `Could not write your keys to .env.local.${saved}`);
    }
  }
  if (Object.keys(apiKeysForForm).length) result.apiKeysForForm = apiKeysForForm;

  // localStorage sections, written by the renderer.
  const local = s.clientKeys;
  for (const id of CLIENT_SECTIONS) {
    const mode = modeOf(id);
    if (!mode) continue;
    const entries: Record<string, string> = {};
    let changed = 0;
    for (const k of clientOf(payload, id)) {
      const v = payload.client[k];
      if (!clientWrites(mode, local, k)) continue;
      entries[k] = v;
      if (local?.[k] !== v) changed++;
    }
    bump(id, changed);
    if (Object.keys(entries).length) result.client.push({ section: id, mode, entries });
  }

  result.applied = SECTION_ORDER.filter((id) => changedBy.has(id)).map((id) => ({ id, changed: changedBy.get(id)! }));
  return result;
}
