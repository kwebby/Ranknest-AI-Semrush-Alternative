"use client";

import { cutText } from "@/components/aichat/answerText";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Brain,
  Globe,
  History,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Minus,
  Pin,
  Square,
  SquarePen,
  X,
  type LucideIcon,
} from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { AssistantAvatar, DEFAULT_AVATAR, ToolIcon } from "@/components/aichat/avatars";
import { capabilities, isOpenPrompt, openPromptText } from "@/components/aichat/capabilities";
import { useAppearing } from "@/components/aichat/ChatAnswer";
import { isWorking } from "@/components/aichat/runState";
import { useThreadScroll } from "@/components/aichat/threadScroll";
import { ALL_PROPERTIES_PREF, chatPlace, filterChats, loadChatRows, placeName, scopeOfProperty, type ChatRow } from "@/components/aichat/chatList";
import { useChatRun } from "@/components/aichat/ChatRunProvider";
import { MessageList, WaitingElsewhereNotice } from "@/components/aichat/Messages";
import { filesFromClipboard, retryExtras, useAttachments } from "@/components/aichat/attachments";
import { AttachButton, AttachmentTray, DropOverlay, sendHeldReason, useFileDrop } from "@/components/aichat/AttachmentTray";
import { readPageContext, usePageContext } from "@/components/aichat/pageContext";
import type { ChatAttachment } from "@/lib/ai/attachments/types";
import { TEXT_BUTTON } from "@/components/aichat/tone";
import { activeRuns } from "@/components/aichat/runClient";
import { ModelPicker } from "@/components/aichat/ModelPicker";
import { brainName, type ChatMessage, type ChatModel, type SendOptions } from "@/components/aichat/types";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/ai/chat";
import { RESUME_MESSAGE } from "@/lib/ai/agent/protocol";
import { isAppPath } from "@/lib/http/appPath";
import type { AiSourceId } from "@/components/settings/api";
import { PlanChatNotice, listSourceModels, readAiChoice } from "@/components/settings/plans/chat";
import { chooseChatModel, isPlanSource } from "@/components/settings/plans/logic";
import {
  HEADER_BUTTON,
  PANEL_MOTION,
  PANEL_POS,
  PANEL_SURFACE,
  keepKeysInPanel,
  panelLayer,
  panelShown,
  shortcut,
} from "./frame";
import {
  appendBlock,
  chatTitle,
  isOpenStarter,
  openStarterText,
  pageStarters,
  takeSeeds,
  timeAgo,
  type DockSeed,
} from "./logic";
import "@/components/aichat/chat.css";

/**
 * The mini chat: AI Chat in a docked panel, on every page.
 *
 * It is not a second chat. It shows and drives the same conversation as /ai/chat through
 * ChatRunProvider (mounted in the app layout): one server-side run, one saved conversation, the
 * same events on both. A reply started on the AI chat page carries on here when the user moves
 * to another page, and one started here is there when they open AI chat. The server saves the
 * conversation; nothing here does, so there is no second writer to catch up with).
 *
 * Preferences are the same localStorage keys AI Chat reads (seofy.chat.*), and the model is
 * resolved the way AiChatView resolves it on mount (the remembered pick, else Settings' provider
 * + model) — re-read whenever the panel opens, the window comes back, or the page changes under
 * an open panel. The panel stays mounted for the whole session, so reading them once would leave
 * it on an old provider after Settings changed (and send one provider's model id to another).
 *
 * A saved conversation belongs to the property its first turn was sent with (the server pins
 * it), whatever the header shows now; the header line says which, instead of offering a second
 * picker. Recent chats list the header property's chats, with "All properties" to see every one.
 *
 * "Ask AI" on a table row (components/actions/rowActions.ts) arrives through the dock as a seed:
 * the question goes into the composer — the whole of an empty one, after a blank line when
 * something is typed — with the caret at its end. It is never sent for the user, and it
 * arrives even while a reply is being worked on.
 *
 * A message the provider refuses (a reply still working, the chat still opening) goes back into
 * the composer with the provider's one-line reason above it — typed text is never thrown away.
 */

const MAX_CHARS = 4000;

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

/* ------------------------------------------------------------------ small parts */

const STARTER = "rn-btn h-auto min-h-[34px] justify-start px-3 py-[7px] text-left font-normal whitespace-normal";

function Toggle({
  icon: Icon,
  label,
  title,
  on,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  title: string;
  on: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={on}
      aria-label={label}
      title={title}
      className={`rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon ${on ? "bg-tint text-acc-ink hover:bg-tint hover:text-acc-ink" : ""}`}
    >
      <Icon aria-hidden />
    </button>
  );
}

