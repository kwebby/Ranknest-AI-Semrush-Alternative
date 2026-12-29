"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, FileText, MessageSquareText, Search } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { pageFor, TREE } from "@/components/v2/shell/routes";
import { resumeHref, tabLabel } from "@/components/v2/shell/tabs";
import { useCurrentKey, useTabs } from "@/components/v2/shell/tabStore";
import { shortcut } from "@/components/minichat/frame";
import { siteHost } from "@/lib/site-icons/host";

/**
 * ⌘K / Ctrl-K palette. Tools come from lib/nav.ts and are filtered locally; chats and
 * documents are fetched from /api/search (debounced) so recent work is reachable too.
 * While the box is empty, it lists the tabs you just closed first (choose one to reopen it), and
 * the chats and documents are your most recent.
 *
 * Also opens on the `ranknest:open-command` window event — that's the hook the toolbar's search
 * button, the tab strip's + and anything else outside this subtree uses.
 *
 * The box keeps the focus: the arrow keys move the highlight, Enter opens it, Tab goes between the
 * box and Close, and closing puts the focus back where it was.
 */

export const OPEN_COMMAND_EVENT = "ranknest:open-command";

type Hit = {
  id: string;
  kind: "closed" | "tool" | "chat" | "document";
  title: string;
  subtitle: string;
  href: string;
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** Extra text matched by the filter but never displayed (a tool's former name). */
  terms?: string;
};

type SearchResult = { id: string; title: string; subtitle: string; href: string };
type SearchResponse = { chats?: SearchResult[]; documents?: SearchResult[] };

/**
 * Flattened once at module scope — the nav tree never changes at runtime. The Settings
 * sections ride along as a "Settings" group so "backup" or "api keys" jumps straight there.
 */
const TOOLS: Hit[] = TREE.flatMap((group) =>
  group.children.map((child) => ({
    id: child.href,
    kind: "tool" as const,
    title: child.label,
    subtitle: `${group.label}${child.description ? " · " + child.description : ""}`,
    href: child.href,
    Icon: child.icon,
    terms: child.aliases?.join(" "),
  })),
);

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<{ chats: SearchResult[]; documents: SearchResult[] }>({
    chats: [],
    documents: [],
  });
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Where the focus was when the palette opened. */
  const opener = useRef<HTMLElement | null>(null);
  const id = useId();
  const { tabs, closed } = useTabs();
  const currentKey = useCurrentKey();

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    void Promise.resolve().then(() => {
      setQuery("");
      setCursor(0);
    });
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      clearTimeout(t);
      // Back where it was, unless something else has taken the focus since.
      const active = document.activeElement;
      if (!active || active === document.body) opener.current?.focus({ preventScroll: true });
    };
  }, [open]);

  // Keep the highlighted row in view.
  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [cursor, open]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(query)}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<SearchResponse>) : { chats: [], documents: [] }))
        .then((json) => setRemote({ chats: json.chats ?? [], documents: json.documents ?? [] }))
        .catch(() => setRemote({ chats: [], documents: [] }));
    }, 140);
    return () => clearTimeout(t);
  }, [query, open]);

  const tools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (q ? TOOLS.filter((t) => `${t.title} ${t.subtitle} ${t.terms ?? ""}`.toLowerCase().includes(q)) : TOOLS).slice(0, 12);
  }, [query]);

  const closedTabs = useMemo(
    (): Hit[] =>
      query.trim()
        ? []
        : closed.flatMap((tab) => {
            const page = pageFor(tab.href);
            return page ? [{ id: tab.key, kind: "closed" as const, title: tabLabel(tab), subtitle: page.inside ? `${page.toolLabel} · Reopen this tab` : "Reopen this tab", href: tab.href, Icon: page.icon }] : [];
          }).slice(0, 5),
    [query, closed],
  );

  const chats: Hit[] = remote.chats.map((c) => ({
    id: c.id,
    kind: "chat",
    title: c.title,
    subtitle: c.subtitle,
    href: c.href,
    Icon: MessageSquareText,
  }));

  const documents: Hit[] = remote.documents.map((d) => ({
    id: d.id,
    kind: "document",
    title: d.title,
    subtitle: d.subtitle,
    href: d.href,
    Icon: FileText,
  }));

  const groups = [
    { label: "Recently closed", items: closedTabs },
    { label: "Tools", items: tools },
    { label: "Chats", items: chats },
    { label: "Documents", items: documents },
  ].filter((g) => g.items.length);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [closedTabs, tools, chats, documents]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = useCallback(
    (hit: Hit) => {
      setOpen(false);
      // A tool that's open in another tab goes back to the page you left there.
      router.push(hit.kind === "tool" ? resumeHref(tabs, hit.href, currentKey) : hit.href);
    },
    [router, tabs, currentKey],
  );

  if (!open) return null;

  // Results can arrive, or go, under the highlight.
  const at = Math.min(cursor, Math.max(0, flat.length - 1));

  const onDialogKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    (document.activeElement === inputRef.current ? closeRef.current : inputRef.current)?.focus();
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // While an input method is composing, these keys are its own.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor(Math.max(0, Math.min(at + 1, flat.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor(Math.max(at - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = flat[at];
      if (hit) go(hit);
    }
  };

  // Running index so the highlight is continuous across the group headings.
  let index = -1;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center p-4 pt-[10vh] text-xs text-ink"
      role="dialog"
      aria-modal="true"
      aria-label="Search"
      onKeyDown={onDialogKeyDown}
    >
      <div className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} />
      <div className="relative flex max-h-[80vh] w-full max-w-[640px] flex-col overflow-hidden rounded-[10px] border border-line2 bg-panel shadow-[var(--shadow)]">
        <div className="flex flex-none items-center gap-2 border-b border-line p-2.5">
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-ink2" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label="Search tools, chats, documents"
              aria-expanded
              aria-autocomplete="list"
              aria-controls={`${id}-list`}
              aria-activedescendant={flat.length ? `${id}-${at}` : undefined}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setCursor(0);
              }}
              onKeyDown={onInputKeyDown}
              placeholder="Search tools, chats, documents…"
              className="h-8 w-full rounded-md border border-transparent bg-raise pr-2.5 pl-8 text-xs text-ink outline-none placeholder:text-ink3 focus:border-acc"
            />
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={() => setOpen(false)}
            className="h-8 cursor-pointer rounded-md px-3 font-medium hover:bg-raise focus-visible:outline-2 focus-visible:outline-acc"
          >
            Close
          </button>
        </div>

        <div ref={listRef} id={`${id}-list`} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto pt-1 pb-2">
          {groups.map((group, g) => (
            <div key={group.label} role="group" aria-labelledby={`${id}-group-${g}`}>
              <div id={`${id}-group-${g}`} className="px-4 pt-2.5 pb-1 font-semibold text-ink2">
                {group.label}
              </div>
              {group.items.map((hit) => {
                const mine = (index += 1);
                const active = mine === at;
                const Icon = hit.Icon;
                return (
                  <div
                    key={`${hit.kind}-${hit.id}`}
                    id={`${id}-${mine}`}
                    role="option"
                    aria-selected={active}
                    // The box keeps the focus.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => go(hit)}
                    onPointerMove={() => {
                      if (!active) setCursor(mine);
                    }}
                    className={`flex cursor-pointer items-center gap-3 px-4 py-[7px] ${active ? "bg-tint" : ""}`}
                  >
                    <Icon aria-hidden className="size-4 shrink-0 text-ink2" />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5 font-medium">
                        {/* A name may be an AI's words, so it only uses an icon the app already has. */}
                        {hit.kind !== "tool" && siteHost(hit.title) && <SiteIcon site={hit.title} size={16} untrusted />}
                        <span className="truncate">{hit.title}</span>
                      </span>
                      <span className="block truncate text-[11px] leading-4 text-ink2">{hit.subtitle}</span>
                    </span>
                    {active && <CornerDownLeft aria-hidden className="size-3.5 shrink-0 text-acc-ink" />}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {flat.length === 0 && (
          <p role="status" className="px-5 py-8 text-center text-ink2">
            No matches for “{query}”.
          </p>
        )}

        <div className="flex flex-none items-center gap-4 border-t border-line px-4 py-2 text-[11px] text-ink3">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>esc close</span>
          <span className="ml-auto">{shortcut("K")}</span>
        </div>
      </div>
    </div>
  );
}
