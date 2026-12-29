import { type NextRequest, NextResponse } from "next/server";
import { saveThumbFile } from "@/lib/thumbs/files";
import { saveThumbTemplate } from "@/lib/thumbs/templates-store";
import { randomUUID } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/thumbs/upload (multipart) — store user images.
 *
 * TWO PURPOSES, and conflating them was a real bug. `purpose=template` (the default) adds
 * the file to the visible template library. `purpose=asset` only stores the bytes and hands
 * back a URL — which is what the wizard needs for a photo of someone's face or a product
 * screenshot. Without the distinction, attaching your own portrait silently published it as
 * a reusable "template" card in your library.
 *
 * Accepts MANY files in one submit (field "file"): seeding a library means a folder.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "bad_form" }, { status: 400 });

  const files = form.getAll("file").filter((f): f is File => f instanceof File);
  if (!files.length) return NextResponse.json({ error: "no_file" }, { status: 400 });

  const topic = String(form.get("topic") ?? "") || null;
  const purpose = String(form.get("purpose") ?? "template") === "asset" ? "asset" : "template";
  const saved = [];
  const assets: { url: string; name: string }[] = [];
  const failed: string[] = [];

  for (const file of files.slice(0, 40)) {
    if (!file.type.startsWith("image/") || file.size > 25 * 1024 * 1024) {
      failed.push(file.name);
      continue;
    }
    const stored = await saveThumbFile(await file.arrayBuffer(), {
      fileName: file.name,
      type: file.type,
      subdir: purpose === "asset" ? "assets" : "uploads",
    });
    if (purpose === "asset") {
      assets.push({ url: stored.url, name: file.name });
      continue;
    }
    const row = await saveThumbTemplate({
      sourceKey: `upload-${randomUUID()}`,
      origin: "upload",
      name: file.name.replace(/\.[a-z0-9]+$/i, "") || "Uploaded thumbnail",
      topic,
      cover: stored.url,
    });
    if (row) saved.push(row);
    else failed.push(file.name);
  }

  return NextResponse.json({
    saved,
    assets,
    savedCount: purpose === "asset" ? assets.length : saved.length,
    failed,
  });
}
