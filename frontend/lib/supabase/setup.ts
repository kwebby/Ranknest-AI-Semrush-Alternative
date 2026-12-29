/**
 * The one-time setup that makes your own Supabase project ready for RanknestAI.
 *
 * It is plain SQL, idempotent (every statement creates-or-replaces or skips), and runs one of
 * two ways: the admin pastes it into the Supabase SQL editor, or pastes a Session pooler
 * connection string once and runSetup() executes it with the `pg` package. The connection
 * string is never stored, never logged, and every reference to it is dropped after the run.
 * No service_role key is ever needed.
 *
 * What it creates:
 *  - private bucket `ranknest-backups` (users/<uid>/<backupId>/… and team/…)
 *  - `public.ranknest_members` (user → admin | member). RLS on with NO policies, so members can
 *    neither read nor change it directly — only through the functions below.
 *  - SECURITY DEFINER functions with a fixed search_path: ranknest_is_member, ranknest_is_admin,
 *    ranknest_whoami (json: version, member, admin, bucket — cheap, every upload and team call
 *    checks it), ranknest_usage (json: the same plus the byte counts, which scan every row of
 *    storage.objects — only the status page's usage meters ask for it), ranknest_list_members,
 *    ranknest_add_member, ranknest_remove_member.
 *    Execute is granted to `authenticated` only, revoked from anon and PUBLIC. Add/remove are
 *    admin-only, serialised with a table lock, and never leave the team without an admin.
 *    Refusals raise a stable code as the message (ranknest_not_admin, …), which
 *    lib/supabase/client.ts turns into plain language.
 *  - storage.objects policies: members get full access to users/<their uid>/…, read access to
 *    team/…; admins may also write team/….
 *  - the signed-in user as an admin. Running the setup needs the database password or dashboard
 *    access, i.e. a project owner, so whoever runs it becoming an admin is safe — and it is how a
 *    locked-out owner gets back in.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import tls from "node:tls";
import type { ClientConfig } from "pg";
import { BackupError } from "@/lib/backup/jobs";
import { SUPABASE_BUCKET } from "@/lib/backup/types";
import { isLoopbackHost, type SupabaseConfig } from "./config";

/**
 * Bumped when the SQL changes; ranknest_whoami() reports it and the status asks for a re-run.
 * 2: ranknest_whoami(), so membership checks stop scanning storage.objects.
 */
