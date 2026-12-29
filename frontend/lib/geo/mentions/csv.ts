/**
 * The Mentions table as a spreadsheet: one set of columns for the streamed CSV (the export route) and for
 * the rows a page sends to Google Sheets. Client-safe. The cells are neutralised and quoted by lib/csv.ts.
 */

import type { CsvRow } from "@/lib/csv";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";
import { ORIGIN_LABEL, type MentionOrigin } from "./types";

/** Everywhere a row was seen. */
export const originsOfRow = (p: MergedPrompt): MentionOrigin[] => p.origins ?? (p.found === "both" ? ["check", "database"] : p.found === "check" ? ["check"] : ["database"]);
export const foundLabel = (p: MergedPrompt): string => originsOfRow(p).map((o) => ORIGIN_LABEL[o]).join(" · ");

export const MENTION_CSV_HEADERS = ["Prompt", "Platform", "Model", "AI volume", "Cites you", "Named", "Position", "Cited URL", "Found by", "New", "First seen", "Last seen", "Excerpt"];

export const mentionCsvRow = (p: MergedPrompt): CsvRow => [
  p.question,
  p.platform,
  p.model,
  p.found === "check" ? "" : p.volume,
  p.cited ? "yes" : "no",
  p.named ? "yes" : "",
  p.position ?? "",
  p.citedUrl,
  foundLabel(p),
  p.isNew ? "yes" : "",
  p.firstFound ?? "",
  p.lastSeen ?? "",
  p.excerpt,
];
