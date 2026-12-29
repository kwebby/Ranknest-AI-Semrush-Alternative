/**
 * Talking to the user's own Supabase project over plain REST — no supabase-js.
 *
 *  - Auth: GoTrue's password grant with the project's anon key. The session (access + refresh
 *    token) lives in memory on globalThis only; it is refreshed a minute before it expires, and
 *    when the refresh token is gone the stored password signs in again. A change to the URL, key,
 *    e-mail or password changes the fingerprint and drops the old session.
 *  - Every failure becomes a BackupError with a supabase_* code, so the Team page and the backup
 *    destination can name the state ("paused", "unreachable", "restricted") instead of showing
 *    a raw HTTP error. The mapping:
 *      DNS failure, timeout (8 s), dropped connection, 5xx, 429 → supabase_unreachable
 *      HTTP 540, a 503 that says paused, connection refused       → supabase_paused
 *      HTTP 402                                                    → supabase_restricted
 *      rejected e-mail/password or anon key                        → supabase_signed_out
 *      PostgREST PGRST202 (setup functions missing), no bucket     → supabase_needs_setup
 *  - Storage: the object endpoints of storage-api with the user's access token, so the bucket's
 *    RLS policies (lib/supabase/setup.ts) decide what each member can touch.
 *
 * Server-only.
 */

import { BackupError } from "@/lib/backup/jobs";
import { invalidateTeamStatus } from "./cache";
import { SIGN_IN_FIELDS, credentialsFingerprint, isLoopbackHost, removeSupabaseEnv, type SupabaseConfig } from "./config";

/** Status, sign-in and small calls. Part transfers pass their own, longer timeout. */
export const REQUEST_TIMEOUT_MS = 8_000;
/** Renew the access token this long before it expires. */
const REFRESH_MARGIN_MS = 60_000;

export interface SupabaseSession {
  /** credentialsFingerprint() of the config that produced it. */
  fp: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  user: { id: string; email: string };
}

interface ClientState {
  session: SupabaseSession | null;
  pending: Map<string, Promise<SupabaseSession>>;
}

const g = globalThis as typeof globalThis & { __rnSupabaseClient?: ClientState };
function state(): ClientState {
  if (!g.__rnSupabaseClient) g.__rnSupabaseClient = { session: null, pending: new Map() };
  return g.__rnSupabaseClient;
}

export function clearSession(): void {
  state().session = null;
  state().pending.clear();
}

/**
 * Sign this computer out of Supabase: the saved e-mail, password and access token go from
 * .env.local, the session from memory, and the cached status with them. For when the project
 * URL changes under the login (config.ts SIGN_IN_FIELDS) — the old login must never be tried
 * against the new host.
 */
export async function forgetSignIn(): Promise<void> {
  await removeSupabaseEnv([...SIGN_IN_FIELDS]);
  clearSession();
  invalidateTeamStatus();
}

/* ───────────────────────────── transport ───────────────────────────── */

export interface SbResponse {
  status: number;
  headers: Headers;
  body: Buffer;
}

export interface SbRequestInit {
  method: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function abortError(): Error {
  const err = new Error("canceled");
  err.name = "AbortError";
  return err;
}

/** fetch with a timeout, the caller's cancel signal, and network failures named. Body read in full. */
export async function sbFetch(url: string, init: SbRequestInit): Promise<SbResponse> {
  const timeoutMs = init.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  if (init.signal?.aborted) throw abortError();
  try {
    const res = await fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : new Uint8Array(init.body),
      signal,
      redirect: "error",
      cache: "no-store",
    });
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, body };
  } catch (err) {
    if (init.signal?.aborted) throw abortError();
    throw networkError(err, url, timeout.aborted ? timeoutMs : null);
  }
}

const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/;

/**
 * "Connection refused" reads as paused (a paused or stopped project stops listening), but it is
 * the one paused signal an access token saying ACTIVE can overrule — a 540 never is.
 */
export class ConnectionRefused extends BackupError {
  constructor(message: string) {
    super("supabase_paused", message);
  }
}

