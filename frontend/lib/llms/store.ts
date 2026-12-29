/**
 * Persistence for generated llms.txt files.
 *
 * Generation used to be entirely ephemeral — the doc lived in an in-memory job that a
 * restart discarded, so there was no way to see what you had generated, re-download it,
 * or refresh it. Every run is now written to history (`dedupe: false`), which gives both
 * a card per domain (the newest run) and the full run history behind it.
 *
 * The original job input is stored alongside the doc so a "sync" can reproduce the run
 * without the user re-entering anything.
 *
 * Server-only.
 */

import {
  getHistoryEntry,
  listHistory,
  pruneToolHistory,
  saveHistory,
  updateHistoryData,
} from "@/lib/history/store";
import { brainScopeOf } from "@/lib/brain/scope";
import type { LlmsDoc, LlmsJobInput } from "./types";

/** Keep this many runs per domain — a doc with thousands of pages is not small. */
const KEEP_PER_DOMAIN = 10;

export interface LlmsSchedule {
  /** Regenerate once a day. Only runs while the app is open — see `runDueLlmsSchedules`. */
  daily: boolean;
  /** ISO timestamp of the last automatic or manual run. */
  lastRunAt: string;
}

export interface LlmsSavedRecord {
  doc: LlmsDoc;
  input: LlmsJobInput;
  schedule: LlmsSchedule;
}

/** One card in the UI: the newest run for a domain, plus how many runs exist. */
export interface LlmsSavedSummary {
  id: string;
  domain: string;
  savedAt: string;
  pages: number;
  totalUrls: number;
  source: string;
  aiEnhanced: boolean;
  siteName: string;
  schedule: LlmsSchedule;
  /** How many stored runs this domain has, including this one. */
  runs: number;
}

const DEFAULT_SCHEDULE: LlmsSchedule = { daily: false, lastRunAt: "" };

/**
 * The Brain a doc belongs to: the connected property it was built for when there is one,
 * otherwise `fallback` — the Brain selected when the user started it, or for a refresh the
 * Brain the doc's earlier run was filed in.
 */
export const llmsScope = (input: Pick<LlmsJobInput, "siteUrl">, fallback: string): string =>
  input.siteUrl ? brainScopeOf(input.siteUrl) : brainScopeOf(fallback);

/** How a run came about; a scheduled refresh says so on its history row. */
export type LlmsTrigger = "member" | "schedule";

/**
 * Persist one generated doc.
 *
 * `schedule` is carried forward from the domain's previous run unless overridden, so
 * turning on the daily refresh survives every regeneration.
 *
 * `scope` is required because generation outlives its request: by the time the doc is saved
 * there is no selected-property cookie for saveHistory to read, so the caller fixes the Brain
 * (llmsScope) while it still knows.
 */
export async function saveLlmsDoc(
  doc: LlmsDoc,
  input: LlmsJobInput,
  schedule: Partial<LlmsSchedule> | undefined,
  run: { scope: string; trigger?: LlmsTrigger },
): Promise<string> {
  const previous = await latestForDomain(doc.domain);
  const merged: LlmsSchedule = {
    ...DEFAULT_SCHEDULE,
    ...(previous?.record.schedule ?? {}),
    ...schedule,
    lastRunAt: schedule?.lastRunAt ?? new Date().toISOString(),
  };

  const id = await saveHistory({
    tool: "llms",
    query: doc.domain,
    engine: doc.source,
    title: doc.siteName || doc.domain,
    subtitle:
      `${doc.pages.length} pages · ${doc.source}${doc.aiEnhanced ? " · AI" : ""}` +
      `${run.trigger === "schedule" ? " · daily refresh" : ""}`,
    dedupe: false,
    data: { doc, input, schedule: merged } satisfies LlmsSavedRecord,
    scope: run.scope,
    // The daily refresh keeps the doc current; it is not the user building one today.
    trigger: run.trigger === "schedule" ? "auto" : "member",
  });
  await pruneToolHistory("llms", doc.domain, KEEP_PER_DOMAIN, run.scope);
  return id;
}

async function readRecord(id: string): Promise<LlmsSavedRecord | null> {
  try {
    const entry = await getHistoryEntry(id);
    const data = entry?.data as LlmsSavedRecord | null;
    return data?.doc ? data : null;
  } catch {
    return null;
  }
}

/** The newest stored run for a domain, or null. */
export async function latestForDomain(
  domain: string,
): Promise<{ id: string; savedAt: string; record: LlmsSavedRecord } | null> {
  try {
    const rows = (await listHistory("llms", 200)).filter((r) => r.query === domain);
    if (!rows.length) return null;
    const record = await readRecord(rows[0].id);
    return record ? { id: rows[0].id, savedAt: rows[0].createdAt, record } : null;
  } catch {
    return null;
  }
}

export async function getLlmsRecord(id: string): Promise<LlmsSavedRecord | null> {
  return readRecord(id);
}

/** A stored run together with the Brain it was filed in — what a refresh needs to stay there. */
export async function getLlmsEntry(id: string): Promise<{ record: LlmsSavedRecord; scope: string } | null> {
  try {
    const entry = await getHistoryEntry(id);
    const data = entry?.data as LlmsSavedRecord | null;
    return data?.doc ? { record: data, scope: entry?.scope ?? "" } : null;
  } catch {
    return null;
  }
}

/**
 * One summary per domain (newest run wins) — the card list.
 *
 * Summaries deliberately avoid loading each doc's `pages` array; only the newest row per
 * domain is read in full, because a 2,000-page doc is megabytes and the card only needs
 * counts.
 */
export async function listLlmsSaved(): Promise<LlmsSavedSummary[]> {
  let rows;
  try {
    rows = await listHistory("llms", 200);
  } catch {
    return [];
  }

  const runsPerDomain = new Map<string, number>();
  for (const row of rows) runsPerDomain.set(row.query, (runsPerDomain.get(row.query) ?? 0) + 1);

  const seen = new Set<string>();
  const out: LlmsSavedSummary[] = [];
  for (const row of rows) {
    if (seen.has(row.query)) continue;
    seen.add(row.query);
    const record = await readRecord(row.id);
    if (!record) continue;
    out.push({
      id: row.id,
      domain: row.query,
      savedAt: row.createdAt,
      pages: record.doc.pages.length,
      totalUrls: record.doc.totalUrls,
      source: record.doc.source,
      aiEnhanced: record.doc.aiEnhanced,
      siteName: record.doc.siteName || row.query,
      schedule: { ...DEFAULT_SCHEDULE, ...record.schedule },
      runs: runsPerDomain.get(row.query) ?? 1,
    });
  }
  return out;
}

/**
 * Flip the daily flag for a domain.
 *
 * Updates the newest row IN PLACE — writing a new row would make a settings toggle look
 * like another generation run and inflate the run count on the card.
 */
export async function setLlmsSchedule(domain: string, daily: boolean): Promise<boolean> {
  const latest = await latestForDomain(domain);
  if (!latest) return false;
  const next: LlmsSavedRecord = {
    ...latest.record,
    schedule: {
      daily,
      lastRunAt: latest.record.schedule?.lastRunAt || new Date().toISOString(),
    },
  };
  return updateHistoryData(latest.id, next);
}
