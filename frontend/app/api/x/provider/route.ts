/**
 * Whether live X data is on, for the pages to show or hide what needs it (lib/x/data-provider).
 *
 * GET /api/x/provider -> XDataView. Free: it reads settings and asks nobody. The check that makes a real
 * request is /api/x/provider-status.
 */

import { NextResponse } from "next/server";
import { X_DATA_GUIDE, xDataState } from "@/lib/x/data-provider";
import { readingOf } from "@/lib/x/people";
import type { XDataView } from "@/lib/x/useXData";

export const dynamic = "force-dynamic";

export async function GET() {
  const { provider, why } = await xDataState();
  const view: XDataView = provider
    ? { on: true, label: provider.label, site: provider.site, searchDays: provider.searchDays ?? null, ...readingOf(provider) }
    : { on: false, why, guide: X_DATA_GUIDE };
  return NextResponse.json(view, { headers: { "cache-control": "no-store" } });
}