/** A fetch that never got an HTTP answer, as a named state. */
export function networkError(err: unknown, url: string, timedOutAfterMs: number | null): BackupError {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* keep the raw string */
  }
  const e = err as {
    name?: string;
    code?: string;
    message?: string;
    cause?: { code?: string; name?: string; errors?: { code?: string }[] };
  };
  if (timedOutAfterMs !== null || e?.name === "TimeoutError" || e?.cause?.name === "TimeoutError") {
    const s = Math.round((timedOutAfterMs ?? REQUEST_TIMEOUT_MS) / 1000);
    return new BackupError("supabase_unreachable", `${host} did not answer within ${s} seconds. Check your internet connection and try again.`);
  }
  // Happy-eyeballs failures arrive as an AggregateError with the codes on its members.
  const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code ?? e?.code ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") {
    return new BackupError("supabase_unreachable", `Could not find ${host}. Check the project URL and your internet connection.`);
  }
  if (code === "ECONNREFUSED") {
    return new ConnectionRefused(
      `${host} refused the connection. The project may be paused or stopped — resume it in the Supabase dashboard.`,
    );
  }
  if (CERT_CODES.test(code)) {
    return new BackupError("supabase_unreachable", `The secure connection to ${host} could not be verified (${code}).`);
  }
  if (code === "ECONNRESET" || code === "EPIPE" || code === "UND_ERR_SOCKET" || code === "UND_ERR_CLOSED") {
    return new BackupError("supabase_unreachable", `The connection to ${host} dropped. Try again in a moment.`);
  }
  const detail = code || e?.message || "network error";
  return new BackupError("supabase_unreachable", `Could not reach ${host} (${detail}).`);
}

