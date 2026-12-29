"use client";

import { Suspense, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Moon, Plus, Sun, X } from "lucide-react";
import { OPEN_COMMAND_EVENT } from "@/components/CommandPalette";
import { shortcut } from "@/components/minichat/frame";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { useTheme } from "@/components/providers/ThemeProvider";
import { BrandMark } from "@/components/ui/BrandMark";
import { pageFor } from "@/components/v2/shell/routes";
import { makeTab, tabLabel, type Tab } from "@/components/v2/shell/tabs";
import { close, move, readTabs, useCurrentKey, useTabs, visit } from "@/components/v2/shell/tabStore";
import { AccountMenu } from "./AccountMenu";

/**
 * The strip along the top: the logo, the open tabs, then notifications, theme and account.
 *
 * Tabs are links, so an ordinary click, ⌘-click and back and forward all work as usual. What's open
 * and where each tab points is in components/v2/shell/tabStore.ts.
 *
 * - Close with ×, a middle-click, or Delete on a focused tab.
 * - Drag a tab to move it, or press Shift and an arrow key on a focused one.
 * - The arrow keys, Home and End move the focus between tabs, and Enter opens one.
 *
 * These keys only work while a tab has the focus. Nothing here listens to the whole window, so the
 * app's, and the browser's own shortcuts are untouched.
 */

/** A press that moves less than this is a click. */
const DRAG_PX = 5;

const useSyncEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const openPalette = () => window.dispatchEvent(new Event(OPEN_COMMAND_EVENT));

/** Reports every address to the tabs. Its own component because useSearchParams needs a Suspense boundary. */
function TabTracker() {
  const pathname = usePathname() ?? "";
  const params = useSearchParams().toString();
  useSyncEffect(() => {
    // The address bar keeps the parameters exactly as they were written.
    const same = window.location.pathname === pathname;
    visit(pathname, same ? window.location.search : params ? `?${params}` : "");
  }, [pathname, params]);
  return null;
}

/** The tabs to draw. There's always one: the current page's even before it's saved, or else Overview. */
function useShownTabs(): { list: readonly Tab[]; current: string | null } {
  const pathname = usePathname() ?? "";
  const here = useCurrentKey();
  const { tabs, leaving } = useTabs();
  // Only while the closed tab's page is still on screen: another click may have gone somewhere else.
  const next = leaving?.key === here ? leaving.to : null;
  const current = next ?? here;
  let list = tabs;
  if (current && !tabs.some((t) => t.key === current)) {
    const made = makeTab(next ?? pathname);
    if (made) list = [...tabs, made];
  }
  if (!list.length) {
    const home = makeTab("/dashboard");
    if (home) list = [home];
  }
  return { list, current };
}

interface Drag {
  key: string;
  pointer: number;
  startX: number;
  /** Where the tab was, for Escape. */
  from: number;
  moving: boolean;
}

