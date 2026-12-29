"use client";

import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { Busy, KeysLink, Pick, Points } from "./parts";
import { analysisItem, brandItem, providerMeta, siteItem, type AiAnalysis, type AiBrandMention, type Read, type SiteRow } from "./model";

/**
 * The second pass: what the answers agree on, where they differ, the brands they name, and what to look
 * at next. The user's own AI wrote all of it, so every site in it is untrusted: it shows an icon only
 * if the app already has it.
 */

export type AnalysisStatus = "idle" | "loading" | "done";

/** What's picked, for the details panel. */
export type AnswerPick = { kind: "answer"; provider: string } | { kind: "site"; host: string } | { kind: "brand"; name: string } | { kind: "analysis" };

const SENTIMENT = {
  positive: { tone: "ok", word: "Positive" },
  neutral: { tone: "off", word: "Neutral" },
  negative: { tone: "bad", word: "Negative" },
} as const;

export function Sentiment({ value }: { value: AiBrandMention["sentiment"] }) {
  const { tone, word } = SENTIMENT[value] ?? SENTIMENT.neutral;
  return <StatusMark tone={tone}>{word}</StatusMark>;
}

/** While it's being written, and when there's no AI model to write it. Null when there's an analysis to show. */
export function AnalysisState({ analysis, status, total }: { analysis: AiAnalysis | null; status: AnalysisStatus; total: number }) {
  if (status === "idle") return null;
  if (status === "loading") {
    return (
      <Busy>
        Comparing {total === 1 ? "the answer" : `all ${total} answers`}
        {" — "}consensus, brands, facts &amp; related topics…
      </Busy>
    );
  }
  if (analysis) return null;
  return (
    <section aria-label="Collective AI analysis" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs text-ink2">
      <p className="min-w-0 flex-[1_1_320px]">Collective analysis unavailable (configure an AI model in Settings → API Keys to enable it).</p>
      <KeysLink />
    </section>
  );
}

function Block({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

export function Tags({ items }: { items: readonly string[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((item, i) => (
        <li key={i} className="rn-tag py-px whitespace-normal [overflow-wrap:anywhere]">
          <SiteText untrusted>{item}</SiteText>
        </li>
      ))}
    </ul>
  );
}

/** What the user wants, and the answers at a glance. */
export function Intent({ analysis, glance }: { analysis: AiAnalysis; glance: [string, string][] }) {
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-5 text-ink">
        <span className="rn-tag">{analysis.intent}</span>
        {analysis.intentSummary && (
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <SiteText untrusted>{analysis.intentSummary}</SiteText>
          </span>
        )}
      </p>
      <Glance items={glance} />
    </>
  );
}

export function Glance({ items }: { items: [string, string][] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map(([label, value]) => (
        <li key={label} className="rn-tag">
          {label} <span className="font-semibold text-ink">{value}</span>
        </li>
      ))}
    </ul>
  );
}

export function AgreeAndDiffer({ analysis }: { analysis: AiAnalysis }) {
  return (
    <>
      {analysis.consensus.length > 0 && (
        <Block title={<StatusMark tone="ok">Consensus</StatusMark>}>
          <Points items={analysis.consensus} />
        </Block>
      )}
      {analysis.divergence.length > 0 && (
        <Block title={<StatusMark tone="mid">Where they differ</StatusMark>}>
          <Points items={analysis.divergence} />
        </Block>
      )}
    </>
  );
}

export function Findings({ analysis }: { analysis: AiAnalysis }) {
  return (
    <>
      {analysis.facts.length > 0 && (
        <Block title="Key facts">
          <Points items={analysis.facts} />
        </Block>
      )}
      {analysis.brainstorm.length > 0 && (
        <Block title="Brainstorm next">
          <Points items={analysis.brainstorm} />
        </Block>
      )}
    </>
  );
}

const PAIR = "grid items-start gap-x-5 gap-y-4 [grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr))]";

function Brands({ brands, total, prompt, picked, onPick }: { brands: readonly AiBrandMention[]; total: number; prompt: string; picked: AnswerPick | null; onPick: (pick: AnswerPick) => void }) {
  return (
    <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr))]">
      {brands.map((brand) => {
        const on = picked?.kind === "brand" && picked.name === brand.name;
        return (
          <li key={brand.name} className={`group flex items-start gap-2 rounded-md border py-1.5 pr-1 pl-2.5 ${on ? "border-acc bg-tint" : "border-line bg-raise"}`}>
            <Pick on={on} onPick={() => onPick({ kind: "brand", name: brand.name })} className="flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold">
                  <SiteIcon site={brand.name} size={14} untrusted />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{brand.name}</span>
                </span>
                <span className="flex items-center gap-1">
                  {brand.mentionedBy.map((id) => (
                    <BrandIcon key={id} name={providerMeta(id).icon} size={16} showTitle />
                  ))}
                  <span className="text-[11px] text-ink2">
                    {brand.mentionedBy.length}/{total}
                  </span>
                </span>
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink2">
                <Sentiment value={brand.sentiment} />
                {brand.note && (
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <SiteText untrusted>{brand.note}</SiteText>
                  </span>
                )}
              </span>
            </Pick>
            <RowActions item={() => brandItem(brand, total, prompt)} />
          </li>
        );
      })}
    </ul>
  );
}

