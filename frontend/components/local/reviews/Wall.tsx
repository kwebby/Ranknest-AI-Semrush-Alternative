"use client";

/**
 * The review wall: filter chips, search and sort over a masonry of review cards.
 *
 * Masonry without a library: a CSS grid with 4 px rows, each card spanning as many rows as it's tall (measured, and
 * kept right by a ResizeObserver). The page's order stays the sorted order, so Tab and screen readers read the
 * cards newest first (or as sorted), left to right.
 *
 * When a filter changes, cards that stay slide from where they were to where they are now (FLIP), new ones fade in,
 * and ones filtered out fade away from where they were. With reduced motion there's no animation: the new wall
 * simply shows.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { NO_FILTER, PERIODS, PERIOD_LABEL, SORTS, SORT_LABEL, type WallFilter } from "@/lib/local/reviews/filter";
import type { Review, ReviewSet } from "@/lib/local/reviews/types";
import { Pager } from "@/components/ui/Pager";
import { PAGE_SIZES, pageCount, pageOf, pageSlice, rangeWords, type PageSize } from "@/lib/local/reviews/view";
import { Button, Empty } from "../ui";
import { ReviewCard } from "./ReviewCard";
import type { ReplyKit } from "./ReplyBox";
import { StarsWord, count } from "./parts";

/** Grid row height and the gap under each card, in px. */
const ROW = 4;
const GAP = 12;

const reduced = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Sets a card's row span from its height. */
function fit(wrap: HTMLElement): void {
  const inner = wrap.firstElementChild as HTMLElement | null;
  if (!inner) return;
  const v = `span ${Math.max(1, Math.ceil((inner.offsetHeight + GAP) / ROW))}`;
  if (wrap.style.gridRowEnd !== v) wrap.style.gridRowEnd = v;
}

type Box = { x: number; y: number; w: number; h: number };

