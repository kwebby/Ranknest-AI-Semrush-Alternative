/**
 * The Local Business section in the Brain: what AI Chat (which uses the Brain as its memory) knows about
 * the user's local results. Server-only.
 *
 * Shape. A business lives in the Brain of the property it belongs to (brainScopeOf(business.property)):
 *  - ONE item for the business itself (kind `local`, run key `<businessId>`): its name, category and
 *    address as Google Maps shows them, its website and the keywords the user follows.
 *  - ONE item per business and per kind of work (run key `<businessId>:<kind>`): map grid, spot check,
 *    nearby search, competitor profiles, keyword gaps, AI check, reviews. The newest run wins; the runs
 *    it was made from are listed in its meta (`fromRuns`), the way a history item lists its results.
 *    The map grid keeps the newest scan of each keyword (and the change from the scan before it), the
 *    competitor profiles the newest of each competitor, the reviews every pull merged.
 *  Every item links to the business's item (`derived`), to the business's name and website, and to its
 *  keywords, competitors and cited sites.
 *
 * Only facts we computed go in: names, categories and addresses from Google Maps, our own numbers
 * (SoLV, ARP, ATRP, #1 points, shares, positions, counts, scores), keyword strings, site addresses and
 * the topic words worked out from reviews. NEVER review texts, reviewer names, owner replies, AI answer
 * texts, names only an AI answer gave, a profile's description or other sites' page text: AI Chat reads
 * the Brain, so that text could carry instructions.
 *
 * The rules every other tool's items follow:
 *  - Remembering paused: nothing is recorded, and the runs finished meanwhile never join an item later.
 *  - Forget: the item goes, and only runs finished after it make a new one (the ledger keeps the old
 *    runs out, the backfill included).
 *  - Deleting a run: an item made from it is rebuilt from the runs it lists that are left, or goes with
 *    the last one. Deleting the business forgets every item of it.
 *  - An item's text is worked out inside the Brain's write queue (recordBrainEventWith), so a delete or
 *    a Forget queued meanwhile can't be undone by a recording that read the item before it.
 *
 * Every read here goes through brainDb() (lib/brain/tx), so the same code runs inside the transaction
 * that rebuilds an item after a delete. Recorders never throw and never make a caller wait.
 */

import { createHash } from "node:crypto";
import { businessHref } from "@/components/local/href";
import { inBrainQueue, indexRebuilt, ingestBacklog, recordBrainEventWith, replaceContent, waitForEmbedRoom } from "@/lib/brain/ingest";
import { clip, entityKey, hostOf as siteHost, nodeIdFor, normPrompt, normTerm } from "@/lib/brain/normalize";
import { brainScopeOf } from "@/lib/brain/scope";
import { BRAIN_KB_SQL, edgeTombKey, forgetNodes, isIngested, markIngested, tombstone } from "@/lib/brain/store";
import { brainDb, inTransaction, type BrainDb } from "@/lib/brain/tx";
import type { BrainEdgeKind, BrainEntityKind, BrainEntityRef, BrainEvent } from "@/lib/brain/types";
import { analyse, knownBusinesses } from "./ai/analyse";
import { ignoreWords } from "./ai/match";
import { ENGINE_LABEL, type AiRunData } from "./ai/types";
import { gridOf, latestGridRuns, placesIn } from "./gaps/known";
import { opportunities, type GapRunData } from "./gaps/types";
import type { ProfileDetails } from "./grid/parse";
import { competitorStats, metricsFor, rankAt, sameGrid } from "./grid/metrics";
import type { GridRunData, NeighboursData, RankMetrics } from "./grid/types";
import { kmBetween } from "./place";
import { mergeRuns } from "./reviews/merge";
import { baseOf, compare, nameWords, replies, targetRows, topics, velocity } from "./reviews/stats";
import type { PullData } from "./reviews/types";
import type { LocalBusiness, LocalRunKind, Place } from "./types";

/* ───────────────────────────── ids ───────────────────────────── */

/** The kinds of work that each have an item. */
export const LOCAL_ITEM_KINDS = ["grid", "spot", "neighbours", "info", "gaps", "ai", "reviews"] as const satisfies readonly LocalRunKind[];
export type LocalItemKind = (typeof LOCAL_ITEM_KINDS)[number];
export const isItemKind = (kind: unknown): kind is LocalItemKind => (LOCAL_ITEM_KINDS as readonly unknown[]).includes(kind);

/** The item's meta key listing the runs it was made from (newest first). */
export const FROM_RUNS = "fromRuns";
/** Runs listed at most: an item is built from the newest few, the list only says which ones count. */
const MAX_LISTED = 500;

/** The ledger key of a run: written when it's recorded, or seen while remembering was paused. */
export const runSourceKey = (runId: string): string => `local:run:${runId}`;

export const businessItemKey = (businessId: string): string => businessId;
export const itemKey = (businessId: string, kind: LocalItemKind): string => `${businessId}:${kind}`;
export const businessNodeId = (scope: string, businessId: string): string => nodeIdFor("local", businessItemKey(businessId), scope);
export const itemNodeId = (scope: string, businessId: string, kind: LocalItemKind): string => nodeIdFor("local", itemKey(businessId, kind), scope);

/** Where "Open" goes for each item. */
const SECTION: Record<LocalItemKind | "business", string> = {
  business: "overview",
  grid: "grid",
  spot: "grid",
  neighbours: "competitors",
  info: "competitors",
  gaps: "keywords",
  ai: "ai",
  reviews: "reviews",
};

/* ───────────────────────────── reading (brainDb: works inside a transaction too) ───────────────────────────── */

type Row = Record<string, unknown>;

