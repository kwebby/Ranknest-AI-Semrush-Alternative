/**
 * Supabase (bring your own project): where the connection lives and how its values are checked.
 *
 * Six values in .env.local (lib/env-file.ts):
 *   SUPABASE_URL           project URL, normalised to an origin ("https://<ref>.supabase.co")
 *   SUPABASE_ANON_KEY      the public (anon / publishable) key
 *   SUPABASE_EMAIL         the Supabase Auth user the team admin created for this member
 *   SUPABASE_PASSWORD      kept so a 3 am scheduled backup can sign in again without asking
 *   SUPABASE_ACCESS_TOKEN  optional personal access token, only used to read paused/active status
 *   SUPABASE_PLAN          free | pro | team | enterprise, picked by the user for the usage bars
 *
 * None of these values ever leaves the server: status responses carry has* booleans only.
 *
 * The e-mail, password and access token belong to the project URL they were saved with
 * (SIGN_IN_FIELDS). Wherever the URL can change — the connect form, a settings import, a restore
 * that brings settings — a new project origin drops them, so nothing but the user typing them
 * again can send them to a different host.
 *
 * Never a service_role key. It bypasses every security rule in the project and
 * Supabase says it must never sit in a shipped application, so checkAnonKey() refuses one
 * pasted by mistake instead of storing it.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { envFilePath, readEnvFile, writeEnvValues } from "@/lib/env-file";
import { BackupError } from "@/lib/backup/jobs";
import { SUPABASE_PLAN_LIMITS, type SupabasePlan, type SupabaseStatus } from "@/lib/backup/types";

export const SUPABASE_ENV = {
  url: "SUPABASE_URL",
  anonKey: "SUPABASE_ANON_KEY",
  email: "SUPABASE_EMAIL",
  password: "SUPABASE_PASSWORD",
  accessToken: "SUPABASE_ACCESS_TOKEN",
  plan: "SUPABASE_PLAN",
} as const;

/** The saved values that are only good for one project, and go when the project URL changes. */
export const SIGN_IN_FIELDS = ["email", "password", "accessToken"] as const satisfies (keyof typeof SUPABASE_ENV)[];
export const SIGN_IN_ENV_KEYS: string[] = SIGN_IN_FIELDS.map((f) => SUPABASE_ENV[f]);

export interface SupabaseConfig {
  url: string | null;
  projectRef: string | null;
  anonKey: string | null;
  email: string | null;
  password: string | null;
  accessToken: string | null;
  plan: SupabasePlan;
}

/**
 * The password is written base64-encoded. lib/env-file quotes a value with JSON.stringify but
 * reads it back by only stripping the quotes, so a password containing `"` or `\` would come
 * back altered and sign-in would fail for no visible reason. Hand-edited plain values still work.
 */
const PASSWORD_PREFIX = "b64:";

export async function readSupabaseConfig(): Promise<SupabaseConfig> {
  const file = await readEnvFile();
  const value = (key: string) => (process.env[key] || file[key] || "").trim() || null;

  let url: string | null = null;
  const rawUrl = value(SUPABASE_ENV.url);
  if (rawUrl) {
    try {
      url = normalizeProjectUrl(rawUrl);
    } catch {
      url = null; // a hand-edited value that no longer parses reads as "not configured"
    }
  }
  const anonKey = value(SUPABASE_ENV.anonKey);
  const rawPassword = process.env[SUPABASE_ENV.password] || file[SUPABASE_ENV.password] || "";
  const plan = value(SUPABASE_ENV.plan);
  return {
    url,
    projectRef: url ? projectRefFor(url, anonKey) : null,
    anonKey,
    email: value(SUPABASE_ENV.email),
    password: decodePassword(rawPassword),
    accessToken: value(SUPABASE_ENV.accessToken),
    plan: isPlan(plan) ? plan : "free",
  };
}

function decodePassword(raw: string): string | null {
  if (!raw) return null;
  if (!raw.startsWith(PASSWORD_PREFIX)) return raw;
  try {
    return Buffer.from(raw.slice(PASSWORD_PREFIX.length), "base64").toString("utf8") || null;
  } catch {
    return null;
  }
}

export function encodePassword(password: string): string {
  return PASSWORD_PREFIX + Buffer.from(password, "utf8").toString("base64");
}

export function isPlan(value: unknown): value is SupabasePlan {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SUPABASE_PLAN_LIMITS, value);
}

/** localhost, 127.x and ::1: the only hosts plain http is accepted for (a local `supabase start`). */
export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/**
 * The project URL as an origin. Accepts what people actually paste: the bare host, the URL with
 * `/rest/v1` or `/auth/v1` still on it, or the dashboard link (converted to the project URL).
 * https only, except for a local Supabase on the loopback interface.
 */
export function normalizeProjectUrl(raw: string): string {
  const text = String(raw ?? "").trim();
  const invalid = (msg: string) => new BackupError("supabase_not_configured", msg);
  if (!text) throw invalid("Paste your Supabase project URL (Project Settings → API).");
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw invalid("That does not look like a web address. The project URL looks like https://abcdefghijklmnopqrst.supabase.co");
  }
  if (u.username || u.password) throw invalid("Paste the project URL without a user name or password in it.");
  const host = u.hostname.toLowerCase();
  if (host === "supabase.com" || host.endsWith(".supabase.com")) {
    const m = u.pathname.match(/\/project\/([a-z0-9]{20})(?:\/|$)/);
    if (m) return `https://${m[1]}.supabase.co`;
    throw invalid("That is a Supabase dashboard address. Paste the Project URL from Project Settings → API instead.");
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopbackHost(host))) {
    throw invalid("The project URL must start with https://");
  }
  const pathname = u.pathname.replace(/\/+$/, "");
  if (pathname && !/^\/(rest|auth|storage)\/v1(\/.*)?$/.test(pathname)) {
    throw invalid("Paste only the project URL, without a path after the domain.");
  }
  return u.origin;
}

