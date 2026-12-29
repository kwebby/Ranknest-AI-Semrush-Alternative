/**
 * GET /api/gsc/properties → the Search Console properties this account can query.
 *
 * When Google isn't connected it answers `{ properties: [], connected: false }` with a 200, which
 * is what the property picker renders its "Connect Search Console" empty state from.
 * `unchecked: true` means Google couldn't be asked and nothing is saved for this sign-in, so the
 * empty list says nothing about which sites the account has. It fails only when the sign-in itself
 * can't be used; the picker then keeps the list it has.
 */

import { NextResponse } from "next/server";
import { listProperties } from "@/lib/gsc/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await listProperties());
}
