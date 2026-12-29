/**
 * What the newest client report of a run decided — its featured issues in order, with impact and
 * effort — so the CSV pack made afterwards can carry the same priorities. Read from the PDF's
 * Library row (generate.ts keeps them in its meta as `findings`); a deleted report no longer
 * counts.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import type { AiFindingRank } from "./csvpack";

const IMPACTS = new Set(["high", "medium", "low"]);
const EFFORTS = new Set(["small", "medium", "large"]);

export async function latestAiFindings(runId: string): Promise<AiFindingRank[] | null> {
  const db = await pg();
  if (!db || !runId) return null;
  try {
    const { rows } = await db.query<{ findings: unknown; writer: unknown }>(
      `SELECT meta->'findings' AS findings, meta->>'writer' AS writer
         FROM library_items
        WHERE origin = 'audit' AND source_kind = 'audit' AND source_id = $1 AND kind = 'pdf'
          AND deleted_at IS NULL AND meta->>'report' = 'audit-client'
        ORDER BY created_at DESC
        LIMIT 1`,
      [runId],
    );
    const row = rows[0];
    // Only an AI-written report adds a judgement; the built-in one merely restates severity.
    if (!row || row.writer !== "ai" || !Array.isArray(row.findings)) return null;
    const out: AiFindingRank[] = [];
    for (const f of row.findings as Record<string, unknown>[]) {
      if (!f || typeof f.hintId !== "string" || !IMPACTS.has(String(f.impact)) || !EFFORTS.has(String(f.effort))) continue;
      out.push({ hintId: f.hintId, impact: f.impact as AiFindingRank["impact"], effort: f.effort as AiFindingRank["effort"] });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}
