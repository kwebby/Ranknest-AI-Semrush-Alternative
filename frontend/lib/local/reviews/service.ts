/**
 * What the reviews route answers and checks. Server-only.
 *
 * Competitors come from what's already been bought: the newest map grid scan's places, the newest nearby search,
 * the business's watched list, and competitors pulled before. Nothing is looked up to find them.
 */

import { pg } from "@/lib/db/pg";
import { isOwned } from "../paid";
import { getRun, latestRun, listRuns } from "../store";
import type { LocalBusiness, LocalRunSummary } from "../types";
import { draftsOf } from "./drafts";
import { mergeRuns } from "./merge";
import { writerInfo } from "./writer";
import { depthOf, type OrderTarget } from "./order";
import type { ActivePull, Candidate, PullData, ReviewSet, ReviewsProgress, ReviewsReply } from "./types";
import { MAX_COMPETITORS } from "./types";

type Item = Record<string, unknown>;
const record = (v: unknown): Item => (v && typeof v === "object" && !Array.isArray(v) ? (v as Item) : {});
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The places a grid or nearby run kept, whatever the exact shape: a list or a map of Places (name, rating,
 * reviews) or of DataForSEO items (title, rating.value, rating.votes_count).
 */
export function placesIn(data: unknown): { cid: string; name: string; rating: number | null; reviews: number | null }[] {
  const d = record(data);
  const raw = d.places ?? d.competitors ?? d.businesses;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw) : [];
  const out: { cid: string; name: string; rating: number | null; reviews: number | null }[] = [];
  for (const p of list.map(record)) {
    const cid = text(p.cid) ?? (typeof p.cid === "number" ? String(p.cid) : null);
    const name = text(p.name) ?? text(p.title);
    if (!cid || !name) continue;
    const rating = record(p.rating);
    out.push({ cid, name, rating: num(p.rating) ?? num(rating.value), reviews: num(p.reviews) ?? num(rating.votes_count) });
  }
  return out;
}

/** From a grid scan's points (each a list of cids in the order Maps showed them): how often each place was in the top 3. */
export function top3In(data: unknown): { counts: Map<string, number>; of: number } {
  const points = Array.isArray(record(data).points) ? (record(data).points as unknown[]) : [];
  const counts = new Map<string, number>();
  let of = 0;
  for (const p of points) {
    const cids = record(p).cids;
    if (!Array.isArray(cids)) continue;
    of++;
    for (const cid of cids.slice(0, 3)) if (typeof cid === "string") counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }
  return { counts, of };
}

export async function candidatesOf(business: LocalBusiness, sets: readonly ReviewSet[]): Promise<Candidate[]> {
  const found = new Map<string, Omit<Candidate, "pulled" | "top3">>();
  const add = (c: Omit<Candidate, "pulled" | "top3">) => {
    if (c.cid === business.cid) return;
    const was = found.get(c.cid);
    if (!was) found.set(c.cid, c);
    else found.set(c.cid, { ...was, name: was.name.startsWith("Competitor ") ? c.name : was.name, rating: was.rating ?? c.rating, reviews: was.reviews ?? c.reviews });
  };
  const [grid, nearby] = await Promise.all([latestRun(business.id, "grid").catch(() => null), latestRun(business.id, "neighbours").catch(() => null)]);
  for (const s of sets) if (!s.own) add({ cid: s.cid, name: s.name, rating: s.rating, reviews: s.reviewsCount, source: "pulled" });
  for (const p of placesIn(grid?.data)) add({ ...p, source: "grid" });
  for (const p of placesIn(nearby?.data)) add({ ...p, source: "nearby" });
  for (const cid of business.watched) add({ cid, name: `Competitor ${cid.slice(-6)}`, rating: null, reviews: null, source: "watched" });
  const pulled = new Set(sets.filter((s) => !s.own).map((s) => s.cid));
  const watched = new Set(business.watched);
  const { counts, of } = top3In(grid?.data);
  const top = (cid: string) => counts.get(cid) ?? 0;
  // Pulled before, then the user's own picks, then the ones that beat the business on the map most, then the busiest.
  return [...found.values()]
    .map((c) => ({ ...c, pulled: pulled.has(c.cid), top3: of ? { points: top(c.cid), of } : null }))
    .sort((a, b) => Number(b.pulled) - Number(a.pulled) || Number(watched.has(b.cid)) - Number(watched.has(a.cid)) || top(b.cid) - top(a.cid) || (b.reviews ?? -1) - (a.reviews ?? -1))
    .slice(0, 40);
}

const activeOf = (r: { id: string; label: string; status: ActivePull["status"]; createdAt: string; finishedAt: string | null; cost: number | null; note: string | null; data: PullData }): ActivePull => ({
  id: r.id,
  label: r.label,
  status: r.status,
  createdAt: r.createdAt,
  finishedAt: r.finishedAt,
  cost: r.cost,
  note: r.note,
  targets: (r.data?.targets ?? []).map((t) => ({ cid: t.cid, name: t.name, own: t.own, depth: t.depth, status: t.status, note: t.note })),
});

