import { NextRequest, NextResponse } from "next/server";
import { buildFlowExport, type FlowExportFormat } from "@/lib/flow/export";
import { embeddedImage, readPostImageFile, zipPostWithImage } from "@/lib/flow/exportImage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ExportBody = {
  markdown?: unknown;
  title?: string;
  format?: string;
  /** A social post's image (its /api/thumbs/file URL), to travel with the post. */
  imageUrl?: unknown;
};

/**
 * POST /api/flow/export → the document as a download.
 *
 * "docx" is really Word-flavoured HTML with the Office namespaces and a .doc
 * extension: Word opens it happily, and it needs no dependency. "html" doubles as the
 * print path — the client prints it from a sandboxed frame where no script can run
 * (components/flow/docActions printHtml).
 *
 * A social post with an image takes it along: embedded (a data: URI) in the HTML, Word and print
 * files, and beside the Markdown in a .zip (the post's .md pointing at the image file), since a
 * Markdown file cannot hold a picture of its own (lib/flow/exportImage, shared with AI chat's
 * flow_export and the PDF). Only AI Flow's own post images are read.
 *
 * The files are built by lib/flow/export (the escaping, the link rules and the no-script CSP
 * live there), which AI chat's flow_export files into the Library from as well.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as ExportBody;
  const markdown = typeof body.markdown === "string" ? body.markdown : "";
  const title = typeof body.title === "string" && body.title ? body.title : "Untitled";
  const format: FlowExportFormat = body.format === "html" ? "html" : body.format === "docx" ? "docx" : "md";
  const image = await readPostImageFile(body.imageUrl).catch(() => null);

  if (image && format === "md") {
    const zip = zipPostWithImage(markdown, title, image);
    return new NextResponse(new Uint8Array(zip.body), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${zip.fileName}"`,
      },
    });
  }

  const file = buildFlowExport(markdown, title, format, image ? embeddedImage(image, title) : null);
  return new NextResponse(file.body, {
    headers: {
      "Content-Type": file.mime,
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
    },
  });
}
