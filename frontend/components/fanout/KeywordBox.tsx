"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Search } from "lucide-react";
import type { KeywordSuggestion } from "@/lib/geo/fanout/runs";
import { SearchText, fanoutFetch, shortDate } from "./ui";

/**
 * The keyword box at the top of Query Fan-Out. Entering a keyword opens its own page, which shows what
 * is already saved for it. That is free: nothing is called and no card opens here. A fresh lookup is
 * asked for on that page, with its price. Saved keywords are suggested as the user types (a combobox:
 * arrows move, Enter opens, Escape closes the list and keeps the text).
 */

const MAX = 200;

export const keywordHref = (keyword: string, run?: string | null): string => `/geo/query-fan-out/keyword?${new URLSearchParams({ q: keyword, ...(run ? { run } : {}) })}`;

const metaOf = (s: KeywordSuggestion): string => {
  const parts: string[] = [];
  if (s.answers) parts.push(`${s.answers.toLocaleString("en-US")} saved ${s.answers === 1 ? "answer" : "answers"}`);
  if (s.searches) parts.push(`${s.searches.toLocaleString("en-US")} ${s.searches === 1 ? "search" : "searches"}`);
  return `${parts.join(" · ")} · ${shortDate(s.lastAt)}`;
};

export function KeywordBox({ property, initial = "", inputRef }: { property: string; initial?: string; inputRef?: RefObject<HTMLInputElement | null> }) {
  const router = useRouter();
  const [text, setText] = useState(initial.slice(0, MAX));
  const [items, setItems] = useState<KeywordSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [going, setGoing] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const seq = useRef(0);
  const listId = useId();
  const hintId = useId();

  // Another keyword opened (a suggestion, a history row): the box follows the page.
  useEffect(() => {
    setText(initial.slice(0, MAX));
    setGoing(false);
  }, [initial]);

  useEffect(() => {
    if (!open) return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      void fanoutFetch<{ suggestions: KeywordSuggestion[] }>(`/api/geo/query-fan-out/suggest?${new URLSearchParams({ ...(property ? { property } : {}), q: text })}`)
        .then((json) => {
          if (id !== seq.current) return;
          setItems(json.suggestions);
          setActive(-1);
        })
        .catch(() => id === seq.current && setItems([]));
    }, 200);
    return () => clearTimeout(t);
  }, [text, open, property]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const go = (keyword: string) => {
    const k = keyword.replace(/\s+/g, " ").trim();
    if (!k) return;
    setOpen(false);
    if (k === initial.trim()) return;
    setGoing(true);
    router.push(keywordHref(k));
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && items.length) {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp" && items.length) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    }
  };

  const showList = open && items.length > 0;
  // The arrow keys can go past what the list has room for.
  useEffect(() => {
    if (showList && active >= 0) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [showList, active]);

  return (
    <section aria-label="See the fan-out of a keyword" className="rounded-lg border border-line bg-panel px-4 pt-2.5 pb-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go(showList && active >= 0 ? items[active].keyword : text);
        }}
      >
        <label htmlFor={`${listId}-input`} className="mb-1.5 block text-xs leading-4 font-semibold text-ink">
          See the fan-out of a keyword
        </label>
        <div className="flex flex-wrap items-start gap-2">
          <div ref={wrap} className="relative min-w-[min(100%,18rem)] flex-1">
            <input
              id={`${listId}-input`}
              ref={inputRef}
              role="combobox"
              aria-expanded={showList}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
              aria-describedby={hintId}
              autoComplete="off"
              value={text}
              maxLength={MAX}
              onChange={(e) => {
                setText(e.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={onKey}
              placeholder="best rank tracker for agencies"
              className="rn-in"
            />
            {showList && (
              <ul ref={list} id={listId} role="listbox" aria-label="Saved keywords" className="rn-pop absolute inset-x-0 z-40 mt-1 max-h-72 overflow-y-auto">
                {items.map((s, i) => (
                  <li key={s.keyword} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
                    <button
                      type="button"
                      tabIndex={-1}
                      // Before the input's blur: a click on the list must not close it first.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => go(s.keyword)}
                      data-active={i === active}
                      className="rn-pop-item flex-col items-start! gap-0!"
                    >
                      <span className="font-medium text-ink [overflow-wrap:anywhere]">
                        <SearchText>{s.keyword}</SearchText>
                      </span>
                      <span className="text-[11px] text-ink2">{metaOf(s)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="submit" className="rn-btn rn-btn-pri" disabled={!text.trim() || going}>
            {going ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Search aria-hidden />}
            Show fan-out
          </button>
        </div>
        <p id={hintId} className="mt-1.5 text-[11px] leading-4 text-ink2">
          Shows what is already saved for it, free. Nothing is spent until you ask for a fresh lookup there, and you see the price first.
        </p>
      </form>
    </section>
  );
}