export const SETUP_VERSION = 2;
export const SETUP_TIMEOUT_MS = 15_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function setupSql(admin: { id: string; email?: string }): string {
  if (!UUID_RE.test(admin.id)) throw new BackupError("internal", "The signed-in user id is not a UUID.");
  const uid = admin.id.toLowerCase();
  const bucket = SUPABASE_BUCKET;
  // Inside the policy expressions: only this bucket, only the right top-level folder.
  const inBucket = `bucket_id = '${bucket}'`;
  const own = `${inBucket}
    and (storage.foldername(name))[1] = 'users'
    and (storage.foldername(name))[2] = (select auth.uid()::text)
    and (select public.ranknest_is_member())`;
  const team = (fn: "ranknest_is_member" | "ranknest_is_admin") => `${inBucket}
    and (storage.foldername(name))[1] = 'team'
    and (select public.${fn}())`;
  const who = admin.email ? ` (${admin.email.replace(/[^\w.@+-]/g, "")})` : "";

  return `-- RanknestAI team setup, version ${SETUP_VERSION}.
-- Safe to run more than once: every statement replaces or skips what already exists.
-- Makes user ${uid}${who} a team admin.

begin;

-- 1. A private bucket: users/<user id>/<backup id>/… for backups, team/… for shared settings.
insert into storage.buckets (id, name, public)
values ('${bucket}', '${bucket}', false)
on conflict (id) do update set public = false;

-- 2. Who is on the team. Row level security with no policies: nobody reads or changes this
--    table directly, only through the functions below.
create table if not exists public.ranknest_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  added_at timestamptz not null default now()
);
alter table public.ranknest_members enable row level security;
revoke all on table public.ranknest_members from anon, authenticated;
comment on table public.ranknest_members is
  'RanknestAI team members (setup version ${SETUP_VERSION}). Managed from RanknestAI → Settings → Team & sync.';

-- 3. Functions. SECURITY DEFINER so they can read the table above; a fixed search_path so a
--    caller cannot swap in objects of their own.
create or replace function public.ranknest_is_member()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.ranknest_members m where m.user_id = auth.uid());
$$;

create or replace function public.ranknest_is_admin()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.ranknest_members m where m.user_id = auth.uid() and m.role = 'admin');
$$;

-- Who the caller is, without touching storage.objects: every backup upload and team settings
-- call checks this, so it has to stay fast on a project that also stores millions of files.
create or replace function public.ranknest_whoami()
returns json
language sql stable security definer
set search_path = public, pg_temp
as $$
  select json_build_object(
    'version', ${SETUP_VERSION},
    'member', exists (select 1 from public.ranknest_members m where m.user_id = auth.uid()),
    'admin', exists (select 1 from public.ranknest_members m where m.user_id = auth.uid() and m.role = 'admin'),
    'bucket', exists (select 1 from storage.buckets b where b.id = '${bucket}')
  );
$$;

-- The usage meters. Sums every object's size, so only the status page asks, and a slow answer
-- only hides the meters.
create or replace function public.ranknest_usage()
returns json
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  am_member boolean;
  am_admin boolean;
  has_bucket boolean;
begin
  select exists (select 1 from public.ranknest_members m where m.user_id = me),
         exists (select 1 from public.ranknest_members m where m.user_id = me and m.role = 'admin')
    into am_member, am_admin;
  select exists (select 1 from storage.buckets b where b.id = '${bucket}') into has_bucket;
  if not am_member then
    return json_build_object('version', ${SETUP_VERSION}, 'member', false, 'admin', false, 'bucket', has_bucket);
  end if;
  return (
    select json_build_object(
      'version', ${SETUP_VERSION},
      'member', true,
      'admin', am_admin,
      'bucket', has_bucket,
      'db_bytes', pg_database_size(current_database()),
      'storage_bytes', coalesce(sum(s.bytes), 0),
      'bucket_bytes', coalesce(sum(s.bytes) filter (where s.bucket_id = '${bucket}'), 0),
      'bucket_objects', count(*) filter (where s.bucket_id = '${bucket}'),
      'my_bytes', coalesce(sum(s.bytes) filter (
        where s.bucket_id = '${bucket}' and s.name like 'users/' || me::text || '/%'
      ), 0)
    )
    from (
      select o.bucket_id, o.name,
             case when o.metadata ->> 'size' ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint else 0 end as bytes
      from storage.objects o
    ) s
  );
end;
$$;

create or replace function public.ranknest_list_members()
returns table (user_id uuid, email text, role text, added_at timestamptz)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if not public.ranknest_is_member() then
    raise exception 'ranknest_not_member' using hint = 'Ask your RanknestAI team admin to add you.';
  end if;
  return query
    select m.user_id, u.email::text, m.role, m.added_at
    from public.ranknest_members m
    join auth.users u on u.id = m.user_id
    order by m.added_at, u.email;
end;
$$;

create or replace function public.ranknest_add_member(member_email text, member_role text default 'member')
returns json
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  target uuid;
  existing_role text;
begin
  if not public.ranknest_is_admin() then
    raise exception 'ranknest_not_admin' using hint = 'Only a team admin can add members.';
  end if;
  if member_role is null or member_role not in ('admin', 'member') then
    raise exception 'ranknest_bad_role' using hint = 'The role must be admin or member.';
  end if;
  -- One membership change at a time, so two admins demoting each other cannot leave none.
  lock table public.ranknest_members in share row exclusive mode;
  select u.id into target
    from auth.users u
    where lower(u.email) = lower(trim(member_email))
    order by u.created_at
    limit 1;
  if target is null then
    raise exception 'ranknest_no_user' using hint = 'Create the user first in Supabase → Authentication → Users.';
  end if;
  select m.role into existing_role from public.ranknest_members m where m.user_id = target;
  if existing_role = 'admin' and member_role = 'member'
     and (select count(*) from public.ranknest_members m where m.role = 'admin') <= 1 then
    raise exception 'ranknest_last_admin' using hint = 'Make someone else an admin first.';
  end if;
  insert into public.ranknest_members as m (user_id, role)
  values (target, member_role)
  on conflict (user_id) do update set role = excluded.role;
  return json_build_object('user_id', target, 'role', member_role);
end;
$$;

create or replace function public.ranknest_remove_member(member_id uuid)
returns boolean
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
begin
  if not public.ranknest_is_admin() then
    raise exception 'ranknest_not_admin' using hint = 'Only a team admin can remove members.';
  end if;
  lock table public.ranknest_members in share row exclusive mode;
  if exists (select 1 from public.ranknest_members m where m.user_id = member_id and m.role = 'admin')
     and (select count(*) from public.ranknest_members m where m.role = 'admin') <= 1 then
    raise exception 'ranknest_last_admin' using hint = 'Make someone else an admin first.';
  end if;
  delete from public.ranknest_members m where m.user_id = member_id;
  return found;
end;
$$;

-- 4. Only signed-in users may call them. Supabase grants new functions to anon by default.
revoke all on function public.ranknest_is_member() from public, anon;
revoke all on function public.ranknest_is_admin() from public, anon;
revoke all on function public.ranknest_whoami() from public, anon;
revoke all on function public.ranknest_usage() from public, anon;
revoke all on function public.ranknest_list_members() from public, anon;
revoke all on function public.ranknest_add_member(text, text) from public, anon;
revoke all on function public.ranknest_remove_member(uuid) from public, anon;
grant execute on function public.ranknest_is_member() to authenticated;
grant execute on function public.ranknest_is_admin() to authenticated;
grant execute on function public.ranknest_whoami() to authenticated;
grant execute on function public.ranknest_usage() to authenticated;
grant execute on function public.ranknest_list_members() to authenticated;
grant execute on function public.ranknest_add_member(text, text) to authenticated;
grant execute on function public.ranknest_remove_member(uuid) to authenticated;

-- 5. Storage rules for the bucket. Each member: their own users/<user id>/ folder.
--    Everyone on the team: read team/. Admins: write team/.
drop policy if exists "ranknest_own_backups" on storage.objects;
create policy "ranknest_own_backups" on storage.objects
  for all to authenticated
  using (${own})
  with check (${own});

drop policy if exists "ranknest_team_read" on storage.objects;
create policy "ranknest_team_read" on storage.objects
  for select to authenticated
  using (${team("ranknest_is_member")});

drop policy if exists "ranknest_team_insert" on storage.objects;
create policy "ranknest_team_insert" on storage.objects
  for insert to authenticated
  with check (${team("ranknest_is_admin")});

drop policy if exists "ranknest_team_update" on storage.objects;
create policy "ranknest_team_update" on storage.objects
  for update to authenticated
  using (${team("ranknest_is_admin")})
  with check (${team("ranknest_is_admin")});

drop policy if exists "ranknest_team_delete" on storage.objects;
create policy "ranknest_team_delete" on storage.objects
  for delete to authenticated
  using (${team("ranknest_is_admin")});

-- 6. The person running this setup is an admin.
insert into public.ranknest_members (user_id, role)
values ('${uid}', 'admin')
on conflict (user_id) do update set role = 'admin';

-- Tell the API about the new functions straight away.
notify pgrst, 'reload schema';

commit;
`;
}

