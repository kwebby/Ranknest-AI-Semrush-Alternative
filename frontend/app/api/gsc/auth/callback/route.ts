/**
 * GET /api/gsc/auth/callback → Google's OAuth redirect target.
 *
 * Two outcomes, by where the sign-in was started:
 *  - Properties opened Google in the same tab: redirect to /properties?gsc=<outcome>, which says how it
 *    went.
 *  - "Connect Google Drive" (the `gsc_oauth_intent=drive` cookie) opened a new tab, because it is asked
 *    for in the middle of a backup: a self-contained "you can close this tab" page. The page it came
 *    from is watching for the result.
 *
 * The `state` must match the httpOnly cookie set by auth/start or we refuse the code.
 *
 * Google's consent screen lets the user untick single scopes, so a Drive connect that comes back
 * without the Drive scope says so plainly; the sign-in is still saved, because Search Console keeps
 * working with it. A Drive connect that comes back for a different Google account than the one signed
 * in is NOT saved: it would silently move Search Console and the backups to that account.
 */

import { NextResponse, type NextRequest } from "next/server";
import { BRAND_BLOCKS, BRAND_TILE } from "@/components/ui/brandShapes";
import { DRIVE_FILE_SCOPE, exchangeCode, sameGoogleAccount } from "@/lib/gsc/google";
import { readTokens, saveSignIn } from "@/lib/gsc/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/*
 * The look of the "you can close this tab" page. It needs no other file and no script. Its colours are
 * the app's (app/globals.css), and it follows the system theme.
 */
const PAGE_STYLE = `
:root{color-scheme:dark;--bg:#1b1c1e;--panel:#242527;--line:#3a3c40;--ink:#f2f3f4;--ink2:#b6babf;--ok:#3a8bdc;--bad:#d63f86}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#e9ebee;--panel:#fff;--line:#dadde2;--ink:#17191c;--ink2:#474d55;--ok:#2456e6;--bad:#b3166b}}
*{box-sizing:border-box;margin:0}
body{display:flex;min-height:100vh;padding:24px;background:var(--bg);color:var(--ink);font:14px/22px Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{width:100%;max-width:460px;margin:auto;padding:32px 28px;border:1px solid var(--line);border-radius:10px;background:var(--panel);text-align:center;overflow-wrap:anywhere}
.logo{display:block;width:64px;height:64px;margin:0 auto 20px}
h1{display:flex;align-items:center;justify-content:center;gap:8px;font-size:18px;line-height:26px;font-weight:600}
h1 svg{flex:none}
p{margin-top:10px;color:var(--ink2);text-wrap:pretty}
.close{margin-top:20px;padding-top:16px;border-top:1px solid var(--line);color:var(--ink)}
`;
/** The RanknestAI mark, drawn in the page. */
const PAGE_LOGO = `<svg class="logo" viewBox="0 0 64 64" role="img" aria-label="RanknestAI"><rect width="64" height="64" rx="15" fill="${BRAND_TILE}"/><rect x=".5" y=".5" width="63" height="63" rx="14.5" fill="none" stroke="#fff" stroke-opacity=".14"/>${BRAND_BLOCKS.large.map((b) => `<path fill="${b.fill}" d="${b.d}"/>`).join("")}</svg>`;
/** Beside the heading, which says the same in words: the app's status shapes (components/v2/StatusMark). */
const PAGE_OK = `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12"><circle cx="6" cy="6" r="6" fill="var(--ok)"/></svg>`;
const PAGE_PROBLEM = `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5.25" fill="none" stroke="var(--bad)" stroke-width="1.5"/></svg>`;

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const params = req.nextUrl.searchParams;
  const drive = req.cookies.get("gsc_oauth_intent")?.value === "drive";

  const page = (ok: boolean, message: string) =>
    new NextResponse(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>RanknestAI</title><style>${PAGE_STYLE}</style></head><body><main>${PAGE_LOGO}<h1>${ok ? PAGE_OK : PAGE_PROBLEM}<span>Google Drive ${ok ? "connected" : "not connected"}</span></h1><p>${message}</p><p class="close">You can close this tab and return to RanknestAI.</p></main></body></html>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
  const back = (outcome: string) => NextResponse.redirect(new URL(`/properties?gsc=${outcome}`, origin));
  const fail = (outcome: string, message: string) => (drive ? page(false, message) : back(outcome));

  if (params.get("error")) return fail("denied", "Authorization was denied.");

  const code = params.get("code");
  const state = params.get("state");
  const expected = req.cookies.get("gsc_oauth_state")?.value;
  if (!code || !state || state !== expected) {
    return fail("state_mismatch", "Security check failed — please try connecting again.");
  }

  try {
    const tokens = await exchangeCode(code, origin);
    // "Connect Google Drive" adds a scope to the account already signed in. If Google came back
    // with a different account (the browser's default, or the user picked another one), saving
    // it would move Search Console to that account and send backups to its Drive. Keep the
    // existing sign-in and say which account was used instead.
    if (drive) {
      const stored = (await readTokens().catch(() => null))?.email;
      if (stored && !sameGoogleAccount(stored, tokens.email)) {
        const res = page(
          false,
          tokens.email
            ? `RanknestAI is signed in to Google as ${escapeHtml(stored)}, but Google Drive was approved for ${escapeHtml(tokens.email)}. Nothing was changed. Start again from Settings → Backup &amp; restore and choose ${escapeHtml(stored)} on Google's screen.`
            : `Google didn't say which account was used, so nothing was changed. Start again from Settings → Backup &amp; restore and choose ${escapeHtml(stored)} on Google's screen.`,
        );
        res.cookies.delete("gsc_oauth_state");
        res.cookies.delete("gsc_oauth_intent");
        return res;
      }
    }
    await saveSignIn(tokens);
    let res: NextResponse;
    if (!drive) {
      res = back("connected");
    } else if (!(tokens.scope ?? "").split(/\s+/).includes(DRIVE_FILE_SCOPE)) {
      res = page(
        false,
        "Google didn't give RanknestAI access to Drive. Start again from Settings → Backup & restore and tick the Google Drive box on Google's screen.",
      );
    } else {
      res = page(true, "Backups can now go to the “RanknestAI Backups” folder in your Drive.");
    }
    res.cookies.delete("gsc_oauth_state");
    res.cookies.delete("gsc_oauth_intent");
    return res;
  } catch {
    return fail("error", "Couldn't complete the connection. Please try again.");
  }
}
