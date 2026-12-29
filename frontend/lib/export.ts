/**
 * Table export helpers shared by every report screen.
 *
 * CSV is built and downloaded entirely in the browser (no round trip); the Sheets
 * export goes through /api/gsc/export/sheets because it needs the user's Google
 * token, which never reaches the client. The file itself is written by lib/csv.ts, the same
 * writer the server uses for Library CSVs, so a download and a saved copy are byte-identical
 * (BOM, CRLF, quoting and formula neutralising — see that file for why each matters).
 */

import { CSV_MIME, toCsv, type CsvCell, type CsvRow } from "@/lib/csv";

export type ExportCell = CsvCell;
export type ExportRow = CsvRow;

export function downloadCsv(name: string, headers: string[], rows: ExportRow[]): void {
  const blob = new Blob([toCsv(headers, rows)], { type: CSV_MIME });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name.endsWith(".csv") ? name : `${name}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Creates a Google Sheet from the same rows and returns its URL. Throws the API's error code. */
export async function exportToSheets(title: string, headers: string[], rows: ExportRow[]): Promise<string> {
  const res = await fetch("/api/gsc/export/sheets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, headers, rows }),
  });
  const json = (await res.json()) as { url?: string; error?: string };
  if (!res.ok || !json.url) throw new Error(json?.error || "export_failed");
  return json.url;
}

/**
 * Keeps a copy of the same table in the Library (POST /api/library), filed under the property
 * selected in the header. A deliberate action, not a side effect of every download: 25 report
 * tables auto-saving on each click would bury the files a user actually meant to keep.
 * Resolves the stored item's id, its #seq and the URL that serves the file. Throws the API's
 * error code.
 */
export async function saveCsvToLibrary(
  title: string,
  headers: string[],
  rows: ExportRow[],
  opts: { sourceKind?: string; sourceId?: string; origin?: "export" | "audit" | "chat" } = {},
): Promise<{ id: string; seq: number | null; url: string }> {
  const res = await fetch("/api/library", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, headers, rows, origin: opts.origin ?? "export", sourceKind: opts.sourceKind, sourceId: opts.sourceId }),
  });
  const json = (await res.json().catch(() => ({}))) as { id?: string; seq?: number | null; url?: string; error?: string };
  if (!res.ok || !json.id || !json.url) throw new Error(json?.error || "library_save_failed");
  return { id: json.id, seq: json.seq ?? null, url: json.url };
}
