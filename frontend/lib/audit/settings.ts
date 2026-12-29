/**
 * The user's saved audit settings, one row per audited domain — so an audit AI chat starts
 * runs with the same switches, checks, filters and snippets as one started on the Site Audits
 * page. They used to live only in the page's localStorage (ranknest:audit-config:<domain>),
 * where nothing on the server could read them, and chat audits silently ran on the defaults.
 *
 *   table audit_settings   domain TEXT PRIMARY KEY · config JSONB · updated_at
 *
 * Per domain, not per Brain: the settings describe the site (a staging site wants different
 * switches than production), whichever property is selected when it is audited — the same key
 * the page always used. The page keeps its localStorage copy as an offline mirror and reconciles
 * it with this table on open (lib/audit/settings-sync).
 *
 * Every write goes through normalizeAuditConfig, so a stored config can never hold a value the
 * crawler cannot honour. The table is created on first use rather than in lib/db/pg.ts's
 * migrate(): it belongs to this feature alone. A restore that meets it in a backup recreates it
 * from the manifest, so no query below relies on its primary key (no ON CONFLICT).
 *
 * Server-only.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { normalizeAuditConfig, type AuditConfig, type AuditConfigPatch } from "./config";
import { normalizeDomain } from "./domain";

/** A stored config, snippets included, stays well under this (10 snippets of 8,000 characters). */
export const AUDIT_SETTINGS_MAX_BYTES = 200_000;

export class AuditSettingsError extends Error {
  constructor(
    readonly code: "bad_domain" | "too_large" | "db_unavailable",
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AuditSettingsError";
  }
}

export interface SavedAuditSettings {
  domain: string;
  config: AuditConfig;
  updatedAt: string;
}

/**
 * The key a domain's settings are stored under, or null for something that is no domain. Same
 * normalisation as the page's localStorage key and the audit job's dedupe key.
 */
export function auditSettingsKey(input: unknown): string | null {
  const domain = typeof input === "string" ? normalizeDomain(input) : "";
  if (!domain || domain.length > 253 || /[\s/\\]/.test(domain)) return null;
  return domain;
}

const g = globalThis as typeof globalThis & { __rnAuditSettingsSchema?: Promise<void> | null };

/** audit_settings, idempotent. Exported for a restore that rebuilds a database elsewhere. */
export async function ensureAuditSettingsSchema(db: Pg): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS audit_settings (
    domain TEXT PRIMARY KEY,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`);
}

async function db(): Promise<Pg | null> {
  const conn = await pg();
  if (!conn) return null;
  try {
    g.__rnAuditSettingsSchema ??= ensureAuditSettingsSchema(conn);
    await g.__rnAuditSettingsSchema;
    return conn;
  } catch (err) {
    g.__rnAuditSettingsSchema = null; // try again next time
    console.error("[audit-settings] schema:", (err as Error).message);
    return null;
  }
}

const unavailable = () =>
  new AuditSettingsError("db_unavailable", "RanknestAI's database is not available right now, so the settings are kept on this page only.", 503);

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ""));

/**
 * A domain's saved settings, or null when none were saved. Throws AuditSettingsError
 * ("db_unavailable") when the database cannot answer — the page then keeps its own copy and
 * pushes it later, instead of mistaking an outage for "nothing saved".
 */
export async function getAuditSettings(domain: string): Promise<SavedAuditSettings | null> {
  const key = auditSettingsKey(domain);
  if (!key) throw new AuditSettingsError("bad_domain", "That is not a domain.", 400);
  const conn = await db();
  if (!conn) throw unavailable();
  try {
    const { rows } = await conn.query<{ config: unknown; updated_at: unknown }>(
      "SELECT config, updated_at FROM audit_settings WHERE domain = $1",
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    // Normalised on the way out too: a row restored from an older build gains the newer fields.
    return { domain: key, config: normalizeAuditConfig(row.config as AuditConfigPatch), updatedAt: iso(row.updated_at) };
  } catch (err) {
    console.error("[audit-settings] read:", (err as Error).message);
    throw unavailable();
  }
}

/** Save a domain's settings (normalised); returns what was stored. */
export async function saveAuditSettings(domain: string, config: unknown): Promise<SavedAuditSettings> {
  const key = auditSettingsKey(domain);
  if (!key) throw new AuditSettingsError("bad_domain", "That is not a domain.", 400);
  const normalized = normalizeAuditConfig(config && typeof config === "object" ? (config as AuditConfigPatch) : null);
  const json = JSON.stringify(normalized);
  if (json.length > AUDIT_SETTINGS_MAX_BYTES) {
    throw new AuditSettingsError("too_large", "Those settings are too large to save. Remove a snippet or shorten one.", 413);
  }
  const conn = await db();
  if (!conn) throw unavailable();
  try {
    const updated = await conn.query<{ updated_at: unknown }>(
      "UPDATE audit_settings SET config = $1::jsonb, updated_at = now() WHERE domain = $2 RETURNING updated_at",
      [json, key],
    );
    let at = updated.rows[0]?.updated_at;
    if (!updated.rows.length) {
      const inserted = await conn.query<{ updated_at: unknown }>(
        "INSERT INTO audit_settings (domain, config, updated_at) VALUES ($1, $2::jsonb, now()) RETURNING updated_at",
        [key, json],
      );
      at = inserted.rows[0]?.updated_at;
    }
    return { domain: key, config: normalized, updatedAt: iso(at ?? new Date()) };
  } catch (err) {
    console.error("[audit-settings] write:", (err as Error).message);
    throw unavailable();
  }
}
