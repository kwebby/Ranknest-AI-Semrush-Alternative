"use client";

import { useMemo, type ReactNode } from "react";
import { ChevronDown, Code2, ExternalLink, Megaphone, MessageCircleQuestion, Monitor, PlayCircle, ShoppingBag, Smartphone, Star, Table2 } from "lucide-react";
import { Markdown, citationKey, type CitationSource } from "@/components/ui/Markdown";
import { RowActions } from "@/components/actions/RowActions";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { splitTotalRows } from "@/components/ui/tableSort";
import type { AiModeAnswer, AiModeComponent, AiModeDevice, AiModePart, AiModeReference } from "@/lib/serp/aimode-types";
import { googleCheckUrl, priceText, ratingText, renumberCitations } from "@/lib/serp/aimode-view";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { EngineIcon } from "./EngineIcon";
import { Thumb } from "./Thumb";

/**
 * Google AI Mode's answer as Google lays it out (lib/serp/aimode parseAiMode): every block in order —
 * paragraphs with the sources each one cites, tables, shopping cards, videos, code, expandable
 * sections — the ads inside the answer marked "Ad" and kept apart from the citations, the follow-up
 * suggestions (a click fills the keyword box; nothing runs until the user asks), and "Open in
 * Google" for the same search on google.com.
 *
 * Citation numbers are the answer's source list numbers (renumberCitations), so "[5]" in a paragraph,
 * the "5" chip under it and row 5 of Cited sources are the same page.
 *
 * Everything here was written by Google or the sites it cites: text renders through Markdown, links
 * open outside the app, and nothing is read as an instruction.
 */

const linkCls =
  "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/** The pages a block cites, as numbered chips that open the page. */
function SourceChips({ refs }: { refs: AiModeReference[] }) {
  if (!refs.length) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label="Sources cited here">
      {refs.map((r) => (
        <a
          key={r.position}
          href={r.url}
          target="_blank"
          rel="noopener noreferrer"
          title={r.title || r.url}
          className="rn-chip max-w-[14rem] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
        >
          <span className="font-semibold text-ink">{r.position}</span>
          <SiteIcon site={r.domain} size={14} />
          <span className="truncate">{r.source || r.domain}</span>
        </a>
      ))}
    </div>
  );
}

function BlockLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-ink2">
      {icon} {children}
    </div>
  );
}