export function TabStrip({ version }: { version: string }) {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const { list, current } = useShownTabs();
  const strip = useRef<HTMLElement>(null);
  const cells = useRef(new Map<string, HTMLDivElement>());
  const links = useRef(new Map<string, HTMLAnchorElement>());
  /** The tab Tab goes to: the last one focused, or else the current one. */
  const [lastFocused, setLastFocused] = useState<string | null>(null);
  const entry = list.some((t) => t.key === lastFocused) ? lastFocused : (current ?? list[0]?.key);
  const onlyHome = list.length === 1 && list[0].key === "/dashboard";

  // Keep the current tab in view. It sets scrollLeft itself: scrollIntoView could also scroll the boxes around the strip.
  const order = list.map((t) => t.key).join(" ");
  const label = list.map(tabLabel).join(" ");
  const [dragging, setDragging] = useState<{ key: string; dx: number } | null>(null);
  const isDragging = dragging !== null;
  useEffect(() => {
    const reveal = () => {
      const box = strip.current;
      const cell = current ? cells.current.get(current) : null;
      if (!box || !cell || isDragging) return;
      const add = box.querySelector<HTMLElement>("[data-add]")?.offsetWidth ?? 0;
      const left = cell.offsetLeft;
      if (left < box.scrollLeft) box.scrollLeft = left;
      else if (left + cell.offsetWidth > box.scrollLeft + box.clientWidth - add) box.scrollLeft = left + cell.offsetWidth - box.clientWidth + add;
    };
    reveal();
    const box = strip.current;
    if (!box) return;
    const sizes = new ResizeObserver(reveal);
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [current, order, label, isDragging]);

  // A mouse wheel only scrolls up and down, and the strip only scrolls sideways.
  useEffect(() => {
    const box = strip.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || box.scrollWidth <= box.clientWidth) return;
      box.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      e.preventDefault();
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, []);

  const focusTab = (key: string) => requestAnimationFrame(() => links.current.get(key)?.focus());

  const closeTab = (key: string, focusNext: boolean) => {
    if (onlyHome) return;
    const i = list.findIndex((t) => t.key === key);
    const near = list[i + 1] ?? list[i - 1];
    const href = close(key);
    if (focusNext && near) focusTab(near.key);
    if (href) router.push(href);
  };

  /* ------------------------------------------------------------------ dragging */

  const drag = useRef<Drag | null>(null);
  /** The click that follows a drag must not open the tab. */
  const dragged = useRef(false);

  const onPointerDown = (e: ReactPointerEvent, key: string) => {
    dragged.current = false;
    // Touch scrolls the strip instead.
    if (e.button !== 0 || e.pointerType === "touch" || (e.target as Element).closest("[data-close]")) return;
    drag.current = { key, pointer: e.pointerId, startX: e.clientX, from: readTabs().tabs.findIndex((t) => t.key === key), moving: false };
  };

  useEffect(() => {
    const end = () => {
      drag.current = null;
      setDragging(null);
    };
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      if (!d.moving && Math.abs(e.clientX - d.startX) < DRAG_PX) return;
      d.moving = true;
      dragged.current = true;
      const box = strip.current;
      if (box) {
        // Near either end of the strip, scroll it along.
        const edge = box.getBoundingClientRect();
        const step = e.clientX < edge.left + 32 ? -12 : e.clientX > edge.right - 64 ? 12 : 0;
        const before = box.scrollLeft;
        if (step) box.scrollLeft += step;
        d.startX -= box.scrollLeft - before;
      }
      // Once the tab is more than halfway over its neighbour, they swap places.
      let dx = e.clientX - d.startX;
      for (let guard = 0; guard < 40; guard += 1) {
        const keys = readTabs().tabs.map((t) => t.key);
        const i = keys.indexOf(d.key);
        const side = dx > 0 ? 1 : -1;
        const width = cells.current.get(keys[i + side])?.offsetWidth ?? 0;
        if (i < 0 || !width || Math.abs(dx) <= width / 2) break;
        move(d.key, i + side);
        d.startX += side * width;
        dx -= side * width;
      }
      setDragging({ key: d.key, dx });
    };
    const onUp = (e: PointerEvent) => {
      if (drag.current?.pointer === e.pointerId) end();
      // The drag's own click comes straight after this, and not always on a tab. Left on, this would
      // ignore the next press of Enter instead.
      if (dragged.current) setTimeout(() => (dragged.current = false), 0);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      const d = drag.current;
      if (e.key !== "Escape" || !d?.moving) return;
      e.preventDefault();
      e.stopPropagation();
      move(d.key, d.from);
      end();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", end);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", end);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  /* ------------------------------------------------------------------ keys and clicks */

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const key = (e.target as Element).closest<HTMLElement>("[data-tab-link]")?.dataset.tabLink;
    if (!key || e.metaKey || e.ctrlKey || e.altKey) return;
    const i = list.findIndex((t) => t.key === key);
    const last = list.length - 1;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (e.shiftKey) return;
      e.preventDefault();
      closeTab(key, true);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? last : e.key === "ArrowLeft" ? i - 1 : i + 1;
    if (e.shiftKey) {
      move(key, to);
      focusTab(key);
      return;
    }
    // Past either end, go round to the other.
    const next = list[(to + list.length) % list.length];
    if (next) links.current.get(next.key)?.focus();
  };

  const onMiddleClick = (e: ReactMouseEvent, key: string) => {
    if (e.button !== 1) return;
    // Otherwise the link would also open in a new window.
    e.preventDefault();
    closeTab(key, false);
  };

  return (
    <header className="wb-tabs print:hidden">
      <Link href="/dashboard" prefetch={false} aria-label="RanknestAI dashboard" title="Dashboard" className="wb-home">
        <BrandMark size={22} decorative />
      </Link>
      <nav ref={strip} aria-label="Open tabs" onKeyDown={onKeyDown} className="wb-tabs-in">
        {list.map((tab) => {
          const page = pageFor(tab.href);
          if (!page) return null;
          const Icon = page.icon;
          const name = tabLabel(tab);
          const on = tab.key === current;
          const tabIndex = tab.key === entry ? 0 : -1;
          const moving = dragging?.key === tab.key;
          return (
            <div
              key={tab.key}
              ref={(el) => {
                if (el) cells.current.set(tab.key, el);
                else cells.current.delete(tab.key);
              }}
              data-current={on || undefined}
              data-dragging={moving || undefined}
              style={moving ? { transform: `translateX(${dragging.dx}px)` } : undefined}
              onPointerDown={(e) => onPointerDown(e, tab.key)}
              // Stops the middle button's scroll mode, so its click reaches onAuxClick.
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => onMiddleClick(e, tab.key)}
              onClickCapture={(e) => {
                if (!dragged.current) return;
                dragged.current = false;
                e.preventDefault();
                e.stopPropagation();
              }}
              className="wb-tab"
            >
              <Link
                ref={(el) => {
                  if (el) links.current.set(tab.key, el);
                  else links.current.delete(tab.key);
                }}
                href={tab.href}
                prefetch={false}
                draggable={false}
                data-tab-link={tab.key}
                aria-current={on ? "page" : undefined}
                aria-keyshortcuts="Delete Shift+ArrowLeft Shift+ArrowRight"
                title={name === page.toolLabel ? name : `${name} (${page.toolLabel})`}
                tabIndex={tabIndex}
                onFocus={() => setLastFocused(tab.key)}
                onBlur={() => setLastFocused(null)}
                className="wb-tab-link"
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{name}</span>
              </Link>
              {!onlyHome && (
                <button
                  type="button"
                  data-close
                  aria-label={`Close ${name}`}
                  title="Close tab"
                  tabIndex={tabIndex}
                  onFocus={() => setLastFocused(tab.key)}
                  onBlur={() => setLastFocused(null)}
                  onClick={() => closeTab(tab.key, true)}
                  className="wb-tab-x"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              )}
            </div>
          );
        })}
        <div data-add className="wb-tab-add">
          <button type="button" aria-label="Open another tool" title={`Open another tool (${shortcut("K")})`} suppressHydrationWarning onClick={openPalette} className="wb-ibtn">
            <Plus aria-hidden className="size-4" />
          </button>
        </div>
      </nav>
      <div className="flex flex-none items-center gap-0.5 px-2">
        <NotificationBell />
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          className="wb-ibtn"
        >
          {theme === "dark" ? <Sun aria-hidden className="size-4" /> : <Moon aria-hidden className="size-4" />}
        </button>
        <AccountMenu version={version} />
      </div>
      <Suspense fallback={null}>
        <TabTracker />
      </Suspense>
    </header>
  );
}
