// Shared set-up for the tool tests (imported, not run on its own): a scratch data folder with a
// REAL PGlite, no AI or DataForSEO key, saved audit runs in three Brains, a fake run reporter that
// records what a tool pushes, and the budget check every result must pass.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-tools-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) {
  delete process.env[key];
}

const { pg } = await import("../../../db/pg");
export const db = (await pg())!;
assert.ok(db, "PGlite should start in the scratch folder");

const { saveHistory } = await import("../../../history/store");
const { auditMetaOf } = await import("../../../history/meta");
const { demoAuditReport } = await import("../../../audit/demo");
const servicesModule = await import("../services");
export const { services } = servicesModule;

/**
 * Saved runs off: the DataForSEO tools file every real run in the page's History and answer a repeat
 * of it free (../saved), and every tool test file shares this one database — so a lookup one test
 * paid for would answer another test's identical lookup from its saved copy, with no card and no
 * service call. Tests stub DataForSEO as set up through the overrides below, so they get this by
 * default and every lookup pays, as their checks expect. history.test.ts turns it back on by passing
 * the real History functions (and deletes the rows it made).
 */
export const NO_SAVED_RUNS = {
  listRunHistory: async () => [],
  saveRunHistory: async () => "not-saved",
  pruneRunHistory: async () => undefined,
};

/** services.ts setToolServiceOverrides, with NO_SAVED_RUNS under whatever a test passes; null restores all. */
export function setToolServiceOverrides(overrides: Parameters<typeof servicesModule.setToolServiceOverrides>[0]): void {
  servicesModule.setToolServiceOverrides(overrides === null ? null : { ...NO_SAVED_RUNS, ...overrides });
}

// audit_start and llms_txt_generate resolve a target they did not get from the chat's own property
// (lib/http/publicUrl checkPublicUrl): every test host "resolves" to a public address, with no DNS.
// A test that needs another answer sets its own hooks (and puts these back).
export const PUBLIC_DNS = { resolve: async () => [{ address: "93.184.215.14", family: 4 }] };
(await import("../../../http/publicUrl")).setPublicUrlTestHooks(PUBLIC_DNS);
const { summaryForModel, TOOL_RESULT_LIMIT } = await import("../../agent/loop");

after(async () => {
  setToolServiceOverrides(null);
  // Saves hand work to the Brain on a timer; let it finish before the database goes.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await db.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

export type AuditReport = import("../../../audit/types").AuditReport;
import type { ToolContext, ToolResult, ToolSummary } from "../types";
import type { RunArtifact, RunConfirm } from "../../agent/protocol";

/* ───────────────────────────── a fake run ───────────────────────────── */

export interface ReportLog {
  statuses: { text: string; done?: number; total?: number }[];
  artifacts: (Omit<RunArtifact, "id"> & { id?: string })[];
  confirms: Omit<RunConfirm, "id" | "tool">[];
}

/**
 * A ToolReporter that records everything and answers confirms with `answer` (the user's Approve or
 * Skip). `canAsk: false` is the reporter of a legacy stream without cards: no card can be shown
 * there, and the run answers every confirm no (pass `false`).
 */
export function reporter(answer: boolean | ((c: Omit<RunConfirm, "id" | "tool">) => boolean) = true, opts: { canAsk?: boolean } = {}) {
  const log: ReportLog = { statuses: [], artifacts: [], confirms: [] };
  const report = {
    ...(opts.canAsk === false ? { canAsk: false } : {}),
    status(text: string, done?: number, total?: number) {
      log.statuses.push({ text, done, total });
    },
    artifact(a: Omit<RunArtifact, "id"> & { id?: string }) {
      log.artifacts.push(a);
    },
    async confirm(c: Omit<RunConfirm, "id" | "tool">) {
      log.confirms.push(c);
      return typeof answer === "function" ? answer(c) : answer;
    },
  };
  return { report, log };
}

let runs = 0;
/** A chat about kelmio.example (its Brain and its Search Console property), in a fresh run. */
export function ctxFor(over: Partial<ToolContext> = {}): ToolContext {
  return {
    siteUrl: "sc-domain:kelmio.example",
    property: "kelmio.example",
    demo: false,
    scope: "kelmio.example",
    conversationId: "conv-tools-test",
    runId: `run-${++runs}`,
    ...over,
  };
}

/* ───────────────────────────── budgets ───────────────────────────── */

/**
 * What a result costs the model: the whole summary within the old route's 4 000-character cut, so
 * the run's fitter (lib/ai/agent/loop summaryForModel, 6 000) never has to drop a row or the note.
 */
export function assertWithinBudget(result: ToolResult, label = result.summary.headline): void {
  const json = JSON.stringify(result.summary);
  assert.ok(json.length <= 4000, `${label}: summary JSON is ${json.length} chars`);
  assert.equal(summaryForModel(result.summary), json, `${label}: the run sends it whole`);
  assert.ok(result.summary.headline.length <= 300, `${label}: headline is ${result.summary.headline.length} chars`);
}

/**
 * The budget of a deep research result (lib/ai/tools/rows): its note carries the top 30-50
 * rows, so it is sized to the run's own cap (loop TOOL_RESULT_LIMIT, 6 000), and the run still sends it whole, never dropping a row or cutting the note.
 */
export function assertFitsModel(result: ToolResult, label = result.summary.headline): void {
  const json = JSON.stringify(result.summary);
  assert.ok(json.length <= TOOL_RESULT_LIMIT, `${label}: summary JSON is ${json.length} chars`);
  assert.equal(summaryForModel(result.summary), json, `${label}: the run sends it whole`);
  assert.ok(result.summary.headline.length <= 300, `${label}: headline is ${result.summary.headline.length} chars`);
}

export const isSkip = (summary: ToolSummary) => /^Skipped: /.test(summary.headline);

/* ───────────────────────────── saved audits ───────────────────────────── */

/** A saved-shaped (non-demo) report for `domain`, as big as a real 300-page run. */
export function auditReport(domain: string, generatedAt: string, health = 80): AuditReport {
  const r = demoAuditReport(domain) as AuditReport;
  return { ...r, target: domain, siteUrl: null, demo: false, generatedAt, siteHealth: health };
}

export async function saveRun(domain: string, scope: string, generatedAt: string, health = 80): Promise<string> {
  const report = auditReport(domain, generatedAt, health);
  return saveHistory({
    tool: "audit",
    query: domain,
    engine: null,
    title: domain,
    subtitle: `Health ${report.siteHealth}`,
    dedupe: false,
    data: { report, config: null },
    scope,
    meta: auditMetaOf(report),
  });
}

/** kelmio.example twice in its own Brain, other.com in ITS own Brain, x-site.example in a third one. */
export const seeded = {
  kelmioOld: await saveRun("kelmio.example", "kelmio.example", "2026-09-01T10:00:00.000Z", 74),
  kelmioNew: await saveRun("kelmio.example", "kelmio.example", "2026-10-01T10:00:00.000Z", 82),
  otherOwn: await saveRun("other.com", "other.com", "2026-09-20T10:00:00.000Z", 60),
  thirdBrain: await saveRun("x-site.example", "third.com", "2026-09-25T10:00:00.000Z", 50),
};
