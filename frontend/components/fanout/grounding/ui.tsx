"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Scale, Table2, type LucideIcon } from "lucide-react";
import { markHandoff } from "@/components/aichat/handoff";
import { handoffHref } from "@/components/dashboard/home";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { GROUNDING_LABEL, UNKNOWN_HELP, GROUNDING_HELP, type GroundingState, type UnknownWhy } from "@/lib/geo/grounding/types";

/**
 * What the Grounding pages share: the state mark (never colour alone — each state has its own shape
 * and words), the sub-navigation between the states table and the per-keyword comparison, the AI
 * chat hand-off and the fetch helper.
 */

export const GROUNDING_BASE = "/geo/query-fan-out/grounding";

/** The comparison's page for a keyword. Opening it is free. */
export const compareHref = (keyword: string): string => `${GROUNDING_BASE}/compare?keyword=${encodeURIComponent(keyword)}`;

export const STATE_TONE: Record<GroundingState, StatusTone> = { cited: "ok", retrieved: "mid", not_retrieved: "bad", unknown: "off" };

export const stateHelp = (state: GroundingState, why?: UnknownWhy | null): string => (state === "unknown" && why ? UNKNOWN_HELP[why] : GROUNDING_HELP[state]);
/** "Cited #2", or the state's own name. */
export const stateText = (state: GroundingState, position?: number | null): string => (state === "cited" && position != null ? `Cited #${position}` : GROUNDING_LABEL[state]);

export function StateBadge({ state, why, position }: { state: GroundingState; why?: UnknownWhy | null; position?: number | null }) {
  return (
    <span title={stateHelp(state, why)}>
      <StatusMark wrap tone={STATE_TONE[state]} className="text-xs">
        {stateText(state, position)}
      </StatusMark>
    </span>
  );
}

/** States table · Compare pages: two pages of the Grounding tab, each its own route (linkable). */
export function GroundingNav() {
  const pathname = usePathname();
  const items: { href: string; label: string; icon: LucideIcon; hint: string }[] = [
    { href: GROUNDING_BASE, label: "Where you stand", icon: Table2, hint: "Every keyword on every platform: cited, read but not cited, or never found" },
    { href: `${GROUNDING_BASE}/compare`, label: "Compare with cited pages", icon: Scale, hint: "Pick a keyword: read the pages AI cited next to yours, and get a report" },
  ];
  return (
    <nav aria-label="Grounding pages" className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg bg-line p-[3px]">
      {items.map((it) => {
        const active = pathname === it.href;
        const Icon = it.icon;
        return (
          <Link
            key={it.href}
            href={it.href}
            title={it.hint}
            aria-current={active ? "page" : undefined}
            className={`inline-flex h-[26px] items-center gap-1.5 rounded-md px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${active ? "bg-panel text-acc-ink" : "text-ink2 hover:text-ink"}`}
          >
            <Icon aria-hidden className="size-3.5" />
            {it.label}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Hand a prompt to AI chat: the chat page sends `q` only when this tab marked the same text moments
 * ago (components/aichat/handoff.ts), so a link from anywhere else only fills the composer. False
 * when the prompt cannot be handed over (too long for the URL).
 *
 * SPENDING: AI chat answers it at once, so only a Write button may call this.
 */
export function openInChat(prompt: string, push: (href: string) => void): boolean {
  const href = handoffHref(prompt);
  if (!href) return false;
  markHandoff(new URLSearchParams(href.slice(href.indexOf("?") + 1)).get("q") ?? prompt);
  push(href);
  return true;
}

/** GET a Grounding API path; throws the server's message. */
export async function groundingFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) {
    const err = new Error(json?.message || json?.error || `HTTP ${res.status}`) as Error & { code?: string; detail?: unknown };
    err.code = json?.error;
    err.detail = json;
    throw err;
  }
  return json;
}

export const shortDate = (iso: string | null | undefined): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
