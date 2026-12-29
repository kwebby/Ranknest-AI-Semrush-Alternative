"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Anchor, History, Lightbulb, ListTree, type LucideIcon } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { InspectorSection, useWide } from "@/components/reports/kit";
import { Frame } from "@/components/v2/Frame";
import { StatusMark } from "@/components/v2/StatusMark";
import { PaidLookups } from "./PaidLookups";

/**
 * GEO → Query Fan-Out: one tab per area. Every page follows the
 * sidebar's property picker (the only property selector). Each page draws itself inside this frame.
 *
 * SPENDING: nothing may be bought because a page opened, a view changed, something was picked or a tab
 * was opened again. Each paid action starts in one place, after its own price question:
 *   a lookup                 GetFanout.run       the "Get fresh fan-out" card (sent by ./lookups)
 *   grouping what to write   OpportunitiesPage.analyze (all of it, or only what a stopped one is missing)
 *   the comparison's report  ComparePage.writeReport  (the same, sent by ./grounding/reports)
 * Each yes works once, for the property on the page, and sends exactly what its question showed. The
 * server never buys the same work twice (lib/geo/fanout/paid). Paid work that isn't saved always shows,
 * and saving or discarding it is free (./PaidLookups, ./KeptAnalyses, ./grounding/KeptReports).
 * Reading pages, the Knowledge Base search and tracking are free, but they also only start with their own
 * button. "Write" sends a message to AI chat, so only its own button may. __tests__/spend.test.ts checks
 * all of this, and mutants.mjs checks those tests.
 */
export const FANOUT_SECTIONS: { key: string; label: string; icon: LucideIcon; hint: string }[] = [
  { key: "", label: "Queries", icon: ListTree, hint: "Every search AI ran to answer your keywords, and whether your brand was in the answer" },
  { key: "opportunities", label: "Opportunities", icon: Lightbulb, hint: "Which of those searches your site answers, and what to write next" },
  { key: "grounding", label: "Grounding", icon: Anchor, hint: "Which pages AI read, which it cited, and where you stand" },
  { key: "history", label: "History", icon: History, hint: "Every lookup you ran, as it was saved" },
];

export const FANOUT_BASE = "/geo/query-fan-out";

/** What this tool is: at the end of the details panel, or under the page in a window too narrow for one. */
const ABOUT =
  "To write one answer, AI search splits a question into several searches. These are the searches ChatGPT, Gemini and Claude ran for your keywords (Perplexity may not report its own, and Google's are predicted: Google does not show them), whether your brand made the answer, and what to write so it does.";

export function FanoutPage({
  title = "Query Fan-Out",
  meta,
  inspector,
  inspectorLabel = "Details",
  ownNotice = false,
  panelFor,
  children,
}: {
  /** The page's name. A keyword's page has its own. */
  title?: ReactNode;
  meta?: ReactNode;
  inspector?: ReactNode;
  inspectorLabel?: string;
  /** The page says by itself that no property is selected. */
  ownNotice?: boolean;
  /** The keyword whose lookup panel is open on the page, as the app compares it. */
  panelFor?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { selected, loading } = useProperty();
  const wide = useWide();
  const section = pathname === FANOUT_BASE ? "" : (pathname.replace(`${FANOUT_BASE}/`, "").split("/")[0] ?? "");
  // A keyword's own page opens from the box on Queries, and belongs under that tab.
  const current = section === "keyword" ? "" : section;

  return (
    <Frame
      title={title}
      meta={loading ? "Loading your property…" : meta}
      tabs={
        <nav aria-label="Query Fan-Out sections" className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {FANOUT_SECTIONS.map((s) => {
            const active = current === s.key;
            const Icon = s.icon;
            return (
              <Link
                key={s.key || "queries"}
                href={s.key ? `${FANOUT_BASE}/${s.key}` : FANOUT_BASE}
                aria-current={active ? "page" : undefined}
                title={s.hint}
                className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-[7px] text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${active ? "bg-line font-medium text-ink" : "text-ink2 hover:text-ink"}`}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                {s.label}
              </Link>
            );
          })}
        </nav>
      }
      inspector={
        wide || inspector ? (
          <>
            {inspector}
            <InspectorSection title="About Query Fan-Out">
              <p className="leading-[18px] text-ink2">{ABOUT}</p>
            </InspectorSection>
          </>
        ) : null
      }
      inspectorLabel={inspectorLabel}
    >
      {!loading && !selected && !ownNotice && (
        <p className="rounded-lg border border-line bg-panel px-4 py-2 text-xs text-ink">
          <StatusMark tone="off" wrap>
            No property selected: pick one at the top to see its fan-out.
          </StatusMark>
        </p>
      )}
      {!loading && <PaidLookups property={selected?.siteUrl ?? ""} site={selected?.displayName || selected?.siteUrl || ""} panelFor={panelFor} />}
      {children}
      {!wide && !inspector && <p className="max-w-[110ch] pt-1 text-[11px] leading-4 text-ink2">{ABOUT}</p>}
    </Frame>
  );
}
