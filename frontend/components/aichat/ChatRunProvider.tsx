"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { RunEvent, RunSummary } from "@/lib/ai/agent/protocol";
import { followCarouselChange } from "@/components/carousels/live";
import { followFlowChange } from "@/components/flow/live";
import { followPlannerChange } from "@/components/planner/live";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/ai/chat";
import {
  activeRuns,
  answerChoice,
  answerConfirm,
  cancelRun,
  fetchConversation,
  followRun,
  startRun,
  RunApiError,
  type StartRunRequest,
} from "./runClient";
import {
  EMPTY_VIEW,
  isWorking,
  mergeViews,
  needsAnswerOf,
  reduceRun,
  viewFromMessage,
  withAnswers,
  withChoices,
  type RunView,
} from "./runState";
import type { ChatMessage, Conversation, Reference, SendHow, SendOptions } from "./types";
import { pageContextSummary } from "@/lib/ai/attachments/pageContext";

/**
 * The one AI chat conversation this window is looking at, and the server-side run working on it.
 *
 * Mounted once in app/(app)/layout.tsx, so it outlives page changes: the AI chat page, the Dock's
 * mini chat and the dashboard's hand-off (/ai/chat?q=) all read and drive the same state — two
 * surfaces never show two versions of one reply.
 *
 * The server is the only writer of the conversation: a turn starts with
 * POST /api/ai/runs, the server saves the question and an assistant stub at once and keeps saving
 * as it goes. Nothing here saves. The reply on screen is drawn from the run's events while they
 * are being followed (runState.reduceRun) laid over the saved message, which takes over once the
 * run ends and the conversation is read back.
 *
 * On load it asks GET /api/ai/runs?active=1 and reattaches to the newest run still working, unless
 * the user already did something (opened a chat, sent a hand-off) — their action wins.
 *
 * A send that is refused (a reply still working, the chat still opening, a question or a choice
 * card waiting for the user) says why in `notice` and returns false, so the composer keeps what
 * was typed. New chat and opening another chat are refused the same way while a question waits;
 * that refusal goes away by itself once nothing waits any more (answered, timed out, stopped).
 *
 * Leaving a run that is still working (New chat, another chat, a hand-off) is allowed, so its
 * question can come later, on no screen. While a run this window does not follow is still going,
 * the provider asks GET /api/ai/runs?active=1 every few seconds; one that waits for the user
 * (`needsAnswer`) is `waitingElsewhere` — the Dock's badge lights and both chat surfaces offer to
 * open it.
 */

const uid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `id_${Math.random().toString(36).slice(2)}`;

interface ConversationState {
  id: string | null;
  title: string | null;
  /** The property label the server pinned the conversation to; null until it is saved, or for General. */
  property: string | null;
  /** This is how the server has it. Until then, where the chat is filed isn't known. */
  saved: boolean;
  messages: ChatMessage[];
}

const EMPTY_CONVERSATION: ConversationState = { id: null, title: null, property: null, saved: false, messages: [] };

const fromServer = (c: Conversation): ConversationState => ({ id: c.id, title: c.title || null, property: c.property ?? null, saved: true, messages: c.messages });

/** Turns of the open conversation whose live events stay in memory (the rest read from the save). */
const KEEP_RUN_EVENTS = 4;

/**
 * The user's answers to spend questions, by confirm id, kept across reloads: the server's
 * `confirmed` event and the saved turn say only approved or not, and "You skipped" must stay the
 * user's own answer, never a timeout's. Ids are unique per question; the newest few hundred do.
 */
const ANSWERS_KEY = "seofy.chat.answers";
const MAX_ANSWERS = 200;