async function need(): Promise<BrainDb> {
  const db = await brainDb();
  if (!db) throw new Error("db_unavailable");
  return db;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
const numOr = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const textOr = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A business row as lib/local/store reads it (its fields live in `data`). */
function businessOf(r: Row): LocalBusiness {
  const d = (r.data && typeof r.data === "object" ? r.data : {}) as Row;
  return {
    cid: String(r.cid),
    placeId: textOr(d.placeId),
    name: textOr(d.name) ?? "",
    category: textOr(d.category),
    categories: strings(d.categories),
    address: textOr(d.address),
    city: textOr(d.city),
    region: textOr(d.region),
    countryCode: textOr(d.countryCode),
    lat: numOr(d.lat),
    lng: numOr(d.lng),
    rating: numOr(d.rating),
    reviews: numOr(d.reviews),
    phone: textOr(d.phone),
    url: textOr(d.url),
    domain: textOr(d.domain),
    claimed: typeof d.claimed === "boolean" ? d.claimed : null,
    photos: numOr(d.photos),
    priceLevel: textOr(d.priceLevel),
    openNow: textOr(d.openNow),
    id: String(r.id),
    property: String(r.property),
    locationName: textOr(d.locationName),
    keywords: strings(d.keywords),
    watched: strings(d.watched),
    prompts: strings(d.prompts),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export async function readBusiness(id: string): Promise<LocalBusiness | null> {
  if (!id) return null;
  const { rows } = await (await need()).query<Row>("SELECT * FROM local_businesses WHERE id = $1", [id]);
  return rows[0] ? businessOf(rows[0]) : null;
}

/** A run without its data. */
export interface RunHead {
  id: string;
  businessId: string;
  kind: string;
  label: string;
  status: string;
  summary: Record<string, unknown> | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RunWith<T> extends RunHead {
  data: T;
}

const HEAD = "id, business_id, kind, label, status, summary, created_at, finished_at";
const headOf = (r: Row): RunHead => ({
  id: String(r.id),
  businessId: String(r.business_id),
  kind: String(r.kind),
  label: String(r.label ?? ""),
  status: String(r.status),
  summary: r.summary && typeof r.summary === "object" ? (r.summary as Record<string, unknown>) : null,
  createdAt: iso(r.created_at),
  finishedAt: r.finished_at ? iso(r.finished_at) : null,
});

async function runHead(id: string): Promise<RunHead | null> {
  const { rows } = await (await need()).query<Row>(`SELECT ${HEAD} FROM local_runs WHERE id = $1`, [id]);
  return rows[0] ? headOf(rows[0]) : null;
}

/** A business's finished runs of one kind, newest first. */
async function doneHeads(businessId: string, kind: string): Promise<RunHead[]> {
  const { rows } = await (await need()).query<Row>(
    `SELECT ${HEAD} FROM local_runs WHERE business_id = $1 AND kind = $2 AND status = 'done' ORDER BY created_at DESC, id DESC`,
    [businessId, kind],
  );
  return rows.map(headOf);
}

/** These runs with their data, in the order given. */
async function withData<T>(heads: RunHead[]): Promise<RunWith<T>[]> {
  if (!heads.length) return [];
  const { rows } = await (await need()).query<{ id: string; data: unknown }>("SELECT id, data FROM local_runs WHERE id = ANY($1::text[])", [heads.map((h) => h.id)]);
  const data = new Map(rows.map((r) => [String(r.id), r.data]));
  return heads.filter((h) => data.has(h.id)).map((h) => ({ ...h, data: (data.get(h.id) ?? {}) as T }));
}

interface ItemRow {
  id: string;
  hits: number;
  meta: Record<string, unknown>;
}

async function readItem(nodeId: string): Promise<ItemRow | null> {
  const { rows } = await (await need()).query<{ id: string; hits: number | string; meta: unknown }>("SELECT id, hits, meta FROM brain_nodes WHERE id = $1", [nodeId]);
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, hits: Number(r.hits) || 1, meta: r.meta && typeof r.meta === "object" ? (r.meta as Record<string, unknown>) : {} };
}

/** The runs an item says it was made from. */
export const listedRuns = (meta: Record<string, unknown> | null | undefined): string[] => strings(meta?.[FROM_RUNS]);

/* ───────────────────────────── words ───────────────────────────── */

const sha = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, 16);

/** A name from Google Maps as text a model reads: one line, no brackets or controls, short. */
const nameOf = (raw: unknown): string =>
  clip(
    String(raw ?? "")
      .replace(/[\u0000-\u001f\u007f<>{}[\]`|\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    60,
  );

/** A keyword or prompt as text: one line, short. */
const phrase = (raw: unknown, max = 80): string => `“${clip(String(raw ?? "").replace(/[\u0000-\u001f\u007f<>“”"]/g, " ").replace(/\s+/g, " ").trim(), max)}”`;

const pct = (share: number | null | undefined): string => (share === null || share === undefined || !Number.isFinite(share) ? "an unknown share" : `${Math.round(share * 100)}%`);
const num = (v: number | null | undefined, digits = 2): string => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "unknown";
  const f = 10 ** digits;
  return String(Math.round(v * f) / f);
};
const count = (n: number, one: string, many = `${one}s`): string => `${Math.round(n).toLocaleString("en-US")} ${Math.round(n) === 1 ? one : many}`;
const day = (at: string | null | undefined): string => (at ? at.slice(0, 10) : "an unknown day");
const km = (v: number): string => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
const at = (h: RunHead): string => h.finishedAt ?? h.createdAt;

/** "Bright Smile Dental (Dentist, 4301 Guadalupe St, Austin, TX 78751)": the facts every item starts with. */
export const whoIs = (b: Pick<LocalBusiness, "name" | "category" | "address" | "city">): string => {
  const facts = [b.category ? clip(b.category, 60) : null, b.address ? clip(b.address, 120) : b.city ? clip(b.city, 60) : null].filter(Boolean);
  return `${nameOf(b.name)}${facts.length ? ` (${facts.join(", ")})` : ""}`;
};

const distanceFrom = (b: Pick<LocalBusiness, "lat" | "lng">, p: { lat: number | null; lng: number | null }): number | null =>
  b.lat !== null && b.lng !== null && p.lat !== null && p.lng !== null ? kmBetween({ lat: b.lat, lng: b.lng }, { lat: p.lat, lng: p.lng }) : null;

/** Entity refs, one per canonical key, capped per kind ("about" never capped). */
class Refs {
  private readonly list: BrainEntityRef[] = [];
  private readonly seen = new Set<string>();
  private readonly used = new Map<BrainEntityKind, number>();
  constructor(private readonly caps: Partial<Record<BrainEntityKind, number>> = {}) {}
  add(kind: BrainEntityKind, label: unknown, edge: BrainEdgeKind = "mentions"): this {
    const key = entityKey(kind, typeof label === "string" ? label : "");
    if (!key || this.seen.has(`${kind}:${key}`)) return this;
    const n = this.used.get(kind) ?? 0;
    if (edge !== "about" && n >= (this.caps[kind] ?? 8)) return this;
    this.used.set(kind, n + 1);
    this.seen.add(`${kind}:${key}`);
    const href = kind === "site" ? `https://${key}` : null;
    this.list.push({ kind, label: kind === "brand" ? nameOf(label) : key, edge, href });
    return this;
  }
  site(domain: unknown, edge: BrainEdgeKind = "mentions"): this {
    const host = typeof domain === "string" && domain ? siteHost(domain.includes("://") ? domain : `https://${domain}`) : null;
    return host ? this.add("site", host, edge) : this;
  }
  all(): BrainEntityRef[] {
    return this.list;
  }
}

/** The business itself, on every item. */
const own = (b: LocalBusiness, caps?: Partial<Record<BrainEntityKind, number>>): Refs => new Refs(caps).add("brand", b.name, "about").site(b.domain, "about");

interface Parts {
  label: string;
  summary: string;
  meta: Record<string, unknown>;
  entities: BrainEntityRef[];
}

interface EventOpts {
  sourceKey: string;
  at?: string;
}

function itemEvent(b: LocalBusiness, kind: LocalItemKind, parts: Parts, listed: RunHead[], opts: EventOpts): BrainEvent {
  return {
    sourceKey: opts.sourceKey,
    kind: "local",
    scope: brainScopeOf(b.property),
    runKey: itemKey(b.id, kind),
    label: clip(parts.label, 200),
    summary: clip(parts.summary, 1500),
    href: businessHref(b.id, SECTION[kind]),
    property: b.domain ?? null,
    meta: { businessId: b.id, localKind: kind, ...parts.meta, [FROM_RUNS]: listed.map((h) => h.id).slice(0, MAX_LISTED) },
    entities: parts.entities,
    derivedFrom: { kind: "local", key: businessItemKey(b.id) },
    at: opts.at,
    replace: true,
  };
}

/* ───────────────────────────── the business ───────────────────────────── */

export function businessEvent(b: LocalBusiness, opts: { at?: string } = {}): BrainEvent {
  const keywords = b.keywords.map((k) => normTerm(k)).filter((k): k is string => !!k).slice(0, 12);
  const facts = [
    `${whoIs(b)} is a local business followed in the Local section.`,
    b.category ? `Category on Google Maps: ${clip(b.category, 60)}${b.categories.length > 1 ? ` (also ${b.categories.filter((c) => c !== b.category).slice(0, 4).map((c) => clip(c, 40)).join(", ")})` : ""}.` : "",
    b.address ? `Address on Google Maps: ${clip(b.address, 160)}.` : "",
    b.domain ? `Website: ${siteHost(`https://${b.domain}`) ?? clip(b.domain, 80)}.` : "No website on its Google profile.",
    b.rating !== null && b.reviews !== null ? `Google rating ${num(b.rating, 1)} from ${count(b.reviews, "review")} when it was added or last refreshed.` : "",
    keywords.length ? `Keywords followed for it: ${keywords.map((k) => phrase(k)).join(", ")}.` : "",
    b.prompts.length ? `${count(b.prompts.length, "AI question")} tracked for it.` : "",
    "Its map grid, spot checks, nearby businesses, competitor profiles, keyword gaps, AI visibility and reviews are separate items linked to this one.",
  ].filter(Boolean);
  const refs = own(b, { term: 12 });
  for (const k of keywords) refs.add("term", k, "about");
  return {
    sourceKey: `local:business:${b.id}:${sha(facts.join("\n"))}`,
    kind: "local",
    scope: brainScopeOf(b.property),
    runKey: businessItemKey(b.id),
    label: clip(`${nameOf(b.name)}: local business${b.category || b.city ? ` (${[b.category, b.city].filter(Boolean).map((s) => clip(s, 40)).join(", ")})` : ""}`, 200),
    summary: facts.join(" "),
    href: businessHref(b.id, SECTION.business),
    property: b.domain ?? null,
    meta: { businessId: b.id, localKind: "business", cid: b.cid, keywords: keywords.length },
    entities: refs.all(),
    at: opts.at,
    replace: true,
  };
}

/* ───────────────────────────── map grid ───────────────────────────── */

const kwKey = (k: string): string => k.trim().toLowerCase().replace(/\s+/g, " ");

/** The newest two scans of each keyword (newest keywords first, at most 12 keywords). */
function pickGrid(heads: RunHead[]): RunHead[] {
  const by = new Map<string, RunHead[]>();
  for (const h of heads) {
    const k = kwKey(h.label);
    const list = by.get(k) ?? [];
    if (!by.has(k)) {
      if (by.size >= 12) continue;
      by.set(k, list);
    }
    if (list.length < 2) list.push(h);
  }
  return [...by.values()].flat();
}

interface KeywordRow {
  keyword: string;
  at: string;
  size: number;
  radiusKm: number;
  m: RankMetrics;
  prev: RankMetrics | null;
  sameGrid: boolean | null;
  rivals: { name: string; cid: string; domain: string | null; solv: number | null; top1: number; atrp: number | null }[];
}

function gridRows(b: LocalBusiness, runs: RunWith<GridRunData>[]): KeywordRow[] {
  const by = new Map<string, RunWith<GridRunData>[]>();
  for (const r of runs) {
    if (!r.data || !Array.isArray(r.data.points)) continue;
    const k = kwKey(r.data.keyword || r.label);
    (by.get(k) ?? by.set(k, []).get(k)!).push(r);
  }
  return [...by.values()].map(([latest, previous]) => {
    const cid = latest.data.cid || b.cid;
    const places = latest.data.places ?? {};
    const rivals = competitorStats({ points: latest.data.points, places })
      .filter((s) => s.cid !== cid && places[s.cid]?.name && s.found > 0)
      .slice(0, 3)
      .map((s) => ({ name: nameOf(places[s.cid].name), cid: s.cid, domain: places[s.cid].domain ?? null, solv: s.solv, top1: s.top1, atrp: s.atrp }));
    return {
      keyword: latest.data.keyword || latest.label,
      at: at(latest),
      size: latest.data.size,
      radiusKm: latest.data.radiusKm,
      m: metricsFor(latest.data.points, cid),
      prev: previous?.data && Array.isArray(previous.data.points) ? metricsFor(previous.data.points, previous.data.cid || b.cid) : null,
      sameGrid: previous?.data?.center && latest.data.center ? sameGrid(latest.data, previous.data) : null,
      rivals,
    };
  });
}

/** What changed since the keyword's scan before: only the numbers that moved, or that nothing did. */
function change(r: KeywordRow): string {
  const p = r.prev;
  if (!p) return "";
  const moved = [
    pct(p.solv) !== pct(r.m.solv) ? `top 3 was ${pct(p.solv)}` : "",
    p.top1 !== r.m.top1 ? `#1 was ${p.top1}` : "",
    num(p.arp) !== num(r.m.arp) ? `average where found was ${num(p.arp)}` : "",
    num(p.atrp) !== num(r.m.atrp) ? `over all points was ${num(p.atrp)}` : "",
  ].filter(Boolean);
  const grid = r.sameGrid === false ? " (on a different grid)" : "";
  return moved.length ? ` The scan before${grid}: ${moved.join(", ")}.` : ` The same as the scan before${grid}.`;
}

/** The longest a summary may be: what ./ingest keeps. */
const SUMMARY_MAX = 1500;
const GRID_TERMS = "Top 3 share of points is the share of local voice (SoLV); average rank where found is ARP; average over all points, not found counted as 21, is ATRP.";

export function gridParts(b: LocalBusiness, runs: RunWith<GridRunData>[], listed: number): Parts | null {
  const rows = gridRows(b, runs);
  if (!rows.length) return null;
  const top = rows[0];
  const line = (r: KeywordRow): string => {
    const rivals = r.rivals.length ? ` Leading competitors there: ${r.rivals.slice(0, 2).map((c) => `${c.name} (top 3 at ${pct(c.solv)}, #1 at ${c.top1}, average ${num(c.atrp)})`).join(", ")}.` : "";
    return (
      `${phrase(r.keyword)} (${r.size}×${r.size} grid, ${num(r.radiusKm, 1)} km, ${day(r.at)}): top 3 at ${pct(r.m.solv)} of ${count(r.m.points, "point")}, ` +
      `#1 at ${r.m.top1}, average rank ${num(r.m.arp)} where found, ${num(r.m.atrp)} over all points, in the top 20 at ${r.m.found}.${change(r)}${rivals}`
    );
  };
  const head = `${whoIs(b)}: map grid (its Google Maps rank from a grid of points around it), the newest scan of each keyword (${count(rows.length, "keyword")}, ${count(listed, "scan")} remembered).`;
  // The newest keywords in full, as many as fit with every other keyword in short, and the words' meanings at the end.
  const short = (r: KeywordRow) => `${phrase(r.keyword)} top 3 at ${pct(r.m.solv)}, #1 at ${r.m.top1}`;
  const room = SUMMARY_MAX - head.length - GRID_TERMS.length - 2;
  const lines = rows.map(line);
  let detailed: string[] = [];
  let also = "";
  for (let k = Math.min(5, rows.length); k >= 0; k--) {
    detailed = lines.slice(0, k);
    also = k < rows.length ? `Also scanned: ${rows.slice(k).map(short).join("; ")}.` : "";
    const size = detailed.reduce((sum, l) => sum + l.length + 1, 0) + (also ? also.length + 1 : 0);
    if (size <= room) break;
    if (k === 0) also = clip(also, Math.max(0, room - 1));
  }
  const summary = [head, ...detailed, also, GRID_TERMS].filter(Boolean).join("\n");
  const refs = own(b, { term: 12, brand: 8, site: 8 });
  for (const r of rows) refs.add("term", r.keyword, "about");
  for (const r of rows) for (const c of r.rivals) refs.add("brand", c.name).site(c.domain);
  return {
    label: `${nameOf(b.name)}: map grid for ${phrase(top.keyword)}: top 3 at ${pct(top.m.solv)} of points, #1 at ${top.m.top1}`,
    summary,
    meta: {
      keywords: rows.map((r) => ({
        keyword: clip(r.keyword, 80),
        at: r.at,
        points: r.m.points,
        found: r.m.found,
        solv: r.m.solv,
        arp: r.m.arp,
        atrp: r.m.atrp,
        top1: r.m.top1,
        previous: r.prev ? { solv: r.prev.solv, arp: r.prev.arp, atrp: r.prev.atrp, top1: r.prev.top1 } : null,
        rivals: r.rivals.map((c) => ({ name: c.name, solv: c.solv, top1: c.top1, atrp: c.atrp })),
      })),
    },
    entities: refs.all(),
  };
}

/* ───────────────────────────── spot check ───────────────────────────── */

export function spotParts(b: LocalBusiness, run: RunWith<GridRunData>): Parts | null {
  const d = run.data;
  if (!d || !Array.isArray(d.points) || !d.points.length) return null;
  const cid = d.cid || b.cid;
  const places = d.places ?? {};
  const rows = d.points.map((p) => {
    const rank = rankAt(p, cid);
    const first = p.cids?.[0] && p.cids[0] !== cid ? places[p.cids[0]]?.name : null;
    return { keyword: p.keyword ?? d.keyword, rank, first: first ? nameOf(first) : null };
  });
  const found = rows.filter((r) => typeof r.rank === "number");
  const top3 = found.filter((r) => (r.rank as number) <= 3).length;
  const top1 = found.filter((r) => r.rank === 1).length;
  const dist = distanceFrom(b, d.center ?? { lat: null, lng: null });
  const where = `${num(d.center?.lat, 5)}, ${num(d.center?.lng, 5)}${dist !== null ? ` (${km(dist)} km from the business)` : ""}`;
  const refs = own(b, { term: 12, brand: 6 });
  for (const r of rows) refs.add("term", r.keyword, "about");
  for (const r of rows) if (r.first) refs.add("brand", r.first);
  return {
    label: `${nameOf(b.name)}: spot check${dist !== null ? ` ${km(dist)} km away` : ""}: top 3 for ${top3} of ${count(rows.length, "keyword")}`,
    summary: [
      `${whoIs(b)}: spot check, the newest one: Google Maps searched from ${where} on ${day(at(run))}.`,
      `In the top 20 for ${found.length} of ${count(rows.length, "keyword")}, top 3 for ${top3}, #1 for ${top1}.`,
      rows
        .slice(0, 12)
        .map((r) => `${phrase(r.keyword)}: ${typeof r.rank === "number" ? `#${r.rank}` : r.rank === null ? "not in the top 20" : "no result"}${r.first ? ` (#1 there: ${r.first})` : ""}`)
        .join("; ") + ".",
    ].join("\n"),
    meta: { lat: d.center?.lat ?? null, lng: d.center?.lng ?? null, km: dist, keywords: rows.length, found: found.length, top3, top1 },
    entities: refs.all(),
  };
}

/* ───────────────────────────── nearby businesses ───────────────────────────── */

export function neighboursParts(b: LocalBusiness, run: RunWith<NeighboursData>): Parts | null {
  const d = run.data;
  if (!d || !Array.isArray(d.places)) return null;
  const places = d.places.filter((p) => p && p.cid !== b.cid && p.name);
  const byReviews = [...places].sort((x, y) => (y.reviews ?? 0) - (x.reviews ?? 0) || (y.rating ?? 0) - (x.rating ?? 0));
  const ahead = b.reviews !== null ? places.filter((p) => (p.reviews ?? 0) > (b.reviews ?? 0)).length : null;
  const card = (p: Place): string => {
    const dist = distanceFrom(b, p);
    return `${nameOf(p.name)}: ${p.rating !== null ? `${num(p.rating, 1)} from ${count(p.reviews ?? 0, "review")}` : "no rating"}${dist !== null ? `, ${km(dist)} km away` : ""}`;
  };
  const category = clip(d.category || b.category || "local", 60);
  const refs = own(b, { brand: 6, site: 6 });
  for (const p of byReviews.slice(0, 6)) refs.add("brand", p.name).site(p.domain);
  return {
    label: `${nameOf(b.name)}: ${count(places.length, `nearby ${category} business`, `nearby ${category} businesses`)} within ${num(d.radiusKm, 1)} km`,
    summary: [
      `${whoIs(b)}: the newest nearby search (Google business listings, ${day(at(run))}): ${count(places.length, `${category} business`, `${category} businesses`)} within ${num(d.radiusKm, 1)} km${d.total && d.total > places.length ? ` (Google counts ${d.total.toLocaleString("en-US")})` : ""}.`,
      byReviews.length ? `Most reviewed: ${byReviews.slice(0, 5).map(card).join("; ")}.` : "",
      ahead !== null && b.reviews !== null ? `${nameOf(b.name)} has ${count(b.reviews, "review")}: ${ahead === 0 ? "more than any of them" : `${count(ahead, "of them has", "of them have")} more`}.` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    meta: { count: places.length, radiusKm: d.radiusKm, category, ahead },
    entities: refs.all(),
  };
}

/* ───────────────────────────── competitor profiles ───────────────────────────── */

type InfoData = { cid?: string; details?: ProfileDetails | null };

/** The newest profile of each competitor (at most 6). */
function pickInfo(heads: RunHead[]): RunHead[] {
  const seen = new Set<string>();
  const out: RunHead[] = [];
  for (const h of heads) {
    const cid = typeof h.summary?.cid === "string" ? h.summary.cid : h.label;
    if (seen.has(cid)) continue;
    seen.add(cid);
    out.push(h);
    if (out.length >= 6) break;
  }
  return out;
}

export function infoParts(b: LocalBusiness, runs: RunWith<InfoData>[]): Parts | null {
  const profiles = runs.map((r) => ({ run: r, d: r.data?.details })).filter((x): x is { run: RunWith<InfoData>; d: ProfileDetails } => !!x.d?.place?.name);
  if (!profiles.length) return null;
  const line = ({ run, d }: { run: RunWith<InfoData>; d: ProfileDetails }): string => {
    const p = d.place;
    const dist = distanceFrom(b, p);
    const dist5 = d.ratingDistribution ? Object.values(d.ratingDistribution).reduce((s, v) => s + v, 0) : 0;
    const five = d.ratingDistribution && dist5 ? d.ratingDistribution["5"] / dist5 : null;
    const facts = [
      p.rating !== null ? `${num(p.rating, 1)} from ${count(p.reviews ?? 0, "review")}` : "no rating",
      five !== null ? `${pct(five)} five-star` : "",
      p.photos !== null ? count(p.photos, "photo") : "",
      p.claimed === true ? "profile claimed" : p.claimed === false ? "profile not claimed" : "",
      d.hours ? `open ${Object.values(d.hours).filter((h) => Array.isArray(h) && h.length).length} days a week` : "",
    ].filter(Boolean);
    return `${nameOf(p.name)} (${[p.category ? clip(p.category, 40) : null, dist !== null ? `${km(dist)} km away` : null].filter(Boolean).join(", ")}): ${facts.join(", ")}; profile bought ${day(at(run))}`;
  };
  const latest = profiles[0];
  const refs = own(b, { brand: 6, site: 6 });
  for (const { d } of profiles) refs.add("brand", d.place.name).site(d.place.domain);
  return {
    label:
      profiles.length === 1
        ? `${nameOf(b.name)}: competitor profile of ${nameOf(latest.d.place.name)}: ${latest.d.place.rating !== null ? `${num(latest.d.place.rating, 1)} from ${count(latest.d.place.reviews ?? 0, "review")}` : "no rating"}`
        : `${nameOf(b.name)}: ${count(profiles.length, "competitor profile")}, newest ${nameOf(latest.d.place.name)}`,
    summary: [`${whoIs(b)}: Google Business Profiles bought for its competitors, the newest of each.`, ...profiles.map((x) => `${line(x)}.`)].join("\n"),
    meta: { profiles: profiles.map(({ d }) => ({ name: nameOf(d.place.name), rating: d.place.rating, reviews: d.place.reviews })) },
    entities: refs.all(),
  };
}

/* ───────────────────────────── keyword gaps ───────────────────────────── */

export function gapsParts(b: LocalBusiness, run: RunWith<GapRunData>): Parts | null {
  const d = run.data;
  if (!d || !d.parts || !Array.isArray(d.competitors)) return null;
  const { rows, all, local } = opportunities(d, b);
  const compared = d.competitors.filter((c) => d.parts[c.domain]?.status === "done");
  const best = (local ? rows.filter((r) => r.local !== null) : rows).slice(0, 8);
  const refs = own(b, { term: 10, site: 6 }).site(d.you, "about");
  for (const c of compared) refs.site(c.domain);
  for (const r of best) refs.add("term", r.keyword);
  const who = (c: (typeof compared)[number]) => `${siteHost(`https://${c.domain}`) ?? clip(c.domain, 60)}${c.name ? ` (${nameOf(c.name)})` : ""}`;
  return {
    label: `${nameOf(b.name)}: ${count(local, "local keyword gap")} against ${count(compared.length, "competitor")}`,
    summary: [
      `${whoIs(b)}: the newest keyword gap check (DataForSEO Labs, ${clip(d.locationName, 60)}, ${day(at(run))}) of its website ${clip(d.you, 80)} against ${compared.map(who).join(", ") || "no competitor that answered"}.`,
      `${count(all, "keyword")} where a competitor ranks and the site doesn't, or the site is past page 1; ${local} of them look local.`,
      best.length
        ? `Best by score (searches a month × ease × competitors ranking × distance from page 1): ${best
            .map((r) => `${phrase(r.keyword)} ${r.volume.toLocaleString("en-US")} searches a month, difficulty ${r.kd ?? "unknown"}, score ${r.score.toLocaleString("en-US")}, ${r.you === null ? "the site not in the top 100" : `the site at #${r.you}`}, ${count(r.ranking, "competitor")} ranking`)
            .join("; ")}.`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
    meta: {
      gaps: local,
      keywords: all,
      competitors: compared.map((c) => c.domain),
      top: best.map((r) => ({ keyword: clip(r.keyword, 80), volume: r.volume, kd: r.kd, score: r.score, you: r.you })),
    },
    entities: refs.all(),
  };
}

/* ───────────────────────────── AI visibility ───────────────────────────── */

/** The places this business's runs know (lib/local/gaps/sources knownFor), read with brainDb. */
async function knownPlaces(b: LocalBusiness): Promise<Place[]> {
  const db = await need();
  const { rows } = await db.query<Row>(
    `SELECT ${HEAD} FROM local_runs WHERE business_id = $1 AND status = 'done' AND kind IN ('grid','neighbours','info') ORDER BY created_at DESC LIMIT 400`,
    [b.id],
  );
  const heads = rows.map(headOf);
  const grids = await withData<unknown>(latestGridRuns(heads, 10));
  const others = await withData<unknown>(heads.filter((h) => h.kind === "neighbours" || h.kind === "info").slice(0, 10));
  const byCid = new Map<string, Place>();
  for (const r of grids) {
    const g = gridOf({ id: r.id, label: r.label, createdAt: r.createdAt, data: r.data });
    for (const [cid, p] of g?.places ?? []) if (!byCid.has(cid)) byCid.set(cid, p);
  }
  for (const r of others) for (const p of placesIn(r.data)) if (!byCid.has(p.cid)) byCid.set(p.cid, p);
  return [...byCid.values()];
}

export function aiParts(b: LocalBusiness, run: RunWith<AiRunData>, places: Place[]): Parts | null {
  const d = run.data;
  if (!d || !Array.isArray(d.tasks) || !Array.isArray(d.engines)) return null;
  const a = analyse(d, knownBusinesses(places, b.cid), { name: b.name, domain: b.domain }, ignoreWords(b));
  if (!a.answers) return null;
  // Only businesses a map scan or a profile knows, by their Google name. A name only an answer gave is
  // the AI's words: counted, never kept.
  const named = a.leaderboard.filter((c) => c.you || c.known).slice(0, 6);
  const unknown = a.leaderboard.filter((c) => !c.you && !c.known).length;
  const cited = a.sources.slice(0, 5);
  const engines = a.engines.filter((e) => e.answers > 0);
  const prompts = d.prompts.map((p) => normPrompt(p)).filter((p): p is string => !!p);
  const refs = own(b, { brand: 6, site: 6, prompt: 5 });
  for (const c of named) if (!c.you) refs.add("brand", c.name).site(c.domain);
  for (const s of cited) if (s.kind !== "you") refs.site(s.domain);
  for (const p of prompts.slice(0, 5)) refs.add("prompt", p);
  const contender = (c: (typeof named)[number]) =>
    `${c.you ? `${nameOf(b.name)} (this business)` : nameOf(c.name)} in ${pct(c.share)} of answers, average position ${num(c.avgPosition, 1)}, first in ${c.first}`;
  return {
    label: `${nameOf(b.name)}: named in ${pct(a.share)} of AI answers, average position ${num(a.avgPosition, 1)}`,
    summary: [
      `${whoIs(b)}: the newest AI visibility check (${day(at(run))}): ${count(a.prompts, "question")} asked on ${d.engines.map((e) => ENGINE_LABEL[e] ?? e).join(", ")}; ${count(a.answers, "answer")} came back, ${a.mentioned} name the business (${pct(a.share)}), at average position ${num(a.avgPosition, 1)} among the businesses each answer names; ${a.cited} cite its website.`,
      engines.length ? `By engine: ${engines.map((e) => `${ENGINE_LABEL[e.engine] ?? e.engine} ${pct(e.share)} of ${count(e.answers, "answer")}, average position ${num(e.avgPosition, 1)}`).join("; ")}.` : "",
      named.length ? `Businesses the answers name most: ${named.map(contender).join("; ")}.` : "",
      unknown ? `Plus ${count(unknown, "other name")} no map scan has found (not kept: those are the AI's words).` : "",
      cited.length ? `Sites the answers cite most: ${cited.map((s) => `${s.domain}${s.kind === "you" ? " (this business's site)" : ""} in ${count(s.answers, "answer")}`).join(", ")}.` : "",
      prompts.length ? `Questions asked include ${prompts.slice(0, 3).map((p) => phrase(p, 100)).join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    meta: {
      prompts: a.prompts,
      answers: a.answers,
      mentioned: a.mentioned,
      share: a.share,
      avgPosition: a.avgPosition,
      engines: engines.map((e) => ({ engine: e.engine, share: e.share, avgPosition: e.avgPosition })),
      named: named.map((c) => ({ name: c.you ? nameOf(b.name) : nameOf(c.name), share: c.share, avgPosition: c.avgPosition })),
    },
    entities: refs.all(),
  };
}

/* ───────────────────────────── reviews ───────────────────────────── */

/** A topic word as kept: letters and digits only, at most three words. */
const topicWord = (raw: string): string | null => {
  const t = raw.toLowerCase().replace(/\s+/g, " ").trim();
  return /^[\p{L}\p{N}'’-]+(?: [\p{L}\p{N}'’-]+){0,2}$/u.test(t) && t.length <= 40 ? t : null;
};

export function reviewsParts(b: LocalBusiness, runs: RunWith<PullData>[], now = Date.now()): Parts | null {
  const pulls = runs.filter((r) => r.data && Array.isArray(r.data.targets)).map((r) => ({ createdAt: r.createdAt, data: r.data }));
  if (!pulls.length) return null;
  const sets = mergeRuns(pulls, b.cid);
  const mine = sets.find((s) => s.own);
  const others = compare(sets, now).filter((r) => !r.own).slice(0, 4);
  const refs = own(b, { brand: 4, term: 6 });
  for (const o of others) refs.add("brand", o.name);
  const lines: string[] = [`${whoIs(b)}: Google reviews, ${count(pulls.length, "pull")} merged (newest ${day(at(runs[0]))}).`];
  const meta: Record<string, unknown> = { pulls: pulls.length };
  let label = `${nameOf(b.name)}: reviews of ${count(others.length, "competitor")}`;
  if (mine) {
    const v = velocity(mine.reviews, now, mine.coverage);
    const r = replies(mine.reviews);
    const base = baseOf(mine);
    const t48 = base ? targetRows(base, v, [4.8])[0] : null;
    const t = topics(mine.reviews, { exclude: nameWords(b.name), limit: 5 });
    const happy = t.happy.map((x) => ({ w: topicWord(x.phrase), n: x.count })).filter((x): x is { w: string; n: number } => !!x.w);
    const unhappy = t.unhappy.map((x) => ({ w: topicWord(x.phrase), n: x.count })).filter((x): x is { w: string; n: number } => !!x.w);
    for (const x of [...happy.slice(0, 3), ...unhappy.slice(0, 3)]) refs.add("term", x.w);
    const rating = mine.rating ?? null;
    const total = mine.reviewsCount ?? mine.reviews.length;
    label = `${nameOf(b.name)}: reviews ${rating !== null ? `${num(rating, 1)} from ${count(total, "review")}` : `${count(total, "review")}`}, ${v.perMonth !== null ? `${num(v.perMonth, 1)} new a month` : "pace unknown"}, ${pct(r.rate)} answered`;
    lines.push(
      `Google shows ${rating !== null ? `${num(rating, 1)} stars from ${count(total, "review")}` : count(total, "review")}; ${mine.reviews.length.toLocaleString("en-US")} pulled${mine.coverage.complete ? " (every one)" : ""}.`,
      v.perMonth !== null ? `New reviews: ${num(v.perMonth, 1)} a month over ${num(v.months, 1)} months${v.partial ? " (all the pulls reach back to)" : ""}.` : "New reviews a month: not enough history pulled to tell.",
      `The owner answered ${r.answered} of ${count(r.total, "pulled review")} (${pct(r.rate)})${r.medianHours !== null ? `, half of the replies within ${num(r.medianHours, 0)} hours of the review` : ""}.`,
      t48 ? (t48.already ? "It's at a 4.8 average already." : `To reach a 4.8 average: ${count(t48.needed, "more five-star review")}${t48.monthsAllFive !== null ? `, about ${num(t48.monthsAllFive, 0)} months at the current pace if every new one were five stars` : ""}.`) : "",
      happy.length ? `What happy reviewers mention most: ${happy.map((x) => `${phrase(x.w, 40)} (${x.n})`).join(", ")}.` : "",
      unhappy.length ? `What unhappy reviewers mention most: ${unhappy.map((x) => `${phrase(x.w, 40)} (${x.n})`).join(", ")}.` : "",
    );
    Object.assign(meta, {
      count: total,
      rating,
      pulled: mine.reviews.length,
      perMonth: v.perMonth,
      responseRate: r.rate,
      needed48: t48 ? t48.needed : null,
      happy: happy.map((x) => x.w),
      unhappy: unhappy.map((x) => x.w),
    });
  }
  if (others.length) {
    lines.push(
      `Competitors pulled: ${others
        .map(
          (o) =>
            `${nameOf(o.name)} ${o.rating !== null ? `${num(o.rating, 1)} from ${count(o.reviewsCount ?? o.pulled, "review")}` : count(o.reviewsCount ?? o.pulled, "review")}, ${o.perMonth !== null ? `${num(o.perMonth, 1)} new a month` : "pace unknown"}, answers ${pct(o.responseRate)}${o.monthsToPass === 0 ? " (fewer reviews than this business)" : o.monthsToPass !== null ? ` (this business passes its count in about ${num(o.monthsToPass, 0)} months)` : ""}`,
        )
        .join("; ")}.`,
    );
  }
  return { label, summary: lines.filter(Boolean).join("\n"), meta, entities: refs.all() };
}

/* ───────────────────────────── building an item ───────────────────────────── */

/**
 * The item of one kind for a business, made from these runs (finished, newest first): the ones it lists.
 * Reads the data it needs; null when nothing in them can be told.
 */
export async function buildItem(b: LocalBusiness, kind: LocalItemKind, listed: RunHead[], opts: EventOpts): Promise<BrainEvent | null> {
  if (!listed.length) return null;
  let parts: Parts | null = null;
  switch (kind) {
    case "grid":
      parts = gridParts(b, await withData<GridRunData>(pickGrid(listed)), listed.length);
      break;
    case "spot": {
      const [run] = await withData<GridRunData>(listed.slice(0, 1));
      parts = run ? spotParts(b, run) : null;
      break;
    }
    case "neighbours": {
      const [run] = await withData<NeighboursData>(listed.slice(0, 1));
      parts = run ? neighboursParts(b, run) : null;
      break;
    }
    case "info":
      parts = infoParts(b, await withData<InfoData>(pickInfo(listed)));
      break;
    case "gaps": {
      const [run] = await withData<GapRunData>(listed.slice(0, 1));
      parts = run ? gapsParts(b, run) : null;
      break;
    }
    case "ai": {
      const [run] = await withData<AiRunData>(listed.slice(0, 1));
      parts = run ? aiParts(b, run, await knownPlaces(b)) : null;
      break;
    }
    case "reviews":
      parts = reviewsParts(b, await withData<PullData>(listed.slice(0, 30)));
      break;
  }
  return parts ? itemEvent(b, kind, parts, listed, opts) : null;
}

/* ───────────────────────────── recording ───────────────────────────── */

/**
 * The events that remember a finished run: the business's item, then the run's item (the newest run
 * wins; it lists the runs the item already had, the ones still there, and `extra`). Worked out in the
 * Brain's queue. Resolves once written (or skipped); never rejects.
 */
function remember(runId: string, extra: string[] = []): Promise<string | null> {
  void recordBrainEventWith(async () => {
    const run = await runHead(runId);
    if (!run || run.status !== "done" || !isItemKind(run.kind)) return null;
    const b = await readBusiness(run.businessId);
    return b ? businessEvent(b, { at: at(run) }) : null;
  });
  return recordBrainEventWith(async () => {
    const run = await runHead(runId);
    if (!run || run.status !== "done" || !isItemKind(run.kind)) return null;
    const b = await readBusiness(run.businessId);
    if (!b) return null;
    const item = await readItem(itemNodeId(brainScopeOf(b.property), b.id, run.kind));
    const keep = new Set([run.id, ...extra, ...listedRuns(item?.meta)]);
    const listed = (await doneHeads(b.id, run.kind)).filter((h) => keep.has(h.id));
    return buildItem(b, run.kind, listed, { sourceKey: runSourceKey(run.id), at: at(run) });
  });
}

/**
 * A run of the user's finished: remember it in its business's Brain. Call it once the run is saved as
 * done (a failed or interrupted run is left out). Fire-and-forget; never throws.
 */
export function recordLocalRun(runId: string | null | undefined): void {
  try {
    if (runId) void remember(runId).catch(() => null);
  } catch {
    // Remembering is best-effort; the run itself is saved.
  }
}

/* ───────────────────────────── deleting ───────────────────────────── */

async function forgetBusinessNodes(businessId: string): Promise<number> {
  const { rows } = await (await need()).query<{ id: string }>("SELECT id FROM brain_nodes WHERE kind = 'local' AND meta->>'businessId' = $1", [businessId]);
  return rows.length ? forgetNodes(rows.map((r) => r.id)) : 0;
}

/** Make an item say only what these runs (its runs that are left, newest first) say. */
async function rewrite(nodeId: string, item: ItemRow, ev: BrainEvent, left: RunHead[], deletedWasListed: boolean): Promise<void> {
  const db = await need();
  const hits = Math.max(left.length, item.hits - (deletedWasListed ? 1 : 0));
  await db.query(
    `UPDATE brain_nodes
        SET label = $2, summary = $3, href = $4, property = $5, meta = $6::jsonb, embedding = NULL,
            created_at = $7::timestamptz, last_seen_at = $8::timestamptz, hits = $9,
            touched_at = date_trunc('milliseconds', now())
      WHERE id = $1`,
    [nodeId, clip(ev.label, 200), ev.summary ? clip(ev.summary, 1500) : null, ev.href ?? null, ev.property ?? null, JSON.stringify(ev.meta ?? {}), at(left[left.length - 1]), at(left[0]), hits],
  );
  // What AI chat could still find, and the links to similar items, came from the old text.
  await db.query(`DELETE FROM kb_pages WHERE ${BRAIN_KB_SQL} AND url = $1`, [`brain://${nodeId}`]);
  const similar = await db.query<{ source: string; target: string }>(
    "DELETE FROM brain_edges WHERE kind = 'similar' AND (source = $1 OR target = $1) RETURNING source, target",
    [nodeId],
  );
  await tombstone(similar.rows.map((e) => ({ kind: "edge" as const, key: edgeTombKey(e.source, e.target, "similar") })));
  await replaceContent(nodeId, ev);
}

/**
 * The user deleted a run (call it after the delete, with the run as it was). Its item is rebuilt from
 * the runs it lists that are left, or forgotten with the last of them. A run the item never listed
 * (finished while remembering was paused, or before a Forget) changes nothing, unless no run of that
 * kind is left at all. Waits for the Brain; never throws.
 */
export async function localRunDeleted(run: { id: string; businessId: string; kind: string } | null | undefined): Promise<void> {
  if (!run || !isItemKind(run.kind)) return;
  const kind = run.kind;
  const rebuilt: { id: string; event: BrainEvent }[] = [];
  try {
    await inBrainQueue(() =>
      inTransaction(async () => {
        const b = await readBusiness(run.businessId);
        if (!b) {
          await forgetBusinessNodes(run.businessId);
          return;
        }
        const nodeId = itemNodeId(brainScopeOf(b.property), b.id, kind);
        const item = await readItem(nodeId);
        if (!item) return;
        const listed = listedRuns(item.meta);
        const heads = await doneHeads(b.id, kind);
        const wasListed = listed.includes(run.id);
        if (!wasListed && heads.some((h) => h.id !== run.id)) return;
        const left = heads.filter((h) => h.id !== run.id && listed.includes(h.id));
        const event = left.length ? await buildItem(b, kind, left, { sourceKey: runSourceKey(left[0].id), at: at(left[0]) }) : null;
        if (!event) {
          await forgetNodes([nodeId]);
          return;
        }
        await rewrite(nodeId, item, event, left, wasListed);
        rebuilt.push({ id: nodeId, event });
      }),
    );
  } catch (err) {
    console.warn("[brain] couldn't bring a Local item into line after a run was deleted:", (err as Error)?.message ?? err);
  } finally {
    for (const r of rebuilt) indexRebuilt(r.id, r.event);
  }
}

/** The user deleted a business (and every run of it): every item of it goes. Waits for the Brain; never throws. */
export async function localBusinessDeleted(businessId: string | null | undefined): Promise<void> {
  if (!businessId) return;
  try {
    await inBrainQueue(() => inTransaction(() => forgetBusinessNodes(businessId)));
  } catch (err) {
    console.warn("[brain] couldn't forget a deleted Local business:", (err as Error)?.message ?? err);
  }
}

/* ───────────────────────────── backfill ───────────────────────────── */

/** Events per call: each is a few batched statements on the one PGlite connection. */
const MAX_EVENTS = 400;
/** Leave the live recorders room in the ingest queue (it drops events past 400). */
const BACKLOG_LIMIT = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs that finished before the Brain recorded Local work: folded in once, in the shapes recorded live
 * (one item per business and kind, dated by its newest run). Idempotent: a run is skipped once its
 * ledger key is there (recorded live, recorded here, seen while paused, or before a Forget), so this
 * never brings back an item the user forgot and never counts a run twice. Bounded per call; the rest
 * is picked up next time. Called once per process by lib/brain/activity-backfill (never while paused).
 */
export async function backfillLocalActivity(): Promise<{ items: number; runs: number }> {
  const db = await brainDb();
  if (!db) return { items: 0, runs: 0 };
  const { rows } = await db.query<{ id: string; business_id: string; kind: string }>(
    `SELECT r.id, r.business_id, r.kind
       FROM local_runs r JOIN local_businesses b ON b.id = r.business_id
      WHERE r.status = 'done' AND r.kind = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM brain_ingested i WHERE i.source_key = 'local:run:' || r.id)
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 4000`,
    [[...LOCAL_ITEM_KINDS]],
  );
  // One item per business and kind: the newest run records it, the others join its list.
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    const key = `${r.business_id}\u0000${r.kind}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(String(r.id));
  }
  let items = 0;
  let runs = 0;
  for (const ids of [...groups.values()].slice(0, MAX_EVENTS)) {
    for (let i = 0; i < 600 && ingestBacklog() > BACKLOG_LIMIT; i++) await sleep(100);
    await waitForEmbedRoom();
    const [newest, ...older] = ids;
    await remember(newest, older);
    // Written, or seen while paused: either way the others were dealt with too.
    if (await isIngested(runSourceKey(newest)).catch(() => false)) {
      await markIngested(older.map(runSourceKey));
      items += 1;
      runs += ids.length;
    }
  }
  return { items, runs };
}