/** The whole analysis in one card, under the answers. */
export function AnalysisCard({
  analysis,
  total,
  prompt,
  glance,
  picked,
  onPick,
  onAgreement,
}: {
  analysis: AiAnalysis;
  total: number;
  prompt: string;
  glance: [string, string][];
  picked: AnswerPick | null;
  onPick: (pick: AnswerPick) => void;
  onAgreement: () => void;
}) {
  return (
    <section aria-label="Collective AI analysis" className={`min-w-0 rounded-lg border bg-panel text-xs ${picked?.kind === "analysis" ? "border-acc" : "border-line"}`}>
      <AnalysisHead analysis={analysis} total={total} prompt={prompt} picked={picked} onPick={onPick}>
        <button type="button" onClick={onAgreement} className="rn-btn rn-btn-sm">
          See who agrees <ArrowRight aria-hidden />
        </button>
      </AnalysisHead>
      <div className="flex flex-col gap-4 px-4 py-3">
        <Block title="Intent">
          <Intent analysis={analysis} glance={glance} />
        </Block>
        {(analysis.consensus.length > 0 || analysis.divergence.length > 0) && (
          <div className={PAIR}>
            <AgreeAndDiffer analysis={analysis} />
          </div>
        )}
        {analysis.brands.length > 0 && (
          <Block title={`Brands mentioned (${analysis.brands.length}) — and which models named them`}>
            <Brands brands={analysis.brands} total={total} prompt={prompt} picked={picked} onPick={onPick} />
          </Block>
        )}
        {(analysis.facts.length > 0 || analysis.brainstorm.length > 0) && (
          <div className={PAIR}>
            <Findings analysis={analysis} />
          </div>
        )}
        {analysis.relatedTopics.length > 0 && (
          <Block title="Related topics">
            <Tags items={analysis.relatedTopics} />
          </Block>
        )}
      </div>
    </section>
  );
}

function AnalysisHead({
  analysis,
  total,
  prompt,
  picked,
  onPick,
  children,
}: {
  analysis: AiAnalysis;
  total: number;
  prompt: string;
  picked: AnswerPick | null;
  onPick: (pick: AnswerPick) => void;
  children?: ReactNode;
}) {
  return (
    <header className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line py-1.5 pr-2 pl-4 text-xs">
      <div className="flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-x-2.5">
        <h2 className="font-semibold text-ink">
          <Pick on={picked?.kind === "analysis"} onPick={() => onPick({ kind: "analysis" })} className="py-1">
            Collective AI analysis
          </Pick>
        </h2>
        <span className="text-[11px] text-ink2">
          synthesized across {total} model{total === 1 ? "" : "s"}
        </span>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {children}
        <RowActions alwaysVisible item={() => analysisItem(analysis, total, prompt)} />
      </div>
    </header>
  );
}

/* --------------------------------------------------------- who agrees */

/** A table with a column for each assistant. */
function Grid({ title, note, first, reads, picked, onPick, children }: { title: string; note: string; first: string; reads: readonly Read[]; picked: AnswerPick | null; onPick: (pick: AnswerPick) => void; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border border-line bg-panel">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-2 text-xs">
        <h2 className="font-semibold text-ink">{title}</h2>
        <span className="text-[11px] text-ink2">{note}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[700px] table-fixed">
          <thead>
            <tr>
              <th scope="col" className="w-[200px]">{first}</th>
              {reads.map((r) => {
                const meta = providerMeta(r.provider);
                return (
                  // The logo goes above the name where the columns are too narrow for both on one line.
                  <th key={r.provider} scope="col" className="px-0! text-center">
                    <Pick on={picked?.kind === "answer" && picked.provider === r.provider} onPick={() => onPick({ kind: "answer", provider: r.provider })} label={meta.label} className="inline-flex items-center gap-1.5 px-1 py-1 max-[1439px]:flex-col max-[1439px]:gap-1">
                      <BrandIcon name={meta.icon} size={18} showTitle={false} />
                      {r.provider === "ai_mode" ? "AI Mode" : meta.label}
                    </Pick>
                  </th>
                );
              })}
              <th scope="col" className="w-16 px-1! text-right">Total</th>
              <th scope="col" className="relative w-28">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  );
}

function Cell({ yes, children }: { yes: boolean; children: ReactNode }) {
  return (
    <td className="px-0.5! py-0.5!">
      <span className="flex h-8 items-center justify-center rounded" style={{ background: yes ? "var(--h3)" : "var(--h0)", color: yes ? "var(--on-acc)" : "var(--ink2)" }}>
        {children}
      </span>
    </td>
  );
}