function readAnswers(): Map<string, boolean> {
  try {
    const list = JSON.parse(window.localStorage.getItem(ANSWERS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(list)) return new Map();
    return new Map(list.filter((e): e is [string, boolean] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "boolean"));
  } catch {
    return new Map();
  }
}

/** One answer saved (or, with null, taken back) on top of what is stored — another window's too. */
function rememberAnswer(confirmId: string, approve: boolean | null): void {
  try {
    const all = readAnswers();
    all.delete(confirmId);
    if (approve !== null) all.set(confirmId, approve);
    window.localStorage.setItem(ANSWERS_KEY, JSON.stringify([...all].slice(-MAX_ANSWERS)));
  } catch {
    // Storage blocked: the answer still counts on the server; after a reload it reads "Not run".
  }
}

/**
 * A saved reply still marked working. With no run behind it (GET /api/ai/runs lists none) it is a
 * stub the server has not marked interrupted yet — a run that died with the last app process.
 */
export const isWorkingStub = (m: ChatMessage): boolean => m.role === "assistant" && (m.runStatus === "running" || m.runStatus === "waiting");

/** When to read such a conversation again: recovery runs on the server's first run lookup. */
const STALE_RECHECK_MS = [1000, 2500];

/** How often runs this window left are looked at, while any is still going (a card waits 10 min). */
export const ELSEWHERE_POLL_MS = 4000;

/** A run this window does not follow that waits for the user's answer. */
export interface WaitingElsewhere {
  runId: string;
  conversationId: string;
  /** The chat's title, when this window had it open before it left. */
  title: string | null;
}

/**
 * Which run, of those still going, waits on the user somewhere this window is not looking: not
 * the run it follows, not the chat it shows, not X Master's (that page holds its own stream).
 * Pure, for the tests.
 */
export function waitingElsewhereOf(
  runs: readonly RunSummary[],
  now: { followedRunId: string | null; conversationId: string | null },
): RunSummary | null {
  return (
    runs.find(
      (r) => r.needsAnswer && r.surface !== "xmaster" && r.runId !== now.followedRunId && r.conversationId !== now.conversationId,
    ) ?? null
  );
}

export interface ChatRunValue {
  conversationId: string | null;
  title: string | null;
  /** The property this conversation stays with (the server's label for it, null for General). */
  property: string | null;
  /** The server has saved the open chat, so `property` is where it's filed (./chatList chatPlace). */
  saved: boolean;
  messages: ChatMessage[];
  /** The view of every reply a run is (or was, this session) followed for, by run id. */
  views: Record<string, RunView>;
  /** The view for one message: live when its run is followed here, else from what was saved. */
  viewOf: (msg: ChatMessage) => RunView;
  activeRunId: string | null;
  /** A turn is starting or a run is working — the composer offers Stop instead of Send. */
  busy: boolean;
  /** Opening a conversation (reading it from the server). */
  opening: boolean;
  /** A one-line problem with an action the user took (Stop, an answer to a confirm). */
  notice: string | null;
  /** The notice says this chat's site isn't connected any more: offer a new chat, with what's in the box. */
  offerNewChat: boolean;
  /** Bumps when the saved list of chats has changed (a chat was created or a run ended). */
  historyVersion: number;
  /**
   * The run this window follows is waiting for the user: an Approve or Skip on a spend card, or a
   * choice card (template, colours, brand). The Dock's badge and the hand-off refusal read this.
   */
  needsAnswer: boolean;
  /**
   * A run this window left (New chat, another chat, a hand-off) that has since stopped at a
   * question: the Dock lights its badge, and the chat surfaces offer to open that chat.
   */
  waitingElsewhere: WaitingElsewhere | null;
  /**
   * Ask. `fresh` starts a new conversation whatever is open (the dashboard's hand-off): the open
   * one's run, if any, keeps going on the server — unless it is waiting for the user's answer,
   * which would leave its question on no screen at all.
   *
   * Resolves true when the message was taken (it is in the thread: sent, or shown with its error
   * and Try again; or, refused after the user left its chat, whole in `notice`). False when it was
   * refused and nothing was added — the caller keeps the text.
   */
  send: (text: string, opts: SendOptions, how?: SendHow) => Promise<boolean>;
  /**
   * Changes when this window leaves a new chat that may have started. A new chat's id is made in its
   * message box, so the next new chat needs another one, or its message would join the one left.
   */
  chatKey: number;
  stop: () => Promise<void>;
  /** Approve or Skip one spend card. Every spend asks: an answer never covers the next one. */
  confirm: (runId: string, confirmId: string, approve: boolean) => Promise<void>;
  /** Answer one choice card (`values`, one per field), or close it without choosing (null). */
  choose: (runId: string, choiceId: string, values: Record<string, string> | null) => Promise<void>;
  /**
   * Start an empty chat. False, with a `notice`, while the followed run waits for the user's
   * answer (leaveRefusal): the window stays on that question.
   */
  newChat: () => boolean;
  /** Open a saved chat. False when it could not be read, or (as newChat) while a question waits. */
  openConversation: (id: string) => Promise<boolean>;
  /** The question behind an assistant message, for Try again / Run again. */
  questionFor: (assistantId: string) => string | null;
  dismissNotice: () => void;
}

const ChatRunContext = createContext<ChatRunValue | null>(null);

export function useChatRun(): ChatRunValue {
  const ctx = useContext(ChatRunContext);
  if (!ctx) throw new Error("useChatRun must be used within ChatRunProvider");
  return ctx;
}

/** The same, or null outside the provider (the Dock renders in tests without it). */
export const useChatRunOptional = (): ChatRunValue | null => useContext(ChatRunContext);

/** The StartRunBody a surface's options make. Pure, so the tests can check the mapping. */
export function startBody(
  text: string,
  opts: SendOptions,
  conversationId: string | null,
  defaultSystemPrompt: string = DEFAULT_SYSTEM_PROMPT,
): StartRunRequest {
  const references = opts.references.length ? opts.references : undefined;
  const tools = opts.references.filter((r): r is Extract<Reference, { type: "tool" }> => r.type === "tool").map((r) => r.name);
  const body: StartRunRequest = {
    message: {
      content: text,
      references,
      // Files by id (the server checks them against the conversation) and the page, as data.
      ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
      ...(opts.pageContext ? { pageContext: opts.pageContext } : {}),
    },
    surface: opts.surface ?? "chat",
    tools: tools.length ? tools : "agent",
    model: opts.model && opts.provider ? { provider: opts.provider, model: opts.model } : null,
    property: opts.property,
    propertyLabel: opts.propertyLabel,
    useMemory: opts.useMemory,
    webSearch: opts.webSearch,
    useKb: opts.useKb,
    reasoning: opts.reasoning,
  };
  if (conversationId) body.conversationId = conversationId;
  // Continue an interrupted reply of this conversation (the server checks it is the latest).
  if (opts.resumeRunId && conversationId) body.resume = { runId: opts.resumeRunId };
  // Only a user's own prompt travels; the default lives on the server.
  if (opts.systemPrompt.trim() && opts.systemPrompt.trim() !== defaultSystemPrompt.trim()) body.systemPrompt = opts.systemPrompt;
  return body;
}

/**
 * Why this window may not leave the run it follows, or null when it may. A question the run waits
 * on (a spend card, a choice card) shows only where the run is followed: the chat list and the
 * Dock know nothing of the runs this window stopped following. So a new chat, another chat or the
 * dashboard's hand-off would put it on no screen until it timed out unanswered. Pure, for the tests.
 */
export function leaveRefusal(leaving: "new" | "open" | "handoff", now: { needsAnswer: boolean; following: boolean }): string | null {
  if (!now.needsAnswer || !now.following) return null;
  if (leaving === "handoff") return "AI chat is waiting for your answer on the reply below, so your new message wasn't sent. Answer it first, then send it.";
  const what = leaving === "new" ? "a new chat wasn't started" : "that chat wasn't opened";
  return `AI chat is waiting for your answer on the reply below, so ${what}. Answer it first, or press Stop.`;
}

/** Which run to reattach to after a reload: the newest one still working in a chat (not X Master). */
export function pickReattach(runs: readonly RunSummary[]): RunSummary | null {
  const chat = runs.filter((r) => r.surface !== "xmaster");
  chat.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  return chat[0] ?? null;
}

/**
 * Whether the server's copy should replace what the screen shows. While a turn is starting, the
 * local question and placeholder are newer than the saved copy until it carries the run; any
 * other time the server (the conversation's only writer) is right.
 */
export function adoptSaved(local: readonly ChatMessage[], saved: readonly ChatMessage[], runId: string | null): boolean {
  if (!runId || saved.some((m) => m.runId === runId)) return true;
  return !local.some((m) => m.id.startsWith("local:") && !m.localError);
}

/** lib/ai/agent/context.ts ChatSiteRefused. */
const SITE_REFUSALS = new Set(["unknown_property", "sites_unavailable", "site_mismatch"]);

/**
 * The server's words when it wouldn't start because of the site: the one named isn't the user's (or
 * this chat's isn't connected any more), their sites couldn't be checked, or the message is about two
 * sites. Null for anything else. Nothing has started, so the message goes back to the user, who can
 * choose a site and send it again.
 */
export const siteRefusal = (e: unknown): string | null => (e instanceof RunApiError && SITE_REFUSALS.has(e.code) ? e.message : null);

/** A try that never reached the server: its question (if that didn't either) and its reply. Empty for any other reply. */
export function unsentTry(messages: readonly ChatMessage[], assistantId: string | undefined): ChatMessage[] {
  const i = messages.findIndex((m) => m.id === assistantId);
  if (i < 0 || !messages[i].localError) return [];
  const asked = messages[i - 1];
  return asked?.role === "user" && asked.id.startsWith("local:") ? [asked, messages[i]] : [messages[i]];
}

export function ChatRunProvider({ children, defaultSystemPrompt = DEFAULT_SYSTEM_PROMPT }: { children: ReactNode; defaultSystemPrompt?: string }) {
  const [conversation, showConversation] = useState<ConversationState>(EMPTY_CONVERSATION);
  const [events, setEvents] = useState<Record<string, RunEvent[]>>({});
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** The notice that a new chat would help with. */
  const [newChatFor, setNewChatFor] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  /** The user's answers to confirms (this window, and remembered from before a reload). */
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  useEffect(() => {
    const stored = readAnswers();
    if (stored.size) setAnswered((now) => new Map([...stored, ...now]));
  }, []);
  /**
   * The user's answers to choice cards in this window (null = Cancel), shown at once while the
   * request is out. Not kept across reloads: the `chosen` event and the saved turn carry the values.
   */
  const [chosen, setChosen] = useState<ReadonlyMap<string, Record<string, string> | null>>(() => new Map());

  /** Bumps on every user action that changes what the window looks at; async work checks it. */
  const intent = useRef(0);
  const follower = useRef<{ runId: string; controller: AbortController } | null>(null);
  /** How things are now. The page shows a change a moment later, when React redraws (`drawn`). */
  const live = useRef({ conversation, needsAnswer: false, chatKey: 0 });
  const drawn = useRef({ id: conversation.id, chatKey: 0 });
  const setConversation = useCallback((next: ConversationState | ((c: ConversationState) => ConversationState)) => {
    live.current.conversation = typeof next === "function" ? next(live.current.conversation) : next;
    showConversation(live.current.conversation);
  }, []);
  /**
   * The start this window is waiting for, and whether Stop was pressed meanwhile (the run is then
   * stopped as soon as it has an id, even from another chat). A ref, so a second message sent before
   * the page redraws is refused too.
   */
  const startingNow = useRef<{ stop: boolean } | null>(null);
  /** A chat is being opened. A ref for the same reason. */
  const openingNow = useRef(false);
  const [chatKey, setChatKey] = useState(0);
  /** The "answer it first" refusal on screen, if any: it goes once nothing waits for the user. */
  const refusal = useRef<string | null>(null);
  const refuse = useCallback((text: string) => {
    refusal.current = text;
    setNotice(text);
  }, []);
  /** Titles of the chats this window left, for the "waiting elsewhere" line. */
  const leftTitles = useRef(new Map<string, string | null>());
  /** Bumps when this window stops following a run: look again at the runs it left. */
  const [leftVersion, setLeftVersion] = useState(0);
  const [elsewhere, setElsewhere] = useState<WaitingElsewhere | null>(null);

  /* ---------------------------------------------------------------- events → state, once a frame */

  const pending = useRef<RunEvent[]>([]);
  const pendingRun = useRef<string | null>(null);
  const frame = useRef<number | null>(null);

  const flush = useCallback(() => {
    frame.current = null;
    const runId = pendingRun.current;
    const batch = pending.current;
    pending.current = [];
    if (!runId || !batch.length) return;
    setEvents((prev) => {
      const next = { ...prev, [runId]: [...(prev[runId] ?? []), ...batch] };
      // A long conversation keeps the events of its last few turns only: older replies read just
      // as well from the saved messages, and a turn's deltas can run into the thousands.
      const keys = Object.keys(next);
      for (const key of keys.slice(0, Math.max(0, keys.length - KEEP_RUN_EVENTS))) if (key !== runId) delete next[key];
      return next;
    });
  }, []);

  const queueEvent = useCallback(
    (runId: string, ev: RunEvent) => {
      if (pendingRun.current !== runId && pending.current.length) flush();
      pendingRun.current = runId;
      pending.current.push(ev);
      if (frame.current !== null) return;
      // Content arrives a token at a time; one render per frame is plenty. requestAnimationFrame
      // stops in a hidden window, so a timer stands in (the run keeps going either way).
      frame.current =
        typeof document !== "undefined" && document.visibilityState === "visible"
          ? (requestAnimationFrame(flush) as unknown as number)
          : (setTimeout(flush, 100) as unknown as number);
    },
    [flush],
  );

  useEffect(
    () => () => {
      follower.current?.controller.abort();
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        clearTimeout(frame.current);
      }
    },
    [],
  );

  /* ---------------------------------------------------------------- the saved copy */

  /** Read the conversation back from the server (its writer) and show it, unless the user moved on. */
  const syncConversation = useCallback(async (id: string, token: number, runId: string | null) => {
    let saved: Conversation | null = null;
    try {
      saved = await fetchConversation<Conversation>(id);
    } catch {
      return false;
    }
    if (!saved || token !== intent.current || live.current.conversation.id !== id) return false;
    if (!adoptSaved(live.current.conversation.messages, saved.messages, runId)) return false;
    setConversation(fromServer(saved));
    return true;
  }, []);

  /* ---------------------------------------------------------------- following a run */

  const attach = useCallback(
    (runId: string, conversationId: string, token: number, after = 0) => {
      if (follower.current?.runId === runId) return;
      follower.current?.controller.abort();
      const controller = new AbortController();
      follower.current = { runId, controller };
      setActiveRunId(runId);
      let synced = false;
      const onEvent = (ev: RunEvent) => {
        queueEvent(runId, ev);
        // A planner tool's card: an open planner board follows what it changed (components/planner/live).
        if (ev.type === "artifact" && ev.artifact.planner) void followPlannerChange(ev.artifact.planner);
        // An AI Flow document or a carousel a tool changed: an open canvas, planner document or
        // carousel editor saves its own edits and merges the change in (components/flow/live,
        // components/carousels/live) instead of saving its older copy over it.
        if (ev.type === "artifact" && ev.artifact.flow) followFlowChange(ev.artifact.flow);
        if (ev.type === "artifact" && ev.artifact.carousel) followCarouselChange(ev.artifact.carousel);
        // The server saved the question and a stub when the run started: read it once, so the
        // messages carry their saved ids and the history rail can show the new chat.
        if (!synced && token === intent.current) {
          synced = true;
          void syncConversation(conversationId, token, runId).then((ok) => ok && setHistoryVersion((v) => v + 1));
        }
      };
      void (async () => {
        let from = after;
        let outcome = await followRun(runId, { after: from, signal: controller.signal, onEvent });
        // A 404 can be a moment's gap rather than the end (a server worker restarting, a run not
        // listed yet). While the server still lists the run as working, follow it again from
        // where this left off instead of calling the reply over.
        for (let tries = 0; outcome.kind === "gone" && tries < 3 && !controller.signal.aborted; tries++) {
          const still = (await activeRuns(conversationId)).some((r) => r.runId === runId);
          if (!still || controller.signal.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          from = outcome.lastSeq;
          outcome = await followRun(runId, { after: from, signal: controller.signal, onEvent });
        }
        return outcome;
      })().then(async (outcome) => {
        if (outcome.kind === "aborted" || controller.signal.aborted) return;
        flush();
        if (follower.current?.controller === controller) follower.current = null;
        if (token === intent.current) {
          // The final save can land a moment after the terminal event; a second read covers it.
          const ok = await syncConversation(conversationId, token, runId);
          if (!ok) setTimeout(() => void syncConversation(conversationId, token, runId), 800);
          setActiveRunId((cur) => (cur === runId ? null : cur));
        }
        setHistoryVersion((v) => v + 1);
      });
    },
    [flush, queueEvent, syncConversation],
  );

  const detach = useCallback(() => {
    // A run left while it still works can stop at a question later; it is watched from here on.
    if (follower.current) {
      const { id, title } = live.current.conversation;
      if (id) leftTitles.current.set(id, title);
      setLeftVersion((v) => v + 1);
    }
    follower.current?.controller.abort();
    follower.current = null;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      clearTimeout(frame.current);
      frame.current = null;
    }
    pending.current = [];
    pendingRun.current = null;
    setActiveRunId(null);
    setEvents({});
    startingNow.current = null;
    setStarting(false);
  }, []);

  /* ---------------------------------------------------------------- actions */

  /** Before leaving for a new chat. An empty one hasn't started, so it keeps its id, and the files added to it. */
  const leaveForNew = useCallback(() => {
    if (startingNow.current || live.current.conversation.messages.length) setChatKey(++live.current.chatKey);
  }, []);

  /**
   * A conversation opened while its saved reply still says "working" and no run is listed for it:
   * the reply died with the last app process, and the server's recovery may only have started
   * with this window's own first lookup. Read it again shortly (and follow the run if one turns
   * up); one still "working" after that is shown as interrupted, so Run again is offered instead
   * of an elapsed counter that never stops.
   */
  const settleStale = useCallback(
    async (id: string, token: number) => {
      const moved = () => token !== intent.current || live.current.conversation.id !== id;
      for (const wait of STALE_RECHECK_MS) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (moved()) return;
        // The run list first: asking it is what makes the server finish recovering.
        const run = (await activeRuns(id)).find((r) => r.conversationId === id);
        if (moved()) return;
        if (run) {
          attach(run.runId, id, token, 0);
          return;
        }
        const saved = await fetchConversation<Conversation>(id).catch(() => null);
        if (moved()) return;
        if (!saved) continue;
        setConversation(fromServer(saved));
        if (!saved.messages.some(isWorkingStub)) return;
      }
      setConversation((c) =>
        c.id === id ? { ...c, messages: c.messages.map((m) => (isWorkingStub(m) ? { ...m, runStatus: "interrupted" as const } : m)) } : c,
      );
    },
    [attach],
  );

  const openConversation = useCallback(
    async (id: string): Promise<boolean> => {
      if (live.current.conversation.id !== id) {
        const refused = leaveRefusal("open", { needsAnswer: live.current.needsAnswer, following: follower.current !== null });
        if (refused) {
          refuse(refused);
          return false;
        }
      }
      const token = ++intent.current;
      if (live.current.conversation.id !== id) detach();
      openingNow.current = true;
      setOpening(true);
      setNotice(null);
      try {
        const saved = await fetchConversation<Conversation>(id).catch(() => null);
        if (token !== intent.current) return false;
        if (!saved) {
          setNotice("That chat couldn't be opened. It may have been deleted.");
          return false;
        }
        setConversation(fromServer(saved));
        const running = await activeRuns(id);
        if (token !== intent.current) return true;
        const run = pickReattach(running.filter((r) => r.conversationId === id)) ?? running.find((r) => r.conversationId === id);
        if (run) attach(run.runId, id, token, 0);
        else if (saved.messages.some(isWorkingStub)) void settleStale(id, token);
        return true;
      } finally {
        if (token === intent.current) {
          openingNow.current = false;
          setOpening(false);
        }
      }
    },
    [attach, detach, refuse, settleStale],
  );

  const newChat = useCallback((): boolean => {
    const refused = leaveRefusal("new", { needsAnswer: live.current.needsAnswer, following: follower.current !== null });
    if (refused) {
      refuse(refused);
      return false;
    }
    intent.current++;
    leaveForNew();
    // The run keeps going on the server and stays in the chat's history; this window just stops following it.
    detach();
    setConversation(EMPTY_CONVERSATION);
    setNotice(null);
    openingNow.current = false;
    setOpening(false);
    return true;
  }, [detach, refuse]);

  const send = useCallback(
    async (text: string, opts: SendOptions, how: SendHow = {}): Promise<boolean> => {
      const content = text.trim();
      const now = { ...live.current };
      const busyNow = startingNow.current !== null || follower.current !== null;
      // The chat on screen is about to change, so this was typed in the one that's going.
      const changing = openingNow.current || (!busyNow && (drawn.current.id !== now.conversation.id || drawn.current.chatKey !== now.chatKey));
      // Files alone are a message too.
      if (!content && !opts.attachments?.length) return false;
      if (!how.fresh && (busyNow || changing)) {
        setNotice(
          changing
            ? "The chat is still opening, so that message wasn't sent. Send it again in a moment."
            : "AI chat is still working on the last reply, so that message wasn't sent. Send it when the reply is done, or press Stop.",
        );
        return false;
      }
      // A hand-off would stop this window following a run that is waiting for the user: its
      // question would sit on no screen until it timed out. Answer it first.
      const refused = how.fresh ? leaveRefusal("handoff", { needsAnswer: now.needsAnswer, following: follower.current !== null }) : null;
      if (refused) {
        refuse(refused);
        return false;
      }
      if (how.fresh) {
        leaveForNew();
        detach();
      }
      const token = ++intent.current;
      const mine = { stop: false };
      startingNow.current = mine;
      // Which chat it's for is settled here, before anything is waited for. A new chat whose composer
      // uploaded files starts under the id they went to (SendOptions.draftConversationId).
      const conversationId = (how.fresh ? null : now.conversation.id) ?? opts.draftConversationId ?? null;
      setNotice(null);
      openingNow.current = false;
      setOpening(false);

      const createdAt = new Date().toISOString();
      const question: ChatMessage = {
        id: `local:${uid()}`,
        role: "user",
        content,
        references: opts.references.length ? opts.references : undefined,
        ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
        ...(opts.pageContext ? { pageContext: pageContextSummary(opts.pageContext) } : {}),
        ...(opts.draftConversationId && conversationId === opts.draftConversationId ? { draftConversationId: opts.draftConversationId } : {}),
        createdAt,
      };
      const placeholder: ChatMessage = {
        id: `local:${uid()}`,
        role: "assistant",
        content: "",
        runStatus: "running",
        model: opts.model || undefined,
        createdAt,
      };
      const replaced = how.fresh ? [] : unsentTry(now.conversation.messages, how.again);
      setConversation((c) =>
        how.fresh
          ? { ...EMPTY_CONVERSATION, messages: [question, placeholder] }
          : { ...c, messages: [...c.messages.filter((m) => !replaced.some((r) => r.id === m.id)), question, placeholder] },
      );
      setStarting(true);

      /** The thread without this message, and with the try it replaced back in its place. */
      const without = (messages: ChatMessage[], back: ChatMessage[] = replaced) =>
        messages.flatMap((m) => (m.id === question.id ? back : m.id === placeholder.id ? [] : [m]));
      // Still on this chat: nothing else was opened, or it was and this chat is back (or never left the screen).
      const stillHere = (id: string | null) => {
        const shown = live.current.conversation;
        return token === intent.current || (!openingNow.current && ((!!id && shown.id === id) || shown.messages.some((m) => m.id === question.id)));
      };

      try {
        const late = how.late ? await how.late() : null;
        const res = await startRun(startBody(content, { ...opts, ...late }, conversationId, defaultSystemPrompt));
        if (mine.stop) void cancelRun(res.runId).catch(() => setNotice("AI chat couldn't be stopped. It will finish on its own."));
        if (!stillHere(res.conversationId)) {
          // Its cards can't show here, so it's watched: when it asks something, its chat is offered.
          leftTitles.current.set(res.conversationId, now.conversation.title);
          setLeftVersion((v) => v + 1);
          return true;
        }
        setConversation((c) => ({
          ...c,
          id: res.conversationId,
          messages: c.messages.map((m) => (m.id === placeholder.id ? { ...m, runId: res.runId } : m)),
        }));
        attach(res.runId, res.conversationId, intent.current, 0);
        return true;
      } catch (e) {
        const message = e instanceof RunApiError ? e.message : "AI chat couldn't start working on that.";
        if (!stillHere(conversationId)) {
          // Kept here, whole, and never put in the box of the chat that's open now: one Enter would send it there.
          setNotice(`This message wasn't sent from the chat you left. ${message}${opts.attachments?.length ? " Attach its files again if you send it." : ""}\n\n${content}`);
          return true;
        }
        // Another surface (or window) is already working on this conversation: show that run
        // instead of starting a second writer, and keep what the user typed out of the thread.
        const working = e instanceof RunApiError && e.code === "run_active" ? e.data.runId : null;
        if (typeof working === "string" && conversationId) {
          // With its id, even when this window had none yet: without one, the reply played in an
          // empty chat, and the card it was waiting on was on no screen.
          setConversation((c) => ({ ...c, id: conversationId, messages: without(c.messages) }));
          setNotice("AI chat is already working on this conversation, so that message wasn't sent. Here is the reply in progress.");
          attach(working, conversationId, intent.current, 0);
          void syncConversation(conversationId, intent.current, working);
          return false;
        }
        const site = siteRefusal(e);
        if (site) {
          // A try that was already in the thread says why itself, beside its Try again.
          setConversation((c) => ({ ...c, messages: without(c.messages, replaced.map((m) => (m.localError ? { ...m, localError: site } : m))) }));
          // A saved chat stays with its site, so once that's gone, only a new chat can go on.
          const gone = !!now.conversation.id && e instanceof RunApiError && e.code === "unknown_property";
          if (gone) setNewChatFor(site);
          if (gone || !replaced.length) setNotice(site);
          return false;
        }
        setConversation((c) => ({
          ...c,
          messages: c.messages.map((m) => (m.id === placeholder.id ? { ...m, runStatus: "error", localError: message } : m)),
        }));
        // Taken: the question is in the thread with its error and Try again.
        return true;
      } finally {
        if (startingNow.current === mine) {
          startingNow.current = null;
          setStarting(false);
        }
      }
    },
    [attach, defaultSystemPrompt, detach, leaveForNew, refuse, syncConversation],
  );

  const stop = useCallback(async () => {
    const runId = follower.current?.runId;
    if (!runId) {
      if (startingNow.current) startingNow.current.stop = true;
      return;
    }
    try {
      await cancelRun(runId);
    } catch (e) {
      setNotice(e instanceof RunApiError ? e.message : "AI chat couldn't be stopped.");
    }
  }, []);

  const confirm = useCallback(async (runId: string, confirmId: string, approve: boolean) => {
    setAnswered((a) => new Map(a).set(confirmId, approve));
    rememberAnswer(confirmId, approve);
    try {
      await answerConfirm(runId, { confirmId, approve });
    } catch (e) {
      setAnswered((a) => {
        const next = new Map(a);
        next.delete(confirmId);
        return next;
      });
      rememberAnswer(confirmId, null);
      setNotice(e instanceof RunApiError ? e.message : "Your answer didn't reach AI chat. Try again.");
    }
  }, []);

  const choose = useCallback(async (runId: string, choiceId: string, values: Record<string, string> | null) => {
    setChosen((c) => new Map(c).set(choiceId, values));
    try {
      await answerChoice(runId, values ? { choiceId, values } : { choiceId, values: {}, cancel: true });
    } catch (e) {
      // The card comes back as it was (a 400 says the pick was not on it; a 409 that it moved on).
      setChosen((c) => {
        const next = new Map(c);
        next.delete(choiceId);
        return next;
      });
      setNotice(e instanceof RunApiError ? e.message : "Your choice didn't reach AI chat. Try again.");
    }
  }, []);

  const questionFor = useCallback((assistantId: string): string | null => {
    const msgs = live.current.conversation.messages;
    const i = msgs.findIndex((m) => m.id === assistantId);
    for (let j = (i < 0 ? msgs.length : i) - 1; j >= 0; j--) if (msgs[j].role === "user") return msgs[j].content;
    return null;
  }, []);

  /* ---------------------------------------------------------------- reattach after a reload */

  useEffect(() => {
    const token = intent.current;
    let cancelled = false;
    void activeRuns().then((runs) => {
      if (cancelled || token !== intent.current || live.current.conversation.id) return;
      const run = pickReattach(runs);
      if (run) void openConversation(run.conversationId);
    });
    return () => {
      cancelled = true;
    };
  }, [openConversation]);

  /* ---------------------------------------------------------------- views */

  const cache = useRef(new Map<string, { events: RunEvent[]; view: RunView }>());
  const views = useMemo(() => {
    const out: Record<string, RunView> = {};
    for (const [runId, list] of Object.entries(events)) {
      const hit = cache.current.get(runId);
      const view = hit && hit.events === list ? hit.view : reduceRun(list);
      if (!hit || hit.events !== list) cache.current.set(runId, { events: list, view });
      out[runId] = withChoices(withAnswers(view, answered), chosen);
    }
    for (const key of cache.current.keys()) if (!(key in events)) cache.current.delete(key);
    return out;
  }, [events, answered, chosen]);

  const viewOf = useCallback(
    (msg: ChatMessage): RunView => {
      const saved = withChoices(withAnswers(viewFromMessage(msg), answered), chosen);
      if (msg.runId && views[msg.runId]) return mergeViews(views[msg.runId], saved);
      // The placeholder before the start request answered, or a run this window is not following.
      if (msg.runId && msg.runId === activeRunId) return mergeViews(EMPTY_VIEW, saved);
      if (!msg.runId && msg.id.startsWith("local:") && !msg.localError) return EMPTY_VIEW;
      return saved;
    },
    [views, activeRunId, answered, chosen],
  );

  const activeView = activeRunId ? views[activeRunId] : undefined;
  const busy = starting || (!!activeRunId && (!activeView || isWorking(activeView.status)));
  const needsAnswer = !!activeView && needsAnswerOf(activeView);
  live.current.needsAnswer = needsAnswer;
  drawn.current = { id: conversation.id, chatKey };

  // The "answer it first" refusal says something only while a card waits: answered, timed out or
  // stopped, it goes (another notice the user got since then stays).
  useEffect(() => {
    if (needsAnswer || !refusal.current) return;
    const said = refusal.current;
    refusal.current = null;
    setNotice((n) => (n === said ? null : n));
  }, [needsAnswer]);

  /* ---------------------------------------------------------------- runs this window left */

  // Looked at a few seconds after load and after each leave, then again while any run it does not
  // follow is still going; once none is, it stops until the next leave. A list request, not an
  // event stream: a stream per run left would hold one of the browser's few connections each.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const token = intent.current;
      const runs = (await activeRuns()).filter((r) => r.surface !== "xmaster" && r.runId !== follower.current?.runId);
      if (stopped) return;
      const now = { followedRunId: follower.current?.runId ?? null, conversationId: live.current.conversation.id };
      // One in the chat on screen that isn't followed (another window started it, or opening another
      // chat failed): follow it. Its card would show nowhere, as that chat isn't "elsewhere" either.
      const here = runs.find((r) => r.conversationId === now.conversationId);
      if (here && token === intent.current && !follower.current && !startingNow.current && !openingNow.current) {
        attach(here.runId, here.conversationId, token, 0);
        void syncConversation(here.conversationId, token, here.runId);
      }
      const waiting = waitingElsewhereOf(runs, now);
      setElsewhere((cur) =>
        !waiting
          ? null
          : cur?.runId === waiting.runId
            ? cur
            : { runId: waiting.runId, conversationId: waiting.conversationId, title: leftTitles.current.get(waiting.conversationId) ?? null },
      );
      if (runs.length) timer = setTimeout(() => void look(), ELSEWHERE_POLL_MS);
    };
    timer = setTimeout(() => void look(), ELSEWHERE_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [leftVersion, attach, syncConversation]);

  // Once this window shows that chat (the user opened it), its card is on screen.
  const waitingElsewhere = elsewhere && elsewhere.conversationId !== conversation.id && elsewhere.runId !== activeRunId ? elsewhere : null;

  const offerNewChat = !!conversation.id && notice !== null && notice === newChatFor;
  const value = useMemo<ChatRunValue>(
    () => ({
      conversationId: conversation.id,
      title: conversation.title,
      property: conversation.property,
      saved: conversation.saved,
      messages: conversation.messages,
      views,
      viewOf,
      activeRunId,
      busy,
      opening,
      notice,
      offerNewChat,
      historyVersion,
      needsAnswer,
      waitingElsewhere,
      chatKey,
      send,
      stop,
      confirm,
      choose,
      newChat,
      openConversation,
      questionFor,
      dismissNotice: () => setNotice(null),
    }),
    [
      conversation,
      views,
      viewOf,
      activeRunId,
      busy,
      opening,
      notice,
      offerNewChat,
      historyVersion,
      needsAnswer,
      waitingElsewhere,
      chatKey,
      send,
      stop,
      confirm,
      choose,
      newChat,
      openConversation,
      questionFor,
    ],
  );

  return <ChatRunContext.Provider value={value}>{children}</ChatRunContext.Provider>;
}
