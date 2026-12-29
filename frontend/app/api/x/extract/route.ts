/**
 * Read a file's text WITHOUT indexing it.
 *
 * Uploading a document to write one post from is a different intention from adding it to the
 * brain forever. `/api/x/assets` does the second; this does the first, and the extracted text
 * lands in the composer where the user can see and edit it before anything is generated.
 *
 * POST /api/x/extract   multipart: file
 */

import { NextResponse } from "next/server";
import { kindFor } from "@/lib/x/assets";
import { readPictureWork, shaOf } from "@/lib/x/jobs/sources";
import { paidJob, placeOf, respond } from "@/lib/x/paid";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_BYTES = 25 * 1024 * 1024;

export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "file required" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "too_large", message: "Files are capped at 25 MB." }, { status: 413 });
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const kind = kindFor(file.name, file.type);

  try {
    if (kind === "text" || kind === "doc") {
      return NextResponse.json({ name: file.name, kind, text: buf.toString("utf8").slice(0, 60_000) });
    }

    if (kind === "pdf") {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const { text, totalPages } = await extractText(pdf, { mergePages: true });
      const merged = Array.isArray(text) ? text.join("\n\n") : text;
      if (merged.trim().length < 100 * Math.max(1, totalPages) * 0.1) {
        return NextResponse.json(
          { error: "no_text_layer", message: "This PDF looks scanned — there is no text to read. OCR is not supported yet." },
          { status: 422 },
        );
      }
      return NextResponse.json({ name: file.name, kind, pages: totalPages, text: merged.slice(0, 60_000) });
    }

    if (kind === "image") {
      // Passed as a data URI because resolveImage() handles those natively. An AI reads it, so it's a
      // paid job: the same picture is only paid for once, until its words have been taken.
      const dataUri = `data:${file.type || "image/png"};base64,${buf.toString("base64")}`;
      return respond(await paidJob({
        kind: "read", property: String(form?.get("property") ?? ""), input: { sha: shaOf(buf) }, label: `Words from ${file.name}`,
        place: placeOf(req), signal: req.signal, work: (pay) => readPictureWork(file.name, dataUri, pay),
      }));
    }

    return NextResponse.json(
      { error: "unsupported", message: `${kind} files cannot be read yet. Paste the text instead.` },
      { status: 422 },
    );
  } catch (err) {
    return NextResponse.json({ error: "extract_failed", message: (err as Error).message.slice(0, 200) }, { status: 502 });
  }
}
