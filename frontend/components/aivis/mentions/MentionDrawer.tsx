"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { hrefOf } from "@/lib/geo/grounding/url";
import { markMentions, readableAnswer } from "@/lib/geo/mentions/highlight";
import { MENTION_PLATFORM_LABEL, type MentionSource, type MonthlySearch } from "@/lib/geo/mentions/types";
import type { StoredMention } from "@/lib/geo/mentions/store";
import { whoOf } from "@/lib/geo/visibility/parse";
import { Drawer, dateOf, linkCls } from "../track/ui";
import { MonthlyChart, PLATFORM_COLOR, monthName } from "./MonthlyChart";
import { PlatformLabel } from "./parts";

/**
 * One prompt from the AI mentions database: the answer with your mention marked, its sources with you
 * highlighted, what ChatGPT read, the brands it named, the searches it ran and the AI search volume by
 * month. Everything here is text from a model or the web: rendered as React text, never as HTML or
 * Markdown, and a link only when it is a web page. The answer's words are `untrusted` for icons.
 */

const day = (iso: string | null) => dateOf(iso) || "—";

function SourceList({ items }: { items: MentionSource[] }) {
  return (
    <ol className="flex flex-col gap-1.5">
      {items.map((s, i) => {
        const href = hrefOf(s.url, s.domain);
        return (
          <li key={`${s.url}:${i}`} className={`flex flex-col gap-0.5 rounded-md border px-2.5 py-2 ${s.you ? "border-acc bg-tint" : "border-transparent bg-raise"}`}>
            <p className="flex items-start gap-1.5 font-medium text-ink">
              <span className="shrink-0 text-ink2 tabular-nums">{s.rank ?? i + 1}.</span>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0 rounded-sm [overflow-wrap:anywhere] hover:text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
                  {s.title || s.domain || s.url} <ExternalLink aria-hidden className="inline size-3 align-[-0.1em] text-ink2" />
                </a>
              ) : (
                <span className="min-w-0 [overflow-wrap:anywhere]">{s.title || s.domain}</span>
              )}
              {s.you && <span className="rn-tag ml-auto border-acc">You</span>}
            </p>
            {s.domain && (
              <p className="text-[11px] leading-4 text-ink2">
                <Site site={s.domain} size={14} wrap />
              </p>
            )}
            {s.text && (
              <p className="text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">
                <SiteText untrusted>{s.text}</SiteText>
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Section({ id, title, note, children }: { id: string; title: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5">
      <h3 id={id} className="font-semibold text-ink">
        {title}
      </h3>
      {note && <p className="text-[11px] leading-4 text-ink2">{note}</p>}
      {children}
    </section>
  );
}

const MONTH_SORT: SortColumns<MonthlySearch> = {
  month: { value: (m) => m.year * 12 + m.month, first: "desc" },
  volume: (m) => m.volume,
};

/** The trend's numbers, for reading without the chart. Open, so they show together. */
function MonthNumbers({ months }: { months: MonthlySearch[] }) {
  const sort = useTableSort(useMemo(() => [...months].reverse(), [months]), MONTH_SORT);
  return (
    <details open>
      <summary className="w-fit cursor-pointer rounded-sm font-medium text-ink2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">See the numbers</summary>
      <div className="mt-1.5 overflow-x-auto rounded-lg border border-line">
        <table className="rn-tbl">
          <thead>
            <tr>
              <SortableTh sort={sort} col="month">Month</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">AI search volume</SortableTh>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((m) => (
              <tr key={`${m.year}-${m.month}`}>
                <td>{monthName(m.year, m.month)}</td>
                <td className="text-right tabular-nums">{m.volume.toLocaleString("en-US")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function stateLine(r: StoredMention): { tone: StatusTone; words: string } {
  if (r.citedUrl) return { tone: "ok", words: `Cites you${r.citedRank != null ? ` at #${r.citedRank}` : ""}.` };
  if (r.named) return { tone: "mid", words: "Names you, without a link to your site." };
  if (r.read) return { tone: "bad", words: "ChatGPT read a page of yours but did not cite it or name you." };
  return { tone: "off", words: "This answer matched your search but neither cites nor names you." };
}

export function MentionDrawer({ question, fkey, fam, property, target, brands, onClose }: { question: string; fkey: string; fam: string; property: string; target: string; brands: string[]; onClose: () => void }) {
  const [rows, setRows] = useState<StoredMention[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const sp = new URLSearchParams({ view: "detail", target, fkey, fam });
    if (property) sp.set("property", property);
    fetch(`/api/geo/ai-visibility/mentions?${sp}`, { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!live) return;
        if (res.ok) setRows(json.rows ?? []);
        else setError(json.message ?? "This could not be loaded.");
      })
      .catch(() => live && setError("Could not reach the app's server."));
    return () => {
      live = false;
    };
  }, [fkey, fam, property, target]);

  const row = rows?.[0] ?? null;
  // Every name the user goes by here: the report's brand, the one the rows were fetched for, the domain's.
  const brandKey = brands.join("|");
  const whos = useMemo(() => brandKey.split("|").filter(Boolean).map((b) => whoOf(target, b)), [target, brandKey]);
  const parts = useMemo(() => (row ? markMentions(readableAnswer(row.answer), whos) : []), [row, whos]);
  const marks = parts.filter((p) => p.mark).length;
  const state = row ? stateLine(row) : null;

  return (
    <Drawer
      label="Mention details"
      width="max-w-[640px]"
      title={<SiteText untrusted>{question}</SiteText>}
      meta={
        row && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            <PlatformLabel label={MENTION_PLATFORM_LABEL[row.platform]} />
            {row.model && <span>{row.model}</span>}
            {row.aiSearchVolume != null && <span>{row.aiSearchVolume.toLocaleString("en-US")} AI search volume (DataForSEO&apos;s estimate)</span>}
            <span>
              First answered {day(row.firstResponseAt)} · last {day(row.lastResponseAt)}
            </span>
            {row.webSearch != null && <span>{row.webSearch ? "Answered with a web search" : "Answered from the model's own knowledge"}</span>}
          </span>
        )
      }
      onClose={onClose}
    >
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
      {!rows && !error && (
        <p className="flex items-center gap-1.5 text-xs text-ink2" role="status">
          <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
        </p>
      )}
      {rows && !row && <p className="text-xs text-ink2">Nothing is stored for this prompt any more.</p>}

      {row && state && (
        <div className="flex flex-col gap-4 text-xs">
          <div className="flex flex-col gap-1.5 rounded-md bg-raise px-2.5 py-2">
            <StatusMark tone={state.tone} wrap>
              {state.words}
            </StatusMark>
            {row.citedUrl && hrefOf(row.citedUrl) && (
              <a href={hrefOf(row.citedUrl)!} target="_blank" rel="noopener noreferrer" className={`flex items-start gap-1.5 ${linkCls}`}>
                <SiteIcon site={row.citedUrl} size={14} className="mt-px" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{row.citedUrl}</span>
              </a>
            )}
          </div>

          <Section id="md-answer" title="The answer" note={marks ? `Your mention is marked (${marks}).` : "It doesn't name you or your domain in so many words."}>
            <p className="rounded-lg border border-line p-3 text-[13px] leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-ink">
              {parts.map((p, i) =>
                p.mark ? (
                  <mark key={i} className="rounded-[3px] bg-tint px-0.5 font-semibold text-ink ring-1 ring-acc">
                    {p.text}
                  </mark>
                ) : (
                  <SiteText key={i} untrusted>
                    {p.text}
                  </SiteText>
                ),
              )}
            </p>
          </Section>

          {row.sources.length > 0 && (
            <Section id="md-sources" title="Sources it cited">
              <SourceList items={row.sources} />
            </Section>
          )}
          {row.searchResults.length > 0 && (
            <Section id="md-read" title="What ChatGPT read" note="The pages its web search brought back, whether it used them or not.">
              <SourceList items={row.searchResults} />
            </Section>
          )}
          {row.brandEntities.length > 0 && (
            <Section id="md-brands" title="Brands named">
              <ul className="flex flex-wrap gap-1.5">
                {row.brandEntities.map((b, i) => {
                  const you = whos.some((w) => w.re?.test(b.title));
                  return (
                    <li key={`${b.title}:${i}`} className={`rn-tag ${you ? "border-acc font-semibold text-ink" : ""}`}>
                      {b.title}
                      {you && <span className="sr-only"> (you)</span>}
                      {b.category && <span className="text-ink2">{b.category}</span>}
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}
          {row.fanOut.length > 0 && (
            <Section
              id="md-fanout"
              title="The searches it ran"
              note={
                <>
                  These also go into{" "}
                  <Link href="/geo/query-fan-out" className={linkCls}>
                    Query Fan-Out
                  </Link>
                  .
                </>
              }
            >
              <ul className="flex flex-col gap-1.5">
                {row.fanOut.map((q) => (
                  <li key={q} className="rounded-md bg-raise px-2.5 py-1.5 text-ink [overflow-wrap:anywhere]">
                    <SiteText untrusted>{q}</SiteText>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {row.monthly.length > 1 && (
            <Section id="md-trend" title="AI search volume by month" note="DataForSEO's estimate.">
              <MonthlyChart
                height={150}
                label={`AI search volume by month for ${question}`}
                unit="AI search volume"
                series={[{ key: row.platform, label: MENTION_PLATFORM_LABEL[row.platform], color: PLATFORM_COLOR[row.platform], points: row.monthly.map((m) => ({ year: m.year, month: m.month, value: m.volume })) }]}
              />
              <MonthNumbers months={row.monthly} />
            </Section>
          )}
          {rows && rows.length > 1 && (
            <p className="text-[11px] leading-4 text-ink2">
              This prompt was also fetched for {rows.length - 1} other market{rows.length === 2 ? "" : "s"}; this is the one that mentions you most.
            </p>
          )}
        </div>
      )}
    </Drawer>
  );
}
