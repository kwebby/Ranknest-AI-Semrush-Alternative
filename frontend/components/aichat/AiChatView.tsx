"use client";

import { cutText } from "./answerText";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowDown, Info, PanelLeftOpen, PanelRight, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Mascot } from "@/components/ui/Mascot";
import { Frame } from "@/components/v2/Frame";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { AiSourceId } from "@/components/settings/api";
import { PlanChatNotice, listSourceModels, readAiChoice } from "@/components/settings/plans/chat";
import { chooseChatModel, isPlanSource } from "@/components/settings/plans/logic";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/ai/chat";
import { isWorking } from "./runState";
import { RESUME_MESSAGE, type RunArtifact } from "@/lib/ai/agent/protocol";
import { AssistantAvatar, DEFAULT_AVATAR, ToolIcon } from "./avatars";
import { capabilities, isOpenPrompt, openPromptText } from "./capabilities";
import {
  ALL_PROPERTIES_PREF,
  chatPlace,
  cleanChatTitle,
  deleteChat,
  filterChats,
  loadChatRows,
  placeName,
  renameChat,
  scopeOfProperty,
  searchChatRows,
  type ChatRow,
} from "./chatList";
import { ChatExportMenu } from "./ChatExportMenu";
import { useChatRun } from "./ChatRunProvider";
import { ChatSettings } from "./ChatSettings";
import { ChatSidebar } from "./ChatSidebar";
import { kindWord } from "./Artifacts";
import { useAppearing } from "./ChatAnswer";
import { Composer } from "./Composer";
import { PanelGrip, SidePanel } from "./SidePanel";
import { useThreadScroll } from "./threadScroll";
import "./chat.css";
import { takeHandoffMark } from "./handoff";
import { retryExtras } from "./attachments";
import type { PageContext } from "@/lib/ai/attachments/pageContext";
import type { ChatAttachment } from "@/lib/ai/attachments/types";
import { MessageList, WaitingElsewhereNotice } from "./Messages";
import { activeRuns } from "./runClient";
import type { ChatMessage, ChatModel, MemoryState, Reference, SendOptions } from "./types";

/**
 * The assistant screen: history rail, transcript, composer and settings sheet.
 *
 * Preferences (toggles, avatar, system prompt, model) live in localStorage under
 * `seofy.chat.*` so a chat picks up where the user left off; the model falls back
 * to whatever Settings → API keys & models configured, then to the source's first model.
 *
 * The conversation and its run live in ChatRunProvider (the app layout), not here — the
 * server runs the turn and saves it, so leaving this page mid-reply loses nothing and the Dock's
 * mini chat shows the same reply. This page is a view of that state plus its own preferences.
 *
 * AI can run on an API key or on the user's ChatGPT or Claude plan (Settings → Where AI runs).
 * The picker lists the ACTIVE source's models, and a remembered pick from another source is not
 * sent to it (a plan gets Settings' model or its own default). Every source can use tools now: on
 * the Claude plan the run uses them one step at a time (slower), and one plain line says so.
 *
 * Links in:
 *   `?c=<conversation id>` opens that conversation (the Dock's "Open in AI Chat"). It is the
 *     conversation's STABLE id, not a history row id.
 *   `?q=<prompt>&from=dashboard` is the dashboard prompt box's hand-off: it starts a NEW chat with
 *     that message and drops the params, so a reload does not ask again — but only when the prompt
 *     box marked it in this tab just before navigating (handoff.ts). Any other `?q=` (a link from
 *     another site, which can reach the app's loopback port, or a link in an answer) only fills
 *     the composer and says so: a URL is not the user asking.
 */

const PREF = {
  memory: "seofy.chat.brainMemory",
  web: "seofy.chat.websearch",
  kb: "seofy.chat.kb",
  system: "seofy.chat.system",
  avatar: "seofy.chat.avatar",
  model: "seofy.chat.model",
} as const;

const readPref = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writePref = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage blocked — the choice still applies to this chat, it just isn't remembered.
  }
};

/**
 * How wide the chat area is. Below these widths the chat list slides over the chat, the side panel
 * covers it, and the message box's buttons keep only their icons.
 */
const LIST_W = 264;
const CHAT_MIN = 520;
const NARROW = 720;
const PANEL_MIN = 340;
const PANEL_PREF = "seofy.chat.panelWidth";

function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const watcher = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    watcher.current?.disconnect();
    if (!el || typeof ResizeObserver === "undefined") return;
    watcher.current = new ResizeObserver(() => setWidth(el.clientWidth));
    watcher.current.observe(el);
  }, []);
  return [ref, width];
}

const never = () => () => undefined;
/** The side panel's saved width. */
const usePanelWidth = () => useSyncExternalStore(never, () => Number(readPref(PANEL_PREF)) || 500, () => 500);

