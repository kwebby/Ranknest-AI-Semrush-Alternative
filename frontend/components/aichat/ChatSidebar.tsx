"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  LoaderCircle,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/gsc/hooks";
import { cleanChatTitle, groupByDate, SEARCH_DEBOUNCE_MS, shortAge, type ChatSearchResult } from "./chatList";
import { TEXT_BUTTON } from "./tone";
import type { ConversationSummary } from "./types";

/**
 * The conversation history rail. Filtering is client-side over the summaries the
 * page already loaded — the full thread is only fetched when one is opened.
 *
 * The rail lists the chats about the property picked in the header (each chat is filed in
 * the Brain it was first asked about), with "All properties" to see every chat; the header picker
 * stays the only way to change property. A chat whose run is still working shows a spinner — it
 * keeps going on the server while another chat is open.
 *
 * Each row can be renamed in place and deleted. The two buttons sit where the row's age is,
 * shown on hover or keyboard focus (always on a touch screen). Rename is off while the chat's
 * reply is being written — the run saves the chat itself and would put the old name back. Delete
 * asks first, Cancel first, naming what goes; deleting a chat that is still working stops it.
 *
 * The search box looks in what was said, not only the titles. It filters the titles at once,
 * then — a moment after the last key — asks the server (`search`: GET /api/ai/chat/search, the
 * header property's chats or every chat with "All properties") and lists the chats whose title or
 * messages have the words, each found in a message with a line around them.
 *
 * Chats are under date headings (Today, Yesterday, Previous 7 days, then each month), newest
 * first, with older ones a button away. They're dated by their last reply.
 */

/** Chats listed at first, and how many more each "Show older" adds. */
const FIRST = 15;
const MORE = 10;

const ROW_ACTION = "rn-btn rn-btn-quiet size-[26px] p-0";