/**
 * The project a raw SUPABASE_URL value points at: its normalised origin, or the trimmed text when
 * it does not parse ("" for none). Two values name the same project when these are equal.
 */
export function projectOrigin(raw: string | null | undefined): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  try {
    return normalizeProjectUrl(text);
  } catch {
    return text;
  }
}

export function sameProject(a: string | null | undefined, b: string | null | undefined): boolean {
  return projectOrigin(a) === projectOrigin(b);
}

/** Decoded claims of a JWT-shaped key, or null. Never verifies anything — only reads. */
export function jwtClaims(token: string | null | undefined): Record<string, unknown> | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const claims = JSON.parse(json);
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The project ref: from `<ref>.supabase.co`, or for a custom domain from the legacy anon key's
 * `ref` claim. Null when neither says (custom domain + new publishable key).
 */
export function projectRefFor(url: string, anonKey: string | null): string | null {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const m = host.match(/^([a-z0-9]+)\.supabase\.(co|in)$/);
  if (m) return m[1];
  const ref = jwtClaims(anonKey)?.ref;
  return typeof ref === "string" && /^[a-z0-9]{6,40}$/.test(ref) ? ref : null;
}

/** Trimmed anon key, or a BackupError for a secret key pasted by mistake. */
export function checkAnonKey(raw: string): string {
  const key = String(raw ?? "").trim();
  const invalid = (msg: string) => new BackupError("supabase_not_configured", msg);
  if (!key) throw invalid("Paste the anon (public) key from Project Settings → API.");
  if (/\s/.test(key)) throw invalid("The anon key cannot contain spaces. Copy it again from Project Settings → API.");
  const secret =
    "That is a secret (service_role) key. It bypasses every security rule in your project, so RanknestAI never " +
    "stores it. Paste the anon (public) key from Project Settings → API instead.";
  if (key.startsWith("sb_secret_")) throw invalid(secret);
  if (jwtClaims(key)?.role === "service_role") throw invalid(secret);
  return key;
}

export function checkEmail(raw: string): string {
  const email = String(raw ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 320) {
    throw new BackupError("supabase_signed_out", "Enter the e-mail address of your Supabase user.");
  }
  return email;
}

/** Changes whenever anything sign-in depends on changes, so a stale session is never reused. */
export function credentialsFingerprint(cfg: Pick<SupabaseConfig, "url" | "anonKey" | "email" | "password">): string {
  return createHash("sha256")
    .update([cfg.url ?? "", cfg.anonKey ?? "", cfg.email ?? "", cfg.password ?? ""].join("\u0000"))
    .digest("hex");
}

/** The status cache key: credentials plus the values that only change what status shows. */
export function statusFingerprint(cfg: SupabaseConfig): string {
  return createHash("sha256")
    .update([credentialsFingerprint(cfg), cfg.accessToken ?? "", cfg.plan].join("\u0000"))
    .digest("hex");
}

/** What GET /api/team may show about the configuration: never a key, token or password. */
export function publicConfig(cfg: SupabaseConfig): SupabaseStatus["config"] {
  return {
    url: cfg.url,
    projectRef: cfg.projectRef,
    email: cfg.email,
    hasAnonKey: !!cfg.anonKey,
    hasPassword: !!cfg.password,
    hasAccessToken: !!cfg.accessToken,
    plan: cfg.plan,
  };
}

export function dashboardUrl(cfg: SupabaseConfig): string | undefined {
  return cfg.projectRef ? `https://supabase.com/dashboard/project/${cfg.projectRef}` : undefined;
}

export async function writeSupabaseEnv(updates: Partial<Record<keyof typeof SUPABASE_ENV, string>>): Promise<void> {
  const out: Record<string, string> = {};
  for (const [field, value] of Object.entries(updates)) {
    if (!value) continue;
    const key = SUPABASE_ENV[field as keyof typeof SUPABASE_ENV];
    out[key] = field === "password" ? encodePassword(value) : value;
  }
  if (Object.keys(out).length) await writeEnvValues(out);
}

/**
 * Remove keys from .env.local. lib/env-file has no delete (a blank value means "unchanged"
 * there), so drop the lines here and leave every other line exactly as it was.
 */
export async function removeSupabaseEnv(fields: (keyof typeof SUPABASE_ENV)[]): Promise<void> {
  const drop = new Set(fields.map((f) => SUPABASE_ENV[f]));
  const file = envFilePath();
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch {
    return;
  }
  const kept = raw.split(/\r?\n/).filter((line) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return true;
    const eq = t.indexOf("=");
    return eq === -1 || !drop.has(t.slice(0, eq).trim() as (typeof SUPABASE_ENV)[keyof typeof SUPABASE_ENV]);
  });
  if (kept.length !== raw.split(/\r?\n/).length) await fs.writeFile(file, kept.join("\n"), "utf8");
}
