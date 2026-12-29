"use client";

import { Image as ImageIcon, ListTree, Search, X } from "lucide-react";
import type { ReactNode } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Markdown } from "@/components/ui/Markdown";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { detectBrand } from "@/lib/brand-icons";
import { siteHost } from "@/lib/site-icons/host";
import { flowPicture, picturesAsLinks } from "./pictures";
import { many, shortUrl, webLink } from "./words";
import type { FlowNodeData, ResearchDigest } from "./types";

/**
 * What's inside a card that has no editor: everything a research run found, the full outline, or an
 * image at full size. A double-click on the card opens it, or Enter when the card is selected
 * (opening.ts). It's read-only, so nothing here can change or save the document.
 *
 * Everything shown was already on the card: nothing is fetched. Websites' icons are always `untrusted`,
 * because AI chat can rewrite a research card. The app then shows only icons it already has.
 */

/** The parts of a saved digest the canvas's own type leaves out, or names differently (lib/flow/types). */
type SavedDigest = Omit<ResearchDigest, "aiTakes" | "sources"> & {
  aiTakes?: { engine: string; text?: string; summary?: string; cites?: string[] }[];
  sources?: { url: string; title: string }[];
  aiModeSources?: { url: string; title: string }[];
  serp?: "dataforseo" | "web";
  asOf?: string;
};

const ICON: Partial<Record<FlowNodeData["kind"], ReactNode>> = {
  research: <Search aria-hidden className="h-4 w-4" />,
  outline: <ListTree aria-hidden className="h-4 w-4" />,
  image: <ImageIcon aria-hidden className="h-4 w-4" />,
};
const KIND: Partial<Record<FlowNodeData["kind"], string>> = { research: "Research", outline: "Outline", image: "Image" };

/**
 * The app's corner buttons float over the right edge, so nothing sits in its last 90px: the side panel
 * leaves them clear, and in a small window, where that panel moves below the findings, so does the text.
 */
const READ = "max-w-[830px] px-8 pt-6 pb-16 max-[1060px]:pr-[104px] max-[1060px]:pl-5";

