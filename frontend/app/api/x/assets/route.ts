/**
 * Adding things to a profile's brain: files, URLs and pasted text.
 *
 * Extraction is per-kind but the OUTPUT is uniform — markdown plus a provenance record — so
 * retrieval never has to know where a chunk came from. Images are captioned rather than
 * embedded with an image model, because a caption is text and therefore also feeds the
 * generated `fts` tsvector that the hybrid search depends on.
 *
 * GET    /api/x/assets?property=…
 * POST   /api/x/assets            multipart (file) or JSON ({ url } | { text })
 * DELETE /api/x/assets?id=…
 */

import { NextResponse } from "next/server";
import { deleteAsset, kindFor, listAssets, saveAssetFile } from "@/lib/x/assets";
import { failed, noDatabase } from "@/lib/x/http";
import { sourceWork, type SourceInput } from "@/lib/x/jobs/sources";
import { paidJob, placeOf, respond } from "@/lib/x/paid";
import { forgetXAsset } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_BYTES = 25 * 1024 * 1024;

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  return NextResponse.json({ assets: await listAssets(property) });
}

export async function POST(req: Request) {
  const contentType = req.headers.get("content-type") ?? "";

  /* ---------------------------------------------------------------- file upload */
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const property = String(form.get("property") ?? "");
    const file = form.get("file");
    if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
    if (!(file instanceof File)) return NextResponse.json({ error: "file required" }, { status: 400 });
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "too_large", message: "Files are capped at 25 MB." }, { status: 413 });
    }

    const down = await noDatabase();
    if (down) return down;
    const buf = Buffer.from(await file.arrayBuffer());
    const { sha, fileName } = await saveAssetFile(buf, file.name);
    return add(req, property, { from: "file", sha, fileName, name: file.name, kind: kindFor(file.name, file.type), bytes: buf.length }, file.name);
  }

  /* ------------------------------------------------------------------ url / text */
  const body = (await req.json().catch(() => ({}))) as {
    property?: string; url?: string; text?: string; label?: string;
  };
  const property = body.property;
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const down = await noDatabase();
  if (down) return down;

  const url = body.url?.trim();
  if (url) return add(req, property, { from: "url", url, label: body.label ?? null }, url);
  const text = body.text?.trim();
  if (text) return add(req, property, { from: "text", text, label: body.label ?? null }, text.slice(0, 60).replace(/\s+/g, " "));

  return NextResponse.json({ error: "url, text or file required" }, { status: 400 });
}

const add = async (req: Request, property: string, source: SourceInput, label: string) => {
  // A file's name isn't part of what it is, so the same file is the same job whatever it's called.
  const input = source.from === "file" ? { from: source.from, sha: source.sha } : source;
  return respond(await paidJob({
    kind: "source", property, input, finish: source, label, place: placeOf(req), signal: req.signal, work: (pay) => sourceWork(property, source, pay),
  }));
};

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    const property = await deleteAsset(id);
    if (property) forgetXAsset(property, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return failed(err);
  }
}
