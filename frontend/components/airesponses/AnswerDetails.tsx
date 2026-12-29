"use client";

import type { ReactNode } from "react";
import { BookOpen, ExternalLink } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Facts, InspectorActions, InspectorHead, InspectorSection } from "@/components/reports/kit";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { noSearchesText } from "@/lib/geo/fanout/model";
import { googleCheckUrl } from "@/lib/serp/aimode-view";
import { Problem } from "./Answer";
import { Sentiment, type AnswerPick } from "./Analysis";
import { Assistant, FOCUS } from "./parts";
import { analysisItem, answerItem, brandItem, formatCost, hostOf, providerMeta, siteItem, standingText, type AiAnalysis, type AiRun, type Read, type SiteRow } from "./model";

/** What's picked: an answer, a site the answers cite, a brand they name, or the analysis. It's all on the page already. */

const Long = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="rounded-md bg-raise px-2.5 py-2 leading-[18px]">
    <div className="text-[11px] leading-4 text-ink2">{label}</div>
    <div className="[overflow-wrap:anywhere]">{children}</div>
  </div>
);

export function AnswerDetails({
  pick,
  runs,
  reads,
  sites,
  analysis,
  prompt,
  untrusted,
  onRead,
  onClose,
}: {
  pick: AnswerPick;
  runs: readonly AiRun[];
  reads: readonly Read[];
  sites: readonly SiteRow[];
  analysis: AiAnalysis | null;
  prompt: string;
  /** AI chat wrote the question, so only icons the app already has are shown. */
  untrusted: boolean;
  /** Opens the answer in the reading view. Left out when it's already there. */
  onRead?: () => void;
  onClose?: () => void;
}) {
  const total = reads.length;
  const question = (
    <Long label="Prompt">
      <SiteText untrusted>{prompt}</SiteText>
    </Long>
  );

  if (pick.kind === "analysis" && analysis) {
    const lists: [string, string][] = [
      ["Consensus", analysis.consensus.join(" ")],
      ["Where they differ", analysis.divergence.join(" ")],
      ["Brands mentioned", analysis.brands.map((b) => b.name).join(", ") || "None"],
      ["Key facts", analysis.facts.join(" ")],
      ["Brainstorm next", analysis.brainstorm.join(" ")],
      ["Related topics", analysis.relatedTopics.join(", ")],
    ];
    return (
      <>
        <InspectorHead kind="Collective AI analysis" onClose={onClose}>
          <SiteText untrusted>{prompt}</SiteText>
        </InspectorHead>
        <InspectorSection title="Details">
          <Facts rows={[["Intent", analysis.intent], ["Models compared", total]]} />
          {lists.map(([label, text]) => text && (
            <Long key={label} label={label}>
              <SiteText untrusted>{text}</SiteText>
            </Long>
          ))}
        </InspectorSection>
        <InspectorActions item={() => analysisItem(analysis, total, prompt)} />
      </>
    );
  }

  if (pick.kind === "brand") {
    const brand = analysis?.brands.find((b) => b.name === pick.name);
    if (!brand) return null;
    return (
      <>
        <InspectorHead kind="Brand mentioned" site={brand.name} untrusted onClose={onClose}>
          {brand.name}
        </InspectorHead>
        <InspectorSection title="Named by">
          <div className="flex items-center justify-between gap-2">
            <Sentiment value={brand.sentiment} />
            <span className="text-ink2">
              {brand.mentionedBy.length} of {total}
            </span>
          </div>
          <Places rows={reads.map((r) => ({ read: r, text: brand.mentionedBy.includes(r.provider) ? "Named" : "No", yes: brand.mentionedBy.includes(r.provider) }))} />
          {brand.note && (
            <Long label="How it’s described">
              <SiteText untrusted>{brand.note}</SiteText>
            </Long>
          )}
          {question}
        </InspectorSection>
        <InspectorActions item={() => brandItem(brand, total, prompt)} />
      </>
    );
  }

  if (pick.kind === "site") {
    const row = sites.find((s) => s.host === pick.host);
    if (!row) return null;
    const pages = [...new Set(row.pages.map((p) => p.url))];
    return (
      <>
        <InspectorHead kind={row.you ? "Cited site, yours" : "Cited site"} site={row.host} untrusted={untrusted} onClose={onClose}>
          {row.host}
        </InspectorHead>
        <InspectorSection title="Place in each answer">
          <Places rows={reads.map((r, i) => ({ read: r, text: row.places[i] ? `#${row.places[i]}` : "No", yes: !!row.places[i] }))} />
        </InspectorSection>
        {pages.length > 0 && (
          <InspectorSection title={pages.length === 1 ? "Page" : "Pages"}>
            {pages.map((url) => (
              <a key={url} href={url} target="_blank" rel="noopener noreferrer" className={`flex items-start gap-1.5 rounded-md bg-raise px-2.5 py-2 hover:text-acc-ink ${FOCUS}`}>
                <SiteIcon site={url} untrusted={untrusted} className="mt-px" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{url}</span>
                <ExternalLink aria-hidden className="mt-0.5 size-3 shrink-0 text-ink3" />
              </a>
            ))}
          </InspectorSection>
        )}
        <InspectorActions item={() => siteItem(row, reads, prompt)} />
      </>
    );
  }

  const run = runs.find((r) => pick.kind === "answer" && r.provider === pick.provider);
  if (!run) return null;
  const meta = providerMeta(run.provider);
  const { answer } = run;
  const read = reads.find((r) => r.provider === run.provider);
  const head = (
    <InspectorHead kind="Answer" onClose={onClose}>
      <span className="inline-flex items-center gap-2">
        <BrandIcon name={meta.icon} size={22} showTitle={false} /> {meta.label}
      </span>
    </InspectorHead>
  );
  if (!answer || !read) {
    return (
      <>
        {head}
        <InspectorSection title="This answer">
          <Facts rows={[[run.provider === "ai_mode" ? "Asked in" : "Model", run.provider === "ai_mode" ? "Google Search" : <span className="font-mono">{run.model}</span>]]} />
          {run.status === "error" ? <Problem run={run} /> : <p className="text-ink2">{meta.label} is thinking…</p>}
        </InspectorSection>
      </>
    );
  }
  const standing = read.you && standingText(read.you);
  const google = googleCheckUrl(answer.checkUrl);
  const hosts = [...new Set(answer.sources.map((s) => hostOf(s.url)))];
  return (
    <>
      {head}
      <InspectorSection title="This answer">
        <Facts
          rows={[
            ["Your site", standing && <StatusMark tone={standing.tone}>{capital(standing.text.replace("You: ", ""))}</StatusMark>],
            run.provider === "ai_mode" ? ["Asked in", answer.market ?? "Google Search"] : ["Model", <span key="model" className="font-mono">{answer.model}</span>],
            ["Web search", answer.webSearch ? "Yes" : "No"],
            ["Charged", run.demo ? "Nothing, this is a sample" : answer.cost == null ? null : formatCost(answer.cost)],
            ["Tokens in", answer.inputTokens?.toLocaleString()],
            ["Tokens out", answer.outputTokens?.toLocaleString()],
            ["Reasoning tokens", answer.reasoningTokens ? answer.reasoningTokens.toLocaleString() : null],
            // "2026-12-01 09:54:39 +00:00", as "2026-12-01 09:54 UTC"
            ["Answered", answer.datetime?.replace(/:\d\d \+00:00$/, " UTC")],
          ]}
        />
        <Long label="Searched">{answer.fanOut.length ? <SiteText untrusted>{answer.fanOut.join("; ")}</SiteText> : noSearchesText(run.provider)}</Long>
        {hosts.length > 0 && (
          <Long label="Sources">
            <span className="flex flex-col gap-1">
              {hosts.map((host) => (
                <span key={host} className="flex items-center gap-1.5">
                  <SiteIcon site={host} size={14} untrusted={untrusted} />
                  <span className="min-w-0">{host}</span>
                </span>
              ))}
            </span>
          </Long>
        )}
      </InspectorSection>
      <InspectorActions item={() => answerItem(answer, meta.label, prompt)}>
        {onRead && (
          <button type="button" onClick={onRead} className="rn-btn w-full">
            <BookOpen aria-hidden /> Read the full answer
          </button>
        )}
        {google && (
          <a href={google} target="_blank" rel="noopener noreferrer" title="The same search on google.com, in your browser" className="rn-btn w-full">
            <BrandIcon name="google" size={16} showTitle={false} /> Open in Google
          </a>
        )}
      </InspectorActions>
    </>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One line for each assistant. */
function Places({ rows }: { rows: { read: Read; text: string; yes: boolean }[] }) {
  return (
    <dl className="flex flex-col gap-2">
      {rows.map(({ read, text, yes }) => (
        <div key={read.provider} className="flex min-w-0 items-center justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
          <dt className="min-w-0 text-ink2">
            <Assistant id={read.provider} />
          </dt>
          <dd className={yes ? "font-semibold" : "text-ink2"}>{text}</dd>
        </div>
      ))}
    </dl>
  );
}
