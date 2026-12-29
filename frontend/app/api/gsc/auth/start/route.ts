/**
 * GET /api/gsc/auth/start → kick off the Google OAuth flow.
 * GET /api/gsc/auth/start?drive=1 → the same flow, also asking for Google Drive (backups).
 *
 * A random `state` is minted, stashed in an httpOnly cookie and echoed to Google; the
 * callback refuses to proceed unless the two match (CSRF protection). The cookie
 * expires in 10 minutes, which is also the practical lifetime of an abandoned consent
 * screen.
 *
 * The redirect URI is derived from the LIVE request origin, because the port isn't fixed at build time.
 *
 * `drive=1` adds the per-file Drive scope incrementally (include_granted_scopes keeps what
 * the account already granted). Only "Connect Google Drive" in Backup & restore sends it,
 * so a user who only uses Search Console is never asked for Drive. A second cookie tells
 * the callback which screen the user came from, so it can confirm the right thing. It also
 * sends the connected account's e-mail as `login_hint`, so Google offers that account.
 */

import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { liveConfigured, readTokens } from "@/lib/gsc/store";
import { authUrl, DRIVE_FILE_SCOPE } from "@/lib/gsc/google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const drive = req.nextUrl.searchParams.get("drive") === "1";

  // Google sends everyone back to "localhost", and a cookie set at 127.0.0.1 isn't there then. So start at localhost too.
  const home = process.env.APP_ORIGIN && URL.canParse(process.env.APP_ORIGIN) ? new URL(process.env.APP_ORIGIN) : null;
  if (home?.hostname === "localhost" && /^(127\.0\.0\.1|\[::1\])(:|$)/.test(req.headers.get("host") ?? "")) {
    return NextResponse.redirect(new URL(req.nextUrl.pathname + req.nextUrl.search, home));
  }

  // no client id/secret anywhere → send the user back to add them in Settings
  if (!(await liveConfigured())) {
    return NextResponse.redirect(new URL("/properties?gsc=not_configured", origin));
  }

  const state = randomUUID();
  // Adding Drive extends the existing sign-in: pre-select that account so Google does not
  // quietly consent for another one the browser has open (the callback refuses a switch).
  const loginHint = drive ? (await readTokens().catch(() => null))?.email : undefined;
  let url: string | URL;
  if (process.env.RANKNEST_SAMPLE === "1") {
    // Demo mode has no consent screen: it goes straight back with a made-up code, which only sample/hosts/google.ts accepts.
    const { SAMPLE_KEY } = await import("@/sample/world");
    url = new URL(`/api/gsc/auth/callback?${new URLSearchParams({ code: `${SAMPLE_KEY}-google-code${drive ? "-drive" : ""}`, state })}`, origin);
  } else {
    url = await authUrl(state, origin, drive ? [DRIVE_FILE_SCOPE] : [], { loginHint });
  }
  const res = NextResponse.redirect(url);
  const cookie = {
    httpOnly: true,
    sameSite: "lax" as const, // must survive the cross-site redirect back from Google
    path: "/",
    maxAge: 600,
  };
  res.cookies.set("gsc_oauth_state", state, cookie);
  if (drive) res.cookies.set("gsc_oauth_intent", "drive", cookie);
  else res.cookies.delete("gsc_oauth_intent");
  return res;
}