/** The one line the Claude plan needs now that it can use tools: it works, just more slowly. */
const CLAUDE_SLOWER =
  "On your Claude plan, AI chat uses tools one step at a time, so longer jobs take a little more time.";

function ChatHeader({
  avatar,
  model,
  title,
  place,
  historyOpen,
  showHistory,
  onShowHistory,
  actions,
}: {
  avatar: string;
  model: string;
  title: string | null;
  place: string | null;
  historyOpen: boolean;
  showHistory: RefObject<HTMLButtonElement | null>;
  onShowHistory: () => void;
  /** The open chat's menu (Export). */
  actions?: React.ReactNode;
}) {
  return (
    <header className={`flex h-12 shrink-0 items-center gap-2.5 border-b border-line pr-2.5 ${historyOpen ? "pl-5" : "pl-2"}`}>
      {!historyOpen && (
        <button ref={showHistory} type="button" onClick={onShowHistory} title="Show history" aria-label="Show history" className="rn-btn rn-btn-quiet rn-btn-icon">
          <PanelLeftOpen className="size-4!" aria-hidden />
        </button>
      )}
      <AssistantAvatar avatar={avatar} model={model} size={22} />
      <h1 className="truncate text-[14px] leading-5 font-semibold text-ink" title={title ?? undefined}>
        {title || "RanknestAI Assistant"}
      </h1>
      {place && (
        <span className="flex max-w-[40%] min-w-0 shrink-[2] items-center gap-1.5 text-xs text-ink2">
          <SiteIcon site={place} size={18} untrusted />
          <span className="truncate">{place}</span>
        </span>
      )}
      <span className="flex-1" />
      {actions}
    </header>
  );
}

/** A line under the header: something to know, with a way to close it. */
function Banner({ alert = false, onClose, action, children }: { alert?: boolean; onClose: () => void; action?: { label: string; run: () => void }; children: ReactNode }) {
  const Icon = alert ? AlertTriangle : Info;
  return (
    <div
      role={alert ? "alert" : "status"}
      className="flex min-h-11 shrink-0 items-center gap-2.5 border-b border-line bg-sunk py-1.5 pr-2.5 pl-4 text-[13px] leading-5 text-ink"
    >
      <Icon className={`size-4 shrink-0 ${alert ? "text-mid" : "text-ink2"}`} aria-hidden />
      {/* A notice can hold a whole message. */}
      <span tabIndex={-1} className="max-h-40 min-w-0 flex-1 overflow-y-auto whitespace-pre-line [overflow-wrap:anywhere]">
        {children}
      </span>
      {action && (
        <button type="button" onClick={action.run} className="rn-btn rn-btn-sm shrink-0">
          {action.label}
        </button>
      )}
      <button type="button" onClick={onClose} aria-label="Dismiss" title="Dismiss" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon">
        <X aria-hidden />
      </button>
    </div>
  );
}

