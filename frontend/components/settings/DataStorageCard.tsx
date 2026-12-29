"use client";

import { useEffect, useState } from "react";
import { CODE } from "./primitives";
import { launcherStatus, type LauncherStatus } from "./launcher";
import { Panel } from "./ui";

/**
 * Where the local database, keys, reports and knowledge base live, and how to move them. The folder is
 * chosen when RanknestAI starts (RANKNEST_DATA_DIR, scripts/start.mjs), so moving it is done with the
 * app stopped: a database can't be copied safely while it's open.
 */
export function DataStorageCard({ dir }: { dir?: string }) {
  const [status, setStatus] = useState<LauncherStatus | null>(null);

  useEffect(() => {
    let alive = true;
    launcherStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => {
        /* started without the launcher: the folder below comes from the server */
      });
    return () => {
      alive = false;
    };
  }, []);

  const folder = status?.dataDir ?? dir;
  return (
    <Panel
      title="Data folder"
      description="Everything is stored on this machine: database, API keys, reports, knowledge base."
    >
      <div className="flex flex-col gap-2.5 text-xs leading-[18px] text-ink">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-raise px-2.5 py-2">
          <span className="text-ink2">Folder</span>
          <span className="min-w-0 break-all font-mono text-[11px]">{folder ?? "…"}</span>
          {status?.custom && <span className="rn-tag">Custom location</span>}
        </div>
        <details>
          <summary className="cursor-pointer font-medium text-acc-ink">Move it somewhere else</summary>
          <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-ink2">
            <li>Stop RanknestAI (Ctrl+C in its terminal).</li>
            <li>Copy the whole folder to its new place, such as an external drive.</li>
            <li>
              Add <code className={CODE}>RANKNEST_DATA_DIR=/the/new/folder</code> to <code className={CODE}>.env.local</code> beside{" "}
              <code className={CODE}>package.json</code>.
            </li>
            <li>Start it again. Delete the old folder once everything looks right.</li>
          </ol>
        </details>
        <p className="text-[11px] leading-4 text-ink2">
          Nothing is sent anywhere except to the services whose keys you add, and only when you use them.
        </p>
      </div>
    </Panel>
  );
}
