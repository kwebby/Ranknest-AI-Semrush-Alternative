"use client";

import { useId, useState, type ReactNode } from "react";
import { Brain, ChevronDown, ExternalLink, Globe, LoaderCircle, Megaphone } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Markdown } from "@/components/ui/Markdown";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { noSearchesText } from "@/lib/geo/fanout/model";
import { dataForSeoReason, googleCheckUrl } from "@/lib/serp/aimode-view";
import { FOCUS, KeysLink } from "./parts";
import { answerItem, formatCost, hostOf, providerMeta, sourceItem, standingText, type AiAnswer, type AiRun, type AiSource, type Standing } from "./model";

/**
 * One assistant's answer: the card in the side-by-side view, and the whole answer on a page of its own.
 *
 * An assistant only sees the question, so the sites it cites show their own icons. In a run AI chat
 * made, that AI wrote the question, so `untrusted` is set and only icons the app already has are shown.
 * The answer's own text never loads a picture from another site (`images="local"`): one that loads by
 * itself tells its server that this user read it.
 */

/** One cited source. The row actions sit beside the link, not inside it (no buttons within an <a>). */
function SourceRow({ source, label, prompt, n, untrusted }: { source: AiSource; label: string; prompt: string; n?: number; untrusted: boolean }) {
  const host = hostOf(source.url);
  return (
    <li className="group flex items-center gap-1 rounded-md pr-0.5 hover:bg-raise">
      <a href={source.url} target="_blank" rel="noopener noreferrer" className={`flex min-w-0 flex-1 gap-2 rounded-md py-1.5 pl-2 text-xs ${n ? "items-start" : "items-center"} ${FOCUS}`}>
        {n && <span className="w-5 shrink-0 text-ink2">#{n}</span>}
        <SiteIcon site={host} size={14} untrusted={untrusted} className={n ? "mt-px" : ""} />
        {n ? (
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ink">{source.title || host}</span>
            <span className="block text-[11px] text-ink2 [overflow-wrap:anywhere]">{source.url}</span>
          </span>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate font-medium text-ink">{source.title || host}</span>
            <span className="max-w-[45%] shrink-0 truncate text-[11px] text-ink2">{host}</span>
          </>
        )}
        <ExternalLink aria-hidden className={`size-3 shrink-0 text-ink3 ${n ? "mt-0.5" : ""}`} />
      </a>
      <RowActions item={() => sourceItem(source, label, prompt)} />
    </li>
  );
}

function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="rounded-md bg-raise">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className={`flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 text-xs font-medium text-ink ${FOCUS}`}
      >
        <span className="inline-flex items-center gap-1.5">
          <Brain aria-hidden className="size-3.5 text-ink2" /> Reasoning
        </span>
        <ChevronDown aria-hidden className={`size-3.5 text-ink2 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
      </button>
      <div id={id} hidden={!open} className="px-2.5 pb-2.5">
        {open && <Markdown text={text} images="local" compact />}
      </div>
    </div>
  );
}

const Label = ({ children }: { children: ReactNode }) => <h4 className="text-[11px] leading-4 font-medium text-ink2">{children}</h4>;

/** The answer and everything that came with it. `full` is the reading view: larger text, and each source's whole address. */
export function AnswerBody({ answer, prompt, full = false, untrusted, onFollowUp }: { answer: AiAnswer; prompt: string; full?: boolean; untrusted: boolean; onFollowUp: (query: string) => void }) {
  const { label } = providerMeta(answer.provider);
  return (
    <>
      {answer.reasoning && <Reasoning text={answer.reasoning} />}

      {/* An AI engine's answer is written from the web: it may name any image URL, and an image
          that loads by itself tells its server this user read it. Only the app's own. */}
      <Markdown text={answer.answer} images="local" compact={!full} />

      {/* Google AI Mode: ads inside its answer, marked and kept apart from the sources it cites. */}
      {!!answer.ads?.length && (
        <div className="rounded-md border border-dashed border-line2 p-2.5 text-xs">
          <h4 className="mb-1 flex items-center gap-1.5 font-medium text-ink">
            <Megaphone aria-hidden className="size-3.5 text-ink2" /> Ads in the answer
          </h4>
          <ul className="flex flex-col gap-0.5">
            {answer.ads.map((ad, i) => (
              <li key={i}>
                <a href={ad.url} target="_blank" rel="noopener noreferrer sponsored" className={`flex min-h-7 min-w-0 items-center gap-1.5 rounded text-ink hover:text-acc-ink ${FOCUS}`}>
                  <span className="rn-tag shrink-0">Ad</span>
                  <SiteIcon site={ad.domain || ad.url} size={14} untrusted={untrusted} />
                  <span className="min-w-0 truncate">
                    {ad.websiteName || ad.domain}: {ad.title}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!!answer.followUps?.length && (
        <div className="flex flex-col gap-1.5">
          <Label>Google suggests</Label>
          <div className="flex flex-wrap gap-1.5">
            {answer.followUps.map((query, i) => (
              <button key={i} type="button" onClick={() => onFollowUp(query)} title={`Put “${query}” in the prompt box`} className="rn-chip h-auto min-h-7 py-1 text-left whitespace-normal">
                {query}
              </button>
            ))}
          </div>
        </div>
      )}

      {answer.fanOut.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <Label>Searched</Label>
          <ul className="flex flex-wrap gap-1.5">
            {answer.fanOut.map((query, i) => (
              <li key={i} className="rn-tag py-px whitespace-normal [overflow-wrap:anywhere]">
                <SiteText untrusted>{query}</SiteText>
              </li>
            ))}
          </ul>
        </div>
      )}
      {answer.fanOut.length === 0 && (full || answer.provider === "perplexity") && <p className="text-[11px] leading-4 text-ink2">{noSearchesText(answer.provider)}</p>}

      {answer.sources.length > 0 && (
        <div className="flex flex-col gap-1">
          <Label>Sources ({answer.sources.length})</Label>
          <ul className="-mx-2 flex flex-col">
            {answer.sources.map((s, i) => (
              <SourceRow key={i} source={s} label={label} prompt={prompt} n={full ? i + 1 : undefined} untrusted={untrusted} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The tokens used, the same search on Google, and when it was answered. */
export function AnswerFoot({ answer, prompt }: { answer: AiAnswer; prompt: string }) {
  const google = googleCheckUrl(answer.checkUrl);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-1.5 text-[11px] text-ink2">
      {answer.inputTokens != null && <span>{answer.inputTokens.toLocaleString()} in</span>}
      {answer.outputTokens != null && <span>{answer.outputTokens.toLocaleString()} out</span>}
      {answer.reasoningTokens ? <span>{answer.reasoningTokens.toLocaleString()} reasoning</span> : null}
      <span className="ml-auto flex flex-wrap items-center justify-end gap-x-2">
        {google && (
          <a href={google} target="_blank" rel="noopener noreferrer" title="The same search on google.com, in your browser" className={`inline-flex min-h-7 items-center gap-1.5 rounded font-medium text-acc-ink hover:underline ${FOCUS}`}>
            <BrandIcon name="google" size={16} showTitle={false} /> Open in Google <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
        {answer.datetime && <span>{answer.datetime}</span>}
        <RowActions alwaysVisible item={() => answerItem(answer, providerMeta(answer.provider).label, prompt)} />
      </span>
    </div>
  );
}

/** Why an assistant gave no answer. */
export function problemText(run: AiRun): string {
  const { label } = providerMeta(run.provider);
  if (run.error === "not_configured") return "DataForSEO isn’t configured. Add credentials in Settings → API Keys.";
  if (run.error === "ai_mode_language" && run.message) return run.message;
  if (run.error === "no_answer") return `${label} gave no answer for this prompt.`;
  if (run.provider !== "ai_mode") return `${label} couldn’t respond — try another model or rerun.`;
  const reason = dataForSeoReason(run.message);
  return `Google AI Mode couldn’t answer${reason ? ` — DataForSEO said: ${reason}` : " — try again in a moment."}`;
}

export function Problem({ run }: { run: AiRun }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2.5 text-xs">
      <StatusMark tone="bad" wrap>
        {problemText(run)}
      </StatusMark>
      {run.error === "not_configured" && <KeysLink />}
    </div>
  );
}

export function StandingMark({ standing }: { standing: Standing }) {
  const { tone, text } = standingText(standing);
  return (
    <StatusMark tone={tone} className="text-xs">
      {text}
    </StatusMark>
  );
}

/** What an answer cost and whether it searched the web. A sample's cost is made up, so it says Sample. */
export function AnswerTags({ run }: { run: AiRun }) {
  const { answer } = run;
  if (!answer || (!answer.webSearch && answer.cost == null)) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1">
      {answer.webSearch && (
        <span className="rn-tag">
          <Globe aria-hidden className="size-3" /> Web
        </span>
      )}
      {run.demo ? (
        <span title="A sample answer. Nothing was charged." className="rn-tag">
          Sample
        </span>
      ) : (
        answer.cost != null && (
          <span title="What DataForSEO charged for this answer" className="rn-tag">
            {formatCost(answer.cost)}
          </span>
        )
      )}
    </span>
  );
}

export function AnswerCard({
  run,
  prompt,
  standing,
  picked,
  untrusted,
  onPick,
  onFollowUp,
}: {
  run: AiRun;
  prompt: string;
  standing: Standing | null;
  picked: boolean;
  untrusted: boolean;
  onPick: () => void;
  onFollowUp: (query: string) => void;
}) {
  const meta = providerMeta(run.provider);
  const { answer } = run;
  const asked = run.provider === "ai_mode" ? answer?.market : answer?.model;
  return (
    <article aria-label={meta.label} className={`flex min-w-0 flex-col rounded-lg border bg-panel ${picked ? "border-acc" : "border-line"}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-2">
        <button type="button" aria-pressed={picked} onClick={onPick} className={`flex min-w-0 flex-[1_1_150px] cursor-pointer items-center gap-2.5 rounded text-left hover:text-acc-ink ${FOCUS}`}>
          <BrandIcon name={meta.icon} size={28} showTitle={false} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[13px] leading-[18px] font-semibold text-ink">{meta.label}</span>
              <span className="text-[11px] text-ink2">{meta.maker}</span>
            </span>
            {asked && <span className={`block truncate text-[11px] leading-4 text-ink2 ${run.provider === "ai_mode" ? "" : "font-mono"}`}>{asked}</span>}
          </span>
        </button>
        <AnswerTags run={run} />
      </header>

      <div className="flex grow flex-col gap-3 px-4 py-3">
        {run.status === "loading" && (
          <p role="status" className="flex items-center gap-2 py-6 text-xs text-ink2">
            <LoaderCircle aria-hidden className="size-4 animate-spin text-acc-ink motion-reduce:animate-none" /> {meta.label} is thinking…
          </p>
        )}
        {run.status === "error" && <Problem run={run} />}
        {answer && run.status === "done" && (
          <>
            {standing && <StandingMark standing={standing} />}
            <AnswerBody answer={answer} prompt={prompt} untrusted={untrusted} onFollowUp={onFollowUp} />
          </>
        )}
      </div>
      {answer && run.status === "done" && <AnswerFoot answer={answer} prompt={prompt} />}
    </article>
  );
}
