"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArchiveRestore } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  formatBytes,
  type BackupConfig,
  type BackupOverview,
  type BackupRecord,
  type DestinationId,
  type DriveStatus,
  type StorageSummary,
} from "@/lib/backup/types";
import { backupApi, storageApi } from "../api";
import { SettingsPage } from "../SettingsPage";
import { Button, CARD_WIDTH, Delayed, Note, Panel, SUBHEAD, Skeleton, formatDateTime, formatRelative } from "../ui";
import { BackupList } from "./BackupList";
import { BackupNow, type BackupNowHandle } from "./BackupNow";
import { ExportSettings } from "./ExportSettings";
import { ImportSettings } from "./ImportSettings";
import { RestoreFlow, type RestoreStart } from "./RestoreFlow";
import { Schedule, nextScheduledRun } from "./Schedule";
import { FolderDialog, asApiError, useDriveConnect, type DriveControl, type LocalControl } from "./shared";

type ConfigPatch = Parameters<typeof backupApi.updateConfig>[0];

/**
 * Settings → Backup & restore (/settings/backup).
 *
 *   summary strip   last backup · next scheduled · app data size (→ Storage & cleanup)
 *   Back up now     destinations, optional encrypted settings, progress, results
 *   Your backups    one tab per destination; Restore… / Save a copy… / Show / Delete
 *   Schedule        off / daily / weekly, destinations, keep-last-N, local folder, log
 *   Settings file   move settings to another computer: export / import `.rnsettings`
 *
 * GET /api/backup drives the page (config, destination readiness, the heavy job running
 * right now). Google Drive's detail (account, quota, the consent URL) comes separately
 * from GET /api/backup/drive because it may have to ask Google.
 */

const MOVE = { id: "backup-move", label: "Move your settings" };
const SECTIONS = [
  { id: "backup-now", label: "Back up now" },
  { id: "backup-list", label: "Your backups" },
  { id: "backup-schedule", label: "Schedule" },
  MOVE,
];

