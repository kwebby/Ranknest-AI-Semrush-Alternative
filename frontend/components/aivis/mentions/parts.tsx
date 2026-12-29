"use client";

import type { ReactNode } from "react";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Facts, InspectorActions, InspectorHead, InspectorSection } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { familyOfLabel, type MentionFamily, type MergedPrompt } from "@/lib/geo/visibility/mentions";
import { ExternalLink } from "lucide-react";

/** Small pieces the Mentions page's tabs share, and its details panel. */

const LOGO: Record<MentionFamily, string | null> = { google: "googleai", chatgpt: "chatgpt", gemini: "gemini", claude: "claude", perplexity: "perplexity", other: null };

/** A platform as the mentions name it ("Google AI", "ChatGPT" …), with its official logo. */
export function PlatformLabel({ label, size = 16, title }: { label: string; size?: number; title?: string }) {
  const logo = LOGO[familyOfLabel(label)];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={title}>
      {logo && <BrandIcon name={logo} size={size} showTitle={false} />}
      {label}
    </span>
  );
}

/** Whatever is picked on the page: a mention, a cited site, a page … Its row actions' item says what it is. */
export interface PickedRow {
  /** Unique on the page, so the picked row can be marked. */
  id: string;
  kind: string;
  item: RowActionItem;
  /** The site its heading shows an icon for. */
  site?: string;
  /** An AI answer chose the address, so the app never contacts it for an icon. */
  untrusted?: boolean;
  prompt?: MergedPrompt;
}

/** The details panel for whatever is picked. */
export function PickDetails({ pick, onOpen, onClose, children }: { pick: PickedRow; onOpen?: () => void; onClose?: () => void; children?: ReactNode }) {
  const { item } = pick;
  // Yes-or-no facts that are "no" stay out, as they do in notes and Copy.
  const rows = (item.fields ?? []).flatMap(([label, value]): [string, ReactNode][] => (value === null || value === undefined || value === "" || value === false ? [] : [[label, value === true ? "Yes" : typeof value === "number" ? value.toLocaleString("en-US") : value]]));
  const short = rows.filter(([, value]) => String(value).length <= 40);
  const long = rows.filter(([, value]) => String(value).length > 40);
  return (
    <>
      <InspectorHead kind={pick.kind} site={pick.site} untrusted={pick.untrusted} onClose={onClose}>
        {pick.site ? item.title : <SiteText untrusted>{item.title}</SiteText>}
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts rows={short} />
        {long.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5 rounded-md bg-raise px-2.5 py-2">
            <span className="text-[11px] text-ink2">{label}</span>
            <span className="leading-[18px] [overflow-wrap:anywhere]">
              <SiteText untrusted>{String(value)}</SiteText>
            </span>
          </div>
        ))}
        {item.text && (
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
            <SiteText untrusted>{item.text}</SiteText>
          </p>
        )}
        {onOpen && (
          <button type="button" aria-haspopup="dialog" onClick={onOpen} className="rn-btn w-full">
            Open details
          </button>
        )}
      </InspectorSection>
      {item.url && /^https?:\/\//i.test(item.url) && (
        <InspectorSection title={pick.kind === "Cited site" ? "Site" : "Page"}>
          <span className="flex items-start gap-1.5 rounded-md bg-raise px-2.5 py-2">
            <SiteIcon site={item.url} untrusted={pick.untrusted} className="mt-px" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{item.url}</span>
          </span>
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
            <ExternalLink aria-hidden /> {pick.kind === "Cited site" ? "Open site" : "Open page"}
          </a>
        </InspectorSection>
      )}
      <InspectorActions item={item}>{children}</InspectorActions>
    </>
  );
}

/** What the page's tabs need to mark the picked row and to pick another. */
export interface Picking {
  picked: string | null;
  onPick: (pick: PickedRow) => void;
}
