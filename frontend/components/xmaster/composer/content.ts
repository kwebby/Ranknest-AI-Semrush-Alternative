/**
 * What the composer is editing, and how it becomes a saved draft and back. Nothing a draft holds is
 * dropped on the way: every picture (even one the page can't show, or a second on one post), fields the
 * composer doesn't show, and a video's three parts.
 *
 * Each post has an id of its own while it's being edited. Its pictures are kept inside it, so they stay
 * with it when the posts around it are typed in, added, removed, or left out of a save for being empty.
 */

import type { XDraft, XDraftTweet } from "@/lib/x/types";
import { newId } from "../kept";
import { NO_PLAN, planAt, type Plan } from "../logic";
import type { ComposeMode, ComposeResult, VideoMode } from "./SourceRail";

export interface Part {
  /** Only while it's edited. It isn't saved. */
  readonly id: string;
  readonly text: string;
  /** Every one, in order. The first is the one the page shows and changes. */
  readonly images: readonly string[];
  /** Saved fields the composer doesn't show, such as alt text. */
  readonly rest: Readonly<Record<string, unknown>>;
  /** It was saved with a list of pictures, even an empty one. Without one, none is added until it has a picture. */
  readonly listed?: boolean;
}

export interface Video {
  readonly mode: VideoMode;
  readonly hook: string;
  readonly script: string;
  readonly showcase: string;
  readonly images: readonly string[];
  readonly rest: Readonly<Record<string, unknown>>;
  readonly listed?: boolean;
  /** Its text as it was saved. The same words are saved exactly as they were, spaces at either end included. */
  readonly was?: string;
}

export interface Content {
  readonly mode: ComposeMode;
  readonly title: string;
  readonly post: Part;
  readonly parts: readonly Part[];
  readonly video: Video;
  /** Anything after the first entry of a saved post or video, which has only one. Kept as it was. */
  readonly tail: readonly XDraftTweet[];
  readonly plan: Plan;
}

/** The last version the app has: what a save compares itself with. */
export interface Saved {
  readonly seq: number;
  readonly updatedAt: string;
  readonly status: XDraft["status"];
  readonly kind: XDraft["kind"];
  readonly mode: ComposeMode;
  readonly mediaKind?: XDraft["mediaKind"];
  /** Every picture in it, to tell when they change. */
  readonly pictures?: string;
  readonly posts: number;
  readonly plan: Plan;
}

export const newPart = (text = "", images: readonly string[] = []): Part => ({ id: newId(), text, images, rest: {} });

export const blank = (mode: ComposeMode = "post", plan: Plan = NO_PLAN): Content => ({
  mode, title: "", post: newPart(), parts: [newPart(), newPart()],
  video: { mode: "script", hook: "", script: "", showcase: "", images: [], rest: {} }, tail: [], plan,
});

/* ------------------------------------------------------------------ from and to a saved draft */

const modeOf = (d: Pick<XDraft, "kind" | "mediaKind">): ComposeMode => (d.kind === "thread" ? "thread" : d.mediaKind === "video" ? "video" : "post");

function partOf(tweet: XDraftTweet): Part {
  const { text, assetIds, ...rest } = tweet;
  return { id: newId(), text: text ?? "", images: assetIds ?? [], rest, ...(assetIds ? { listed: true } : {}) };
}

const pictureList = (tweets: readonly XDraftTweet[]): string => JSON.stringify(tweets.flatMap((t) => t.assetIds ?? []));

/** A video's words, as everything that reads drafts expects them. */
export const videoText = (v: Pick<Video, "hook" | "script">): string => `${v.hook}\n\n${v.script}`.trim();

/**
 * A video's fields. An older draft, or one from AI chat, has only its text: up to the first empty line is
 * the hook, as they were saved. With no empty line it's all script. Either way, saving it unchanged gives
 * the same text. If the text was changed somewhere that doesn't know these fields, the text wins.
 */
function videoOf(tweet: XDraftTweet): Video {
  const { video, ...entry } = tweet;
  const { text, images, rest, listed } = partOf(entry);
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  const own = { hook: str(video?.hook), script: str(video?.script) };
  const gap = text.indexOf("\n\n");
  const words = video && videoText(own) === text.trim() ? own : gap < 0 ? { hook: "", script: text } : { hook: text.slice(0, gap), script: text.slice(gap + 2) };
  return { ...words, mode: video?.mode === "showcase" ? "showcase" : "script", showcase: str(video?.showcase), images, rest, ...(listed ? { listed } : {}), was: text };
}

export function contentOf(d: XDraft): Content {
  const tweets = d.tweets ?? [];
  const mode = modeOf(d);
  const base = { ...blank(mode, planAt(d.scheduledAt)), title: d.title ?? "" };
  if (mode === "thread") return { ...base, parts: tweets.length ? tweets.map(partOf) : base.parts };
  const first = tweets[0] ?? { text: "" };
  return { ...base, tail: tweets.slice(1), ...(mode === "video" ? { video: videoOf(first) } : { post: partOf(first) }) };
}

