"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import { storageApi } from "../api";
import { removeCrawler } from "../launcher";
import { Button, ConfirmDialog, Note, Panel } from "../ui";
import { CrawlerSetupStatus, InstallCrawlerButton, crawlerHeadline, crawlerTone, useCrawlerSetup } from "./CrawlerInstall";
import { JobStatus, startErrorText, type useStorageJob } from "./job";
import { formatBytes } from "@/lib/backup/types";

type JobCtl = ReturnType<typeof useStorageJob>;

/* ───────────── compact ───────────── */

/**
 * A cleanup gives space back to the disk only for tables it emptied a large share of; smaller
 * deletions (and the big search-index tables) are only tidied, so their space is reused inside
 * the database (lib/cleanup/compact). "Reclaim disk space" rewrites every table into a new
 * file and gives all of it back — worth it after months of edits or many small cleanups.
 * It needs room for that second copy while it runs and holds the database until it's done, so
 * it asks first. (A plain "Tidy up" VACUUM used to sit here too; it only marked space reusable
 * while growing the database's write-ahead log, so the folder got bigger — it's gone.)
 */
export function CompactPanel({ job, freeBytes }: { job: JobCtl; freeBytes: number | null }) {
  const [confirmFull, setConfirmFull] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // Stable so ConfirmDialog doesn't refocus Cancel on every progress poll of the page.
  const closeFull = useCallback(() => setConfirmFull(false), []);
  const mine = job.job?.origin.kind === "compact" ? job.job : null;

  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      await job.start({ kind: "compact", mode: "full" }, () => storageApi.compact("full"));
    } catch (err) {
      setStartError(startErrorText(err));
    } finally {
      setStarting(false);
      setConfirmFull(false);
    }
  };

  return (
    <>
      <Panel
        id="storage-compact"
        title="Reclaim disk space"
        description="A cleanup gives space back to your disk only when it empties a large share of a table; otherwise the space is reused inside the database. This rewrites the whole database into a compact new file and gives all of it back. It is worth it after months of everyday use or several small cleanups. It needs free space about the size of the database while it runs, and it rebuilds the search index of your knowledge base and Brain. Pages and AI chat wait until it finishes, which can take a minute or more with a large knowledge base."
        action={
          <Button disabled={job.running || starting} aria-haspopup="dialog" onClick={() => setConfirmFull(true)}>
            Reclaim disk space…
          </Button>
        }
      >
        {(startError || mine) && (
          <div className="flex flex-col gap-3">
            {startError && <Note tone="warn">{startError}</Note>}
            {mine && (
              <JobStatus
                job={mine}
                state={job.state}
                onDismiss={job.dismiss}
                onRetry={() => {
                  job.dismiss();
                  setConfirmFull(true);
                }}
              />
            )}
          </div>
        )}
      </Panel>

      {confirmFull && (
        <ConfirmDialog
          title="Reclaim disk space?"
          tone="primary"
          detail={
            <>
              <p>
                RanknestAI rewrites the database into a new, compact file and then removes the old one. While it runs it
                needs free disk space about the size of the database
                {freeBytes != null ? ` (you have ${formatBytes(freeBytes)} free)` : ""}.
              </p>
              <p className="mt-2">
                It also rebuilds the search index of your knowledge base and Brain, so pages and AI chat wait until it
                finishes — a minute or more with a large knowledge base. Nothing is deleted.
              </p>
            </>
          }
          confirmLabel="Reclaim disk space"
          busy={starting}
          onConfirm={() => void start()}
          onCancel={closeFull}
        />
      )}
    </>
  );
}

/* ───────────── advanced crawler ───────────── */

/**
 * The crawl4ai sidecar and its Python environment — usually the largest single thing in the
 * data folder. Removing it is reversible: Install (here, or in System status) sets it up
 * again. Until then every tool that renders JavaScript pages falls back to raw HTML, so the
 * dialog says that. Without the launcher there is nothing to remove or install it with.
 */
export function CrawlerPanel({ bytes, onChanged }: { bytes: number; onChanged: () => void }) {
  const setup = useCrawlerSetup(onChanged);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const closeConfirm = useCallback(() => setConfirm(false), []);

  if (!setup.available) return null;

  const remove = async () => {
    setBusy(true);
    setResult(null);
    try {
      const { freedBytes } = await removeCrawler();
      const freed = freedBytes ? ` and freed ${formatBytes(freedBytes)}` : "";
      setResult({ ok: true, text: `Removed the advanced crawler${freed}. You can install it again here or from System status.` });
      onChanged();
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : "The crawler couldn't be removed." });
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  const state = setup.status?.state;
  // A folder holding only the copied sources (Python missing, or setup declined) isn't an install.
  const installed = state === "running" || (bytes > 0 && state !== "needs-python" && state !== "declined");
  // …but a big one is (what's left of) an environment — e.g. a removal that couldn't finish — and
  // Remove stays on offer for it.
  const removable = installed || bytes > 5 * 1024 * 1024;
  const retry = state === "unavailable" || state === "failed" || state === "needs-python";

  return (
    <Panel
      title="Advanced crawler"
      description="The rendering engine audits, the knowledge base and llms.txt use to read pages built with JavaScript."
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium text-ink">
            <StatusMark tone={setup.working ? "mid" : installed && !retry ? "ok" : crawlerTone(state)}>
              {setup.working
                ? crawlerHeadline("installing")
                : installed
                  ? `${retry ? crawlerHeadline(state) : "Installed"} · ${formatBytes(bytes)}`
                  : removable
                    ? `${crawlerHeadline(state)} · ${formatBytes(bytes)} on disk`
                    : crawlerHeadline(state)}
            </StatusMark>
          </div>
          {!setup.working && !installed && (
            <p className="mt-1.5 text-[11px] leading-4 text-ink2">
              The built-in crawler is in use. Install the advanced one here or from{" "}
              <Link href="/settings/system" className="font-medium text-acc-ink hover:underline">
                System status
              </Link>
              .
            </p>
          )}
        </div>
        {!setup.working && (
          <div className="flex flex-wrap items-center gap-2">
            {(!installed || retry) && (
              <InstallCrawlerButton
                setup={setup}
                variant={installed ? "secondary" : "primary"}
                label={retry ? "Try installing again" : "Install advanced crawler"}
              />
            )}
            {removable && (
              <Button variant="danger" busy={busy} onClick={() => setConfirm(true)}>
                <Trash2 aria-hidden /> Remove…
              </Button>
            )}
          </div>
        )}
      </div>

      <CrawlerSetupStatus setup={setup} />
      {result && !setup.working && !setup.finished && (
        <Note tone={result.ok ? "success" : "error"} className="mt-3">
          {result.text}
        </Note>
      )}

      {confirm && (
        <ConfirmDialog
          title="Remove the advanced crawler?"
          detail={
            <>
              <p>Frees {formatBytes(bytes)}.</p>
              <p className="mt-2">
                Until you install it again, audits, the knowledge base and llms.txt read raw HTML only, so content a page
                builds with JavaScript is missed. Installing it again (here or from System status) downloads a few
                hundred MB.
              </p>
            </>
          }
          confirmLabel="Remove the crawler"
          busy={busy}
          onConfirm={() => void remove()}
          onCancel={closeConfirm}
        />
      )}
    </Panel>
  );
}
