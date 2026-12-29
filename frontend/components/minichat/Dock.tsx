"use client";

import dynamic from "next/dynamic";
import { Component, createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { usePathname } from "next/navigation";
import { AlertTriangle, LoaderCircle, ShieldQuestionMark, Sparkles, StickyNote } from "lucide-react";
import { DOCK_REQUEST, type DockRequestDetail } from "@/components/actions/actionItems";
import { useChatRunOptional } from "@/components/aichat/ChatRunProvider";
import { Toolbar } from "@/components/layout/Toolbar";
import { pageQuestion } from "@/components/v2/shell/pageTools";
import { useBar } from "@/components/v2/shell/useBar";
import { LAUNCHER_POS, PANEL_MOTION, PANEL_POS, PANEL_SURFACE, panelLayer, panelShown, shortcut } from "./frame";
import { chatLauncherHidden, chatPageOn, dockRaisedOn, untakenSeeds, type DockSeed } from "./logic";

/**
 * The dock: the quick note and Ask AI buttons, and the two panels they open. The buttons sit in the
 * floating toolbar (components/layout/Toolbar.tsx, drawn here because the dock owns what they open).
 * On pages that fill the window (Planner, an AI Flow canvas), or that have a bar of their own along
 * the bottom (<PageTools bar={false}>), they are two small buttons in the bottom-right corner, and
 * the page can move them out of the way (<PageTools corner>).
 *
 * Mounted once, in the app shell (components/layout/ShellPage.tsx), which persists across client navigation. The chat itself
 * lives in ChatRunProvider (same layout) and runs on the server, so a reply keeps going while the
 * user moves between tools — the launcher shows it working, then a dot when it finished out of
 * sight, whichever surface started it (the AI chat page, this panel, the dashboard's prompt box).
 * The panels are minimised rather than closed: the chat panel, once opened, stays mounted and only
 * turns invisible (the composer keeps a half-typed message). The quick note is dropped only when it
 * is saved and dismissed, or explicitly discarded.
 *
 * This file is the only part in every page's bundle, so it stays small: the chat (Markdown,
 * the tool cards, the model list) and the note editor (BlockNote) are separate chunks loaded
 * on first open — prefetched when the pointer reaches a button, so the first open is quick.
 *
 * Shortcuts: ⌘J toggles the chat, ⌘⇧J the quick note — modifier combos, so they work while
 * typing anywhere; ⌘K stays the command palette's. Not while something is drawn over the dock
 * (the command palette, first-run onboarding): the panel would open underneath the modal and
 * pull the keyboard in behind it.
 *
 * A page can give Ask AI a question (<PageTools ask>). The button puts it in the chat's composer,
 * not sent, once: closing and reopening the chat doesn't add it again until a message has been sent.
 * ⌘J never adds it.
 *
 * Hidden where it would duplicate the page (/ai/chat is the full chat; X Master's profile chat
 * is its own agent). On the dashboard the chat launcher gives way to the prompt box — the quick
 * note stays — but only while the chat is idle: a reply working, a question or a choice card
 * waiting for the user, or a reply finished unseen brings it back (logic.ts chatLauncherHidden).
 * A run waiting for an answer says so on the launcher ("Needs your answer"), not "working". On an
 * AI Flow canvas the corner buttons sit above the minimap, which owns the corner.
 *
 * Row actions (components/actions/rowActions.ts) send rows here with DOCK_REQUEST: "Add to
 * notes" opens the quick note with the row in it (added after a draft, never over it), "Ask AI"
 * puts a question in the chat's composer without sending it. The dock says it took the request
 * by setting `detail.handled` before dispatchEvent returns; where it is hidden (or a panel has
 * crashed) it leaves it false and the row action falls back on its own. A request from inside a
 * modal opens the panel above that modal (frame.ts panelLayer), and minimising a panel a row
 * opened puts focus back on that row's button.
 */

const loadChat = () => import("./MiniChatPanel");
const loadNote = () => import("./QuickNote");
const prefetch = (load: () => Promise<unknown>) => () => void load().catch(() => undefined);

/* ------------------------------------------------------------------ slots */

/** What a lazily loaded panel's placeholder needs to know about its slot. */
interface Slot {
  kind: "chat" | "note";
  visible: boolean;
  /** Drawn above the app's modals (a row action inside one opened it). */
  overModal: boolean;
  /** Drop the slot entirely (the placeholder's Close after a failure). */
  dismiss: () => void;
}

const SlotContext = createContext<Slot>({ kind: "chat", visible: false, overModal: false, dismiss: () => undefined });

/** The panel's box while its chunk loads, or after it failed — same place, same size. */
function SlotPlaceholder({ failed = false }: { failed?: boolean }) {
  const { kind, visible, overModal, dismiss } = useContext(SlotContext);
  const size = kind === "chat" ? "h-[600px] w-[400px] max-sm:h-[90dvh]" : "h-[380px] w-[380px]";
  return (
    <div
      data-dock-panel
      role={failed ? "alert" : "status"}
      aria-hidden={!visible}
      className={`${PANEL_POS} ${panelLayer(overModal)} ${PANEL_SURFACE} ${PANEL_MOTION} ${panelShown(visible)} ${size} items-center justify-center gap-3 p-6 text-center`}
    >
      {failed ? (
        <>
          <AlertTriangle aria-hidden className="size-5 text-bad" />
          <p className="max-w-[260px] text-xs leading-5 text-ink2">
            {kind === "chat"
              ? "The chat stopped working. Your conversations are saved — reload the window to open it again."
              : "The quick note stopped working. Reload the window to try again."}
          </p>
          <div className="mt-1 flex gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="h-8 cursor-pointer rounded-md border border-line2 px-3 text-xs font-medium text-ink hover:bg-raise focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-8 cursor-pointer rounded-md bg-acc px-3 text-xs font-semibold text-on-acc hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
            >
              Reload
            </button>
          </div>
        </>
      ) : (
        <>
          <LoaderCircle aria-hidden className="size-5 animate-spin text-acc-ink motion-reduce:animate-none" />
          <p className="text-xs text-ink2">{kind === "chat" ? "Opening the chat…" : "Opening a note…"}</p>
        </>
      )}
    </div>
  );
}

/**
 * The dock lives in the app shell, so an uncaught error in a panel would otherwise take the
 * whole page down with it. Contain it to the panel's own box.
 */
class SlotBoundary extends Component<{ children: ReactNode; onFailed?: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[dock] panel crashed", error);
    this.props.onFailed?.();
  }

  render() {
    return this.state.failed ? <SlotPlaceholder failed /> : this.props.children;
  }
}

