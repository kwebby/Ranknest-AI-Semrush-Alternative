"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { RotateCw, X } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import type { RestoreResult } from "@/lib/backup/types";
import { backupApi, writeLocalStorage } from "./api";
import { mergeIntoApiKeysCache } from "./ApiKeysSection";
import { Button, formatDateTime } from "./ui";

/**
 * Mounted once in the app shell. Renders nothing on a normal launch.
 *
 * On load it:
 *  1. pings GET /api/backup once — that call starts the backup scheduler, so scheduled
 *     backups run (and catch up) whenever the app is open, not only after someone opens
 *     Settings;
 *  2. asks GET /api/backup/restore/result whether the launcher just swapped in a restore. If
 *     so it shows the outcome once, and after a successful restore writes the restored
 *     browser-side preferences (theme, chat toggles, audit defaults…) back into
 *     localStorage — the server cannot — and, when settings were restored, the restored
 *     keys into the API-keys form cache (or that form would show, and a Save would write
 *     back, the keys from before the restore). Dismissing the banner clears the result (DELETE).
 *
 * Both are applied at most once per restore (keyed by the result's time), so a banner left
 * open across reloads never overwrites changes made since. The pages already on screen read
 * their preferences when they mounted, before the restored ones arrived, so the banner offers
 * a reload when any preference actually changed.
 */

const APPLIED_KEY = "ranknest.restore.clientApplied";

/** A safety folder's name as scripts/launcher/restore-swap.cjs writes it: a name, never a path. */
const SAFETY_DIR_RE = /^before-restore-[\w.-]+$/;

function joinPath(dir: string, leaf: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${leaf}`;
}

export function BackupNotices() {
  const [result, setResult] = useState<RestoreResult | null>(null);
  const [needsReload, setNeedsReload] = useState(false);

  useEffect(() => {
    let alive = true;
    void backupApi.overview().catch(() => null);
    void backupApi
      .restoreResult()
      .then(({ result: r, client, apiKeysForForm }) => {
        if (!alive || !r) return;
        const prefs = client && Object.keys(client).length ? client : null;
        const keys = apiKeysForForm && Object.keys(apiKeysForForm).length ? apiKeysForForm : null;
        if (r.ok && (prefs || keys)) {
          let already = false;
          try {
            already = window.localStorage.getItem(APPLIED_KEY) === r.at;
          } catch {}
          if (!already) {
            let changed = false;
            if (prefs) {
              try {
                changed = Object.entries(prefs).some(([k, v]) => window.localStorage.getItem(k) !== v);
              } catch {}
              writeLocalStorage(prefs, "replace");
            }
            if (keys) mergeIntoApiKeysCache(keys);
            try {
              window.localStorage.setItem(APPLIED_KEY, r.at);
            } catch {}
            if (changed) setNeedsReload(true);
          }
        }
        setResult(r);
      })
      .catch(() => null);
    return () => {
      alive = false;
    };
  }, []);

  if (!result) return null;

  const dismiss = () => {
    setResult(null);
    void backupApi.dismissRestoreResult().catch(() => null);
  };

  // The swap failed AND putting everything back failed: part of the user's previous data
  // now lives only in the safety folder, which Storage & cleanup would otherwise offer to delete.
  const stranded = !result.ok && !!result.safetyDir;
  const safetyDir = result.safetyDir && SAFETY_DIR_RE.test(result.safetyDir) ? result.safetyDir : null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[var(--float-top,52px)] z-[70] flex justify-center px-4">
      <div
        role={result.ok ? "status" : "alert"}
        className={`rn-dialog pointer-events-auto flex w-full max-w-xl items-start gap-2.5 p-4 text-xs leading-[18px] ${result.ok ? "" : "!border-bad"}`}
      >
        <StatusMark tone={result.ok ? "ok" : "bad"} className="mt-[3px] shrink-0 leading-none">
          <span className="sr-only">{result.ok ? "Done:" : "Problem:"}</span>
        </StatusMark>
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {result.ok ? (
            <>
              <p className="text-[13px] font-semibold leading-5 text-ink">
                Restored your backup{result.backupCreatedAt ? ` from ${formatDateTime(result.backupCreatedAt)}` : ""}.
              </p>
              <p className="mt-0.5 text-ink2">
                Your previous data is kept as a safety copy.{" "}
                <Link href="/settings/storage" onClick={dismiss} className="font-medium text-acc-ink hover:underline">
                  Storage &amp; cleanup
                </Link>{" "}
                can remove it.
              </p>
              {needsReload && (
                <Button onClick={() => window.location.reload()} className="mt-2.5">
                  <RotateCw aria-hidden /> Reload to apply your preferences
                </Button>
              )}
            </>
          ) : stranded ? (
            <>
              <p className="text-[13px] font-semibold leading-5 text-ink">
                The restore couldn&apos;t be undone completely. Some of your previous data is in{" "}
                <span className="break-all">{result.safetyDir}</span>.
              </p>
              {result.error && <p className="mt-0.5 text-ink2">{result.error}</p>}
              <p className="mt-1 font-medium text-ink">
                Keep that folder until you&apos;ve got back what you need. Don&apos;t remove it under Storage &amp; cleanup.
              </p>
              {safetyDir && (
                <p className="mt-1 text-ink2">
                  It&apos;s inside your data folder, whose address is in{" "}
                  <Link href="/settings/storage" className="font-medium text-acc-ink hover:underline">
                    Storage &amp; cleanup
                  </Link>
                  .
                </p>
              )}
            </>
          ) : (
            <>
              <p className="text-[13px] font-semibold leading-5 text-ink">
                The restore didn&apos;t finish. Your previous data is untouched.
              </p>
              {result.error && <p className="mt-0.5 text-ink2">{result.error}</p>}
            </>
          )}
        </div>
        <Button variant="quiet" size="sm" className="rn-btn-icon -mr-1 -mt-1" onClick={dismiss} aria-label="Dismiss" title="Dismiss">
          <X aria-hidden />
        </Button>
      </div>
    </div>
  );
}
