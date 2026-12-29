/**
 * GET  /api/brand/formats?property=…      → this property's content formats.
 * POST /api/brand/formats { property, formats }  → overwrite them.
 *
 * Formats are editable before a brain is built, so POST upserts a bare row rather
 * than requiring an existing brain (see saveFormats).
 */

import { type NextRequest, NextResponse } from "next/server";
import { getFormats, saveFormats } from "@/lib/brand/store";
import type { ContentFormat } from "@/lib/brand/types";
import { siteToChange, siteToRead } from "../site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { property, refused } = await siteToRead(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  return NextResponse.json({ property, formats: await getFormats(property) });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    property?: string | null;
    formats?: ContentFormat[];
  };
  const { property, refused } = await siteToChange(body.property);
  if (refused) return refused;
  if (!Array.isArray(body.formats)) return NextResponse.json({ error: "no_formats" }, { status: 400 });

  const formats = await saveFormats(property, body.formats);
  return NextResponse.json({ formats });
}