const MiniChatPanel = dynamic(() => loadChat().then((m) => m.MiniChatPanel), {
  ssr: false,
  loading: () => <SlotPlaceholder />,
});

const QuickNote = dynamic(() => loadNote().then((m) => m.QuickNote), {
  ssr: false,
  loading: () => <SlotPlaceholder />,
});

/* ------------------------------------------------------------------ launcher */

/**
 * Whether something is drawn over the dock — a modal such as the command palette (z-100) or
 * onboarding (z-200), both above the dock's z-95. Asked of the page itself rather than a list
 * of modals: onboarding has no dialog role to look for. A dock panel over it (the full-width sheet
 * on a phone) does not count.
 *
 * It tests `probe`, an invisible dot in the dock's own layer near the bottom-right corner, not a
 * button: the toolbar's buttons are under the page's menus and dialogs, and the panels are above them.
 * Near the corner, not in it: elementFromPoint finds nothing at the window's very last pixel.
 */
function dockCovered(probe: HTMLElement | null): boolean {
  if (!probe) return false;
  const box = probe.getBoundingClientRect();
  if (!box.width || !box.height) return false;
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return !!hit && !probe.contains(hit) && !hit.closest("[data-dock-panel]");
}

/**
 * Put focus back when a panel hid with the focus inside it: on the row action that opened it
 * (`invoker`) while that is still on screen, else on the panel's launcher button. Focus already
 * in the other panel — it opened as this one hid — is left where it is.
 */
function refocus(button: RefObject<HTMLButtonElement | null>, invoker?: RefObject<HTMLElement | null>) {
  requestAnimationFrame(() => {
    const active = document.activeElement as HTMLElement | null;
    const panel = active?.closest("[data-dock-panel]");
    if (active && active !== document.body && (!panel || panel.getAttribute("aria-hidden") !== "true")) return;
    const back = invoker?.current;
    if (back?.isConnected) {
      // Only in view: jumping the page back to a row the user has scrolled away from is worse.
      const box = back.getBoundingClientRect();
      if (box.width && box.bottom > 0 && box.top < window.innerHeight) {
        back.focus({ preventScroll: true });
        if (document.activeElement === back) return;
      }
    }
    button.current?.focus();
  });
}

