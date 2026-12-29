/**
 * X Master's conversations, kept outside the chat page (./kept). Each one holds its own messages, its
 * reply, the questions that reply is waiting on, and its saves. Whatever arrives late is put in the
 * conversation it belongs to, by its id, and only that one is saved, whatever is on screen by then.
 *
 * - Each has its own text box. Until a reply says something, its question hasn't been sent: it's never
 *   saved, and if the reply can't start, it goes back in that box.
 * - A reply is written into its own message, by its place. A picture that arrives meanwhile comes after it.
 * - A save says which version it was written from, so it never replaces another conversation, or a newer
 *   version of this one. Each conversation has one save at a time.
 * - Deleting one stops its reply and waits for a save that's on its way. Nothing can bring it back.
 * - Until a save has worked, the browser's storage has a copy, which the next visit saves. Words that
 *   haven't been sent are kept there too.
 * - A picture is paid for, so it goes in its own conversation once, even after a reload (./paid).
 */

import type { RunChoice, RunConfirm } from "@/lib/ai/agent/protocol";
import { Kept, newId } from "./kept";
import { arrived, takeWhen, type WithPaid } from "./paid";
import { read, remove, send } from "./send";

export interface Msg {
  role: "user" | "assistant";
  content: string;
  /** `id` links tool_call_start to its later tool_result, so a chip updates in place. */
  tools?: { id: string; name: string; headline: string }[];
}

/** A conversation as the app has it saved. */
export interface ChatRow {
  id: string; seq: number; title: string | null;
  messages: Msg[]; indexedAt: string | null; updatedAt: string;
}

/** A spend question the reply is waiting on, and where its answer stands. */
export interface Ask {
  runId: string;
  confirm: RunConfirm;
  busy: boolean;
  error: string | null;
}

/** A choice card the reply is waiting on, and where its answer stands. */
export interface ChoiceAsk {
  runId: string;
  choice: RunChoice;
  busy: boolean;
  error: string | null;
}

export interface Thread {
  /** Picked before its first turn, so the agent's tool calls in that turn are filed under it too. */
  readonly id: string;
  readonly property: string;
  readonly messages: readonly Msg[];
  /** What's in its text box. */
  readonly typed: string;
  /** The version the app has (its `updatedAt`). Null until its first save. */
  readonly savedAt: string | null;
  /** It has something the app doesn't. */
  readonly unsaved: boolean;
  /** Why it isn't saved. Only "failed" can simply be tried again. */
  readonly problem: { readonly kind: "failed" | "changed" | "gone"; readonly reason: string } | null;
  readonly replying: boolean;
  /** Its reply hasn't said anything yet, so its last question hasn't been sent. */
  readonly waiting: boolean;
  /** Which message its reply is being written in. A picture can come after that. */
  readonly replyAt: number | null;
  /** Spend questions its reply is waiting on (one at a time in practice). */
  readonly asks: readonly Ask[];
  /** Choice cards its reply is waiting on (template, colours, brand). */
  readonly picks: readonly ChoiceAsk[];
  readonly error: string | null;
  readonly mode: "simple" | "tools" | null;
  /** A picture of its last reply is being made. */
  readonly imaging: boolean;
  /** It's being deleted, so nothing may save it. */
  readonly deleting: boolean;
  /** False when what's unsaved couldn't be copied to the browser's storage, so a reload would lose it. */
  readonly copied: boolean;
  readonly changedAt: number;
}

export const threads = new Kept<Thread>("seofy.xmaster.chat.");

const IDLE = { typed: "", problem: null, replying: false, waiting: false, replyAt: null, asks: [], picks: [], error: null, mode: null, imaging: false, deleting: false, copied: true } as const;

const change = (id: string, next: (t: Thread) => Partial<Thread>): Thread | null =>
  threads.change(id, (t) => ({ ...t, ...next(t), changedAt: Date.now() }));

/* ------------------------------------------------------------------ words that haven't been sent */

/** One conversation's, or under its profile's property, what's typed for a new one. */
interface Typed {
  readonly id: string;
  readonly property: string;
  readonly text: string;
}
export const typedWords = new Kept<Typed>("seofy.xmaster.typed.");

export const typedFor = (id: string): string => typedWords.get(id)?.text ?? "";

