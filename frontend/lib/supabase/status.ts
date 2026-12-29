/**
 * GET /api/team: where the user's Supabase connection stands, as one named state.
 *
 *   not_configured  no project URL or anon key yet
 *   signed_out      no e-mail/password saved, or Supabase rejects them (or the anon key)
 *   needs_setup     the setup functions or the bucket are missing, the setup is out of date,
 *                   or this user is not on the team yet (user.role === null tells that case apart)
 *   paused          the access token says INACTIVE, or the project answers 540 / refuses
 *   unreachable     DNS, timeouts, 5xx — nothing that says the project itself is the problem
 *   restricted      HTTP 402: over the plan's quota or unpaid
 *   ready           signed in, set up, on the team — usage included
 *   error           anything else, with the message
 *
 * The answer is cached for 60 s (lib/supabase/cache.ts) and every write path drops the cache.
 * The optional access token only reads the project's status from the Management API; the
 * project's own endpoints decide everything else.
 *
 * Server-only.
 */

import { BackupError } from "@/lib/backup/jobs";
import { SUPABASE_PLAN_LIMITS, formatBytes, type SupabasePlan, type SupabaseState, type SupabaseStatus } from "@/lib/backup/types";
import { latestBackupAreas } from "./backups";
import { STATUS_TTL_MS, invalidateTeamStatus, statusCache } from "./cache";
import {
  ConnectionRefused,
  PAUSED_PROJECT_STATUSES,
  adoptSession,
  clearSession,
  getSession,
  managementProjectStatus,
  passwordSignIn,
} from "./client";
import {
  SUPABASE_ENV,
  checkAnonKey,
  checkEmail,
  credentialsFingerprint,
  dashboardUrl,
  isPlan,
  normalizeProjectUrl,
  projectRefFor,
  publicConfig,
  readSupabaseConfig,
  removeSupabaseEnv,
  statusFingerprint,
  writeSupabaseEnv,
  type SupabaseConfig,
} from "./config";
import { SETUP_VERSION } from "./setup";
import { fetchUsage, probeTeam } from "./team";
import { buildUsage } from "./usage";

export function stateForError(err: unknown): SupabaseState {
  if (!(err instanceof BackupError)) return "error";
  switch (err.code) {
    case "supabase_not_configured":
      return "not_configured";
    case "supabase_signed_out":
      return "signed_out";
    case "supabase_needs_setup":
      return "needs_setup";
    case "supabase_paused":
      return "paused";
    case "supabase_unreachable":
      return "unreachable";
    case "supabase_restricted":
    case "supabase_quota":
      return "restricted";
    default:
      return "error";
  }
}

