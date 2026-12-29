/**
 * Removes one post, or one person, from everything this copy keeps: the lists and the index, ideas and
 * drafts' sources, trackers, the Brain, chats, Trends, and answers that were paid for.
 *
 * It's written down first (./removed), so nothing that's read from now on brings it back. Then every place
 * is looked through (./scrub). Doing it again is safe, and finishes a removal that stopped half-way.
 *
 * What it doesn't reach, and the page says so: the text of the user's own drafts, backups made earlier, files
 * that were exported or saved to the Library, and what an AI provider was sent at the time.
 *
 * Server-only.
 */

import { runsSlot, type LiveRunView } from "@/lib/ai/agent/live";
import { isTerminalRun } from "@/lib/ai/agent/protocol";
import { whenIngestIdle } from "@/lib/brain/ingest";
import { forgetNodes } from "@/lib/brain/store";
import { forgetXAsset, forgetXIndex, forgetXTracker, recordXAccounts, recordXIdea, recordXSamples } from "@/lib/brain/x-activity";
import { pg } from "@/lib/db/pg";
import { deleteAsset } from "./assets";
import { cleanPaid, cleanShared, paidRunning, paidValues } from "./paid";
import { deleteSample, deleteTracker, getIdea } from "./profiles";
import { markRemoved, type RemovedKind } from "./removed";
import { scrubber, type Gone, type Scrubber, type Whose } from "./scrub";
import { bareHandle, isXId, X_HANDLE_RE } from "./shapes";
import { deletePosts } from "./store";

type Db = NonNullable<Awaited<ReturnType<typeof pg>>>;

/** Why nothing was removed, in words for the page. */
export class RemovalError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface Target {
  kind: RemovedKind;
  /** The post's id, or the person's handle in small letters. Null for a person given by their id. */
  id: string | null;
  handle: string | null;
}