export function BackupPage() {
  const [overview, setOverview] = useState<BackupOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const [storage, setStorage] = useState<StorageSummary | null | "error">(null);
  const [listKey, setListKey] = useState(0);
  const [restore, setRestore] = useState<{ initial: RestoreStart | null } | null>(null);
  const backupNow = useRef<BackupNowHandle>(null);

  // Only the latest read may land. GET /api/backup reads the config first and then waits on
  // every destination's status (Drive and Supabase ask the network), so a read started before
  // a Schedule save can come back after it — and its old destinations would be what the next
  // checkbox click saves.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const ov = await backupApi.overview();
      if (seq !== loadSeq.current) return;
      setOverview(ov);
      setLoadError(null);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setLoadError(asApiError(err).message);
    }
  }, []);

  const loadDrive = useCallback(async () => {
    try {
      setDrive(await backupApi.drive());
    } catch {
      setDrive(null);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(async () => {
      await load();
      if (!alive) return;
      void loadDrive();
      try {
        const s = await storageApi.summary();
        if (alive) setStorage(s);
      } catch {
        if (alive) setStorage("error");
      }
    });
    return () => {
      alive = false;
    };
  }, [load, loadDrive]);

  const onDriveConnected = useCallback(
    (status: DriveStatus) => {
      setDrive(status);
      void load();
      setListKey((k) => k + 1);
    },
    [load],
  );
  const { connect, waiting, problem } = useDriveConnect(onDriveConnected);
  const [rechecking, setRechecking] = useState(false);
  const recheckDrive = useCallback(async () => {
    setRechecking(true);
    await loadDrive();
    await load();
    setRechecking(false);
  }, [load, loadDrive]);
  const driveCtl: DriveControl = {
    status: drive,
    connect: () => connect(drive),
    waiting,
    recheck: () => void recheckDrive(),
    rechecking,
  };

  const onBackupFinished = useCallback(() => {
    void load();
    setListKey((k) => k + 1);
    void storageApi
      .summary(true)
      .then(setStorage)
      .catch(() => null);
  }, [load]);

  // Saving the backups folder changes what "This computer" lists and whether it can be
  // written to, so re-read the status and the list — not just the config — or Restore… and
  // Delete would act on the old folder's rows. That holds when the same folder is saved again
  // too: re-picking it after plugging its drive back in is how the user asks "does it work
  // now?". Any other change (frequency, destinations, keep) moves the next scheduled run, which
  // only the overview knows, so re-read that alone.
  const localDir = overview?.config.local.dir;
  const onConfig = useCallback(
    (config: BackupConfig, patch?: ConfigPatch) => {
      setOverview((ov) => (ov ? { ...ov, config } : ov));
      if (config.local.dir !== localDir || (patch?.local && "dir" in patch.local)) onBackupFinished();
      else void load();
    },
    [localDir, load, onBackupFinished],
  );

  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const setFolder = async (dir: string | null) => {
    setFolderBusy(true);
    setFolderError(null);
    try {
      const patch = { local: { dir } };
      onConfig(await backupApi.updateConfig(patch), patch);
    } catch (err) {
      setFolderError(asApiError(err).message);
    } finally {
      setFolderBusy(false);
    }
  };
  // "Check again" on an unusable backups folder: the overview says whether it works now; the
  // list is re-read with it, since an unreadable folder listed as nothing.
  const [localRechecking, setLocalRechecking] = useState(false);
  const recheckLocal = useCallback(async () => {
    setLocalRechecking(true);
    setFolderError(null);
    await load();
    setListKey((k) => k + 1);
    setLocalRechecking(false);
  }, [load]);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const localCtl: LocalControl = {
    changeFolder: () => setChoosingFolder(true),
    useDefault: localDir ? () => void setFolder(null) : undefined,
    recheck: () => void recheckLocal(),
    rechecking: localRechecking,
    busy: folderBusy,
  };

  const openRestore = (record: BackupRecord | null) =>
    setRestore({ initial: record ? { source: { kind: record.destination, ref: record.ref }, label: record.name } : null });

  return (
    <>
    <SettingsPage
      title="Backup & restore"
      description="Keep a copy of everything RanknestAI stores, restore it here or on another computer, and move your settings."
      sections={overview ? SECTIONS : [MOVE]}
      action={
        <Button aria-haspopup="dialog" onClick={() => openRestore(null)}>
          <ArchiveRestore aria-hidden /> Restore from a backup…
        </Button>
      }
    >

      {!overview && loadError && (
        <Note tone="error" className={CARD_WIDTH} action={<Button onClick={() => void load()}>Retry</Button>}>
          Backup settings couldn&apos;t be loaded: {loadError}
        </Note>
      )}

      {!overview && !loadError && (
        <Delayed>
          <div aria-hidden className={`${CARD_WIDTH} space-y-4`}>
            <Skeleton className="h-[86px] w-full" />
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        </Delayed>
      )}

      {overview && (
        <>
          <SummaryStrip overview={overview} storage={storage} />

          {(waiting || problem) && (
            <Note tone={problem ? "error" : "info"} className={CARD_WIDTH}>
              {problem ?? "Continue in the other tab, then come back. This page notices when Google Drive is connected."}
            </Note>
          )}
          {folderError && (
            <Note tone="error" className={CARD_WIDTH}>
              {folderError}
            </Note>
          )}

          <BackupNow
            ref={backupNow}
            overview={overview}
            drive={driveCtl}
            local={localCtl}
            onFinished={onBackupFinished}
          />

          <BackupList
            overview={overview}
            drive={driveCtl}
            local={localCtl}
            refreshKey={listKey}
            onRestore={(r) => openRestore(r)}
            onBackUpNow={(dest: DestinationId) => backupNow.current?.start(dest)}
          />

          {choosingFolder && (
            <FolderDialog
              current={localDir ?? null}
              busy={folderBusy}
              onSave={(dir) => void setFolder(dir).finally(() => setChoosingFolder(false))}
              onCancel={() => setChoosingFolder(false)}
            />
          )}

          <Schedule
            overview={overview}
            drive={driveCtl}
            local={localCtl}
            dataDir={storage && storage !== "error" ? storage.dataDir : null}
            onConfig={onConfig}
          />
        </>
      )}

      <Panel
        id={MOVE.id}
        title="Move your settings"
        description="Your API keys and preferences in one passphrase-protected file, for another computer or a fresh install. Your data stays put."
        flush
        className="scroll-mt-[-44px]"
      >
        <div className="grid xl:grid-cols-2">
          <section aria-labelledby="settings-export-title" className="min-w-0 px-4 py-3.5">
            <h3 id="settings-export-title" className={`mb-3 ${SUBHEAD} !text-[13px]`}>
              Export settings
            </h3>
            <ExportSettings mode="file" />
          </section>
          <section aria-labelledby="settings-import-title" className="min-w-0 border-t border-line px-4 py-3.5 xl:border-l xl:border-t-0">
            <h3 id="settings-import-title" className={`mb-3 ${SUBHEAD} !text-[13px]`}>
              Import settings
            </h3>
            <ImportSettings />
          </section>
        </div>
      </Panel>
    </SettingsPage>

      {restore && <RestoreFlow initial={restore.initial} onClose={() => setRestore(null)} />}
    </>
  );
}

