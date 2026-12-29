"use client";

/**
 * The frame of every Local tool page. The tools are separate entries in the sidebar (lib/nav.ts), each in
 * its own app tab, and all work on the property's current business (LocalTool). The header's business
 * selector switches between the property's businesses; the property itself is only chosen in the sidebar.
 */

import { type ReactNode } from "react";
import Link from "next/link";
import { Bot, Grid3x3, Info, KeySquare, LayoutDashboard, LineChart, MessageSquareQuote, Swords, type LucideIcon } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { Frame } from "@/components/v2/Frame";
import type { LocalBusiness } from "@/lib/local/types";
import { BusinessSelect } from "./BusinessSelect";
import { LOCAL_BASE } from "./href";
import { Busy, Empty, FOCUS } from "./ui";

export { LOCAL_BASE, businessHref } from "./href";


/** The Local tools, as the sidebar lists them. Icons say what each does: the grid scans, the swords compare. */
export const SECTIONS: { key: string; label: string; icon: LucideIcon }[] = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "grid", label: "Map grid", icon: Grid3x3 },
  { key: "tracking", label: "Rank tracking", icon: LineChart },
  { key: "competitors", label: "Competitors", icon: Swords },
  { key: "keywords", label: "Keyword gaps", icon: KeySquare },
  { key: "ai", label: "AI visibility", icon: Bot },
  { key: "reviews", label: "Reviews", icon: MessageSquareQuote },
];


export function LocalShell({
  business,
  title = "Overview",
  subtitle,
  actions,
  tabs,
  inspector,
  inspectorLabel,
  flush = false,
  className = "",
  children,
}: {
  business: LocalBusiness;
  /** A row of the page's own tabs, in the fixed header (Frame's tabs). */
  tabs?: ReactNode;
  /** The tool's name. */
  title?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  inspector?: ReactNode;
  inspectorLabel?: string;
  /** For maps: the page doesn't scroll, and its child fills it. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Frame
      // A one-line description goes into an ⓘ beside the title, so the header is one row.
      // Anything richer than a sentence still shows as the subtitle.
      title={
        typeof subtitle === "string" ? (
          <span className="inline-flex items-center gap-1.5">
            {title}
            <Tooltip label={subtitle}>
              <button type="button" aria-label={`About ${title}: ${subtitle}`} className={`rounded-full text-ink3 hover:text-ink2 ${FOCUS}`}>
                <Info className="size-3.5" aria-hidden />
              </button>
            </Tooltip>
          </span>
        ) : (
          title
        )
      }
      subtitle={typeof subtitle === "string" ? undefined : subtitle}
      meta={<BusinessSelect business={business} />}
      actions={actions}
      tabs={tabs}
      inspector={inspector}
      inspectorLabel={inspectorLabel}
      flush={flush}
      className={className}
    >
      {children}
    </Frame>
  );
}

/** A section page while its business loads, or when there's no such business. */
export function LocalWaiting({ loading }: { id?: string; loading: boolean }) {
  return (
    <Frame title="Local business">
      {loading ? (
        <Busy>Loading…</Busy>
      ) : (
        <Empty title="Business not found" action={<Link href={LOCAL_BASE} className="rn-btn">Back to businesses</Link>}>
          It may have been deleted.
        </Empty>
      )}
    </Frame>
  );
}