function parseJson(body: Buffer): Record<string, unknown> | null {
  if (!body.length) return null;
  try {
    const v = JSON.parse(body.toString("utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The human part of an error body from GoTrue, PostgREST, storage-api or Kong. */
function errorText(j: Record<string, unknown> | null, body: Buffer): string {
  const v = j?.msg ?? j?.message ?? j?.error_description ?? j?.error ?? "";
  const s = typeof v === "string" ? v : "";
  return (s || body.toString("utf8")).replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * Failures that mean the same thing whichever endpoint answered: paused, over quota, down.
 * Null when the caller has to decide (400/401/403/404…).
 */
export function projectError(res: SbResponse): BackupError | null {
  const text = res.body.toString("utf8").slice(0, 2000);
  const j = parseJson(res.body);
  // storage-api answers some errors with HTTP 400 and the real status in the body.
  const inner = Number(j?.statusCode) || res.status;
  if (res.status === 540 || /project (is )?paused|paused project/i.test(text)) {
    return new BackupError(
      "supabase_paused",
      "This Supabase project is paused. Open the Supabase dashboard and resume it — backups there are unavailable until then.",
    );
  }
  if (res.status === 402 || inner === 402) {
    return new BackupError(
      "supabase_restricted",
      "Supabase is restricting this project — it is over its plan's limits or has an unpaid bill. Open the Supabase dashboard to see why.",
    );
  }
  if (res.status === 503 && /paus|inactive|restor/i.test(text)) {
    return new BackupError("supabase_paused", "This Supabase project is paused or still starting up. Open the Supabase dashboard to resume it.");
  }
  if (res.status === 429) {
    return new BackupError("supabase_unreachable", "Supabase is limiting requests from this computer right now. Try again in a minute.");
  }
  if (res.status >= 500) {
    return new BackupError("supabase_unreachable", `Supabase answered with a server error (${res.status}). Try again in a moment.`);
  }
  return null;
}

/* ───────────────────────────── auth ───────────────────────────── */

type Creds = Pick<SupabaseConfig, "url" | "anonKey" | "email" | "password">;

function requireCreds(cfg: Creds): { url: string; anonKey: string; email: string; password: string } {
  if (!cfg.url || !cfg.anonKey) {
    throw new BackupError("supabase_not_configured", "Connect a Supabase project first (Settings → Team & sync).");
  }
  if (!cfg.email || !cfg.password) {
    throw new BackupError("supabase_signed_out", "Sign in with the e-mail and password of your Supabase user.");
  }
  return { url: cfg.url, anonKey: cfg.anonKey, email: cfg.email, password: cfg.password };
}

function sessionFrom(fp: string, res: SbResponse, fallbackEmail: string): SupabaseSession {
  const j = parseJson(res.body);
  const access = typeof j?.access_token === "string" ? j.access_token : "";
  const refresh = typeof j?.refresh_token === "string" ? j.refresh_token : "";
  const user = (j?.user ?? {}) as { id?: unknown; email?: unknown };
  if (!access || typeof user.id !== "string") {
    throw new BackupError("supabase_signed_out", "Supabase answered the sign-in without a session. Check the project URL.");
  }
  const expiresIn = Number(j?.expires_in);
  const expiresAtS = Number(j?.expires_at);
  const expiresAt = Number.isFinite(expiresAtS) && expiresAtS > 0
    ? expiresAtS * 1000
    : Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000;
  return {
    fp,
    accessToken: access,
    refreshToken: refresh,
    expiresAt,
    user: { id: user.id, email: typeof user.email === "string" ? user.email : fallbackEmail },
  };
}

function authError(res: SbResponse): BackupError {
  const generic = projectError(res);
  if (generic) return generic;
  const j = parseJson(res.body);
  const code = String(j?.error_code ?? j?.error ?? "");
  const text = errorText(j, res.body);
  if (code === "email_not_confirmed" || /email not confirmed/i.test(text)) {
    return new BackupError(
      "supabase_signed_out",
      "This Supabase user has not confirmed their e-mail. In Supabase → Authentication → Users, confirm the user (or create it with Auto Confirm User ticked).",
    );
  }
  if (res.status === 401 && /api key|apikey|no api key/i.test(text)) {
    return new BackupError(
      "supabase_signed_out",
      "Supabase did not accept the anon key. Copy the anon (public) key again from Project Settings → API.",
    );
  }
  if (res.status === 404) {
    return new BackupError("supabase_not_configured", "No Supabase project answered at that URL. Check the project URL.");
  }
  if (/refresh.?token/i.test(code + " " + text)) {
    return new BackupError("supabase_signed_out", "The saved Supabase session expired. Signing in again is needed.");
  }
  if (code === "invalid_credentials" || code === "invalid_grant" || res.status === 400 || res.status === 401) {
    return new BackupError("supabase_signed_out", "Supabase did not accept that e-mail and password.");
  }
  return new BackupError("supabase_signed_out", `Supabase refused the sign-in (${res.status}${text ? `: ${text}` : ""}).`);
}

/** Password sign-in. Does not touch the cached session — callers decide whether to keep it. */
export async function passwordSignIn(cfg: Creds): Promise<SupabaseSession> {
  const c = requireCreds(cfg);
  const res = await sbFetch(`${c.url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: c.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email: c.email, password: c.password }),
  });
  if (res.status !== 200) throw authError(res);
  return sessionFrom(credentialsFingerprint(cfg), res, c.email);
}

async function refreshSession(cfg: Creds, refreshToken: string): Promise<SupabaseSession> {
  const c = requireCreds(cfg);
  const res = await sbFetch(`${c.url}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: c.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  if (res.status !== 200) throw authError(res);
  return sessionFrom(credentialsFingerprint(cfg), res, c.email);
}

/** Keep a session obtained elsewhere (the config save's test sign-in) so it is not repeated. */
export function adoptSession(session: SupabaseSession): void {
  state().session = session;
}

/**
 * A valid session for `cfg`: the cached one, a refreshed one, or a fresh password sign-in.
 * `force` skips the cached access token (the server just rejected it). Concurrent callers share
 * one request, so a page load that fires three calls signs in once.
 */
export async function getSession(cfg: Creds, opts: { force?: boolean } = {}): Promise<SupabaseSession> {
  requireCreds(cfg);
  const fp = credentialsFingerprint(cfg);
  const st = state();
  if (st.session && st.session.fp !== fp) st.session = null;
  const current = st.session;
  if (!opts.force && current && current.expiresAt - Date.now() > REFRESH_MARGIN_MS) return current;

  const inflight = st.pending.get(fp);
  if (inflight) return inflight;
  const run = (async () => {
    if (current?.refreshToken) {
      try {
        return await refreshSession(cfg, current.refreshToken);
      } catch (err) {
        // Only a rejected refresh token falls through to the password; a paused or unreachable
        // project would fail the same way again.
        if (!(err instanceof BackupError) || err.code !== "supabase_signed_out") throw err;
      }
    }
    return passwordSignIn(cfg);
  })();
  st.pending.set(fp, run);
  try {
    const session = await run;
    st.session = session;
    return session;
  } catch (err) {
    if (st.session?.fp === fp) st.session = null;
    throw err;
  } finally {
    st.pending.delete(fp);
  }
}

function jwtRejected(res: SbResponse): boolean {
  if (res.status === 401) return true;
  if (res.status !== 400 && res.status !== 403) return false;
  return /jwt expired|invalid ?jwt|jwt.{0,20}(malformed|invalid)|exp.{0,10}claim|invalid.{0,10}(token|signature)/i.test(
    res.body.toString("utf8").slice(0, 500),
  );
}

/** A request as the signed-in user. Retries once with a renewed session when the token is refused. */
export async function userRequest(cfg: SupabaseConfig, path: string, init: SbRequestInit): Promise<SbResponse> {
  let session = await getSession(cfg);
  for (let attempt = 0; ; attempt++) {
    const res = await sbFetch(`${cfg.url}${path}`, {
      ...init,
      headers: { apikey: cfg.anonKey as string, Authorization: `Bearer ${session.accessToken}`, ...init.headers },
    });
    if (attempt === 0 && jwtRejected(res)) {
      session = await getSession(cfg, { force: true });
      continue;
    }
    return res;
  }
}

/* ───────────────────────────── PostgREST rpc ───────────────────────────── */

/** Errors the setup functions raise on purpose (their message is the code). */
const RPC_ERRORS: Record<string, BackupError> = {
  ranknest_not_member: new BackupError(
    "forbidden",
    "Your Supabase user is not on this RanknestAI team yet. Ask your team admin to add you under Team & sync → Members.",
  ),
  ranknest_not_admin: new BackupError("forbidden", "Only a team admin can do that."),
  ranknest_no_user: new BackupError(
    "not_found",
    "There is no Supabase user with that e-mail. Create the user first in Supabase → Authentication → Users (tick Auto Confirm User), then add them here.",
  ),
  ranknest_last_admin: new BackupError("forbidden", "A team needs at least one admin. Make someone else an admin first."),
  ranknest_bad_role: new BackupError("internal", "The role must be admin or member."),
};

export function rpcError(res: SbResponse, fn: string): BackupError {
  const generic = projectError(res);
  if (generic) return generic;
  const j = parseJson(res.body);
  const code = String(j?.code ?? "");
  const message = String(j?.message ?? "");
  const known = /^ranknest_[a-z_]+/.exec(message)?.[0];
  if (known && RPC_ERRORS[known]) {
    const e = RPC_ERRORS[known];
    return new BackupError(e.code, e.message);
  }
  if (code === "PGRST202" || code === "42883" || (res.status === 404 && /function/i.test(message))) {
    return new BackupError("supabase_needs_setup", "This Supabase project has not been set up for RanknestAI yet. Run the one-time setup.");
  }
  if (code === "42501") {
    return new BackupError("supabase_needs_setup", "The RanknestAI setup on this project is incomplete (permission denied). Run the setup again.");
  }
  if (res.status === 401 || res.status === 403) {
    return new BackupError("supabase_signed_out", "Supabase no longer accepts this session. Sign in again.");
  }
  const text = errorText(j, res.body);
  return new BackupError("internal", `Supabase could not run ${fn} (${res.status}${text ? `: ${text}` : ""}).`);
}

export async function rpc<T>(cfg: SupabaseConfig, fn: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  const res = await userRequest(cfg, `/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(args),
    signal,
  });
  if (res.status < 200 || res.status >= 300) throw rpcError(res, fn);
  if (!res.body.length) return null as T;
  try {
    return JSON.parse(res.body.toString("utf8")) as T;
  } catch {
    throw new BackupError("internal", `Supabase answered ${fn} with something that is not JSON.`);
  }
}

/* ───────────────────────────── Storage ───────────────────────────── */

export interface StorageEntry {
  name: string;
  /** null for a folder. */
  id: string | null;
  size: number;
  updatedAt: string | null;
}

const objectPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export function storageError(res: SbResponse): BackupError {
  const generic = projectError(res);
  if (generic) return generic;
  const j = parseJson(res.body);
  const text = errorText(j, res.body);
  const inner = Number(j?.statusCode) || res.status;
  if (/bucket not found/i.test(text)) {
    return new BackupError("supabase_needs_setup", "The RanknestAI storage bucket is missing from this project. Run the setup again.");
  }
  if (inner === 413 || res.status === 413 || /maximum allowed size|payload too large|entity too large/i.test(text)) {
    return new BackupError(
      "supabase_quota",
      "Supabase refused the file as too large. Check Storage → Settings → Global file size limit in the Supabase dashboard.",
    );
  }
  if (/quota|exceed/i.test(text)) {
    return new BackupError("supabase_quota", "Your Supabase project is out of storage for its plan. Free space or upgrade the plan.");
  }
  if (inner === 404 || /object not found|not_found/i.test(text)) {
    return new BackupError("not_found", "That file is not in Supabase any more.");
  }
  if (inner === 401 || /\bjwt\b|invalidjwt|invalid signature/i.test(text)) {
    return new BackupError("supabase_signed_out", "Supabase no longer accepts this session. Sign in again.");
  }
  if (/row-level security|violates|unauthorized|not allowed/i.test(text) || inner === 403) {
    return new BackupError(
      "forbidden",
      "Supabase refused access to the RanknestAI bucket. Ask your team admin to add you, or run the setup again.",
    );
  }
  return new BackupError("internal", `Supabase Storage answered ${res.status}${text ? `: ${text}` : ""}.`);
}

export async function storageUpload(
  cfg: SupabaseConfig,
  bucket: string,
  path: string,
  body: Buffer,
  opts: { contentType?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const res = await userRequest(cfg, `/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath(path)}`, {
    method: "POST",
    headers: {
      "Content-Type": opts.contentType ?? "application/octet-stream",
      "x-upsert": "true",
      "cache-control": "no-cache",
    },
    body,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  });
  if (res.status < 200 || res.status >= 300) throw storageError(res);
}

/** The object's bytes, or null when it does not exist. */
export async function storageDownload(
  cfg: SupabaseConfig,
  bucket: string,
  path: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Buffer | null> {
  const res = await userRequest(cfg, `/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${objectPath(path)}`, {
    method: "GET",
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  });
  if (res.status >= 200 && res.status < 300) return res.body;
  const err = storageError(res);
  if (err.code === "not_found") return null;
  throw err;
}

/** Direct children of `prefix` (a folder path without trailing slash), every page. */
export async function storageList(
  cfg: SupabaseConfig,
  bucket: string,
  prefix: string,
  opts: { signal?: AbortSignal } = {},
): Promise<StorageEntry[]> {
  const out: StorageEntry[] = [];
  const limit = 1000;
  for (let offset = 0; offset < 100_000; offset += limit) {
    const res = await userRequest(cfg, `/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix, limit, offset, sortBy: { column: "name", order: "asc" } }),
      signal: opts.signal,
    });
    if (res.status < 200 || res.status >= 300) throw storageError(res);
    let rows: unknown;
    try {
      rows = JSON.parse(res.body.toString("utf8"));
    } catch {
      rows = null;
    }
    if (!Array.isArray(rows)) throw new BackupError("internal", "Supabase Storage answered the listing with something unexpected.");
    for (const r of rows as { name?: unknown; id?: unknown; metadata?: { size?: unknown } | null; updated_at?: unknown }[]) {
      if (typeof r?.name !== "string" || !r.name || r.name === ".emptyFolderPlaceholder") continue;
      out.push({
        name: r.name,
        id: typeof r.id === "string" ? r.id : null,
        size: Number(r.metadata?.size) || 0,
        updatedAt: typeof r.updated_at === "string" ? r.updated_at : null,
      });
    }
    if (rows.length < limit) break;
  }
  return out;
}

export async function storageRemove(cfg: SupabaseConfig, bucket: string, paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += 1000) {
    const res = await userRequest(cfg, `/storage/v1/object/${encodeURIComponent(bucket)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: paths.slice(i, i + 1000) }),
    });
    if (res.status < 200 || res.status >= 300) throw storageError(res);
  }
}

/* ───────────────────────────── Management API ───────────────────────────── */

/**
 * api.supabase.com, or a loopback mock for tests. The override is honoured only for plain
 * http on 127.0.0.1/localhost, so an environment variable can never send the access token to
 * another host.
 */
function managementBase(): string {
  const override = process.env.SEOFY_SUPABASE_API_URL;
  if (override) {
    try {
      const u = new URL(override);
      if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return u.origin;
    } catch {
      /* ignore a malformed override */
    }
  }
  return "https://api.supabase.com";
}

/** Statuses that mean the project is not serving anything until someone resumes it. */
export const PAUSED_PROJECT_STATUSES = new Set(["INACTIVE", "PAUSING", "PAUSE_FAILED", "PAUSED"]);

/**
 * The project's status from the Management API ("ACTIVE_HEALTHY", "INACTIVE", …) when an access
 * token is saved. Never throws: without an answer the project's own endpoints decide.
 */
export async function managementProjectStatus(cfg: SupabaseConfig): Promise<{ status?: string; message?: string }> {
  if (!cfg.accessToken || !cfg.projectRef) return {};
  try {
    const res = await sbFetch(`${managementBase()}/v1/projects/${encodeURIComponent(cfg.projectRef)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${cfg.accessToken}`, Accept: "application/json" },
    });
    if (res.status === 200) {
      const status = parseJson(res.body)?.status;
      return typeof status === "string" ? { status } : {};
    }
    if (res.status === 401 || res.status === 403) {
      return { message: "Supabase did not accept the access token. Create a new one under Account → Access Tokens." };
    }
    if (res.status === 404) return { message: "The access token cannot see this project." };
    return {};
  } catch {
    return {};
  }
}