/* ───────────────────────────── running it with pg ───────────────────────────── */

interface PgParams {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

const pasteHint =
  "Paste the Session pooler connection string from the Connect panel of your Supabase project " +
  "(postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres).";

/** Parse without ever putting the string (or the password) into an error message. */
export function parseConnectionString(raw: string, cfg: Pick<SupabaseConfig, "projectRef">): PgParams {
  const text = String(raw ?? "").trim();
  const bad = (msg: string) => new BackupError("supabase_needs_setup", msg);
  if (!/^postgres(ql)?:\/\//i.test(text)) throw bad(`That is not a connection string. ${pasteHint}`);
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw bad(
      "That connection string could not be read. If your database password contains characters like # / ? or @, reset it to one without them, or paste the SQL into the SQL editor instead.",
    );
  }
  let user = "";
  let password = "";
  let database = "postgres";
  try {
    user = decodeURIComponent(u.username);
    password = decodeURIComponent(u.password);
    database = decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres";
  } catch {
    throw bad("That connection string has characters that could not be read. Paste the SQL into the SQL editor instead.");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const port = Number(u.port || 5432);
  if (!host || !user) throw bad(`That connection string has no host or user. ${pasteHint}`);
  if (!password || /\[?your[-_ ]password\]?/i.test(password)) {
    throw bad("Put your database password where the connection string says [YOUR-PASSWORD], then paste it again.");
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw bad("The port in that connection string is not valid.");

  // A string copied from another project would set that one up and leave this one unchanged.
  if (cfg.projectRef && /\.supabase\.(co|com)$/i.test(host)) {
    const ref = /^postgres\.([a-z0-9]+)$/i.exec(user)?.[1] ?? /^db\.([a-z0-9]+)\.supabase\.co$/i.exec(host)?.[1];
    if (ref && ref.toLowerCase() !== cfg.projectRef) {
      throw bad(
        `That connection string is for project ${ref.toLowerCase()}, but RanknestAI is connected to ${cfg.projectRef}. Copy it from this project's Connect panel.`,
      );
    }
  }
  return { host, port, user, password, database };
}

/* ───────────────────────────── TLS ───────────────────────────── */

/**
 * Supabase Root 2021 CA: the root every Supabase database endpoint chains to (Session pooler
 * *.pooler.supabase.com → Supabase Intermediate 2021 CA → this root). Node does not ship it, so
 * without it a verified connection to the real pooler fails with SELF_SIGNED_CERT_IN_CHAIN.
 *
 * Source: Supabase's download, https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
 * (Project Settings → Database → SSL Configuration → Download certificate). On 2026-09-24 it was
 * byte-identical to the root the live poolers present (aws-0-us-east-1, aws-0-eu-central-1,
 * aws-0-ap-southeast-1 and aws-1-us-east-1 .pooler.supabase.com:5432, via STARTTLS).
 *   SHA-256 80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA
 *   valid 2021-04-28 → 2031-04-26
 * When Supabase rotates it, "Run setup for me" stops with SetupTlsError (never unverified) and
 * the SQL-editor path keeps working until this constant is updated.
 */
export const SUPABASE_ROOT_2021_CA = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

/** SHA-256 of SUPABASE_ROOT_2021_CA's DER, as openssl prints it. The tests pin the constant to it. */
export const SUPABASE_ROOT_2021_SHA256 =
  "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA";

/**
 * How the setup connection is secured. Loopback (a local `supabase start`) goes without TLS.
 * Everything else is verified, with no fallback: a Supabase host must chain to Supabase's own
 * root and nothing else; any other host (self-hosted) may also use a public root.
 * servername is left to pg for an IP address — SNI cannot carry one, and Node then checks the
 * certificate against the IP itself.
 */
export function setupTlsOptions(host: string): false | tls.ConnectionOptions {
  if (isLoopbackHost(host)) return false;
  const supabase = /\.supabase\.(co|com)$/i.test(host);
  return {
    rejectUnauthorized: true,
    ca: supabase ? [SUPABASE_ROOT_2021_CA] : [...tls.rootCertificates, SUPABASE_ROOT_2021_CA],
    ...(isIP(host) ? {} : { servername: host }),
  };
}

/**
 * The database's certificate did not verify, so the password was never sent. There is no
 * unverified retry: an attacker on the network could present any certificate to force one and
 * then ask for the password in cleartext, which node-postgres would hand over. The way forward
 * is a trusted network, or the SQL editor, which needs no password from RanknestAI at all.
 */
export class SetupTlsError extends BackupError {
  constructor(host: string, reason: string) {
    super(
      "supabase_unreachable",
      `RanknestAI could not verify the secure connection to ${host} (${reason}), so it did not send your database ` +
        "password. Something on this network may be intercepting it. Try again on a network you trust, or run the " +
        "setup yourself: copy the setup SQL, paste it into the Supabase SQL editor and press Run.",
    );
    this.name = "SetupTlsError";
  }
}

/** Node's certificate-verification failures (tls error codes), and pg's own TLS refusals. */
const TLS_VERIFY_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS|ERR_SSL|HOSTNAME_MISMATCH/;
const TLS_REFUSED = /does not support SSL connections|error establishing an SSL connection/i;

/** A pg / network failure as a named state, with the password scrubbed from anything echoed. */
function setupError(err: unknown, params: PgParams): BackupError {
  const e = err as { code?: string; message?: string };
  const code = String(e?.code ?? "");
  let message = String(e?.message ?? err ?? "");
  if (params.password.length >= 4) message = message.split(params.password).join("•••");
  message = message.replace(/postgres(ql)?:\/\/\S+/gi, "postgresql://…").slice(0, 300);
  const host = params.host;

  if (!isLoopbackHost(host)) {
    if (TLS_VERIFY_CODES.test(code)) return new SetupTlsError(host, code);
    if (TLS_REFUSED.test(message)) return new SetupTlsError(host, "the server would not start an encrypted connection");
  }

  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") {
    return new BackupError("supabase_unreachable", `Could not find ${host}. Check the connection string and your internet connection.`);
  }
  if (code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "EADDRNOTAVAIL") {
    return new BackupError(
      "supabase_unreachable",
      `${host} cannot be reached from this network. The direct connection needs IPv6 — use the Session pooler string instead.`,
    );
  }
  if (code === "ECONNREFUSED") {
    return new BackupError("supabase_paused", `${host} refused the connection. The project may be paused — resume it in the Supabase dashboard.`);
  }
  if (code === "ETIMEDOUT" || /timeout|timed out/i.test(message)) {
    return new BackupError("supabase_unreachable", `The database did not answer within ${SETUP_TIMEOUT_MS / 1000} seconds. Try again in a moment.`);
  }
  if (code === "ECONNRESET" || /connection terminated/i.test(message)) {
    return new BackupError("supabase_unreachable", "The database closed the connection. If the project is paused, resume it first; otherwise try again.");
  }
  if (code === "28P01" || code === "28000" || /password authentication failed/i.test(message)) {
    return new BackupError("forbidden", "The database password in that connection string was not accepted.");
  }
  // Supavisor's wording: "Tenant or user not found", or (as of 2026-09) "(ENOTFOUND) tenant/user <user> not found".
  if (/tenant or user not found|tenant\/user \S* ?not found/i.test(message)) {
    return new BackupError(
      "supabase_needs_setup",
      `The pooler does not recognise that project or user — the project may be paused, or the string was copied incompletely. ${pasteHint}`,
    );
  }
  if (code === "42501" || /must be owner|permission denied/i.test(message)) {
    return new BackupError(
      "forbidden",
      `This database user may not create the setup (${message}). Use the postgres user's connection string, or paste the SQL into the Supabase SQL editor.`,
    );
  }
  if (code === "3D000") return new BackupError("supabase_needs_setup", "That database does not exist. The database name should be postgres.");
  if (code === "23503" && /ranknest_members/i.test(message)) {
    return new BackupError(
      "supabase_needs_setup",
      "Your signed-in Supabase user does not exist in that database — the connection string is probably for a different project.",
    );
  }
  if (code.startsWith("42") || code.startsWith("23") || code.startsWith("P0")) {
    return new BackupError("internal", `The setup SQL failed on this project: ${message}. Paste the SQL into the Supabase SQL editor to see the details.`);
  }
  return new BackupError("internal", `The setup could not run: ${message || code || "unknown error"}.`);
}

/**
 * Run `sql` over a pasted connection string, once. Off loopback the connection is TLS verified
 * against Supabase's root (setupTlsOptions) with SCRAM channel binding, so a relayed session
 * fails too; a certificate that does not verify ends in SetupTlsError before any password is
 * sent. Loopback (a local Supabase) connects without TLS.
 */
export async function runSetupSql(connectionString: string, cfg: Pick<SupabaseConfig, "projectRef">, sql: string): Promise<void> {
  let params: PgParams | null = parseConnectionString(connectionString, cfg);
  const { Client } = await import("pg");
  const ssl = setupTlsOptions(params.host);

  // enableChannelBinding is in pg since 8.14; @types/pg 8.20 does not list it yet.
  const config: ClientConfig & { enableChannelBinding?: boolean } = {
    host: params.host,
    port: params.port,
    user: params.user,
    password: params.password,
    database: params.database,
    ssl,
    // SCRAM-SHA-256-PLUS binds the login to this TLS session wherever the server offers it (a
    // direct connection does). The Session pooler offers plain SCRAM and accepts the "client
    // could bind" flag this sends (supavisor protocol/server.ex, "y,,").
    enableChannelBinding: !!ssl,
    connectionTimeoutMillis: SETUP_TIMEOUT_MS,
    query_timeout: SETUP_TIMEOUT_MS,
    statement_timeout: SETUP_TIMEOUT_MS,
    application_name: "RanknestAI setup",
  };
  let client: InstanceType<typeof Client> | null = new Client(config);
  // pg emits 'error' for a connection lost while idle; without a listener that would crash.
  client.on("error", () => {});

  try {
    await client.connect();
    await client.query(sql);
  } catch (err) {
    throw setupError(err, params);
  } finally {
    await client.end().catch(() => {});
    client = null;
    // Drop every copy we hold. The route drops the request body's copy.
    config.password = "";
    params.password = "";
    params = null;
  }
}