/** Which sites each answer cites, and which brands each one names. */
export function Agreement({
  reads,
  sites,
  analysis,
  status,
  prompt,
  glance,
  untrusted,
  picked,
  onPick,
}: {
  reads: readonly Read[];
  sites: readonly SiteRow[];
  analysis: AiAnalysis | null;
  status: AnalysisStatus;
  prompt: string;
  glance: [string, string][];
  /** AI chat wrote the question, so only icons the app already has are shown. */
  untrusted: boolean;
  picked: AnswerPick | null;
  onPick: (pick: AnswerPick) => void;
}) {
  const total = reads.length;
  if (!total) return <p className="rounded-lg border border-line bg-panel px-4 py-8 text-center text-xs text-ink2">There are no answers to compare.</p>;
  const brands = [...(analysis?.brands ?? [])].sort((a, b) => b.mentionedBy.length - a.mentionedBy.length);
  const tint = (on: boolean) => (on ? "bg-tint!" : "");
  return (
    <>
      <AnalysisState analysis={analysis} status={status} total={total} />
      {status === "done" && analysis ? (
        <>
          <section aria-label="Collective AI analysis" className={`min-w-0 rounded-lg border bg-panel ${picked?.kind === "analysis" ? "border-acc" : "border-line"}`}>
            <AnalysisHead analysis={analysis} total={total} prompt={prompt} picked={picked} onPick={onPick} />
            <div className="flex flex-col gap-2 px-4 py-3 text-xs">
              <Intent analysis={analysis} glance={glance} />
            </div>
          </section>
          <div className={`${PAIR} rounded-lg border border-line bg-panel px-4 py-3 text-xs empty:hidden`}>
            <AgreeAndDiffer analysis={analysis} />
          </div>
        </>
      ) : (
        <Glance items={glance} />
      )}

      {sites.length > 0 && (
        <Grid title="Which sites each answer cites" note="The number is its place in the sources" first="Site" reads={reads} picked={picked} onPick={onPick}>
          {sites.map((row) => {
            const on = picked?.kind === "site" && picked.host === row.host;
            return (
              <tr key={row.host} className="group">
                <td className={tint(on)}>
                  <Pick on={on} onPick={() => onPick({ kind: "site", host: row.host })} className="flex w-full items-center gap-1.5 py-1">
                    <SiteIcon site={row.host} untrusted={untrusted} />
                    <span className={`truncate ${row.you ? "font-semibold" : ""}`} title={row.host}>
                      {row.host}
                    </span>
                    {row.you && <span className="rn-tag shrink-0">You</span>}
                  </Pick>
                </td>
                {row.places.map((place, i) => (
                  <Cell key={reads[i].provider} yes={place !== null}>
                    {place === null ? "No" : `#${place}`}
                  </Cell>
                ))}
                <td className={`px-1! text-right font-semibold ${tint(on)}`}>
                  {row.count}/{total}
                </td>
                <td className={`py-0! text-right whitespace-nowrap ${tint(on)}`}>
                  <RowActions item={() => siteItem(row, reads, prompt)} />
                </td>
              </tr>
            );
          })}
        </Grid>
      )}

      {brands.length > 0 && (
        <Grid title="Brands mentioned, and which models named them" note="Named in the text of the answer" first="Brand" reads={reads} picked={picked} onPick={onPick}>
          {brands.map((brand) => {
            const on = picked?.kind === "brand" && picked.name === brand.name;
            return (
              <tr key={brand.name} className="group">
                <td className={tint(on)}>
                  <Pick on={on} onPick={() => onPick({ kind: "brand", name: brand.name })} className="block w-full whitespace-normal">
                    <span className="flex items-center gap-1.5">
                      <SiteIcon site={brand.name} size={14} untrusted />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{brand.name}</span>
                    </span>
                    <span className="text-[11px] text-ink2">
                      <Sentiment value={brand.sentiment} />
                    </span>
                  </Pick>
                </td>
                {reads.map((r) => {
                  const yes = brand.mentionedBy.includes(r.provider);
                  return (
                    <Cell key={r.provider} yes={yes}>
                      {yes ? "Named" : "No"}
                    </Cell>
                  );
                })}
                <td className={`px-1! text-right font-semibold ${tint(on)}`}>
                  {brand.mentionedBy.length}/{total}
                </td>
                <td className={`py-0! text-right whitespace-nowrap ${tint(on)}`}>
                  <RowActions item={() => brandItem(brand, total, prompt)} />
                </td>
              </tr>
            );
          })}
        </Grid>
      )}

      {status === "done" && analysis && (analysis.facts.length > 0 || analysis.brainstorm.length > 0 || analysis.relatedTopics.length > 0) && (
        <div className="grid items-start gap-x-5 gap-y-4 rounded-lg border border-line bg-panel px-4 py-3 text-xs [grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr))]">
          <Findings analysis={analysis} />
          {analysis.relatedTopics.length > 0 && (
            <Block title="Related topics">
              <Tags items={analysis.relatedTopics} />
            </Block>
          )}
        </div>
      )}
    </>
  );
}