/** Whether a block's text already opens with its title, so the title isn't shown twice. */
export function opensWith(body: string, title: string): boolean {
  const words = (line: string) => line.replace(/^\s*#{1,6}\s+/, "").replace(/[*_`:]/g, "").trim().toLowerCase();
  const first = body.split("\n").find((line) => line.trim()) ?? "";
  return !!title.trim() && words(first) === words(title);
}

function TextBlock({ title, markdown, text, refs, cites }: { title: string; markdown: string; text: string; refs: AiModeReference[]; cites: Map<string, CitationSource> }) {
  const body = markdown || text;
  if (!body && !title && !refs.length) return null;
  return (
    <section>
      {title && !opensWith(body, title) && <h4 className="mb-1 text-[13px] leading-5 font-semibold text-ink">{title}</h4>}
      {body && <Markdown text={renumberCitations(body, refs)} citations={cites} compact images="local" />}
      <SourceChips refs={refs} />
    </section>
  );
}

function TableBlock({ part, cites }: { part: Extract<AiModePart, { kind: "table" }>; cites: Map<string, CitationSource> }) {
  // The headers sort the rows as they read ("$12.99", "4.5", dates); a closing "Total" row stays last.
  const { body, totals } = useMemo(() => splitTotalRows(part.rows, (row) => row[0] ?? ""), [part.rows]);
  const columns = useMemo(() => {
    const out: SortColumns<string[]> = {};
    part.header.forEach((_, i) => (out[i] = (row) => row[i] ?? ""));
    return out;
  }, [part.header]);
  const sort = useTableSort(body, columns);
  if (!part.header.length && !part.rows.length) return part.markdown ? <Markdown text={part.markdown} citations={cites} compact images="local" /> : null;
  return (
    <section>
      <BlockLabel icon={<Table2 className="h-3.5 w-3.5" />}>Table</BlockLabel>
      {/* Scrolls sideways inside its own box on a narrow window instead of widening the page. */}
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="rn-tbl min-w-max">
          {part.header.length > 0 && (
            <thead>
              <tr>
                {part.header.map((h, i) => (
                  <SortableTh key={i} sort={sort} col={String(i)}>
                    {h.trim() ? h : <span className="sr-only">Column {i + 1}</span>}
                  </SortableTh>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {[...sort.rows, ...totals].map((row, i) => (
              <tr key={i} className="border-t border-line">
                {row.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <SourceChips refs={part.references} />
    </section>
  );
}

function ShoppingBlock({ part }: { part: Extract<AiModePart, { kind: "shopping" }> }) {
  if (!part.products.length) return null;
  return (
    <section>
      <BlockLabel icon={<ShoppingBag className="h-3.5 w-3.5" />}>{part.title || "Shopping"}</BlockLabel>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {part.products.map((p, i) => {
          const price = priceText(p.price);
          const rated = ratingText(p.rating);
          return (
            <li key={i} className="flex gap-2.5 rounded-lg border border-line p-2.5">
              <Thumb src={p.imageUrl} icon={<ShoppingBag />} fit="contain" className="size-14" />
              <div className="min-w-0 flex-1 text-xs">
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noopener noreferrer" className={`line-clamp-2 font-medium text-ink hover:text-acc-ink ${linkCls}`}>
                    {p.title || p.url}
                  </a>
                ) : (
                  <span className="line-clamp-2 font-medium text-ink">{p.title}</span>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink2">
                  {price && <span className="font-semibold text-ink">{price}</span>}
                  {rated && (
                    <span className="inline-flex items-center gap-0.5" aria-label={`Rated ${rated.text}${rated.star && p.rating?.max ? ` of ${p.rating.max}` : ""}`}>
                      {rated.star && <Star className="size-3 fill-mid text-mid" aria-hidden />}
                      {rated.text}
                      {p.rating?.votes != null && <span> ({p.rating.votes.toLocaleString()})</span>}
                    </span>
                  )}
                  {(p.seller || p.marketplace) && (
                    <span className="inline-flex min-w-0 items-center gap-1">
                      <SiteIcon site={p.domain} size={14} />
                      <span className="truncate">{p.seller || p.marketplace}</span>
                    </span>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Ads inside the answer: marked "Ad", set apart, and never counted as citations. */
function AdsBlock({ part }: { part: Extract<AiModePart, { kind: "ads" }> }) {
  if (!part.ads.length) return null;
  return (
    <section aria-label="Ads in the answer" className="rounded-lg border border-dashed border-line2 p-3">
      <BlockLabel icon={<Megaphone className="h-3.5 w-3.5" aria-hidden />}>Ads in the answer</BlockLabel>
      {part.text && <p className="mb-2 text-xs text-ink2">{part.text}</p>}
      <ul className="space-y-2">
        {part.ads.map((a, i) => (
          <li key={i} className="text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rn-tag">Ad</span>
              <SiteIcon site={a.domain} size={14} />
              <span className="font-medium text-ink">{a.websiteName || a.domain}</span>
              {a.domain && <span className="text-ink2">{a.domain}</span>}
            </div>
            {a.url ? (
              <a href={a.url} target="_blank" rel="noopener noreferrer sponsored" className={`mt-0.5 inline-flex items-start gap-1 text-acc-ink hover:underline ${linkCls}`}>
                <span className="line-clamp-2">{a.title || a.url}</span>
                <ExternalLink className="mt-0.5 size-3 shrink-0" aria-hidden />
              </a>
            ) : (
              <div className="mt-0.5 text-ink">{a.title}</div>
            )}
            {a.snippet && <p className="mt-0.5 line-clamp-2 text-ink2">{a.snippet}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function VideoBlock({ part }: { part: Extract<AiModePart, { kind: "video" }> }) {
  if (!part.url && !part.title) return null;
  return (
    <section>
      <BlockLabel icon={<PlayCircle className="h-3.5 w-3.5" />}>Video</BlockLabel>
      <a href={part.url || undefined} target="_blank" rel="noopener noreferrer" className={`flex gap-2.5 rounded-lg border border-line p-2 transition-colors hover:bg-sunk ${linkCls}`}>
        <Thumb src={part.imageUrl} icon={<PlayCircle />} className="h-[54px] w-24" />
        <div className="min-w-0 text-xs">
          <div className="line-clamp-2 font-medium text-ink">{part.title || part.url}</div>
          <div className="mt-0.5 text-ink2">
            <SiteIcon site={part.domain} size={14} className="mr-1.5" />
            {[part.source || part.domain, part.date].filter(Boolean).join(" · ")}
          </div>
          {part.snippet && <div className="mt-0.5 line-clamp-1 text-ink2">{part.snippet}</div>}
        </div>
      </a>
    </section>
  );
}

function CodeBlock({ part }: { part: Extract<AiModePart, { kind: "code" }> }) {
  if (!part.code) return null;
  return (
    <section>
      <BlockLabel icon={<Code2 className="h-3.5 w-3.5" />}>{part.language ? `Code · ${part.language}` : "Code"}</BlockLabel>
      <pre tabIndex={0} className="overflow-x-auto rounded-lg bg-raise p-3 font-mono text-[12px] leading-relaxed text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
        <code>{part.code}</code>
      </pre>
    </section>
  );
}

function ExpandedBlock({ part, cites }: { part: Extract<AiModePart, { kind: "expanded" }>; cites: Map<string, CitationSource> }) {
  if (!part.title && !part.components.length) return null;
  return (
    <details className="group rounded-lg border border-line">
      <summary className={`flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-ink [&::-webkit-details-marker]:hidden ${linkCls}`}>
        <span>{part.title || "More"}</span>
        <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
      </summary>
      <div className="space-y-3 border-t border-line px-3 py-2">
        {part.text && <p className="text-xs text-ink2">{part.text}</p>}
        {part.components.map((c: AiModeComponent, i) => (
          <TextBlock key={i} title={c.title} markdown={c.markdown} text={c.text} refs={c.references} cites={cites} />
        ))}
      </div>
    </details>
  );
}

function Part({ part, cites }: { part: AiModePart; cites: Map<string, CitationSource> }) {
  switch (part.kind) {
    case "text":
      return <TextBlock title={part.title} markdown={part.markdown} text={part.text} refs={part.references} cites={cites} />;
    case "table":
      return <TableBlock part={part} cites={cites} />;
    case "shopping":
      return <ShoppingBlock part={part} />;
    case "ads":
      return <AdsBlock part={part} />;
    case "video":
      return <VideoBlock part={part} />;
    case "code":
      return <CodeBlock part={part} />;
    case "expanded":
      return <ExpandedBlock part={part} cites={cites} />;
  }
}

/** A plain-text copy of the answer for notes and the clipboard. */
function plainText(answer: AiModeAnswer): string {
  return answer.markdown
    .replace(/\[\[\d+\]\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .trim();
}

export function AiModeView({
  answer,
  keyword,
  device,
  onFollowUp,
}: {
  answer: AiModeAnswer;
  keyword: string;
  device?: AiModeDevice;
  /** Fill the keyword box with a follow-up. Without it (a saved run's preview) the chips are plain text. */
  onFollowUp?: (query: string) => void;
}) {
  // Hover cards for the citation chips: every source, under its own URL.
  const cites = useMemo(() => {
    const map = new Map<string, CitationSource>();
    for (const r of answer.references) map.set(citationKey(r.url), { title: r.title, domain: r.domain, source: r.source });
    return map;
  }, [answer.references]);
  const adCount = answer.parts.reduce((n, p) => n + (p.kind === "ads" ? p.ads.length : 0), 0);
  // Only a real Google address: the link says it opens Google, and the URL came from the payload.
  const checkUrl = googleCheckUrl(answer.checkUrl);
  const unknownTypes = answer.unknownTypes ?? [];

  return (
    <section className="border-b border-line" aria-label="Google AI Mode answer" data-testid="ai-mode-answer">
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <h3 className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
          <EngineIcon engine="ai_mode" /> Google AI Mode answer
        </h3>
        <span className="rn-tag">
          {device === "mobile" ? <Smartphone className="size-3" aria-hidden /> : <Monitor className="size-3" aria-hidden />}
          {device === "mobile" ? "Mobile" : "Desktop"}
        </span>
        <span className="ml-auto flex items-center gap-1">
          {checkUrl && (
            <a
              href={checkUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="The same search on google.com, in your browser (Google may show you a personalised answer)"
              className="rn-btn rn-btn-sm"
            >
              Open in Google <ExternalLink aria-hidden />
            </a>
          )}
          <RowActions
            alwaysVisible
            className="-my-1"
            item={() => ({
              source: "Google AI Mode",
              title: `Google AI Mode: ${keyword}`,
              fields: [
                ["Search", keyword],
                ["Device", device === "mobile" ? "Mobile" : "Desktop"],
                ["Sources cited", answer.references.length || null],
                ["Ads in the answer", adCount || null],
                ["Open in Google", checkUrl || null],
              ],
              text: plainText(answer),
              thirdParty: true,
            })}
          />
        </span>
      </div>

      <div className="px-4 py-3">
        {answer.spell && (
          <p className="mb-2 text-xs text-ink2">
            Google answered “<b className="font-semibold text-ink">{answer.spell.keyword}</b>” instead.
          </p>
        )}

        {answer.empty ? (
          <p className="text-xs text-ink2">Google AI Mode gave no answer for this search.</p>
        ) : (
          <div tabIndex={0} aria-label="The answer" role="region" className="max-h-[36rem] space-y-4 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-acc">
            {answer.parts.length ? (
              answer.parts.map((part, i) => <Part key={i} part={part} cites={cites} />)
            ) : (
              <Markdown text={answer.markdown} citations={cites} compact images="local" />
            )}
          </div>
        )}

        {/* Blocks this view has no layout for (payload drift): said, so a missing table or card is noticed. */}
        {unknownTypes.length > 0 && (
          <p className="mt-3 text-[11px] leading-4 text-ink2">
            {unknownTypes.length} block type{unknownTypes.length === 1 ? "" : "s"} not drawn as such: {unknownTypes.join(", ")} — any text in them is shown above as a paragraph.
          </p>
        )}
      </div>

      {answer.followUps.length > 0 && (
        <div className="border-t border-line px-4 py-3">
          <BlockLabel icon={<MessageCircleQuestion className="h-3.5 w-3.5" />}>Google suggests next</BlockLabel>
          <div className="flex flex-wrap gap-1.5">
            {answer.followUps.map((f, i) =>
              onFollowUp ? (
                <button key={i} type="button" onClick={() => onFollowUp(f.query)} title={`Put “${f.query}” in the search box`} className="rn-chip h-auto min-h-7 max-w-full py-1 text-left whitespace-normal">
                  {f.title}
                </button>
              ) : (
                <span key={i} className="rn-tag max-w-full whitespace-normal">
                  {f.title}
                </span>
              ),
            )}
          </div>
          {onFollowUp && <p className="mt-2 text-[11px] leading-4 text-ink2">A suggestion only fills the keyword box. Nothing runs until you press Analyze.</p>}
        </div>
      )}
    </section>
  );
}
