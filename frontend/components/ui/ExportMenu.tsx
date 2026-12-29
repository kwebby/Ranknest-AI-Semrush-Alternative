"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Download, ExternalLink, FileSpreadsheet, LoaderCircle, TriangleAlert } from "lucide-react";
import { downloadCsv, exportToSheets, type ExportRow } from "@/lib/export";

/**
 * The "Export ▾" split button that sits on every report table.
 *
 * `getData` is called lazily on click so the (sometimes large) row set is only
 * materialised when the user actually exports.
 */

type Status = { kind: "loading" } | { kind: "ok"; url: string } | { kind: "err"; msg: string };

const ERRORS: Record<string, string> = {
  not_connected: "Connect Google in Properties to export to Sheets.",
  needs_scope: "Reconnect Google to grant Sheets access.",
};

export function ExportMenu({
  name,
  getData,
  disabled,
  csvHref,
  sheetsLabel = "Google Sheets",
}: {
  name: string;
  /** May be async: a table paged on the server loads every row for the export. */
  getData: () => { headers: string[]; rows: ExportRow[] } | Promise<{ headers: string[]; rows: ExportRow[] }>;
  disabled?: boolean;
  /** A route that streams the whole file: for a table too large to load into the page. */
  csvHref?: string;
  /** Sheets is limited to what a page can send: say so here when that isn't every row. */
  sheetsLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // The menus hang from the button's right edge, unless that would cut them off on the left.
  const [toLeft, setToLeft] = useState(false);
  const side = toLeft ? "left-0" : "right-0";

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const toSheets = async () => {
    setOpen(false);
    setStatus({ kind: "loading" });
    try {
      const { headers, rows } = await getData();
      const url = await exportToSheets(name, headers, rows);
      setStatus({ kind: "ok", url });
      window.open(url, "_blank", "noopener");
    } catch (e) {
      setStatus({ kind: "err", msg: (e as Error).message });
    }
  };

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        onClick={() => {
          const box = ref.current?.getBoundingClientRect(), page = ref.current?.closest("main")?.getBoundingClientRect();
          if (box) setToLeft(box.right - 260 < (page?.left ?? 0));
          setOpen((o) => !o);
          setStatus(null);
        }}
        disabled={disabled}
        aria-expanded={open}
        className="rn-btn rn-btn-sm"
      >
        <Download /> Export <ChevronDown />
      </button>

      {open && (
        <div className={`rn-pop absolute ${side} z-50 mt-1 w-48`}>
          {csvHref ? (
            <a href={csvHref} download onClick={() => setOpen(false)} className="rn-pop-item">
              <Download className="h-3.5 w-3.5" /> Download CSV
            </a>
          ) : (
          <button
            onClick={async () => {
              setOpen(false);
              try {
                const { headers, rows } = await getData();
                downloadCsv(name, headers, rows);
              } catch (e) {
                setStatus({ kind: "err", msg: (e as Error).message });
              }
            }}
            className="rn-pop-item"
          >
            <Download className="h-3.5 w-3.5" /> Download CSV
          </button>
          )}
          <button
            onClick={toSheets}
            className="rn-pop-item"
          >
            <FileSpreadsheet className="text-[#188038] dark:text-[#5bb974]" /> {sheetsLabel}
          </button>
        </div>
      )}

      {status && (
        <div role="status"
          className={`rn-pop absolute ${side} z-50 mt-1 w-64 gap-2 p-3 text-xs`}>
          {status.kind === "loading" && (
            <span className="flex items-center gap-2 text-ink2">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> Creating Google Sheet…
            </span>
          )}
          {status.kind === "ok" && (
            <a
              href={status.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setStatus(null)}
              className="flex items-center gap-2 font-semibold text-acc-ink"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Open Google Sheet ↗
            </a>
          )}
          {status.kind === "err" && (
            <span className="flex items-start gap-2 text-danger">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {ERRORS[status.msg] || "Couldn’t create the sheet — try again."}
            </span>
          )}
          {status.kind !== "loading" && (
            <button onClick={() => setStatus(null)} className="self-start text-[11px] text-ink3 hover:text-ink">
              Dismiss
            </button>
          )}
        </div>
      )}
    </div>
  );
}
