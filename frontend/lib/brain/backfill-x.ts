/**
 * Backfill for X Master activity that happened before the Brain recorded it: profiles, tracked
 * accounts and trackers, indexing runs, sample posts, sources and images, saved ideas, drafts
 * (saved, scheduled and posted) and agent chats — each folded into its profile's own Brain, in
 * the shapes ./x-activity records live. Called once per process by ./activity-backfill.
 *
 * Idempotent: every event carries the same per-row-version source key the live recorders use
 * (`x:draft:<id>:<updated_at>`) and keys already in brain_ingested are skipped, so this is a
 * no-op once everything is in, never re-counts what was recorded live, and never brings back a
 * node the user forgot (forgetting keeps the ledger). Bounded: at most MAX_EVENTS writes per
 * call, each awaited so the ingest queue never overflows; the rest is picked up next time.
 * Nodes are dated by their rows' own timestamps, so a draft from March does not read as today.
 *
 * Only profiles that still exist are folded in: rows a deleted profile left behind (its chats,
 * before deleteProfile swept them) must not bring its Brain back.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { listAccounts } from "@/lib/x/store";
import { listAssets } from "@/lib/x/assets";
import { listChats, listDrafts, listIdeas, listProfiles, listSamples, listTrackers } from "@/lib/x/profiles";
import type { XProfile } from "@/lib/x/types";
import { recordBrainEvent, waitForEmbedRoom } from "./ingest";
import {
  accountsEvent,
  assetEvent,
  chatEvent,
  draftEvent,
  ideaEvent,
  indexEvent,
  profileEvent,
  samplesEvent,
  trackerEvent,
  xScopeOf,
} from "./x-activity";
import type { BrainEvent } from "./types";

/** Writes per call. Each is a handful of batched statements on the one PGlite connection. */
const MAX_EVENTS = 400;

/** The newest of some timestamps, for a node that stands for several rows. */
const latest = (stamps: (string | null | undefined)[]): string | undefined => {
  let best: string | undefined;
  for (const s of stamps) {
    if (s && Number.isFinite(Date.parse(s)) && (!best || Date.parse(s) > Date.parse(best))) best = s;
  }
  return best;
};

/** Everything one profile has done, as events — setup first, so later nodes can link to earlier ones. */
async function profileEvents(profile: XProfile): Promise<BrainEvent[]> {
  const db = await pg();
  if (!db) return [];
  const { property } = profile;
  const out: (BrainEvent | null)[] = [profileEvent(profile, { at: profile.updatedAt })];

  const accounts = await listAccounts(property);
  const { rows } = await db.query<{ at: unknown }>(
    "SELECT max(updated_at) AS at FROM x_accounts WHERE property = $1",
    [property],
  );
  const stamp = rows[0]?.at;
  const accountsAt = stamp instanceof Date ? stamp.toISOString() : typeof stamp === "string" ? stamp : undefined;
  out.push(accountsEvent(property, accounts, { at: accountsAt }));
  for (const a of accounts) {
    if (!a.lastIndexedAt) continue;
    out.push(
      indexEvent(
        {
          property,
          handle: a.handle,
          accountId: a.id,
          role: a.role,
          lastIndexedAt: a.lastIndexedAt,
          posts: a.postCount ?? 0,
        },
        { at: a.lastIndexedAt },
      ),
    );
  }

  for (const t of await listTrackers(property)) out.push(trackerEvent(t, { at: t.createdAt }));

  const samples = await listSamples(property);
  out.push(samplesEvent(property, samples, { at: latest(samples.map((s) => s.createdAt)) }));

  for (const a of await listAssets(property)) {
    if (a.status === "ready") out.push(assetEvent(a, { at: a.createdAt }));
  }
  // Saved ideas before drafts, so a draft written from one links to it.
  for (const i of await listIdeas(property, { savedOnly: true, limit: 200 })) {
    out.push(ideaEvent(i, { at: i.createdAt }));
  }
  for (const d of await listDrafts(property, 500)) out.push(draftEvent(d, { at: d.updatedAt }));
  for (const c of await listChats(property, 200)) out.push(chatEvent(c, { at: c.updatedAt }));

  return out.filter((ev): ev is BrainEvent => !!ev);
}

/** The events whose source key is not in the ingest ledger yet — one query for the lot. */
async function notIngested(events: BrainEvent[]): Promise<BrainEvent[]> {
  if (!events.length) return [];
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<{ source_key: string }>(
    "SELECT source_key FROM brain_ingested WHERE source_key = ANY($1::text[])",
    [events.map((ev) => ev.sourceKey)],
  );
  const done = new Set(rows.map((row) => row.source_key));
  return events.filter((ev) => !done.has(ev.sourceKey));
}

/** Fold not-yet-recorded X Master rows into their profiles' Brains. Idempotent, bounded per call. */
export async function backfillXActivity(): Promise<void> {
  if (!(await pg())) return;
  let budget = MAX_EVENTS;
  for (const profile of await listProfiles()) {
    if (budget <= 0) return;
    if (!xScopeOf(profile.property)) continue;
    const pending = await notIngested(await profileEvents(profile));
    for (const ev of pending.slice(0, budget)) {
      await waitForEmbedRoom();
      await recordBrainEvent(ev);
      budget--;
    }
  }
}
