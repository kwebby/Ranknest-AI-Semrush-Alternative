/**
 * X Master activity, remembered in each X profile's own Brain.
 *
 * Every X Master profile (`x:@handle`) is a Brain of its own (./scope). What the user does in
 * X Master — setting the profile up, tracking accounts and topics, indexing accounts, adding
 * sources and sample posts, generating images, saving, scheduling and posting drafts,
 * generating and saving ideas, talking to the agent — is recorded here from the server write
 * paths in app/api/x/**. Every recorder resolves the Brain from the profile's property and does
 * nothing at all when that is not an X profile, so none of it can land in General or in a
 * website's Brain.
 *
 * Shape (see ./ingest for the rules behind it):
 *  - One node per run, never one per row. A profile's tracked accounts are ONE node, its sample
 *    posts ONE node, an idea run ONE node however many ideas it produced. A draft, a saved idea,
 *    a source, a tracker and a conversation are one node each because each is one thing the
 *    user made or chose.
 *  - Nobody else's words in a summary. Indexed tweets, fetched pages, extracted files, pasted
 *    material and idea bodies (written from live posts of other accounts) are remembered only as
 *    what was done, their addresses (URLs, @handles) and counts. What the user wrote — the
 *    profile, their sample posts, drafts, their own chat turns — is kept.
 *  - Source keys name a row VERSION (`x:draft:<id>:<updated_at>`) and are shared by the live
 *    recorders and ./backfill-x, so a backfill never redoes what was recorded live and a live
 *    save always refreshes the node (every event here is `replace`).
 *
 * Recorders are fire-and-forget and never throw. The `*Event` builders are exported for the
 * backfill, which awaits each write instead.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { pg } from "@/lib/db/pg";
import { listAccounts, type XAccount } from "@/lib/x/store";
import { listSamples, type XChat } from "@/lib/x/profiles";
import type { AssetRow } from "@/lib/x/assets";
import type { XDraft, XIdea, XProfile, XSample, XTracker } from "@/lib/x/types";
import { recordBrainEvent, whenIngestIdle } from "./ingest";
import { forgetAll, forgetNode } from "./store";
import { termEntities } from "./extract";
import { clip, entityKey, hostOf, nodeIdFor, normHandle, normTerm, normUrl, urlsIn } from "./normalize";
import { brainScopeOf } from "./scope";
import type { BrainEdgeKind, BrainEntityRef, BrainEvent, BrainRunKind } from "./types";

/* ------------------------------------------------------------------ helpers */

/** Short stable digest for keys. Same shape as ./ingest's draft hash (sha1, 16 hex). */
const sha = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, 16);

/** The profile's Brain, or null when `property` is not an X profile — nothing may land elsewhere. */
export const xScopeOf = (property: unknown): string | null => {
  const scope = brainScopeOf(property);
  return scope.startsWith("x:@") ? scope : null;
};

const handleOf = (scope: string): string => scope.slice(3);

/** Where "Open" goes for a node of this profile. */
const pageHref = (scope: string, path = ""): string => `/ai/x-master/${encodeURIComponent(handleOf(scope))}${path}`;

/** An X account as an entity: one hub per handle, whatever spelling it arrived in. */
const accountRef = (raw: unknown, edge: BrainEdgeKind = "mentions"): BrainEntityRef | null => {
  const handle = normHandle(raw);
  return handle ? { kind: "account", label: `@${handle}`, edge, href: `https://x.com/${handle}` } : null;
};

const termRef = (raw: unknown, edge: BrainEdgeKind = "about"): BrainEntityRef | null => {
  const term = normTerm(raw);
  return term ? { kind: "term", label: term, edge } : null;
};

const pageRef = (raw: unknown, edge: BrainEdgeKind = "mentions"): BrainEntityRef | null => {
  const url = normUrl(raw);
  return url ? { kind: "page", label: url, edge, href: url } : null;
};

/** One edge per entity — the first, strongest, wins — with the unusable ones dropped. */
const unique = (refs: (BrainEntityRef | null | undefined)[]): BrainEntityRef[] => {
  const out = new Map<string, BrainEntityRef>();
  for (const ref of refs) {
    if (!ref) continue;
    const key = entityKey(ref.kind, ref.label);
    if (key && !out.has(`${ref.kind}:${key}`)) out.set(`${ref.kind}:${key}`, ref);
  }
  return [...out.values()];
};

