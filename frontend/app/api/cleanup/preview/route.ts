/**
 * POST /api/cleanup/preview  CleanupFilter → CleanupPreview
 *
 * Exactly what a run with this filter would remove right now: the count and size come from the
 * real rows and files (never estimated), with the 50 newest items as a sample. Nothing changes.
 * `property: "current"` means the header picker's property, read from its cookie here. When the
 * filter carries the `siteUrl` the page shows and the cookie names another property (the header
 * was switched in another window), 409 { code: "property_changed" }: the page would otherwise
 * label one property's count with another's name.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { errorBody } from "@/lib/backup/jobs";
import { CleanupRequestError, PropertyChangedError, checkProperty, parseFilter, previewCleanup } from "@/lib/cleanup/engine";
import { currentPropertyFromRequest } from "@/lib/cleanup/property";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let input: unknown;
  try {
    input = await req.json();
  } catch {
    return NextResponse.json({ error: "The request body is not valid JSON.", code: "invalid_request" }, { status: 400 });
  }
  try {
    const filter = parseFilter(input);
    const current = await currentPropertyFromRequest();
    checkProperty(
      [filter],
      current,
      (now) => `The property picked in the header is now ${now}, not the one this page shows. Reload the page to follow the header.`,
    );
    return NextResponse.json(await previewCleanup(filter, current));
  } catch (err) {
    if (err instanceof CleanupRequestError) return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    if (err instanceof PropertyChangedError) {
      return NextResponse.json({ error: err.message, code: err.code, property: err.current.siteUrl }, { status: 409 });
    }
    const { body, status } = errorBody(err);
    return NextResponse.json(body, { status });
  }
}
