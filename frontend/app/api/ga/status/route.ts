/**
 * GET /api/ga/status — "why isn't Google Analytics working?" troubleshooter.
 *
 * Unlike /api/ga/report this never builds anything: it makes one raw accountSummaries
 * call and translates Google's answer into a plain-English verdict plus concrete next
 * steps. Two failure modes look identical to a user but need opposite fixes, so they
 * are separated here:
 *
 *   missing analytics.readonly scope  → reconnect the Google account
 *   Admin/Data API not enabled        → turn the API on in Google Cloud
 *
 * Google signals the first with 401 / "insufficient scopes" prose and the second with
 * a SERVICE_DISABLED detail reason, neither of which is a stable machine-readable
 * code — hence the regex sniffing over the raw response.
 *
 * `analyticsApiEnabled` is a tri-state: true / false / null when we can't tell (we
 * never reached the API because the scope was missing).
 */

import { NextResponse } from "next/server";
import { getAccessToken } from "@/lib/gsc/google";
import { readTokens } from "@/lib/gsc/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type GaPropertyRow = { property: string; displayName: string; account: string };

type AccountSummariesResponse = {
  accountSummaries?: {
    displayName?: string;
    propertySummaries?: { property?: string; displayName?: string }[];
  }[];
  error?: { message?: string; details?: { reason?: string }[] };
};

export async function GET() {
  const tokens = await readTokens();
  const token = await getAccessToken();

  if (!token) {
    return NextResponse.json({
      connected: false,
      verdict: "Not connected to Google. Connect on the Properties page first.",
      nextSteps: ["Go to Properties → Authorize with Google."],
    });
  }

  const grantedScopes = (tokens?.scope ?? "").split(/\s+/).filter(Boolean);
  const scopeGranted = grantedScopes.some((scope) => scope.includes("/auth/analytics"));

  let httpStatus = 0;
  let body: AccountSummariesResponse = {};
  try {
    const res = await fetch("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200", {
      headers: { Authorization: `Bearer ${token}` },
    });
    httpStatus = res.status;
    body = (await res.json().catch(() => ({}))) as AccountSummariesResponse;
  } catch (err) {
    return NextResponse.json({
      connected: true,
      email: tokens?.email ?? null,
      verdict: `⚠️ Network error probing the Analytics API: ${(err as Error).message}`,
    });
  }

  const raw = JSON.stringify(body);
  const error = body.error ?? {};
  const errorReason = Array.isArray(error.details)
    ? error.details.find((detail) => detail.reason)?.reason
    : undefined;
  const errorMessage = error.message ?? "";

  const scopeInsufficient =
    httpStatus === 401 ||
    /insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient_scope/i.test(raw);
  const serviceDisabled =
    errorReason === "SERVICE_DISABLED" ||
    /has not been used in project|is disabled|accessNotConfigured/i.test(errorMessage);

  let analyticsApiEnabled: boolean | null = null;
  let analyticsScopeGranted = scopeGranted;
  const properties: GaPropertyRow[] = [];
  let verdict = "";
  const nextSteps: string[] = [];

  if (httpStatus >= 200 && httpStatus < 300) {
    analyticsApiEnabled = true;
    analyticsScopeGranted = true;
    for (const account of body.accountSummaries ?? []) {
      for (const property of account.propertySummaries ?? []) {
        properties.push({
          property: property.property ?? "",
          displayName: property.displayName ?? "",
          account: account.displayName ?? "",
        });
      }
    }
    verdict = properties.length
      ? `✅ Analytics API is enabled and authorized — found ${properties.length} GA4 property/properties.`
      : "✅ Analytics API is enabled and authorized, but no GA4 properties were found on this Google account.";
  } else if (!scopeGranted || scopeInsufficient) {
    analyticsScopeGranted = false;
    analyticsApiEnabled = null; // never reached the API, so we genuinely don't know
    verdict =
      "⚠️ Your saved Google login has NOT granted Analytics access (missing the analytics.readonly scope).";
    nextSteps.push(
      "Reconnect: Properties → Disconnect → Authorize with Google. RanknestAI will request the analytics.readonly scope (after we add it to the connect flow).",
      "Enable 'Google Analytics Admin API' and 'Google Analytics Data API' in the Google Cloud project behind your GOOGLE_CLIENT_ID (console.cloud.google.com → APIs & Services → Library).",
    );
  } else if (serviceDisabled) {
    analyticsApiEnabled = false;
    verdict = "⚠️ The Google Analytics Admin/Data API is NOT enabled in your Google Cloud project.";
    nextSteps.push(
      "Enable 'Google Analytics Admin API' and 'Google Analytics Data API' for the Cloud project behind GOOGLE_CLIENT_ID, then retry.",
    );
  } else {
    verdict = `⚠️ Unexpected response (HTTP ${httpStatus}). ${errorMessage || "See errorReason."}`;
  }

  return NextResponse.json({
    connected: true,
    email: tokens?.email ?? null,
    grantedScopes,
    analyticsScopeGranted,
    analyticsApiEnabled,
    httpStatus,
    errorReason: errorReason ?? null,
    errorMessage: errorMessage || null,
    properties,
    verdict,
    nextSteps,
  });
}
