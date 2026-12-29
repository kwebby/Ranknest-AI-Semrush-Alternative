/**
 * Finds a removed post or person inside anything that was kept (chats, paid answers, lists), and takes them
 * out. ./removal decides where to look.
 *
 * In a list, an entry that is the post, or that the person wrote, goes. Elsewhere its words and links are
 * replaced with "(removed)". What the user wrote themselves ("own") only loses the post's own words and its
 * link: a draft that mentions someone is still the user's draft.
 *
 * Pure, and safe to import in a page.
 */

import { bareHandle, isXId } from "./shapes";

export interface Gone {
  /** Posts, by id. */
  ids: ReadonlySet<string>;
  /** People, by handle in small letters, and by id. */
  handles: ReadonlySet<string>;
  userIds: ReadonlySet<string>;
  /** What the removed posts say, where that's known. */
  texts: readonly string[];
}

/** Whose words these are: the app's and an AI's ("made"), or the user's own. */
export type Whose = "made" | "own";

export const REMOVED = "(removed)";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const X_LINK = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#\s]+)(?:\/status(?:es)?\/(\d+))?/i;
const POST_REF = /^x:tweet\/(\d+)$/;
const LINKS = ["url", "href", "link", "kbUrl", "kb_url", "sourceUrl", "source_url", "ref"] as const;

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Shorter posts ("Yes") are too common to look for inside other words. */
const MIN_TEXT = 12;
/** This much of a post has to match before the rest is compared: a list may have cut it short. */
const HEAD = 28;

/** Replaces a post's words in a text, also where they were cut short or their line breaks were lost. */
function cutText(from: string, words: string): string {
  const post = words.trim();
  if (from.trim() === post) return post ? REMOVED : from;
  if (post.length < MIN_TEXT) return from;
  const head = post.slice(0, HEAD).trimEnd().split(/\s+/).map(escaped).join("\\s+");
  const find = new RegExp(head, "g");
  let out = "";
  let done = 0;
  for (let m = find.exec(from); m; m = find.exec(from)) {
    let i = m.index;
    let j = 0;
    while (i < from.length && j < post.length) {
      if (/\s/.test(from[i]) && /\s/.test(post[j])) {
        while (i < from.length && /\s/.test(from[i])) i++;
        while (j < post.length && /\s/.test(post[j])) j++;
      } else if (from[i] === post[j]) {
        i++;
        j++;
      } else break;
    }
    if (from[i] === "…") i++;
    else if (from.startsWith("...", i)) i += 3;
    // A space that belongs to what follows stays.
    while (i > m.index && /\s/.test(from[i - 1])) i--;
    out += from.slice(done, m.index) + REMOVED;
    done = Math.max(i, m.index + 1);
    find.lastIndex = done;
  }
  return done ? out + from.slice(done) : from;
}

export interface Scrubber {
  /** The same value without them. The very same object when there was nothing to take out. */
  clean<T>(value: T, whose?: Whose): T;
  /** Whether this object is a removed post, or something a removed person wrote. */
  is(value: unknown, whose?: Whose): boolean;
  /** The words of every removed post in here, so the same words can be found where there's no id. */
  textsIn(value: unknown): string[];
}

