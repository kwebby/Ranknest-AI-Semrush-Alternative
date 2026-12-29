"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Frame } from "@/components/v2/Frame";
import { CARD_WIDTH } from "./ui";

/**
 * A Settings page: its name, what it's for (with the page's main button beside it), then its cards.
 * The sidebar lists the nine pages, so none of them lists the others again.
 */
export function SettingsPage({
  title,
  description,
  meta,
  action,
  sections,
  tabs,
  inspector,
  inspectorLabel,
  flush = false,
  children,
}: {
  title: string;
  description: ReactNode;
  /** Small text on the right of the heading, such as when the page last checked. */
  meta?: ReactNode;
  /** Buttons beside the description. */
  action?: ReactNode;
  /** A long page's parts, as links under the heading. Each `id` is a Panel's or another element's. */
  sections?: PageSection[];
  /** Or something else in that row, such as filters. */
  tabs?: ReactNode;
  inspector?: ReactNode;
  inspectorLabel?: string;
  /** The page lays out and scrolls its own areas. Its description and buttons stay put. */
  flush?: boolean;
  children: ReactNode;
}) {
  const intro = (
    <div className={`flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 ${flush ? "px-4 pb-3" : CARD_WIDTH}`}>
      <p className="min-w-0 flex-1 basis-80 text-xs leading-[18px] text-ink2">{description}</p>
      {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
  return (
    <Frame
      title={title}
      meta={meta}
      tabs={tabs ?? (sections && sections.length > 1 ? <JumpTo sections={sections} /> : undefined)}
      inspector={inspector}
      inspectorLabel={inspectorLabel}
      flush={flush}
      className={flush ? "" : "gap-4"}
    >
      {intro}
      {children}
    </Frame>
  );
}

/**
 * Whether the side panel sits beside the page (windows over 1060 px wide, as in shell.css). Below it,
 * it takes a third of a small window, so a page opens it there only once something is picked.
 */
export function usePanelBeside(): boolean {
  const [beside, setBeside] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1061px)");
    const read = () => setBeside(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  return beside;
}

export interface PageSection {
  id: string;
  label: string;
}

/** How far down the main area a section may start and still count as the one being read. */
const READING_LINE = 90;

/** Links to the parts of a long page. They stay put while it scrolls and mark the part being read. */
function JumpTo({ sections }: { sections: PageSection[] }) {
  const [current, setCurrent] = useState<string | null>(null);
  const ids = sections.map((s) => s.id).join(" ");

  useEffect(() => {
    const main = document.querySelector<HTMLElement>("[data-frame-main]");
    if (!main) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const top = main.getBoundingClientRect().top;
      const shown = ids.split(" ").filter((id) => document.getElementById(id));
      const passed = shown.filter((id) => document.getElementById(id)!.getBoundingClientRect().top - top <= READING_LINE);
      const atEnd = main.scrollTop + main.clientHeight >= main.scrollHeight - 2;
      const reading = main.scrollTop < 8 ? shown[0] : atEnd ? shown[shown.length - 1] : (passed[passed.length - 1] ?? shown[0]);
      setCurrent(reading ?? null);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    onScroll();
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      main.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [ids]);

  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    // The keyboard carries on from the section, not from this row.
    if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
    el.focus({ preventScroll: true });
  };

  return (
    <nav aria-label="On this page" className="-mx-1 flex gap-0.5 overflow-x-auto px-1 pb-2 pt-0.5 [scrollbar-width:none]">
      {sections.map((s) => (
        <a
          key={s.id}
          href={`#${s.id}`}
          aria-current={current === s.id ? "location" : undefined}
          onClick={(e) => {
            // The address stays as it is: a hash on /settings is forwarded to an old card's new page (SettingsShell).
            e.preventDefault();
            go(s.id);
          }}
          className={`flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-xs focus-visible:outline-2 focus-visible:outline-acc ${
            current === s.id ? "bg-panel font-medium text-ink" : "text-ink2 hover:text-ink"
          }`}
        >
          {s.label}
        </a>
      ))}
    </nav>
  );
}