function ChatRowButton({
  row,
  active,
  running,
  disabled,
  place,
  onOpen,
}: {
  row: ChatRow;
  active: boolean;
  running: boolean;
  disabled: boolean;
  place: string | null;
  onOpen: () => void;
}) {
  const meta = [running ? "Working…" : row.subtitle, timeAgo(row.createdAt)].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      aria-current={active ? "true" : undefined}
      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-[7px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc disabled:cursor-default ${
        active ? "bg-raise" : "hover:bg-raise disabled:hover:bg-transparent"
      }`}
    >
      {running ? (
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-acc-ink motion-reduce:animate-none" aria-hidden />
      ) : (
        <MessageSquare className="size-3.5 shrink-0 text-ink3" aria-hidden />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium text-ink">{row.title || "Untitled chat"}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-ink2">
          <span className="truncate">{meta}</span>
          {place && (
            <span className="flex min-w-0 shrink items-center gap-1">
              <SiteIcon site={place} size={12} untrusted />
              <span className="truncate">{place}</span>
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/* ------------------------------------------------------------------ panel */

export function MiniChatPanel({
  open,
  overModal = false,
  seeds,
  onSeedsTaken,
  onMinimise,
}: {
  /** Visible. The panel stays mounted while minimised; the run lives in ChatRunProvider either way. */
  open: boolean;
  /** Drawn above the app's modals (frame.ts panelLayer). */
  overModal?: boolean;
  /** Questions sent with "Ask AI", in order; the ones not taken yet go into the composer. */
  seeds?: readonly DockSeed[];
  /** Everything up to this nonce is in the composer — the dock can let go of it. */
  onSeedsTaken?: (nonce: number) => void;
  onMinimise: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const { properties, selected, loading: propertyLoading, whenLoaded } = useProperty();
  const chat = useChatRun();
  const busy = chat.busy;

  // Preferences — AI Chat's, from the same keys.
  const [provider, setProvider] = useState<AiSourceId>("openrouter");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<ChatModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [memoryOn, setMemoryOn] = useState(true);
  const [webOn, setWebOn] = useState(false);
  const [kbOn, setKbOn] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [avatar, setAvatar] = useState(DEFAULT_AVATAR);
  const [memory, setMemory] = useState({ loaded: false, configured: false, embeddingsConfigured: false, brainLabel: "" });
  const [text, setText] = useState("");

  // Recent chats.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<{ state: "idle" | "loading" | "ready" | "error"; rows: ChatRow[] }>({
    state: "idle",
    rows: [],
  });
  const [allProperties, setAllProperties] = useState(false);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const thread = useThreadScroll({ messages: chat.messages, views: chat.views, conversationId: chat.conversationId });
  const { shown: threadShown } = thread;
  const appearing = useAppearing();

  /* ---------------------------------------------------------------- preferences */

  const applyPrefs = useCallback(() => {
    const mem = readPref(PREF.memory);
    setMemoryOn(mem ? mem === "1" : true);
    const web = readPref(PREF.web);
    setWebOn(web ? web === "1" : false);
    const kb = readPref(PREF.kb);
    setKbOn(kb ? kb === "1" : false);
    setSystemPrompt(readPref(PREF.system) || DEFAULT_SYSTEM_PROMPT);
    setAvatar(readPref(PREF.avatar) || DEFAULT_AVATAR);
    setAllProperties(readPref(ALL_PROPERTIES_PREF) === "1");
    // The model is not taken from here: resolveModel checks a remembered pick against the active
    // source's list (an OpenRouter id is never sent to a plan) and runs wherever this does.
  }, []);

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

  const modelsRef = useRef(models);
  modelsRef.current = models;
  /** The provider `models` was listed for; null until the first read. */
  const modelsFor = useRef<AiSourceId | null>(null);
  const envToken = useRef(0);

  // Model defaulting exactly as AiChatView: the remembered pick (when the active source lists
  // it), else Settings → AI model (its source and model), else the source's first model or a
  // plan's default. Called on every open, window focus and page change — AiChatView re-reads on
  // every mount, and this panel never remounts.
  const resolveModel = useCallback(async () => {
    const token = ++envToken.current;
    let env: { provider: AiSourceId; model: string } | null = null;
    try {
      const choice = await readAiChoice();
      env = { provider: choice.source, model: choice.model };
    } catch {
      // Unreachable for a moment: keep what the last read resolved. Only the first read falls
      // back like AiChatView does (OpenRouter, its first model).
      if (modelsFor.current) return;
    }
    if (token !== envToken.current) return;
    const nextProvider = env?.provider ?? "openrouter";
    const envModel = env?.model ?? "";
    const stored = readPref(PREF.model);
    setProvider(nextProvider);
    let list = modelsFor.current === nextProvider ? modelsRef.current : [];
    setModel(chooseChatModel({ source: nextProvider, stored, envModel, list }));
    // The list belongs to a provider: a switch in Settings needs the new one's (and the old one's
    // must not stay on offer if that load fails). An empty list — no key yet — is asked again,
    // since the key may have been added since.
    if (modelsFor.current !== nextProvider || !list.length) {
      if (modelsFor.current !== nextProvider) setModels([]);
      list = await loadModels(nextProvider);
      if (token !== envToken.current) return;
      modelsFor.current = nextProvider;
      setModel(chooseChatModel({ source: nextProvider, stored, envModel, list }));
    }
  }, [loadModels]);

  // Another window of the app changed a preference.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key?.startsWith("seofy.chat.")) return;
      applyPrefs();
      if (e.key === PREF.model) void resolveModel();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [applyPrefs, resolveModel]);

  const selectedSiteUrl = selected?.siteUrl ?? "";
  const loadMemory = useCallback(async () => {
    try {
      const json = (await fetch(`/api/ai/chat/memory?${new URLSearchParams({ property: selectedSiteUrl })}`).then((r) =>
        r.json(),
      )) as { configured?: boolean; embeddingsConfigured?: boolean; brain?: { label?: string } };
      setMemory({
        loaded: true,
        configured: !!json.configured,
        embeddingsConfigured: !!json.embeddingsConfigured,
        brainLabel: json.brain?.label ?? "",
      });
    } catch {
      // Unknown is not "off": leave the toggles usable and let the server decide.
    }
  }, [selectedSiteUrl]);

  useEffect(() => {
    void loadMemory();
  }, [loadMemory]);

  /* ---------------------------------------------------------------- recent chats */

  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(new Set());
  const loadHistory = useCallback(async () => {
    setHistory((h) => ({ ...h, state: "loading" }));
    try {
      const rows = await loadChatRows(20);
      setHistory({ state: "ready", rows });
    } catch {
      setHistory((h) => ({ ...h, state: "error" }));
    }
    // Chats whose run is still working get a spinner (an unreachable server just shows none).
    setRunningIds(new Set((await activeRuns()).map((r) => r.conversationId)));
  }, []);

  // A run that ends (or a chat the server just saved) changes the list — when it is on screen.
  const listShown = historyOpen || chat.messages.length === 0;
  useEffect(() => {
    if (open && listShown) void loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.historyVersion]);

  /** Pick up what may have changed elsewhere: preferences and Settings' model. */
  const refresh = useCallback(() => {
    applyPrefs();
    void resolveModel();
  }, [applyPrefs, resolveModel]);

  // Each time the panel comes up: refresh, then put the caret in the composer.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      refresh();
      void loadHistory();
      requestAnimationFrame(() => {
        // A card still waiting is what the user came back for: its top, not the end below it.
        threadShown();
        taRef.current?.focus();
      });
    }
    if (!open && wasOpen.current) setHistoryOpen(false);
    wasOpen.current = open;
  }, [open, refresh, loadHistory, threadShown]);

  // Back from another window or app while open: Settings may have moved on there.
  useEffect(() => {
    if (!open) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [open, refresh]);

  // The panel stays open across navigation, and Settings is a page like any other: leaving it is
  // when a model or provider change there has to reach the panel.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    if (open) void resolveModel();
  }, [pathname, open, resolveModel]);

  // A finished reply may have remembered something.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && memoryOn) void loadMemory();
    wasBusy.current = busy;
  }, [busy, memoryOn, loadMemory]);

  /* ---------------------------------------------------------------- scrolling */

  const jumpToLatest = () => {
    // A script's smooth scroll ignores the OS setting; asked for less motion, it jumps.
    const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    thread.toEnd({ behavior: still ? "auto" : "smooth" });
  };

  // Plain <a href> links into the app (old saved replies, a model's own links) go through the
  // router, so following one keeps this panel — and the reply — where they are instead of
  // reloading the app. Files and API paths are left alone: they are not pages.
  const routeInternalLinks = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest("a");
    if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
    const href = a.getAttribute("href");
    if (!href) return;
    let url: URL;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return;
    }
    if (url.origin !== window.location.origin || url.pathname.startsWith("/api/")) return;
    // "/.//evil.example" is this origin with the path "//evil.example": pushed as written, that
    // path is a protocol-relative link to another site. Such a link keeps the browser's own click.
    const to = `${url.pathname}${url.search}${url.hash}`;
    if (!isAppPath(to)) return;
    e.preventDefault();
    router.push(to);
  };

  /* ---------------------------------------------------------------- sending */

  const reasoning = !!models.find((m) => m.id === model)?.reasoning;

  /*
   * Files (paperclip, drop, paste) upload to this chat at once, and "Include this page" sends
   * what the page under the panel exposes (components/aichat/pageContext.ts) — off by default, off
   * again after each message and on every page change, so a page only goes when the user says so.
   */
  /** Changes as a new chat takes the files in the box along. */
  const [carry, setCarry] = useState(0);
  const files = useAttachments(chat.conversationId, { chatKey: chat.chatKey, carry });
  const { dragging, handlers: dropHandlers } = useFileDrop(files.add, open);
  const held = sendHeldReason(files);
  const pageContext = usePageContext();
  const [pageOn, setPageOn] = useState(false);
  const pageFor = useRef(pathname);
  if (pageFor.current !== pathname) {
    pageFor.current = pathname;
    if (pageOn) setPageOn(false);
  }
  const pageIncluded = pageOn && !!pageContext;

  /** Resolves false when nothing was sent (refused, or nothing to send): the caller keeps the words. */
  const handleSend = async (
    raw: string,
    extra: Partial<Pick<SendOptions, "attachments" | "references" | "draftConversationId">> & { withPage?: boolean; again?: string } = {},
  ): Promise<boolean> => {
    const prompt = raw.trim();
    if ((!prompt && !extra.attachments?.length) || busy) return false;
    // SendOptions exactly as AiChatView builds them (no new "@" references from this composer —
    // the assistant picks its own tools). The page is read now, as it is at the moment of sending.
    return chat.send(
      prompt,
      {
        attachments: extra.attachments,
        draftConversationId: extra.draftConversationId,
        pageContext: extra.withPage ? readPageContext() : null,
        surface: "dock",
        provider,
        model,
        property: selected?.siteUrl ?? null,
        propertyLabel: selected?.displayName ?? null,
        references: extra.references ?? [],
        systemPrompt,
        useMemory: memoryOn,
        webSearch: webOn,
        useKb: kbOn && memory.embeddingsConfigured,
        reasoning,
      },
      {
        again: extra.again,
        // A new chat's first message goes with the header picker's property, even while the
        // list loads, as on the chat page: with none, the chat was filed in General.
        late: !chat.conversationId && propertyLoading ? () => whenLoaded().then((p) => ({ property: p?.siteUrl ?? null, propertyLabel: p?.displayName ?? null })) : undefined,
      },
    );
  };

  // Every way of sending or stopping puts the caret back in the composer. Focus left on a
  // clicked button (or dropped to <body> when a starter unmounts) sends the next keys to the
  // page — and to the board shortcuts of the planner or AI Flow underneath the panel.
  const canSend = (!!text.trim() || files.ready.length > 0) && !held && !chat.opening;
  const submit = () => {
    const value = text;
    if (!canSend || busy) return;
    setText("");
    taRef.current?.focus();
    const settle = files.handOver();
    void handleSend(value, { attachments: files.ready, draftConversationId: files.draftId, withPage: pageIncluded }).then((ok) => {
      const sameChat = settle(ok);
      // Refused: all of the words come back, before anything typed since; files and the page stay.
      if (!ok) setText((now) => (now.trim() ? `${value}\n\n${now}` : value));
      else if (sameChat) setPageOn(false);
    });
  };

  const putInComposer = (value: string) => {
    setText(cutText(value, MAX_CHARS));
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  };

  const pickStarter = (starter: string) => {
    if (isOpenStarter(starter)) return putInComposer(openStarterText(starter));
    void handleSend(starter).then((ok) => ok || putInComposer(starter));
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const retry = (msg: ChatMessage) => {
    const question = chat.questionFor(msg.id);
    if (question === null || busy) return;
    void handleSend(question, { ...retryExtras(chat.messages, msg.id), again: msg.id });
    requestAnimationFrame(() => taRef.current?.focus());
  };

  // "Continue where it stopped" on a reply the app closing cut off, as on the chat page.
  const continueRun = (msg: ChatMessage) => {
    if (!msg.runId || busy) return;
    void chat.send(RESUME_MESSAGE, {
      surface: "dock",
      provider,
      model,
      property: selected?.siteUrl ?? null,
      propertyLabel: selected?.displayName ?? null,
      references: [],
      systemPrompt,
      useMemory: memoryOn,
      webSearch: webOn,
      useKb: kbOn && memory.embeddingsConfigured,
      reasoning,
      resumeRunId: msg.runId,
    });
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const onStop = () => {
    void chat.stop();
    taRef.current?.focus();
  };

  /* ---------------------------------------------------------------- header actions */

  const startNew = () => {
    setHistoryOpen(false);
    // A run still working keeps going on the server; its chat stays in Recent chats. One waiting
    // for an answer keeps the panel on its question: the notice says why, nothing else changes.
    if (!chat.newChat()) return;
    void loadHistory();
    requestAnimationFrame(() => taRef.current?.focus());
  };

  /** This chat's site is gone: the same message, in a new chat. Its words and files stay in the box. */
  const startOver = () => {
    const unsent = chat.messages.find((m) => m.localError);
    const asked = unsent ? chat.questionFor(unsent.id) : null;
    if (!chat.newChat()) return;
    setCarry((n) => n + 1);
    // One that was tried again is in the chat, not in the box.
    if (asked) setText((now) => (now.trim() ? `${asked}\n\n${now}` : asked));
    void loadHistory();
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const openRow = async (row: ChatRow) => {
    if (row.query === chat.conversationId) {
      setHistoryOpen(false);
      return;
    }
    // Refused while the open reply waits for an answer: the list closes, back onto that question.
    const waiting = chat.needsAnswer;
    const ok = await chat.openConversation(row.query);
    if (ok || waiting) {
      setHistoryOpen(false);
      if (ok) requestAnimationFrame(() => taRef.current?.focus());
    } else {
      void loadHistory();
    }
  };

  const toggleHistory = () => {
    if (!historyOpen) void loadHistory();
    setHistoryOpen((o) => !o);
  };

  useEffect(() => {
    if (!historyOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (historyRef.current?.contains(target) || historyButtonRef.current?.contains(target)) return;
      setHistoryOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [historyOpen]);

  // AI Chat opens the saved copy, so the link waits for the server to hold the chat (it saves
  // the question the moment a run starts).
  const canOpenFull = !!chat.conversationId;
  const openFull = () => {
    if (!chat.conversationId) return;
    router.push(`/ai/chat?c=${encodeURIComponent(chat.conversationId)}`);
    onMinimise();
  };

  const onPanelKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    keepKeysInPanel(e);
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (historyOpen) {
      setHistoryOpen(false);
      historyButtonRef.current?.focus();
      return;
    }
    onMinimise();
  };

  // Grow the composer with its text, up to about six lines.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 150)}px`;
  }, [text]);

  /* ---------------------------------------------------------------- rows sent with "Ask AI" */

  const takenSeed = useRef(0);
  const [caretToEnd, setCaretToEnd] = useState(0);

  // Into the composer, after whatever is typed there — and left for the user to send.
  useEffect(() => {
    const fresh = takeSeeds(seeds, takenSeed.current);
    if (fresh) {
      takenSeed.current = fresh.nonce;
      setText((t) => cutText(appendBlock(t, fresh.text), MAX_CHARS));
      setHistoryOpen(false);
      setCaretToEnd((n) => n + 1);
    }
    if (takenSeed.current && seeds?.some((s) => s.nonce <= takenSeed.current)) onSeedsTaken?.(takenSeed.current);
  }, [seeds, onSeedsTaken]);

  // Once the composer holds the text and has grown for it: caret at the end, and scrolled there.
  useEffect(() => {
    if (!caretToEnd) return;
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.scrollTop = ta.scrollHeight;
    });
  }, [caretToEnd]);

  /* ---------------------------------------------------------------- labels */

  const placeOf = useCallback((scope: string) => placeName(scope, properties), [properties]);
  const currentScope = scopeOfProperty(selected?.siteUrl);
  // Filed where its history row says (General included); else where the saved label points.
  const rowScope = chat.conversationId ? history.rows.find((r) => r.query === chat.conversationId)?.scope : undefined;
  const filed = chatPlace(chat, rowScope, properties);
  const pinnedScope = filed ? filed.scope : null;
  const scope = pinnedScope ?? currentScope;
  const place = filed ? filed.name : placeOf(scope);
  const pinnedElsewhere = pinnedScope !== null && pinnedScope !== currentScope;
  const placeTitle = pinnedElsewhere
    ? `This chat stays with ${place}, where it started. The header now shows ${placeOf(currentScope)} — start a new chat to ask about it.`
    : pinnedScope !== null
      ? `This chat is filed in ${brainName(place)}.`
      : `New chats are filed in ${brainName(place)} — the property picked in the header.`;
  const memoryLabel = pinnedElsewhere ? place : memory.brainLabel || place;
  const memoryUsable = !memory.loaded || memory.configured;
  const kbUsable = !memory.loaded || memory.embeddingsConfigured;
  const heading = chat.title || chatTitle(chat.messages) || "New chat";
  const starters = pageStarters(pathname);
  const caps = useMemo(() => capabilities(selected ? placeOf(currentScope) : null).slice(0, 4), [selected, placeOf, currentScope]);
  const rows = filterChats(history.rows, currentScope, allProperties);
  const recent = rows.filter((r) => r.query !== chat.conversationId).slice(0, 3);
  const running = (id: string) => (id === chat.conversationId ? busy : runningIds.has(id));
  const lastReply = chat.messages.findLast((m) => m.role === "assistant");
  const writing = appearing || (!!lastReply && isWorking(chat.viewOf(lastReply).status));

  return (
    <section
      data-dock-panel
      role="dialog"
      aria-label="AI chat"
      aria-hidden={!open}
      inert={!open}
      onKeyDown={onPanelKey}
      className={`${PANEL_POS} ${panelLayer(overModal)} ${PANEL_SURFACE} ${PANEL_MOTION} ${panelShown(open)} h-[600px] w-[400px] max-sm:h-[90dvh]`}
    >
      {/* header */}
      <header className="relative shrink-0 border-b border-line">
        <div className="flex items-center gap-1 pt-2 pr-2 pb-0.5 pl-3">
          <AssistantAvatar avatar={avatar} model={model} size={24} />
          <h2 className="ml-1.5 min-w-0 flex-1 truncate text-[13px] leading-[18px] font-semibold" title={heading}>
            {heading}
          </h2>
          <button
            ref={historyButtonRef}
            type="button"
            onClick={toggleHistory}
            aria-label="Recent chats"
            aria-expanded={historyOpen}
            aria-controls="minichat-history"
            title="Recent chats"
            className={`${HEADER_BUTTON} ${historyOpen ? "bg-raise text-ink" : ""}`}
          >
            <History aria-hidden />
          </button>
          <button
            type="button"
            onClick={startNew}
            disabled={!chat.messages.length && !chat.conversationId}
            aria-label="New chat"
            title={
              chat.needsAnswer
                ? "New chat — answer the question below first"
                : busy
                  ? "New chat — this reply keeps going and stays in Recent chats"
                  : "New chat"
            }
            className={HEADER_BUTTON}
          >
            <SquarePen aria-hidden />
          </button>
          <button
            type="button"
            onClick={openFull}
            disabled={!canOpenFull}
            aria-label="Open in AI Chat"
            title={canOpenFull ? "Open in AI Chat" : "Open in AI Chat — send a message first"}
            className={HEADER_BUTTON}
          >
            <Maximize2 aria-hidden />
          </button>
          <button
            type="button"
            onClick={onMinimise}
            aria-label="Minimise"
            title={`Minimise (${shortcut("J")})`}
            className={HEADER_BUTTON}
          >
            <Minus aria-hidden />
          </button>
        </div>
        <p title={placeTitle} className="flex min-w-0 items-center gap-1.5 pr-3.5 pb-2 pl-12 text-[11px] leading-4 text-ink2">
          {pinnedElsewhere && <Pin className="size-3 shrink-0" aria-hidden />}
          <SiteIcon site={place} size={14} untrusted />
          <span className="truncate">{pinnedElsewhere ? `Stays with ${place}` : place}</span>
        </p>

        {historyOpen && (
          <div
            ref={historyRef}
            id="minichat-history"
            role="group"
            aria-label="Recent chats"
            className="rn-pop absolute inset-x-2 top-full z-30 mt-1 max-h-[min(380px,60dvh)] gap-0 p-0"
          >
            <div className="flex items-center gap-2 pt-2 pr-2 pb-1.5 pl-3.5">
              <h3 className="text-xs font-semibold">Recent chats</h3>
              {history.state === "loading" && history.rows.length > 0 && (
                <LoaderCircle className="size-3 animate-spin text-ink3 motion-reduce:animate-none" aria-hidden />
              )}
              <button
                type="button"
                aria-pressed={allProperties}
                onClick={() => {
                  const next = !allProperties;
                  setAllProperties(next);
                  writePref(ALL_PROPERTIES_PREF, next ? "1" : "0");
                }}
                title={allProperties ? "Showing chats about every property" : `Showing chats about ${placeOf(currentScope)}`}
                className="rn-chip ml-auto h-[26px]"
              >
                All properties
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
              {history.state === "loading" && history.rows.length === 0 && (
                <div className="flex flex-col gap-3 p-2" role="status" aria-label="Loading recent chats">
                  {[75, 60, 85, 50].map((w) => (
                    <div key={w} className="h-3 animate-pulse rounded bg-raise motion-reduce:animate-none" style={{ width: `${w}%` }} />
                  ))}
                </div>
              )}
              {history.state === "error" && (
                <div role="alert" className="flex flex-col items-center gap-2.5 px-3 py-5 text-center text-xs text-ink2">
                  Couldn&apos;t load your chats.
                  <button type="button" onClick={() => void loadHistory()} className="rn-btn">
                    Retry
                  </button>
                </div>
              )}
              {history.state === "ready" && rows.length === 0 && (
                <p className="px-3 py-5 text-center text-xs leading-[18px] text-ink2">
                  {allProperties || !history.rows.length
                    ? "No saved chats yet. A chat is saved here and in AI Chat as soon as you ask."
                    : `No chats about ${placeOf(currentScope)} yet.`}
                </p>
              )}
              {rows.map((row) => (
                <ChatRowButton
                  key={row.id}
                  row={row}
                  active={row.query === chat.conversationId}
                  running={running(row.query)}
                  disabled={chat.opening}
                  place={allProperties ? placeOf(row.scope ?? "") : null}
                  onOpen={() => void openRow(row)}
                />
              ))}
            </div>
            <div className="border-t border-line p-1.5">
              <button
                type="button"
                onClick={() => {
                  setHistoryOpen(false);
                  router.push("/ai/chat");
                  onMinimise();
                }}
                className={`w-full px-2 py-1.5 text-left text-xs ${TEXT_BUTTON}`}
              >
                All chats in AI Chat
              </button>
            </div>
          </div>
        )}
      </header>

      {chat.notice && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-line bg-sunk py-2 pr-1.5 pl-3 text-xs leading-[18px]">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-mid" aria-hidden />
          {/* A notice can hold a whole message. */}
          <span tabIndex={-1} className="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-line [overflow-wrap:anywhere]">
            {chat.notice}
            {chat.offerNewChat && (
              <button type="button" onClick={startOver} className="rn-btn rn-btn-sm mt-1.5 block">
                Start a new chat
              </button>
            )}
          </span>
          <button type="button" onClick={chat.dismissNotice} aria-label="Dismiss" title="Dismiss" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon -my-1">
            <X aria-hidden />
          </button>
        </div>
      )}

      {chat.waitingElsewhere && (
        <WaitingElsewhereNotice
          compact
          title={chat.waitingElsewhere.title}
          onOpen={() => {
            setHistoryOpen(false);
            void chat.openConversation(chat.waitingElsewhere!.conversationId);
          }}
        />
      )}

      {/* transcript */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={thread.ref}
          onScroll={thread.onScroll}
          onClickCapture={routeInternalLinks}
          tabIndex={0}
          role="region"
          aria-label="Conversation"
          // --chat-pad-b / scroll-pb: a waiting card's sticky buttons (aichat/ChoiceCard). The padding is on the box inside.
          className="min-h-0 flex-1 scroll-pb-20 overflow-x-hidden overflow-y-auto overscroll-contain [--chat-pad-b:0px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
        >
          <div className="flex min-h-full flex-col p-3.5">
            {chat.messages.length === 0 ? (
              <div className="flex flex-1 flex-col justify-center gap-3.5">
                <div className="flex flex-col items-center gap-1.5 text-center">
                  <h3 className="text-[15px] leading-5 font-semibold">{selected ? `Ask about ${placeOf(currentScope)}` : "Ask about your SEO"}</h3>
                  <p className="max-w-[290px] text-xs leading-[17px] text-ink2">
                    The same assistant and history as AI Chat. It runs RanknestAI&apos;s tools on your data and hands you
                    the result.
                  </p>
                </div>

                <div className="flex flex-col gap-1.5">
                  {starters
                    ? starters.map((starter) => (
                        <button key={starter} type="button" onClick={() => pickStarter(starter)} disabled={chat.opening} className={STARTER}>
                          {starter}
                        </button>
                      ))
                    : caps.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => putInComposer(isOpenPrompt(c.prompt) ? openPromptText(c.prompt) : c.prompt)}
                          disabled={chat.opening}
                          title={c.detail}
                          className={STARTER}
                        >
                          <ToolIcon name={c.icon} className="text-acc-ink" aria-hidden />
                          {c.title}
                        </button>
                      ))}
                </div>

                {recent.length > 0 && (
                  <div className="flex flex-col">
                    <h3 className="px-0.5 pb-1 text-xs font-medium text-ink2">Continue a chat</h3>
                    {recent.map((row) => (
                      <ChatRowButton
                        key={row.id}
                        row={row}
                        active={false}
                        running={running(row.query)}
                        disabled={chat.opening}
                        place={allProperties ? placeOf(row.scope ?? "") : null}
                        onOpen={() => void openRow(row)}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <MessageList
                messages={chat.messages}
                avatar={avatar}
                viewOf={chat.viewOf}
                activeRunId={chat.activeRunId}
                busy={busy}
                fresh={thread.fresh}
                onStop={onStop}
                onConfirm={(runId, confirmId, approve) => void chat.confirm(runId, confirmId, approve)}
                onChoose={(runId, choiceId, values) => void chat.choose(runId, choiceId, values)}
                onRetry={retry}
                onContinue={continueRun}
                compact
                scope={scope}
              />
            )}
          </div>
        </div>

        {/* Not over a tall card being read: its buttons stay at the bottom, where this would sit. */}
        {thread.below && chat.messages.length > 0 && !thread.cards.holding && (
          <button
            type="button"
            onClick={jumpToLatest}
            aria-label={writing ? "Go to the latest text. It's still being written." : "Go to the end"}
            title="Latest"
            className="absolute bottom-2.5 left-1/2 -ml-[17px] flex size-[34px] cursor-pointer items-center justify-center gap-[3px] rounded-full border border-line2 bg-raise shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
          >
            {writing ? (
              <>
                <span aria-hidden className="chat-dot" />
                <span aria-hidden className="chat-dot" />
                <span aria-hidden className="chat-dot" />
              </>
            ) : (
              <ArrowDown className="size-4" aria-hidden />
            )}
          </button>
        )}
      </div>

      {isPlanSource(provider) && (
        <div className="mx-2.5 mb-2 shrink-0 empty:hidden [&>[data-plan-notice=claude-no-tools]]:hidden">
          {/* Only when the plan can't answer: its old "no live tools" line no longer holds. */}
          <PlanChatNotice source={provider} compact />
        </div>
      )}

      {/* composer */}
      <div className="shrink-0 border-t border-line p-2.5">
        <div
          {...dropHandlers}
          className={`relative rounded-[10px] border bg-sunk focus-within:border-acc ${dragging ? "border-acc" : "border-line2"}`}
        >
          {dragging && <DropOverlay compact />}
          <AttachmentTray
            api={files}
            compact
            page={pageContext ? { context: pageContext, on: pageOn, onChange: setPageOn } : null}
          />
          <div className="flex items-end">
            <textarea
              ref={taRef}
              value={text}
              rows={1}
              maxLength={MAX_CHARS}
              aria-label="Message the assistant"
              placeholder="Ask anything about your site…"
              onPaste={(e) => {
                // A pasted screenshot (or files copied from the desktop) is attached; text pastes as text.
                const pasted = filesFromClipboard(e.clipboardData);
                if (!pasted.length) return;
                if (!e.clipboardData.getData("text/plain")) e.preventDefault();
                files.add(pasted);
              }}
              onChange={(e) => setText(cutText(e.target.value, MAX_CHARS))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              className="block max-h-[150px] min-h-[38px] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-[19px] outline-none placeholder:text-ink3"
            />
          </div>

          <div className="flex items-center gap-px px-1.5 pt-0.5 pb-1.5">
            <AttachButton onFiles={files.add} compact />
            <Toggle
              icon={Brain}
              label="Memory"
              on={memoryOn && memoryUsable}
              disabled={!memoryUsable}
              title={
                !memoryUsable
                  ? "Memory needs the local database, which isn't running"
                  : memoryOn
                    ? `Memory on — the assistant can look through ${brainName(memoryLabel)}`
                    : `Memory off — this chat won't look at ${brainName(memoryLabel)}`
              }
              onClick={() => {
                const next = !memoryOn;
                setMemoryOn(next);
                writePref(PREF.memory, next ? "1" : "0");
              }}
            />
            <Toggle
              icon={Globe}
              label="Web search"
              on={webOn}
              title={webOn ? "Web search on — the assistant can search the live web" : "Web search off"}
              onClick={() => {
                const next = !webOn;
                setWebOn(next);
                writePref(PREF.web, next ? "1" : "0");
              }}
            />
            <Toggle
              icon={BookOpen}
              label="Knowledge base"
              on={kbOn && kbUsable}
              disabled={!kbUsable}
              title={
                !kbUsable
                  ? "The knowledge base needs an embeddings key — add one in Settings"
                  : kbOn
                    ? "Knowledge base on — answers grounded in your site's content"
                    : "Knowledge base off"
              }
              onClick={() => {
                const next = !kbOn;
                setKbOn(next);
                writePref(PREF.kb, next ? "1" : "0");
              }}
            />

            <span className="ml-1 min-w-0 truncate text-[11px] text-ink3" aria-live="polite">
              {text.length > MAX_CHARS - 400 ? `${text.length.toLocaleString()} / ${MAX_CHARS.toLocaleString()}` : ""}
            </span>

            <div className="ml-auto min-w-0">
              <ModelPicker
                model={model}
                models={models}
                loading={modelsLoading}
                onChange={(id) => {
                  setModel(id);
                  writePref(PREF.model, id);
                }}
                onRefresh={() => void loadModels(provider, true)}
                compact
                up
              />
            </div>
            {/* Keyed: without keys React reuses the Send <button> as Stop, so a Send clicked with
                the mouse keeps focus and the next Space stops the reply. */}
            {busy ? (
              <button
                key="stop"
                type="button"
                onClick={onStop}
                aria-label="Stop the reply"
                title="Stop"
                className="ml-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-ink text-panel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
              >
                <Square className="size-3 fill-current" aria-hidden />
              </button>
            ) : (
              <button
                key="send"
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="Send"
                title={held ?? "Send (Enter)"}
                className="rn-btn rn-btn-pri rn-btn-icon ml-1 rounded-lg"
              >
                <ArrowUp className="size-4!" aria-hidden />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export default MiniChatPanel;