/** What the empty chat can do, as prompts that fill the message box. */
function Starters({ property, onPick }: { property: string | null; onPick: (prompt: string) => void }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-6">
      {capabilities(property).map((c) => (
        <li key={c.id} className="border-t border-line">
          <button
            type="button"
            onClick={() => onPick(c.prompt)}
            className="group flex h-full w-full cursor-pointer items-start gap-3 py-[11px] text-left focus-visible:outline-2 focus-visible:outline-acc"
          >
            <ToolIcon name={c.icon} className="mt-px size-[18px] shrink-0 text-acc-ink" aria-hidden />
            <span className="min-w-0">
              <span className="block text-[13px] leading-5 font-medium text-ink group-hover:underline">{c.title}</span>
              <span className="block text-xs leading-[17px] text-ink2">{c.detail}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function AiChatView() {
  const router = useRouter();
  const params = useSearchParams();
  const deepLink = params.get("c");
  const handoff = params.get("q");
  const handoffFrom = params.get("from");
  const { properties, selected, loading: propertyLoading, whenLoaded } = useProperty();
  const chat = useChatRun();

  const [provider, setProvider] = useState<AiSourceId>("openrouter");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<ChatModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  /** Settings' source and model have been read — a hand-off waits for this so it uses the user's model. */
  const [prefsReady, setPrefsReady] = useState(false);
  // Memory is the selected property's Brain — on by default; it needs no embeddings key.
  const [memoriesOn, setMemoriesOn] = useState(true);
  const [webSearchOn, setWebSearchOn] = useState(false);
  const [kbOn, setKbOn] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [avatar, setAvatar] = useState(DEFAULT_AVATAR);
  const [references, setReferences] = useState<Reference[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [rows, setRows] = useState<ChatRow[]>([]);
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "error">("loading");
  const [allProperties, setAllProperties] = useState(false);
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(new Set());
  const [fill, setFill] = useState<{ text: string; nonce: number; keep?: boolean } | null>(null);
  /** Changes as a new chat takes the files in the box along. */
  const [carry, setCarry] = useState(0);
  /** Why a linked prompt is waiting in the composer instead of being sent. */
  const [handoffNote, setHandoffNote] = useState<string | null>(null);
  /** The page a hand-off included, when its message wasn't sent. It goes with the next message in this chat, unless it's removed. */
  const [kept, setKept] = useState<{ page: PageContext; place: string } | null>(null);
  const place = useRef("");
  place.current = `${chat.chatKey}:${chat.conversationId ?? ""}`;
  const keptPage = kept?.place === place.current ? kept.page : null;
  const [memory, setMemory] = useState<MemoryState>({
    configured: false,
    dbConfigured: false,
    embeddingsConfigured: false,
    count: 0,
    brainLabel: "",
    pending: 0,
    postgres: true,
  });
  const thread = useThreadScroll({ messages: chat.messages, views: chat.views, conversationId: chat.conversationId });
  const appearing = useAppearing();

  const loadModels = useCallback(async (which: AiSourceId, refresh = false): Promise<ChatModel[]> => {
    setModelsLoading(true);
    try {
      const list: ChatModel[] = await listSourceModels(which, refresh);
      setModels(list);
      return list;
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryState("loading");
    try {
      const [list, running] = await Promise.all([loadChatRows(), activeRuns()]);
      setRows(list);
      setRunningIds(new Set(running.map((r) => r.conversationId)));
      setHistoryState("ready");
    } catch {
      setHistoryState("error");
    }
  }, []);

  const selectedSiteUrl = selected?.siteUrl ?? "";
  const loadMemory = useCallback(async () => {
    try {
      const json = (await fetch(`/api/ai/chat/memory?${new URLSearchParams({ property: selectedSiteUrl })}`).then((r) =>
        r.json(),
      )) as {
        configured: boolean;
        dbConfigured: boolean;
        embeddingsConfigured: boolean;
        brain?: { label?: string; nodes?: number };
        history?: { pending?: number; postgres?: boolean };
      };
      setMemory({
        configured: json.configured,
        dbConfigured: json.dbConfigured,
        embeddingsConfigured: json.embeddingsConfigured,
        count: json.brain?.nodes ?? 0,
        brainLabel: json.brain?.label ?? "",
        pending: json.history?.pending ?? 0,
        postgres: json.history?.postgres ?? true,
      });
    } catch {
      /* memory panel just stays "not configured" */
    }
  }, [selectedSiteUrl]);
  // Another property is another Brain.
  useEffect(() => {
    void loadMemory();
  }, [loadMemory]);

  useEffect(() => {
    void (async () => {
      // A new key: the old toggle meant the retired pgvector memory, usually off because it was
      // never configured. The Brain works for everyone, so it starts on.
      const storedMemories = readPref(PREF.memory);
      if (storedMemories) setMemoriesOn(storedMemories === "1");
      const storedWeb = readPref(PREF.web);
      if (storedWeb) setWebSearchOn(storedWeb === "1");
      const storedKb = readPref(PREF.kb);
      if (storedKb) setKbOn(storedKb === "1");
      const storedSystem = readPref(PREF.system);
      if (storedSystem) setSystemPrompt(storedSystem);
      const storedAvatar = readPref(PREF.avatar);
      if (storedAvatar) setAvatar(storedAvatar);
      setAllProperties(readPref(ALL_PROPERTIES_PREF) === "1");

      const storedModel = readPref(PREF.model);
      let nextProvider: AiSourceId = "openrouter";
      let envModel = "";
      try {
        const env = await readAiChoice();
        nextProvider = env.source;
        envModel = env.model;
      } catch {
        /* no env yet — fall back to the provider's first model */
      }
      setProvider(nextProvider);
      // What the list will most likely confirm, so the chip isn't blank while it loads — and what a
      // hand-off sends with, rather than wait on a slow catalogue.
      setModel(chooseChatModel({ source: nextProvider, stored: storedModel, envModel, list: [] }));
      setPrefsReady(true);

      const list = await loadModels(nextProvider);
      setModel(chooseChatModel({ source: nextProvider, stored: storedModel, envModel, list }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The rail follows the server: a new chat appears once the server saved it, a finished run
  // moves its row up and stops its spinner.
  useEffect(() => {
    void loadHistory();
  }, [loadHistory, chat.historyVersion]);

  // A deep link opens its conversation, then drops the param so a reload or a new chat does not
  // reopen it. One that was never saved (or was deleted) leaves a note and a new chat.
  const { openConversation, send: sendRun, newChat } = chat;
  useEffect(() => {
    if (!deepLink) return;
    let cancelled = false;
    void openConversation(deepLink).finally(() => {
      if (!cancelled) router.replace("/ai/chat", { scroll: false });
    });
    return () => {
      cancelled = true;
    };
  }, [deepLink, openConversation, router]);

  const reasoning = !!models.find((m) => m.id === model)?.reasoning;

  const options = (surface: SendOptions["surface"], refs: Reference[]): SendOptions => ({
    surface,
    provider,
    model,
    property: selected?.siteUrl ?? null,
    propertyLabel: selected?.displayName ?? null,
    references: refs,
    systemPrompt,
    useMemory: memoriesOn,
    webSearch: webSearchOn,
    // The knowledge base is retrieved by embeddings; the Brain is not.
    useKb: kbOn && memory.embeddingsConfigured,
    reasoning,
  });
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // The dashboard's hand-off: a new chat with that message, once Settings' model is known. The
  // ref (kept across StrictMode's second effect run) makes sure one hand-off is one run, and
  // takeHandoff clears the prompt box's mark, so it is read once. Without the mark the words go
  // into the composer for the user to read and send themselves.
  const handedOff = useRef<string | null>(null);
  useEffect(() => {
    // And once the header picker has its property, or the new chat went out with none and was
    // filed in General (the server now also falls back on the picker's cookie).
    if (!handoff || !prefsReady || propertyLoading || handedOff.current === handoff) return;
    handedOff.current = handoff;
    const text = cutText(handoff, 4000);
    const putInBox = () => setFill((f) => ({ text, nonce: (f?.nonce ?? 0) + 1 }));
    router.replace("/ai/chat", { scroll: false });
    const mark = handoffFrom === "dashboard" ? takeHandoffMark(handoff) : null;
    if (mark) {
      setHandoffNote(null);
      // Refused (a question above is waiting for an answer): the provider says why; keep the words.
      // The dashboard page the user included goes with it (only with a vouched mark).
      void sendRun(text, { ...optionsRef.current("dashboard", []), pageContext: mark.context }, { fresh: true }).then((ok) => {
        if (ok) return;
        putInBox();
        if (mark.context) setKept({ page: mark.context, place: place.current });
      });
      return;
    }
    putInBox();
    setHandoffNote("This message came from a link, so it wasn't sent. Read it in the box below and press Send if you want to ask it.");
  }, [handoff, handoffFrom, prefsReady, propertyLoading, router, sendRun]);

  // Refresh the memory count once a reply finishes — it may have remembered something.
  const wasBusy = useRef(chat.busy);
  useEffect(() => {
    if (wasBusy.current && !chat.busy && memoriesOn) queueMicrotask(() => void loadMemory());
    wasBusy.current = chat.busy;
  }, [chat.busy, memoriesOn, loadMemory]);

  const pickModel = (id: string) => {
    setModel(id);
    writePref(PREF.model, id);
  };

  /** Resolves false when the provider refused it: the composer keeps the text, and the references come back. */
  const handleSend = async (text: string, extras?: { attachments: ChatAttachment[]; draftConversationId: string | null }): Promise<boolean> => {
    setHandoffNote(null);
    const refs = references;
    setReferences([]);
    const ok = await sendRun(
      text,
      // The composer's uploaded files, and the id a new chat's files went to.
      { ...options("chat", refs), pageContext: keptPage, attachments: extras?.attachments, draftConversationId: extras?.draftConversationId },
      // A new chat's first message goes with the header picker's property, even while the list
      // loads (a few seconds at most): with none, the chat was filed in General.
      { late: !chat.conversationId && propertyLoading ? () => whenLoaded().then((p) => ({ property: p?.siteUrl ?? null, propertyLabel: p?.displayName ?? null })) : undefined },
    );
    if (ok) setKept((now) => (now?.page === keptPage ? null : now));
    else setReferences((now) => (now.length ? now : refs));
    return ok;
  };

  const retry = (msg: ChatMessage) => {
    const question = chat.questionFor(msg.id);
    if (question === null) return;
    void sendRun(question, { ...options("chat", []), ...retryExtras(chat.messages, msg.id) }, { again: msg.id });
  };

  // "Continue where it stopped" — a new run on this chat that picks up the reply the app
  // closing cut off; the server reads that saved turn (what was done, what is left) itself.
  const continueRun = (msg: ChatMessage) => {
    if (!msg.runId) return;
    void sendRun(RESUME_MESSAGE, { ...options("chat", []), resumeRunId: msg.runId });
  };

  /** This chat's site is gone: the same message, in a new chat. Its words, files and references stay in the box. */
  const startOver = () => {
    const unsent = chat.messages.find((m) => m.localError);
    const asked = unsent ? chat.questionFor(unsent.id) : null;
    const refs = unsent ? (retryExtras(chat.messages, unsent.id).references ?? []) : [];
    if (!newChat()) return;
    setCarry((n) => n + 1);
    // One that was tried again is in the chat, not in the box.
    if (asked) setFill((f) => ({ text: asked, nonce: (f?.nonce ?? 0) + 1, keep: true }));
    if (refs.length) setReferences((now) => (now.length ? now : refs));
  };

  const pickCapability = (prompt: string) =>
    setFill((f) => ({ text: isOpenPrompt(prompt) ? openPromptText(prompt) : prompt, nonce: (f?.nonce ?? 0) + 1 }));

  /* ---------------------------------------------------------------- the property, as text */

  const currentScope = scopeOfProperty(selected?.siteUrl);
  const placeOf = useCallback((scope: string) => placeName(scope, properties), [properties]);
  const selectedName = selected ? placeOf(currentScope) : null;
  // A saved conversation stays with the property it started on, whatever the header shows now.
  // Its history row says which Brain it is filed in (General included); a chat not listed yet
  // falls back on the property label the server saved with it.
  const rowScope = chat.conversationId ? rows.find((r) => r.query === chat.conversationId)?.scope : undefined;
  const filed = chatPlace(chat, rowScope, properties);
  const pinnedScope = filed ? filed.scope : null;
  const pinnedElsewhere = pinnedScope !== null && pinnedScope !== currentScope;
  const pinnedName = filed ? filed.name : null;
  const composerLabel = pinnedName ?? selectedName;
  const composerTitle = pinnedElsewhere
    ? `This chat stays with ${pinnedName}, where it started. The header now shows ${selectedName ?? "no property"} — start a new chat to ask about it.`
    : "The property this chat is about. Change it with the property picker.";

  const conversations = useMemo(
    () =>
      filterChats(rows, currentScope, allProperties).map((r) => ({
        id: r.query,
        title: r.title || r.query,
        subtitle: r.subtitle ?? undefined,
        createdAt: r.createdAt,
        scope: r.scope,
      })),
    [rows, currentScope, allProperties],
  );
  // The rail's search looks in the messages too, on the server: the header property's chats, or
  // every chat with "All properties". A new function when either changes, so the rail asks again.
  const searchChats = useCallback(
    (q: string, signal: AbortSignal) => searchChatRows(q, { property: selected?.siteUrl ?? null, all: allProperties }, { signal }),
    [selected?.siteUrl, allProperties],
  );

  const running = useMemo(() => {
    const ids = new Set(runningIds);
    if (chat.busy && chat.conversationId) ids.add(chat.conversationId);
    else if (chat.conversationId) ids.delete(chat.conversationId);
    return ids;
  }, [runningIds, chat.busy, chat.conversationId]);

  /* ---------------------------------------------------------------- rename and delete */

  // The open chat was deleted: leave it for an empty chat once nothing on it waits for the user
  // (the delete stopped its run on the server, so a waiting card clears as soon as that lands).
  const [leavingDeleted, setLeavingDeleted] = useState<string | null>(null);
  useEffect(() => {
    if (!leavingDeleted) return;
    if (chat.conversationId !== leavingDeleted) setLeavingDeleted(null);
    else if (!chat.needsAnswer && newChat()) {
      setReferences([]);
      setLeavingDeleted(null);
    }
  }, [leavingDeleted, chat.conversationId, chat.needsAnswer, newChat]);

  const removeChat = async (id: string): Promise<boolean> => {
    const ok = await deleteChat(id, rows.find((r) => r.query === id)?.id ?? null);
    if (!ok) return false;
    setRows((now) => now.filter((r) => r.query !== id));
    if (id === chat.conversationId) setLeavingDeleted(id);
    void loadHistory();
    return true;
  };

  const renameChatTo = async (id: string, title: string): Promise<string | null> => {
    const failed = await renameChat(id, title);
    if (failed) return failed;
    setRows((now) => now.map((r) => (r.query === id ? { ...r, title: cleanChatTitle(title) } : r)));
    // The header shows the open chat's title as it was read: read it again.
    if (id === chat.conversationId && !chat.busy) void openConversation(id);
    void loadHistory();
    return null;
  };

  /* ---------------------------------------------------------------- the layout */

  const [areaRef, areaW] = useWidth();
  const savedPanelW = usePanelWidth();
  const [draggedW, setDraggedW] = useState<number | null>(null);
  /** What's open beside the chat, and the last thing that was, to open again. */
  const [beside, setBeside] = useState<RunArtifact | null>(null);
  const [lastBeside, setLastBeside] = useState<RunArtifact | null>(null);
  const [full, setFull] = useState(false);
  /** The chat list over the chat, where there's no room beside it. */
  const [drawer, setDrawer] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement>(null);

  // Another chat's files aren't this one's.
  const [besideChat, setBesideChat] = useState(chat.conversationId);
  if (besideChat !== chat.conversationId) {
    setBesideChat(chat.conversationId);
    // A new chat gets its id once it's saved. It's still the same chat.
    if (besideChat !== null) {
      setBeside(null);
      setLastBeside(null);
      setFull(false);
    }
  }

  const width = areaW || 1192;
  const narrow = width < NARROW;
  const panelMax = Math.max(PANEL_MIN, width - 380);
  const panelW = Math.max(PANEL_MIN, Math.min(panelMax, draggedW ?? savedPanelW));
  const filled = !!beside && (full || narrow);
  const left = width - (beside && !filled ? panelW : 0);
  const listFits = !narrow && left - LIST_W >= CHAT_MIN;
  const listShown = !filled && (listFits ? historyOpen : drawer);
  const listOver = listShown && !listFits;
  const roomy = left - (listFits && historyOpen ? LIST_W : 0) >= NARROW;

  const openBeside = (artifact: RunArtifact) => {
    if (!beside) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBeside(artifact);
    setLastBeside(artifact);
    setDrawer(false);
  };
  const closeBeside = () => {
    setBeside(null);
    setFull(false);
    requestAnimationFrame(() => opener.current?.isConnected && opener.current.focus({ preventScroll: true }));
  };
  // Over the chat, the list takes the focus, so the keyboard can use it and Escape can close it.
  useEffect(() => {
    if (listOver) list.current?.querySelector<HTMLElement>("button")?.focus();
  }, [listOver]);
  const hideList = () => {
    if (listFits) setHistoryOpen(false);
    else setDrawer(false);
    // The button that shows it again has taken the place of the one just pressed.
    requestAnimationFrame(() => showList.current?.focus());
  };
  const showList = useRef<HTMLButtonElement>(null);

  const isNew = chat.messages.length === 0 && !chat.opening;
  const lastReply = chat.messages.findLast((m) => m.role === "assistant");
  const lastView = lastReply ? chat.viewOf(lastReply) : null;
  const writing = appearing || (!!lastView && isWorking(lastView.status));

  const jump = () => {
    // A script's smooth scroll ignores the OS setting. Asked for less motion, it jumps.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    thread.toEnd({ behavior: still ? "auto" : "smooth" });
  };

  return (
    <>
      <Frame flush>
        <div ref={areaRef} className="relative flex min-h-0 flex-1">
          {listOver && (
            <button type="button" tabIndex={-1} aria-label="Close the chat list" onClick={hideList} className="absolute inset-0 z-30 cursor-default bg-bg/60" />
          )}
          {listShown && (
            <aside
              ref={list}
              aria-label="Chats"
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !listOver || e.defaultPrevented) return;
                e.preventDefault();
                hideList();
              }}
              className={listOver ? "absolute inset-y-0 left-0 z-40 shadow-xl" : "shrink-0"}
            >
              <ChatSidebar
                conversations={conversations}
                activeId={chat.conversationId}
                loading={historyState === "loading"}
                failed={historyState === "error"}
                propertyName={selectedName ?? "General"}
                allProperties={allProperties}
                runningIds={running}
                placeOf={placeOf}
                onToggleAll={() => {
                  const next = !allProperties;
                  setAllProperties(next);
                  writePref(ALL_PROPERTIES_PREF, next ? "1" : "0");
                }}
                onRetry={() => void loadHistory()}
                onSelect={(id) => {
                  setDrawer(false);
                  // The open chat is already live here; reading it again would only flicker.
                  if (id === chat.conversationId) return;
                  void openConversation(id);
                }}
                onNew={() => {
                  setDrawer(false);
                  // Refused while the reply waits for an answer: the notice says so, the chips stay.
                  if (newChat()) setReferences([]);
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                onCollapse={hideList}
                onRename={renameChatTo}
                onDelete={removeChat}
                search={searchChats}
              />
            </aside>
          )}

          <section aria-label="Chat" className={`flex min-w-0 flex-1 flex-col bg-panel ${filled ? "invisible" : ""}`}>
            <ChatHeader
              avatar={avatar}
              model={model}
              title={chat.title}
              place={chat.messages.length ? composerLabel : null}
              historyOpen={listShown && !listOver}
              showHistory={showList}
              onShowHistory={() => (listFits ? setHistoryOpen(true) : setDrawer(true))}
              actions={
                <>
                  {chat.conversationId && chat.messages.length > 0 && (
                    <ChatExportMenu conversationId={chat.conversationId} disabled={chat.busy || chat.opening} />
                  )}
                  {!beside && lastBeside && (
                    <button
                      type="button"
                      onClick={() => openBeside(lastBeside)}
                      aria-label={`Open ${lastBeside.title} again`}
                      title={`Open ${lastBeside.title} again`}
                      className="rn-btn rn-btn-quiet rn-btn-icon"
                    >
                      <PanelRight className="size-4!" aria-hidden />
                    </button>
                  )}
                </>
              }
            />

            {chat.notice && (
              <Banner alert onClose={chat.dismissNotice} action={chat.offerNewChat ? { label: "Start a new chat", run: startOver } : undefined}>
                {chat.notice}
              </Banner>
            )}
            {chat.waitingElsewhere && (
              <WaitingElsewhereNotice
                title={chat.waitingElsewhere.title}
                onOpen={() => void openConversation(chat.waitingElsewhere!.conversationId)}
              />
            )}
            {handoffNote && <Banner onClose={() => setHandoffNote(null)}>{handoffNote}</Banner>}

            {/* A waiting card's sticky buttons reach over the scroll box's own bottom padding (--chat-pad-b).
                The padding is on the column inside, so there's none to reach over: any more, and they'd
                hang below the edge. scroll-pb keeps what's focused or scrolled to above them (./ChoiceCard). */}
            <div
              ref={thread.ref}
              onScroll={thread.onScroll}
              tabIndex={0}
              role="region"
              aria-label="Conversation"
              className="min-h-0 flex-1 scroll-pb-20 overflow-x-hidden overflow-y-auto overscroll-contain [--chat-pad-b:0px] [scrollbar-gutter:stable_both-edges] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
            >
              {/* A reading column: across a wide window, a line of an answer ran past 120 characters. */}
              <div className="mx-auto flex min-h-full max-w-[784px] flex-col px-5 pt-7 pb-5">
                {chat.opening && chat.messages.length === 0 ? (
                  <p role="status" className="m-auto text-[13px] text-ink2">
                    Opening the chat…
                  </p>
                ) : isNew ? (
                  <div className="mt-auto flex flex-col gap-2 pb-1">
                    <Mascot size={36} state="idle" decorative className="mb-1.5" />
                    <h2 className="text-2xl leading-8 font-semibold text-ink">What can I do for {selectedName ?? "your site"}?</h2>
                    <p className="max-w-[62ch] text-[14px] leading-[22px] text-ink2">
                      I can run RanknestAI&apos;s tools on your data and hand you the result: a report, a spreadsheet, a doc. Pick one to
                      start, or just ask.
                    </p>
                  </div>
                ) : (
                  <MessageList
                    messages={chat.messages}
                    avatar={avatar}
                    viewOf={chat.viewOf}
                    activeRunId={chat.activeRunId}
                    busy={chat.busy}
                    fresh={thread.fresh}
                    onStop={() => void chat.stop()}
                    onConfirm={(runId, confirmId, approve) => void chat.confirm(runId, confirmId, approve)}
                    onChoose={(runId, choiceId, values) => void chat.choose(runId, choiceId, values)}
                    onRetry={retry}
                    onContinue={continueRun}
                    onBeside={openBeside}
                    scope={pinnedScope ?? currentScope}
                  />
                )}
              </div>
            </div>

            <div className="relative z-[5] shrink-0 px-[calc(1.25rem+var(--chat-gutter,0px))] pb-1.5">
              {/* The conversation fades out just above the box. Not under a waiting card, whose buttons sit there. */}
              {!isNew && !chat.needsAnswer && (
                <div aria-hidden className="pointer-events-none absolute right-3.5 bottom-full left-0 h-9 bg-linear-to-t from-panel to-transparent" />
              )}
              {/* Not over a tall card being read, either. */}
              {!isNew && thread.below && !thread.cards.holding && (
                <div className="pointer-events-none absolute inset-x-0 bottom-full flex justify-center pb-3.5">
                  <button
                    type="button"
                    onClick={jump}
                    aria-label={writing ? "Go to the latest text. It's still being written." : "Go to the end"}
                    title={writing ? "Go to the latest text" : "Go to the end"}
                    className="pointer-events-auto flex size-[38px] cursor-pointer items-center justify-center gap-[3px] rounded-full border border-line2 bg-raise text-ink shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
                  >
                    {writing ? (
                      <>
                        <span aria-hidden className="chat-dot" />
                        <span aria-hidden className="chat-dot" />
                        <span aria-hidden className="chat-dot" />
                      </>
                    ) : (
                      <ArrowDown className="size-[18px]" aria-hidden />
                    )}
                  </button>
                </div>
              )}
              <Composer
                above={
                  // The plan's own line still says when it can't answer (signed out, not installed);
                  // its old "no live tools" line is out of date now that runs use tools on every plan.
                  isPlanSource(provider) ? (
                    <div className="empty:hidden [&>[data-plan-notice=claude-no-tools]]:hidden">
                      <PlanChatNotice source={provider} />
                    </div>
                  ) : null
                }
                foot={provider === "claude" ? CLAUDE_SLOWER : undefined}
                roomy={roomy}
                tall={isNew}
                references={references}
                conversations={rows.map((r) => ({ id: r.query, title: r.title || r.query }))}
                toolsAvailable
                running={chat.busy}
                memoriesOn={memoriesOn}
                memoryConfigured={memory.configured}
                memoryLabel={pinnedElsewhere && pinnedName ? pinnedName : memory.brainLabel}
                kbAvailable={memory.embeddingsConfigured}
                webSearchOn={webSearchOn}
                kbOn={kbOn}
                model={model}
                models={models}
                modelsLoading={modelsLoading}
                propertyLabel={composerLabel}
                propertyTitle={composerTitle}
                propertyPinned={pinnedElsewhere}
                fill={fill}
                conversationId={chat.conversationId}
                chatKey={chat.chatKey}
                carry={carry}
                page={keptPage?.title ?? null}
                onRemovePage={() => setKept(null)}
                onSend={handleSend}
                onStop={() => void chat.stop()}
                onAddTool={(tool) =>
                  setReferences((prev) =>
                    prev.some((r) => r.type === "tool" && r.name === tool.name)
                      ? prev
                      : [...prev, { type: "tool", name: tool.name, label: tool.label }],
                  )
                }
                onAddConversation={(conversation) =>
                  setReferences((prev) =>
                    prev.some((r) => r.type === "conversation" && r.id === conversation.id)
                      ? prev
                      : [...prev, { type: "conversation", id: conversation.id, title: conversation.title }],
                  )
                }
                onRemoveReference={(index) => setReferences((prev) => prev.filter((_, i) => i !== index))}
                onToggleMemories={() => {
                  const next = !memoriesOn;
                  setMemoriesOn(next);
                  writePref(PREF.memory, next ? "1" : "0");
                }}
                onToggleWebSearch={() => {
                  const next = !webSearchOn;
                  setWebSearchOn(next);
                  writePref(PREF.web, next ? "1" : "0");
                }}
                onToggleKb={() => {
                  const next = !kbOn;
                  setKbOn(next);
                  writePref(PREF.kb, next ? "1" : "0");
                }}
                onModel={pickModel}
                onRefreshModels={() => void loadModels(provider, true)}
              />
            </div>

            {/* A new chat has its box in the middle, with starters under it. Once there's a message, this
                closes and the box moves to the bottom. */}
            <div
              inert={!isNew}
              className={`min-h-0 basis-0 transition-[flex-grow] duration-300 ease-out motion-reduce:transition-none ${isNew ? "grow-[1.35] overflow-y-auto" : "grow-0 overflow-hidden"}`}
            >
              {isNew && (
                <div className="px-(--chat-gutter,0px)">
                  <div className="mx-auto max-w-[784px] px-5 pt-3 pb-6">
                    <Starters property={selectedName} onPick={pickCapability} />
                  </div>
                </div>
              )}
            </div>
          </section>

          {beside && !filled && (
            <PanelGrip
              width={panelW}
              min={PANEL_MIN}
              max={panelMax}
              onWidth={(w) => {
                setDraggedW(w);
                writePref(PANEL_PREF, String(w));
              }}
            />
          )}
          {beside && (
            <div className={filled ? "absolute inset-0 z-20" : "min-h-0 shrink-0"} style={filled ? undefined : { width: panelW }}>
              <SidePanel
                key={beside.id}
                artifact={beside}
                kind={kindWord(beside)}
                scope={pinnedScope ?? currentScope}
                full={filled}
                canFill={!narrow}
                onFull={setFull}
                onClose={closeBeside}
              />
            </div>
          )}
        </div>
      </Frame>

      {/* Outside the frame, so nothing around it can change where it sits. */}
      <ChatSettings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        systemPrompt={systemPrompt}
        onSystemPrompt={(value) => {
          setSystemPrompt(value);
          writePref(PREF.system, value);
        }}
        avatar={avatar}
        onAvatar={(id) => {
          setAvatar(id);
          writePref(PREF.avatar, id);
        }}
        model={model}
        models={models}
        modelsLoading={modelsLoading}
        onModel={pickModel}
        onRefreshModels={() => void loadModels(provider, true)}
        memory={memory}
      />
    </>
  );
}
