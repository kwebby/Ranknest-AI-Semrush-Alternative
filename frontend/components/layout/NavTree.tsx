"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { Popover } from "@/components/v2/shell/Popover";
import { activeFor, TREE } from "@/components/v2/shell/routes";
import { resumeHref } from "@/components/v2/shell/tabs";
import { useCurrentKey, useTabs } from "@/components/v2/shell/tabStore";
import type { NavGroup } from "@/lib/nav";

/**
 * The sidebar's tools, from lib/nav.ts (add a tool there, never here). With the sidebar open, it's a
 * tree with one group open at a time: the current page's, until you open another. Going to a page in
 * another group opens that group. With the sidebar collapsed, each group is a button with a menu.
 *
 * A tool that's open in another tab goes back to the page you left there (tabs.ts, resumeHref).
 */
export function NavTree({ mini }: { mini: boolean }) {
  const pathname = usePathname() ?? "";
  const active = activeFor(pathname);
  const here = active?.group.key ?? null;
  /** The group opened by hand ("" for none). null: the page's own. Going to another group forgets it. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [seen, setSeen] = useState(here);
  if (seen !== here) {
    setSeen(here);
    setChosen(null);
  }
  const openGroup = chosen ?? here;

  return (
    <nav aria-label="Tools" className="flex flex-col gap-0.5 p-2">
      {TREE.map((group) =>
        mini ? (
          <GroupMenu key={group.key} group={group} current={group.key === here} child={active?.child.href ?? null} />
        ) : (
          <GroupBranch
            key={group.key}
            group={group}
            current={group.key === here}
            child={active?.child.href ?? null}
            open={openGroup === group.key}
            onToggle={() => setChosen(openGroup === group.key ? "" : group.key)}
          />
        ),
      )}
    </nav>
  );
}

function useToolHref(): (href: string) => string {
  const { tabs } = useTabs();
  const current = useCurrentKey();
  return (href) => resumeHref(tabs, href, current);
}

interface GroupProps {
  group: NavGroup;
  /** The page on screen is in this group. */
  current: boolean;
  /** The current tool's address. */
  child: string | null;
}

function GroupBranch({ group, current, child, open, onToggle }: GroupProps & { open: boolean; onToggle: () => void }) {
  const toolHref = useToolHref();
  const id = useId();
  const Icon = group.icon;
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} data-current={current || undefined} onClick={onToggle} className="wb-group">
        <Icon aria-hidden className="size-[17px] shrink-0" />
        <span className="min-w-0 flex-1 truncate">{group.label}</span>
        <ChevronRight aria-hidden className={`size-3.5 shrink-0 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <ul id={id} className="wb-branch">
          {group.children.map((tool) => {
            const ToolIcon = tool.icon;
            return (
              <li key={tool.href}>
                <Link href={toolHref(tool.href)} prefetch={false} title={tool.description} aria-current={tool.href === child ? "page" : undefined} className="wb-tool">
                  <ToolIcon aria-hidden className="size-[15px] shrink-0" />
                  <span className="truncate">{tool.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function GroupMenu({ group, current, child }: GroupProps) {
  const toolHref = useToolHref();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const Icon = group.icon;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={current ? `${group.label}, current section` : group.label}
        title={group.label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-current={current || undefined}
        onClick={() => setOpen((v) => !v)}
        className="wb-group"
      >
        <Icon aria-hidden className="size-[17px] shrink-0" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="right-start" width={232} gap={12} label={group.label} id={id}>
        <p role="none" className="px-2.5 pt-1.5 pb-2 font-semibold">
          {group.label}
        </p>
        {group.children.map((tool) => {
          const ToolIcon = tool.icon;
          return (
            <Link
              key={tool.href}
              role="menuitem"
              tabIndex={-1}
              href={toolHref(tool.href)}
              prefetch={false}
              title={tool.description}
              aria-current={tool.href === child ? "page" : undefined}
              onClick={() => {
                setOpen(false);
                button.current?.focus();
              }}
              className="wb-item"
            >
              <ToolIcon aria-hidden className="size-[15px] shrink-0" />
              <span className="min-w-0 flex-1 truncate">{tool.label}</span>
            </Link>
          );
        })}
      </Popover>
    </>
  );
}
