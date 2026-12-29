"use client";

/**
 * The X agent.
 *
 * Reuses the app's existing agentic chat endpoint rather than reimplementing tool-calling,
 * memory and streaming — the only additions are a standing brief assembled from this profile's
 * real numbers, and `kbProperty` so retrieval reads THIS profile's brain instead of whatever
 * Search Console site happened to resolve.
 *
 * That gives it the whole tool catalog for free: draft scoring, web search, page fetching, the
 * DataForSEO keyword and SERP tools, and X search and account reads where there's live X data.
 *
 * Everything about a conversation is kept outside this page, under its own id (./chatThreads): its
 * messages, its reply, the cards that reply waits on, and its saves. So opening another one, or starting
 * a new one, during a reply can't mix them up. There's one reply at a time, and a card only ever shows,
 * and can only be answered, in its own conversation.
 *
 * Each thread has ONE id from its first turn on: picked before anything is sent, passed to
 * /api/ai/chat as the conversation id and saved as the thread's own id. The Brain files the
 * agent's tool calls under the conversation id, so without a stable one every turn — the first
 * above all, which runs before the thread exists — would be orphaned from the thread it was in.
 *
 * Every step that costs credits (an X search, a DataForSEO lookup, an AI-written
 * piece) asks first. The request says `interactive: true`, so the stream brings each question as a
 * `confirm` event naming its run; the same card AI chat shows (components/aichat/ConfirmCard) sits
 * under the reply, and Approve / Skip goes to POST /api/ai/runs/<runId>/confirm. A tool that needs
 * the user to choose first (a template, colours, a brand) sends a `choice` event the same way:
 * the compact choice card (components/aichat/ChoiceCard) sits there, and Continue / Cancel goes to
 * POST /api/ai/runs/<runId>/choice. Stop still ends the request, which stops the run and declines
 * any question (and closes any card) still open.
 *
 * That stream lives in this page: reloading or leaving it while a card waits ends the reply. The
 * page asks first (beforeunload), and a note is left in this browser (INTERRUPTED_KEY), and the next
 * visit says what happened — and where the draft is when the card was approving one (a carousel's
 * slide script is saved, unpainted, before it is shown). A Stop while such a card waits says so too.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp, ChevronRight, ImageIcon, Info, MessageSquarePlus, PanelLeftClose, PanelLeftOpen, Save, Square, Trash2, Wrench, X, Zap,
} from "lucide-react";
import Link from "next/link";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { Markdown } from "@/components/ui/Markdown";
import { Mascot } from "@/components/ui/Mascot";
import { ChoiceCard } from "@/components/aichat/ChoiceCard";
import { ConfirmCard } from "@/components/aichat/ConfirmCard";
import { answerChoice, answerConfirm, RunApiError } from "@/components/aichat/runClient";
import { useCardScroll } from "@/components/aichat/cardScroll";
import { inAppPageHref } from "@/components/aichat/runState";
import { choiceWaitingLine, type RunChoice, type RunConfirm } from "@/lib/ai/agent/protocol";
import {
  asNewThread, beginReply, chatFrom, copyThreads, deleteThread, editReply, endReply, keepTyped, landInChat, MADE_IMAGE, makePicture, openThread, pictureWords,
  replyFailed, replyingIn, restoreTyped, typedFor, typedWords,
  replyStarted, restoreThreads, savesDone, saveThread, setThread, startThread, stopReplies, stopReply, threads, type Ask, type ChatRow, type ChoiceAsk, type Msg, type Thread,
} from "./chatThreads";
import { useKept } from "./kept";
import { PostPicture } from "./pictures";
import { pageOf, take, usePaid, type PaidView, type Result } from "./paid";
import { PaidWork } from "./PaidWork";
import { read, send as request } from "./send";
import { profileHref, XShell, XWaiting } from "./XShell";
import { Button, ConfirmDialog, FOCUS, IconButton, LINK, Notice, Spinner, timeAgo } from "./ui";
import { useDelete } from "./useDelete";
import { useXProfile } from "./useXProfile";

interface AgentContext {
  systemPrompt: string;
  stats: { indexedPosts: number; chunks: number; drafts: number; upcoming: number; population: string };
  /** It can search X and read accounts. */
  live?: boolean;
  promptIdeas: string[];
}

const NONE: readonly never[] = [];

/** What a conversation is called in the list: its first question, even one that couldn't be sent. */
const titleOf = (t: Thread): string => (t.messages.find((m) => m.role === "user")?.content ?? t.typed).slice(0, 70).replace(/\s+/g, " ") || "New conversation";

/** Why a reply couldn't start, in the app's own words if it gave any. */
function cantStart(said: unknown): string {
  const { message, error } = (said ?? {}) as { message?: unknown; error?: unknown };
  // An error is often only a code, such as "invalid_json".
  const why = [message, error].find((x): x is string => typeof x === "string" && /\s/.test(x.trim()));
  return why?.trim() ?? "The agent couldn't start.";
}

/** Nothing answered, so the reply never started. (The question goes back in its box, so nothing is in doubt.) */
const NO_REPLY = "RanknestAI didn't answer. Check that it's running, then try again.";

/** Why a reply ended before it said anything. */
class CantStart extends Error {}

/** Where a reply that was cut off was waiting: the card's question, and the draft it was approving, if any. */
interface Interrupted {
  handle: string;
  question: string;
  draft: { title: string; href: string } | null;
}

