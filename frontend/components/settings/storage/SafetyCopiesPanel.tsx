"use client";

import { useCallback, useState } from "react";
import { Trash2 } from "lucide-react";
import { storageApi } from "../api";
import { Button, ConfirmDialog, Delayed, Empty, Note, Panel, Skeleton, formatDateTime } from "../ui";
import { JobStatus, startErrorText, type useStorageJob } from "./job";
import { usePreview } from "./CleanupPanel";
import { formatBytes, type CleanupPreviewItem, type CleanupTargetDef } from "@/lib/backup/types";

/**
 * Whole copies of the data folder a restore left: `before-restore-…`, and only those whose
 * restore finished or was fully undone. Each can be as big as the database, and they are the
 * member's only way back from a restore, so every delete names what goes and says it's final.
 * A database the user set aside by hand (`pgdata.corrupt-backup`, `RanknestAI-database-set-
 * aside-…`) is never offered — the server names it in a note instead (lib/cleanup/disk-targets).
 *
 * Deleting one copy relies on the preview honouring `ids`. The page checks that first (the
 * preview for that one id must come back as exactly that one item) so a server that ignored
 * the filter could never turn "delete this copy" into "delete all of them". Delete all sends
 * the ids of the copies its confirm names, so a copy that appears after the list was counted
 * is never deleted unnamed.
 */

type JobCtl = ReturnType<typeof useStorageJob>;

export function SafetyCopiesPanel({ def, job, refreshKey }: { def: CleanupTargetDef; job: JobCtl; refreshKey: number }) {
  const preview = usePreview({ raw: { target: "safety_copies" } }, refreshKey);
  const [confirm, setConfirm] = useState<{ items: CleanupPreviewItem[]; all: boolean } | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Stable so ConfirmDialog doesn't refocus Cancel when the page re-renders underneath it.
  const closeConfirm = useCallback(() => setConfirm(null), []);

  const data = preview.data;
  const items = data?.sample ?? [];
  const mine = job.job?.origin.kind === "safety" ? job.job : null;

  const askOne = async (item: CleanupPreviewItem) => {
    setNote(null);
    setChecking(item.id);
    try {
      const one = await storageApi.preview({ target: "safety_copies", ids: [item.id] });
      if (one.count === 1 && one.sample[0]?.id === item.id) setConfirm({ items: one.sample, all: false });
      else setNote("This version can't delete one copy on its own yet. Use Delete all, or keep them for now.");
    } catch (err) {
      setNote(startErrorText(err));
    } finally {
      setChecking(null);
    }
  };

  const run = async () => {
    if (!confirm) return;
    setStarting(true);
    setNote(null);
    const label = confirm.all ? "safety copies" : confirm.items[0].label;
    // Every copy the dialog named, by id. Only when the list was cut short (over 50 copies) does
    // Delete all fall back to the target as a whole, and the dialog says "and N more" then.
    const named = !confirm.all || (data && data.count <= confirm.items.length);
    try {
      await job.start({ kind: "safety", label }, () =>
        storageApi.run({
          filters: [named ? { target: "safety_copies", ids: confirm.items.map((i) => i.id) } : { target: "safety_copies" }],
          // A new backup protects today's data, not the old copies being deleted.
          backupFirst: false,
          compact: "none",
        }),
      );
    } catch (err) {
      setNote(startErrorText(err));
    } finally {
      setStarting(false);
      setConfirm(null);
    }
  };

  const total = confirm?.all ? (data?.bytes ?? 0) : (confirm?.items.reduce((n, i) => n + (i.bytes ?? 0), 0) ?? 0);
  const count = confirm?.all ? (data?.count ?? 0) : (confirm?.items.length ?? 0);

  return (
    <Panel
      title="Safety copies"
      description="Full copies of the data a restore replaced, kept so you can go back. Remove them once you're happy with the restore."
      flush
      action={
        !preview.error && items.length > 1 ? (
          <Button
            variant="danger"
            aria-haspopup="dialog"
            disabled={job.running || preview.stale}
            onClick={() => setConfirm({ items, all: true })}
          >
            <Trash2 aria-hidden /> Delete all {data?.count ?? items.length}
          </Button>
        ) : undefined
      }
    >
      {preview.error ? (
        <div className="px-4 py-3.5">
          <Note tone="error" action={<Button onClick={preview.retry}>Try again</Button>}>
            Couldn&apos;t list the safety copies: {preview.error}
          </Note>
        </div>
      ) : !data ? (
        <div className="min-h-[88px] px-4 py-3.5">
          <Delayed>
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </Delayed>
        </div>
      ) : items.length === 0 ? (
        <Empty
          title="No safety copies on this computer"
          detail="When you restore a backup, the data it replaced is kept here until you delete it."
        />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-all font-mono text-[11px] leading-4 text-ink">{item.label}</p>
                <p className="mt-0.5 text-[11px] text-ink2">
                  {[item.date ? formatDateTime(item.date) : null, item.bytes != null ? formatBytes(item.bytes) : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <Button
                variant="quiet"
                aria-haspopup="dialog"
                busy={checking === item.id}
                disabled={job.running || !!checking}
                onClick={() => void askOne(item)}
                aria-label={`Delete ${item.label}`}
              >
                <Trash2 aria-hidden /> Delete
              </Button>
            </li>
          ))}
          {data.count > items.length && (
            <li className="px-4 py-2 text-[11px] text-ink2">
              And {data.count - items.length} more. Delete all removes those too.
            </li>
          )}
        </ul>
      )}

      {/* e.g. a before-restore folder holding data a failed restore couldn't put back: kept, and said why. */}
      {!preview.error &&
        data?.notes?.map((n) => (
          <p key={n} className="border-t border-line px-4 py-2.5 text-xs leading-[18px] text-ink2 [overflow-wrap:anywhere]">
            {n}
          </p>
        ))}
      {(note || mine) && (
        <div className="flex flex-col gap-3 border-t border-line px-4 py-3.5">
          {note && <Note tone="warn">{note}</Note>}
          {mine && <JobStatus job={mine} state={job.state} onDismiss={job.dismiss} />}
        </div>
      )}

      {confirm && (
        <ConfirmDialog
          title={confirm.all ? `Delete ${count} safety copies?` : `Delete ${confirm.items[0].label}?`}
          detail={
            <>
              <p>
                {confirm.all ? `${count} items · ` : ""}
                {formatBytes(total)}. This can&apos;t be undone.
              </p>
              {confirm.all && (
                <>
                  <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 font-mono text-xs">
                    {confirm.items.map((i) => (
                      <li key={i.id} className="break-all">
                        {i.label}
                        {i.bytes != null && <span className="font-sans"> · {formatBytes(i.bytes)}</span>}
                      </li>
                    ))}
                  </ul>
                  {count > confirm.items.length && (
                    <p className="mt-1 text-xs">And {count - confirm.items.length} more not listed here.</p>
                  )}
                </>
              )}
              <p className="mt-2">{def.consequence}</p>
            </>
          }
          confirmLabel={confirm.all ? `Delete ${count} safety copies` : "Delete this safety copy"}
          busy={starting}
          onConfirm={() => void run()}
          onCancel={closeConfirm}
        />
      )}
    </Panel>
  );
}
