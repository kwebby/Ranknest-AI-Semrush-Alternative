"use client";

import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { ChevronDown, RotateCw, UserMinus } from "lucide-react";
import { ApiError, teamApi } from "../api";
import {
  Button,
  ConfirmDialog,
  Delayed,
  Empty,
  Note,
  Panel,
  QuotaMeter,
  SUBHEAD,
  Segmented,
  Skeleton,
  formatDateTime,
  formatRelative,
} from "../ui";
import { ExportSettings } from "../backup/ExportSettings";
import { ImportSettings } from "../backup/ImportSettings";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { TextField } from "./fields";
import { ExtLink, supabaseLinks } from "./links";
import {
  SUPABASE_PLAN_LIMITS,
  formatBytes,
  type SupabaseMember,
  type SettingsSource,
  type SupabaseStatus,
  type TeamSettingsMeta,
  type BackupAreaSummary,
} from "@/lib/backup/types";

/**
 * The three panels of a connected, set-up project: how full it is, who is on the team, and
 * the team's shared settings file. Usage and the settings meta come from the member's own
 * project on every open; nothing here is cached beyond the server's 60 s.
 */

/* ───────────── usage ───────────── */

// Items is rows for a table and files for storage; either way it is a count.
const AREA_SORT: SortColumns<BackupAreaSummary> = {
  tool: (a) => a.label,
  items: (a) => a.rows ?? a.files ?? null,
  size: (a) => a.bytes,
};