/** This browser's note of a reply cut off while a card waited (read once, on the next visit). */
const INTERRUPTED_KEY = "seofy.xmaster.interrupted";

/** The card a reply waits on, as the note keeps it. A draft only with an in-app page to open. */
function interruptedOf(handle: string, ask: Ask | undefined, pick: ChoiceAsk | undefined): Interrupted | null {
  if (pick) {
    const href = pick.choice.preview?.href;
    const draft = href && inAppPageHref(href) ? { title: pick.choice.preview?.title || pick.choice.title, href } : null;
    return { handle, question: pick.choice.title, draft };
  }
  return ask ? { handle, question: ask.confirm.title, draft: null } : null;
}

function readInterrupted(handle: string): Interrupted | null {
  try {
    const raw = localStorage.getItem(INTERRUPTED_KEY);
    if (!raw) return null;
    localStorage.removeItem(INTERRUPTED_KEY);
    const v = JSON.parse(raw) as Partial<Interrupted> | null;
    if (!v || v.handle !== handle || typeof v.question !== "string") return null;
    const d = v.draft;
    const draft = d && typeof d.title === "string" && typeof d.href === "string" && inAppPageHref(d.href) ? { title: d.title.slice(0, 200), href: d.href } : null;
    return { handle, question: v.question.slice(0, 200), draft };
  } catch {
    return null;
  }
}

/**
 * One reply's steps: their names on one line, and how each went when it's opened. It never says a
 * tool was "used": a skipped one wasn't, and one waiting at a card hasn't run.
 */
