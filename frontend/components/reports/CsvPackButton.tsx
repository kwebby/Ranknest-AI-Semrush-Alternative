"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, FileSpreadsheet, Loader2, RotateCw } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { ReportRequestError, reportFetch } from "./reportClient";

/**
 * "CSV pack" for one saved audit run: zips issues, the issue × URL to-do list, pages and every
 * other section (POST /api/audit/runs/<id>/csv), files it in the Library and offers the download.
 *
 *   idle     CSV pack
 *   packing  a spinner and "Packing…" (the zip is made on this computer; a big crawl takes seconds)
 *   done     the button becomes the download link, and its Library number ("#12") a link to the
 *            file's own page in the Library
 *   error    the reason in plain words next to a Retry
 *
 * The parent passes its own button class so the control matches the row it sits in, and hears
 * about the Library item through onDone (the audits page shows "Saved to Library").
 */
export function CsvPackButton({
  runId,
  domain,
  className,
  onDone,
}: {
  runId: string;
  domain: string;
  className?: string;
  onDone?: (item: { id: string; seq: number; url: string; title: string; kind: "zip" | "csv" }) => void;
}) {
  const { selected } = useProperty();
  const [state, setState] = useState<"idle" | "packing" | "done" | "error">("idle");
  const [result, setResult] = useState<{ id: string; seq: number; downloadUrl: string; files: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Another run in the same slot (a card reused for a different run) starts fresh.
  useEffect(() => {
    setState("idle");
    setResult(null);
    setError(null);
  }, [runId]);

  const cls = className ?? "rn-btn rn-btn-sm";

  const pack = async () => {
    setState("packing");
    setError(null);
    try {
      const q = selected?.siteUrl ? `?siteUrl=${encodeURIComponent(selected.siteUrl)}` : "";
      const res = await reportFetch<{
        item: { id: string; seq: number; url: string; title: string; kind: "zip" };
        files: { name: string; rows: number }[];
        downloadUrl: string;
      }>(`/api/audit/runs/${encodeURIComponent(runId)}/csv${q}`, { method: "POST", body: {} });
      if (!live.current) return;
      setResult({ id: res.item.id, seq: res.item.seq, downloadUrl: res.downloadUrl, files: res.files.length });
      setState("done");
      onDone?.(res.item);
    } catch (err) {
      if (!live.current) return;
      setError(err instanceof ReportRequestError ? err.message : "The CSV pack could not be made. Try again.");
      setState("error");
    }
  };

  if (state === "done" && result) {
    const saved = result.seq ? `#${result.seq}` : "Library";
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <a href={result.downloadUrl} download className={cls} title={`${result.files} CSV files for ${domain}, saved to the Library${result.seq ? ` as #${result.seq}` : ""}`}>
          <Check className="h-3.5 w-3.5 text-acc-ink" aria-hidden />
          <span>Download CSVs</span>
        </a>
        {/* The id works before the file has its #number (saved while the database was down). */}
        <Link
          href={`/library/item/${encodeURIComponent(result.id)}`}
          className="shrink-0 rounded px-0.5 text-xs font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
          title="Show in Library"
          aria-label={`Show the CSV pack in the Library${result.seq ? ` (#${result.seq})` : ""}`}
        >
          {saved}
        </Link>
      </span>
    );
  }

  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={pack}
        disabled={state === "packing"}
        aria-busy={state === "packing" || undefined}
        className={cls}
        title={`Every table of the ${domain} audit as CSV files in one zip, saved to the Library`}
      >
        {state === "packing" ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
        ) : state === "error" ? (
          <RotateCw className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden />
        )}
        <span>{state === "packing" ? "Packing…" : state === "error" ? "Retry CSVs" : "CSV pack"}</span>
      </button>
      {state === "error" && error && (
        <span role="alert" className="min-w-0 truncate text-[11px] text-bad" title={error}>
          {error}
        </span>
      )}
    </span>
  );
}
