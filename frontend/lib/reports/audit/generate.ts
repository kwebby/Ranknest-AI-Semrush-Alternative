/**
 * Make an audit's client deliverables and file them in the Library:
 *
 *   generateAuditReport   run → digest → narrative (AI, or built in) → HTML → render doc →
 *                         printPdf → Library item (PDF, its cover image, the narrative and the
 *                         directions in its meta) → the render doc removed
 *   generateAuditCsvPack  run → zip of CSVs → Library item
 *
 * Both are plain server functions: the routes call them (the PDF inside a job), and AI chat can
 * call them the same way with the scope it captured. Nothing here reads the request: the caller
 * passes the Brains the run may be read from (`scope`, as lib/audit/runs takes it — required, and
 * never null: null would mean every Brain), the Brain the file is filed under (`libraryScope`) and
 * the selected property (the Library item's property).
 *
 * The Brand Voice a report wears ("This site's brand") and writes in (the Brand Voice tone) is the
 * AUDITED domain's own (siteBrandFor), never the selected property's: a prospect audited while a
 * client is selected gets no brand rather than that client's.
 *
 * Without a browser to print with, printPdf cannot print: the report fails with
 * pdf_unavailable and keeps its render document, so the user can open the HTML report and use
 * the browser's own Save as PDF (POST /api/reports/jobs/<id>/view hands out the link).
 *
 * Server-only.
 */

import { NO_PAGE_READ, readNothing, whyNothingRead } from "@/lib/audit/outcome";
import { getAuditRun, listAuditRuns, type AuditRunDetail, type AuditScope } from "@/lib/audit/runs";
import type { AiProvider } from "@/lib/ai/provider";
import type { BrandBrain } from "@/lib/brand/types";
import { isStoredFile, libraryPath, writeLibraryFile } from "@/lib/library/files";
import { csvPreview, registerLibraryFile, storeLibraryAsset } from "@/lib/library/store";
import { libraryFileUrl, type LibraryItem } from "@/lib/library/types";
import { isPdfError, pdfAvailable, printPdf } from "@/lib/pdf/print";
import { resolveReportBrand, siteBrandFor } from "@/lib/reports/brand/resolve";
import { getReportBrandKit } from "@/lib/reports/brand/store";
import { defaultBrandSource, kitIsSet } from "@/lib/reports/brand/types";
import { createRenderDoc, deleteRenderDoc } from "@/lib/reports/docs";
import type { ReportJobItem, ReportStep } from "@/lib/reports/jobs";
import { buildCsvPack, type AiFindingRank } from "./csvpack";
import { normalizeDomain } from "@/lib/audit/domain";
import { enginesBrief } from "@/components/reports/engines/compute";
import { buildDigest, type AuditDigest, type PreviousRun, type SearchEnginesDigest } from "./digest";
import { defaultDirections, sanitizeDirections, type ReportDirections } from "./directions";
import { latestAiFindings } from "./latest";
import { NarrativeError, writeNarrative, type AuditNarrative, type NarrativeResult } from "./narrative";
import { renderAuditReportHtml } from "./template";

export class ReportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 500,
    readonly extra: { htmlFallback?: boolean; canUseBuiltIn?: boolean; docId?: string } = {},
  ) {
    super(message);
    this.name = "ReportError";
  }
}

/** The Brains a run may be read from: one or several, never null (every Brain). */
export type RunScope = Exclude<AuditScope, null>;