const LINK = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/status(?:es)?\/(\d{1,20}))?(?:[/?#].*)?$/i;

/** What someone typed: a post's link or id, or a person's @handle, link or id. Null when it's none of these. */
export function targetOf(kind: RemovedKind, typed: string): Target | null {
  const text = typed.trim();
  const link = LINK.exec(text);
  if (kind === "post") {
    const id = link ? link[2] : text;
    return isXId(id) ? { kind, id, handle: null } : null;
  }
  // A link to a post isn't a person: "remove this" would take much more than was meant.
  if (link) return link[2] || link[1].toLowerCase() === "i" ? null : { kind, id: null, handle: link[1].toLowerCase() };
  if (isXId(text) && !text.startsWith("@")) return { kind, id: text, handle: null };
  const handle = bareHandle(text);
  return X_HANDLE_RE.test(handle) ? { kind, id: null, handle: handle.toLowerCase() } : null;
}

/** Where kept things are, besides the lists that are emptied by their ids. */
interface Place {
  table: string;
  key: string;
  json?: readonly string[];
  text?: readonly string[];
  whose: Whose;
  where?: string;
  /** Also set when a row changes. */
  set?: string;
}
const PLACES: readonly Place[] = [
  { table: "trend_runs", key: "tab", json: ["items", "meta"], text: ["query"], whose: "made", where: "tab = 'x'" },
  { table: "history", key: "id", json: ["data"], text: ["title", "subtitle"], whose: "made", where: "tool = 'chat'" },
  { table: "chat_runs", key: "id", json: ["events"], whose: "made" },
  { table: "chat_memories", key: "id", text: ["content"], whose: "made" },
  // A page that still has the older version open can't save it over this one.
  { table: "x_chats", key: "id", json: ["messages"], text: ["title"], whose: "made", set: "updated_at = now()" },
  { table: "x_trackers", key: "id", json: ["last_result"], whose: "made" },
  { table: "x_profiles", key: "property", json: ["voice"], whose: "made" },
  { table: "x_accounts", key: "id", json: ["style_card"], whose: "made" },
  { table: "x_drafts", key: "id", text: ["prompt"], whose: "own" },
  { table: "notifications", key: "id", text: ["title", "body"], whose: "made" },
  { table: "brain_nodes", key: "id", json: ["meta"], text: ["label", "summary"], whose: "made" },
  { table: "kb_pages", key: "id", text: ["title"], whose: "made", where: "url LIKE 'brain://%'" },
  // Without its numbers, a text is still found by its words. The next sync makes them again.
  { table: "kb_chunks", key: "id", text: ["content", "heading_path"], whose: "made", where: "url LIKE 'brain://%'", set: "embedding = NULL" },
  { table: "kb_chunks", key: "id", text: ["content"], whose: "own", where: "property LIKE 'x:%'", set: "embedding = NULL" },
  { table: "planner_items", key: "id", json: ["data"], whose: "own" },
  { table: "library_items", key: "id", json: ["preview", "meta"], text: ["title"], whose: "own" },
  { table: "carousels", key: "id", json: ["source"], text: ["title"], whose: "own" },
  { table: "flows", key: "id", json: ["nodes"], whose: "own" },
];

const like = (s: string): string => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

/** The start of a post's words, as a search finds them in a text or in JSON, where quotes and line breaks look different. */
const startOf = (text: string): string | null => {
  const run = text.slice(0, 120).split(/["\\\s]*[\n\r\t"\\]+["\\\s]*/).sort((a, b) => b.length - a.length)[0]?.trim() ?? "";
  return run.length >= 10 ? run.slice(0, 24).trim() : null;
};

const needles = (gone: Gone): string[] =>
  [...new Set([...gone.ids, ...gone.handles, ...gone.userIds, ...gone.texts.map(startOf).filter((t): t is string => !!t)])].map(like);

async function rowsOf(db: Db, place: Place, find: string[]): Promise<Record<string, unknown>[]> {
  const columns = [...(place.json ?? []), ...(place.text ?? [])];
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT ${place.key}, ${columns.join(", ")} FROM ${place.table}
      WHERE ${place.where ?? "true"} AND (${columns.map((c) => `${c}::text ILIKE ANY($1::text[])`).join(" OR ")})`,
    [find],
  );
  return rows;
}

/** Takes it out of the rows of one place. Returns how many changed. */
async function cleanPlace(db: Db, place: Place, find: string[], scrub: Scrubber): Promise<number> {
  let n = 0;
  for (const row of await rowsOf(db, place, find)) {
    const sets: string[] = [];
    const values: unknown[] = [row[place.key]];
    for (const [columns, isJson] of [[place.json ?? [], true], [place.text ?? [], false]] as const) {
      for (const column of columns) {
        const next = scrub.clean(row[column], place.whose);
        if (next === row[column]) continue;
        values.push(isJson ? JSON.stringify(next) : next);
        sets.push(`${column} = $${values.length}${isJson ? "::jsonb" : ""}`);
      }
    }
    if (!sets.length) continue;
    await db.query(`UPDATE ${place.table} SET ${[...sets, ...(place.set ? [place.set] : [])].join(", ")} WHERE ${place.key} = $1`, values);
    n++;
  }
  return n;
}

const liveRuns = (): LiveRunView[] => [...runsSlot().runs.values()].filter((r) => !r.closed && !isTerminalRun(r.status));

const g = globalThis as typeof globalThis & { __rnXRemoving?: boolean };

/** What was removed, in words: "12 posts", "1 tracker". Empty when nothing here had it. */
export async function removeFromCopy(target: Target): Promise<string[]> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  const gone = await whoAndWhat(db, target);
  if (target.kind === "person") await notYourself(db, gone);
  // Work that has already read it would keep it once it ends.
  if (g.__rnXRemoving || liveRuns().length || (await paidRunning())) {
    throw new RemovalError(409, "busy", "RanknestAI is still writing or reading something, so nothing was removed. Wait for it to finish, then try again.");
  }
  g.__rnXRemoving = true;
  try {
    await markRemoved(
      target.kind === "post"
        ? { kind: "post", ref: target.id!, userId: null }
        : { kind: "person", ref: target.handle ?? [...gone.handles][0] ?? target.id!, userId: [...gone.userIds][0] ?? null },
    );
    await whenIngestIdle();
    return await sweep(db, gone);
  } finally {
    g.__rnXRemoving = false;
  }
}

/** Everything that's known about it here: a person's other handles, their id, and their posts. */
async function whoAndWhat(db: Db, target: Target): Promise<Gone> {
  if (target.kind === "post") {
    const ids = new Set([target.id!]);
    return { ids, handles: new Set(), userIds: new Set(), texts: await textsOf(db, ids) };
  }
  const { rows } = await db.query<{ handle: string; id: string | null }>(
    `SELECT lower(handle) AS handle, user_id AS id FROM x_people UNION SELECT lower(handle), x_user_id FROM x_accounts`,
  );
  const known = rows.filter((r) => isXId(r.id));
  const userIds = new Set(target.id ? [target.id] : known.filter((r) => r.handle === target.handle).map((r) => r.id!));
  const handles = new Set([...(target.handle ? [target.handle] : []), ...known.filter((r) => userIds.has(r.id!)).map((r) => r.handle)]);
  const names = [...handles];
  const { rows: posts } = await db.query<{ id: string }>("SELECT id FROM x_posts WHERE lower(handle) = ANY($1::text[])", [names]);
  const { rows: pages } = await db.query<{ url: string }>(
    "SELECT url FROM kb_pages WHERE source_kind = 'tweet' AND lower(derivation->>'handle') = ANY($1::text[])", [names]);
  const ids = new Set([...posts.map((p) => p.id), ...pages.map((p) => p.url.replace(/^x:tweet\//, ""))].filter(isXId));
  return { ids, handles, userIds, texts: await textsOf(db, ids) };
}

/** The words of these posts. Not the user's own posts: those are their words, wherever else they used them. */
async function textsOf(db: Db, ids: ReadonlySet<string>): Promise<string[]> {
  const { rows } = await db.query<{ text: string }>(
    `SELECT p.text FROM x_posts p WHERE p.id = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM x_accounts a WHERE a.role = 'owner' AND lower(a.handle) = lower(p.handle))`,
    [[...ids]],
  );
  return rows.map((r) => r.text ?? "").filter((t) => t.trim());
}

/** A profile here is the user's own work: drafts, ideas, voice. Deleting it is a different question. */
async function notYourself(db: Db, gone: Gone): Promise<void> {
  const { rows } = await db.query<{ handle: string }>(
    `SELECT handle FROM x_profiles WHERE lower(handle) = ANY($1::text[])
      UNION SELECT handle FROM x_accounts WHERE role = 'owner' AND lower(handle) = ANY($1::text[])`,
    [[...gone.handles]],
  );
  if (!rows[0]) return;
  throw new RemovalError(409, "own_profile", `@${bareHandle(rows[0].handle)} is one of your profiles here, so nothing was removed. To remove it with everything in it, delete the profile in X Master.`);
}

async function sweep(db: Db, known: Gone): Promise<string[]> {
  // Posts that were only shown, never put in the index, have their words where they were shown.
  const first = scrubber(known);
  const seen: unknown[] = await paidValues();
  const ownWords = new Set((await db.query<{ text: string }>(
    "SELECT p.text FROM x_posts p JOIN x_accounts a ON a.role = 'owner' AND a.property = p.property AND lower(a.handle) = lower(p.handle)")).rows.map((r) => r.text?.trim()));
  // Not where the user's own words are: those would then be taken for the post's.
  for (const place of PLACES) if (place.json && place.whose === "made") seen.push(...(await rowsOf(db, place, needles(known))));
  const gone: Gone = { ...known, texts: [...new Set([...known.texts, ...first.textsIn(seen)])].filter((t) => !ownWords.has(t.trim())) };
  const scrub = scrubber(gone);
  const find = needles(gone);
  const ids = [...gone.ids];
  const handles = [...gone.handles];
  const tweets = ids.map((id) => `x:tweet/${id}`);
  const said: string[] = [];
  const say = (n: number, one: string, many = `${one}s`): void => void (n && said.push(`${n.toLocaleString("en-US")} ${n === 1 ? one : many}`));

  /* ------------------------------------------------ what was made from it */
  let ideas = 0;
  const { rows: written } = await db.query<{ id: string; evidence: { label?: string; url?: string }[] | null; title: string; angle: string | null; body: string }>(
    "SELECT id, evidence, title, angle, body FROM x_ideas WHERE concat_ws(' ', evidence::text, title, angle, body) ILIKE ANY($1::text[])", [find]);
  for (const idea of written) {
    const evidence = (idea.evidence ?? []).filter((e) => !scrub.is(e));
    const [title, angle, body] = [idea.title, idea.angle, idea.body].map((t) => scrub.clean(t));
    const from = (idea.evidence ?? []).length !== evidence.length;
    if (!from && title === idea.title && angle === idea.angle && body === idea.body) continue;
    ideas++;
    // Written from nothing else that's known, or with the post in it: then the idea is that post.
    if (body !== idea.body || (from && !evidence.some((e) => e.url))) {
      const whole = await getIdea(idea.id);
      await db.query("DELETE FROM x_ideas WHERE id = $1", [idea.id]);
      if (whole) recordXIdea({ ...whole, saved: false });
    } else {
      await db.query("UPDATE x_ideas SET evidence = $2::jsonb, title = $3, angle = $4 WHERE id = $1", [idea.id, JSON.stringify(evidence), title, angle]);
      recordXIdea(await getIdea(idea.id));
    }
  }

  const { rows: quoted } = await db.query<{ id: string; kb_url: string | null; snapshot: string | null }>(
    "SELECT id, kb_url, snapshot FROM x_draft_sources WHERE kb_url = ANY($1::text[]) OR snapshot ILIKE ANY($2::text[])", [tweets, find]);
  const sources = quoted.filter((q) => tweets.includes(q.kb_url ?? "") || scrub.clean(q.snapshot) !== q.snapshot).map((q) => q.id);
  if (sources.length) await db.query("DELETE FROM x_draft_sources WHERE id = ANY($1::uuid[])", [sources]);

  const { rows: samples } = await db.query<{ id: string; text: string; url: string | null; kb_url: string | null }>("SELECT id, text, source_url AS url, kb_url FROM x_samples");
  const pasted = samples.filter((s) => scrub.is({ url: s.url }) || scrub.clean(s.text) !== s.text);
  for (const s of pasted) {
    const property = await deleteSample(s.id);
    if (property && s.kb_url) await db.query("DELETE FROM kb_pages WHERE property = $1 AND url = $2", [property, s.kb_url]);
    if (property) recordXSamples(property);
  }

  const { rows: assets } = await db.query<{ id: string; url: string }>("SELECT id, source_url AS url FROM x_assets WHERE source_url IS NOT NULL");
  const added = assets.filter((a) => scrub.is({ url: a.url }));
  for (const a of added) {
    const property = await deleteAsset(a.id);
    if (property) forgetXAsset(property, a.id);
  }

  /* ------------------------------------------------ answers that were paid for */
  const paid = await cleanPaid(scrub);
  await cleanShared(scrub);
  for (const [id, run] of runsSlot<LiveRunView & { events?: unknown }>().runs) if (run.closed && scrub.clean(run.events) !== run.events) runsSlot().runs.delete(id);

  /* ------------------------------------------------ the person themselves */
  const { rows: watching } = await db.query<{ id: string }>("SELECT id FROM x_trackers WHERE kind = 'profile' AND lower(ltrim(target, '@')) = ANY($1::text[])", [handles]);
  for (const t of watching) forgetXTracker(await deleteTracker(t.id));
  const { rows: accounts } = await db.query<{ property: string; handle: string }>(
    "DELETE FROM x_accounts WHERE role <> 'owner' AND (lower(handle) = ANY($1::text[]) OR x_user_id = ANY($2::text[])) RETURNING property, handle", [handles, [...gone.userIds]]);
  await db.query("DELETE FROM x_people WHERE handle = ANY($1::text[]) OR user_id = ANY($2::text[])", [handles, [...gone.userIds]]);

  /* ------------------------------------------------ the Brain, chats and lists */
  const { rows: nodes } = await db.query<{ id: string }>("SELECT id FROM brain_nodes WHERE regexp_replace(id, '^.*::', '') = ANY($1::text[])", [
    handles.flatMap((h) => [`account:${h}`, `xsource:index:${h}`, `xsetup:tracker:profile:${h}`]),
  ]);
  let brain = nodes.length ? await forgetNodes(nodes.map((n) => n.id)) : 0;
  let chats = 0;
  let others = 0;
  for (const place of PLACES) {
    const n = await cleanPlace(db, place, find, scrub);
    if (place.table === "history" || place.table === "x_chats") chats += n;
    else if (place.table === "brain_nodes") brain += n;
    else if (!["chat_runs", "kb_pages", "kb_chunks"].includes(place.table)) others += n;
  }

  /* ------------------------------------------------ last, because the words above came from here */
  const pages = await db.query<{ url: string }>("DELETE FROM kb_pages WHERE url = ANY($1::text[]) RETURNING url", [tweets]);
  const { rows: rowsHere } = await db.query<{ id: string }>("SELECT id FROM x_posts WHERE id = ANY($1::text[]) OR lower(handle) = ANY($2::text[])", [ids, handles]);
  await deletePosts([...new Set([...ids, ...rowsHere.map((r) => r.id)])]);
  const posts = new Set([...rowsHere.map((r) => r.id), ...pages.rows.map((r) => r.url.slice("x:tweet/".length))]).size;
  for (const a of accounts) forgetXIndex(a.property, a.handle);
  for (const property of new Set(accounts.map((a) => a.property))) recordXAccounts(property);

  say(posts, "indexed post");
  say(accounts.length, "account on a profile's list", "accounts on profiles' lists");
  say(watching.length, "tracker");
  say(ideas, "idea");
  say(sources.length, "source quoted in a draft", "sources quoted in drafts");
  say(pasted.length, "sample post");
  say(added.length, "added source");
  say(paid, "kept answer");
  say(chats, "chat it was in", "chats it was in");
  say(brain, "Brain note");
  say(others, "other place", "other places");
  return said;
}
