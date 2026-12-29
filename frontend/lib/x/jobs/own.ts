/**
 * Indexing the user's own words: pasted and uploaded posts (POST /api/x/samples), published posts
 * (POST /api/x/publish) and what they asked the agent (PATCH /api/x/chats). Each is a paid job
 * (lib/x/paid), because embeddings cost money. Words that are already in the brain aren't paid for again.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { recordXAccounts, recordXDraft, recordXIndexRun, recordXSamples } from "@/lib/brain/x-activity";
import { searchNote } from "@/lib/kb/copy";
import { markSourcesUsed, upsertPage } from "@/lib/kb/store";
import { inBrain } from "@/lib/x/assets";
import { indexPosts } from "@/lib/x/ingest";
import { shaOf } from "@/lib/x/jobs/sources";
import type { OwnPost } from "@/lib/x/own-posts";
import type { Answer, Pay } from "@/lib/x/paid";
import { ensureSamples, getChat, getDraft, getProfile, markChatIndexed, markSampleIndexed, setDraftPublished } from "@/lib/x/profiles";
import { bareHandle, tierFor, type XPost } from "@/lib/x/shapes";
import { getOwner, upsertAccount, upsertPosts } from "@/lib/x/store";

const ok = (body: Record<string, unknown>): Answer => ({ status: 200, body });

/** One short text, as one page with one passage. */
async function indexText(o: {
  property: string; url: string; title: string; headingPath: string; text: string; embedding: number[] | null;
  sourceKind: string; sourceRef: string; derivation: Record<string, unknown>; lastmod?: number | null;
}): Promise<void> {
  const tokens = Math.ceil(o.text.length / 4);
  await upsertPage({
    property: o.property, url: o.url, title: o.title, contentHash: shaOf(o.text), lastmod: o.lastmod ?? null, etag: null,
    wordCount: o.text.split(/\s+/).filter(Boolean).length, tokenCount: tokens,
    chunks: [{ headingPath: o.headingPath, content: o.text, tokenCount: tokens, chunkIndex: 0, embedding: o.embedding }],
    sourceKind: o.sourceKind, sourceRef: o.sourceRef, derivation: o.derivation,
  });
}

export interface SamplesInput {
  /** Posts without a date. They teach the voice, and have no place on a calendar. */
  texts: string[];
  /** Posts with one, from a file. They're indexed the way posts read from X are. */
  posts?: OwnPost[];
}

/** One post from a file, as the app keeps every post. The same post always gets the same id. */
function asPost(p: OwnPost & { at: string }, handle: string, followers: number): XPost {
  const onlyDay = /^\d{4}-\d\d-\d\d$/.test(p.at);
  // Noon, so the day stays the same day on every calendar near here.
  const at = onlyDay ? new Date(`${p.at}T12:00:00`) : new Date(p.at);
  return {
    id: p.id ?? `own-${createHash("sha256").update(`${handle.toLowerCase()} ${p.at} ${p.text}`).digest("hex").slice(0, 24)}`,
    handle, authorFollowers: followers, tier: followers ? tierFor(followers) : null,
    conversationId: null, inReplyToId: null, isReply: p.isReply, isRetweet: false, text: p.text, lang: null, sourceApp: null,
    url: p.id ? `https://x.com/${handle}/status/${p.id}` : "",
    createdAt: at.toISOString(), hourUtc: onlyDay ? null : at.getUTCHours(),
    likeCount: p.likes, retweetCount: p.reposts, replyCount: p.replies, quoteCount: p.quotes, viewCount: p.views, bookmarkCount: p.bookmarks,
    mediaKind: p.mediaKind, media: [], extLinks: p.extLinks,
  };
}