async function computeStatus(cfg: SupabaseConfig): Promise<SupabaseStatus> {
  const base: SupabaseStatus = {
    state: "not_configured",
    config: publicConfig(cfg),
    ...(dashboardUrl(cfg) ? { dashboardUrl: dashboardUrl(cfg) } : {}),
  };
  if (!cfg.url || !cfg.anonKey) {
    return { ...base, message: "Connect your own Supabase project to keep backups there and share settings with your team." };
  }

  // The access token (if any) and the sign-in run side by side: a paused project would make the
  // sign-in wait for its timeout, and the token already knows.
  const [pat, signIn] = await Promise.all([
    managementProjectStatus(cfg),
    cfg.email && cfg.password
      ? getSession(cfg).then(
          (session) => ({ session, err: null as unknown }),
          (err: unknown) => ({ session: null, err }),
        )
      : Promise.resolve(null),
  ]);
  const withPat: SupabaseStatus = { ...base, ...(pat.status ? { projectStatus: pat.status } : {}) };

  if (pat.status && PAUSED_PROJECT_STATUSES.has(pat.status)) {
    return {
      ...withPat,
      state: "paused",
      message: "This Supabase project is paused. Open the Supabase dashboard and press Resume project — backups there are unavailable until then.",
    };
  }
  if (pat.status === "REMOVED") {
    return { ...withPat, state: "error", message: "Supabase says this project was deleted." };
  }
  if (!signIn) {
    return { ...withPat, state: "signed_out", message: "Sign in with the e-mail and password of the Supabase user your team admin created for you." };
  }
  if (!signIn.session) return fromError(withPat, signIn.err, pat.status);
  const session = signIn.session;
  const user = { id: session.user.id, email: session.user.email };

  let probe;
  try {
    probe = await probeTeam(cfg);
  } catch (err) {
    const status = fromError({ ...withPat, user: { ...user, role: null } }, err, pat.status);
    return status;
  }
  if (!probe.bucket) {
    return {
      ...withPat,
      state: "needs_setup",
      user: { ...user, role: null },
      message: "The RanknestAI storage bucket is missing from this project. Run the setup again.",
    };
  }
  if (!probe.member) {
    return {
      ...withPat,
      state: "needs_setup",
      user: { ...user, role: null },
      message:
        `You are signed in as ${user.email}, but you are not on this project's RanknestAI team yet. Ask your team ` +
        "admin to add you under Team & sync → Members. A project owner can also run the setup, which makes them an admin.",
    };
  }
  const role = probe.admin ? "admin" : "member";
  if (!(Number(probe.version) >= SETUP_VERSION)) {
    return {
      ...withPat,
      state: "needs_setup",
      user: { ...user, role },
      message: "This project has an older RanknestAI setup. Run the setup again — members and backups are kept.",
    };
  }

  // The connection is ready from here on. The usage numbers come from a scan of every file in
  // the project, which can time out on a big shared one; that hides the meters ("usage
  // unavailable") and never turns a working connection into "unreachable".
  const [counted, areas] = await Promise.all([
    fetchUsage(cfg).then(
      (u) => ({ usage: u, err: null as unknown }),
      (err: unknown) => ({ usage: null, err }),
    ),
    latestBackupAreas(cfg).catch(() => undefined),
  ]);
  const ready: SupabaseStatus = { ...withPat, state: "ready", user: { ...user, role } };
  if (!counted.usage?.member) {
    const why = counted.err instanceof Error ? ` (${counted.err.message.replace(/\.$/, "")})` : "";
    console.error("[team] usage unavailable:", counted.err instanceof BackupError ? counted.err.code : "unexpected answer");
    return { ...ready, message: `Usage unavailable right now${why}. Backups and team settings still work.` };
  }
  const usage = buildUsage(counted.usage, cfg.plan, areas);
  return {
    ...ready,
    usage,
    ...(usageMessage(usage.dbBytes, usage.dbNearLimit, cfg.plan) ?? (pat.message ? { message: pat.message } : {})),
  };
}

function usageMessage(dbBytes: number, near: boolean, plan: SupabasePlan): { message: string } | null {
  const limit = SUPABASE_PLAN_LIMITS[plan].dbBytes;
  if (!near || !limit) return null;
  const pct = Math.min(100, Math.round((dbBytes / limit) * 100));
  return {
    message:
      `The project's database is at ${pct}% of the ${SUPABASE_PLAN_LIMITS[plan].label} plan's ${formatBytes(limit)}. ` +
      "At 100% Supabase makes it read-only — free space in the Supabase dashboard or upgrade the plan.",
  };
}

function fromError(base: SupabaseStatus, err: unknown, patStatus?: string): SupabaseStatus {
  let state = stateForError(err);
  let message = err instanceof Error ? err.message : String(err);
  // "Refused" looks like a pause, but the access token just said the project is up.
  if (err instanceof ConnectionRefused && patStatus?.startsWith("ACTIVE")) {
    state = "unreachable";
    message = message.replace(/ The project may be paused.*$/, " Try again in a moment.");
  }
  if (state === "error") console.error("[team] status check failed:", message);
  return { ...base, state, message };
}

/** The current status: cached for 60 s unless `refresh`. Never throws. */
export async function getTeamStatus(opts: { refresh?: boolean } = {}): Promise<SupabaseStatus> {
  const cfg = await readSupabaseConfig();
  const key = statusFingerprint(cfg);
  const cache = statusCache();
  if (!opts.refresh && cache.entry && cache.entry.key === key && Date.now() - cache.entry.at < STATUS_TTL_MS) {
    return cache.entry.value;
  }
  const inflight = cache.pending.get(key);
  if (inflight) return inflight;

  const generation = cache.generation;
  const run = computeStatus(cfg).catch(
    (err: unknown): SupabaseStatus => fromError({ state: "error", config: publicConfig(cfg) }, err),
  );
  cache.pending.set(key, run);
  try {
    const value = await run;
    if (cache.generation === generation) cache.entry = { key, at: Date.now(), value };
    return value;
  } finally {
    if (cache.pending.get(key) === run) cache.pending.delete(key);
  }
}

