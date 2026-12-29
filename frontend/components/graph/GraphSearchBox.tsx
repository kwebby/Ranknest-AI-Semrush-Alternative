"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, Search, X } from "lucide-react";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";

/**
 * The search field above a graph: a combobox that lists the matches under it, so a match that is
 * off-screen or faded is still one click (or Enter) away. Picking one is the caller's to handle —
 * on both maps it selects the node and flies to it.
 *
 * Shared by the Brain (server search, debounced) and the internal-links map (local search over
 * urls and titles); the caller decides what matches and passes them in as `options`, which must be
 * a stable array (memoised) — a new one resets the highlighted row.
 */

export interface SearchOption {
  id: string;
  label: string;
  /** The quiet second line: the kind, and anything that says why it matched. */
  detail: string;
  color: string;
  /** The node's mark, as the graph draws it. Default "dot". */
  shape?: "dot" | "square";
  /** The website it is or is on, for its icon. Left out: icons go before the sites its name mentions. */
  site?: string | null;
}

export function GraphSearchBox({
  query,
  setQuery,
  options,
  searching = false,
  failed = false,
  onPick,
  placeholder,
  ariaLabel,
  searchingText,
  failedText,
  emptyText,
  footer,
  untrusted,
  className = "",
}: {
  query: string;
  setQuery: (q: string) => void;
  options: readonly SearchOption[];
  searching?: boolean;
  failed?: boolean;
  onPick: (id: string) => void;
  placeholder: string;
  ariaLabel: string;
  searchingText?: string;
  failedText?: string;
  emptyText: string;
  /** Shown under the matches (e.g. how many more the map lights up). */
  footer?: ReactNode;
  /** SiteIcon's `untrusted`, for every icon in the list. Required where an AI may have written the names. */
  untrusted: boolean;
  /** The field's size in its row. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => setActive(0), [options]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const showList = open && query.trim().length > 0;
  useEffect(() => {
    if (showList) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [showList, active, listId]);

  const pick = (option: SearchOption | undefined) => {
    if (!option) return;
    onPick(option.id);
    setOpen(false);
  };

  return (
    <div
      ref={wrap}
      className={`relative min-w-0 ${className}`}
      onBlur={(e) => {
        // Tabbing on closes the list. A click inside it keeps the focus in here.
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <Search aria-hidden className="pointer-events-none absolute left-2.5 top-[9px] size-3.5 text-ink3" />
      <input
        ref={input}
        type="search"
        value={query}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        aria-activedescendant={showList && options[active] ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, Math.max(options.length - 1, 0)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(options[active]);
          } else if (e.key === "Escape") {
            // Swallow it so the side panel stays open while the user only meant to close the list
            // or clear the text. preventDefault does both jobs: it stops the browser clearing a
            // type="search" box on its own (so the first Escape only closes the list), and it is
            // what the drawer's own Escape listener checks — stopPropagation alone could not stop a
            // listener on document, where React handles events too.
            if (showList || query) {
              e.preventDefault();
              e.stopPropagation();
            }
            if (showList) setOpen(false);
            else setQuery("");
          }
        }}
        className="rn-in border-line2! bg-panel! pl-8 pr-8 focus:border-acc! [&::-webkit-search-cancel-button]:hidden"
      />
      <span className="absolute right-0.5 top-0.5 flex h-7 w-7 items-center justify-center">
        {searching ? (
          <LoaderCircle className="size-3.5 animate-spin text-ink2 motion-reduce:animate-none" aria-label="Searching" />
        ) : query ? (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              input.current?.focus();
            }}
            aria-label="Clear search"
            title="Clear search"
            className="rn-btn rn-btn-quiet rn-btn-icon h-[26px]! w-[26px]!"
          >
            <X aria-hidden />
          </button>
        ) : null}
      </span>

      {showList && (
        <div id={listId} role="listbox" aria-label="Matches" className="rn-pop absolute inset-x-0 top-full z-40 mt-1 max-h-80 min-w-72 overflow-y-auto">
          {searching && !options.length ? (
            <p className="px-2.5 py-2 text-xs text-ink2">{searchingText}</p>
          ) : failed ? (
            <p role="alert" className="px-2.5 py-2 text-xs text-ink">
              {failedText}
            </p>
          ) : !options.length ? (
            <p className="px-2.5 py-2 text-xs text-ink2">{emptyText}</p>
          ) : (
            options.map((option, i) => (
              <button
                key={option.id}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                data-active={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(option)}
                className="rn-pop-item shrink-0"
              >
                <span
                  aria-hidden
                  className={`size-[9px] shrink-0 ${option.shape === "square" ? "rounded-[2px]" : "rounded-full"}`}
                  style={{ background: option.color }}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">
                    {option.site !== undefined && <SiteIcon site={option.site} size={14} untrusted={untrusted} />}
                    <span className="truncate">
                      {option.site !== undefined ? option.label : <SiteText untrusted={untrusted}>{option.label}</SiteText>}
                    </span>
                  </span>
                  <span className="block truncate text-[11px] text-ink2">
                    <SiteText size={12} untrusted={untrusted}>
                      {option.detail}
                    </SiteText>
                  </span>
                </span>
              </button>
            ))
          )}
          {footer != null && options.length > 0 && !failed && <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-ink2">{footer}</p>}
        </div>
      )}
    </div>
  );
}