function Steps({ tools, state }: { tools: NonNullable<Msg["tools"]>; state: "working" | "waiting" | "done" }) {
  const [opened, setOpened] = useState<boolean | null>(null);
  // Open while the reply is being written, then closed, unless the user chose.
  const open = opened ?? state === "working";
  return (
    <div className="text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpened(!open)}
        className={`flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-md text-left text-ink2 hover:text-ink ${FOCUS}`}
      >
        {state === "working" ? <Spinner className="size-3.5 shrink-0" /> : <Wrench className="size-3.5 shrink-0" aria-hidden />}
        <span className="min-w-0 truncate">
          {state === "waiting"
            ? `Waiting for your answer: ${tools[tools.length - 1].name}`
            : `${state === "working" ? "Working: " : `${tools.length} ${tools.length === 1 ? "step" : "steps"}: `}${tools.map((t) => t.name).join(", ")}`}
        </span>
        <ChevronRight className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && (
        <ol aria-label="Steps" className="mt-1 ml-[22px] divide-y divide-line border-y border-line">
          {tools.map((t) => (
            <li key={t.id || t.name} className="flex flex-wrap gap-x-2 py-1.5 leading-[18px]">
              <span className="font-medium text-ink">{t.name}</span>
              <span className="min-w-0 text-ink2 [overflow-wrap:anywhere]">{t.headline}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** What a conversation is doing, for the list. Null when nothing needs saying. */
function stateOf(t: Thread | null): string | null {
  if (!t) return null;
  if (t.asks.length || t.picks.length) return "waiting for your answer";
  if (t.replying) return "replying…";
  if (t.imaging) return "making a picture…";
  if (!t.messages.length) return "not sent";
  return t.problem ? "not saved" : null;
}

export function ChatPage({ handle }: { handle: string }) {
  const narrow = useNarrow();
  // Null until the user chooses: open beside the chat, closed where it would cover it.
  const [listChoice, setListChoice] = useState<boolean | null>(null);
  const showList = useRef<HTMLButtonElement>(null);
  const hideList = useRef<HTMLButtonElement>(null);
  const { profile, owner, property, loading } = useXProfile(handle);
  const [ctx, setCtx] = useState<AgentContext | null>(null);
  useKept(threads);
  // Null is a new conversation, before its first message.
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = threads.get(openId);
  const thread = opened?.property === property ? opened : null;
  const messages: readonly Msg[] = thread?.messages ?? NONE;
  const streaming = thread?.replying ?? false;
  /** Only this conversation's: another one's cards must never show here. */
  const asks: readonly Ask[] = thread?.asks ?? NONE;
  const picks: readonly ChoiceAsk[] = thread?.picks ?? NONE;
  /** The conversation being replied to, whether or not it's the one on screen. */
  const live = replyingIn(property);
  const elsewhere = live && live.id !== thread?.id ? live : null;
  // Each conversation has its own text box. A new conversation's is kept under its profile.
  useKept(typedWords);
  const newText = typedFor(property);
  const setNewText = useCallback((text: string) => keepTyped(property, property, text), [property]);
  const input = thread ? thread.typed : newText;
  const setInput = (text: string) => (thread ? setThread(thread.id, () => ({ typed: text })) : setNewText(text));
  /** Pictures that were paid for, whose conversation isn't there any more. */
  const [homeless, setHomeless] = useState<{ id: string; property: string }[]>([]);
  const bottom = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<{ property: string; at: number; chats: ChatRow[] } | null>(null);
  const listed = list?.property === property ? list : null;
  const scrollBox = useRef<HTMLDivElement>(null);
  /** A new waiting card is brought into view from its top, and a tall one holds the scroll while it waits. */
  const cards = useCardScroll();
  /** A reply cut off while a card waited (a reload, leaving the page, Stop): said once, with the draft's link. */
  const [interruptedIn, setInterrupted] = useState<(Interrupted & { how: "reload" | "stop"; chat?: string }) | null>(null);
  // Only in its own conversation, or anywhere once that's gone or isn't known.
  const interrupted = interruptedIn && (!interruptedIn.chat || interruptedIn.chat === thread?.id || !threads.get(interruptedIn.chat)) ? interruptedIn : null;
  /** This page left the note: only then is it this page's to drop (the last visit's is read first). */
  const noted = useRef(false);

  /** Approve or Skip one card. The run says `confirmed` once it has the answer; that clears it. */
  const answer = useCallback(async (chat: string, ask: Ask, approve: boolean) => {
    const id = ask.confirm.id;
    // Once answered, or once its reply has ended, a card does nothing.
    if (!threads.get(chat)?.asks.some((a) => a.confirm.id === id && !a.busy)) return;
    const setAsks = (next: (all: readonly Ask[]) => readonly Ask[]) => setThread(chat, (t) => ({ asks: next(t.asks) }));
    setAsks((all) => all.map((a) => (a.confirm.id === id ? { ...a, busy: true, error: null } : a)));
    try {
      await answerConfirm(ask.runId, { confirmId: id, approve });
    } catch (err) {
      // 409: already answered, timed out or the reply ended — the card has nothing left to do.
      if (err instanceof RunApiError && (err.status === 409 || err.status === 404)) {
        setAsks((all) => all.filter((a) => a.confirm.id !== id));
        return;
      }
      const message = err instanceof RunApiError ? err.message : "Your answer didn't reach the agent. Try again.";
      setAsks((all) => all.map((a) => (a.confirm.id === id ? { ...a, busy: false, error: message } : a)));
    }
  }, []);

  /** Continue (values) or Cancel (null) on one choice card. The run's `chosen` clears it. */
  const choose = useCallback(async (chat: string, pick: ChoiceAsk, values: Record<string, string> | null) => {
    const id = pick.choice.id;
    if (!threads.get(chat)?.picks.some((p) => p.choice.id === id && !p.busy)) return;
    const setPicks = (next: (all: readonly ChoiceAsk[]) => readonly ChoiceAsk[]) => setThread(chat, (t) => ({ picks: next(t.picks) }));
    setPicks((all) => all.map((p) => (p.choice.id === id ? { ...p, busy: true, error: null } : p)));
    try {
      await answerChoice(pick.runId, values ? { choiceId: id, values } : { choiceId: id, values: {}, cancel: true });
    } catch (err) {
      // 409: already answered, timed out or the reply ended — the card has nothing left to do.
      if (err instanceof RunApiError && (err.status === 409 || err.status === 404)) {
        setPicks((all) => all.filter((p) => p.choice.id !== id));
        return;
      }
      const message = err instanceof RunApiError ? err.message : "Your choice didn't reach the agent. Try again.";
      setPicks((all) => all.map((p) => (p.choice.id === id ? { ...p, busy: false, error: message } : p)));
    }
  }, []);

  const loads = useRef(0);
  const loadChats = useCallback(async () => {
    const turn = ++loads.current;
    const at = Date.now();
    const j = await read<{ chats?: ChatRow[] }>(`/api/x/chats?property=${encodeURIComponent(property)}`);
    // If it can't be read, what's listed stays. An answer for another profile, or an older one, is no use.
    if (j && turn === loads.current) setList({ property, at, chats: j.chats ?? [] });
  }, [property]);

  // Also after each save, even one that a page we've since left asked for.
  const saves = savesDone();
  useEffect(() => { void loadChats(); }, [loadChats, saves]);

  // What a reload or a closed window cut off is saved now, and what's unsaved is copied as this page goes.
  useEffect(() => {
    restoreTyped(property);
    void restoreThreads(property);
    window.addEventListener("pagehide", copyThreads);
    return () => window.removeEventListener("pagehide", copyThreads);
  }, [property]);

  /** Open a thread from history. */
  const openChat = useCallback((c: ChatRow) => setOpenId(openThread(property, c)), [property]);

  /** The history: what's saved, and before it, what isn't in that list yet. */
  const chats = useMemo(() => listed?.chats ?? [], [listed]);
  const pending = threads
    .all()
    // A message that couldn't be sent is found again here, once another conversation is opened.
    .filter((t) => t.property === property && (t.messages.length > 0 || (t.typed.trim() && t.id !== thread?.id)) && !chats.some((c) => c.id === t.id))
    .filter((t) => !t.messages.length || t.replying || t.unsaved || t.imaging || t.deleting || t.changedAt > (listed?.at ?? 0))
    .sort((a, b) => b.changedAt - a.changedAt);

  /* What was asked for before this page was left. A picture goes in its own conversation. */
  const land = async (job: PaidView, r: Result): Promise<boolean> => {
    if (job.kind !== "picture") {
      void loadChats();
      void take(property, job.id);
      return true;
    }
    const went = await landInChat(property, job.place, String(r.url ?? ""), job.id);
    // It's in Media as well. The app keeps it until the user has seen this.
    if (went === "gone") setHomeless((all) => (all.some((x) => x.id === job.id) ? all : [...all, { id: job.id, property }]));
    return went !== "later";
  };
  const paid = usePaid(property, (job) => pageOf(job) === "chat", land);
  const makingHere = paid.jobs.some((job) => job.state === "running" && job.kind === "picture" && chatFrom(job.place) === thread?.id);
  const lost = homeless.filter((x) => x.property === property);

  // A Brain node links to its thread as ?chat=<id>: open it once the history has loaded.
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || !chats.length) return;
    linked.current = true;
    const wanted = new URLSearchParams(window.location.search).get("chat");
    const c = wanted ? chats.find((x) => x.id === wanted) : null;
    if (c) openChat(c);
  }, [chats, openChat]);

  useEffect(() => {
    let current = true;
    // Nothing can be sent until this profile's own has loaded.
    setCtx(null);
    void read<AgentContext>(`/api/x/agent-context?property=${encodeURIComponent(property)}`).then((j) => {
      if (j && current) setCtx(j);
    });
    return () => {
      current = false;
    };
  }, [property]);

  // A spend card is news too: it must not wait below the fold for an answer. A new card shows from
  // its top (a tall one holds the scroll while it waits: ../aichat/cardScroll); everything else
  // follows the end. Asked for less motion, the page jumps there instead of gliding (read each
  // time, so a change applies at once).
  useEffect(() => {
    const held = cards.settle(scrollBox.current);
    // A new card: the chat itself into view too, as the end was (the page scrolls around it).
    if (held === "new") scrollBox.current?.scrollIntoView({ block: "nearest" });
    if (held) return;
    const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    bottom.current?.scrollIntoView({ behavior: still ? "auto" : "smooth" });
  }, [messages, streaming, asks.length, picks.length, cards]);

  const liveAsk = live?.asks[0];
  const livePick = live?.picks[0];
  // The reply's stream is this page's: while a card waits, the note for the next visit is kept (and
  // dropped once it is answered), and a browser asks before the page goes.
  useEffect(() => {
    const now = interruptedOf(handle, liveAsk, livePick);
    try {
      if (now) localStorage.setItem(INTERRUPTED_KEY, JSON.stringify(now));
      else if (noted.current) localStorage.removeItem(INTERRUPTED_KEY);
      noted.current = !!now;
    } catch {
      /* a note for later, never in the way */
    }
    if (!now) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [handle, liveAsk, livePick]);

  // The last visit's reply was cut off while a card waited: said once.
  useEffect(() => {
    const was = readInterrupted(handle);
    if (was) setInterrupted({ ...was, how: "reload" });
  }, [handle]);

  // Leaving the page is Stop, as a reload is (the route stops a run whose request goes away): a
  // reply left streaming on no screen kept its question waiting for nobody. What it had written is saved,
  // in its own conversation, by the code below that started it.
  useEffect(() => () => stopReplies(property), [property]);

  const send = useCallback(
    async (text: string) => {
      const words = text.trim();
      if (!words || !ctx || replyingIn(property)) return;
      const conversationId = thread?.id ?? startThread(property, newText);
      const reply = beginReply(conversationId, words);
      if (!reply) return;
      // From here on, everything goes to this conversation by its id, whatever is on screen.
      const { controller, messages: next, at } = reply;
      setOpenId(conversationId);
      if (!thread) setNewText("");
      setInterrupted(null);

      // Triage first: a conversational question should not fire a paid X search before it is
      // answered. Defaults to tools when unsure, because missing data is worse than extra work.
      let noTools = false;
      let mode: Thread["mode"] = null;
      try {
        const t = await fetch("/api/x/triage", {
          method: "POST", headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ text }),
        }).then((r) => r.json());
        noTools = t?.mode === "simple";
        mode = t?.mode ?? null;
      } catch { /* triage is an optimisation, never a gate */ }

      // Until something is said or asked, the message hasn't been sent, so it can go back in its box.
      let started = false;
      const start = () => {
        if (started) return;
        started = true;
        replyStarted(conversationId, mode);
      };
      /** A tool has run since the last words, so what comes next is a new paragraph. */
      let broke = false;
      /** Whether the app answered at all. */
      let asked = false;
      /** Why it hasn't said anything, or what went wrong once it had. */
      let failure: string | null = null;
      try {
        // Stopped or deleted before anything that costs money had started: it mustn't start now.
        controller.signal.throwIfAborted();
        const res = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            messages: next.map((m) => ({ role: m.role, content: m.content })),
            systemPrompt: ctx.systemPrompt,
            // Retrieval reads THIS profile's brain, not a Search Console site.
            kbProperty: property,
            // The same id every turn, so the Brain links this turn's tool calls to the thread.
            conversationId,
            useKb: true,
            useMemory: true,
            agent: !noTools,
            noTools,
            // This page shows the spend cards: a paid step waits for Approve / Skip here.
            interactive: true,
          }),
        });

        asked = true;
        // A reply is never JSON or a web page: those say why there isn't one, or come from something else.
        if (!res.ok || !res.body || /\b(?:json|html)\b/.test(res.headers.get("content-type") ?? "")) {
          throw new CantStart(cantStart(await res.json().catch(() => null)));
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        // The endpoint speaks Server-Sent Events: one JSON object per `data:` line.
        for (;;) {
          const { done, value } = await reader.read();
          // Nothing that arrives after Stop is used.
          if (done || controller.signal.aborted) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            let evt: Record<string, unknown>;
            try { evt = JSON.parse(payload); } catch { continue; }

            // Event names come from ChatStreamEvent in lib/ai/chat.ts — content carries
            // `delta`, and tools are tool_call_start / tool_result / tool_error.
            if (evt.type === "content") {
              const chunk = String(evt.delta ?? "");
              if (!chunk) continue;
              start();
              const apart = broke;
              broke = false;
              editReply(conversationId, at, (m) => ({ ...m, content: apart && m.content ? `${m.content.trimEnd()}\n\n${chunk.trimStart()}` : m.content + chunk }));
            } else if (evt.type === "tool_call_start") {
              const id = String(evt.id ?? "");
              const name = String(evt.label ?? evt.name ?? "");
              if (!name) continue;
              start();
              broke = true;
              editReply(conversationId, at, (m) => ({ ...m, tools: [...(m.tools ?? []), { id, name, headline: "running…" }] }));
            } else if (evt.type === "tool_result" || evt.type === "tool_error") {
              const id = String(evt.id ?? "");
              const headline =
                evt.type === "tool_error"
                  ? String(evt.message ?? "failed")
                  : String((evt.summary as { headline?: string } | undefined)?.headline ?? "done");
              editReply(conversationId, at, (m) => ({ ...m, tools: (m.tools ?? []).map((t) => (t.id === id ? { ...t, headline } : t)) }));
            } else if (evt.type === "confirm") {
              const runId = String(evt.runId ?? "");
              const confirm = evt.confirm as RunConfirm | undefined;
              if (!runId || !confirm?.id) continue;
              start();
              setThread(conversationId, ({ asks: all }) => ({ asks: all.some((a) => a.confirm.id === confirm.id) ? all : [...all, { runId, confirm, busy: false, error: null }] }));
            } else if (evt.type === "confirmed") {
              const id = String(evt.confirmId ?? "");
              setThread(conversationId, ({ asks: all }) => ({ asks: all.filter((a) => a.confirm.id !== id) }));
            } else if (evt.type === "choice") {
              const runId = String(evt.runId ?? "");
              const choice = evt.choice as RunChoice | undefined;
              if (!runId || !choice?.id || !Array.isArray(choice.fields)) continue;
              start();
              setThread(conversationId, ({ picks: all }) => ({ picks: all.some((p) => p.choice.id === choice.id) ? all : [...all, { runId, choice, busy: false, error: null }] }));
            } else if (evt.type === "chosen") {
              const id = String(evt.choiceId ?? "");
              setThread(conversationId, ({ picks: all }) => ({ picks: all.filter((p) => p.choice.id !== id) }));
            } else if (evt.type === "error") {
              failure = typeof evt.message === "string" && evt.message.trim() ? evt.message : started ? "Something went wrong." : cantStart(null);
              if (started) setThread(conversationId, () => ({ error: failure }));
            }
          }
        }
      } catch (err) {
        const { name, message } = err as Error;
        if (name !== "AbortError") {
          // What the browser says about a failed request ("Failed to fetch") means nothing to a user.
          failure ??= started || err instanceof CantStart ? message.slice(0, 300) : asked ? cantStart(null) : NO_REPLY;
          if (started) setThread(conversationId, () => ({ error: failure }));
        }
      }
      if (!started && !controller.signal.aborted) {
        replyFailed(conversationId, at, `${failure ?? cantStart(null)} Your message is back in the box, so you can send it again.`);
      } else {
        // Stopped while a card approving a saved draft waited: the draft is kept, so say where.
        const ended = threads.get(conversationId);
        const cut = interruptedOf(handle, ended?.asks[0], ended?.picks[0]);
        if (controller.signal.aborted && cut?.draft) setInterrupted({ ...cut, how: "stop", chat: conversationId });
        // The run is over (or stopped): an open question went with it, declined, and an open
        // choice card with nothing chosen.
        endReply(conversationId, at);
        // This conversation, under its own id, however the reply ended and whatever is on screen now.
        void saveThread(conversationId);
      }
    },
    [thread, newText, setNewText, ctx, property, handle],
  );

  const deletion = useDelete<{ id: string; indexed: boolean }>(async ({ id }) => {
    const reason = await deleteThread(id);
    if (reason) return reason;
    setOpenId((now) => (now === id ? null : now));
    setList((now) => now && { ...now, chats: now.chats.filter((c) => c.id !== id) });
    void loadChats();
    return null;
  });

  // The reply being written, and the one a spend card is holding: until it has text, its empty
  // bubble gives way to the card, so "…" does not sit under a question.
  const liveAt = thread?.replyAt ?? -1;
  const waitingAt = asks.length || picks.length ? liveAt : -1;

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  const listOpen = listChoice ?? !narrow;
  const listOver = listOpen && narrow;
  // The button just pressed goes away, so the focus moves to the one that undoes it.
  const toggleList = (open: boolean) => {
    setListChoice(open);
    requestAnimationFrame(() => (open ? hideList : showList).current?.focus());
  };
  const show = (id: string | null) => {
    setOpenId(id);
    if (listOver) toggleList(false);
  };
  const newChat = () => show(null);
  const current = chats.find((c) => c.id === thread?.id);
  const words = pictureWords(messages);

  async function indexChat(id: string) {
    setThread(id, () => ({ error: null }));
    // It's read from what's saved. If that can't be saved, its own notice says why.
    await saveThread(id);
    if (threads.get(id)?.unsaved) return;
    const r = await request<{ indexed?: number; message?: string }>("PATCH", "/api/x/chats", { property, id });
    setThread(id, () => ({ error: r.ok ? (r.data.indexed ? null : (r.data.message ?? "Could not index this conversation.")) : r.reason }));
    await loadChats();
  }

  function saveAsNew(id: string) {
    const next = asNewThread(id);
    if (!next) return;
    setOpenId(next);
    void saveThread(next);
  }

  return (
    <>
      <XShell
        profile={profile}
        owner={owner}
        flush
        title="Agent"
        subtitle={`Knows your account, your index and what the study measured. Can ${ctx?.live ? "search X, " : ""}read pages and score drafts.`}
        actions={
          ctx && (
            <>
              <span className="rn-tag tabular-nums">{ctx.stats.chunks.toLocaleString()} chunks</span>
              <span className="rn-tag tabular-nums">{ctx.stats.indexedPosts} posts</span>
              <span className="rn-tag">{ctx.stats.population}</span>
            </>
          )
        }
      >
        <div className="relative flex min-h-0 flex-1 border-t border-line text-xs">
          {listOver && (
            <button type="button" tabIndex={-1} aria-label="Close history" onClick={() => toggleList(false)} className="absolute inset-0 z-20 cursor-default bg-bg/60" />
          )}
          {listOpen && (
            <aside
              aria-label="History"
              onKeyDown={(e) => {
                if (e.key === "Escape" && listOver) toggleList(false);
              }}
              className={`flex min-h-0 w-[248px] shrink-0 flex-col border-r border-line bg-sunk ${listOver ? "absolute inset-y-0 left-0 z-30 shadow-(--shadow)" : ""}`}
            >
              <div className="flex h-12 shrink-0 items-center gap-0.5 pr-2 pl-[18px]">
                <h3 className="flex-1 font-semibold">History</h3>
                <IconButton label="Start a new conversation" onClick={newChat}>
                  <MessageSquarePlus aria-hidden />
                </IconButton>
                <IconButton ref={hideList} label="Hide history" onClick={() => toggleList(false)}>
                  <PanelLeftClose aria-hidden />
                </IconButton>
              </div>
              <nav aria-label="Saved conversations" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
                {chats.length + pending.length === 0 ? (
                  <p className="px-2.5 py-2 text-ink3">Nothing yet.</p>
                ) : (
                  <ul className="flex flex-col gap-0.5">
                    {pending.map((t) => (
                      <li key={t.id} className="group relative">
                        <button
                          type="button"
                          aria-current={thread?.id === t.id ? "true" : undefined}
                          title={titleOf(t)}
                          onClick={() => show(t.id)}
                          className={`flex w-full cursor-pointer flex-col rounded-lg py-2 pr-10 pl-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${thread?.id === t.id ? "bg-line font-medium text-ink" : "text-ink2 hover:bg-raise hover:text-ink"}`}
                        >
                          <span className="max-w-full truncate text-[13px] leading-[19px]">{titleOf(t)}</span>
                          <span className="text-[11px] font-normal text-ink3">{stateOf(t) ?? "just now"}</span>
                        </button>
                        <IconButton
                          label={`Delete conversation ${titleOf(t)}`}
                          title="Delete conversation"
                          onClick={() => deletion.ask({ id: t.id, indexed: false })}
                          className="absolute top-2 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                        >
                          <Trash2 aria-hidden />
                        </IconButton>
                      </li>
                    ))}
                    {chats.map((c) => (
                      <li key={c.id} className="group relative">
                        <button
                          type="button"
                          aria-current={thread?.id === c.id ? "true" : undefined}
                          title={c.title ?? "Untitled"}
                          onClick={() => {
                            openChat(c);
                            if (listOver) toggleList(false);
                          }}
                          className={`flex w-full cursor-pointer flex-col rounded-lg py-2 pr-10 pl-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${thread?.id === c.id ? "bg-line font-medium text-ink" : "text-ink2 hover:bg-raise hover:text-ink"}`}
                        >
                          <span className="max-w-full truncate text-[13px] leading-[19px]">
                            <span className="text-ink3">#{c.seq}</span> {c.title ?? "Untitled"}
                          </span>
                          <span className="text-[11px] font-normal text-ink3">
                            {stateOf(threads.get(c.id)) ?? `${timeAgo(c.updatedAt)}${c.indexedAt ? " · indexed" : ""}`}
                          </span>
                        </button>
                        <IconButton
                          label={`Delete conversation #${c.seq}`}
                          title="Delete conversation"
                          onClick={() => deletion.ask({ id: c.id, indexed: !!c.indexedAt })}
                          className="absolute top-2 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                        >
                          <Trash2 aria-hidden />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                )}
              </nav>
            </aside>
          )}

          {/* Covered by the history, so the keyboard can't reach it either. */}
          <section aria-label="Agent chat" inert={listOver} className="flex min-w-0 flex-1 flex-col bg-panel">
            {(!listOpen || narrow) && (
              <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line pr-4 pl-2">
                <IconButton ref={showList} label="Show history" onClick={() => toggleList(true)}>
                  <PanelLeftOpen aria-hidden />
                </IconButton>
                <h3 className="min-w-0 flex-1 truncate font-semibold">{current?.title ?? (messages.length ? "This conversation" : "New conversation")}</h3>
                <IconButton label="Start a new conversation" onClick={newChat}>
                  <MessageSquarePlus aria-hidden />
                </IconButton>
              </div>
            )}

            <div
              ref={scrollBox}
              role="region"
              aria-label="Conversation"
              tabIndex={0}
              onScroll={(e) => {
                const el = e.currentTarget;
                cards.scrolled(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
              }}
              // --chat-pad-b / scroll-pb: a waiting card's sticky buttons (../aichat/ChoiceCard).
              className="min-h-0 flex-1 scroll-pb-20 overflow-y-auto overscroll-contain px-5 pt-6 pb-4 [--chat-pad-b:1rem] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
            >
              <div className="mx-auto flex min-h-full max-w-[744px] flex-col gap-5">
                {messages.length === 0 && (
                  <div className="mt-auto flex flex-col gap-2 pb-1">
                    <span aria-hidden className="mb-1 flex">
                      <Mascot size={28} />
                    </span>
                    <h2 className="text-xl leading-7 font-semibold">Ask about what to post</h2>
                    <p className="text-[13px] leading-5 text-ink2">
                      It reads your index before answering, and scores anything it drafts.
                    </p>
                    <ul aria-label="Questions to start with" className="mt-2 flex flex-wrap gap-1.5">
                      {(ctx?.promptIdeas ?? []).map((p) => (
                        <li key={p}>
                          <button
                            type="button"
                            onClick={() => void send(p)}
                            disabled={!ctx || !!elsewhere}
                            className="rn-chip h-auto min-h-8 py-1.5 text-left whitespace-normal"
                          >
                            {p}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {messages.map((m, i) =>
                  m.role === "user" ? (
                    <div key={i} className="flex justify-end">
                      <span className="sr-only">You:</span>
                      <p className="max-w-[max(70%,260px)] rounded-[18px_18px_6px_18px] bg-raise px-4 py-2.5 text-[14px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {m.content}
                      </p>
                    </div>
                  ) : (
                    <article key={i} aria-label="The agent's reply" className="flex min-w-0 flex-col gap-3">
                      {!!m.tools?.length && <Steps tools={m.tools} state={i === waitingAt ? "waiting" : i === liveAt ? "working" : "done"} />}
                      {i === waitingAt &&
                        asks.map((a) => (
                          <ConfirmCard
                            key={a.confirm.id}
                            confirm={a.confirm}
                            busy={a.busy}
                            error={a.error}
                            onAnswer={(approve) => void answer(thread!.id, a, approve)}
                          />
                        ))}
                      {i === waitingAt &&
                        picks.map((p) => (
                          <ChoiceCard
                            key={p.choice.id}
                            choice={p.choice}
                            compact
                            busy={p.busy}
                            error={p.error}
                            onSubmit={(values) => void choose(thread!.id, p, values)}
                            onCancel={() => void choose(thread!.id, p, null)}
                          />
                        ))}
                      {!(i === waitingAt && !m.content) &&
                        (m.content ? (
                          // Rendered, not raw: the model answers in markdown and the old version
                          // showed literal ## and ** to the user. Pictures only from the app itself,
                          // as in AI chat: the answer read the user's KB and Brain, and an outside
                          // image URL the model wrote could carry what it read away.
                          <div className="min-w-0 text-[14px] leading-6">
                            {MADE_IMAGE.test(m.content) ? (
                              // "Image from this": large enough to judge. Markdown's own pictures are small.
                              <PostPicture
                                url={MADE_IMAGE.exec(m.content)?.[1]}
                                alt="Generated image"
                                className="block h-auto w-full max-w-80 rounded-lg border border-line"
                                // It grows once it loads, after the chat has gone to its end.
                                onLoad={(e) => {
                                  if (i === messages.length - 1 && !cards.holding) e.currentTarget.scrollIntoView({ block: "nearest" });
                                }}
                              />
                            ) : (
                              <Markdown text={m.content} images="local" />
                            )}
                          </div>
                        ) : i === liveAt ? (
                          <p role="status" className="flex items-center gap-2 text-ink2">
                            <Mascot size={20} state="thinking" /> Working…
                          </p>
                        ) : null)}
                    </article>
                  ),
                )}
                {/* Said once when a question appears, so a screen reader hears that the reply waits. */}
                <span className="sr-only" aria-live="polite">
                  {asks.length
                    ? `Waiting for your answer: ${asks[0].confirm.title}`
                    : picks.length
                      ? choiceWaitingLine(picks[0].choice)
                      : ""}
                </span>

                {thread?.error && <Notice tone="bad">{thread.error}</Notice>}
                {thread?.unsaved && !thread.copied && !thread.replying && (
                  <Notice tone="bad">{"What's new here can't be kept in this browser. Wait until it's saved before you close or reload this page."}</Notice>
                )}
                {thread?.problem && !thread.replying && (
                  <div className="flex flex-col items-start gap-2 text-xs">
                    <div className="w-full">
                      <Notice tone="bad">{thread.problem.reason}</Notice>
                    </div>
                    {thread.problem.kind === "failed" ? (
                      <Button size="sm" onClick={() => void saveThread(thread.id)}>Save it again</Button>
                    ) : (
                      <Button size="sm" onClick={() => saveAsNew(thread.id)} disabled={thread.imaging}>Save it as a new conversation</Button>
                    )}
                  </div>
                )}
                <div ref={bottom} />
              </div>
            </div>

            <div className="shrink-0 px-5 pt-1 pb-3">
              <div className="mx-auto max-w-[744px]">
                <div className="flex flex-col gap-2 not-empty:mb-2">
                  <PaidWork work={paid} />
                  {lost.length > 0 && (
                    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise px-3 py-2 leading-[18px]">
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        {lost.length === 1 ? "A picture is ready, but its conversation" : `${lost.length} pictures are ready, but their conversations`} can&apos;t be found any more.{" "}
                        <Link href={profileHref(handle, "media")} className={LINK}>Find {lost.length === 1 ? "it" : "them"} in Media</Link>
                      </span>
                      <IconButton
                        label="Dismiss"
                        onClick={() => {
                          setHomeless((all) => all.filter((x) => x.property !== property));
                          for (const x of lost) void take(property, x.id);
                        }}
                        className="-my-1 -mr-1.5"
                      >
                        <X aria-hidden />
                      </IconButton>
                    </div>
                  )}
                </div>
                {interrupted && (
                  <div
                    role="status"
                    className="mb-2 flex items-start gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 leading-[18px]"
                  >
                    <Info className="mt-0.5 size-3.5 shrink-0 text-ink2" aria-hidden />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {interrupted.how === "stop"
                        ? "Stopped."
                        : interrupted.draft
                          ? "The last reply ended when this page was left or reloaded, while it waited for your approval."
                          : `The last reply ended when this page was left or reloaded, while it waited for your answer to “${interrupted.question}”. Nothing after that question ran: ask again to pick it up.`}
                      {interrupted.draft && (
                        <>
                          {" "}“{interrupted.draft.title}” is saved as a draft, not finished.{" "}
                          <Link href={interrupted.draft.href} className={LINK}>
                            Open it
                          </Link>
                        </>
                      )}
                    </span>
                    <IconButton label="Dismiss" onClick={() => setInterrupted(null)} className="-my-1 -mr-1.5">
                      <X aria-hidden />
                    </IconButton>
                  </div>
                )}

                {elsewhere && (
                  <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise px-3 py-2 leading-[18px]">
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {elsewhere.asks.length || elsewhere.picks.length ? "The agent is waiting for your answer in" : "The agent is replying in"} “{titleOf(elsewhere)}”.
                      You can send a message here once that reply ends.
                    </span>
                    <Button size="sm" onClick={() => show(elsewhere.id)}>Open it</Button>
                  </div>
                )}

                <div className="flex flex-col rounded-[18px] border border-line2 bg-panel pt-3 focus-within:border-acc">
                  <textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send(input);
                      }
                    }}
                    rows={1}
                    aria-label="Message the agent"
                    placeholder={ctx ? "Ask what to post, or paste a draft to score…" : "Loading account context…"}
                    disabled={!ctx}
                    className="field-sizing-content max-h-40 min-h-6 w-full resize-none bg-transparent px-4 text-[14px] leading-6 text-ink placeholder:text-ink3 placeholder:opacity-100 focus:outline-none disabled:cursor-not-allowed"
                  />
                  <div className="flex items-center gap-1 p-2">
                    {messages.length > 0 && (
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <Button
                          variant="quiet"
                          className="px-2"
                          onClick={() => void makePicture(thread!.id).finally(paid.check)}
                          disabled={!words || thread!.imaging || makingHere || streaming}
                        >
                          {thread!.imaging || makingHere ? <Spinner /> : <ImageIcon aria-hidden />}
                          Image from this
                        </Button>
                        <Button
                          variant="quiet"
                          className="px-2"
                          disabled={!thread?.savedAt || streaming}
                          onClick={() => void indexChat(thread!.id)}
                          title="Add what you asked to your brain"
                        >
                          <Save aria-hidden /> Index this chat
                        </Button>
                      </div>
                    )}
                    <div className="ml-auto flex shrink-0 items-center gap-2.5">
                      {thread?.mode && messages.length > 0 && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-ink2">
                          <Zap className="size-3" aria-hidden />
                          {thread.mode === "simple" ? "answered directly" : "used tools"}
                        </span>
                      )}
                      {streaming ? (
                        <Button onClick={() => stopReply(thread!.id)}>
                          <Square aria-hidden /> Stop
                        </Button>
                      ) : (
                        <Button variant="primary" aria-label="Send" title="Send" className="rn-btn-icon" onClick={() => void send(input)} disabled={!input.trim() || !ctx || !!elsewhere}>
                          <ArrowUp aria-hidden />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
                <p className="mt-1.5 text-center text-[11px] leading-4 text-ink2">
                  Remembers across conversations and reads your index before answering. Simple
                  questions skip the tools.
                </p>
              </div>
            </div>
          </section>
        </div>
      </XShell>

      {deletion.item && (
        <ConfirmDialog
          title="Delete this conversation?"
          detail={
            (deletion.item.indexed
              ? "It was indexed, so what you asked stays in your brain. Only the transcript goes."
              : "The transcript is removed. Nothing was indexed from it.") + (threads.get(deletion.item.id)?.replying ? " The reply being written is stopped." : "")
          }
          confirmLabel="Delete conversation"
          busy={deletion.busy}
          onCancel={deletion.cancel}
          onConfirm={() => void deletion.confirm()}
        >
          {deletion.problem && <Notice tone="bad">{deletion.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}