export interface GenerateAuditReportInput {
  runId: string;
  directions: ReportDirections;
  /** The Brains the run may be read from. Required: a missing scope is refused, never "every Brain". */
  scope: RunScope;
  /** The Brain the PDF is filed under (the one selected when the work started). Default: the run's. */
  libraryScope?: string | null;
  /**
   * The property selected in the header: the Library item's property, and the profile tried first
   * for "This site's brand" when it is the audited domain. Never the brand of another domain.
   */
  property?: string | null;
  /** The run, when the caller already read it (the route does, to check its scope). */
  run?: AuditRunDetail | null;
  override?: { provider: AiProvider; model: string } | null;
  onStep?: (step: ReportStep) => void;
  signal?: AbortSignal;
  /** The cover date. Default: now. */
  madeAt?: string;
  /**
   * Where the Search engines section comes from (Google and Bing for the audited site's property).
   * Default: the app's own reads, which ask nothing unless a Bing key is saved and matches the site.
   * null leaves the section out.
   */
  searchEngines?: SearchEnginesSource | null;
}

/** Google and Bing for one Search Console property, as the client report says them, or null without Bing. */
export type SearchEnginesSource = (property: string) => Promise<SearchEnginesDigest | null>;

/** The audited site's own property: the first candidate (selected, then the run's) that is its domain. */
export function auditedProperty(domain: string, candidates: readonly (string | null | undefined)[]): string | null {
  const want = normalizeDomain(domain);
  if (!want) return null;
  for (const c of candidates) if (c && normalizeDomain(c) === want) return c;
  return null;
}

/**
 * The app's own reads (lib/bing, lib/search). Bing is asked only when a key is saved and one of its
 * sites matches the property; anything that goes wrong leaves the section out.
 */
export const searchEnginesFromApp: SearchEnginesSource = async (property) => {
  const { bingStatus } = await import("@/lib/bing/service");
  if ((await bingStatus(property)).state !== "ok") return null;
  const { getEngineReport, getSearchMetrics } = await import("@/lib/search/service");
  const metrics = await getSearchMetrics(property, "both");
  const report = await getEngineReport(property, "strikers", "both").catch(() => null);
  return enginesBrief(metrics, report?.split ?? null);
};

/** The Search engines section for this run, or null: quietly, whatever the reason. */
async function searchEnginesFor(input: GenerateAuditReportInput, run: AuditRunDetail): Promise<SearchEnginesDigest | null> {
  const source = input.searchEngines === undefined ? searchEnginesFromApp : input.searchEngines;
  if (!source) return null;
  const property = auditedProperty(run.domain, [input.property, run.report.siteUrl]);
  if (!property) return null;
  try {
    return (await source(property)) ?? null;
  } catch {
    return null;
  }
}

export interface GeneratedAuditReport {
  item: ReportJobItem;
  libraryItem: LibraryItem;
  coverUrl: string | null;
  pages: number;
  writer: "ai" | "builtin";
  note: string | null;
  /** Fonts that could not be downloaded: the PDF used the system font (fontFallbackNote says so). */
  missingFonts: string[];
}