export const savedOf = (d: XDraft): Saved => ({
  seq: d.seq, updatedAt: d.updatedAt, status: d.status, kind: d.kind, mode: modeOf(d), mediaKind: d.mediaKind, pictures: pictureList(d.tweets ?? []),
  posts: d.tweets?.length ?? 0, plan: planAt(d.scheduledAt),
});

/** An empty post isn't saved. One with a picture, or anything else of its own, always is. */
const worthSaving = (p: Part): boolean => !!p.text.trim() || p.images.length > 0 || Object.keys(p.rest).length > 0;

function tweetsOf(c: Content, saved: Saved | null): XDraftTweet[] {
  const tail = saved?.mode === c.mode ? c.tail : [];
  const listOf = (p: Pick<Part, "images" | "listed">) => (p.images.length || p.listed ? { assetIds: [...p.images] } : {});
  const tweet = (p: Part): XDraftTweet => ({ ...p.rest, text: p.text, ...listOf(p) });
  if (c.mode === "thread") return c.parts.filter(worthSaving).map(tweet);
  if (c.mode === "post") return [tweet(c.post), ...tail];
  const { mode, hook, script, showcase, rest, was } = c.video;
  const text = videoText(c.video);
  return [{ ...rest, text: was !== undefined && was.trim() === text ? was : text, ...listOf(c.video), video: { mode, hook, script, showcase } }, ...tail];
}

/** What's saved. Nothing is sent for what must stay as it is: a published post's status. */
export function draftBody(c: Content, saved: Saved | null) {
  const tweets = tweetsOf(c, saved);
  const samePictures = saved?.mode === c.mode && saved.pictures === pictureList(tweets);
  return {
    // Empty clears it. (Null would leave it as it is.)
    title: c.title,
    kind: c.mode === "thread" ? ("thread" as const) : saved && saved.kind !== "thread" ? saved.kind : ("single" as const),
    mediaKind:
      c.mode === "video" ? ("video" as const)
        : samePictures && saved.mediaKind ? saved.mediaKind
          : tweets.some((t) => t.assetIds?.length) ? ("image" as const) : ("text" as const),
    tweets,
    ...(saved?.status === "posted" ? {} : { status: c.plan.iso ? ("scheduled" as const) : ("draft" as const) }),
    scheduledAt: c.plan.iso,
  };
}

/* ------------------------------------------------------------------ what it has */

/** The same for the same data, whatever order its keys are in (the database changes it). */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v)) ?? "";

/** To tell whether the draft the app has is one of our own saves, whose answer never came back. */
export const bodyMark = (d: Pick<XDraft, "kind" | "mediaKind" | "tweets" | "scheduledAt">): string =>
  stable([d.kind, d.mediaKind, d.tweets, d.scheduledAt]);

/**
 * To tell whether anything has changed. Looking at another kind of post, or adding an empty one, isn't a
 * change. Nor is the picture that moves between a post and a thread's first post with it (see `inMode`).
 */
export function contentMark(c: Content): string {
  const bare = ({ text, images, rest }: Part) => ({ text, images, rest });
  const [first, ...others] = c.parts;
  return stable({
    title: c.title, plan: c.plan.iso ?? c.plan.field, video: c.video, tail: c.tail,
    lead: [...c.post.images, ...(first?.images ?? [])],
    post: { ...bare(c.post), images: [] },
    parts: [...(first ? [{ ...bare(first), images: [] }] : []), ...others.map(bare)].filter((p) => p.text || p.images.length || Object.keys(p.rest).length),
  });
}

const words = (c: Content): string[] => [c.post.text, ...c.parts.map((p) => p.text), c.video.hook, c.video.script, c.video.showcase];

/** Whether there's anything to save, in the kind of post it is now. */
export const canSave = (c: Content): boolean =>
  c.mode === "thread" ? c.parts.some((p) => !!p.text.trim() || p.images.length > 0)
    : c.mode === "post" ? !!c.post.text.trim() || c.post.images.length > 0
    : [c.video.hook, c.video.script, c.video.showcase].some((t) => t.trim());

/** Whether there's anything anyone would miss, in any kind of post. */
export const hasAnything = (c: Content): boolean => [c.title, ...words(c)].some((t) => t.trim()) || [c.post, ...c.parts].some((p) => p.images.length > 0);

/** A few words to know it by. */
export const nameOf = (c: Content): string => {
  const text = (c.title.trim() || (c.mode === "video" ? [c.video.hook, c.video.script, c.video.showcase] : c.mode === "thread" ? c.parts.map((p) => p.text) : [c.post.text]).find((t) => t.trim()) || words(c).find((t) => t.trim()) || "Untitled").replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
};

/** Each kind of post, as a message names it. */
export const KIND_WORDS: Record<ComposeMode, string> = { post: "post", thread: "thread", video: "video" };

