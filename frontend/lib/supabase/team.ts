/**
 * The team side of a Supabase project: who is on it, and the settings file an admin
 * publishes for everyone.
 *
 * Membership lives in `public.ranknest_members`, which nobody can read or write directly; every
 * call here goes through the setup's SECURITY DEFINER functions (lib/supabase/setup.ts), so the
 * server-side checks (admin only, never remove the last admin) hold whichever client calls them.
 *
 * Team settings: `team/settings.rnsettings` (a SettingsEnvelope, secret sections encrypted with
 * the passphrase the admin shares out of band) and `team/settings.json` (TeamSettingsMeta, read
 * without downloading the file). Publishing keeps the previous file as
 * `team/settings.prev.rnsettings`, so one bad publish can be undone by hand from the dashboard.
 *
 * Server-only.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { BackupError } from "@/lib/backup/jobs";
import {
  SETTINGS_FORMAT,
  SUPABASE_BUCKET,
  type SettingsEnvelope,
  type SettingsSummarySection,
  type SupabaseMember,
  type TeamSettingsMeta,
} from "@/lib/backup/types";
import { invalidateTeamStatus } from "./cache";
import { getSession, rpc, storageDownload, storageUpload } from "./client";
import { readSupabaseConfig, type SupabaseConfig } from "./config";
import { isTeamProbe, isUsageProbe, type TeamProbe, type UsageProbe } from "./usage";

export const TEAM_SETTINGS_FILE = "team/settings.rnsettings";
export const TEAM_SETTINGS_PREV = "team/settings.prev.rnsettings";
export const TEAM_SETTINGS_META = "team/settings.json";

/** The saved configuration, or BackupError("supabase_not_configured"). */
export async function configuredSupabase(): Promise<SupabaseConfig> {
  const cfg = await readSupabaseConfig();
  if (!cfg.url || !cfg.anonKey) {
    throw new BackupError("supabase_not_configured", "Connect a Supabase project first (Settings → Team & sync).");
  }
  return cfg;
}

const damaged = () =>
  new BackupError("supabase_needs_setup", "The RanknestAI setup on this project looks damaged. Run the setup again.");

/**
 * One round trip that says whether the setup ran, the bucket exists, and who the caller is.
 * `ranknest_whoami()` never touches storage.objects, so it stays fast however many files the
 * project holds. A project set up before it existed (setup version 1) answers through
 * `ranknest_usage()` instead; its version then asks the status page for a re-run.
 */
export async function probeTeam(cfg: SupabaseConfig, signal?: AbortSignal): Promise<TeamProbe> {
  let probe: unknown;
  try {
    probe = await rpc<unknown>(cfg, "ranknest_whoami", {}, signal);
  } catch (err) {
    if (!(err instanceof BackupError) || err.code !== "supabase_needs_setup") throw err;
    probe = await rpc<unknown>(cfg, "ranknest_usage", {}, signal);
  }
  if (!isTeamProbe(probe)) throw damaged();
  return { version: Number(probe.version) || 0, member: probe.member, admin: probe.admin === true, bucket: probe.bucket };
}

/** The usage meters' numbers (members only). Slow on a project with millions of files — status page only. */
export async function fetchUsage(cfg: SupabaseConfig, signal?: AbortSignal): Promise<UsageProbe> {
  const usage = await rpc<unknown>(cfg, "ranknest_usage", {}, signal);
  if (!isUsageProbe(usage)) throw damaged();
  return usage;
}

export async function requireTeamRole(cfg: SupabaseConfig, role: "member" | "admin", signal?: AbortSignal): Promise<TeamProbe> {
  const probe = await probeTeam(cfg, signal);
  if (!probe.bucket) {
    throw new BackupError("supabase_needs_setup", "The RanknestAI storage bucket is missing from this project. Run the setup again.");
  }
  if (!probe.member) {
    throw new BackupError(
      "forbidden",
      "Your Supabase user is not on this RanknestAI team yet. Ask your team admin to add you under Team & sync → Members.",
    );
  }
  if (role === "admin" && !probe.admin) throw new BackupError("forbidden", "Only a team admin can do that.");
  return probe;
}

/* ───────────────────────────── members ───────────────────────────── */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUserId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export async function listMembers(): Promise<SupabaseMember[]> {
  const cfg = await configuredSupabase();
  const rows = await rpc<unknown>(cfg, "ranknest_list_members");
  if (!Array.isArray(rows)) throw new BackupError("internal", "Supabase answered the member list with something unexpected.");
  const out: SupabaseMember[] = [];
  for (const r of rows as { user_id?: unknown; email?: unknown; role?: unknown; added_at?: unknown }[]) {
    if (!isUserId(r?.user_id)) continue;
    out.push({
      userId: r.user_id,
      email: typeof r.email === "string" ? r.email : "",
      role: r.role === "admin" ? "admin" : "member",
      addedAt: typeof r.added_at === "string" ? r.added_at : "",
    });
  }
  return out;
}

/**
 * Add (or change the role of) a teammate. The Supabase user must exist first — the admin creates
 * it in the Supabase dashboard; RanknestAI never creates accounts.
 */