/** Google's own AI answers (AI Mode, AI Overviews) aren't an assistant with a logo of their own. */
const engineBrand = (engine: string): string | null => detectBrand(engine) ?? (/google|ai mode|ai overview/i.test(engine) ? "google" : null);

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-[13px] leading-5 font-semibold text-ink">{title}</h3>
        {note && <span className="text-[11px] text-ink3">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function Points({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <Section title={title}>
      <ul className="space-y-[5px]">
        {items.map((item, i) => (
          <li key={i} className="relative pl-3.5 [overflow-wrap:anywhere] before:absolute before:top-2 before:left-0.5 before:size-1 before:rounded-full before:bg-ink3">
            {item}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Pages({ title, pages }: { title: string; pages: { url: string; title: string }[] }) {
  return (
    <Section title={title}>
      <ol>
        {pages.map((page, i) => {
          const href = webLink(page.url);
          const words = (
            <span className="min-w-0">
              <span className="block font-medium text-ink group-hover:underline">{page.title || shortUrl(page.url)}</span>
              <span className="block text-[11px] leading-4 text-ink3 [overflow-wrap:anywhere]">{shortUrl(page.url)}</span>
            </span>
          );
          return (
            <li key={`${page.url} ${i}`} className="flex min-h-[46px] items-center gap-2.5 border-t border-line py-1.5">
              <span className="w-[18px] shrink-0 text-right tabular-nums text-ink3">{i + 1}</span>
              <SiteIcon site={page.url} size={18} untrusted />
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="group min-w-0 flex-1">
                  {words}
                </a>
              ) : (
                words
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function Findings({ digest }: { digest: SavedDigest }) {
  const sources = digest.sources ?? [];
  const takes = digest.aiTakes ?? [];
  const entities = digest.entities ?? [];
  const cited = digest.aiModeSources ?? [];
  const day = digest.asOf ? new Date(digest.asOf) : null;
  const when = day && !Number.isNaN(day.getTime()) ? day.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;
  const from = digest.serp === "dataforseo" ? "Google’s top results, from DataForSEO" : digest.serp === "web" ? "Free web results" : null;

  return (
    <div className={`${READ} flex flex-col gap-6`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="rn-tag">{many(sources.length, "source")}</span>
        <span className="rn-tag">{many(takes.length, "AI engine")}</span>
        <span className="rn-tag">{many(entities.length, "entity", "entities")}</span>
        {(from || when) && <span className="ml-1 text-[11px] text-ink3">{[from, when].filter(Boolean).join(" · ")}</span>}
      </div>

      <div className="grid gap-5 [grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr))]">
        <Points title="Subtopics" items={digest.commonHeadings ?? []} />
        <Points title="Gaps" items={digest.gaps ?? []} />
        <Points title="Questions people ask" items={digest.questions ?? []} />
      </div>

      <Section title="What AI engines say">
        {takes.length === 0 && (
          <p className="text-ink2">{digest.serp === "web" ? "None were asked. This research used free web results." : "None answered."}</p>
        )}
        <ul className="space-y-2">
          {takes.map((take, i) => {
            const brand = engineBrand(take.engine);
            const sites = [...new Set((take.cites ?? []).filter((c) => siteHost(c)))];
            return (
              <li key={i} className="rounded-md bg-raise px-3 py-2.5">
                <h4 className="mb-1.5 flex items-center gap-2 text-[13px] font-medium text-ink">
                  {brand && <BrandIcon name={brand} size={18} showTitle={false} />}
                  {take.engine}
                </h4>
                {/* Only the app's own pictures, never one whose address an AI chose. */}
                <Markdown text={picturesAsLinks(take.summary ?? take.text ?? "")} compact images="local" />
                {sites.length > 0 && (
                  <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-ink2">
                    <span className="text-ink3">Cites</span>
                    {sites.map((site) => (
                      <span key={site} className="inline-flex min-w-0 items-center gap-1.5">
                        <SiteIcon site={site} size={16} untrusted />
                        <span className="[overflow-wrap:anywhere]">{shortUrl(site)}</span>
                      </span>
                    ))}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      {sources.length > 0 && <Pages title="Sources" pages={sources} />}
      {cited.length > 0 && <Pages title="Other pages Google AI Mode cites" pages={cited} />}
    </div>
  );
}

/** What a piece written from this research should aim for. */
function Targets({ digest }: { digest: SavedDigest }) {
  const terms = digest.targetTerms ?? [];
  const entities = digest.entities ?? [];
  const aims = [
    digest.wordTarget ? { name: "Words", value: `About ${digest.wordTarget.toLocaleString()}` } : null,
    digest.headingTarget ? { name: "Headings", value: String(digest.headingTarget) } : null,
  ].filter((a) => a !== null);
  if (!aims.length && !terms.length && !entities.length) return null;
  return (
    <aside
      aria-label="Writing targets"
      tabIndex={0}
      className="w-[400px] shrink-0 space-y-4 overflow-y-auto border-l border-line pt-3.5 pr-[104px] pb-6 pl-4 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc max-[1060px]:mx-5 max-[1060px]:w-auto max-[1060px]:overflow-visible max-[1060px]:border-t max-[1060px]:border-l-0 max-[1060px]:pr-[84px] max-[1060px]:pb-16 max-[1060px]:pl-0"
    >
      {aims.length > 0 && (
        <dl className="grid grid-cols-2 gap-2">
          {aims.map((aim) => (
            <div key={aim.name} className="rounded-[5px] bg-raise px-2.5 py-1.5">
              <dt className="text-[11px] leading-4 text-ink2">{aim.name}</dt>
              <dd className="font-semibold">{aim.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {terms.length > 0 && (
        <Section title="Terms to use" note="times per piece">
          <ul>
            {terms.map((term) => (
              <li key={term.term} className="flex min-h-[26px] items-center justify-between gap-2">
                <span className="min-w-0 truncate" title={term.term}>
                  {term.term}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-ink3">{term.recommended}×</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {entities.length > 0 && (
        <Section title="Entities">
          <div className="flex flex-wrap gap-[5px]">
            {entities.map((entity, i) => (
              <span key={`${entity} ${i}`} className="rn-tag !whitespace-normal">
                {entity}
              </span>
            ))}
          </div>
        </Section>
      )}
    </aside>
  );
}

export function CardInside({ data, onClose }: { data: FlowNodeData; onClose: () => void }) {
  const kind = KIND[data.kind] ?? "Card";
  const name = data.title?.trim() || data.topic?.trim() || kind;
  const digest = data.kind === "research" ? ((data.digest as SavedDigest | undefined) ?? null) : null;
  const sections = data.kind === "outline" ? (data.sections ?? []) : [];
  const picture = data.kind === "image" ? flowPicture(data.url) : null;
  const failed = data.status === "error" ? data.error || "This didn’t work." : null;

  return (
    <section
      aria-label={name === kind ? kind : `${kind}: ${name}`}
      // Read-only, so Escape can always close it.
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      className="absolute inset-0 z-30 flex flex-col bg-panel text-[13px] leading-5 text-ink"
    >
      <header className="flex min-h-[52px] shrink-0 items-center gap-2 border-b border-line py-2 pr-3 pl-4">
        <span className="shrink-0 text-acc-ink">{ICON[data.kind]}</span>
        <h2 title={name} className="min-w-0 flex-1 truncate px-2 text-[15px] font-semibold">
          {name}
        </h2>
        <button type="button" onClick={onClose} className="rn-btn">
          <X aria-hidden /> Close
        </button>
      </header>

      {data.kind === "image" ? (
        <div
          data-flow-start
          tabIndex={-1}
          className="flex min-h-0 flex-1 items-center justify-center bg-bg px-[100px] py-8 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
        >
          {picture ? (
            // eslint-disable-next-line @next/next/no-img-element -- a file the user added, shown whole
            <img src={picture} alt={name === kind ? "The image on this card" : name} className="max-h-full max-w-full rounded-lg object-contain" />
          ) : (
            <p className="text-ink2">{data.url ? "This picture is on another website, so it isn’t shown here." : "This card has no image."}</p>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 max-[1060px]:block max-[1060px]:overflow-y-auto">
          <div
            data-flow-start
            tabIndex={0}
            role="group"
            aria-label={name}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc max-[1060px]:overflow-visible"
          >
            {failed && (
              <p role="alert" className={`${READ} !pb-0`}>
                <StatusMark tone="bad" wrap>
                  {failed}
                </StatusMark>
              </p>
            )}
            {digest && <Findings digest={digest} />}
            {sections.length > 0 && (
              <ol className={READ}>
                {sections.map((section, i) => (
                  <li key={i} className="flex gap-3 border-t border-line py-3.5">
                    <span className="w-[18px] shrink-0 text-right tabular-nums text-ink3">{i + 1}</span>
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <h3 className="font-semibold">{section.heading}</h3>
                      {section.guidance && <p className="mt-0.5 text-ink2">{section.guidance}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
            {!failed && !digest && !sections.length && (
              <p className={`${READ} text-ink2`}>
                {data.kind === "research" ? "Empty research node." : "No sections yet."}
              </p>
            )}
          </div>
          {digest && <Targets digest={digest} />}
        </div>
      )}
    </section>
  );
}
