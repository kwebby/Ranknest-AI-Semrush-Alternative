"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Download, ExternalLink, Trash2 } from "lucide-react";
import {
  DESTINATION_LABELS,
  formatBytes,
  type BackupOverview,
  type BackupRecord,
  type DestinationId,
  type DriveStatus,
} from "@/lib/backup/types";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { backupApi } from "../api";
import {
  Button,
  ConfirmDialog,
  Delayed,
  Empty,
  Note,
  Panel,
  QuotaMeter,
  Skeleton,
  formatDateTime,
  formatRelative,
} from "../ui";
import { EncryptedTag } from "./ExportSettings";
import {
  DESTINATION_ORDER,
  DestinationHint,
  DestinationName,
  asApiError,
  canListDestination,
  openOutside,
  triggerLabel,
  type DriveControl,
  type LocalControl,
} from "./shared";

/**
 * The backups that exist, one tab per destination. Each tab loads when first opened and
 * again after a backup or a delete. A destination that is not set up shows why (and the
 * fix) instead of a list; one that can still be listed but not written to (a backups folder
 * that turned read-only, a full Drive) shows why above its rows, which stay restorable; one
 * that fails to list shows the error with Retry.
 *
 * The rows are a table in a box that scrolls sideways when the window is too narrow for it.
 * ConfirmDialog stays outside that box.
 */

type TabState = { loading: boolean; records?: BackupRecord[]; error?: string };

const NO_RECORDS: BackupRecord[] = [];

// Version strings compare by their numbers ("1.10.0" after "1.9.1"); a backup with none sorts last.
const BACKUP_SORT: SortColumns<BackupRecord> = {
  name: (r) => r.name,
  made: (r) => r.createdAt,
  size: (r) => r.sizeBytes,
  version: (r) => r.appVersion || null,
};

const iconBtn = "rn-btn rn-btn-quiet rn-btn-icon";