/** Keeps what's typed, so leaving or reloading the page doesn't lose it. */
export function keepTyped(id: string, property: string, text: string): void {
  if (text.trim()) {
    typedWords.put({ id, property, text });
    typedWords.copy(id, { id, property, text });
  } else typedWords.remove(id);
}

/** Brings back what a reload left in the browser's storage. Not while a page is being drawn. */
export function restoreTyped(property: string): void {
  for (const c of typedWords.copies()) {
    const x = c as Partial<Typed> | null;
    if (typeof x?.id !== "string" || typeof x.text !== "string" || x.property !== property || typedWords.get(x.id)) continue;
    typedWords.put({ id: x.id, property, text: x.text });
    if (threads.get(x.id)?.typed === "") change(x.id, () => ({ typed: x.text }));
  }
}

const typedChange = (id: string): void => {
  const t = threads.get(id);
  if (t) keepTyped(id, t.property, t.typed);
};

/** A new conversation, with what's been typed for it. The app hears of it at its first save. */
export const startThread = (property: string, typed: string): string =>
  threads.put({ ...IDLE, typed, id: newId(), property, messages: [], savedAt: null, unsaved: false, changedAt: Date.now() }).id;

/**
 * A saved one. What's here is kept if it's doing something, has something unsaved, or is at least as new:
 * the list it was picked from can be older.
 */
export function openThread(property: string, row: ChatRow): string {
  const here = threads.get(row.id);
  if (here && (here.replying || here.unsaved || here.imaging || here.deleting || saving.has(here.id) || (here.savedAt ?? "") >= row.updatedAt)) return here.id;
  const kept = here ? { typed: here.typed, error: here.error } : { typed: typedFor(row.id) };
  return threads.put({ ...IDLE, ...kept, id: row.id, property, messages: row.messages ?? [], savedAt: row.updatedAt, unsaved: false, changedAt: Date.now() }).id;
}

/** The conversation being replied to. There's one at a time, whatever is on screen. */
export const replyingIn = (property: string): Thread | null => threads.all().find((t) => t.property === property && t.replying) ?? null;

export function setThread(id: string, next: (t: Thread) => Partial<Pick<Thread, "typed" | "asks" | "picks" | "error">>): void {
  const was = threads.get(id)?.typed;
  if (change(id, next)?.typed !== was) typedChange(id);
}

/* ------------------------------------------------------------------ the browser's copy */

/** All of it but a reply that has nothing in it yet. */
const said = (t: Thread): Msg[] => t.messages.filter((m) => m.role === "user" || m.content !== "" || !!m.tools?.length);

/** What's worth saving: what's been said, without a question that hasn't been sent yet. */
const toSave = (t: Thread): Msg[] => said(t.waiting ? { ...t, messages: t.messages.filter((_, i) => i !== t.replyAt && i + 1 !== t.replyAt) } : t);

/** A reload can't put a question back in its box, so the copy has that too. */
function copy(id: string): void {
  const t = threads.get(id);
  if (!t) return;
  let copied = true;
  if ((t.unsaved || t.replying) && !t.deleting) copied = threads.copy(id, { id, property: t.property, messages: said(t), savedAt: t.savedAt });
  else threads.clearCopy(id);
  if (copied !== t.copied) threads.change(id, (now) => ({ ...now, copied }));
}

/** As the page goes: a reply that's still being written is copied as far as it has got. */
export const copyThreads = (): void => {
  for (const t of threads.all()) if (t.unsaved || t.replying) copy(t.id);
};

