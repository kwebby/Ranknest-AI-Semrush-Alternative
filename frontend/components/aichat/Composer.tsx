"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, AtSign, BookOpen, Brain, FileText, Gauge, Globe, MessageSquare, Pin, Square, X, type LucideIcon } from "lucide-react";
import { NO_TOOLS_TITLE } from "@/components/settings/plans/logic";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { ChatAttachment } from "@/lib/ai/attachments/types";
import { SPEED_WORDS, TEXT_SPEEDS, cutText } from "./answerText";
import { filesFromClipboard, useAttachments } from "./attachments";
import { AttachButton, AttachmentTray, DropOverlay, sendHeldReason, useFileDrop } from "./AttachmentTray";
import { ToolIcon } from "./avatars";
import { setTextSpeed, showAllNow, useAppearing, useTextSpeed } from "./ChatAnswer";
import { ModelPicker } from "./ModelPicker";
import { useRoomAbove } from "./roomAbove";
import { GROUP_LABEL, GROUP_ORDER, TOOLS, TOOLS_BY_NAME, type ToolDef } from "./tools";
import { brainName, type ChatModel, type Reference } from "./types";

/**
 * The composer: text box, "@" mention menu, and the run-time toggles
 * (memory / web / knowledge base) plus the model picker. The property shows as text — the header
 * picker is the only one.
 *
 * Typing "@" opens the mention menu; picking an entry removes the typed "@word"
 * and adds a reference chip instead, so the prompt itself stays clean.
 *
 * `fill` puts text in the box without sending it (a capability prompt): the user reads it,
 * finishes the sentence or changes the site, and sends it themselves.
 *
 * Sending empties the box at once; if `onSend` says the message was refused (false — a reply
 * still working, the chat still opening), the text comes back, unless the user has started
 * typing something else meanwhile.
 *
 * Files — the paperclip, a drop onto the box, or a pasted picture — upload at once to the
 * chat (./attachments.ts) and wait in a tray above the text; Send waits for them, goes with files
 * alone, and hands them to `onSend` with the id a new chat's files went to. A refused send keeps
 * them in the tray.
 *
 * The box grows with its text, then scrolls. Keyboard: Enter sends and Shift+Enter adds a line.
 * In the @ menu, the arrow keys move, Enter or Tab picks and Escape closes it. With the menu closed,
 * Escape stops the reply being written.
 */

const MAX_CHARS = 4000;

/** The tallest the text gets before it scrolls: eight lines. */
const MAX_HEIGHT = 212;

type Mention =
  | { kind: "tool"; key: string; group: string; label: string; note: string; icon: string; tool: ToolDef }
  | { kind: "chat"; key: string; group: string; label: string; chat: { id: string; title: string } };

/** What the @ menu offers for what's typed after "@", in the order it's listed. */
export function mentionsFor(query: string, conversations: readonly { id: string; title: string }[], toolsAvailable: boolean): Mention[] {
  const q = query.toLowerCase();
  const tools = toolsAvailable
    ? TOOLS.filter((t) => !q || t.label.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || t.name.includes(q))
    : [];
  return [
    ...GROUP_ORDER.flatMap((group) =>
      tools
        .filter((t) => t.group === group)
        .map((tool) => ({ kind: "tool" as const, key: `tool:${tool.name}`, group: GROUP_LABEL[group], label: tool.label, note: tool.description, icon: tool.icon, tool })),
    ),
    ...conversations
      .filter((c) => !q || c.title.toLowerCase().includes(q))
      .slice(0, 5)
      .map((chat) => ({ kind: "chat" as const, key: `chat:${chat.id}`, group: "Past conversations", label: chat.title, chat })),
  ];
}

