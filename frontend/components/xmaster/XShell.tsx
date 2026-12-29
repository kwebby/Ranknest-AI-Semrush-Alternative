"use client";

/**
 * The X Master section shell: who the profile is, the section tabs, and one page.
 *
 * Tabs rather than a second sidebar, because the host app already owns the left rail and a
 * nested rail would make the section feel bolted on rather than native. They're links, so each
 * page keeps its own address; the browser tab is named by the shell, from the handle in it.
 */

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeft, Bookmark, Database, Images, LayoutDashboard, LayoutTemplate,
  MessageSquare, PenLine, Radar, SlidersHorizontal, Sparkles, type LucideIcon,
} from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Frame } from "@/components/v2/Frame";
import type { XProfile } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { XAvatar } from "./pictures";
import { Busy, Empty, FOCUS } from "./ui";

const BASE = "/ai/x-master";

/**
 * The section tabs.
 *
 * Icons are chosen for what the tab DOES rather than for visual variety: Radar for trackers
 * because it watches, Database for the index because it stores, PenLine for the composer
 * because it writes. They go first when there's little room, so every name stays readable.
 */
export const SECTIONS: { key: string; label: string; icon: LucideIcon }[] = [
  { key: "", label: "Overview", icon: LayoutDashboard },
  { key: "compose", label: "Composer", icon: PenLine },
  { key: "ideas", label: "Ideas", icon: Sparkles },
  { key: "saved", label: "Saved", icon: Bookmark },
  { key: "templates", label: "Templates", icon: LayoutTemplate },
  { key: "trackers", label: "Trackers", icon: Radar },
  { key: "index", label: "Index", icon: Database },
  { key: "chat", label: "Chat", icon: MessageSquare },
  { key: "media", label: "Media", icon: Images },
  { key: "settings", label: "Settings", icon: SlidersHorizontal },
];

/** Trackers only read live X data, so without any there's no tab for them. */
export const sectionsFor = (live: boolean): typeof SECTIONS => SECTIONS.filter((s) => live || s.key !== "trackers");

export const profileHref = (handle: string, section = ""): string => `${BASE}/${handle}${section ? `/${section}` : ""}`;

/** Back to every profile. */
export const ProfilesLink = () => (
  <Link href={BASE} className={`inline-flex shrink-0 items-center gap-1.5 rounded-sm text-xs text-acc-ink hover:underline ${FOCUS}`}>
    <ArrowLeft className="size-3.5" aria-hidden /> Profiles
  </Link>
);

function Tabs({ handle }: { handle: string }) {
  const pathname = usePathname();
  const live = !!useXData()?.on;
  const base = profileHref(handle);
  // The trailing segment identifies the tab; the overview has none.
  const current = pathname === base ? "" : (pathname.split("/").pop() ?? "");
  const strip = useRef<HTMLElement>(null);

  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);

  return (
    <nav
      ref={strip}
      aria-label="Profile sections"
      className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {sectionsFor(live).map((s) => {
        const active = current === s.key;
        const Icon = s.icon;
        return (
          <Link
            key={s.key || "overview"}
            href={profileHref(handle, s.key)}
            aria-current={active ? "page" : undefined}
            className={`flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-[7px] text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${active ? "bg-line font-medium text-ink" : "text-ink2 hover:text-ink"}`}
          >
            <Icon className="size-3.5 shrink-0 max-[1200px]:hidden" aria-hidden />
            {s.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function XShell({
  profile,
  owner,
  title,
  subtitle,
  actions,
  inspector,
  inspectorLabel,
  flush = false,
  className = "",
  children,
}: {
  profile: XProfile;
  owner?: { avatarUrl: string | null; displayName: string | null; followers: number; isVerified: boolean } | null;
  /** The page's own heading, with the way back to every profile. The overview has none. */
  title?: string;
  subtitle?: ReactNode;
  /** Buttons beside the heading. */
  actions?: ReactNode;
  inspector?: ReactNode;
  inspectorLabel?: string;
  /** For boards and columns: the page doesn't scroll, and its child fills it. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const facts = [`#${profile.seq}`, `@${profile.handle}`, owner?.isVerified ? "verified" : "", owner && owner.followers > 0 ? `${owner.followers.toLocaleString()} followers` : ""];

  return (
    <Frame
      title={
        <span className="flex min-w-0 items-center gap-2">
          <XAvatar src={owner?.avatarUrl} name={profile.name} size={22} />
          <span className="min-w-0">{profile.name}</span>
        </span>
      }
      meta={
        <span className="inline-flex items-center gap-1.5">
          <BrandIcon name="x" size={16} showTitle={false} />
          {facts.filter(Boolean).join(", ")}
        </span>
      }
      tabs={<Tabs handle={profile.handle} />}
      inspector={inspector}
      inspectorLabel={inspectorLabel}
      flush={flush}
      className={className}
    >
      {title && (
        <div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 ${flush ? "!shrink-0 px-4 pb-3" : ""}`}>
          <div className="flex min-w-0 flex-[1_1_320px] items-center gap-4">
            <ProfilesLink />
            <div className="min-w-0">
              <h2 className="text-[13px] leading-5 font-semibold text-ink">{title}</h2>
              {subtitle && <div className="text-[11px] leading-4 text-ink2">{subtitle}</div>}
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </Frame>
  );
}

/** A section page while its profile loads, or when there's no such profile. */
export function XWaiting({ handle, loading }: { handle: string; loading: boolean }) {
  return (
    <Frame title={`@${handle}`} tabs={loading ? <Tabs handle={handle} /> : undefined}>
      {loading ? (
        <Busy>Loading…</Busy>
      ) : (
        <Empty
          title="Profile not found"
          action={
            <Link href={BASE} className="rn-btn">
              Back to profiles
            </Link>
          }
        >
          It may have been deleted.
        </Empty>
      )}
    </Frame>
  );
}