export function Dock() {
  const pathname = usePathname() ?? "";
  // "none" is logic.ts's dockHiddenOn: the two full chats.
  const { mode, cornerBottom, cornerRight } = useBar();
  const hidden = mode === "none";
  const onChatPage = chatPageOn(pathname);
  const raised = dockRaisedOn(pathname);
  const run = useChatRunOptional();
  const streaming = !!run?.busy;
  // A question in a chat the window has left counts too: the launcher is where the user looks.
  const needsAnswer = !!run?.needsAnswer || !!run?.waitingElsewhere;

  const [chat, setChat] = useState({ mounted: false, open: false });
  const [note, setNote] = useState({ mounted: false, open: false });
  const [draft, setDraft] = useState(false);
  const [unread, setUnread] = useState(false);
  /** The page the user opened the mini chat on — on the dashboard it stays there until they leave. */
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setOpenedOn(null);
  }
  const chatHidden = chatLauncherHidden(pathname, { busy: streaming, needsAnswer, unread, openedHere: openedOn === pathname });
  // Rows sent by row actions, until the panel says it has them (it may still be loading).
  const [chatSeeds, setChatSeeds] = useState<DockSeed[]>([]);
  const [noteSeeds, setNoteSeeds] = useState<DockSeed[]>([]);
  const [overModal, setOverModal] = useState(false);
  const chatButton = useRef<HTMLButtonElement>(null);
  const noteButton = useRef<HTMLButtonElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const seedCount = useRef(0);
  /** The page's question last put in the composer, and how long the chat was then. */
  const asked = useRef<{ text: string; messages: number } | null>(null);
  /** The row action that opened the showing panel — focus goes back to it on minimise. */
  const invoker = useRef<HTMLElement | null>(null);
  /** A slot whose panel crashed takes no requests: the row action's own fallback does better. */
  const broken = useRef({ chat: false, note: false });

  const chatVisible = chat.open && !chatHidden;
  const noteVisible = note.open && !hidden;
  const chatVisibleRef = useRef(chatVisible);
  chatVisibleRef.current = chatVisible;
  /** A panel is showing above a modal — the launcher is under it, the shortcuts still reach the panel. */
  const liftedRef = useRef(false);
  liftedRef.current = overModal && (chatVisible || noteVisible);
  const chatHiddenRef = useRef(chatHidden);
  chatHiddenRef.current = chatHidden;
  /** On the full AI chat page (where the dock hides) the user is watching the reply already. */
  const onChatPageRef = useRef(onChatPage);
  onChatPageRef.current = onChatPage;

  // Above the modals only while a panel shows; the next one opens in the usual layer.
  useEffect(() => {
    if (!chatVisible && !noteVisible) setOverModal(false);
  }, [chatVisible, noteVisible]);

  const minimiseChat = useCallback(() => {
    setChat((c) => ({ ...c, open: false }));
    refocus(chatButton, invoker);
  }, []);

  const closeChatSlot = useCallback(() => {
    setChat({ mounted: false, open: false });
    setChatSeeds([]);
    broken.current.chat = false;
    refocus(chatButton, invoker);
  }, []);

  const closeNote = useCallback(() => {
    setNote({ mounted: false, open: false });
    setDraft(false);
    setNoteSeeds([]);
    broken.current.note = false;
    refocus(noteButton, invoker);
  }, []);

  const takeChatSeeds = useCallback((nonce: number) => setChatSeeds((s) => untakenSeeds(s, nonce)), []);
  const takeNoteSeeds = useCallback((nonce: number) => setNoteSeeds((s) => untakenSeeds(s, nonce)), []);
  const chatFailed = useCallback(() => {
    broken.current.chat = true;
  }, []);
  const noteFailed = useCallback(() => {
    broken.current.note = true;
  }, []);

  // A reply that finishes while the chat is not on screen leaves a dot on the launcher — also one
  // started on the AI chat page or the dashboard, since the run is the same wherever it began.
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming && !chatVisibleRef.current && !onChatPageRef.current) setUnread(true);
    wasStreaming.current = streaming;
  }, [streaming]);

  // Reading the reply on the AI chat page is reading it: the dot goes.
  useEffect(() => {
    if (onChatPage) setUnread(false);
  }, [onChatPage]);

  // Opening one panel minimises the other — they share the corner. A draft note survives.
  // Opened from the launcher, a panel is nobody's row's: focus returns to the launcher.
  const toggleChat = () => {
    if (chatVisible) return minimiseChat();
    invoker.current = null;
    setOpenedOn(pathname);
    setChat({ mounted: true, open: true });
    setNote((n) => ({ ...n, open: false }));
    setUnread(false);
  };

  const toggleNote = () => {
    if (noteVisible) {
      setNote((n) => ({ ...n, open: false }));
      refocus(noteButton, invoker);
      return;
    }
    invoker.current = null;
    setNote({ mounted: true, open: true });
    setChat((c) => ({ ...c, open: false }));
  };

  /** The Ask AI button: like toggleChat, but opening also brings the page's question, if it has a new one. */
  const askAi = () => {
    const text = chatVisible || broken.current.chat ? null : pageQuestion();
    const messages = run?.messages.length ?? 0;
    if (!text || (asked.current?.text === text && asked.current.messages === messages)) return toggleChat();
    asked.current = { text, messages };
    receive("chat", text);
    // Opened from the launcher, so the focus goes back to it, even if another one draws it by then.
    invoker.current = null;
  };

  /** A row action's request: open the panel with the row's text in it (the panel decides where it goes). */
  const receive = (kind: "chat" | "note", text: string) => {
    const nonce = ++seedCount.current;
    const active = document.activeElement;
    invoker.current =
      active instanceof HTMLElement && active !== document.body && !active.closest("[data-dock-panel]") ? active : null;
    // Sent from inside a modal (History's preview…) the panel would open behind it. A panel that
    // is already above one keeps the layer — on a phone its sheet covers the launcher itself.
    setOverModal(dockCovered(probe.current) || liftedRef.current);
    if (kind === "note") {
      setNoteSeeds((s) => [...s, { text, nonce }]);
      setNote({ mounted: true, open: true });
      setChat((c) => ({ ...c, open: false }));
    } else {
      setChatSeeds((s) => [...s, { text, nonce }]);
      setOpenedOn(pathname);
      setChat({ mounted: true, open: true });
      setNote((n) => ({ ...n, open: false }));
      setUnread(false);
    }
  };

  const actions = useRef({ toggleChat, toggleNote, receive });
  actions.current = { toggleChat, toggleNote, receive };

  useEffect(() => {
    if (hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "j") return;
      if (e.defaultPrevented || e.isComposing) return;
      if (dockCovered(probe.current) && !liftedRef.current) return;
      // No chat launcher here (the dashboard): ⌘J is left to the page.
      if (!e.shiftKey && chatHiddenRef.current) return;
      e.preventDefault();
      if (e.shiftKey) actions.current.toggleNote();
      else actions.current.toggleChat();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hidden]);

  // Row actions ("Add to notes", "Ask AI") anywhere on the page. `handled` must be set before
  // dispatchEvent returns — the row action reads it to decide whether to fall back.
  useEffect(() => {
    if (hidden) return;
    const onRequest = (e: Event) => {
      const req = (e as CustomEvent<DockRequestDetail>).detail;
      if (!req || req.handled) return;
      const text = req.kind === "note" ? req.markdown : req.kind === "chat" ? req.prompt : null;
      if (typeof text !== "string" || !text.trim() || broken.current[req.kind]) return;
      // Where the chat launcher is hidden the row action's own fallback takes the question.
      if (req.kind === "chat" && chatHiddenRef.current) return;
      req.handled = true;
      actions.current.receive(req.kind, text);
    };
    window.addEventListener(DOCK_REQUEST, onRequest);
    return () => window.removeEventListener(DOCK_REQUEST, onRequest);
  }, [hidden]);

  const inBar = mode === "bar";
  const noteKeys = shortcut("J", { shift: true });
  const noteButtonEl = (
    <button
      ref={noteButton}
      type="button"
      onClick={toggleNote}
      onPointerEnter={prefetch(loadNote)}
      onFocus={prefetch(loadNote)}
      aria-label={noteVisible ? "Minimise quick note" : draft ? "Open your unsaved quick note" : "Quick note"}
      title={noteVisible ? `Minimise (${noteKeys})` : `${draft ? "Unsaved note" : "Quick note"} (${noteKeys})`}
      suppressHydrationWarning
      aria-expanded={noteVisible}
      aria-keyshortcuts="Meta+Shift+J Control+Shift+J"
      className={inBar ? "wb-tbtn wb-tbtn-icon" : "wb-ibtn"}
    >
      <StickyNote aria-hidden className={inBar ? "size-[18px]" : "size-4"} />
      {draft && !noteVisible && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-acc ring-2 ring-raise" />}
    </button>
  );

  // What the chat needs is always in words: a question left unanswered is declined after ten minutes.
  const chatState = chatVisible ? "idle" : needsAnswer ? "asking" : streaming ? "working" : unread ? "unread" : "idle";
  const chatWord = { idle: "Ask AI", asking: "Needs your answer", working: "Working…", unread: "New reply" }[chatState];
  const ChatIcon = chatState === "asking" ? ShieldQuestionMark : chatState === "working" ? LoaderCircle : Sparkles;
  const chatButtonEl = chatHidden ? null : (
    <button
      ref={chatButton}
      type="button"
      onClick={askAi}
      onPointerEnter={prefetch(loadChat)}
      onFocus={prefetch(loadChat)}
      // Starts with the words on the button, so voice control can find it by them.
      aria-label={chatVisible ? "Ask AI: minimise the chat" : `${chatWord}: open the AI chat`}
      title={`${chatVisible ? "Minimise" : "AI chat"} (${shortcut("J")})`}
      suppressHydrationWarning
      aria-expanded={chatVisible}
      aria-keyshortcuts="Meta+J Control+J"
      className={inBar ? "wb-tbtn wb-tbtn-main" : chatState === "idle" ? "wb-ibtn" : "wb-ibtn w-auto gap-2 px-2 font-medium text-ink"}
    >
      {(!inBar || chatState === "asking" || chatState === "working") && (
        <ChatIcon aria-hidden className={`size-4 shrink-0 ${chatState === "working" ? "animate-spin motion-reduce:animate-none" : ""}`} />
      )}
      {(inBar || chatState !== "idle") && <span>{chatWord}</span>}
    </button>
  );

  // Where the panels open (shell.css): above the toolbar, or above the corner buttons. All of it is
  // above the notification strip. A page can put the corner buttons anywhere (<PageTools corner>), so
  // they're kept inside the window, and a panel always has at least 340 px (the quick note needs that
  // to leave room to write), even if it has to cover them. Escape and ⌘J / ⌘⇧J still work then.
  const bottom = cornerBottom ?? (raised ? 172 : 14);
  const place = (inBar
    ? { "--dock-b": "calc(14px + var(--notify-h))", "--panel-b": "calc(var(--tools-h) + 26px + var(--notify-h))" }
    : {
        "--dock-b": `calc(min(${bottom}px, 100dvh - var(--float-top) - var(--notify-h) - 40px) + var(--notify-h))`,
        "--panel-b": "min(calc(var(--dock-b) + 50px), calc(100dvh - 356px))",
      }) as CSSProperties;
  const cornerStyle = cornerRight === null ? undefined : { right: `min(${cornerRight}px, calc(100dvw - 88px))` };

  return (
    <div data-dock={mode} style={place} className="contents print:hidden">
      {inBar && <Toolbar note={noteButtonEl} chat={chatButtonEl} />}
      {mode === "corner" && (
        <div role="group" aria-label="Quick note and AI chat" style={cornerStyle} className={`${LAUNCHER_POS} wb-corner`}>
          {noteButtonEl}
          {chatButtonEl}
        </div>
      )}
      {!hidden && (
        <>
          <span ref={probe} aria-hidden className="fixed right-1 bottom-[calc(var(--notify-h)+4px)] z-[95] size-0.5" />
          <span className="sr-only" aria-live="polite">
            {chatVisible || chatHidden
              ? ""
              : needsAnswer
                ? "AI chat is waiting for your answer."
                : unread
                  ? "The assistant replied in the mini chat."
                  : ""}
          </span>
        </>
      )}

      {chat.mounted && (
        <SlotContext.Provider value={{ kind: "chat", visible: chatVisible, overModal, dismiss: closeChatSlot }}>
          <SlotBoundary onFailed={chatFailed}>
            <MiniChatPanel
              open={chatVisible}
              overModal={overModal}
              seeds={chatSeeds}
              onSeedsTaken={takeChatSeeds}
              onMinimise={minimiseChat}
            />
          </SlotBoundary>
        </SlotContext.Provider>
      )}

      {note.mounted && (
        <SlotContext.Provider value={{ kind: "note", visible: noteVisible, overModal, dismiss: closeNote }}>
          <SlotBoundary onFailed={noteFailed}>
            <QuickNote
              open={noteVisible}
              overModal={overModal}
              seeds={noteSeeds}
              onSeedsTaken={takeNoteSeeds}
              onClosed={closeNote}
              onDraftChange={setDraft}
            />
          </SlotBoundary>
        </SlotContext.Provider>
      )}
    </div>
  );
}

export default Dock;