function isCopy(x: unknown): x is Pick<Thread, "id" | "property" | "messages" | "savedAt"> {
  const t = x as Partial<Thread> | null;
  return (
    !!t && typeof t.id === "string" && typeof t.property === "string" && (t.savedAt === null || typeof t.savedAt === "string") &&
    Array.isArray(t.messages) && t.messages.length > 0 && t.messages.every((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
  );
}

/**
 * A post or a person was removed from this copy. A conversation that's saved is read again when it's opened;
 * one that isn't saved yet is only here, so it's taken out here (`clean` is from lib/x/scrub).
 */
export function cleanThreads(clean: <T>(value: T) => T): void {
  for (const x of threads.copies()) {
    if (!isCopy(x) || threads.get(x.id)) continue;
    const messages = clean(x.messages);
    if (messages !== x.messages) threads.copy(x.id, { ...x, messages });
  }
  for (const t of threads.all()) {
    const messages = clean(t.messages);
    if (messages === t.messages) continue;
    change(t.id, () => ({ messages }));
    copy(t.id);
  }
}

/**
 * Saves the conversations that a reload or a closed window cut off. One that was deleted meanwhile stays
 * deleted. One that was changed somewhere else meanwhile is saved as a new conversation, so both are kept.
 */
export async function restoreThreads(property: string): Promise<void> {
  const found = threads.copies().filter(isCopy).filter((x) => x.property === property && !threads.get(x.id));
  for (const { id, messages, savedAt } of found) threads.put({ ...IDLE, id, property, messages, savedAt, unsaved: true, changedAt: Date.now() });
  await Promise.all(
    found.map(async ({ id }) => {
      await saveThread(id);
      const kind = threads.get(id)?.problem?.kind;
      if (kind === "gone") threads.remove(id);
      const other = kind === "changed" ? asNewThread(id) : null;
      if (other) await saveThread(other);
    }),
  );
}

/* ------------------------------------------------------------------ replying */

const controllers = new Map<string, AbortController>();

export interface Reply {
  readonly controller: AbortController;
  /** What the agent is sent. */
  readonly messages: readonly Msg[];
  /** Which message its words go in. */
  readonly at: number;
}

/** The user's message, and the reply to it, about to be written. Null when this can't start one. */
export function beginReply(id: string, text: string): Reply | null {
  const t = threads.get(id);
  if (!t || t.deleting || replyingIn(t.property)) return null;
  const messages: Msg[] = [...t.messages, { role: "user", content: text }];
  const controller = new AbortController();
  controllers.set(id, controller);
  change(id, () => ({
    messages: [...messages, { role: "assistant", content: "", tools: [] }], replying: true, waiting: true, replyAt: messages.length, asks: [], picks: [], error: null,
    // A question the page suggested doesn't clear what's being typed.
    typed: t.typed.trim() === text ? "" : t.typed,
  }));
  typedChange(id);
  copy(id);
  return { controller, messages, at: messages.length };
}

/** The reply has said something, or asked a question. So it has started, and its question has been sent. */
export function replyStarted(id: string, mode: Thread["mode"]): void {
  if (threads.get(id)?.waiting) change(id, () => ({ waiting: false, unsaved: true, mode }));
}

/**
 * The reply never started. Nothing was said, so nothing is left of it and nothing is saved. Its question
 * goes back in its own conversation's text box, before anything typed since, to be sent again.
 */
export function replyFailed(id: string, at: number, reason: string): void {
  controllers.delete(id);
  change(id, (t) => ({
    replying: false, waiting: false, replyAt: null, asks: [], picks: [], error: reason,
    messages: t.messages.filter((_, i) => i !== at && i !== at - 1),
    typed: [t.messages[at - 1].content, t.typed].filter((x) => x.trim()).join("\n\n"),
  }));
  typedChange(id);
  copy(id);
}

/** Changes the reply's own message, and no other. */
export function editReply(id: string, at: number, next: (m: Msg) => Msg): void {
  // Unsaved again, even if a save (of a picture, say) finished while it was being written.
  change(id, (t) => ({ messages: t.messages.map((m, i) => (i === at ? next(m) : m)), unsaved: true }));
}

/**
 * The reply has ended, or the user stopped it. Any question still open went with it. An empty reply
 * leaves nothing, but the user's own message is kept.
 */
export function endReply(id: string, at: number): void {
  controllers.delete(id);
  change(id, (t) => ({
    replying: false, waiting: false, replyAt: null, asks: [], picks: [], unsaved: t.unsaved || t.waiting,
    messages: t.messages.filter((m, i) => i !== at || m.content !== "" || !!m.tools?.length),
  }));
  copy(id);
}

export const stopReply = (id: string): void => controllers.get(id)?.abort();

/** Leaving the page is Stop: a reply with no page couldn't show its questions to anyone. */
export function stopReplies(property: string): void {
  for (const t of threads.all()) if (t.property === property) stopReply(t.id);
}

/* ------------------------------------------------------------------ saving */

const saving = new Map<string, Promise<void>>();
/** How many times each one was asked to save. One asked for during a save runs after it. */
const asked = new Map<string, number>();
let done = 0;

/** How many saves have worked, so the list knows when to load again. */
export const savesDone = (): number => done;

/** Whether `mine` is `theirs` with more on the end, so saving it loses nothing. A reply can have been cut short. */
function continues(theirs: readonly Msg[], mine: readonly Msg[]): boolean {
  return theirs.length <= mine.length && theirs.every((m, i) => {
    const same = m.role === mine[i].role && m.content === mine[i].content;
    // A picture can be saved after a reply that's still being written, so that reply isn't always the last.
    return same || (m.role === "assistant" && mine[i].role === "assistant" && mine[i].content.startsWith(m.content));
  });
}

type Answer = { chat?: ChatRow; error?: string };

async function saveOnce(id: string): Promise<void> {
  const t = threads.get(id);
  if (!t || !t.unsaved || t.deleting || t.problem?.kind === "changed" || t.problem?.kind === "gone") return;
  const messages = toSave(t);
  if (!messages.length) return;
  const post = (savedAt: string | null) =>
    send<Answer>("POST", "/api/x/chats", { property: t.property, id, messages, ...(savedAt ? { expect: savedAt } : { create: true }) });
  let r = await post(t.savedAt);
  const theirs = !r.ok && r.status === 409 ? r.data?.chat : undefined;
  // A save of ours whose answer never came back, or a part of this from another window.
  if (theirs && Array.isArray(theirs.messages) && continues(theirs.messages, messages)) r = await post(theirs.updatedAt);
  const savedAt = r.ok ? r.data.chat?.updatedAt : undefined;
  change(id, (now) => {
    if (savedAt) {
      // Each change makes a new message, so the same ones mean nothing is new.
      const left = toSave(now);
      return { savedAt, unsaved: left.length !== messages.length || left.some((m, i) => m !== messages[i]), problem: null };
    }
    const conflict = !r.ok && r.status === 409;
    if (conflict || (!r.ok && r.status === 404 && r.data?.error === "gone")) {
      return {
        problem: conflict
          ? { kind: "changed", reason: "This conversation was changed somewhere else, so this wasn't saved." }
          : { kind: "gone", reason: "This conversation was deleted, so nothing was saved." },
      };
    }
    return { problem: { kind: "failed", reason: `This conversation isn't all saved. ${r.reason ?? "RanknestAI didn't say why. Try again."}` } };
  });
  if (savedAt) done += 1;
  copy(id);
}

/** Saves a conversation as it is now, after any save already on its way. */
export function saveThread(id: string): Promise<void> {
  asked.set(id, (asked.get(id) ?? 0) + 1);
  const running = saving.get(id);
  if (running) return running;
  const run = (async () => {
    for (let turn = -1; turn !== asked.get(id); ) {
      turn = asked.get(id)!;
      await saveOnce(id);
    }
    saving.delete(id);
    asked.delete(id);
    threads.change(id, (t) => ({ ...t }));
  })();
  saving.set(id, run);
  return run;
}

/** The same messages as a new conversation, when this one was changed or deleted somewhere else. */
export function asNewThread(id: string): string | null {
  const t = threads.get(id);
  if (!t || t.replying || t.imaging || t.deleting) return null;
  const next = threads.put({ ...t, ...IDLE, typed: t.typed, mode: t.mode, id: newId(), savedAt: null, unsaved: true, changedAt: Date.now() });
  typedWords.remove(id);
  typedChange(next.id);
  copy(next.id);
  threads.remove(id);
  return next.id;
}

/**
 * Deletes a conversation. Returns why it couldn't be deleted, or null. Its reply is stopped, and a save
 * that's on its way finishes first, so neither can bring it back. If it can't be deleted, what its reply
 * had written is saved after all.
 */
export async function deleteThread(id: string): Promise<string | null> {
  const carryOn = await pause([id]);
  const reason = await remove(`/api/x/chats?id=${encodeURIComponent(id)}`);
  if (reason) carryOn();
  else {
    threads.remove(id);
    typedWords.remove(id);
  }
  return reason;
}

/**
 * Stops their replies, waits for saves on their way, and lets no more start. Returns how to carry on, for
 * when they weren't deleted after all.
 */
async function pause(ids: readonly string[]): Promise<() => void> {
  for (const id of ids) {
    change(id, () => ({ deleting: true }));
    stopReply(id);
  }
  await Promise.all(ids.map((id) => saving.get(id)));
  return () => {
    for (const id of ids) {
      change(id, () => ({ deleting: false }));
      copy(id);
      void saveThread(id);
    }
  };
}

/** The same for all of a profile's, before the profile is deleted. */
export const pauseThreads = (property: string): Promise<() => void> =>
  pause(threads.all().filter((t) => t.property === property).map((t) => t.id));

/** The profile was deleted, and its conversations with it. */
export function discardThreads(property: string): void {
  restoreTyped(property);
  for (const t of typedWords.all()) if (t.property === property) typedWords.remove(t.id);
  for (const x of threads.copies()) if (isCopy(x) && x.property === property) threads.clearCopy(x.id);
  for (const t of threads.all()) if (t.property === property) threads.remove(t.id);
}

/* ------------------------------------------------------------------ pictures */

/** The message a new picture is added as. A reply could say the same, so PostPicture decides what's shown. */
export const MADE_IMAGE = /^!\[generated image\]\((\S+)\)$/;

/**
 * The words a picture is made from: the latest reply that has any. A picture costs money, so this is never
 * another picture, a picture's address, or (in older conversations) a message that one couldn't be made.
 */
export function pictureWords(messages: readonly Msg[]): string | null {
  for (const m of [...messages].reverse()) {
    if (m.role !== "assistant" || m.content.startsWith("Could not generate an image:")) continue;
    const words = m.content.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim();
    if (words) return words.slice(0, 600);
  }
  return null;
}

/** As a paid picture's `place`, so it finds its conversation again (./paid). */
export const chatPlace = (id: string): string => `chat ${id}`;
export const chatFrom = (place: string | null): string | null => /^chat (\S+)$/.exec(place ?? "")?.[1] ?? null;

/**
 * Adds a picture that was made, and saves it. Its job is taken when it's saved, or this browser has a copy.
 * `again`: it may have been added before this page knew, so it's only added once.
 */
function addPicture(id: string, url: string, job: string | undefined, again = false): void {
  const t = threads.get(id);
  if (!t) return;
  const content = `![generated image](${url})`;
  const has = again && t.messages.some((m) => m.content === content);
  change(id, (now) => (has ? {} : { unsaved: true, messages: [...now.messages, { role: "assistant", content }] }));
  copy(id);
  void saveThread(id);
  if (job) {
    takeWhen(t.property, job, threads, () => {
      const now = threads.get(id);
      return !now || !now.unsaved || now.copied;
    });
  }
}

/** Makes a picture of its latest reply, adds it to that conversation and saves it. One at a time, and only when asked. */
export async function makePicture(id: string): Promise<void> {
  const t = threads.get(id);
  const text = t && pictureWords(t.messages);
  if (!t || !text || t.imaging || t.replying || t.deleting) return;
  change(id, () => ({ imaging: true, error: null }));
  const r = await send<WithPaid<{ url?: string }>>("POST", "/api/x/image", { property: t.property, text }, chatPlace(id));
  const url = r.ok ? r.data.url : undefined;
  const unsure = r.status === 0 ? " If it was made, it'll be here when RanknestAI answers." : "";
  if (r.ok) arrived(r.data.paid);
  change(id, () => (url ? { imaging: false } : { imaging: false, error: `Could not generate an image: ${r.reason ?? "the model returned no image."}${unsure}` }));
  if (url) {
    addPicture(id, url, r.ok ? r.data.paid?.id : undefined);
    await saving.get(id);
  }
}

/**
 * A picture that was still being made when its page was left. "gone" when its conversation isn't there any
 * more, and "later" when the app can't say.
 */
export async function landInChat(property: string, place: string | null, url: string, job: string): Promise<"added" | "gone" | "later"> {
  const id = chatFrom(place);
  if (!id) return "gone";
  if (!threads.get(id)) {
    const j = await read<{ chat?: ChatRow | null }>(`/api/x/chats?property=${encodeURIComponent(property)}&id=${encodeURIComponent(id)}`);
    if (!j || j.chat === undefined) return "later";
    if (!threads.get(id)) {
      if (!j.chat) return "gone";
      openThread(property, j.chat);
    }
  }
  const t = threads.get(id);
  if (!t || t.property !== property) return "gone";
  // Deleting it can still fail.
  if (t.deleting) return "later";
  addPicture(id, url, job, true);
  return "added";
}
