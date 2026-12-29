"use client";

import { useState } from "react";
import { Check, ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { toExportRows, type Column } from "@/components/ui/DataTable";
import { downloadCsv, exportToSheets } from "@/lib/export";

/**
 * "Export [CSV] [Google Sheets]", beside every report table's heading.
 *
 * CSV is generated in the browser and downloaded immediately; Sheets round-trips
 * through /api/gsc/export/sheets (the Google token stays server-side) and then
 * opens the new spreadsheet in a tab, leaving an "Open sheet" link behind.
 *
 * The icons are inline SVG (not lucide) because the CSV glyph carries the literal "CSV"
 * label and the Sheets one is in Google's brand colours.
 */

type Status = "idle" | "loading" | "done" | "error";

function CsvIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden>
      <path
        d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M14 2v6h6" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <text
        x="12"
        y="18"
        textAnchor="middle"
        fontSize="6.5"
        fontWeight="700"
        fill="currentColor"
      >
        CSV
      </text>
    </svg>
  );
}

function SheetsIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z" fill="#0F9D58" />
      <path d="M14 2v6h6l-6-6z" fill="#0a8043" />
      <rect x="7.3" y="11" width="9.4" height="7.2" rx="0.6" fill="#fff" />
      <path
        d="M7.3 13.4h9.4M7.3 15.8h9.4M10.4 11v7.2M13.6 11v7.2"
        stroke="#0F9D58"
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function ExportButtons<T>({
  name,
  columns,
  rows,
}: {
  name: string;
  columns: Column<T>[];
  rows: T[];
}) {
  const [status, setStatus] = useState<Status>("idle");
  const [sheetUrl, setSheetUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onCsv = () => {
    const { headers, data } = toExportRows(columns, rows);
    downloadCsv(name, headers, data);
  };

  const onSheets = async () => {
    setStatus("loading");
    setError(null);
    try {
      const { headers, data } = toExportRows(columns, rows);
      const url = await exportToSheets(name, headers, data);
      setSheetUrl(url);
      setStatus("done");
      window.open(url, "_blank", "noopener");
    } catch (err) {
      const code = (err as Error).message;
      setError(
        code === "not_connected"
          ? "Connect Google first."
          : code === "needs_scope"
            ? "Reconnect Google for Sheets access."
            : "Sheets export failed.",
      );
      setStatus("error");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "done" && sheetUrl && (
        <a
          href={sheetUrl}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 rounded text-xs font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
        >
          Open sheet <ExternalLink aria-hidden className="h-3 w-3" />
        </a>
      )}

      {status === "error" && error && (
        <span role="alert" className="flex items-center gap-1 text-xs text-ink">
          <TriangleAlert aria-hidden className="h-3.5 w-3.5 text-bad" /> {error}
        </span>
      )}

      <span className="text-[11px] text-ink2">Export</span>
      <button type="button" onClick={onCsv} disabled={!rows.length} title="Download as CSV" className="rn-btn rn-btn-sm">
        <CsvIcon /> CSV
      </button>
      <button
        type="button"
        onClick={onSheets}
        disabled={!rows.length || status === "loading"}
        aria-busy={status === "loading" || undefined}
        title="Export to Google Sheets"
        className="rn-btn rn-btn-sm"
      >
        {status === "loading" ? (
          <LoaderCircle className="animate-spin motion-reduce:animate-none" />
        ) : status === "done" ? (
          <Check className="text-acc-ink" />
        ) : (
          <SheetsIcon />
        )}
        {status === "loading" ? "Exporting…" : "Google Sheets"}
      </button>
    </div>
  );
}