/** Why saving this would erase what's saved, or null: a draft is one kind of post, so another replaces it. */
export function replaces(c: Content, saved: Saved | null): string | null {
  if (!saved || saved.mode === c.mode) return null;
  const what = saved.mode === "thread" ? `a thread of ${saved.posts} ${saved.posts === 1 ? "post" : "posts"}` : `a ${KIND_WORDS[saved.mode]}`;
  return `#${saved.seq} is saved as ${what}. Saving it as a ${KIND_WORDS[c.mode]} replaces the ${KIND_WORDS[saved.mode]}, and any of its pictures that aren't in this ${KIND_WORDS[c.mode]}.`;
}

/* ------------------------------------------------------------------ changes */

/**
 * Another kind of post. A post's picture goes with it to the thread's first post, and back, as it always
 * has. Neither ever takes the other's place.
 */
export function inMode(c: Content, mode: ComposeMode): Content {
  const [first, ...others] = c.parts;
  if (mode === "thread" && first && c.post.images.length && !first.images.length) {
    return { ...c, mode, post: { ...c.post, images: [] }, parts: [{ ...first, images: c.post.images }, ...others] };
  }
  if (mode === "post" && first?.images.length && !c.post.images.length) {
    return { ...c, mode, post: { ...c.post, images: first.images }, parts: [{ ...first, images: [] }, ...others] };
  }
  return { ...c, mode };
}

export const withText = (c: Content, part: string, text: string): Content =>
  c.post.id === part ? { ...c, post: { ...c.post, text } } : { ...c, parts: c.parts.map((p) => (p.id === part ? { ...p, text } : p)) };

/** Which post a new picture for this one goes to now. */
function goesTo(c: Content, part: string): string {
  const first = c.parts[0];
  return !first ? part
    : part === c.post.id && c.mode === "thread" && !first.images.length ? first.id
    : part === first.id && c.mode === "post" && !c.post.images.length ? c.post.id
    : part;
}

/** The picture that a new one for this post would replace. */
export const pictureAt = (c: Content, part: string): string | null =>
  [c.post, ...c.parts].find((p) => p.id === goesTo(c, part))?.images[0] ?? null;

export const hasPicture = (c: Content, url: string): boolean => [c.post, ...c.parts, c.video].some((p) => p.images.includes(url));

/** One more picture, first, on the post (or the thread's first post). Null for a video, which has none. */
export function withAnother(c: Content, url: string): Content | null {
  const add = (p: Part): Part => ({ ...p, images: [url, ...p.images] });
  if (c.mode === "post") return { ...c, post: add(c.post) };
  if (c.mode === "video") return null;
  const [first = newPart(), ...others] = c.parts;
  return { ...c, parts: [add(first), ...others] };
}

/**
 * A new picture for a post, or (with null) its first picture removed. Only the first one changes. Null
 * when its post is gone. A picture can take a minute to make, and the user can change the kind of post
 * meanwhile. It then goes where `inMode` would have taken it.
 */
export function withPicture(c: Content, part: string, url: string | null): Content | null {
  const put = (p: Part): Part => ({ ...p, images: url ? [url, ...p.images.slice(1)] : p.images.slice(1) });
  const goes = url ? goesTo(c, part) : part;
  if (goes === c.post.id) return { ...c, post: put(c.post) };
  return c.parts.some((p) => p.id === goes) ? { ...c, parts: c.parts.map((p) => (p.id === goes ? put(p) : p)) } : null;
}

/** New words for the whole thread. Pictures stay where they were, even if there are fewer posts now. */
function withPosts(c: Content, texts: readonly string[]): Content {
  const count = Math.max(texts.length, c.parts.reduce((n, p, i) => (p.images.length ? i + 1 : n), 0));
  return { ...c, parts: Array.from({ length: count }, (_, i) => ({ ...(c.parts[i] ?? newPart()), text: texts[i] ?? "" })) };
}

/** What was written from a source, for the kind of post it was asked for. */
export function withResult(c: Content, r: ComposeResult, mode: ComposeMode): Content {
  const named = r.title ? { ...c, title: r.title } : c;
  if (mode === "thread" && r.parts?.length) return withPosts(named, r.parts);
  if (mode === "video") return { ...named, video: { ...named.video, hook: r.hook ?? "", script: r.script ?? "", showcase: r.showcase ?? "" } };
  return r.text ? { ...named, post: { ...named.post, text: r.text } } : named;
}

/** A template's words. A thread gets one post for each block of them. */
export const withTemplate = (c: Content, t: { name: string; skeleton: string }): Content =>
  c.mode === "thread" ? { ...withPosts(c, t.skeleton.split(/\n{2,}/).filter(Boolean)), title: t.name } : { ...c, title: t.name, post: { ...c.post, text: t.skeleton } };

/** An idea's words, for the kind of post it is now. */
export function withIdea(c: Content, idea: { title: string; body: string | null }): Content {
  const body = idea.body ?? idea.title;
  const named = { ...c, title: idea.title };
  return c.mode === "thread" ? withPosts(named, body.split(/\n{2,}/).filter(Boolean))
    : c.mode === "video" ? { ...named, video: { ...named.video, script: body } }
    : { ...named, post: { ...named.post, text: body } };
}