export async function samplesWork(property: string, { texts, posts = [] }: SamplesInput, pay: Pay): Promise<Answer> {
  let stored = 0;
  let brain: Awaited<ReturnType<typeof indexPosts>> | null = null;
  const dated = posts.filter((p): p is OwnPost & { at: string } => !!p.at);
  if (dated.length) {
    const profile = await getProfile(property);
    if (!profile) return { status: 404, body: { error: "profile not found", message: "This profile isn't here any more, so nothing was added." } };
    // The calendar and "what works" go by account, so the profile's own is there from its first posts on.
    const owner = (await getOwner(property)) ?? (await upsertAccount({ property, handle: bareHandle(profile.handle), role: "owner" }));
    if (!owner) throw new Error("the posts couldn't be saved");
    const all = dated.map((p) => asPost(p, owner.handle, owner.followers));
    stored = await upsertPosts(property, all);
    brain = await indexPosts(property, all, pay.embed);
    recordXAccounts(property);
    recordXIndexRun({ property, handle: owner.handle, fetched: all.length, stored, indexed: brain.indexed, retweetsExcluded: 0 });
  }
  if (!texts.length) {
    const hybrid = brain?.search === "hybrid";
    return ok({ samples: [], posts: stored, indexed: brain?.indexed ?? 0, search: hybrid ? "hybrid" : "keyword", note: searchNote(hybrid, brain?.embedError) });
  }

  // One that's already saved is used, so doing this again never adds it twice.
  const samples = await ensureSamples(property, texts);
  if (samples.length !== texts.length) throw new Error("the sample posts couldn't be saved");

  // Index immediately — a sample that sits unindexed is invisible to the generator, which is
  // the one job it has. Without an embeddings key (or with one refused) it is indexed for keyword
  // search only.
  const { vectors, error } = await pay.embed(samples.map((s) => s.text));
  for (const [i, s] of samples.entries()) {
    const url = `x:sample/${s.id}`;
    await indexText({
      property, url, title: s.text.slice(0, 120).replace(/\s+/g, " "), headingPath: `Sample post #${s.seq}`, text: s.text, embedding: vectors?.[i] ?? null,
      sourceKind: "text", sourceRef: s.id, derivation: { method: "user_sample", at: new Date().toISOString() },
    });
    await markSampleIndexed(s.id, url);
  }
  recordXSamples(property);
  return ok({ samples, posts: stored, indexed: samples.length + (brain?.indexed ?? 0), search: vectors ? "hybrid" : "keyword", note: searchNote(vectors, error) });
}

/**
 * Publishes one draft: indexes its words, then changes its status, and only that. A draft that's already
 * published with these words isn't indexed (or paid for) again. `draft` is null if it isn't there.
 */
export async function publishWork(property: string, { id }: { id: string }, pay: Pay): Promise<Answer> {
  const draft = await getDraft(id);
  if (!draft || draft.property !== property) return ok({ published: 0, indexed: 0 });
  const text = draft.tweets.map((t) => t.text).filter(Boolean).join("\n\n").trim() || draft.title || "";
  const url = `x:published/${draft.id}`;
  if (draft.status === "posted" && (!text || (await inBrain(property, url, shaOf(text))))) return ok({ published: 1, indexed: 0, already: true });

  let vectors: number[][] | null = null;
  let error: string | undefined;
  if (text) {
    // Null: indexed for keyword search only (no embeddings key, or it was refused).
    ({ vectors, error } = await pay.embed([text]));
    await indexText({
      property, url, title: (draft.title || text.slice(0, 120)).replace(/\s+/g, " "), headingPath: `Published ${draft.kind} #${draft.seq}`, text,
      embedding: vectors?.[0] ?? null, sourceKind: "generated", sourceRef: draft.id, lastmod: Date.now(),
      derivation: { method: "published", kind: draft.kind, at: new Date().toISOString() },
    });
    // Published work is an OUTPUT. It stays in the brain as a voice sample, but it is marked used
    // so material retrieval will never hand it back as something to write about — which is how a
    // generator ends up rewriting its own last post.
    await markSourcesUsed(property, [url]).catch(() => 0);
  }
  const after = await setDraftPublished(draft.id, property, true);
  recordXDraft(after, draft);
  return ok({ published: after ? 1 : 0, indexed: text ? 1 : 0, search: vectors ? "hybrid" : "keyword", note: text ? searchNote(vectors, error) : null });
}

/** What the user asked in a conversation. Null if it isn't there, or nothing was asked. */
export async function askedIn(property: string, id: string): Promise<{ text: string; turns: number; title: string | null; seq: number } | null> {
  const chat = await getChat(id);
  if (!chat || chat.property !== property) return null;
  const asked = chat.messages.filter((m) => m.role === "user").map((m) => m.content.trim()).filter(Boolean);
  return { text: asked.join("\n\n"), turns: asked.length, title: chat.title, seq: chat.seq };
}

export async function chatWork(property: string, { id, text, turns }: { id: string; text: string; turns: number }, pay: Pay): Promise<Answer> {
  const chat = await askedIn(property, id);
  if (!chat) return { status: 404, body: { error: "chat not found", message: "This conversation was deleted, so nothing was indexed." } };
  const url = `x:chat/${id}`;
  if (await inBrain(property, url, shaOf(text))) {
    await markChatIndexed(id);
    return ok({ indexed: 1, turns, already: true });
  }
  // Null: indexed for keyword search only (no embeddings key, or it was refused).
  const { vectors, error } = await pay.embed([text]);
  await indexText({
    property, url, title: chat.title ?? "Conversation", headingPath: `Conversation #${chat.seq}`, text, embedding: vectors?.[0] ?? null,
    sourceKind: "text", sourceRef: id, lastmod: Date.now(), derivation: { method: "chat_user_turns", turns, at: new Date().toISOString() },
  });
  await markChatIndexed(id);
  return ok({ indexed: 1, turns, search: vectors ? "hybrid" : "keyword", note: searchNote(vectors, error) });
}