const num = (n: number | null | undefined): string => Number(n ?? 0).toLocaleString("en-US");

const count = (n: number | null | undefined, word: string, many = `${word}s`): string =>
  `${num(n)} ${Number(n ?? 0) === 1 ? word : many}`;

/** "2026-09-21 14:00 UTC" — summaries are read by a model, so no locale guessing. */
const when = (iso: string | null | undefined): string => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
};

const lines = (parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join("\n");

/** Run async work detached from the request. Never throws, never rejects. */
const detached = (work: () => Promise<unknown>): void => {
  try {
    void work().catch(() => undefined);
  } catch {
    // Remembering is best-effort.
  }
};

const record = (ev: BrainEvent | null): void => {
  if (ev) void recordBrainEvent(ev);
};

/**
 * Resolves once every Brain write queued before it has run. Forgetting waits on it: otherwise
 * a save still in the queue would re-create the node a moment after the user deleted the
 * thing it remembers.
 */
const drained = (): Promise<void> => whenIngestIdle();

/** Forget one run node of a profile's Brain, after anything still queued for it. */
const forgetRun = (property: string, kind: BrainRunKind, runKey: string): void => {
  const scope = xScopeOf(property);
  if (!scope) return;
  detached(async () => {
    await drained();
    await forgetNode(nodeIdFor(kind, runKey, scope));
  });
};

/* ------------------------------------------------------------------ profile */

/** The user's own brand site, when the profile takes its colours from one. */
const brandSite = (p: XProfile): BrainEntityRef | null => {
  if (p.brandingMode !== "brand" || !p.brandProperty) return null;
  const host = hostOf(p.brandProperty.replace(/^sc-domain:/i, ""));
  return host ? { kind: "site", label: host, edge: "mentions", href: `https://${host}` } : null;
};

/** The profile as the user described it — one `xsetup` node per profile, refreshed on every save. */
export function profileEvent(p: XProfile, opts: { at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(p.property);
  if (!scope) return null;
  const handle = handleOf(scope);
  const name = p.name?.trim() || `@${handle}`;
  const named = name.replace(/^@/, "").toLowerCase() !== handle;
  const niche = p.niche?.trim() ?? "";
  const indexing = p.settings?.indexing;
  const topics = (indexing?.topics ?? []).map((t) => String(t ?? "").trim()).filter(Boolean).slice(0, 12);
  const notes = indexing?.nicheNotes?.trim() ?? "";
  // Only a voice the user wrote is quoted. A learned one is distilled from indexed posts —
  // inspiration accounts included — so it is somebody else's words at one remove.
  const manual = p.voiceMode === "manual" ? p.voice : null;

  return {
    sourceKey: `x:profile:${p.id}:${p.updatedAt}`,
    kind: "xsetup",
    scope,
    runKey: "profile",
    label: clip(`X profile: ${name}${named ? ` (@${handle})` : ""}`, 120),
    summary: lines([
      `X Master profile "${clip(name, 80)}" for @${handle}.`,
      niche && `Niche: ${clip(niche, 300)}.`,
      p.audience?.trim() && `Audience: ${clip(p.audience, 300)}.`,
      p.goals?.trim() && `Goals: ${clip(p.goals, 300)}.`,
      topics.length > 0 && `Topics it covers: ${topics.join(", ")}.`,
      notes && `More on the niche: ${clip(notes, 400)}`,
      !!manual?.tone?.length && `Voice: ${manual.tone.slice(0, 8).join(", ")}.`,
      !!manual?.description?.trim() && `How it sounds: ${clip(manual.description, 300)}`,
      p.voiceMode === "learned" &&
        !!p.voice?.learnedFrom &&
        `Voice learned from ${count(p.voice.learnedFrom.posts, "post")}.`,
      p.onboardedAt ? `Onboarded ${when(p.onboardedAt)}.` : "Onboarding not finished yet.",
    ]),
    href: pageHref(scope),
    property: p.property,
    meta: {
      handle,
      niche: niche || null,
      topics: topics.length,
      onboarded: !!p.onboardedAt,
      onboardedAt: p.onboardedAt,
      voiceMode: p.voiceMode,
    },
    entities: unique([
      accountRef(handle, "about"),
      // A short niche is one topic; a sentence is mined for its phrases instead.
      ...(niche.length <= 60
        ? [termRef(niche, "about")]
        : termEntities(niche, 3).map((e) => ({ ...e, edge: "about" as const }))),
      ...topics.map((t) => termRef(t, "about")),
      ...termEntities([p.audience, p.goals, notes].filter(Boolean).join(". "), 6),
      brandSite(p),
    ]),
    at: opts.at,
    replace: true,
  };
}

export const recordXProfile = (p: XProfile | null | undefined): void => {
  try {
    if (p) record(profileEvent(p));
  } catch {
    // best-effort
  }
};

/**
 * A deleted profile takes its whole Brain with it. The guard matters: forgetAll("") is the
 * General Brain and forgetAll(undefined) is every Brain there is.
 */
export const forgetXProfileBrain = (property: string): void => {
  const scope = xScopeOf(property);
  if (!scope) return;
  detached(async () => {
    await drained();
    await forgetAll(scope);
  });
};

/* ------------------------------------------------------------------ tracked accounts */

/** The accounts a profile tracks — its own and its inspiration — as ONE node, replaced on change. */
export function accountsEvent(
  property: string,
  accounts: Pick<XAccount, "handle" | "role">[],
  opts: { at?: string } = {},
): BrainEvent | null {
  const scope = xScopeOf(property);
  if (!scope) return null;
  const roster = accounts
    .map((a) => ({ handle: normHandle(a.handle), owner: a.role === "owner" }))
    .filter((a): a is { handle: string; owner: boolean } => !!a.handle);
  if (!roster.length) return null;
  const owner = roster.filter((a) => a.owner);
  const inspiration = roster.filter((a) => !a.owner).slice(0, 40);
  const key = roster.map((a) => `${a.owner ? "owner" : "inspiration"}:${a.handle}`).sort().join(",");

  return {
    sourceKey: `x:accounts:${scope}:${sha(key)}`,
    kind: "xsetup",
    scope,
    runKey: "accounts",
    label: `X accounts @${handleOf(scope)} tracks`,
    // Handles only. Bios and follower counts are the accounts' own, and change under us.
    summary: lines([
      owner.length > 0 && `Your account: ${owner.map((a) => `@${a.handle}`).join(", ")}.`,
      inspiration.length
        ? `Inspiration accounts (${roster.length - owner.length}): ${inspiration.map((a) => `@${a.handle}`).join(", ")}.`
        : "No inspiration accounts yet.",
    ]),
    href: pageHref(scope, "/index"),
    property,
    meta: { owner: owner[0]?.handle ?? null, inspiration: roster.length - owner.length },
    entities: unique([
      ...owner.map((a) => accountRef(a.handle, "about")),
      ...inspiration.map((a) => accountRef(a.handle, "mentions")),
    ]),
    at: opts.at,
    replace: true,
  };
}

/** Re-read a profile's tracked accounts and record them; the node goes when none are left. */
export const recordXAccounts = (property: string): void => {
  const scope = xScopeOf(property);
  if (!scope) return;
  detached(async () => {
    const ev = accountsEvent(property, await listAccounts(property));
    if (ev) {
      await recordBrainEvent(ev);
      return;
    }
    await drained();
    await forgetNode(nodeIdFor("xsetup", "accounts", scope));
  });
};

/* ------------------------------------------------------------------ trackers */

const trackerTarget = (t: Pick<XTracker, "kind" | "target">): string | null =>
  t.kind === "profile" ? normHandle(t.target) : normTerm(t.target);

const cadence = (minutes: number): string =>
  minutes % 1440 === 0
    ? minutes === 1440
      ? "daily"
      : `every ${minutes / 1440} days`
    : minutes % 60 === 0
      ? minutes === 60
        ? "hourly"
        : `every ${minutes / 60} hours`
      : `every ${minutes} minutes`;

/**
 * One node per tracker, keyed by what it watches (not its row id), so removing a tracker and
 * adding it back is the same node. Toggling it or changing its cadence refreshes it; the idea
 * runs it feeds (touchTracker) do not.
 */
export function trackerEvent(t: XTracker, opts: { at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(t.property);
  const target = trackerTarget(t);
  if (!scope || !target) return null;
  const what = t.kind === "profile" ? `@${target}` : `"${clip(t.target, 80)}"`;
  const label = t.label?.trim() ? clip(t.label, 80) : "";

  return {
    sourceKey: `x:tracker:${t.id}:${sha([t.kind, target, label, t.enabled, t.intervalMinutes].join("|"))}`,
    kind: "xsetup",
    scope,
    runKey: `tracker:${t.kind}:${target}`,
    label: clip(`Tracking ${what}${label ? ` (${label})` : ""}`, 120),
    summary:
      `X Master ${t.kind === "profile" ? "account" : "topic"} tracker for ${what}${label ? ` (${label})` : ""}: ` +
      `checked ${cadence(t.intervalMinutes)} while the app is open, ${t.enabled ? "on" : "paused"}. ` +
      "What it finds grounds idea generation.",
    href: pageHref(scope, "/trackers"),
    property: t.property,
    meta: { tracker: t.kind, target, enabled: t.enabled, intervalMinutes: t.intervalMinutes },
    entities: unique([t.kind === "profile" ? accountRef(target, "about") : termRef(target, "about")]),
    at: opts.at,
    replace: true,
  };
}

export const recordXTracker = (t: XTracker | null | undefined): void => {
  try {
    if (t) record(trackerEvent(t));
  } catch {
    // best-effort
  }
};

export const forgetXTracker = (t: XTracker | null | undefined): void => {
  const target = t ? trackerTarget(t) : null;
  if (t && target) forgetRun(t.property, "xsetup", `tracker:${t.kind}:${target}`);
};

/* ------------------------------------------------------------------ indexing an account */

export interface IndexRunInput {
  property: string;
  handle: string;
  /** x_accounts.id; together with lastIndexedAt it names this indexing run. */
  accountId: string;
  role: string | null;
  lastIndexedAt: string;
  /** Posts from this account now stored. */
  posts: number;
  /** Only known for a live run. */
  fetched?: number | null;
  stored?: number | null;
  indexed?: number | null;
  retweetsExcluded?: number | null;
}

/**
 * An account indexed — one node per account, refreshed each time it is indexed again. Counts
 * only: the posts are the account's own words (an inspiration account's are somebody else's),
 * and they already live in the profile's index, where retrieval treats them as material.
 */
export function indexEvent(input: IndexRunInput, opts: { at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(input.property);
  const handle = normHandle(input.handle);
  if (!scope || !handle) return null;
  const own = input.role === "owner";
  const live = typeof input.fetched === "number";

  return {
    sourceKey: `x:index:${input.accountId}:${input.lastIndexedAt}`,
    kind: "xsource",
    scope,
    runKey: `index:${handle}`,
    label: `Indexed @${handle}${own ? " (your account)" : ""}`,
    summary: lines([
      live &&
        `Indexed posts from @${handle}: ${count(input.fetched, "post")} read, ${num(input.stored)} stored, ` +
          `${num(input.indexed)} added to the voice index` +
          `${input.retweetsExcluded ? `, ${count(input.retweetsExcluded, "repost")} left out` : ""}.`,
      `${count(input.posts, "post")} from @${handle} stored for @${handleOf(scope)}` +
        `${input.lastIndexedAt ? `, last indexed ${when(input.lastIndexedAt)}` : ""}.`,
      own ? "This is the profile's own account." : "An inspiration account.",
    ]),
    href: pageHref(scope, "/index"),
    property: input.property,
    meta: {
      handle,
      role: input.role,
      posts: input.posts,
      fetched: input.fetched ?? null,
      stored: input.stored ?? null,
      indexed: input.indexed ?? null,
      retweetsExcluded: input.retweetsExcluded ?? null,
    },
    entities: unique([accountRef(handle, "about")]),
    at: opts.at,
    replace: true,
  };
}

/** Record a finished indexing run (POST /api/x/index), with the row it just updated. */
export const recordXIndexRun = (input: {
  property: string;
  handle: string;
  fetched: number;
  stored: number;
  indexed: number;
  retweetsExcluded?: number | null;
}): void => {
  if (!xScopeOf(input.property)) return;
  detached(async () => {
    const db = await pg();
    if (!db) return;
    const { rows } = await db.query<{ id: string; role: string; last_indexed_at: unknown; posts: unknown }>(
      `SELECT a.id, a.role, a.last_indexed_at,
              (SELECT count(*) FROM x_posts p
                WHERE p.property = a.property AND lower(p.handle) = lower(a.handle)) AS posts
         FROM x_accounts a WHERE a.property = $1 AND lower(a.handle) = lower($2) LIMIT 1`,
      [input.property, input.handle],
    );
    const row = rows[0];
    // Spelt exactly as lib/x/store maps it, so this run's key is the one the backfill computes.
    const stamp = row?.last_indexed_at;
    const indexedAt = stamp instanceof Date ? stamp.toISOString() : typeof stamp === "string" ? stamp : null;
    const ev = indexEvent({
      ...input,
      // An untracked handle has no row: its run is keyed by time instead.
      accountId: row?.id ?? `handle:${input.handle.toLowerCase()}`,
      role: row?.role ?? null,
      lastIndexedAt: indexedAt ?? new Date().toISOString(),
      posts: row ? Number(row.posts ?? 0) : input.stored,
    });
    if (ev) await recordBrainEvent(ev);
  });
};

/** An account no longer tracked takes its indexing node with it. */
export const forgetXIndex = (property: string, handle: string): void => {
  const key = normHandle(handle);
  if (key) forgetRun(property, "xsource", `index:${key}`);
};

/* ------------------------------------------------------------------ sample posts */

/**
 * The sample posts seeding a profile's voice, as ONE node. The user pasted them as posts that
 * sound like them, so short clips are kept — they are the voice the Brain should know.
 */
export function samplesEvent(property: string, samples: XSample[], opts: { at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(property);
  const kept = samples.filter((s) => s.text?.trim());
  if (!scope || !kept.length) return null;
  const handle = handleOf(scope);
  const text = kept.map((s) => s.text).join("\n\n");

  return {
    sourceKey: `x:samples:${scope}:${sha(kept.map((s) => s.id).sort().join(","))}`,
    kind: "xsource",
    scope,
    runKey: "samples",
    label: `Sample posts for @${handle} (${kept.length})`,
    summary: lines([
      `${count(kept.length, "sample post")} seeding the voice of @${handle}.`,
      ...kept.slice(0, 5).map((s) => `· ${clip(s.text, 200)}`),
    ]),
    href: pageHref(scope, "/index"),
    property,
    meta: { samples: kept.length, indexed: kept.filter((s) => s.indexedAt).length },
    entities: unique([...termEntities(text, 8), ...urlsIn(text, 4).map((u) => pageRef(u))]),
    at: opts.at,
    replace: true,
  };
}

/** Re-read a profile's sample posts and record them; the node goes when none are left. */
export const recordXSamples = (property: string): void => {
  const scope = xScopeOf(property);
  if (!scope) return;
  detached(async () => {
    const ev = samplesEvent(property, await listSamples(property));
    if (ev) {
      await recordBrainEvent(ev);
      return;
    }
    await drained();
    await forgetNode(nodeIdFor("xsource", "samples", scope));
  });
};

/* ------------------------------------------------------------------ sources and images */

const size = (bytes: number | null): string =>
  !bytes
    ? ""
    : bytes >= 1_048_576
      ? `${(bytes / 1_048_576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * A source added to the profile's index, or an image generated for a post — one node each.
 * Only ready assets are remembered: a failed one never reached the index.
 *
 * What was extracted from a file, a page or pasted text is never kept: it is somebody else's
 * writing as often as not. `post` is the composer draft an image was generated for (the
 * user's own text); an image made from an agent answer passes none.
 */
export function assetEvent(
  a: AssetRow,
  opts: { at?: string; post?: string | null; aspect?: string | null; model?: string | null } = {},
): BrainEvent | null {
  const scope = xScopeOf(a.property);
  if (!scope || a.status !== "ready") return null;
  const handle = handleOf(scope);
  // A generated image is logged with its URL and no stored file; an uploaded one has a file.
  const generated = a.kind === "image" && !a.fileName;
  const entities: (BrainEntityRef | null)[] = [];
  let label: string;
  let summary: string;

  if (generated) {
    const post = opts.post?.trim() ?? "";
    const how = [opts.aspect, opts.model].filter(Boolean).join(", ");
    label = post ? `Image for: ${clip(post, 70)}` : "Generated image";
    summary = lines([
      `Generated an image for a post by @${handle}${how ? ` (${how})` : ""}.`,
      post && `The post: ${clip(post, 400)}`,
    ]);
    entities.push(...termEntities(post, 4));
  } else if (a.kind === "url") {
    const url = normUrl(a.sourceUrl ?? "");
    label = `Source: ${clip(url ?? a.sourceUrl ?? "a link", 100)}`;
    summary = `Added ${url ?? "a link"} to the index of @${handle} as material to write from.`;
    entities.push(pageRef(url, "about"));
  } else if (a.kind === "text") {
    // Pasted material is usually somebody else's writing, so only its size is remembered.
    label = "Pasted text source";
    summary = `Pasted ${count(a.bytes, "character")} of text into the index of @${handle} as material to write from.`;
  } else {
    const name = clip(a.label ?? a.kind, 80);
    label = `Source file: ${name}`;
    summary =
      `Added the ${a.kind} "${name}"${a.bytes ? ` (${size(a.bytes)})` : ""} ` +
      `to the index of @${handle} as material to write from.`;
  }

  return {
    sourceKey: `x:asset:${a.id}:${a.status}`,
    kind: "xsource",
    scope,
    runKey: `asset:${a.id}`,
    label,
    summary,
    href: pageHref(scope, a.kind === "image" ? "/media" : "/index"),
    property: a.property,
    meta: { asset: a.kind, generated, seq: a.seq, aspect: opts.aspect ?? null, model: opts.model ?? null },
    entities: unique(entities),
    at: opts.at,
    replace: true,
  };
}

export const recordXAsset = (
  a: AssetRow | null | undefined,
  opts: { post?: string | null; aspect?: string | null; model?: string | null } = {},
): void => {
  try {
    if (a) record(assetEvent(a, opts));
  } catch {
    // best-effort
  }
};

export const forgetXAsset = (property: string, id: string): void => forgetRun(property, "xsource", `asset:${id}`);

/* ------------------------------------------------------------------ drafts */

const draftText = (d: XDraft): string =>
  (d.tweets ?? [])
    .map((t) => (typeof t?.text === "string" ? t.text : ""))
    .filter((t) => t.trim())
    .join("\n\n")
    .trim();

/** What a save did to a draft, from the row before it and after it. No `before` = new. */
export const draftAction = (before: XDraft | null | undefined, after: XDraft): string => {
  if (!before) return after.status === "posted" ? "published" : after.scheduledAt ? "scheduled" : "saved";
  if (after.status === "posted" && before.status !== "posted") return "published";
  if (before.status === "posted" && after.status !== "posted") return "unpublished";
  if (!before.scheduledAt && after.scheduledAt) return "scheduled";
  if (before.scheduledAt && !after.scheduledAt) return "unscheduled";
  if (before.scheduledAt && after.scheduledAt && Date.parse(before.scheduledAt) !== Date.parse(after.scheduledAt)) {
    return "rescheduled";
  }
  return "edited";
};

/**
 * A saved draft — one node per draft (`xdraft:<id>`), refreshed on every save, schedule and
 * publish. The text is the user's own writing, so it is the summary. A draft saved exactly as
 * the composer generated it links back to that generation's node (./ingest recordDraft keys it
 * by the same hash); an edited one simply does not.
 */
export function draftEvent(d: XDraft, opts: { before?: XDraft | null; at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(d.property);
  if (!scope) return null;
  const handle = handleOf(scope);
  const text = draftText(d);
  const action = draftAction(opts.before, d);
  const first = text.split(/\n/).find((line) => line.trim()) ?? "";
  const what =
    d.kind === "thread"
      ? `thread (${count(d.tweets.length, "post")})`
      : d.mediaKind === "video"
        ? "video script"
        : d.kind === "single"
          ? "post"
          : d.kind;
  const state =
    d.status === "posted"
      ? `posted${d.postedAt ? ` ${when(d.postedAt)}` : ""}`
      : d.scheduledAt
        ? `scheduled for ${when(d.scheduledAt)}`
        : "saved as a draft";

  return {
    sourceKey: `x:draft:${d.id}:${d.updatedAt}`,
    kind: "draft",
    scope,
    runKey: `xdraft:${d.id}`,
    label: clip(d.title?.trim() || first || `Draft #${d.seq}`, 100),
    summary: lines([`X ${what} #${d.seq} for @${handle}, ${state}. Last change: ${action}.`, text && clip(text, 1300)]),
    href: pageHref(scope, `/compose?draft=${encodeURIComponent(d.id)}`),
    property: d.property,
    meta: {
      draftId: d.id,
      seq: d.seq,
      status: d.status,
      scheduledAt: d.scheduledAt,
      postedAt: d.postedAt,
      kind: d.kind,
      mediaKind: d.mediaKind,
      action,
      ideaId: d.ideaId,
    },
    entities: unique([...termEntities(text, 8), ...urlsIn(text, 6).map((u) => pageRef(u))]),
    derivedFrom: d.ideaId
      ? { kind: "xidea", key: `idea:${d.ideaId}` }
      : text
        ? { kind: "draft", key: sha(`${d.property}\n${text}`) }
        : null,
    at: opts.at,
    replace: true,
  };
}

/** Record a draft after a save; `before` is the row as it was (null for a new draft). */
export const recordXDraft = (after: XDraft | null | undefined, before: XDraft | null = null): void => {
  try {
    if (after) record(draftEvent(after, { before }));
  } catch {
    // best-effort
  }
};

export const forgetXDraft = (property: string, id: string): void => forgetRun(property, "draft", `xdraft:${id}`);

/* ------------------------------------------------------------------ ideas */

/**
 * One idea run — ONE node, however many ideas it made. Titles and angles only, clipped: the
 * bodies are drafts written from live posts of other accounts, which must never be replayed
 * into a chat prompt. The trackers that grounded it are linked, so a run hangs off the topics
 * and accounts it watched.
 */
export const recordXIdeaRun = (input: {
  property: string;
  ideas: XIdea[];
  kinds: string[];
  trackers: XTracker[];
  signals: number;
}): void => {
  try {
    const scope = xScopeOf(input.property);
    if (!scope || !input.ideas.length) return;
    const handle = handleOf(scope);
    const now = new Date().toISOString();
    const ideas = input.ideas.slice(0, 12);
    void recordBrainEvent({
      // Every run is its own node; nothing can re-ingest it, so it is not tracked.
      sourceKey: `x:ideas:${scope}:${now}`,
      track: false,
      kind: "xidea",
      scope,
      runKey: `ideas:${now}`,
      label: `${count(input.ideas.length, "X idea")} for @${handle}`,
      summary: lines([
        `Generated ${count(input.ideas.length, "post idea")} (${input.kinds.join(", ")}) for @${handle}` +
          `${input.signals ? ` from ${count(input.signals, "live tracker signal")}` : ""}.`,
        ...ideas.map((i) => `· ${clip(i.title, 90)}${i.angle ? ` — ${clip(i.angle, 140)}` : ""}`),
      ]),
      href: pageHref(scope, "/ideas"),
      property: input.property,
      meta: { ideas: input.ideas.length, kinds: input.kinds, signals: input.signals, ideaIds: ideas.map((i) => i.id) },
      entities: unique([
        ...termEntities(ideas.map((i) => i.title).join(". "), 8),
        ...input.trackers.map((t) =>
          t.kind === "profile" ? accountRef(t.target, "mentions") : termRef(t.target, "mentions"),
        ),
      ]),
    });
  } catch {
    // best-effort
  }
};

/** A saved idea — one node each. Null for one that is not (or no longer) saved. */
export function ideaEvent(i: XIdea, opts: { at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(i.property);
  if (!scope || !i.saved || i.status === "dismissed") return null;
  const handle = handleOf(scope);
  return {
    sourceKey: `x:idea:${i.id}:${sha([i.title, i.angle ?? "", i.status, i.shape ?? ""].join("|"))}`,
    kind: "xidea",
    scope,
    runKey: `idea:${i.id}`,
    label: clip(i.title, 100),
    // Title and angle only — see recordXIdeaRun.
    summary: lines([
      `Saved ${i.shape ?? "post"} idea for @${handle}: ${clip(i.title, 160)}.`,
      i.angle && `Angle: ${clip(i.angle, 240)}`,
      i.status === "used" && "Used for a draft.",
    ]),
    href: pageHref(scope, "/saved"),
    property: i.property,
    meta: { ideaId: i.id, seq: i.seq, status: i.status, shape: i.shape, source: i.source },
    entities: unique(termEntities([i.title, i.angle].filter(Boolean).join(". "), 5)),
    at: opts.at,
    replace: true,
  };
}

/** After an idea changed: remember it while it is saved, forget it once unsaved or dismissed. */
export const recordXIdea = (i: XIdea | null | undefined): void => {
  try {
    if (!i) return;
    const ev = ideaEvent(i);
    if (ev) record(ev);
    else forgetRun(i.property, "xidea", `idea:${i.id}`);
  } catch {
    // best-effort
  }
};

/* ------------------------------------------------------------------ agent chats */

const IMAGE_ONLY = /^!\[[^\]]*\]\([^)]*\)$/;
const HANDLE_RE = /(?:^|[^\w@])@([A-Za-z0-9_]{1,15})\b/g;

/**
 * An X agent conversation — a `chat` node keyed by the conversation id the chat page sends to
 * /api/ai/chat, so the tool calls recorded under that id (./ingest recordToolCall) link to it,
 * first turn included. Terms come from the user's own turns only. The agent's answers are
 * never kept: with tools they are written from X searches, account reads or fetched pages, and
 * even without tools the profile's knowledge base puts other accounts' tweets in front of the
 * model — either way they are built on other people's posts. Only whether it answered, and
 * with how many tool calls, is remembered.
 */
export function chatEvent(chat: XChat, opts: { at?: string } = {}): BrainEvent | null {
  const scope = xScopeOf(chat.property);
  if (!scope) return null;
  const messages = (chat.messages ?? []).filter((m) => m && typeof m.content === "string");
  const asked = messages.filter((m) => m.role === "user").map((m) => m.content.trim()).filter(Boolean);
  if (!asked.length) return null;
  const userText = asked.join("\n").slice(0, 20_000);
  const last = [...messages]
    .reverse()
    .find((m) => m.role === "assistant" && m.content.trim() && !IMAGE_ONLY.test(m.content.trim()));
  const tools = last?.tools?.length ?? 0;
  const title = chat.title?.trim() || clip(asked[0], 70);
  const handles = [...userText.matchAll(HANDLE_RE)].map((m) => m[1]).slice(0, 6);

  return {
    sourceKey: `x:chat:${chat.id}:${chat.updatedAt}`,
    kind: "chat",
    scope,
    runKey: chat.id,
    label: clip(title, 120),
    summary: lines([
      `X agent chat for @${handleOf(scope)}: ${clip(title, 120)}.`,
      `Asked: ${clip(asked[0], 500)}`,
      asked.length > 1 && `Last asked: ${clip(asked[asked.length - 1], 300)}`,
      last && (tools ? `Answered with ${count(tools, "tool call")}.` : "Answered."),
    ]),
    href: pageHref(scope, `/chat?chat=${encodeURIComponent(chat.id)}`),
    property: chat.property,
    // meta.query is how ./ingest finds the tool calls made under this conversation id.
    meta: { query: chat.id, messages: messages.length, asked: asked.length },
    entities: unique([
      ...termEntities(userText, 8),
      ...handles.map((h) => accountRef(h)),
      ...urlsIn(userText, 6).map((u) => pageRef(u)),
    ]),
    at: opts.at,
    replace: true,
  };
}

export const recordXChat = (chat: XChat | null | undefined): void => {
  try {
    if (chat) record(chatEvent(chat));
  } catch {
    // best-effort
  }
};

export const forgetXChat = (property: string, id: string): void => forgetRun(property, "chat", id);
