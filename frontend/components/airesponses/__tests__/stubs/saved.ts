// lib/geo/brandperf-saved, over ./history: the strict reads that decide whether someone pays. A test can
// pause them or make them fail. The real ones are tested on a real database in lib/geo/__tests__/kept.test.ts.
import { brainScopeOf } from "@/lib/brain/scope";
import type { BrandPerfReport } from "@/lib/geo/types";
import { history, type Row } from "./history";

export class SavedUnavailable extends Error {
  constructor(cause: unknown) {
    super("saved_unavailable", { cause });
  }
}

async function find(what: string, match: (row: Row) => boolean, limit: number) {
  history.looks.push(what);
  if (history.unreadable?.(what)) throw new SavedUnavailable(new Error("the database is down"));
  // What's there when it's asked, as in a database. A report saved while it waits isn't in the answer.
  const rows = structuredClone(history.rows.filter((row) => row.tool === "brandperf" && match(row)).slice(0, limit));
  if (history.looking) await history.looking;
  return rows.map((row) => ({ id: row.id, savedAt: row.createdAt, scope: row.scope, meta: row.meta, report: (row.data as { report: BrandPerfReport }).report }));
}

export const savedReports = (query: string, scope: string, limit = 1) => find("reports", (row) => row.query === query && row.scope === brainScopeOf(scope), limit);
export const savedReportsOfSite = (domain: string, scope: string, limit = 1) => find("site", (row) => row.query.startsWith(`${domain}::`) && row.scope === brainScopeOf(scope), limit);
export const savedElsewhere = async (query: string, scope: string) => (await find("elsewhere", (row) => row.query === query && row.scope !== brainScopeOf(scope), 1)).length > 0;
export const savedByJob = async (jobId: string) => (await find("job", (row) => row.meta?.jobId === jobId, 1))[0] ?? null;
