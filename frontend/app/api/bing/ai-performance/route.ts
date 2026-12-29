/**
 * Bing AI Performance (Copilot citations), imported from Bing Webmaster Tools' CSV exports (it has no API):
 *
 *   GET    ?property=                                   → { aiPerformance: AiPerformance | null }
 *   POST   multipart: property, file (one or more), optional from / to (yyyy-mm-dd, for the
 *          pages and queries files, which carry no dates) → { aiPerformance, files: AiFileResult[] }
 *   DELETE JSON {property, kind}                        → { aiPerformance }
 *
 * Each file is recognised by its header row; importing a kind again replaces it. Works without a Bing
 * key: the files come from the user, not from Bing's API.
 */

import { type NextRequest } from "next/server";
import { bingJson } from "@/lib/bing/respond";
import { importAiFiles, readAiPerformance, removeAiKind, type UploadedFile } from "@/lib/bing/service";
import { AI_KINDS, type AiKind } from "@/lib/bing/types";
import { MAX_AI_FILE_BYTES } from "@/lib/bing/aiPerformance";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { refuseCrossSite, refuseCrossSiteUpload } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILES = 10;
/** The most one upload may be: every file at its largest, plus the multipart framing. Checked before the body is read. */
const MAX_UPLOAD_BYTES = MAX_FILES * MAX_AI_FILE_BYTES + 64 * 1024;
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export async function GET(req: NextRequest) {
  const { property, refused } = await siteToRead(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  try {
    return bingJson({ aiPerformance: await readAiPerformance(property) });
  } catch (err) {
    console.error("[bing] reading AI Performance failed:", String((err as Error)?.message ?? err).slice(0, 200));
    return bingJson({ error: "read_failed", message: "The imported AI Performance data couldn't be read. Try again." }, 500);
  }
}

export async function POST(req: NextRequest) {
  const blocked = refuseCrossSiteUpload(req);
  if (blocked) return blocked;
  // Refused from its declared size, before formData() reads the whole body into memory.
  const declared = Number(req.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return bingJson({ error: "too_large", message: `That upload is too big. Import at most ${MAX_FILES} files of up to ${MAX_AI_FILE_BYTES / (1024 * 1024)} MB each.` }, 413);
  }
  const form = await req.formData().catch(() => null);
  if (!form) return bingJson({ error: "bad_form", message: "The upload couldn't be read." }, 400);
  const { property, refused } = await siteToChange(form.get("property"));
  if (refused) return refused;

  const entries = form.getAll("file").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  if (!entries.length) return bingJson({ error: "no_file", message: "Choose one or more CSV files exported from Bing's AI Performance." }, 400);
  if (entries.length > MAX_FILES) return bingJson({ error: "too_many", message: `Import at most ${MAX_FILES} files at a time.` }, 400);

  const from = form.get("from"), to = form.get("to");
  const range = isDay(from) && isDay(to) && from <= to ? { startDate: from, endDate: to } : null;
  if ((from || to) && !range) return bingJson({ error: "bad_range", message: "The dates must be yyyy-mm-dd, the first on or before the second." }, 400);

  const files: UploadedFile[] = [];
  for (const f of entries) {
    // Too big to be an export: read only the start, so the refusal still says why.
    const bytes = new Uint8Array(await f.slice(0, MAX_AI_FILE_BYTES + 1).arrayBuffer());
    files.push({ name: f.name || "file.csv", bytes });
  }
  const result = await importAiFiles(property, files, range);
  const read = result.files.filter((f) => f.ok).length;
  if (!read) {
    const first = result.files.find((f) => !f.ok);
    return bingJson({ error: "not_imported", message: first && !first.ok ? first.message : "No file could be read.", ...result }, 400);
  }
  return bingJson(result);
}

export async function DELETE(req: NextRequest) {
  const blocked = refuseCrossSite(req);
  if (blocked) return blocked;
  let body: { property?: unknown; kind?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return bingJson({ error: "invalid_json", message: "The request couldn't be read." }, 400);
  }
  const { property, refused } = await siteToChange(body?.property);
  if (refused) return refused;
  if (!AI_KINDS.includes(body.kind as AiKind)) return bingJson({ error: "bad_kind", message: "Say which import to remove: overview, pages or queries." }, 400);
  try {
    return bingJson({ aiPerformance: await removeAiKind(property, body.kind as AiKind) });
  } catch (err) {
    console.error("[bing] removing an AI Performance import failed:", String((err as Error)?.message ?? err).slice(0, 200));
    return bingJson({ error: "remove_failed", message: "The import couldn't be removed. Try again." }, 500);
  }
}
