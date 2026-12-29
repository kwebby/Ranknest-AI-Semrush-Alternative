/**
 * The Local section's reads of the user's own Google data: free, read-only, with the scopes the app
 * already has (Search Console and analytics.readonly). Nothing here is paid and nothing is written to
 * Google. Server-only. The rules (what's local, what's a Maps visit) are in lib/local/website.ts.
 *
 *   gaLinks()        every GA4 property this sign-in can see, by the host of its web streams (10 min cache)
 *   readWebsite()    GET /api/local/website: a business's local searches and visits from Google Maps
 *   readHints()      GET /api/local/properties/hints: a property's brand names and towns, for the Maps search
 */

import { listGaProperties, listGaStreamHosts, runGaReport, type GaRow } from "@/lib/ga/api";
import { getAccessToken } from "@/lib/gsc/google";
import { siteToRead } from "@/lib/gsc/requestSite";
import { rangeWindows } from "@/lib/gsc/ranges";
import { datasetWindowsAt, ensureDataset, isConnected } from "@/lib/gsc/service";
import { isStale, readGa, readTokens, saveGa, signInCount } from "@/lib/gsc/store";
import { getBrain } from "@/lib/brand/store";
import { listKbPages } from "@/lib/kb/store";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import type { LocalBusiness } from "@/lib/local/types";
import {
  GA4_CONTACT_FILTER, GA4_MAPS_FILTER, brandFromTitle, brandsFromQueries, byQuery, gaFailure, gaPartOf, gscFailure, gscPartOf, hostOfProperty,
  sameSite, startQuery, townsFromText, type GaFailure, type GaPart, type Hint, type PropertyHints, type WebsiteData,
} from "@/lib/local/website";

type GaProperty = { id: string; displayName: string };
export type GaLinks = { ok: true; byHost: Map<string, GaProperty> } | { ok: false; reason: GaFailure; message?: string };

/** Google answers a turned-off API in prose, not a code (as lib/ga/report reads it). */
const apiDisabled = (message: string) => /SERVICE_DISABLED|has not been used in project|is disabled|accessNotConfigured/i.test(message);
const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");

type LinkCache = { at: number; signIn: number; links: GaLinks };
const cache = globalThis as { __rnLocalGaLinks?: LinkCache };

/**
 * Every GA4 property the sign-in can see, by its web streams' hosts: the same matching lib/ga/report
 * does for one site, done once for all of them. Kept 10 minutes, and forgotten when the sign-in changes.
 */
export async function gaLinks(force = false): Promise<GaLinks> {
  const was = cache.__rnLocalGaLinks;
  if (!force && was && was.signIn === signInCount() && Date.now() - was.at < 600_000) return was.links;
  const signIn = signInCount();
  const links = await findLinks();
  // Only answers worth keeping: a failure is asked again next time.
  if (links.ok) cache.__rnLocalGaLinks = { at: Date.now(), signIn, links };
  return links;
}

async function findLinks(): Promise<GaLinks> {
  if (!(await isConnected())) return { ok: false, reason: "not_connected" };
  if (!((await readTokens())?.scope ?? "").includes("/auth/analytics")) return { ok: false, reason: "no_scope" };
  const token = await getAccessToken();
  if (!token) return { ok: false, reason: "not_connected" };
  try {
    const byHost = new Map<string, GaProperty>();
    const properties = await listGaProperties(token);
    // Eight at a time: an agency account can have hundreds of properties, each one call.
    for (let i = 0; i < properties.length; i += 8) {
      const batch = properties.slice(i, i + 8);
      const hosts = await Promise.all(batch.map((p) => listGaStreamHosts(token, p.property)));
      batch.forEach((p, k) => {
        for (const host of hosts[k]) if (!byHost.has(bare(host))) byHost.set(bare(host), { id: p.property, displayName: p.displayName });
      });
    }
    return { ok: true, byHost };
  } catch (err) {
    const message = (err as Error).message ?? "";
    return apiDisabled(message) ? { ok: false, reason: "api_disabled" } : { ok: false, reason: "error", message: `Analytics couldn't be read: ${message.slice(0, 160)}` };
  }
}

