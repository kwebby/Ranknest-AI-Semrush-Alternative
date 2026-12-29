"use client";

import { useEffect, useState } from "react";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { PLATFORM_LABEL, type CheckFacts, type CheckState, type VisKeyword, type VisPlatform } from "@/lib/geo/visibility/types";
import { Drawer, PlatformName, StateCell, dateOf, fmt, linkCls, pathOf } from "./ui";
import { trackFetch, type Track } from "./useTrack";

/**
 * One keyword's answers: each platform's excerpt, who it cites, your cited pages and ChatGPT's
 * fan-out. Free: it only reads what the checks saved. The drawer and the details panel share it.
 *
 * Cited addresses come from engines that only saw the keyword, so their sites' icons may be fetched.
 * The words of an answer, the keyword and the fan-out searches are `untrusted`.
 */

export interface KeywordCheck {
  platform: VisPlatform;
  status: string;
  state: CheckState | null;
  error: string | null;
  cost: number;
  facts: CheckFacts | null;
  /** When the result came back (all checks: each platform's latest may be from a different run). */
  at?: string | null;
}

export interface KeywordDetail {
  keyword: VisKeyword;
  checks: KeywordCheck[];
}

/** What's saved for a keyword. `version` changes as answers arrive, so it's read again. */
export function useKeywordDetail(track: Track, key: string | null, version: string) {
  const [state, setState] = useState<{ key: string | null; detail: KeywordDetail | null; error: string | null }>({ key: null, detail: null, error: null });
  const qs = track.qs;
  useEffect(() => {
    if (!key) return;
    let live = true;
    void trackFetch<KeywordDetail>(`/api/geo/ai-visibility/track/report?${qs({ view: "keyword", key })}`)
      .then((detail) => live && setState({ key, detail, error: null }))
      .catch((err) => live && setState({ key, detail: null, error: (err as Error).message }));
    return () => {
      live = false;
    };
  }, [qs, key, version]);
  // Never another keyword's answers while this one's load.
  return state.key === key ? state : { key, detail: null, error: null };
}

const waiting = (c: KeywordCheck) => c.status === "pending" || c.status === "posted" || c.status === "posting";

/** A check's state, as the results table has it: null while it waits. */
export const stateOfCheck = (c: KeywordCheck): CheckState | null => (waiting(c) ? null : c.state);

export function SearchConsoleLine({ keyword: k }: { keyword: VisKeyword }) {
  return (
    <>
      {k.impressions != null && `${fmt(k.impressions)} impressions · ${fmt(k.clicks)} clicks · position ${k.position?.toFixed(1) ?? "—"} (Search Console)`}
      {k.volume != null && ` · ${fmt(k.volume)} searches a month`}
    </>
  );
}

/** One platform's answer, without its name and state. */
export function Answer({ check: c }: { check: KeywordCheck }) {
  return (
    <div className="flex flex-col gap-2 text-xs">
      {c.at && <p className="text-[11px] leading-4 text-ink2">Checked {dateOf(c.at)}</p>}
      {c.error && <p className="text-danger [overflow-wrap:anywhere]">{c.error}</p>}
      {waiting(c) && <p className="text-ink2">Waiting for the answer</p>}
      {c.facts && !c.facts.a && <p className="text-ink2">The platform showed no AI answer for this query</p>}
      {c.facts?.x && (
        <blockquote className="border-l-2 border-line2 pl-2.5 text-[13px] leading-5 text-ink [overflow-wrap:anywhere]">
          <SiteText untrusted>{c.facts.x}</SiteText>
        </blockquote>
      )}
      {c.facts && c.facts.d.length > 0 && (
        <ol aria-label={`Who ${PLATFORM_LABEL[c.platform]} cites, in order`} className="flex flex-col gap-1">
          {c.facts.d.slice(0, 10).map((d) => (
            <li key={d.d} className="flex items-start gap-2">
              <span className="w-6 shrink-0 text-right text-ink3 tabular-nums">#{d.p}</span>
              <a href={d.u || `https://${d.d}`} target="_blank" rel="noopener noreferrer" className={`flex min-w-0 items-start gap-1.5 ${linkCls}`}>
                <SiteIcon site={d.u || d.d} size={14} className="mt-px" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{d.u ? pathOf(d.u) : d.d}</span>
              </a>
            </li>
          ))}
        </ol>
      )}
      {c.facts?.r != null && <p className="text-ink2">Your organic rank: #{c.facts.r}</p>}
      {c.facts?.f && c.facts.f.length > 0 && (
        <p className="text-ink2 [overflow-wrap:anywhere]">
          ChatGPT also searched:{" "}
          <span className="text-ink">
            <SiteText untrusted>{c.facts.f.join(" · ")}</SiteText>
          </span>{" "}
          <a href="/geo/query-fan-out" className={linkCls}>
            Every fan-out query
          </a>
        </p>
      )}
      {c.facts?.y?.length ? (
        <div className="flex flex-col gap-1">
          <span className="text-ink2">{c.facts.y.length === 1 ? "Your cited page" : "Your cited pages"}</span>
          {c.facts.y.map((url) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer" className={`flex items-start gap-1.5 ${linkCls}`}>
              <SiteIcon site={url} size={14} className="mt-px" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{pathOf(url)}</span>
              <ExternalLink aria-hidden className="mt-0.5 size-3 shrink-0" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export const KeptNote = () => (
  <p className="text-[11px] leading-4 text-ink2">
    {`Only these facts are kept per answer, never the whole answer. ${PLATFORM_LABEL.ai_mode} and the others are read as a signed-out searcher in the run's country sees them.`}
  </p>
);

export function KeywordDrawer({ name, detail, error, onClose }: { name: string; detail: KeywordDetail | null; error: string | null; onClose: () => void }) {
  return (
    <Drawer label="Keyword details" title={<SiteText untrusted>{detail?.keyword.keyword ?? name}</SiteText>} meta={detail && <SearchConsoleLine keyword={detail.keyword} />} onClose={onClose}>
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
      {!detail && !error && (
        <p className="flex items-center gap-1.5 text-xs text-ink2" role="status">
          <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
        </p>
      )}
      {detail && (
        <div className="flex flex-col gap-3">
          {detail.checks.map((c) => (
            <section key={c.platform} aria-label={PLATFORM_LABEL[c.platform]} className="flex flex-col gap-1.5 rounded-lg border border-line px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-ink">
                  <PlatformName platform={c.platform} />
                </h3>
                <StateCell state={stateOfCheck(c)} position={c.facts?.p} />
              </div>
              <Answer check={c} />
            </section>
          ))}
          <KeptNote />
        </div>
      )}
    </Drawer>
  );
}