export function BackupList({
  overview,
  drive,
  local,
  refreshKey,
  onRestore,
  onBackUpNow,
}: {
  overview: BackupOverview;
  drive: DriveControl;
  local: LocalControl;
  /** Bumped by the page after a backup finishes, or the backups folder changes, so loaded tabs re-read. */
  refreshKey: number;
  onRestore: (record: BackupRecord) => void;
  onBackUpNow: (destination: DestinationId) => void;
}) {
  const baseId = useId();
  const [tab, setTab] = useState<DestinationId>("local");
  const [tabs, setTabs] = useState<Partial<Record<DestinationId, TabState>>>({});
  const [toDelete, setToDelete] = useState<BackupRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [note, setNote] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const tabRefs = useRef<Partial<Record<DestinationId, HTMLButtonElement | null>>>({});

  const statusOf = (id: DestinationId) => overview.destinations.find((d) => d.id === id);
  // A backups folder the server can't read lists as empty (readdir fails quietly), so say why
  // instead of showing "No backups on this computer yet". One it can read but not write to
  // still lists: those backups can be restored even though new ones can't be saved there.
  const canList = (id: DestinationId) => canListDestination(statusOf(id));

  const load = useCallback(async (id: DestinationId) => {
    setTabs((t) => ({ ...t, [id]: { ...t[id], loading: true, error: undefined } }));
    try {
      const { records } = await backupApi.list(id);
      setTabs((t) => ({ ...t, [id]: { loading: false, records } }));
    } catch (err) {
      setTabs((t) => ({ ...t, [id]: { loading: false, records: t[id]?.records, error: asApiError(err).message } }));
    }
  }, []);

  const listable = canList(tab);
  // Load the open tab on first view and whenever the page asks for a refresh.
  useEffect(() => {
    if (!listable) return;
    void Promise.resolve().then(() => load(tab));
  }, [tab, listable, refreshKey, load]);

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = DESTINATION_ORDER.indexOf(tab);
    const next =
      e.key === "Home"
        ? DESTINATION_ORDER[0]
        : e.key === "End"
          ? DESTINATION_ORDER[DESTINATION_ORDER.length - 1]
          : DESTINATION_ORDER[(i + (e.key === "ArrowRight" ? 1 : DESTINATION_ORDER.length - 1)) % DESTINATION_ORDER.length];
    setTab(next);
    setNote(null);
    tabRefs.current[next]?.focus();
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await backupApi.remove(toDelete.destination, toDelete.ref);
      const gone = toDelete;
      setTabs((t) => ({
        ...t,
        [gone.destination]: { ...t[gone.destination], loading: false, records: t[gone.destination]?.records?.filter((x) => x.ref !== gone.ref) },
      }));
      setNote({ tone: "success", text: `Deleted ${gone.name}.` });
      setToDelete(null);
    } catch (err) {
      setNote({ tone: "error", text: asApiError(err).message });
      setToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const state = tabs[tab];
  // The rows arrive newest first and stay that way until a header is clicked.
  const sort = useTableSort(state?.records ?? NO_RECORDS, BACKUP_SORT);
  const status = statusOf(tab);

  const tabList = (
    <div role="tablist" aria-label="Where the backups are" className="inline-flex max-w-full gap-0.5 rounded-lg bg-line p-[3px]">
      {DESTINATION_ORDER.map((id) => {
        const on = id === tab;
        const count = canList(id) ? tabs[id]?.records?.length : undefined;
        return (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${id}`}
            aria-selected={on}
            aria-controls={`${baseId}-panel`}
            tabIndex={on ? 0 : -1}
            onKeyDown={onTabKey}
            onClick={() => {
              setTab(id);
              setNote(null);
            }}
            className={`inline-flex h-[26px] min-w-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${
              on ? "bg-panel text-acc-ink" : "text-ink2 hover:text-ink"
            }`}
          >
            <DestinationName id={id} />
            {count !== undefined && <span className="text-ink2">{count}</span>}
          </button>
        );
      })}
    </div>
  );

  const rows = state?.records && state.records.length > 0;
  return (
    <>
      <Panel
        id="backup-list"
        title="Your backups"
        description="Newest first. Restoring always shows what it will replace before anything changes."
        action={tabList}
        flush
        className="scroll-mt-[-44px]"
      >
        <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${tab}`}>
          <div className="flex flex-col gap-3 px-4 py-3.5 empty:hidden">
            {tab === "drive" && drive.status?.state === "ready" && <DriveSummary status={drive.status} />}

            {note && <Note tone={note.tone}>{note.text}</Note>}

            {canList(tab) && status && !status.ready && (
              <Note tone="warn">
                <p className="font-semibold">
                  {tab === "local"
                    ? "New backups can't be saved in this folder right now"
                    : `New backups can't be sent to ${DESTINATION_LABELS[tab]} right now`}
                  {state?.records?.length ? ". The ones below can still be restored." : "."}
                </p>
                <p className="mt-0.5">
                  <DestinationHint status={status} drive={drive} local={local} />
                </p>
              </Note>
            )}

            {canList(tab) && state?.error && (
              <Note tone="error" action={<Button onClick={() => void load(tab)}>Retry</Button>}>
                {state.error}
              </Note>
            )}
          </div>

          {!canList(tab) ? (
            <Empty
              title={
                tab === "local"
                  ? "Your backups folder can't be used right now"
                  : tab === "drive"
                    ? "Google Drive isn't set up for backups"
                    : "Supabase isn't ready for backups"
              }
              detail={<DestinationHint status={status} drive={drive} local={local} />}
            />
          ) : !state || (state.loading && !state.records) ? (
            <div className="min-h-[172px] px-4 py-3.5">
              <Delayed>
                <div className="space-y-2" aria-hidden>
                  <Skeleton className="h-11 w-full" />
                  <Skeleton className="h-11 w-full" />
                  <Skeleton className="h-11 w-full" />
                </div>
              </Delayed>
            </div>
          ) : state.error && !state.records ? null : !rows ? (
            <Empty
              title={tab === "local" ? "No backups on this computer yet" : `No backups in ${DESTINATION_LABELS[tab]} yet`}
              detail="A backup holds every tool's data and files, ready to restore here or on another computer."
              action={
                // Nothing can be sent there right now; the note above says why and how to fix it.
                status?.ready === false ? undefined : (
                  <Button variant="primary" onClick={() => onBackUpNow(tab)}>
                    Back up now
                  </Button>
                )
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="rn-tbl min-w-[700px]">
                <thead>
                  <tr>
                    <SortableTh sort={sort} col="name">
                      Backup
                    </SortableTh>
                    <SortableTh sort={sort} col="made">
                      Made
                    </SortableTh>
                    <SortableTh sort={sort} col="size" align="right" className="text-right">
                      Size
                    </SortableTh>
                    <SortableTh sort={sort} col="version" align="right" className="text-right">
                      Version
                    </SortableTh>
                    <th scope="col" className="text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sort.rows.map((r) => (
                    <tr key={r.ref}>
                      <td>
                        <p className="max-w-[420px] font-medium [overflow-wrap:anywhere]">{r.name}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink2">
                          <span>{triggerLabel(r.trigger)}</span>
                          {r.settingsIncluded && <EncryptedTag>Settings</EncryptedTag>}
                        </p>
                      </td>
                      <td className="whitespace-nowrap">
                        <time dateTime={r.createdAt} title={formatDateTime(r.createdAt)}>
                          {formatRelative(r.createdAt)}
                        </time>
                      </td>
                      <td className="whitespace-nowrap text-right">{formatBytes(r.sizeBytes)}</td>
                      <td className="whitespace-nowrap text-right">{r.appVersion ? `v${r.appVersion}` : "—"}</td>
                      <td>
                        <div className="flex items-center justify-end gap-0.5">
                          <Button aria-haspopup="dialog" aria-label={`Restore ${r.name}…`} onClick={() => onRestore(r)}>
                            Restore…
                          </Button>
                          {r.destination === "local" && (
                            <a
                              className={iconBtn}
                              href={backupApi.downloadUrl("local", r.ref)}
                              download={r.name}
                              aria-label={`Save a copy of ${r.name}`}
                              title={r.path ? `Save a copy (the original is ${r.path})` : "Save a copy"}
                            >
                              <Download aria-hidden />
                            </a>
                          )}
                          <button
                            type="button"
                            className={iconBtn}
                            aria-haspopup="dialog"
                            onClick={() => setToDelete(r)}
                            aria-label={`Delete ${r.name}…`}
                            title="Delete…"
                          >
                            <Trash2 aria-hidden />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      {toDelete && (
        <ConfirmDialog
          title="Delete this backup?"
          confirmLabel="Delete backup"
          busy={deleting}
          onCancel={() => setToDelete(null)}
          onConfirm={() => void confirmDelete()}
          detail={
            <>
              <b className="break-all">{toDelete.name}</b> ({formatBytes(toDelete.sizeBytes)}, made{" "}
              {formatDateTime(toDelete.createdAt)}) will be removed from {DESTINATION_LABELS[toDelete.destination]}. This
              can&apos;t be undone.
            </>
          }
        />
      )}
    </>
  );
}

/** Drive tab header once connected: whose Drive, how full it is, and the folder. */
function DriveSummary({ status }: { status: DriveStatus }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1 basis-56">
      {status.quota ? (
        <QuotaMeter
          label={status.account?.email ? `Google Drive · ${status.account.email}` : "Google Drive storage"}
          used={status.quota.usageBytes}
          limit={status.quota.limitBytes}
          format={formatBytes}
        />
      ) : (
        <p className="text-xs text-ink2">{status.account?.email ?? "Google Drive"}</p>
      )}
      </div>
      {status.folder?.url && (
        <Button onClick={() => openOutside(status.folder!.url)}>
          Open folder in Drive <ExternalLink aria-hidden />
        </Button>
      )}
    </div>
  );
}
