/**
 * Tracked X accounts for one owner namespace.
 *
 * GET    /api/x/accounts?property=x:@handle    list (owner first, then inspiration)
 * POST   /api/x/accounts                       add or update one account
 * DELETE /api/x/accounts?property=…&handle=…   remove an account and its indexed posts
 *
 * POST looks the profile up, so the follower count is real: that number selects which fitted
 * population the scorer uses. When the look-up fails the account is still created, just without
 * profile fields. While live X data is off (lib/x/data-provider), only the profile's own account can be
 * added, with the follower count its owner gives (`followers`), and nothing is asked for or charged.
 */

import { NextResponse } from "next/server";
import { listAccounts, deleteAccount, propertyFor, upsertAccount } from "@/lib/x/store";
import { failed, noDatabase, noXData } from "@/lib/x/http";
import { accountWork } from "@/lib/x/jobs/reading";
import { paidJob, respond } from "@/lib/x/paid";
import { forgetXIndex, recordXAccounts } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  return NextResponse.json({ accounts: await listAccounts(property) });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    property?: string; handle?: string; role?: "owner" | "inspiration"; blurb?: string; followers?: number | null;
  };
  const handle = (body.handle ?? "").replace(/^@/, "").trim();
  if (!handle) return NextResponse.json({ error: "handle required" }, { status: 400 });

  const role = body.role === "owner" ? "owner" : "inspiration";
  // An owner defines their own namespace; inspiration accounts must say which one they join.
  const property = body.property ?? (role === "owner" ? propertyFor(handle) : null);
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });

  const down = await noDatabase();
  if (down) return down;
  const off = await noXData();
  if (off) {
    if (role !== "owner") return off;
    const followers = typeof body.followers === "number" && body.followers >= 0 ? Math.min(Math.round(body.followers), 2_000_000_000) : null;
    const account = await upsertAccount({ property, handle, role, blurb: body.blurb ?? null, followers }).catch((err: unknown) => failed(err));
    if (account instanceof NextResponse) return account;
    recordXAccounts(property);
    return NextResponse.json({ account, property, note: null });
  }
  const input = { handle, role, blurb: body.blurb ?? null } as const;
  return respond(await paidJob({ kind: "account", property, input, label: `@${handle}'s details`, signal: req.signal, work: (pay) => accountWork(property, input, pay) }));
}

export async function DELETE(req: Request) {
  const url = new URL(req.url);
  const property = url.searchParams.get("property");
  const handle = url.searchParams.get("handle");
  if (!property || !handle) return NextResponse.json({ error: "property and handle required" }, { status: 400 });
  await deleteAccount(property, handle);
  recordXAccounts(property);
  forgetXIndex(property, handle);
  return NextResponse.json({ ok: true });
}