/** Every pull of a business with its data, oldest first. */
export async function pullsOf(businessId: string): Promise<{ summaries: LocalRunSummary[]; runs: (ActivePull & { data: PullData })[] }> {
  const summaries = await listRuns(businessId, "reviews");
  const runs: (ActivePull & { data: PullData })[] = [];
  for (const s of [...summaries].reverse()) {
    const full = await getRun<PullData>(s.id);
    if (full && Array.isArray(full.data?.targets)) runs.push({ ...activeOf(full), data: full.data });
  }
  return { summaries, runs };
}

export async function replyFor(business: LocalBusiness): Promise<ReviewsReply> {
  const { runs } = await pullsOf(business.id);
  const sets = mergeRuns(runs, business.cid);
  const [candidates, drafts, writer] = await Promise.all([candidatesOf(business, sets), draftsOf(business.id), writerInfo()]);
  const newestFirst = [...runs].reverse();
  const active = newestFirst.filter((r) => r.status === "running").map(({ data: _d, ...a }) => a);
  const lastRun = newestFirst.find((r) => r.status !== "running");
  const last = lastRun ? (({ data: _d, ...a }) => a)(lastRun) : null;
  return { drafts, writer, sets, candidates, active, last };
}

/** A pull order as the page sent it, checked against what's offered. A string says what's wrong. */
export function orderOf(body: Record<string, unknown>, business: LocalBusiness, sets: readonly ReviewSet[], candidates: readonly Candidate[]): OrderTarget[] | string {
  const targets: OrderTarget[] = [];
  const ownSet = sets.find((s) => s.own);
  const ownAsk = record(body.own);
  if (body.own != null) {
    const mode = ownAsk.mode === "new" ? "new" : "first";
    if (mode === "new" && !ownSet) return "Pull your reviews once before asking for only the new ones.";
    const depth = depthOf(mode, ownAsk.depth, ownSet?.reviewsCount ?? business.reviews);
    if (depth === null) return ownAsk.depth === "all" ? "Google's review count for this business isn't known, so “all” can't be priced. Pick a number." : "Pick how many of your reviews to pull.";
    targets.push({ cid: business.cid, name: business.name, own: true, depth, mode });
  }
  const asked = Array.isArray(body.competitors) ? body.competitors.map(record) : [];
  const seen = new Set<string>();
  for (const c of asked) {
    const cid = text(c.cid);
    if (!cid || seen.has(cid) || cid === business.cid) continue;
    seen.add(cid);
    const known = candidates.find((k) => k.cid === cid);
    if (!known) return "That competitor isn't one of this business's. Refresh the page and pick again.";
    const set = sets.find((s) => s.cid === cid);
    const mode = c.mode === "new" && set ? "new" : "first";
    const depth = depthOf(mode, c.depth, set?.reviewsCount ?? known.reviews);
    if (depth === null) return `Pick how many of ${known.name}'s reviews to pull.`;
    targets.push({ cid, name: set?.name ?? known.name, own: false, depth, mode });
  }
  if (targets.filter((t) => !t.own).length > MAX_COMPETITORS) return `Pick at most ${MAX_COMPETITORS} competitors at a time.`;
  if (!targets.length) return "Pick what to pull: your reviews, a competitor's, or both.";
  return targets;
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);

/**
 * What the page asks every few seconds while a pull is collected: the running pulls with each target's status, and
 * which pull finished last. The database hands back only those fields (the reviews in a run's data never leave it),
 * so asking often stays cheap however many reviews have been pulled.
 */
export async function progressOf(businessId: string): Promise<ReviewsProgress> {
  const db = await pg();
  if (!db) return { active: [], lastId: null, unowned: false };
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT id, label, status, cost, note, created_at, finished_at,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('cid', t->'cid', 'name', t->'name', 'own', t->'own', 'depth', t->'depth', 'status', t->'status', 'note', t->'note'))
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(data->'targets') = 'array' THEN data->'targets' ELSE '[]'::jsonb END) AS t), '[]'::jsonb) AS targets
     FROM local_runs WHERE business_id=$1 AND kind='reviews' AND status='running' ORDER BY created_at DESC`,
    [businessId],
  );
  const active: ActivePull[] = rows.map((r) => ({
    id: String(r.id),
    label: String(r.label ?? ""),
    status: "running",
    createdAt: iso(r.created_at) ?? "",
    finishedAt: iso(r.finished_at),
    cost: typeof r.cost === "number" ? r.cost : null,
    note: typeof r.note === "string" ? r.note : null,
    targets: (Array.isArray(r.targets) ? r.targets : []) as ActivePull["targets"],
  }));
  const last = (await listRuns(businessId, "reviews", 20)).find((r) => r.status !== "running") ?? null;
  return { active, lastId: last?.id ?? null, unowned: active.some((a) => !isOwned(a.id)) };
}
