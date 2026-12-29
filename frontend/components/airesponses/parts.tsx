"use client";

import type { ReactNode, RefObject } from "react";
import Link from "next/link";
import { History, LoaderCircle } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { InspectorHead, InspectorSection } from "@/components/reports/kit";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { SiteText } from "@/components/v2/SiteIcon";
import { providerMeta, type ProviderId } from "./model";

/**
 * Small parts that AI Responses, Prompt Research and Brand Performance share. Nothing here makes a
 * request, so nothing here can spend.
 */

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/** Text that selects something: the pressed one is shown in the details panel. */
export function Pick({ on, onPick, label, className = "", children }: { on: boolean; onPick: () => void; label?: string; className?: string; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} aria-label={label} onClick={onPick} className={`min-w-0 cursor-pointer rounded text-left hover:text-acc-ink ${FOCUS} ${className}`}>
      {children}
    </button>
  );
}

export function HistoryButton({ onClick, buttonRef }: { onClick: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  return (
    <button ref={buttonRef} type="button" aria-haspopup="dialog" onClick={onClick} className="rn-btn">
      <History aria-hidden /> History
    </button>
  );
}

/** A message about the whole page: not set up, failed, part of it missing. */
export function Notice({ tone, status, action, children }: { tone: StatusTone; status: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs text-ink">
      <StatusMark tone={tone} className="font-medium">
        {status}
      </StatusMark>
      <p role={tone === "bad" ? "alert" : "status"} className="min-w-0 flex-[1_1_280px] leading-[18px] [overflow-wrap:anywhere]">
        {children}
      </p>
      {action}
    </div>
  );
}

export function KeysLink() {
  return (
    <Link href="/settings/keys" className="rn-btn rn-btn-sm">
      Open API Keys
    </Link>
  );
}

/** Fills the page while there's nothing else to show. */
export function Blank({ children, note, action }: { children: ReactNode; note?: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex min-h-40 grow flex-col items-center justify-center gap-2.5 rounded-lg border border-line bg-panel px-6 py-10 text-center text-xs">
      <p className="max-w-[60ch] leading-[18px] text-ink2">{children}</p>
      {note && <div className="text-[11px] leading-4 text-ink3">{note}</div>}
      {action}
    </section>
  );
}

/** A line that says what's happening. */
export function Busy({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div role="status" className={`flex items-center gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs text-ink2 ${className}`}>
      <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-acc-ink motion-reduce:animate-none" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

/** An assistant's logo and name. */
export function Assistant({ id, size = 18, className = "" }: { id: ProviderId; size?: number; className?: string }) {
  const meta = providerMeta(id);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className}`}>
      <BrandIcon name={meta.icon} size={size} showTitle={false} />
      <span className="truncate">{meta.label}</span>
    </span>
  );
}

/** Points an AI wrote, one per line. Their sites only show icons the app already has. */
export function Points({ items }: { items: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((item, i) => (
        <li key={i} className="rounded-md bg-raise px-2.5 py-2 leading-[18px] [overflow-wrap:anywhere]">
          <SiteText untrusted>{item}</SiteText>
        </li>
      ))}
    </ul>
  );
}

/** The details panel before there's anything to show, and what the tool does. */
export function NothingPicked({ title, hint, about }: { title: string; hint: string; about: ReactNode }) {
  return (
    <>
      <InspectorHead kind="Details">{title}</InspectorHead>
      <InspectorSection>
        <p className="leading-[18px] text-ink2">{hint}</p>
      </InspectorSection>
      {about}
    </>
  );
}

export function About({ tool, children }: { tool: string; children: ReactNode }) {
  return (
    <InspectorSection title={`About ${tool}`}>
      <p className="leading-[18px] text-ink2">{children}</p>
    </InspectorSection>
  );
}

/** A picked table row. */
export const pickedRow = (on: boolean): string => (on ? "[&>:is(td,th)]:bg-tint!" : "");