/** The GA4 property whose web stream is this site, or why there's none. */
export function gaFor(links: GaLinks, siteUrl: string): GaProperty | GaFailure {
  if (!links.ok) return links.reason;
  const host = hostOfProperty(siteUrl);
  return (host && links.byHost.get(host)) || "no_property";
}

/* ───────────────────────────── GET /api/local/website ───────────────────────────── */

const named = (...names: string[]) => names.map((name) => ({ name }));
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

type GaCached = Extract<GaPart, { ok: true }>;

/** The Analytics half for a property: four reports, kept a day like the app's other Analytics reports. */
async function gaPart(siteUrl: string, force: boolean): Promise<GaPart> {
  const links = await gaLinks(force);
  const ga = gaFor(links, siteUrl);
  if (typeof ga === "string") return gaFailure(ga, !links.ok ? links.message : undefined);
  if (!force) {
    const kept = await readGa<GaCached>(siteUrl, "local");
    if (kept && kept.gaProperty?.id === ga.id && !isStale(kept)) return kept;
  }
  const token = await getAccessToken();
  if (!token) return gaFailure("not_connected");
  // The app's window: it ends three days back, like every other report (lib/gsc/ranges).
  const end = rangeWindows("28d").cur.endDate;
  const start = addDays(end, -83), last28 = addDays(end, -27), prevEnd = addDays(end, -28), prevStart = addDays(end, -55);
  let maps: GaRow[], all: GaRow[], pagesNow: GaRow[], pagesBefore: GaRow[];
  try {
    [maps, all, pagesNow, pagesBefore] = await Promise.all([
      runGaReport(token, ga.id, { dateRanges: [{ startDate: start, endDate: end }], dimensions: named("date", "sessionSource", "sessionMedium"), metrics: named("sessions", "keyEvents"), limit: 10000, dimensionFilter: GA4_MAPS_FILTER }),
      runGaReport(token, ga.id, { dateRanges: [{ startDate: last28, endDate: end }], metrics: named("sessions") }),
      runGaReport(token, ga.id, { dateRanges: [{ startDate: last28, endDate: end }], dimensions: named("landingPage"), metrics: named("sessions", "keyEvents"), limit: 500, dimensionFilter: GA4_CONTACT_FILTER }),
      runGaReport(token, ga.id, { dateRanges: [{ startDate: prevStart, endDate: prevEnd }], dimensions: named("landingPage"), metrics: named("sessions"), limit: 500, dimensionFilter: GA4_CONTACT_FILTER }),
    ]);
  } catch (err) {
    const message = (err as Error).message ?? "";
    return apiDisabled(message) ? gaFailure("api_disabled") : gaFailure("error", `Analytics couldn't be read: ${message.slice(0, 160)}`);
  }
  const part = gaPartOf({
    gaProperty: ga,
    maps: maps.map((r) => ({ date: r.dims[0], source: r.dims[1], medium: r.dims[2], sessions: r.metrics[0], keyEvents: r.metrics[1] })),
    allVisits28: all[0]?.metrics[0] ?? 0,
    pagesNow: pagesNow.map((r) => ({ page: r.dims[0], sessions: r.metrics[0], keyEvents: r.metrics[1] })),
    pagesBefore: pagesBefore.map((r) => ({ page: r.dims[0], sessions: r.metrics[0] })),
    end,
    generatedAt: new Date().toISOString(),
  });
  if (part.ok) await saveGa(siteUrl, "local", part).catch(() => undefined);
  return part;
}