function MentionMenu({
  id,
  query,
  items,
  active,
  toolsAvailable,
  onPick,
}: {
  id: string;
  query: string;
  items: Mention[];
  /** The one the keyboard is on. */
  active: number;
  /** False on an engine without function tools: only past chats can be referenced. */
  toolsAvailable: boolean;
  onPick: (item: Mention) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [menu, room] = useRoomAbove(320, 56);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, items]);
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <div
      ref={menu}
      // A press on its heading or scrollbar mustn't take the focus from the box, which closes it.
      onMouseDown={(e) => e.preventDefault()}
      className="rn-pop absolute bottom-full left-0 z-40 mb-2 w-[380px] max-w-full overflow-hidden p-0"
    >
      <p className="border-b border-line px-3.5 py-2.5 text-xs text-ink2">
        {query ? `Matching “${query}”` : toolsAvailable ? "Reference a tool or past chat" : "Reference a past chat"}
      </p>
      <div ref={list} id={id} role="listbox" aria-label="Tools and past chats" style={{ maxHeight: room }} className="overflow-y-auto p-1.5">
        {items.length === 0 && <p className="px-3 py-5 text-center text-xs text-ink2">No matches.</p>}
        {groups.map((group) => (
          <div key={group} role="group" aria-label={group}>
            <div className="px-2.5 pt-2.5 pb-1 text-[11px] text-ink3">{group}</div>
            {items.map((item, i) =>
              item.group !== group ? null : (
                <button
                  key={item.key}
                  id={`${id}-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  data-active={i === active}
                  tabIndex={-1}
                  // Before the click, so the box keeps the focus and the caret.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onPick(item);
                  }}
                  className="rn-pop-item gap-2.5"
                >
                  {item.kind === "tool" ? (
                    <ToolIcon name={item.icon} className="size-4! text-ink2" aria-hidden />
                  ) : (
                    <MessageSquare className="size-4! text-ink2" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{item.label}</span>
                    {item.kind === "tool" && <span className="block truncate text-[11px] text-ink2">{item.note}</span>}
                  </span>
                </button>
              ),
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The property this chat is about, as text. The sidebar's picker is the only property picker in the
 * app: a second one here used to let the composer and the header disagree. A conversation that
 * started on another property stays with it, and says so.
 */
function PropertyText({ label, title, pinned }: { label: string | null; title: string; pinned: boolean }) {
  if (!label) return null;
  return (
    <span title={title} className="inline-flex h-8 max-w-[210px] min-w-0 items-center gap-1.5 px-2 text-xs text-ink2">
      {pinned && <Pin className="size-3.5 shrink-0" aria-hidden />}
      <SiteIcon site={label} size={16} untrusted />
      <span className="truncate">{pinned ? `Stays with ${label}` : label}</span>
    </span>
  );
}

/** Memory, Web and KB: on or off for what's asked next. */
function Toggle({ icon: Icon, label, title, on, off, roomy, onClick }: { icon: LucideIcon; label: string; title: string; on: boolean; off: boolean; roomy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={off}
      aria-pressed={on}
      aria-label={label}
      title={title}
      className={`rn-btn rn-btn-quiet px-2 ${roomy ? "" : "w-8"} ${on ? "bg-tint text-acc-ink hover:bg-tint hover:text-acc-ink" : ""}`}
    >
      <Icon aria-hidden />
      {roomy && label}
    </button>
  );
}

/** How fast answers appear, under the box. It's a display choice only. */
function SpeedMenu() {
  const speed = useTextSpeed();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div
      ref={box}
      className="relative shrink-0"
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])];
          const at = items.indexOf(document.activeElement as HTMLElement);
          items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
        }
      }}
    >
      <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="rn-btn rn-btn-quiet h-[26px] px-2 text-[11px]">
        <Gauge className="size-[13px]!" aria-hidden /> Text speed: {SPEED_WORDS[speed].label}
      </button>
      {open && (
        <div role="menu" aria-label="Text speed" className="rn-pop absolute right-0 bottom-full z-40 mb-1.5 w-[260px]">
          {TEXT_SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={s === speed}
              tabIndex={-1}
              onClick={() => {
                setTextSpeed(s);
                close();
              }}
              className={`rn-pop-item justify-between ${s === speed ? "bg-tint" : ""}`}
            >
              <span className="font-medium">{SPEED_WORDS[s].label}</span>
              <span className="text-[11px] text-ink2">{SPEED_WORDS[s].note}</span>
            </button>
          ))}
          <p className="mt-1 border-t border-line px-2.5 pt-2 pb-1.5 text-[11px] leading-4 text-ink2">
            This only changes how answers appear on screen. The work takes the same time and costs the same.
          </p>
        </div>
      )}
    </div>
  );
}

export function Composer({
  references,
  conversations,
  toolsAvailable = true,
  running,
  memoriesOn,
  memoryConfigured,
  memoryLabel,
  kbAvailable,
  webSearchOn,
  kbOn,
  model,
  models,
  modelsLoading,
  propertyLabel,
  propertyTitle,
  propertyPinned = false,
  foot,
  roomy = true,
  tall = false,
  above,
  fill,
  conversationId = null,
  chatKey = 0,
  carry = 0,
  page = null,
  onSend,
  onStop,
  onRemovePage,
  onAddTool,
  onAddConversation,
  onRemoveReference,
  onToggleMemories,
  onToggleWebSearch,
  onToggleKb,
  onModel,
  onRefreshModels,
}: {
  references: Reference[];
  conversations: { id: string; title: string }[];
  /**
   * False when AI runs on an engine without function tools (the Claude plan): the chat route drops
   * tools, @-mentioned tools and web search there, so the composer does not offer them.
   */
  toolsAvailable?: boolean;
  running: boolean;
  memoriesOn: boolean;
  /** The database is up — all the Brain needs. */
  memoryConfigured: boolean;
  /** Whose Brain is the memory ("kelmio.example", "General"). */
  memoryLabel: string;
  /** Knowledge-base retrieval needs an embeddings key. */
  kbAvailable: boolean;
  webSearchOn: boolean;
  kbOn: boolean;
  model: string;
  models: ChatModel[];
  modelsLoading: boolean;
  /** The property the chat is about, shown as text ("kelmio.example"); null when none is picked. */
  propertyLabel: string | null;
  propertyTitle?: string;
  /** The conversation stays with a property other than the header's. */
  propertyPinned?: boolean;
  /** A line under the box, while nothing is being written. */
  foot?: string;
  /** There's room for the buttons' names and the property. */
  roomy?: boolean;
  /** A new chat's box: two lines before anything is typed. */
  tall?: boolean;
  /** Notices, just above the box. */
  above?: ReactNode;
  /** Text to put in the box (not send); a new nonce puts it again. */
  fill?: { text: string; nonce: number; keep?: boolean } | null;
  /** The open chat's id (null for a new one): where attached files are uploaded. */
  conversationId?: string | null;
  /** The provider's: a new chat after one that may have started gets its own id for its files. */
  chatKey?: number;
  /** Change it together with the chat, and the attached files go along (./attachments). */
  carry?: number;
  /** The title of a page that goes with the next message. */
  page?: string | null;
  /**
   * false (or a promise of false) when the message was refused: the box gets its text back and the
   * files stay. `extras` carries the files and, for a new chat, the id they were uploaded to.
   */
  onSend: (
    text: string,
    extras: { attachments: ChatAttachment[]; draftConversationId: string | null },
  ) => boolean | void | Promise<boolean | void>;
  onStop: () => void;
  onRemovePage?: () => void;
  onAddTool: (tool: ToolDef) => void;
  onAddConversation: (conversation: { id: string; title: string }) => void;
  onRemoveReference: (index: number) => void;
  onToggleMemories: () => void;
  onToggleWebSearch: () => void;
  onToggleKb: () => void;
  onModel: (id: string) => void;
  onRefreshModels: () => void;
}) {
  const [text, setText] = useState("");
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  /** The chat a message is on its way from. Another chat's box can be used meanwhile. */
  const place = `${chatKey}:${conversationId ?? ""}`;
  const [sendingFrom, setSendingFrom] = useState<string | null>(null);
  const sending = sendingFrom === place;
  const [at, setAt] = useState(0);
  const appearing = useAppearing();
  const items = useMemo(() => (mention ? mentionsFor(mention.query, conversations, toolsAvailable) : []), [mention, conversations, toolsAvailable]);
  const active = items.length ? Math.min(at, items.length - 1) : -1;

  // Grow with the text. A layout effect, so a sent message never leaves a tall box for a moment.
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, MAX_HEIGHT)}px`;
  }, [text, roomy, tall]);

  // A filled prompt replaces what is typed (the user picked it on purpose) with the caret at the end.
  const filled = useRef(0);
  useEffect(() => {
    if (!fill || fill.nonce === filled.current) return;
    filled.current = fill.nonce;
    // With `keep`, it goes before what's already there.
    setText((now) => (fill.keep && now.trim() ? `${fill.text}\n\n${now}` : cutText(fill.text, MAX_CHARS)));
    setMention(null);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, [fill]);

  /** Drop the "@word" the user typed once they pick something from the menu. */
  const clearMention = () => {
    if (!mention) return;
    const caret = taRef.current?.selectionStart ?? text.length;
    setText(text.slice(0, mention.start) + text.slice(caret));
    setMention(null);
    taRef.current?.focus();
  };

  const pick = (item: Mention) => {
    if (item.kind === "tool") onAddTool(item.tool);
    else onAddConversation(item.chat);
    clearMention();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter that only finishes a word (Japanese, Chinese …) isn't a send.
    if (e.nativeEvent.isComposing) return;
    if (mention) {
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (items.length) setAt((active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
      } else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey && items.length)) {
        e.preventDefault();
        if (items[active]) pick(items[active]);
      }
      return;
    }
    if (e.key === "Escape" && running) {
      e.preventDefault();
      onStop();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const openMenu = () => {
    if (mention) return setMention(null);
    const next = text + (text && !/\s$/.test(text) ? " @" : "@");
    setText(cutText(next, MAX_CHARS));
    setAt(0);
    setMention({ query: "", start: next.length - 1 });
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(next.length, next.length);
    });
  };

  const files = useAttachments(conversationId, { chatKey, carry });
  const { dragging, handlers: dropHandlers } = useFileDrop(files.add);
  const held = sendHeldReason(files);
  const canSend = (!!text.trim() || files.ready.length > 0) && !held;

  const submit = () => {
    const value = text.trim();
    if (!canSend || running || sending) return;
    const attachments = files.ready;
    setText("");
    setMention(null);
    setSendingFrom(place);
    const settle = files.handOver();
    void Promise.resolve(onSend(value, { attachments, draftConversationId: files.draftId }))
      .then((ok) => {
        settle(ok !== false);
        // Refused: the words come back, before anything typed since.
        if (ok === false) setText((now) => (now.trim() ? `${value}\n\n${now}` : value));
      })
      .finally(() => setSendingFrom((now) => (now === place ? null : now)));
  };

  return (
    // As wide as the conversation's column, so the box lines up with the replies above it.
    <div className="mx-auto flex w-full max-w-[744px] flex-col gap-2">
      {above}
      <div
        {...dropHandlers}
        className={`relative rounded-[18px] border bg-sunk transition-colors focus-within:border-acc motion-reduce:transition-none ${dragging ? "border-acc" : "border-line2"}`}
      >
        {dragging && <DropOverlay />}
        {mention && <MentionMenu id={menuId} query={mention.query} items={items} active={active} toolsAvailable={toolsAvailable} onPick={pick} />}

        {(references.length > 0 || page) && (
          <ul aria-label="Referenced in your next message" className="flex flex-wrap gap-2 px-3 pt-3">
            {page && (
              <li className="inline-flex h-8 max-w-[250px] items-center gap-1.5 rounded-lg border border-line2 bg-panel pr-0.5 pl-2.5 text-xs text-ink">
                <FileText className="size-3.5 shrink-0 text-ink2" aria-hidden />
                <span className="truncate">{page}</span>
                <button
                  type="button"
                  onClick={() => {
                    onRemovePage?.();
                    taRef.current?.focus();
                  }}
                  aria-label={`Remove the page ${page}`}
                  title="Remove"
                  className="rn-btn rn-btn-quiet size-[26px] p-0"
                >
                  <X aria-hidden />
                </button>
              </li>
            )}
            {references.map((reference, i) => {
              const tool = reference.type === "tool" ? TOOLS_BY_NAME[reference.name] : null;
              const name = reference.type === "tool" ? reference.label : reference.title;
              return (
                <li key={`${reference.type}:${name}:${i}`} className="inline-flex h-8 max-w-[250px] items-center gap-1.5 rounded-lg border border-line2 bg-panel pr-0.5 pl-2.5 text-xs text-ink">
                  {reference.type === "tool" ? (
                    <ToolIcon name={tool?.icon ?? "Wrench"} className="size-3.5 shrink-0 text-ink2" aria-hidden />
                  ) : (
                    <MessageSquare className="size-3.5 shrink-0 text-ink2" aria-hidden />
                  )}
                  <span className="truncate">{name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onRemoveReference(i);
                      taRef.current?.focus();
                    }}
                    aria-label={`Remove ${name}`}
                    title="Remove"
                    className="rn-btn rn-btn-quiet size-[26px] p-0"
                  >
                    <X aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <AttachmentTray api={files} />

        <textarea
          ref={taRef}
          value={text}
          rows={tall ? 2 : 1}
          aria-label="Message AI chat"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={!!mention}
          aria-controls={mention ? menuId : undefined}
          aria-activedescendant={mention && active >= 0 ? `${menuId}-${active}` : undefined}
          onPaste={(e) => {
            // A pasted screenshot (or files copied from the desktop) is attached; text pastes as text.
            const pasted = filesFromClipboard(e.clipboardData);
            if (!pasted.length) return;
            if (!e.clipboardData.getData("text/plain")) e.preventDefault();
            files.add(pasted);
          }}
          onChange={(e) => {
            const next = cutText(e.target.value, MAX_CHARS);
            setText(next);
            const caret = e.target.selectionStart ?? next.length;
            const before = next.slice(0, caret);
            const typed = /(^|\s)@(\w*)$/.exec(before);
            setAt(0);
            setMention(typed ? { query: typed[2], start: caret - typed[2].length - 1 } : null);
          }}
          onBlur={() => setMention(null)}
          onKeyDown={onKeyDown}
          placeholder={
            toolsAvailable
              ? "Ask anything, or type @ to reference a tool or past chat…"
              : "Ask anything, or type @ to reference a past chat…"
          }
          className="block w-full resize-none bg-transparent px-[18px] pt-3.5 pb-1.5 text-[15px] leading-6 text-ink outline-none placeholder:text-ink3"
        />

        <div className="flex flex-wrap items-center gap-0.5 px-2 pt-0.5 pb-2">
          <AttachButton onFiles={files.add} />

          {toolsAvailable && (
            <button
              type="button"
              // Before the click, so the box keeps the focus and the menu stays open.
              onMouseDown={(e) => e.preventDefault()}
              onClick={openMenu}
              aria-haspopup="listbox"
              aria-expanded={!!mention}
              aria-label="Tools and past chats"
              title="Tools and past chats. You can also type @."
              className="rn-btn rn-btn-quiet rn-btn-icon"
            >
              <AtSign aria-hidden />
            </button>
          )}

          <ModelPicker model={model} models={models} loading={modelsLoading} onChange={onModel} onRefresh={onRefreshModels} up />

          {roomy && (
            <PropertyText
              label={propertyLabel}
              pinned={propertyPinned}
              title={propertyTitle ?? "The property this chat is about. Change it with the property picker."}
            />
          )}

          <Toggle
            icon={Brain}
            label="Memory"
            roomy={roomy}
            on={memoriesOn && memoryConfigured}
            off={!memoryConfigured}
            onClick={onToggleMemories}
            title={
              !memoryConfigured
                ? "Memory needs the local database, which isn't running"
                : memoriesOn
                  ? `Memory on — AI chat can look through ${brainName(memoryLabel)}`
                  : `Memory off — this chat won't look at ${brainName(memoryLabel)}`
            }
          />
          <Toggle
            icon={Globe}
            label="Web"
            roomy={roomy}
            on={webSearchOn && toolsAvailable}
            off={!toolsAvailable}
            onClick={onToggleWebSearch}
            title={!toolsAvailable ? NO_TOOLS_TITLE : webSearchOn ? "Web search on — the assistant can search the live web" : "Web search off"}
          />
          <Toggle
            icon={BookOpen}
            label="KB"
            roomy={roomy}
            on={kbOn && kbAvailable}
            off={!kbAvailable}
            onClick={onToggleKb}
            title={
              !kbAvailable
                ? "The knowledge base needs an embeddings key — add one in Settings"
                : kbOn
                  ? "Knowledge base on — answers grounded in your site's content"
                  : "Knowledge base off"
            }
          />

          <div className="ml-auto">
            {/* Keyed, so a Send clicked with the mouse is not reused as Stop (the next Space would stop the reply). */}
            {running ? (
              <button
                key="stop"
                type="button"
                onClick={onStop}
                aria-label="Stop"
                title="Stop (Esc)"
                className="flex size-9 cursor-pointer items-center justify-center rounded-[11px] bg-ink text-panel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
              >
                <Square className="size-3.5 fill-current" aria-hidden />
              </button>
            ) : (
              <button
                key="send"
                type="button"
                onClick={submit}
                disabled={!canSend || sending}
                aria-label="Send"
                title={sending ? "Sending…" : (held ?? "Send (Enter)")}
                className="rn-btn rn-btn-pri size-9 rounded-[11px] p-0"
              >
                <ArrowUp className="size-[18px]!" aria-hidden />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex min-h-7 items-center gap-2 pr-1 pl-2.5 text-[11px] leading-4 text-ink3">
        <span role="status" className="min-w-0 flex-1 truncate" title={running || sending ? undefined : foot}>
          {running ? "Esc stops it. You can keep typing while it works." : sending ? "Sending…" : (foot ?? "Enter sends. Shift and Enter adds a line.")}
        </span>
        {text.length > MAX_CHARS - 400 && (
          <span role="status" className="shrink-0 tabular-nums">
            {text.length.toLocaleString()} / {MAX_CHARS.toLocaleString()}
          </span>
        )}
        {appearing && (
          <button type="button" onClick={showAllNow} className="rn-btn rn-btn-quiet h-[26px] px-2 text-[11px]">
            Show it all now
          </button>
        )}
        <SpeedMenu />
      </div>
    </div>
  );
}