export function UsagePanel({
  status,
  refreshing,
  onRefresh,
}: {
  status: SupabaseStatus;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const u = status.usage;
  // The plan the member picked last wins: usage measured under another plan keeps its bytes but
  // is judged against the new plan's limits (the server's figures can be up to 60 s old).
  const planId = status.config.plan ?? u?.plan ?? "free";
  const plan = SUPABASE_PLAN_LIMITS[planId] ?? SUPABASE_PLAN_LIMITS.free;
  const samePlan = !!u && u.plan === planId;
  const limits = samePlan ? u.limits : { dbBytes: plan.dbBytes, storageBytes: plan.storageBytes, fileBytes: plan.fileBytes };
  const pct = (used: number, limit: number | null) => (limit ? Math.round((used / limit) * 100) : null);
  const near = (used: number, limit: number | null) => !!limit && used / limit >= 0.9;
  const dbNear = !!u && (samePlan ? u.dbNearLimit : near(u.dbBytes, limits.dbBytes));
  const storageNear = !!u && (samePlan ? u.storageNearLimit : near(u.storageBytes, limits.storageBytes));
  const latestAreas = u?.latestBackupAreas;
  const areas = useMemo(
    () => [...(latestAreas ?? [])].filter((a) => a.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, 8),
    [latestAreas],
  );
  const areaSort = useTableSort(areas, AREA_SORT);

  return (
    <Panel
      id="team-usage"
      className="scroll-mt-[-44px]"
      title={`Usage on the ${plan.label} plan`}
      description={u ? `Checked ${formatRelative(u.checkedAt)}` : undefined}
      action={
        <Button busy={refreshing} onClick={onRefresh}>
          {!refreshing && <RotateCw aria-hidden />} Refresh
        </Button>
      }
    >
      {!u ? (
        <Note tone="info">Usage isn&apos;t available right now. Refresh to try again.</Note>
      ) : (
        <div className="space-y-4">
          {dbNear && (
            <Note tone="warn">
              The database is at {pct(u.dbBytes, limits.dbBytes) ?? "over 90"}% of the {plan.label} plan&apos;s{" "}
              {formatBytes(limits.dbBytes)}. At 100% Supabase makes it read-only, and new backups and team settings
              can&apos;t be saved until you free space or upgrade.
            </Note>
          )}
          {storageNear && (
            <Note tone="warn">
              File storage is at {pct(u.storageBytes, limits.storageBytes) ?? "over 90"}% of the plan&apos;s{" "}
              {formatBytes(limits.storageBytes)}. Delete old backups (Backup &amp; restore → Supabase) or keep fewer of
              them.
            </Note>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <QuotaMeter label="Database" used={u.dbBytes} limit={limits.dbBytes} format={formatBytes} />
            <QuotaMeter label="File storage" used={u.storageBytes} limit={limits.storageBytes} format={formatBytes} />
          </div>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
              <dt className="text-ink2">RanknestAI bucket</dt>
              <dd className="text-right text-ink">
                {formatBytes(u.bucketBytes)} · {u.bucketObjects.toLocaleString()} {u.bucketObjects === 1 ? "file" : "files"}
              </dd>
            </div>
            <div className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
              <dt className="text-ink2">Your backups</dt>
              <dd className="text-right text-ink">{formatBytes(u.myBackupsBytes)}</dd>
            </div>
          </dl>
          {areas.length > 0 && (
            <div>
              <h3 className={`mb-1 ${SUBHEAD}`}>
                Largest items by tool <span className="ml-1 text-[11px] font-normal text-ink2">Newest backup</span>
              </h3>
              <div className="-mx-4 overflow-x-auto">
              <table className="rn-tbl">
                <thead>
                  <tr>
                    <SortableTh sort={areaSort} col="tool">
                      Tool
                    </SortableTh>
                    <SortableTh sort={areaSort} col="items" className="hidden text-right sm:table-cell" align="right">
                      Items
                    </SortableTh>
                    <SortableTh sort={areaSort} col="size" align="right" className="text-right">
                      Size
                    </SortableTh>
                  </tr>
                </thead>
                <tbody>
                  {areaSort.rows.map((a) => {
                    const items =
                      a.rows != null
                        ? `${a.rows.toLocaleString()} rows`
                        : a.files != null
                          ? `${a.files.toLocaleString()} files`
                          : "";
                    return (
                      <tr key={a.id}>
                        <td>
                          {a.label}
                          {items && <span className="block text-[11px] text-ink2 sm:hidden">{items}</span>}
                        </td>
                        <td className="hidden text-right text-ink2 sm:table-cell">{items}</td>
                        <td className="text-right">{formatBytes(a.bytes)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/* ───────────── members ───────────── */

export function MembersPanel({ status }: { status: SupabaseStatus }) {
  const role = status.user?.role ?? null;
  const me = status.user?.id;
  const links = supabaseLinks(status.config.projectRef);
  const [members, setMembers] = useState<SupabaseMember[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [removing, setRemoving] = useState<SupabaseMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [actionNote, setActionNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  // Stable so ConfirmDialog doesn't refocus Cancel when this panel re-renders.
  const closeRemove = useCallback(() => setRemoving(null), []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setMembers((await teamApi.members()).members);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.code === "forbidden")) setForbidden(true);
      else setLoadError(err instanceof Error ? err.message : "Couldn't load the members.");
    }
  }, []);

  useEffect(() => {
    if (role) void Promise.resolve().then(load);
  }, [role, load]);

  const remove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    setActionNote(null);
    try {
      setMembers((await teamApi.removeMember(removing.userId)).members);
      setActionNote({ tone: "success", text: `Removed ${removing.email} from the team.` });
    } catch (err) {
      setActionNote({ tone: "error", text: err instanceof Error ? err.message : "Couldn't remove them." });
    } finally {
      setRemoveBusy(false);
      setRemoving(null);
    }
  };

  const admins = members?.filter((m) => m.role === "admin").length ?? 0;

  return (
    <Panel
      id="team-members"
      className="scroll-mt-[-44px]"
      title="Members"
      description={
        role === "admin"
          ? "Who can back up to this project and import the team settings."
          : role === "member"
            ? "You're a member of this team. Your admin manages who's on it."
            : undefined
      }
    >
      {!role ? (
        <Note tone="warn">
          You&apos;re signed in as {status.user?.email ?? status.config.email ?? "this login"}, but you&apos;re not on this
          team yet. Ask your admin to add you in Team &amp; sync.
        </Note>
      ) : loadError ? (
        <Note tone="error" action={<Button onClick={() => void load()}>Try again</Button>}>
          {loadError}
        </Note>
      ) : forbidden ? (
        <p className="text-xs text-ink">
          Your role: <strong className="font-semibold">{role === "admin" ? "Admin" : "Member"}</strong>
        </p>
      ) : !members ? (
        <div className="min-h-[96px]">
          <Delayed>
            <div className="space-y-2">
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
            </div>
          </Delayed>
        </div>
      ) : members.length === 0 ? (
        <Empty title="No members yet" detail="Add the people who should share backups and settings." />
      ) : (
        <ul className="-mx-4 -mt-3.5 divide-y divide-line border-b border-line">
          {members.map((m) => {
            const self = m.userId === me;
            const lastAdmin = m.role === "admin" && admins <= 1;
            return (
              <li key={m.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="break-all text-xs font-medium text-ink">
                    {m.email}
                    {self && <span className="ml-1.5 text-[11px] font-normal text-ink2">(you)</span>}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink2">
                    <span className={m.role === "admin" ? "font-semibold text-acc-ink" : ""}>
                      {m.role === "admin" ? "Admin" : "Member"}
                    </span>
                    {m.addedAt && <> · added {formatDateTime(m.addedAt)}</>}
                  </p>
                </div>
                {role === "admin" && (
                  <Button
                    variant="quiet"
                    aria-haspopup="dialog"
                    disabled={lastAdmin}
                    title={lastAdmin ? "A team always keeps at least one admin." : undefined}
                    onClick={() => {
                      setActionNote(null);
                      setRemoving(m);
                    }}
                    aria-label={`Remove ${m.email}`}
                  >
                    <UserMinus aria-hidden /> Remove
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {actionNote && (
        <Note tone={actionNote.tone} className="mt-3">
          {actionNote.text}
        </Note>
      )}

      {role === "admin" && !forbidden && (
        <AddMember
          usersUrl={links.users}
          onAdded={(list, email, r) => {
            setMembers(list);
            setActionNote({ tone: "success", text: `Added ${email} as ${r === "admin" ? "an admin" : "a member"}.` });
          }}
        />
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.email} from the team?`}
          detail={
            <>
              <p>
                They can no longer back up to this project or import the team settings. Their Supabase login and the
                backups they already made stay in the project.
              </p>
              <p className="mt-2">You can add them again any time.</p>
            </>
          }
          confirmLabel="Remove from the team"
          busy={removeBusy}
          onConfirm={() => void remove()}
          onCancel={closeRemove}
        />
      )}
    </Panel>
  );
}

function AddMember({
  usersUrl,
  onAdded,
}: {
  usersUrl: string;
  onAdded: (members: SupabaseMember[], email: string, role: "admin" | "member") => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = !/^\S+@\S+\.\S+$/.test(email.trim());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid) return;
    setBusy(true);
    setError(null);
    try {
      const { members } = await teamApi.addMember(email.trim(), role);
      onAdded(members, email.trim(), role);
      setEmail("");
      setTouched(false);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "not_found"
          ? "There's no Supabase login with that e-mail. Add them in Authentication → Users first."
          : err instanceof Error
            ? err.message
            : "Couldn't add them.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="mt-3.5">
      <h3 className={SUBHEAD}>Add someone</h3>
      <p className="mb-3 mt-1 text-xs leading-[18px] text-ink2">
        First create their login in Supabase: <ExtLink href={usersUrl}>Authentication → Users</ExtLink> → Add user, with
        their e-mail and a password to pass on. Then add the same e-mail here.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          label="E-mail"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={touched && invalid ? "Enter their e-mail address." : null}
          className="min-w-0 max-w-[420px] flex-1 basis-56"
        />
        <div>
          <p className="mb-1.5 text-[11px] leading-4 text-ink2">Role</p>
          <Segmented
            label="Role"
            value={role}
            onChange={setRole}
            options={[
              { value: "member", label: "Member" },
              { value: "admin", label: "Admin" },
            ]}
          />
        </div>
        <Button type="submit" variant="primary" busy={busy}>
          Add
        </Button>
      </div>
      <p className="mt-2 text-[11px] leading-4 text-ink2">
        Admins can also add and remove people and publish the team settings.
      </p>
      {error && (
        <Note tone="error" className="mt-3">
          {error}
        </Note>
      )}
    </form>
  );
}

/* ───────────── team settings ───────────── */

const TEAM_SOURCE: SettingsSource = { kind: "team" };

export function TeamSettingsPanel({ status }: { status: SupabaseStatus }) {
  const role = status.user?.role ?? null;
  const [meta, setMeta] = useState<TeamSettingsMeta | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const publishId = useId();

  const load = useCallback(async () => {
    setError(null);
    try {
      setMeta((await teamApi.teamSettings()).meta);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read the team settings.");
    }
  }, []);

  useEffect(() => {
    if (role) void Promise.resolve().then(load);
  }, [role, load]);

  if (!role) return null;

  return (
    <Panel
      id="team-settings"
      className="scroll-mt-[-44px]"
      title="Team settings"
      description="One settings file everyone on the team can import: API keys, AI model, Brand Voice and more. Keys stay encrypted with a passphrase you share outside RanknestAI."
    >
      {error ? (
        <Note tone="error" action={<Button onClick={() => void load()}>Try again</Button>}>
          {error}
        </Note>
      ) : meta === undefined ? (
        <div className="min-h-[72px]">
          <Delayed>
            <Skeleton className="h-16 w-full" />
          </Delayed>
        </div>
      ) : meta === null ? (
        <Empty
          title="No team settings yet"
          detail={
            role === "admin"
              ? "Publish your settings so teammates can import them in one go."
              : "When your admin publishes them, you can import them here."
          }
          action={
            role === "admin" && !publishOpen ? (
              <Button variant="primary" onClick={() => setPublishOpen(true)}>
                Publish team settings
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="rounded-md bg-raise px-3 py-2.5">
          <p className="text-xs font-medium text-ink">
            {meta.label || "Team settings"}
          </p>
          <p className="mt-0.5 text-[11px] leading-4 text-ink2">
            Published by {meta.publishedBy} · {formatDateTime(meta.publishedAt)} · {formatBytes(meta.bytes)}
          </p>
          {meta.summary.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {meta.summary.map((s) => (
                <li key={s.id} className="rn-tag !whitespace-normal">
                  <span className="text-ink">{s.label}</span>
                  <span>
                    {s.detail ?? `${s.items} ${s.items === 1 ? "item" : "items"}`}
                    {s.secret ? " · encrypted" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {role === "admin" && (meta !== undefined || error) && (
        <div className="mt-3.5">
          <Button
            onClick={() => setPublishOpen(!publishOpen)}
            aria-expanded={publishOpen}
            aria-controls={publishOpen ? publishId : undefined}
          >
            {meta ? "Publish new team settings" : "Publish team settings"}
            <ChevronDown
              className={`transition-transform motion-reduce:transition-none ${publishOpen ? "rotate-180" : ""}`}
              aria-hidden
            />
          </Button>
          {publishOpen && (
            <div id={publishId} className="mt-3 rounded-lg border border-line p-3.5">
              {meta && (
                <p className="mb-3 text-xs leading-[18px] text-ink2">
                  Replaces what&apos;s published now. Teammates see the new version the next time they import.
                </p>
              )}
              <ExportSettings mode="team" onDone={() => void load()} />
            </div>
          )}
        </div>
      )}

      {meta && (
        <section aria-label="Import the team settings" className="mt-3.5 border-t border-line pt-3.5">
          <h3 className={SUBHEAD}>Import to this computer</h3>
          <p className="mb-3 mt-1 text-xs leading-[18px] text-ink2">
            You choose Merge, Replace or Skip for each section before anything changes. Importing never removes settings
            the file doesn&apos;t have.
          </p>
          <ImportSettings source={TEAM_SOURCE} />
        </section>
      )}
    </Panel>
  );
}