/** Last backup · next scheduled · how much there is to back up. */
function SummaryStrip({ overview, storage }: { overview: BackupOverview; storage: StorageSummary | null | "error" }) {
  const last = overview.config.history.find((h) => h.ok);
  const next = nextScheduledRun(overview);
  const failing = next.failing.map((f) => (f.error ? `${f.label}: ${f.error}` : `${f.label} failed`)).join(" · ");
  const item = "flex min-w-0 flex-col gap-1 bg-panel px-3.5 py-2.5";
  const term = "text-[11px] leading-4 text-ink2";
  const value = "text-xl font-semibold leading-6 text-ink [overflow-wrap:anywhere]";
  const under = "text-[11px] leading-4 text-ink2";
  return (
    <dl
      aria-label="Backup summary"
      className={`${CARD_WIDTH} grid gap-px overflow-hidden rounded-lg border border-line bg-line [grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr))]`}
    >
      <div className={item}>
        <dt className={term}>Last backup</dt>
        <dd className={value}>{last ? <time dateTime={last.at}>{formatRelative(last.at)}</time> : "None yet"}</dd>
        <dd className={under}>{last ? formatDateTime(last.at) : "Use Back up now to make one"}</dd>
      </div>
      <div className={item}>
        <dt className={term}>Next scheduled</dt>
        {/* A failing place is named here, which is a sentence rather than a figure. */}
        <dd className={next.text.length > 26 ? "text-[13px] font-semibold leading-5 text-ink" : value} title={next.title}>
          {next.text}
        </dd>
        {failing ? (
          <dd className="text-[11px] leading-4 text-ink">
            <StatusMark tone="bad" wrap>
              <span className="sr-only">Failing: </span>
              {failing}
            </StatusMark>
          </dd>
        ) : (
          next.title && <dd className={under}>{next.title}</dd>
        )}
      </div>
      <div className={item}>
        <dt className={term}>App data</dt>
        <dd className={value}>
          {storage === null ? (
            <Delayed>
              <Skeleton className="my-1 h-4 w-16" />
            </Delayed>
          ) : storage === "error" ? (
            "—"
          ) : (
            formatBytes(storage.totalBytes)
          )}
        </dd>
        <dd className={under}>
          <Link href="/settings/storage" className="font-medium text-acc-ink hover:underline">
            Storage &amp; cleanup
          </Link>
        </dd>
      </div>
    </dl>
  );
}
