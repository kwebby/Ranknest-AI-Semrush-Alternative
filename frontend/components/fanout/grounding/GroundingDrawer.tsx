"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PenLine, Scale } from "lucide-react";
import { Drawer, PlatformName, btnGhost, btnPrimary, fmt, linkCls } from "@/components/aivis/track/ui";
import { noSearchesText } from "@/lib/geo/fanout/model";
import { GROUNDING_LABEL, type GroundedAnswer, type GroundingDetail } from "@/lib/geo/grounding/types";
import { runText } from "@/lib/geo/grounding/sentences";
import { writePrompt } from "@/lib/geo/grounding/write";
import { Loading, PageRef, SearchText } from "../ui";
import { excerptText } from "./excerpt";
import { StateBadge, compareHref, groundingFetch, openInChat, shortDate, stateHelp } from "./ui";

const ENGINE_LABEL: Record<string, string> = { chatgpt: "ChatGPT", gemini: "Gemini", claude: "Claude", perplexity: "Perplexity" };

const h3 = "text-xs font-semibold text-ink";
/** The Knowledge Base page, open on this site's. */
const kbHref = (qs: string): string => {
  const property = new URLSearchParams(qs).get("property");
  return property ? `/kb?kb=${encodeURIComponent(property)}` : "/kb";
};
const help = "text-[11px] leading-4 text-ink2";

/**
 * One keyword on one platform: what the AI read and cited (you highlighted), the answer, every
 * stored on-demand answer with each cited sentence marked and numbered to its source, and your best
 * Knowledge Base passage beside the page cited instead. The answer text is a model's words: it is
 * rendered as text only, never as HTML or Markdown.
 */
