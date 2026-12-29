import { type NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { listTemplates } from "@/lib/carousels/templates-store";
import { startTemplateJob } from "@/lib/carousels/template-jobs";
import { saveCarouselFile } from "@/lib/carousels/files";
import { analysisPriceWords, NOT_APPROVED } from "@/lib/carousels/price";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_FILE_BYTES = 25 * 1024 * 1024;

/**
 * GET /api/carousels/templates → { templates } — the user's saved custom templates.
 * GET /api/carousels/templates?price=1 → { price } — what one template's analysis costs. Free.
 */
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("price") === "1") return NextResponse.json({ price: await analysisPriceWords() }, { headers: { "Cache-Control": "no-store" } });
  const templates = await listTemplates().catch(() => []);
  return NextResponse.json({ templates });
}

/**
 * POST /api/carousels/templates (multipart: "name", repeated "files", "approved" = "1")
 *   → { jobId, id }
 *
 * "approved" is the user's yes to the analysis's price (GET ?price=1). Without it: 409 not_approved, and
 * nothing is uploaded, analyzed or paid for.
 *
 * Uploads a carousel's slides and starts the vision analysis that turns them into a
 * reusable style; poll GET /api/carousels/templates/status?id=<jobId>.
 *
 * Slides are stored in one folder named after the template's new id (carousel-files/u-xxxxxxxx/N.ext)
 * so they stay grouped and ordered — the file NAME is what encodes slide order, hence the
 * numeric sort on upload and the 1-based index used when saving.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "invalid_form" }, { status: 400 });

  const name = String(form.get("name") ?? "").trim();
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.type.startsWith("image/"));
  if (!files.length) return NextResponse.json({ error: "no_images" }, { status: 400 });
  if (files.length > 20) return NextResponse.json({ error: "too_many" }, { status: 400 });
  if (form.get("approved") !== "1") return NextResponse.json({ error: "not_approved", message: NOT_APPROVED }, { status: 409 });

  // "1.png, 2.png, …" sorts numerically; anything unnumbered keeps its picker order
  const ordered = files
    .map((file, i) => ({ file, num: parseInt(file.name, 10), i }))
    .sort((a, b) => (Number.isFinite(a.num) && Number.isFinite(b.num) ? a.num - b.num : a.i - b.i))
    .map((entry) => entry.file);

  const id = `u-${randomUUID().slice(0, 8)}`;
  const slidePaths: string[] = [];
  let index = 0;
  for (const file of ordered) {
    if (file.size > MAX_FILE_BYTES) continue;
    index++;
    const { url } = await saveCarouselFile(await file.arrayBuffer(), {
      fileName: file.name,
      type: file.type,
      subdir: id,
      index,
    });
    slidePaths.push(url);
  }
  if (!slidePaths.length) return NextResponse.json({ error: "no_images" }, { status: 400 });

  const jobId = startTemplateJob({ id, name, slidePaths });
  return NextResponse.json({ jobId, id });
}