/** `text` with the first place `q` occurs marked, for a search hit's line. */
function Marked({ text, q }: { text: string; q: string }) {
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-tint px-0.5 text-ink">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** The row's name as an input: Enter or the tick saves, Escape or the cross puts it back. */
function RenameField({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  /** Resolves to why it failed (shown under the field), or null once renamed. */
  onSave: (title: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const save = async () => {
    if (busy) return;
    const name = cleanChatTitle(draft);
    // Nothing to save: an empty or unchanged name just closes the field.
    if (!name || name === cleanChatTitle(initial)) {
      onCancel();
      return;
    }
    setBusy(true);
    setError(null);
    const failed = await onSave(name);
    setBusy(false);
    if (failed) {
      setError(failed);
      input.current?.focus();
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="py-0.5"
    >
      <div className="flex items-center">
        <label htmlFor={`${id}-name`} className="sr-only">
          Chat name
        </label>
        <input
          id={`${id}-name`}
          ref={input}
          value={draft}
          maxLength={120}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (!busy) onCancel();
            }
          }}
          className="rn-in min-w-0 flex-1 disabled:opacity-60"
        />
        <button type="submit" disabled={busy} aria-label="Save name" title="Save name" className={ROW_ACTION}>
          {busy ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <Check aria-hidden />
          )}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} aria-label="Cancel renaming" title="Cancel" className={ROW_ACTION}>
          <X aria-hidden />
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-[11px] leading-4 text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

export function ChatSidebar({
  conversations,
  activeId,
  loading,
  failed = false,
  propertyName,
  allProperties,
  runningIds,
  placeOf,
  onToggleAll,
  onRetry,
  onSelect,
  onNew,
  onOpenSettings,
  onCollapse,
  onRename,
  onDelete,
  search,
}: {
  conversations: ConversationSummary[];
  activeId: string | null;
  loading: boolean;
  failed?: boolean;
  /** The header's property ("kelmio.example"), for the filter's label. */
  propertyName: string;
  allProperties: boolean;
  /** Conversations with a run still working. */
  runningIds: ReadonlySet<string>;
  /** A row's property, shown when the list mixes properties. */
  placeOf: (scope: string) => string;
  onToggleAll: () => void;
  onRetry: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onOpenSettings: () => void;
  onCollapse: () => void;
  /** Rename a chat; resolves to why it failed, or null once it is renamed. */
  onRename: (id: string, title: string) => Promise<string | null>;
  /** Delete a chat for good (the server stops its run first); resolves false when it could not. */
  onDelete: (id: string) => Promise<boolean>;
  /**
   * Search titles AND messages on the server (the rail's current property, or every chat with
   * "All properties" — a new function when that changes, so the search runs again). Without it the
   * box filters the titles listed.
   */
  search?: (q: string, signal: AbortSignal) => Promise<ChatSearchResult[]>;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(FIRST);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ConversationSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteFailed(false);
    const ok = await onDelete(pendingDelete.id);
    setDeleting(false);
    if (ok) setPendingDelete(null);
    else setDeleteFailed(true);
  };

  const q = query.trim();
  const titleMatches = useMemo(
    () => conversations.filter((c) => c.title.toLowerCase().includes(q.toLowerCase())),
    [conversations, q],
  );
  // The server's answer for the words in the box (titles and messages), once it is in.
  const [remote, setRemote] = useState<{ q: string; hits: (ConversationSummary & { snippet?: string })[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  useEffect(() => {
    setSearchFailed(false);
    if (!q || !search) {
      setRemote(null);
      setSearching(false);
      return;
    }
    const ctl = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      search(q, ctl.signal).then(
        (hits) => {
          if (ctl.signal.aborted) return;
          setRemote({ q, hits: hits.map((h) => ({ id: h.id, title: h.title, createdAt: h.createdAt, scope: h.scope, ...(h.snippet ? { snippet: h.snippet } : {}) })) });
          setSearching(false);
        },
        () => {
          if (ctl.signal.aborted) return;
          setSearchFailed(true);
          setSearching(false);
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, search]);
  // Until the server answers (or when it could not), the titles already listed are filtered at once.
  const matches: (ConversationSummary & { snippet?: string })[] = q && remote?.q === q ? remote.hits : titleMatches;
  const groups = useMemo(() => groupByDate(matches), [matches]);
  // The newest `limit` chats, still under their headings.
  let room = limit;
  const shown = groups
    .map((g) => {
      const rows = g.rows.slice(0, Math.max(0, room));
      room -= rows.length;
      return { label: g.label, rows };
    })
    .filter((g) => g.rows.length);
  const older = Math.max(0, matches.length - limit);

  return (
    <div className="flex h-full w-[264px] shrink-0 flex-col border-r border-line bg-sunk text-ink">
      <div className="flex shrink-0 flex-col gap-2 px-2 pt-2 pb-2.5">
        <div className="flex items-center gap-0.5">
          <button type="button" onClick={onNew} className="rn-btn min-w-0 flex-1 bg-panel">
            <Plus aria-hidden /> New chat
          </button>
          <button type="button" onClick={onOpenSettings} title="Chat settings" aria-label="Chat settings" aria-haspopup="dialog" className="rn-btn rn-btn-quiet rn-btn-icon ml-1">
            <Settings className="size-4!" aria-hidden />
          </button>
          <button type="button" onClick={onCollapse} title="Hide history" aria-label="Hide history" className="rn-btn rn-btn-quiet rn-btn-icon">
            <PanelLeftClose className="size-4!" aria-hidden />
          </button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute top-[9px] left-2.5 size-3.5 text-ink3" aria-hidden />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(FIRST);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !query) return;
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
              setLimit(FIRST);
            }}
            placeholder={search ? "Search chats…" : "Search conversations…"}
            title={search ? "Finds a chat by its title or by anything said in it" : undefined}
            aria-label="Search conversations"
            aria-describedby={q ? "chat-search-status" : undefined}
            className="rn-in px-8"
          />
          {searching ? (
            <LoaderCircle className="pointer-events-none absolute top-[9px] right-2.5 size-3.5 animate-spin text-ink3 motion-reduce:animate-none" aria-hidden />
          ) : query ? (
            <button
              type="button"
              aria-label="Clear the search"
              title="Clear the search"
              onClick={() => {
                setQuery("");
                setLimit(FIRST);
              }}
              className={`absolute top-[3px] right-[3px] ${ROW_ACTION}`}
            >
              <X aria-hidden />
            </button>
          ) : null}
        </div>
        {q && (
          <p id="chat-search-status" role="status" className="px-1 text-[11px] leading-4 text-ink2 empty:hidden">
            {searchFailed
              ? "Couldn't search the messages: showing title matches."
              : searching
                ? "Searching messages…"
                : remote?.q === q
                  ? `${remote.hits.length === 0 ? "No" : remote.hits.length} chat${remote.hits.length === 1 ? "" : "s"} with “${q.length > 40 ? `${q.slice(0, 39)}…` : q}”`
                  : ""}
          </p>
        )}
        <Segmented
          label="Show chats about"
          className="flex! [&>button]:flex-1"
          options={[
            { value: "one", label: propertyName, title: `Chats about ${propertyName}` },
            { value: "all", label: "All properties", title: "Chats about every property" },
          ]}
          value={allProperties ? "all" : "one"}
          onChange={() => {
            onToggleAll();
            setLimit(FIRST);
          }}
        />
      </div>

      <nav aria-label="Saved chats" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {loading && conversations.length === 0 ? (
          <div className="flex flex-col gap-2 pt-3" role="status" aria-label="Loading conversations">
            {[82, 64, 90, 70, 58].map((w, i) => (
              <div key={i} className="flex h-[34px] items-center px-2.5">
                <div className="h-3 animate-pulse rounded bg-line motion-reduce:animate-none" style={{ width: `${w}%` }} />
              </div>
            ))}
          </div>
        ) : failed && conversations.length === 0 ? (
          <div role="alert" className="flex flex-col items-center gap-2.5 px-2.5 py-8 text-center text-xs text-ink2">
            Couldn&apos;t load your chats.
            <button type="button" onClick={onRetry} className="rn-btn">
              Try again
            </button>
          </div>
        ) : shown.length === 0 ? (
          <div className="px-2.5 py-8 text-center text-xs leading-[18px] text-ink2">
            {query ? (
              searching ? (
                "Searching…"
              ) : (
                "No chats have those words."
              )
            ) : allProperties ? (
              "No conversations yet."
            ) : (
              <>
                No chats about {propertyName} yet.
                <button type="button" onClick={onToggleAll} className={`mx-auto mt-2 block ${TEXT_BUTTON}`}>
                  Show every property
                </button>
              </>
            )}
          </div>
        ) : (
          shown.map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h2 className="px-2.5 pt-3 pb-1 text-[11px] leading-[15px] font-medium text-ink3">{group.label}</h2>
              <ul>
                {group.rows.map((c) => {
                  const running = runningIds.has(c.id);
                  if (renaming === c.id) {
                    return (
                      <li key={c.id}>
                        <RenameField
                          initial={c.title}
                          onCancel={() => setRenaming(null)}
                          onSave={async (title) => {
                            const failed = await onRename(c.id, title);
                            if (!failed) setRenaming(null);
                            return failed;
                          }}
                        />
                      </li>
                    );
                  }
                  const place = allProperties ? placeOf(c.scope ?? "") : "";
                  return (
                    <li key={c.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => onSelect(c.id)}
                        aria-current={c.id === activeId ? "true" : undefined}
                        title={running ? `${c.title} — still working` : c.title}
                        className={`flex min-h-[34px] w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-[7px] text-left group-focus-within:pr-[62px] group-hover:pr-[62px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc pointer-coarse:pr-[62px] ${
                          c.id === activeId ? "bg-raise font-medium text-ink" : "text-ink2 group-hover:bg-panel group-hover:text-ink"
                        }`}
                      >
                        {running && <LoaderCircle className="size-3.5 shrink-0 animate-spin text-acc-ink motion-reduce:animate-none" aria-label="Working" />}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] leading-5">{c.title}</span>
                          {"snippet" in c && c.snippet && (
                            <span className="line-clamp-2 text-[11px] leading-4 font-normal text-ink2 [overflow-wrap:anywhere]" data-snippet>
                              <Marked text={c.snippet} q={q} />
                            </span>
                          )}
                          {place && (
                            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] leading-4 font-normal text-ink2">
                              <SiteIcon site={place} size={14} untrusted />
                              <span className="truncate">{place}</span>
                            </span>
                          )}
                        </span>
                        {/* The row's age gives way to its actions on hover and focus. */}
                        <span
                          title={timeAgo(c.createdAt)}
                          className="shrink-0 self-start text-[11px] leading-5 font-normal text-ink3 group-focus-within:hidden group-hover:hidden pointer-coarse:hidden"
                        >
                          {running ? "Working" : shortAge(c.createdAt)}
                        </span>
                      </button>
                      <div className="pointer-events-none absolute top-1 right-1 flex items-center opacity-0 transition-opacity group-focus-within:pointer-events-auto group-hover:pointer-events-auto group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto motion-reduce:transition-none">
                        <button
                          type="button"
                          onClick={() => setRenaming(c.id)}
                          disabled={running}
                          aria-label={`Rename “${c.title}”`}
                          title={running ? "Rename it once the reply is done" : "Rename"}
                          className={ROW_ACTION}
                        >
                          <Pencil className="size-[13px]!" aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteFailed(false);
                            setPendingDelete(c);
                          }}
                          aria-label={`Delete “${c.title}”`}
                          title="Delete"
                          className={ROW_ACTION}
                        >
                          <Trash2 className="size-[13px]!" aria-hidden />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
        {older > 0 && (
          <button type="button" onClick={() => setLimit((n) => n + MORE)} className="rn-btn rn-btn-quiet mt-2 w-full">
            Show {Math.min(MORE, older)} older
          </button>
        )}
      </nav>

      {pendingDelete && (
        <ConfirmDialog
          title="Delete this chat?"
          confirmLabel="Delete chat"
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            setPendingDelete(null);
            setDeleteFailed(false);
          }}
          detail={
            <>
              <p>
                “{pendingDelete.title}” and all of its messages are deleted, and the Brain forgets the conversation. This
                can&apos;t be undone.
              </p>
              {runningIds.has(pendingDelete.id) && (
                <p className="mt-2">Its reply is still being written: deleting the chat stops it.</p>
              )}
              <p className="mt-2">Files it made stay in the Library.</p>
            </>
          }
        >
          {deleteFailed && (
            <p role="alert" className="text-sm text-danger">
              Couldn&apos;t delete the chat. Try again.
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