/** "6 Oct 2026". */
function shortDate(iso: string): string {
  const t = Date.parse(iso);
  return new Date(Number.isFinite(t) ? t : Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** The scope as lib/audit/runs takes it, or a refusal: null or nothing would read every Brain. */
function requireScope(scope: unknown): RunScope {
  if (typeof scope === "string") return scope;
  if (Array.isArray(scope) && scope.every((s) => typeof s === "string")) return scope as string[];
  throw new ReportError("scope_required", "Which property's audits to read was not given.", 400);
}

async function loadRun(runId: string, scope: RunScope, given?: AuditRunDetail | null): Promise<AuditRunDetail> {
  const scopes = requireScope(scope);
  const run = given && given.id === runId ? given : await getAuditRun(runId, scopes);
  if (!run) throw new ReportError("not_found", "That audit is no longer saved. Run it again to make a report.", 404);
  if (readNothing(run.report)) throw new ReportError("nothing_read", `${NO_PAGE_READ}, so there is no report to make. ${whyNothingRead(run.report, run.domain)}`, 422);
  return run;
}

/** The domain's run saved before this one, in the same Brain, with its report when it can be read. */
async function previousOf(run: AuditRunDetail): Promise<PreviousRun | null> {
  try {
    const list = await listAuditRuns({ scope: [run.scope], domain: run.domain, limit: 200 });
    const prev = list.runs.find((r) => r.id === run.id)?.previous ?? null;
    if (!prev) return null;
    const full = await getAuditRun(prev.id, [run.scope]).catch(() => null);
    return {
      savedAt: prev.savedAt,
      report: full?.report ?? null,
      meta: full
        ? null
        : { siteHealth: prev.siteHealth, geoScore: prev.geoScore, pagesCrawled: null, errors: null, warnings: null, notices: null },
    };
  } catch {
    return null;
  }
}

/** Library meta stays well under the Library's 32 KB cap: the bulkiest parts go first if needed. */
function reportMeta(base: Record<string, unknown>, narrative: AuditNarrative): Record<string, unknown> {
  const findings: AiFindingRank[] = narrative.keyFindings.map((f) => ({ hintId: f.hintId, impact: f.impact, effort: f.effort }));
  const attempts: Record<string, unknown>[] = [
    { ...base, findings, narrative },
    { ...base, findings, narrative: { ...narrative, labels: undefined, roadmap: undefined } },
    { ...base, findings },
  ];
  for (const meta of attempts) if (JSON.stringify(meta).length <= 30_000) return meta;
  return { findings };
}

/**
 * The cover image back where the PDF's item points, when it went missing between being stored and
 * being named by the item (Storage & cleanup removes images nothing references). One retry: the
 * item now references the file, so nothing removes it again. True when it is there afterwards.
 */
export async function ensureCoverStored(png: Uint8Array, rel: string): Promise<boolean> {
  const abs = libraryPath(rel);
  if (!abs) return false;
  if (await isStoredFile(abs)) return true;
  try {
    await writeLibraryFile(png, "png", { at: rel });
    return await isStoredFile(abs);
  } catch (err) {
    console.warn("[reports] cover image could not be put back:", (err as Error).message);
    return false;
  }
}

/** Throw the caller's cancel as a ReportError, so a job reads "Stopped." and nothing is saved. */
function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ReportError("canceled", "Stopped.", 499);
}

/**
 * The digest and the look for a report — also what tests use. `site` is the audited domain's own
 * Brand Voice profile (null when it has none): the look for "This site's brand" and the voice for
 * the Brand Voice tone.
 */
export async function prepareAuditReport(input: GenerateAuditReportInput): Promise<{
  run: AuditRunDetail;
  digest: AuditDigest;
  brand: Awaited<ReturnType<typeof resolveReportBrand>>;
  site: BrandBrain | null;
}> {
  const run = await loadRun(input.runId, input.scope, input.run);
  const dir = input.directions;
  const previous = dir.compare ? await previousOf(run) : null;
  const digest = buildDigest(run.report, { domain: run.domain, previous, config: run.config, focus: dir.focus });
  const engines = await searchEnginesFor(input, run);
  if (engines) digest.searchEngines = engines;
  const kit = await getReportBrandKit();
  const site = dir.brandSource === "site" || dir.tone === "brand" ? await siteBrandFor(input.property ?? null, run.domain) : null;
  const brand = await resolveReportBrand(dir.brandSource, { kit, site: dir.brandSource === "site" ? site : null, signal: input.signal });
  if (brand.missingFonts.length) console.warn(`[reports] fonts not available, using the system font: ${brand.missingFonts.join(", ")}`);
  return { run, digest, brand, site };
}

/**
 * Make one client PDF. Two ways to call it:
 *
 *   generateAuditReport({ runId, directions, scope, … })      the route: directions already checked
 *   generateAuditReport(runId, directions, scope, opts?)       AI chat: directions as the model gave
 *                                                              them (partial, unchecked) — they are
 *                                                              sanitized over the kit's defaults
 *
 * Throws ReportError (code, plain message, status; extra.htmlFallback / canUseBuiltIn / docId).
 */
export async function generateAuditReport(input: GenerateAuditReportInput): Promise<GeneratedAuditReport>;
export async function generateAuditReport(
  runId: string,
  directions: unknown,
  scope: RunScope,
  opts?: Omit<GenerateAuditReportInput, "runId" | "directions" | "scope">,
): Promise<GeneratedAuditReport>;
export async function generateAuditReport(
  first: GenerateAuditReportInput | string,
  directions?: unknown,
  scope?: RunScope,
  opts: Omit<GenerateAuditReportInput, "runId" | "directions" | "scope"> = {},
): Promise<GeneratedAuditReport> {
  if (typeof first !== "string") return makeAuditReport({ ...first, scope: requireScope(first.scope) });
  // AI chat passes the scope it captured. Left out, it is refused here rather than read as null,
  // which lib/audit/runs takes to mean every Brain.
  const runScope = requireScope(scope);
  const kit = await getReportBrandKit();
  const base = defaultDirections({ hasPrevious: true, brandSource: defaultBrandSource(kit), pageSize: kit.pageSize });
  const dir = sanitizeDirections(directions, base);
  if (dir.brandSource === "kit" && !kitIsSet(kit)) dir.brandSource = "plain";
  return makeAuditReport({ ...opts, runId: first, directions: dir, scope: runScope });
}

async function makeAuditReport(input: GenerateAuditReportInput): Promise<GeneratedAuditReport> {
  const step = (s: ReportStep) => input.onStep?.(s);
  const dir = input.directions;

  step("reading");
  const { run, digest, brand, site } = await prepareAuditReport(input);
  checkAborted(input.signal);

  step("writing");
  let written: NarrativeResult;
  try {
    written = await writeNarrative(digest, dir, {
      // The audited site's own Brand Voice, or none (formal): never the header property's.
      property: site?.property ?? null,
      override: input.override ?? null,
      signal: input.signal,
    });
  } catch (err) {
    if (err instanceof NarrativeError) {
      if (err.code === "canceled") throw new ReportError("canceled", "Stopped.", 499);
      throw new ReportError(err.code, err.message, err.status, { canUseBuiltIn: true });
    }
    throw err;
  }
  checkAborted(input.signal);

  step("layout");
  const madeAt = input.madeAt ?? new Date().toISOString();
  const html = renderAuditReportHtml(digest, written.narrative, brand, { directions: dir, madeAt });
  const doc = await createRenderDoc(html);
  let keepDoc = false;
  try {
    checkAborted(input.signal);
    step("printing");
    let printed;
    try {
      printed = await printPdf({ docId: doc.docId, pageSize: dir.pageSize, signal: input.signal });
    } catch (err) {
      if (input.signal?.aborted) throw new ReportError("canceled", "Stopped.", 499);
      if (isPdfError(err)) {
        if (err.code === "pdf_unavailable") {
          keepDoc = true;
          // No browser to print with is said as such; a printer that
          // refused or did not answer keeps print.ts's own words ("Restart RanknestAI…"). Either
          // way the HTML report is there to save from a browser.
          const message = pdfAvailable() ? err.message : "PDF printing needs Chrome, Edge, Brave or Chromium on this computer.";
          throw new ReportError("pdf_unavailable", message, 503, { htmlFallback: true, docId: doc.docId });
        }
        throw new ReportError(err.code, err.message, err.code === "timeout" ? 504 : 502);
      }
      throw err;
    }
    checkAborted(input.signal);

    // The cover first, so the item can name it; then the item; then make sure the cover is still
    // there (Storage & cleanup may remove an image nothing referenced in the moment between).
    let coverRel: string | null = null;
    if (printed.coverPng) {
      try {
        coverRel = (await storeLibraryAsset(printed.coverPng, { fileName: "cover.png", mime: "image/png", kind: "image" })).rel;
      } catch (err) {
        console.warn("[reports] cover image not stored:", (err as Error).message);
      }
    }
    const date = shortDate(madeAt);
    const title = dir.clientName ? `${dir.clientName} — ${run.domain} audit ${date}` : `${run.domain} audit ${date}`;
    const registered = await registerLibraryFile({
      buf: printed.pdf,
      fileName: `${run.domain}-audit-${madeAt.slice(0, 10)}.pdf`,
      mime: "application/pdf",
      kind: "pdf",
      title,
      origin: "audit",
      sourceKind: "audit",
      sourceId: run.id,
      scope: input.libraryScope ?? run.scope,
      property: input.property ?? run.report.siteUrl ?? null,
      preview: { pages: printed.pages, ...(coverRel ? { cover: coverRel } : {}) },
      meta: reportMeta(
        {
          report: "audit-client",
          runId: run.id,
          domain: run.domain,
          runSavedAt: run.savedAt,
          madeAt,
          pages: printed.pages,
          brandSource: brand.source,
          brandName: brand.name || null,
          missingFonts: brand.missingFonts,
          writer: written.source,
          model: written.model,
          note: written.note,
          checks: written.checks,
          directions: dir,
        },
        written.narrative,
      ),
    });
    if (coverRel && printed.coverPng) await ensureCoverStored(printed.coverPng, coverRel);
    const coverUrl =
      registered.item.cover ?? (typeof registered.item.preview.coverUrl === "string" ? registered.item.preview.coverUrl : null) ?? (coverRel ? libraryFileUrl(coverRel) : null);
    return {
      item: { id: registered.id, seq: registered.seq ?? 0, url: registered.url, title: registered.item.title, kind: "pdf" },
      libraryItem: registered.item,
      coverUrl,
      pages: printed.pages,
      writer: written.source,
      note: written.note,
      missingFonts: brand.missingFonts,
    };
  } finally {
    if (!keepDoc) await deleteRenderDoc(doc.docId);
  }
}

/* ───────────────────────────── CSV pack ───────────────────────────── */

export interface GeneratedCsvPack {
  item: { id: string; seq: number; url: string; title: string; kind: "zip" };
  libraryItem: LibraryItem;
  files: { name: string; rows: number }[];
  downloadUrl: string;
}

export async function generateAuditCsvPack(input: {
  runId: string;
  scope: RunScope;
  libraryScope?: string | null;
  property?: string | null;
  run?: AuditRunDetail | null;
}): Promise<GeneratedCsvPack> {
  const run = await loadRun(input.runId, input.scope, input.run);
  const aiFindings = await latestAiFindings(run.id);
  const pack = buildCsvPack(run.report, { domain: run.domain, aiFindings });
  const issues = pack.files[0];
  const date = shortDate(run.savedAt);
  const registered = await registerLibraryFile({
    buf: pack.zip,
    fileName: pack.fileName,
    mime: "application/zip",
    kind: "zip",
    title: `${run.domain} audit CSV pack ${date}`,
    origin: "audit",
    sourceKind: "audit",
    sourceId: run.id,
    scope: input.libraryScope ?? run.scope,
    property: input.property ?? run.report.siteUrl ?? null,
    // The card shows issues.csv: its header and first rows, and which files the zip holds.
    preview: { ...csvPreview(issues.headers, issues.rows), file: issues.name, files: pack.files.map((f) => f.name) },
    meta: {
      report: "audit-csv-pack",
      runId: run.id,
      domain: run.domain,
      runSavedAt: run.savedAt,
      fileName: pack.fileName,
      aiRanked: !!aiFindings?.length,
      files: pack.files.map((f) => ({ name: f.name, rows: f.rows.length })),
    },
  });
  return {
    item: { id: registered.id, seq: registered.seq ?? 0, url: registered.url, title: registered.item.title, kind: "zip" },
    libraryItem: registered.item,
    files: pack.files.map((f) => ({ name: f.name, rows: f.rows.length })),
    downloadUrl: libraryFileUrl(registered.rel, { download: true, id: registered.id }),
  };
}

