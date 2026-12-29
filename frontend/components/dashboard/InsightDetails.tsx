"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import type { InsightCard as Insight } from "@/lib/gsc/insights/types";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import { KindMark } from "./InsightCard";
import { changeParts, detailRows, pagePath } from "./home";

/**
 * The Overview's details panel: the selected insight's numbers, page and reason, the other items of
 * its kind that came with it, and its two ways on. "Ask AI about this" fills the prompt box, like
 * the button on the card. It never sends.
 */

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-line px-4 pt-3 pb-4 text-xs last:border-b-0">
      {title && <h2 className="text-xs leading-4 font-semibold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
      <dt className="shrink-0 text-ink2">{label}</dt>
      <dd className="min-w-0 text-right tabular-nums text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export function InsightDetails({
  card,
  site,
  onAsk,
  onClose,
}: {
  /** Null when there is nothing to show: not connected, demo data, or a quiet four weeks. */
  card: Insight | null;
  site: string | null;
  onAsk: (prompt: string) => void;
  /** Adds a close button. */
  onClose?: () => void;
}) {
  const close = onClose && (
    <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
      <X aria-hidden />
    </button>
  );

  if (!card) {
    return (
      <>
        <section className="flex items-start justify-between gap-2 border-b border-line px-4 py-3 text-xs">
          <div className="min-w-0">
            <p className="text-[11px] text-ink2">AI Insights</p>
            <p className="text-[13px] leading-5 font-semibold text-ink">{site ? <Site site={site} /> : "No property selected"}</p>
          </div>
          {close}
        </section>
        <Section title="What changed">
          <dl>
            <Row label="Insights">None to show</Row>
          </dl>
          <p className="leading-[18px] text-ink2">Insights compare the last 28 days with the 28 before.</p>
        </Section>
      </>
    );
  }

  const page = card.url ?? card.page;
  // The card's own item comes first in its list.
  const also = (card.top ?? []).filter((t) => t.subject !== card.subject);
  const total = (card.more ?? 0) + 1;

  return (
    <>
      <section className="flex items-start justify-between gap-2 border-b border-line px-4 py-3 text-xs">
        <div className="min-w-0">
          <KindMark kind={card.kind} />
          <p className="mt-0.5 text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
            <SiteText untrusted>{card.subject}</SiteText>
          </p>
        </div>
        {close}
      </section>

      <Section title="What changed">
        <dl className="flex flex-col gap-2">
          {card.kind === "research" && <Row label="Picked from">Today&apos;s insights</Row>}
          {detailRows(card).map((row, i) => (
            <Row key={i} label={row.label}>
              {row.value}
            </Row>
          ))}
          {page && (
            <Row label="Page">
              <a href={page} target="_blank" rel="noreferrer" title={page} className="underline-offset-2 hover:text-acc-ink hover:underline">
                {pagePath(page)}
              </a>
            </Row>
          )}
          {card.coverageState && (
            <Row
              label={
                <span className="inline-flex items-center gap-1.5">
                  <BrandIcon name="google" size={18} showTitle={false} />
                  Google says
                </span>
              }
            >
              {card.coverageState}
            </Row>
          )}
        </dl>
        {card.line && (
          <p className="leading-[18px] text-ink2">
            <SiteText untrusted>{card.line}</SiteText>
          </p>
        )}
      </Section>

      {also.length > 0 && (
        <Section title="Also in this group">
          <ul className="flex flex-col gap-1.5">
            {also.map((item) => (
              <li key={item.subject} title={item.change.text} className="flex min-w-0 items-center justify-between gap-2 rounded-md bg-raise px-2.5 py-2">
                <span className="min-w-0 truncate text-ink">
                  <SiteText untrusted>{item.subject}</SiteText>
                </span>
                <span className="shrink-0 text-ink2 tabular-nums">{changeParts(item.change.text)?.head}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Actions">
        <button type="button" onClick={() => onAsk(card.askPrompt)} className="rn-btn rn-btn-pri w-full">
          Ask AI about this
        </button>
        <p className="text-[11px] leading-4 text-ink2">Fills the prompt box. It doesn&apos;t send.</p>
        {total > 1 && card.href && (
          <Link href={card.href} className="rn-btn w-full">
            See all {total.toLocaleString("en-US")}
          </Link>
        )}
      </Section>
    </>
  );
}