/* ───────────────────────────── saving the connection ───────────────────────────── */

export interface SupabaseConfigPatch {
  url?: unknown;
  anonKey?: unknown;
  email?: unknown;
  password?: unknown;
  /** A string saves it; null removes it; omitted or "" leaves it as is. */
  accessToken?: unknown;
  plan?: unknown;
}

const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * PUT /api/team/config. Blank or missing fields keep what is saved (the form sends masked
 * fields empty). Whenever the URL, key, e-mail or password changes and all four are known, the
 * sign-in is tried first and nothing is written unless Supabase accepts it.
 */
export async function saveSupabaseConfig(patch: SupabaseConfigPatch): Promise<SupabaseStatus> {
  const current = await readSupabaseConfig();
  const next: SupabaseConfig = { ...current };
  const writes: Partial<Record<keyof typeof SUPABASE_ENV, string>> = {};
  const removes: (keyof typeof SUPABASE_ENV)[] = [];
  const invalid = (msg: string) => new BackupError("supabase_not_configured", msg);

  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined || value === null || typeof value === "string") continue;
    throw invalid(`The ${field} must be text.`);
  }
  if (filled(patch.url)) next.url = writes.url = normalizeProjectUrl(patch.url);
  if (filled(patch.anonKey)) next.anonKey = writes.anonKey = checkAnonKey(patch.anonKey);
  if (filled(patch.email)) next.email = writes.email = checkEmail(patch.email);
  if (typeof patch.password === "string" && patch.password !== "") {
    if (patch.password.length > 1024) throw new BackupError("supabase_signed_out", "That password is too long.");
    next.password = writes.password = patch.password;
  }
  if (patch.accessToken === null) {
    next.accessToken = null;
    removes.push("accessToken");
  } else if (filled(patch.accessToken)) {
    const token = patch.accessToken.trim();
    if (/\s/.test(token) || token.length > 512) throw invalid("That access token does not look right. Copy it again from Account → Access Tokens.");
    next.accessToken = writes.accessToken = token;
  }
  if (patch.plan !== undefined && patch.plan !== null && patch.plan !== "") {
    if (!isPlan(patch.plan)) throw invalid("Pick Free, Pro, Team or Enterprise.");
    next.plan = patch.plan;
    writes.plan = patch.plan;
  }
  next.projectRef = next.url ? projectRefFor(next.url, next.anonKey) : null;

  // The saved login belongs to the project it was made for (config.ts SIGN_IN_FIELDS). A new
  // project URL never inherits it — otherwise changing only the URL would send the saved password
  // to whatever host it names. The e-mail and password come with the URL (the connect form always
  // sends both), and the old project's access token goes unless a new one comes too.
  const moved = next.url !== current.url;
  if (moved) {
    if (!writes.email || !writes.password) {
      throw new BackupError(
        "supabase_signed_out",
        "That is a different Supabase project, so enter the e-mail and password of your login for it as well.",
      );
    }
    if (!writes.accessToken && next.accessToken) {
      next.accessToken = null;
      if (!removes.includes("accessToken")) removes.push("accessToken");
    }
  }

  if (writes.password && (!next.url || !next.anonKey || !next.email)) {
    throw invalid("Add the project URL, the anon key and your e-mail together with the password.");
  }
  if (credentialsFingerprint(next) !== credentialsFingerprint(current) && next.url && next.anonKey && next.email && next.password) {
    // Throws the named state (signed_out, paused, unreachable…) and nothing is saved.
    const session = await passwordSignIn(next);
    if (moved) clearSession();
    adoptSession(session);
  }

  await writeSupabaseEnv(writes);
  if (removes.length) await removeSupabaseEnv(removes);
  invalidateTeamStatus();
  return getTeamStatus({ refresh: true });
}

/** DELETE /api/team/config: forget the project on this computer. Nothing in Supabase changes. */
export async function disconnectSupabase(): Promise<void> {
  await removeSupabaseEnv(Object.keys(SUPABASE_ENV) as (keyof typeof SUPABASE_ENV)[]);
  clearSession();
  invalidateTeamStatus();
}