export async function addMember(email: string, role: "admin" | "member"): Promise<SupabaseMember[]> {
  const cfg = await configuredSupabase();
  await rpc(cfg, "ranknest_add_member", { member_email: email.trim(), member_role: role });
  invalidateTeamStatus();
  return listMembers();
}

export async function removeMember(userId: string): Promise<SupabaseMember[]> {
  if (!isUserId(userId)) throw new BackupError("not_found", "That member id is not valid.");
  const cfg = await configuredSupabase();
  await rpc(cfg, "ranknest_remove_member", { member_id: userId.toLowerCase() });
  invalidateTeamStatus();
  return listMembers();
}

/* ───────────────────────────── team settings ───────────────────────────── */

function isSummary(v: unknown): v is SettingsSummarySection[] {
  return Array.isArray(v) && v.every((s) => s && typeof s === "object" && typeof (s as SettingsSummarySection).id === "string");
}

function parseEnvelope(buf: Buffer): SettingsEnvelope {
  let env: SettingsEnvelope | null = null;
  try {
    env = JSON.parse(buf.toString("utf8")) as SettingsEnvelope;
  } catch {
    env = null;
  }
  if (!env || env.format !== SETTINGS_FORMAT || typeof env.payload !== "string" || !isSummary(env.summary)) {
    throw new BackupError("corrupt", "The team settings file in Supabase is damaged. Ask your team admin to publish it again.");
  }
  return env;
}

function parseMeta(buf: Buffer | null): TeamSettingsMeta | null {
  if (!buf) return null;
  try {
    const m = JSON.parse(buf.toString("utf8")) as TeamSettingsMeta;
    if (typeof m?.publishedAt === "string" && typeof m.publishedBy === "string" && isSummary(m.summary) && Number.isFinite(m.bytes)) {
      return {
        publishedAt: m.publishedAt,
        publishedBy: m.publishedBy,
        ...(typeof m.label === "string" && m.label ? { label: m.label } : {}),
        summary: m.summary,
        bytes: m.bytes,
      };
    }
  } catch {
    /* fall through */
  }
  return null;
}

function metaFromEnvelope(env: SettingsEnvelope, bytes: number): TeamSettingsMeta {
  return {
    publishedAt: env.createdAt,
    publishedBy: "",
    ...(env.label ? { label: env.label } : {}),
    summary: env.summary,
    bytes,
  };
}

/** Admin only. Uploads the envelope for the whole team and returns what teammates will see. */
export async function publishTeamSettings(envelope: SettingsEnvelope): Promise<TeamSettingsMeta> {
  if (!envelope || envelope.format !== SETTINGS_FORMAT || typeof envelope.payload !== "string") {
    throw new BackupError("internal", "That is not a RanknestAI settings file.");
  }
  const cfg = await configuredSupabase();
  await requireTeamRole(cfg, "admin");
  const session = await getSession(cfg);
  const body = Buffer.from(JSON.stringify(envelope), "utf8");
  const json = { contentType: "application/json" };

  const previous = await storageDownload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_FILE);
  if (previous) await storageUpload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_PREV, previous, json);
  await storageUpload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_FILE, body, json);
  const meta: TeamSettingsMeta = {
    publishedAt: new Date().toISOString(),
    publishedBy: session.user.email,
    ...(envelope.label ? { label: envelope.label } : {}),
    summary: envelope.summary,
    bytes: body.length,
  };
  // Written after the file: a failure here leaves the new file with the old description, which
  // teamSettingsMeta() still answers; the reverse would describe a file that is not there.
  await storageUpload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_META, Buffer.from(JSON.stringify(meta), "utf8"), json);
  invalidateTeamStatus();
  return meta;
}

/**
 * Members. Writes the published envelope to `toPath` (for the settings import flow) and returns
 * its description. BackupError "not_found" when nothing was published yet.
 */
export async function downloadTeamSettings(toPath: string): Promise<TeamSettingsMeta> {
  const cfg = await configuredSupabase();
  await requireTeamRole(cfg, "member");
  const buf = await storageDownload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_FILE);
  if (!buf) throw new BackupError("not_found", "Your team admin has not published team settings yet.");
  const env = parseEnvelope(buf);
  const meta = parseMeta(await storageDownload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_META).catch(() => null));

  await fs.mkdir(path.dirname(toPath), { recursive: true });
  const tmp = `${toPath}.tmp`;
  try {
    await fs.writeFile(tmp, buf);
    await fs.rename(tmp, toPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    if ((err as NodeJS.ErrnoException)?.code === "ENOSPC") throw new BackupError("disk_full", "There is not enough free disk space.");
    throw err;
  }
  return meta ? { ...meta, bytes: buf.length } : metaFromEnvelope(env, buf.length);
}

/** What the admin last published, or null. Members only. */
export async function teamSettingsMeta(): Promise<TeamSettingsMeta | null> {
  const cfg = await configuredSupabase();
  await requireTeamRole(cfg, "member");
  const meta = parseMeta(await storageDownload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_META));
  if (meta) return meta;
  const buf = await storageDownload(cfg, SUPABASE_BUCKET, TEAM_SETTINGS_FILE);
  return buf ? metaFromEnvelope(parseEnvelope(buf), buf.length) : null;
}