/** A business's own website: its local searches (Search Console) and visits from Google Maps (Analytics). */
export async function readWebsite(business: LocalBusiness, opts: { force?: boolean } = {}): Promise<WebsiteData> {
  const base = {
    business: { id: business.id, name: business.name, domain: business.domain },
    property: business.property,
    host: hostOfProperty(business.property),
    siteMatches: sameSite(business.domain, hostOfProperty(business.property)),
  };
  if (!hostOfProperty(business.property)) return { ...base, gsc: gscFailure("no_site"), ga: gaFailure("no_site") };
  if (!(await isConnected().catch(() => false))) return { ...base, gsc: gscFailure("not_connected"), ga: gaFailure("not_connected") };
  // Only a site the account has: the same check every Search Console route makes.
  const { property, refusal } = await siteToRead(business.property);
  if (refusal) {
    const message = refusal.error === "sites_unavailable" ? refusal.message : undefined;
    return { ...base, gsc: gscFailure(message ? "error" : "no_access", message), ga: gaFailure(message ? "error" : "no_access", message) };
  }

  const [gsc, ga] = await Promise.all([
    ensureDataset(property)
      .then((stored) => {
        const w = datasetWindowsAt(new Date(stored.generatedAt));
        return gscPartOf({
          business,
          current: stored.dataset.current,
          previous: stored.dataset.previous,
          siteClicks: stored.dataset.totals?.current.clicks ?? null,
          window: { start: w.cur.startDate, end: w.cur.endDate },
          previousWindow: { start: w.prev.startDate, end: w.prev.endDate },
          generatedAt: stored.generatedAt,
        });
      })
      .catch((err: Error) => (err.message === "not_connected" ? gscFailure("not_connected") : gscFailure("error", `Search Console couldn't be read: ${String(err.message).slice(0, 160)}`))),
    gaPart(property, opts.force === true).catch((err: Error) => gaFailure("error", `Analytics couldn't be read: ${String(err.message).slice(0, 160)}`)),
  ]);
  return { ...base, gsc, ga };
}

/* ───────────────────────────── GET /api/local/properties/hints ───────────────────────────── */

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/**
 * What the app already knows about a property's business, all free and on this computer: its brand name
 * (Brand Voice, the home page's title in the Knowledge Base, the site's own branded searches in Search
 * Console) and its town (postal addresses on its pages in the Knowledge Base). The Knowledge Base is
 * searched by keyword only, so no AI is asked.
 */
export async function readHints(siteUrl: string): Promise<PropertyHints> {
  const host = hostOfProperty(siteUrl);
  const brands: Hint[] = [], towns: Hint[] = [];
  const addBrand = (text: string | null | undefined, from: Hint["from"]) => {
    const t = (text ?? "").replace(/\s+/g, " ").trim();
    if (t.length >= 2 && t.length <= 80 && !brands.some((b) => b.text.toLowerCase() === t.toLowerCase()) && t !== siteUrl && t.toLowerCase() !== host) brands.push({ text: t, from });
  };
  let country: string | null = null;

  const [brain, pages, hits, dataset] = await Promise.all([
    getBrain(siteUrl).catch(() => null),
    listKbPages(siteUrl, 300).catch(() => []),
    searchKnowledgeBase(siteUrl, "address location visit us find us directions contact store hours", { queryVector: null, k: 12, floor: 0 }).catch(() => []),
    isConnected()
      .then((ok) => (ok ? ensureDataset(siteUrl) : null))
      .catch(() => null),
  ]);

  if (brain && brain.status !== "error") addBrand(brain.name, "brand-voice");
  const home = pages.find((p) => ["/", ""].includes(pathOf(p.url))) ?? null;
  if (home?.title) addBrand(brandFromTitle(home.title, host), "knowledge-base");
  if (dataset) {
    const rows = [...byQuery(dataset.dataset.current).values()];
    for (const b of brandsFromQueries(rows, host)) addBrand(b, "search-console");
  }
  for (const hit of hits) {
    for (const t of townsFromText(hit.content)) {
      if (!towns.some((x) => x.text === t.town)) towns.push({ text: t.town, from: "knowledge-base" });
      country ??= t.country;
    }
  }
  return { property: siteUrl, host, brands: brands.slice(0, 5), towns: towns.slice(0, 5), country, query: startQuery(brands, towns, host) };
}
