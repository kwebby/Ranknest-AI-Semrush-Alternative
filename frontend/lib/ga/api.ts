/**
 * Thin wrappers over the two Google Analytics 4 REST APIs we use.
 *
 *  - Admin API  (analyticsadmin)  — which GA4 properties this Google account can see,
 *                                   and which website each one measures (data streams).
 *  - Data API   (analyticsdata)   — runReport, the only reporting call we make.
 *
 * Auth is the same OAuth access token the Search Console integration already holds
 * (see lib/gsc/auth), so there is no separate GA sign-in — the user just has to have
 * granted the analytics.readonly scope.
 *
 * Errors are thrown with the HTTP status and body in the message on purpose: callers
 * pattern-match on it to tell "API not enabled in the Cloud project" apart from a
 * genuine failure (see lib/ga/report.ts).
 *
 * Server-only.
 */

const ADMIN_API = "https://analyticsadmin.googleapis.com/v1beta";
const DATA_API = "https://analyticsdata.googleapis.com/v1beta";

export type GaPropertySummary = {
  /** Resource name, e.g. "properties/123456789" — this is the id runReport wants. */
  property: string;
  displayName: string;
  account: string;
};

export type GaDateRange = { startDate: string; endDate: string };

export type GaRunReportRequest = {
  dateRanges: GaDateRange[];
  metrics: { name: string }[];
  dimensions?: { name: string }[];
  limit?: number;
  dimensionFilter?: unknown;
};

export type GaRow = {
  dims: string[];
  metrics: number[];
};

/** Every GA4 property reachable with this token, flattened across accounts. */
export async function listGaProperties(accessToken: string): Promise<GaPropertySummary[]> {
  const res = await fetch(`${ADMIN_API}/accountSummaries?pageSize=200`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`accountSummaries ${res.status} ${await res.text()}`);

  const json = (await res.json()) as {
    accountSummaries?: {
      displayName?: string;
      propertySummaries?: { property?: string; displayName?: string }[];
    }[];
  };

  const out: GaPropertySummary[] = [];
  for (const account of json.accountSummaries ?? []) {
    for (const property of account.propertySummaries ?? []) {
      out.push({
        property: property.property ?? "",
        displayName: property.displayName ?? "",
        account: account.displayName ?? "",
      });
    }
  }
  return out;
}

/**
 * Hostnames of the web streams attached to a property — this is how we match a GA4
 * property to a Search Console site without asking the user to pick one.
 * Returns [] on any failure so property matching just skips this property.
 */
export async function listGaStreamHosts(accessToken: string, property: string): Promise<string[]> {
  const res = await fetch(`${ADMIN_API}/${property}/dataStreams?pageSize=50`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return [];

  const json = (await res.json()) as {
    dataStreams?: { webStreamData?: { defaultUri?: string } }[];
  };

  const hosts: string[] = [];
  for (const stream of json.dataStreams ?? []) {
    const uri = stream.webStreamData?.defaultUri;
    if (!uri) continue;
    try {
      hosts.push(new URL(uri).host);
    } catch {
      // a malformed defaultUri just means this stream can't be matched
    }
  }
  return hosts;
}

/** runReport, flattened to positional dims/metrics in request order. */
export async function runGaReport(
  accessToken: string,
  property: string,
  request: GaRunReportRequest,
): Promise<GaRow[]> {
  const res = await fetch(`${DATA_API}/${property}:runReport`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!res.ok) throw new Error(`runReport ${res.status} ${await res.text()}`);

  const json = (await res.json()) as {
    rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  };

  return (json.rows ?? []).map((row) => ({
    dims: (row.dimensionValues ?? []).map((d) => d.value ?? ""),
    metrics: (row.metricValues ?? []).map((m) => Number(m.value) || 0),
  }));
}
