"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, CalendarDays, Check, ChevronLeft, ChevronRight, Keyboard, Loader2, X } from "lucide-react";
import { BrandMark } from "@/components/ui/BrandMark";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  PLANNER_VIEWS,
  addDays,
  dayKey,
  isDayKey,
  pageFor,
  parseDay,
  today,
  type PlannerItemRecord,
  type PlannerView,
} from "@/lib/planner/types";
import { PLANNER_CHANGED } from "@/components/minichat/frame";
import { PlannerCanvas, fromPlanner, isTyping, type PlannerCanvasHandle } from "./PlannerCanvas";
import { modKey } from "./PlannerToolbar";
import type { SaveStatus } from "./serialize";

/**
 * /dashboard/planner — the Planner, full screen over the app shell like AI Flow's canvas.
 *
 * The URL is the source of truth for where the user is (`?view=month|week|day&date=…&focus=…`)
 * so a link from the dock's "Open in Notes", the command palette or a reload lands on the same
 * page. Moving around rewrites it in place (history.replaceState — Next's router follows it
 * without a round trip), and a link pushed from outside while the planner is open is followed.
 *
 * `date` is an anchor day, not the page key: switching Week → Month → Day keeps the same day in
 * view, and stepping a month from the 31st lands on the last day of a shorter month.
 *
 * Each page is its own board (`<PlannerCanvas key={page.id}>`): changing page unmounts the old
 * board, which saves what is left, and mounts a fresh one.
 */

const VIEW_KEY = "seofy.planner.view";
const VIEW_LABEL: Record<PlannerView, string> = { month: "Month", week: "Week", day: "Day" };
const isView = (v: unknown): v is PlannerView => typeof v === "string" && (PLANNER_VIEWS as readonly string[]).includes(v);

interface Nav {
  view: PlannerView;
  date: string;
  focus: string | null;
}

function rememberedView(): PlannerView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (isView(v)) return v;
  } catch {
    /* private window — month is the default */
  }
  return "month";
}

/** A day a person could mean: rejects the years a half-typed date field passes through (0202…). */
const sane = (day: string | null | undefined): day is string => {
  if (!isDayKey(day)) return false;
  const y = parseDay(day)!.getFullYear();
  return y >= 1900 && y <= 2300;
};

function navFrom(params: URLSearchParams | null, fallbackView: PlannerView): Nav {
  const view = params?.get("view");
  const date = params?.get("date");
  const focus = params?.get("focus");
  return {
    view: isView(view) ? view : fallbackView,
    date: sane(date) ? date : dayKey(today()),
    focus: focus && /^[\w:.-]{1,120}$/.test(focus) ? focus : null,
  };
}

const hrefOf = (n: Nav) => {
  const qs = new URLSearchParams({ view: n.view, date: n.date });
  if (n.focus) qs.set("focus", n.focus);
  return `/dashboard/planner?${qs.toString()}`;
};

function stepDate(view: PlannerView, date: string, dir: 1 | -1): string {
  const d = parseDay(date) ?? today();
  if (view === "month") {
    const first = new Date(d.getFullYear(), d.getMonth() + dir, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return dayKey(new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last)));
  }
  return dayKey(addDays(d, dir * (view === "week" ? 7 : 1)));
}

/* ------------------------------------------------------------------ header parts */