export function scrubber(gone: Gone): Scrubber {
  const { ids, handles, userIds } = gone;
  const texts = [...new Set(gone.texts.map((t) => t.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const idList = [...ids].map(escaped).join("|");
  const people = [...handles].map(escaped).join("|");
  const HOST = "https?:\\/\\/(?:www\\.|mobile\\.)?(?:x|twitter)\\.com\\/";
  const TAIL = "[^\\s)\\]}>\"'<]*";
  const postLinks = ids.size ? new RegExp(`${HOST}[^\\s/]+\\/status(?:es)?\\/(?:${idList})(?!\\d)${TAIL}|x:tweet\\/(?:${idList})(?!\\d)`, "gi") : null;
  const theirPosts = handles.size ? new RegExp(`${HOST}(?:${people})\\/status(?:es)?\\/\\d+${TAIL}`, "gi") : null;
  const theirLinks = handles.size ? new RegExp(`${HOST}(?:${people})(?![A-Za-z0-9_])${TAIL}`, "gi") : null;
  const mentions = handles.size ? new RegExp(`(^|[^\\w@/.])(?:@|from:|to:)(?:${people})(?![A-Za-z0-9_])`, "gi") : null;

  const is = (value: unknown, whose: Whose = "made"): boolean => {
    if (!isObj(value)) return false;
    let onX = value.source === "x";
    for (const key of LINKS) {
      const link = str(value[key]);
      const ref = POST_REF.exec(link);
      if (ref && ids.has(ref[1])) return true;
      const m = X_LINK.exec(link);
      if (!m) continue;
      onX = true;
      if ((m[2] && ids.has(m[2])) || handles.has(m[1].toLowerCase())) return true;
    }
    if ([value.id, value.postId, value.tweetId].some((id) => isXId(str(id)) && ids.has(str(id)))) return true;
    if (userIds.has(str(value.authorId)) || (("handle" in value) && userIds.has(str(value.id)))) return true;
    // Anyone can have the same name somewhere else, so a bare handle only counts where the app writes about X.
    const by = [onX || whose === "made" ? value.handle : null, onX ? value.subtitle : null, onX ? value.label : null];
    return by.some((h) => handles.has(bareHandle(str(h)).toLowerCase()));
  };

  const words = (text: string, whose: Whose): string => {
    if (!text) return text;
    // A tool's answer can be kept as JSON in a string.
    if (/^\s*[[{]/.test(text)) {
      try {
        const inside: unknown = JSON.parse(text);
        if (inside && typeof inside === "object") {
          if (is(inside, whose)) return "";
          const next = walk(inside, whose);
          return next === inside ? text : JSON.stringify(next);
        }
      } catch {
        /* it only looks like JSON */
      }
    }
    let out = text;
    for (const t of texts) out = cutText(out, t);
    if (postLinks) out = out.replace(postLinks, REMOVED);
    if (theirPosts) out = out.replace(theirPosts, REMOVED);
    if (whose === "made") {
      if (theirLinks) out = out.replace(theirLinks, REMOVED);
      if (mentions) out = out.replace(mentions, `$1${REMOVED}`);
    }
    return out;
  };

  /** The same fields with nothing in them, for an entry something still expects to find. */
  const blank = (value: unknown): unknown => {
    if (typeof value === "string") return "";
    if (Array.isArray(value)) return [];
    return isObj(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "text" || k === "title" ? REMOVED : blank(v)])) : value;
  };

  const walk = (value: unknown, whose: Whose): unknown => {
    if (typeof value === "string") return words(value, whose);
    if (Array.isArray(value)) {
      const kept = value.filter((x) => !is(x, whose));
      const next = kept.map((x) => walk(x, whose));
      return kept.length === value.length && next.every((x, i) => x === value[i]) ? value : next;
    }
    if (!isObj(value)) return value;
    const mine: Whose = value.role === "user" ? "own" : value.role === "assistant" ? "made" : whose;
    let changed = false;
    const next: Obj = {};
    for (const [key, x] of Object.entries(value)) {
      if (ids.has(key)) {
        changed = true;
        continue;
      }
      next[key] = is(x, mine) ? blank(x) : walk(x, mine);
      if (next[key] !== x) changed = true;
    }
    return changed ? next : value;
  };

  const textsIn = (value: unknown): string[] => {
    const found: string[] = [];
    const look = (v: unknown): void => {
      if (typeof v === "string") {
        if (!/^\s*[[{]/.test(v)) return;
        try {
          look(JSON.parse(v));
        } catch {
          /* it only looks like JSON */
        }
      } else if (Array.isArray(v)) v.forEach(look);
      else if (isObj(v)) {
        if (is(v)) found.push(...[v.text, v.snippet, v.title].map(str).filter((t) => t.trim().length >= MIN_TEXT));
        Object.values(v).forEach(look);
      }
    };
    look(value);
    return found;
  };

  return { clean: <T,>(value: T, whose: Whose = "made"): T => walk(value, whose) as T, is, textsIn };
}