export function Wall({ set, list, filter, onFilter, page, size, onPage, focus = null, kit = null, drafted = 0 }: {
  set: ReviewSet;
  /** The reviews the filter shows, in its order. */
  list: Review[];
  filter: WallFilter;
  onFilter: (next: WallFilter) => void;
  /** The page shown (from 1) and how many reviews a page holds. */
  page: number;
  size: PageSize;
  onPage: (page: number, size: PageSize) => void;
  /** A review to bring into view and focus once it shows (from "Unhappy and not answered"). `n` tells one ask from the next. */
  focus?: { id: string; n: number } | null;
  /** The reply tools, on the business's own reviews only. */
  kit?: ReplyKit | null;
  /** How many of its reviews have a reply drafted here. */
  drafted?: number;
}) {
  // What a change of view is: a filter, a sort, another business. A reload of the same data isn't one.
  const pages = pageCount(list.length, size);
  const current = Math.min(page, pages);
  // What a change of view is: a filter, a sort, a page, another business. A reload of the same data isn't one.
  const view = `${set.cid}|${JSON.stringify(filter)}|${current}|${size}`;
  const shown = useMemo(() => pageSlice(list, current, size), [list, current, size]);
  const top = useRef<HTMLParagraphElement>(null);

  /** Another page: the wall scrolls to its top, and focus goes to the line that says which reviews show. */
  const goPage = (next: number) => {
    onPage(next, size);
    requestAnimationFrame(() => {
      document.getElementById("review-wall")?.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
      top.current?.focus({ preventScroll: true });
    });
  };
  /** Another page size: the page that holds the focused card (or the first one shown), so the place isn't lost. */
  const changeSize = (next: PageSize) => {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-review]")?.dataset.review;
    const at = focused ? list.findIndex((r) => r.id === focused) : -1;
    onPage(pageOf(at >= 0 ? at : (current - 1) * size, next), next);
  };

  // A review asked for from elsewhere on the page: into view, focused, marked for a moment. Once per ask, so a reload
  // of the same page doesn't move the page again.
  const handled = useRef(0);
  useEffect(() => {
    if (!focus || handled.current === focus.n) return;
    const card = grid.current?.querySelector<HTMLElement>(`[data-review="${CSS.escape(focus.id)}"] article`);
    if (!card) return;
    handled.current = focus.n;
    card.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    card.focus({ preventScroll: true });
    card.dataset.flash = "1";
    setTimeout(() => delete card.dataset.flash, 2400);
  }, [focus, shown]);

  const grid = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLElement>());
  const boxes = useRef(new Map<string, Box>());
  const lastView = useRef<string | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());

  useEffect(() => {
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const wrap = (e.target as HTMLElement).parentElement;
        if (wrap) fit(wrap);
      }
    });
    observer.current = ro;
    for (const el of nodes.current.values()) if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      ro.disconnect();
      observer.current = null;
    };
  }, []);

  /** One ref callback per card, kept, so React doesn't detach and reattach it on every render. */
  const refFor = useCallback((id: string) => {
    let fn = refs.current.get(id);
    if (!fn) {
      fn = (el: HTMLElement | null) => {
        if (!el) return; // kept until the layout pass below has used it for the way out
        nodes.current.set(id, el);
        if (el.firstElementChild) observer.current?.observe(el.firstElementChild);
      };
      refs.current.set(id, fn);
    }
    return fn;
  }, []);

  useLayoutEffect(() => {
    const g = grid.current;
    if (!g) return;
    const present = new Set(shown.map((r) => r.id));
    for (const id of present) {
      const el = nodes.current.get(id);
      if (el) fit(el);
    }
    const origin = g.getBoundingClientRect();
    const next = new Map<string, Box>();
    for (const id of present) {
      const el = nodes.current.get(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      next.set(id, { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
    }
    const animate = lastView.current !== null && lastView.current !== view && !reduced() && typeof g.animate === "function";
    if (animate) {
      let fresh = 0;
      for (const id of present) {
        const el = nodes.current.get(id);
        const was = boxes.current.get(id);
        const now = next.get(id);
        if (!el || !now) continue;
        if (was) {
          const dx = was.x - now.x, dy = was.y - now.y;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], { duration: 360, easing: "cubic-bezier(.2,.8,.2,1)" });
        } else {
          el.animate([{ opacity: 0, transform: "translateY(10px) scale(.97)" }, { opacity: 1, transform: "none" }], { duration: 280, delay: 90 + Math.min(fresh++, 14) * 24, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
        }
      }
    }
    // Cards filtered out: React has taken them off the page. On the way out they fade where they were.
    const layer = ghosts.current;
    for (const [id, el] of nodes.current) {
      if (present.has(id)) continue;
      nodes.current.delete(id);
      refs.current.delete(id);
      const was = boxes.current.get(id);
      if (!animate || !layer || !was || el.isConnected) continue;
      Object.assign(el.style, { position: "absolute", left: `${was.x}px`, top: `${was.y}px`, width: `${was.w}px`, height: `${was.h}px`, gridRowEnd: "" });
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
      layer.appendChild(el);
      const out = el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }], { duration: 200, easing: "ease-in", fill: "forwards" });
      out.onfinish = out.oncancel = () => el.remove();
    }
    boxes.current = next;
    lastView.current = view;
  }, [shown, view]);

  // The search box writes to the address a moment after typing stops.
  const [query, setQuery] = useState(filter.query);
  const typed = useRef(filter.query);
  useEffect(() => {
    if (filter.query !== typed.current) {
      typed.current = filter.query;
      setQuery(filter.query);
    }
  }, [filter.query]);
  useEffect(() => {
    if (query === filter.query) return;
    const t = setTimeout(() => {
      typed.current = query;
      onFilter({ ...filter, query });
    }, 250);
    return () => clearTimeout(t);
  }, [query, filter, onFilter]);

  const stars = useMemo(() => {
    const c = [0, 0, 0, 0, 0, 0];
    for (const r of set.reviews) if (r.rating !== null) c[Math.round(r.rating)]++;
    return c;
  }, [set.reviews]);

  const any = JSON.stringify({ ...filter, sort: "newest" }) !== JSON.stringify(NO_FILTER);
  const toggleStar = (n: number) => onFilter({ ...filter, stars: filter.stars.includes(n) ? filter.stars.filter((s) => s !== n) : [...filter.stars, n] });

  return (
    <section id="review-wall" aria-labelledby="rv-wall" className="flex scroll-mt-3 flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The tab above already says it; the heading stays for screen readers. */}
        <h2 id="rv-wall" className="sr-only">Review wall</h2>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex items-center">
            <span className="sr-only">Search the reviews</span>
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-ink2" aria-hidden />
            <input type="search" className="rn-in w-[220px] pl-8" placeholder="Search words, names, replies" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={120} />
          </label>
          <select className="rn-in w-auto" aria-label="When" value={filter.period} onChange={(e) => onFilter({ ...filter, period: e.target.value as WallFilter["period"] })}>
            {PERIODS.map((p) => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}
          </select>
          <select className="rn-in w-auto" aria-label="Sort" value={filter.sort} onChange={(e) => onFilter({ ...filter, sort: e.target.value as WallFilter["sort"] })}>
            {SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
          </select>
        </div>
      </div>

      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-1.5">
        {[5, 4, 3, 2, 1].map((n) => (
          <button key={n} type="button" className="rn-chip" aria-pressed={filter.stars.includes(n)} onClick={() => toggleStar(n)}>
            <StarsWord n={n} /> <span className="tabular-nums text-ink2">{count(stars[n])}</span>
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-line" aria-hidden />
        <button type="button" className="rn-chip" aria-pressed={filter.answered === "yes"} onClick={() => onFilter({ ...filter, answered: filter.answered === "yes" ? "any" : "yes" })}>
          Answered
        </button>
        <button type="button" className="rn-chip" aria-pressed={filter.answered === "no"} onClick={() => onFilter({ ...filter, answered: filter.answered === "no" ? "any" : "no" })}>
          Not answered
        </button>
        <button type="button" className="rn-chip" aria-pressed={filter.withText} onClick={() => onFilter({ ...filter, withText: !filter.withText })}>
          With words
        </button>
        <button type="button" className="rn-chip" aria-pressed={filter.localGuide} onClick={() => onFilter({ ...filter, localGuide: !filter.localGuide })}>
          Local Guides
        </button>
        {kit && (
          <button type="button" className="rn-chip" aria-pressed={filter.drafted} onClick={() => onFilter({ ...filter, drafted: !filter.drafted })}>
            Has a draft <span className="tabular-nums text-ink2">{count(drafted)}</span>
          </button>
        )}
        {filter.topic && (
          <button type="button" className="rn-chip" aria-pressed onClick={() => onFilter({ ...filter, topic: null })} title="Stop filtering by this topic">
            Topic: “{filter.topic}” <X className="size-3" aria-hidden />
            <span className="sr-only">Remove</span>
          </button>
        )}
        {any && (
          <Button variant="quiet" size="sm" onClick={() => onFilter({ ...NO_FILTER, sort: filter.sort })}>
            Clear filters
          </Button>
        )}
      </div>

      <p ref={top} tabIndex={-1} role="status" className="rounded-sm text-[11px] text-ink2 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc">
        {list.length === set.reviews.length ? "" : `${count(list.length)} of ${count(set.reviews.length)} reviews match · `}
        {rangeWords(current, size, list.length)}
      </p>

      {list.length ? (
        <div className="relative">
          <div ref={grid} className="grid grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))] auto-rows-[4px] gap-x-3">
            {shown.map((r) => (
              <div key={r.id} ref={refFor(r.id)} data-review={r.id} className="min-w-0" style={{ gridRowEnd: "span 40" }}>
                <ReviewCard review={r} query={filter.query} kit={kit} />
              </div>
            ))}
          </div>
          <div ref={ghosts} aria-hidden className="pointer-events-none absolute inset-0" />
        </div>
      ) : (
        <Empty title="No reviews match" action={any ? <Button onClick={() => onFilter({ ...NO_FILTER, sort: filter.sort })}>Clear filters</Button> : undefined}>
          {set.reviews.length ? "Try fewer filters, or another search." : "No reviews pulled for this business yet."}
        </Empty>
      )}

      {list.length > 0 && (
        <nav aria-label="Review pages" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-3">
          <span className="text-[11px] text-ink2 tabular-nums">{rangeWords(current, size, list.length)}</span>
          {/* The app's pager counts pages from 0; this page counts them from 1, as the address and the words do. */}
          <div className="[&>div]:mt-0">
            <Pager page={current - 1} pageCount={pages} onChange={(p) => goPage(p + 1)} />
          </div>
          <label className="flex items-center gap-2 text-[11px] text-ink2">
            Per page
            <select className="rn-in rn-btn-sm h-7 w-auto" value={size} onChange={(e) => changeSize(Number(e.target.value) as PageSize)}>
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
        </nav>
      )}
    </section>
  );
}