function SaveState({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  return (
    <div aria-live="polite" className="flex shrink-0 items-center text-[11px] text-ink2">
      {status === "saving" && (
        <span className="inline-flex items-center gap-1.5">
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> Saving…
        </span>
      )}
      {status === "saved" && (
        <span className="inline-flex items-center gap-1.5">
          <Check aria-hidden className="h-3.5 w-3.5 text-acc" /> Saved
        </span>
      )}
      {status === "error" && (
        <span className="inline-flex items-center gap-2">
          <StatusMark tone="bad" className="text-ink">
            Couldn&apos;t save
          </StatusMark>
          <button type="button" onClick={onRetry} className="rn-btn rn-btn-sm">
            Retry
          </button>
        </span>
      )}
    </div>
  );
}

const SHORTCUTS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Tools",
    rows: [
      ["H or Space + drag", "Hand: pan (the default)"],
      ["V", "Select and move (stays on)"],
      ["N", "Note (or double-click a day page)"],
      ["S", "Sticky note"],
      ["T", "Text"],
      ["R / O", "Rectangle / ellipse"],
      ["L", "Stickers and logos"],
      ["I", "Picture (or paste, or drop)"],
      ["D", "AI Flow document"],
      ["P", "Pen"],
      ["M", "Highlighter"],
      ["E", "Eraser"],
      ["A", "Connector"],
      ["Drag an edge", "Connect, or create where you let go"],
      ["Q", "Keep the tool after placing"],
    ],
  },
  {
    title: "Editing",
    rows: [
      ["⌘Z / ⌘⇧Z", "Undo / redo"],
      ["⌘C / ⌘V", "Copy / paste items, pictures or text"],
      ["⌘D", "Duplicate"],
      ["⌘A", "Select everything"],
      ["⌫", "Delete"],
      ["[ / ]", "Send back / bring to front"],
      ["Arrows", "Nudge (⇧ for 10)"],
      ["↵", "Edit the selected note"],
      ["⇧ or ⌘ + drag", "Select several"],
      ["Right-click", "More: move to a date, lock…"],
      ["Esc", "Cancel, deselect, back to the hand"],
    ],
  },
  {
    title: "Pages",
    rows: [
      ["Click a day", "Open it (month and week)"],
      ["1 / 2 / 3", "Month / week / day"],
      ["⌥← / ⌥→", "Previous / next"],
      ["⌥T", "Today"],
      ["?", "These shortcuts"],
    ],
  },
];

