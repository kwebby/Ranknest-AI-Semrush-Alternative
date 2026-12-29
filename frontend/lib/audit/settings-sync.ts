/**
 * The Site Audits page's side of the saved audit settings: its localStorage copy per domain, and
 * how that copy is reconciled with the server's (GET/PUT /api/audit/settings, lib/audit/settings).
 *
 * The server's copy is the one that counts — AI chat's audit_start reads it — and localStorage is
 * the page's mirror, so the panel opens instantly and keeps working while the database is down.
 * A second key per domain records the copy both sides last agreed on:
 *
 *   ranknest:audit-config:<domain>          the settings as the page last had them
 *   ranknest:audit-config-synced:<domain>   that same text, once the server has it too
 *
 * When the two differ, the page's copy changed without reaching the server — the first open after
 * settings moved server-side (the migration), an edit made while the database was down, a settings
 * import that wrote localStorage — so the page's copy is pushed. When they match, the server's copy
 * wins (another window may have changed it since). The synced key's prefix is not the settings
 * prefix, so a settings export (lib/backup CLIENT_PREF_PREFIXES) never carries it: it is about this
 * machine, not a preference.
 *
 * Isomorphic and dependency-free apart from the config module: storage and the server calls are
 * passed in, so the rules can be tested without a browser.
 */

import { DEFAULT_AUDIT_CONFIG, normalizeAiScopes, type AuditConfig } from "./config";

export const AUDIT_CONFIG_PREFIX = "ranknest:audit-config:";
export const AUDIT_SYNCED_PREFIX = "ranknest:audit-config-synced:";

export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

/** A stored config merged over the defaults, so one saved by an older build never loses new fields. */
export function parseStoredConfig(raw: string | null): AuditConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AuditConfig> | null;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      ...DEFAULT_AUDIT_CONFIG,
      ...parsed,
      crawl: { ...DEFAULT_AUDIT_CONFIG.crawl, ...parsed.crawl },
      modules: { ...DEFAULT_AUDIT_CONFIG.modules, ...parsed.modules },
      aiScopes: normalizeAiScopes(parsed.aiScopes),
      categories: { ...DEFAULT_AUDIT_CONFIG.categories, ...parsed.categories },
    };
  } catch {
    return null;
  }
}

/** Reads storage without letting a refused or broken localStorage throw. */
function read(storage: SettingsStorage | null, key: string): string | null {
  try {
    return storage ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

function write(storage: SettingsStorage | null, key: string, value: string): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    // A full or disabled localStorage must not break the audit form.
    return false;
  }
}

export const readLocalConfig = (storage: SettingsStorage | null, domain: string): AuditConfig | null =>
  parseStoredConfig(read(storage, AUDIT_CONFIG_PREFIX + domain));

/** Write the page's copy; returns the text written (null when storage refused it). */
export function writeLocalConfig(storage: SettingsStorage | null, domain: string, config: AuditConfig): string | null {
  const text = JSON.stringify(config);
  return write(storage, AUDIT_CONFIG_PREFIX + domain, text) ? text : null;
}

/** What GET /api/audit/settings answered. "unavailable" is an outage, never "nothing saved". */
export type ServerSettings =
  | { status: "found"; config: AuditConfig }
  | { status: "none" }
  | { status: "unavailable" }
  /** The server does not take this as a domain (a half-typed target): local only, nothing to say. */
  | { status: "invalid" };

export interface SettingsServer {
  read(domain: string): Promise<ServerSettings>;
  /** Save; the config as stored, or null when the server did not take it. */
  write(domain: string, config: AuditConfig): Promise<AuditConfig | null>;
}

export type SyncOutcome =
  /** The server's copy differs from the page's: show it (the page's mirror now holds it). */
  | { status: "adopted"; config: AuditConfig }
  /** The page's copy went to the server: a migration, an offline edit, or an import. */
  | { status: "pushed" }
  /** Both sides already agree, or neither has settings for this domain. */
  | { status: "same" }
  /** The server did not answer: the page goes on with its own copy and pushes it next time. */
  | { status: "unavailable" }
  | { status: "invalid" };

/** Reconcile the page's copy of `domain`'s settings with the server's. Never throws. */
export async function reconcileAuditSettings(domain: string, storage: SettingsStorage | null, server: SettingsServer): Promise<SyncOutcome> {
  const localText = read(storage, AUDIT_CONFIG_PREFIX + domain);
  const local = parseStoredConfig(localText);
  const synced = read(storage, AUDIT_SYNCED_PREFIX + domain);
  let remote: ServerSettings;
  try {
    remote = await server.read(domain);
  } catch {
    remote = { status: "unavailable" };
  }
  if (remote.status === "unavailable" || remote.status === "invalid") return { status: remote.status };

  // The page's copy changed without reaching the server (or the server lost its row): push it.
  if (local && localText && (remote.status === "none" || localText !== synced)) {
    let stored: AuditConfig | null = null;
    try {
      stored = await server.write(domain, local);
    } catch {
      stored = null;
    }
    if (!stored) return { status: "unavailable" };
    // Marked only while the page's copy is still the text that was sent: an edit made meanwhile
    // stays unsynced and is pushed by its own save (or the next open).
    if (read(storage, AUDIT_CONFIG_PREFIX + domain) === localText) write(storage, AUDIT_SYNCED_PREFIX + domain, localText);
    return { status: "pushed" };
  }
  if (remote.status === "none") return { status: "same" };

  const remoteText = JSON.stringify(remote.config);
  if (localText === remoteText) {
    if (synced !== remoteText) write(storage, AUDIT_SYNCED_PREFIX + domain, remoteText);
    return { status: "same" };
  }
  // The server's copy is newer than the page's (another window saved it), or the page had none.
  if (write(storage, AUDIT_CONFIG_PREFIX + domain, remoteText)) write(storage, AUDIT_SYNCED_PREFIX + domain, remoteText);
  return { status: "adopted", config: remote.config };
}

/**
 * Save an edit: the page's copy at once (it survives a reload even if the server is down), then
 * the server's. True when the server has it.
 */
export async function saveAuditSettingsEverywhere(domain: string, config: AuditConfig, storage: SettingsStorage | null, server: SettingsServer): Promise<boolean> {
  const text = writeLocalConfig(storage, domain, config);
  let stored: AuditConfig | null = null;
  try {
    stored = await server.write(domain, config);
  } catch {
    stored = null;
  }
  if (!stored) return false;
  if (text !== null && read(storage, AUDIT_CONFIG_PREFIX + domain) === text) write(storage, AUDIT_SYNCED_PREFIX + domain, text);
  return true;
}

/* ───────────────────────────── the browser's server ───────────────────────────── */

/** GET/PUT /api/audit/settings from the page. */
export const browserSettingsServer: SettingsServer = {
  async read(domain) {
    try {
      const res = await fetch(`/api/audit/settings?domain=${encodeURIComponent(domain)}`, { cache: "no-store" });
      if (res.status === 400) return { status: "invalid" };
      if (!res.ok) return { status: "unavailable" };
      const body = (await res.json()) as { found?: boolean; config?: AuditConfig };
      return body.found && body.config && typeof body.config === "object" ? { status: "found", config: body.config } : { status: "none" };
    } catch {
      return { status: "unavailable" };
    }
  },
  async write(domain, config) {
    try {
      const res = await fetch("/api/audit/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, config }),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { config?: AuditConfig };
      return body.config && typeof body.config === "object" ? body.config : null;
    } catch {
      return null;
    }
  },
};