export function GroundingDrawer({ id, qs, onClose }: { id: string; qs: string; onClose: () => void }) {
  const router = useRouter();
  const [detail, setDetail] = useState<GroundingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setDetail(null);
    setError(null);
    groundingFetch<GroundingDetail>(`/api/geo/query-fan-out/grounding?${qs}&view=detail&id=${encodeURIComponent(id)}`)
      .then((d) => live && setDetail(d))
      .catch((err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
  }, [id, qs]);

  const row = detail?.row;
  const excerpt = excerptText(detail?.excerpt ?? "");
  const fixable = row && (row.state === "retrieved" || row.state === "not_retrieved");
  const write = () => {
    if (!row || !detail) return;
    const prompt = writePrompt({ keyword: row.keyword, platform: row.platform, state: row.state, url: row.yourUrl ?? detail.passages?.[0]?.url ?? null, citedInstead: row.citedInstead, fanOut: detail.fanOut });
    if (!prompt || !openInChat(prompt, router.push)) setHandoff("This one is too long to hand to AI chat. Copy it from the LLM prompt export instead.");
  };

  return (
    <Drawer
      label="Grounding details"
      width="max-w-2xl"
      onClose={onClose}
      title={row ? <SearchText>{row.keyword}</SearchText> : error ? "Grounding details" : "Loading…"}
      meta={
        row && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-ink">
              <PlatformName platform={row.platform} />
            </span>
            <span className="text-ink">
              <StateBadge state={row.state} why={row.why} position={row.position} />
            </span>
            <span>
              {row.source === "answer" ? "Answer fetched on the Queries tab" : "AI Visibility check"} · {shortDate(row.at)}
              {row.impressions != null && ` · ${fmt(row.impressions)} impressions`}
            </span>
          </span>
        )
      }
    >
      {error && (
        <p role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      )}
      {!detail && !error && <Loading>Loading…</Loading>}

      {detail && row && (
        <div className="flex flex-col gap-5 text-xs text-ink">
          <p className="rounded-md bg-raise px-3 py-2 leading-[18px] text-ink2">
            <strong className="font-semibold text-ink">{GROUNDING_LABEL[row.state]}.</strong> {stateHelp(row.state, row.why)}
          </p>

          <div className="flex flex-wrap gap-2">
            {fixable && (
              <button type="button" onClick={write} className={btnPrimary}>
                <PenLine aria-hidden /> Write the fix in AI chat
              </button>
            )}
            <Link href={compareHref(row.keyword)} className={btnGhost}>
              <Scale aria-hidden /> Compare with the cited pages
            </Link>
          </div>
          {handoff && (
            <p role="alert" className="font-medium text-danger">
              {handoff}
            </p>
          )}

          <section aria-labelledby="gd-pool" className="flex flex-col gap-1.5">
            <h3 id="gd-pool" className={h3}>
              {detail.poolKnown ? "What the AI read, and what it cited" : "What the AI cited"}
            </h3>
            <p className={help}>
              {detail.poolKnown
                ? `${fmt(row.pool)} pages read. Cited pages are numbered by their place in the answer; the rest were read and not cited.`
                : "This answer does not say which pages were read, only the ones it cited."}
            </p>
            {detail.pool.length ? (
              <ol className="flex flex-col gap-0.5">
                {detail.pool.map((p, i) => (
                  <li key={`${p.domain}-${i}`} className={`flex items-start gap-2 rounded-md px-2 py-1 ${p.you ? "bg-tint" : ""}`}>
                    <span className={`w-16 shrink-0 text-[11px] font-medium tabular-nums ${p.position != null ? "text-ink" : "text-ink2"}`}>{p.position != null ? `Cited #${p.position}` : "Read"}</span>
                    <PageRef url={p.url} domain={p.domain} />
                    {p.you && <span className="rn-tag shrink-0">You</span>}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-ink2">The answer cited no page.</p>
            )}
          </section>

          {excerpt && (
            <section aria-labelledby="gd-excerpt" className="flex flex-col gap-1.5">
              <h3 id="gd-excerpt" className={h3}>
                From the answer
              </h3>
              <blockquote className="rounded-md bg-raise px-3 py-2 leading-[18px] text-ink2 [overflow-wrap:anywhere]">
                <SearchText>{excerpt}</SearchText>
              </blockquote>
            </section>
          )}

          {(detail.fanOut.length > 0 || row.platform === "perplexity") && (
            <section aria-labelledby="gd-fan" className="flex flex-col gap-1.5">
              <h3 id="gd-fan" className={h3}>
                The searches it ran
              </h3>
              {detail.fanOut.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                  {detail.fanOut.map((q) => (
                    <li key={q} className="min-w-0 rounded-md bg-raise px-2 py-1 [overflow-wrap:anywhere]">
                      <SearchText>{q}</SearchText>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink2">{noSearchesText(row.platform)}.</p>
              )}
            </section>
          )}

          {detail.answers.map((a) => (
            <AnswerText key={a.id} answer={a} />
          ))}

          <section aria-labelledby="gd-passage" className="grid gap-x-3 gap-y-1.5 sm:grid-cols-2">
            <h3 id="gd-passage" className={`${h3} sm:col-span-2`}>
              Your best passage, next to the page cited instead
            </h3>
            <div className="flex min-w-0 flex-col items-start gap-1.5 rounded-md border border-line p-3">
              <p className="font-semibold">Yours</p>
              {detail.passages === null ? (
                <p className="leading-[18px] text-ink2">
                  This site has no Knowledge Base yet, so there is no passage to show.{" "}
                  <Link href={kbHref(qs)} className={linkCls}>
                    Build it on the Knowledge Base page
                  </Link>{" "}
                  (free).
                </p>
              ) : detail.passages.length === 0 ? (
                <p className="leading-[18px] text-ink2">No passage on your site matches this keyword. That is the gap: no page of yours answers it yet.</p>
              ) : (
                <>
                  <PageRef url={detail.passages[0].url} />
                  {detail.passages[0].headingPath && <p className={`${help} [overflow-wrap:anywhere]`}>{detail.passages[0].headingPath}</p>}
                  <p className="leading-[18px] whitespace-pre-line text-ink2 [overflow-wrap:anywhere]">{detail.passages[0].text}</p>
                </>
              )}
            </div>
            <div className="flex min-w-0 flex-col items-start gap-1.5 rounded-md border border-line p-3">
              <p className="font-semibold">Cited instead</p>
              {detail.topCompetitor ? (
                <>
                  <PageRef url={detail.topCompetitor.u} domain={detail.topCompetitor.d} />
                  <p className="leading-[18px] text-ink2">Cited #{detail.topCompetitor.p} in the answer. Compare its passage with yours, or let AI do it: “Compare with the cited pages”.</p>
                </>
              ) : (
                <p className="text-ink2">No other page was cited.</p>
              )}
            </div>
          </section>
        </div>
      )}
    </Drawer>
  );
}

/** A stored on-demand answer with each cited sentence marked, numbered to its source. */
function AnswerText({ answer }: { answer: GroundedAnswer }) {
  const [open, setOpen] = useState(false);
  const cited = answer.segments.some((s) => s.cited.length && !s.marker);
  return (
    <section aria-label={`${ENGINE_LABEL[answer.engine] ?? answer.engine} answer`} className="flex flex-col gap-2 rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className={h3}>
          {ENGINE_LABEL[answer.engine] ?? answer.engine}&apos;s answer{answer.model ? ` (${answer.model})` : ""}
        </h3>
        <span className="text-[11px] text-ink2">{shortDate(answer.createdAt)}</span>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="rn-btn rn-btn-quiet rn-btn-sm ml-auto">
          {open ? "Show less" : "Show the whole answer"}
        </button>
      </div>
      <p className={help}>{cited ? "Highlighted: the sentences a source backs. The number is the source below." : "The answer gave no place for its sources: they back it as a whole."}</p>
      <div className={`leading-[19px] whitespace-pre-wrap text-ink2 [overflow-wrap:anywhere] ${open ? "" : "max-h-48 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]"}`}>
        {answer.segments.map((s, i) =>
          s.marker ? (
            <sup key={i} className="mx-0.5 rounded bg-raise px-1 text-[11px] font-semibold text-ink2">
              {s.cited.join(",")}
            </sup>
          ) : s.cited.length ? (
            <mark key={i} className="rounded-sm bg-tint px-0.5 text-ink">
              <SearchText>{runText(s.text)}</SearchText>
              <sup className="ml-0.5 text-[11px] font-semibold text-acc-ink">{s.cited.join(",")}</sup>
            </mark>
          ) : (
            <span key={i}>
              <SearchText>{runText(s.text)}</SearchText>
            </span>
          ),
        )}
      </div>
      {answer.clipped && <p className={help}>The answer was longer; the first 8,000 characters are kept.</p>}
      {answer.sources.length > 0 && (
        <ol className="flex flex-col gap-1">
          {answer.sources.map((s) => (
            <li key={s.n} className={`flex items-start gap-2 rounded-md px-1 py-0.5 ${s.you ? "bg-tint" : ""}`}>
              <span className="w-5 shrink-0 text-right font-semibold text-ink2 tabular-nums">{s.n}</span>
              <PageRef url={s.url} domain={s.domain} title={s.title} />
              {s.you && <span className="rn-tag shrink-0">You</span>}
              {answer.unplaced.includes(s.n) && <span className="shrink-0 text-ink2">(whole answer)</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