function Shortcuts({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const mod = modKey();
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    // Escape closes the list and nothing else: caught before the board's own Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      // Back to what had the focus, unless the user has put it somewhere else.
      if (before?.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true });
    };
  }, [open, setOpen]);
  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label="Keyboard shortcuts (?)"
        title="Keyboard shortcuts (?)"
        className={`rn-btn rn-btn-icon ${open ? "bg-raise" : ""}`}
      >
        <Keyboard aria-hidden className="!h-[17px] !w-[17px]" />
      </button>
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label="Keyboard shortcuts"
          tabIndex={-1}
          className="rn-pop absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-64px)] w-[min(640px,calc(100vw-24px))] overflow-y-auto px-4 pb-4 pt-3 focus:outline-none"
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-ink">Keyboard shortcuts</h2>
            <button type="button" aria-label="Close" title="Close" onClick={() => setOpen(false)} className="rn-btn rn-btn-sm rn-btn-icon rn-btn-quiet">
              <X aria-hidden />
            </button>
          </div>
          <div className="grid gap-x-7 gap-y-3 sm:grid-cols-2">
            {SHORTCUTS.map((group) => (
              <section key={group.title} aria-label={group.title} className={group.title === "Tools" ? "sm:row-span-2" : ""}>
                <h3 className="mb-1 text-xs font-medium text-ink2">{group.title}</h3>
                <dl>
                  {group.rows.map(([keys, label]) => (
                    <div key={label} className="flex items-center justify-between gap-3 py-[3px] text-xs text-ink">
                      <dt>{label}</dt>
                      <dd className="shrink-0 whitespace-nowrap rounded-[4px] border border-line2 px-1.5 text-[11px] leading-[17px] text-ink2">
                        {mod === "⌘" ? keys : keys.replace(/⌘/g, "Ctrl+").replace(/⌥/g, "Alt+")}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const VIEWS = PLANNER_VIEWS.map((v, i) => ({ value: v, label: VIEW_LABEL[v], title: `${VIEW_LABEL[v]} (${i + 1})` }));

/* ------------------------------------------------------------------ the app */

export function PlannerApp() {
  const params = useSearchParams();
  const [nav, setNav] = useState<Nav>(() => navFrom(params, rememberedView()));
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Select picked on purpose (V or the rail) is kept from one page's board to the next.
  const [keepSelect, setKeepSelect] = useState(false);
  const canvasRef = useRef<PlannerCanvasHandle>(null);
  const navRef = useRef(nav);
  navRef.current = nav;

  const page = useMemo(() => pageFor(nav.view, parseDay(nav.date) ?? today()), [nav.view, nav.date]);
  const pageRef = useRef(page);
  pageRef.current = page;

  // Keep the address in step with where the user is.
  useEffect(() => {
    const href = hrefOf(nav);
    if (`${window.location.pathname}${window.location.search}` !== href) window.history.replaceState(null, "", href);
  }, [nav]);

  // …and follow a link pushed from outside (the dock's "Open in Notes") while the planner is open.
  const search = params?.toString() ?? "";
  useEffect(() => {
    const next = navFrom(new URLSearchParams(search), navRef.current.view);
    const cur = navRef.current;
    if (next.view !== cur.view || next.date !== cur.date || next.focus !== cur.focus) {
      const samePage = pageFor(next.view, parseDay(next.date)!).id === pageRef.current.id;
      setNav(next);
      if (samePage && next.focus) canvasRef.current?.focusItem(next.focus);
    }
  }, [search]);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, nav.view);
    } catch {
      /* remembering the view is a convenience */
    }
  }, [nav.view]);

  // A fresh board has saved nothing yet.
  useEffect(() => setStatus("idle"), [page.id]);

  useEffect(() => {
    const before = document.title;
    document.title = `${page.label} · Planner`;
    return () => {
      document.title = before;
    };
  }, [page.label]);

  const go = useCallback((view: PlannerView, day: string, focus?: string) => {
    if (!sane(day)) return;
    const target = pageFor(view, parseDay(day)!);
    setNav({ view, date: day, focus: focus ?? null });
    if (focus && target.id === pageRef.current.id) canvasRef.current?.focusItem(focus);
  }, []);

  const setView = useCallback((view: PlannerView) => setNav((n) => ({ view, date: n.date, focus: null })), []);
  const step = useCallback((dir: 1 | -1) => setNav((n) => ({ view: n.view, date: stepDate(n.view, n.date, dir), focus: null })), []);
  const goToday = useCallback(() => setNav((n) => ({ view: n.view, date: dayKey(today()), focus: null })), []);

  // The dock's quick note: the board shows it at once if it is on this page, and a month or
  // week page refreshes its note lists.
  useEffect(() => {
    const onAdded = (e: Event) => {
      const record = (e as CustomEvent<PlannerItemRecord>).detail;
      if (record && typeof record.id === "string" && typeof record.page === "string") canvasRef.current?.itemAdded(record);
    };
    window.addEventListener("planner:item-added", onAdded);
    return () => window.removeEventListener("planner:item-added", onAdded);
  }, []);

  // AI chat changed, moved or deleted items (components/planner/live): the board reads its page
  // again if it is one of them, and a month or week page refreshes its note lists.
  useEffect(() => {
    const onChanged = (e: Event) => {
      const pages = (e as CustomEvent<{ pages?: unknown }>).detail?.pages;
      canvasRef.current?.reloadPage(Array.isArray(pages) ? pages.filter((p): p is string => typeof p === "string") : undefined);
    };
    window.addEventListener(PLANNER_CHANGED, onChanged);
    return () => window.removeEventListener(PLANNER_CHANGED, onChanged);
  }, []);

  // ⌥←/⌥→/⌥T are the page's, and are taken before anything below sees them (window, capture
  // phase): a clicked item, or a marquee selection, holds the focus, and xyflow moves the
  // selection on any arrow key whatever the modifiers — ⌥→ nudged the item and the page stayed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.code !== "ArrowLeft" && e.code !== "ArrowRight" && e.code !== "KeyT") return;
      if (isTyping(e.target) || !fromPlanner(e.target)) return;
      // An open document, menu or dialog on the board owns the keyboard.
      if (document.querySelector('[data-planner-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "KeyT") goToday();
      else step(e.code === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, goToday]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || !fromPlanner(e.target)) return;
      // An open document, menu or dialog on the board owns the keyboard.
      if (document.querySelector('[data-planner-modal="true"]')) return;
      if (e.key === "1" || e.key === "2" || e.key === "3") {
        e.preventDefault();
        setView(PLANNER_VIEWS[Number(e.key) - 1]);
      } else if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
      } else if (e.key === "Escape" && shortcutsOpen) {
        setShortcutsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setView, shortcutsOpen]);

  const isToday = page.start <= today() && today() <= page.end;
  const unit = nav.view === "month" ? "month" : nav.view === "week" ? "week" : "day";

  return (
    <div data-planner-root className="fixed inset-0 z-[60] flex flex-col bg-bg text-ink">
      <header className="nokey relative z-10 flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        {/* The smallest windows have no room for it, and Dashboard beside it goes to the same page. */}
        <Link
          href="/dashboard"
          aria-label="RanknestAI home"
          title="RanknestAI home"
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-raise min-[1100px]:flex"
        >
          <BrandMark size={24} decorative />
        </Link>
        <Link href="/dashboard" title="Back to the dashboard" className="rn-btn px-2.5">
          <ArrowLeft aria-hidden className="!h-[15px] !w-[15px]" /> <span className="max-sm:sr-only">Dashboard</span>
        </Link>
        <div className="flex shrink-0 items-center gap-[7px] pl-1 pr-1.5 max-md:sr-only">
          <CalendarDays aria-hidden className="h-[17px] w-[17px] text-acc" />
          <h1 className="text-[14px] font-semibold text-ink">Planner</h1>
        </div>

        <Segmented label="View" options={VIEWS} value={nav.view} onChange={setView} className="shrink-0" />

        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => step(-1)} className="rn-btn rn-btn-icon" aria-label={`Previous ${unit} (⌥←)`} title={`Previous ${unit} (⌥←)`}>
            <ChevronLeft aria-hidden className="!h-4 !w-4" />
          </button>
          <button
            type="button"
            onClick={goToday}
            disabled={isToday && nav.date === dayKey(today())}
            className="rn-btn disabled:hover:bg-transparent"
            title="Today (⌥T)"
          >
            Today
          </button>
          <button type="button" onClick={() => step(1)} className="rn-btn rn-btn-icon" aria-label={`Next ${unit} (⌥→)`} title={`Next ${unit} (⌥→)`}>
            <ChevronRight aria-hidden className="!h-4 !w-4" />
          </button>
        </div>

        <div aria-live="polite" title={page.label} className="min-w-0 flex-1 truncate pl-1 text-[14px] font-semibold text-ink max-md:sr-only">
          {page.label}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2.5">
          <SaveState status={status} onRetry={() => canvasRef.current?.retrySave()} />
          <label className="hidden sm:block" title="Go to a date">
            <span className="sr-only">Go to a date</span>
            <input
              type="date"
              value={nav.date}
              onChange={(e) => {
                const v = e.target.value;
                if (sane(v)) setNav((n) => ({ view: n.view, date: v, focus: null }));
              }}
              className="rn-in h-8 w-[138px]"
            />
          </label>
          <Shortcuts open={shortcutsOpen} setOpen={setShortcutsOpen} />
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <PlannerCanvas
          key={page.id}
          ref={canvasRef}
          page={page}
          focus={nav.focus}
          onStatus={setStatus}
          onGo={go}
          keepSelect={keepSelect}
          onKeepSelect={setKeepSelect}
        />
      </main>
    </div>
  );
}

export default PlannerApp;
