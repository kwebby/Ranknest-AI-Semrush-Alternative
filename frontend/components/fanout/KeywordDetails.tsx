"use client";

import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, Lightbulb, ListPlus, PenLine, Scale } from "lucide-react";
import { fmt, pickCls } from "@/components/aivis/track/ui";
import { Facts, InspectorHead, InspectorSection } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { usd } from "@/lib/dataforseo/prices";
import { answerPlain } from "@/lib/geo/fanout/history";
import { ENGINE_ICON, ENGINE_LABEL } from "@/lib/geo/fanout/model";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import { hrefOf } from "@/lib/geo/grounding/url";
import { SearchCoverage, pageName, shortEngine, type RunPick } from "./KeywordViews";
import { brandOfAnswer, sinceLastRun, type CoverageState, type KeywordData } from "./keywordData";
import { useSearchTools } from "./SearchTools";
import { GAP, UNCHECKED, type RunModel } from "./maps";
import { BRAND_WORD, BrandCell, PageRef, SearchText, TrackedMark, brandRow, dateTime } from "./ui";

/** The details panel of a keyword's page: the search, engine, page or keyword that's selected. */

interface Props {
  picked: RunPick;
  view: KeywordData;
  model: RunModel;
  coverage: CoverageState;
  property: string;
  onPick: (pick: RunPick) => void;
  onClose?: () => void;
}

/** How much of an answer the panel shows. All of it is on the page. */
const CLIP = 500;

export function KeywordDetails(props: Props) {
  const { picked, view, model, coverage, onPick, onClose } = props;
  const links = (
    <>
      <Link href={`/geo/query-fan-out/grounding/compare?${new URLSearchParams({ keyword: view.keyword })}`} className="rn-btn w-full">
        <Scale aria-hidden /> Compare with cited pages
      </Link>
      <Link href="/geo/query-fan-out/opportunities" className="rn-btn w-full">
        <Lightbulb aria-hidden /> Find what to cover next
      </Link>
    </>
  );

  if (picked.kind === "search") return <SearchDetails {...props} searchKey={picked.key} links={links} />;

  if (picked.kind === "engine") {
    const answer = view.run?.answers.find((a) => a.engine === picked.engine);
    if (answer) return <EngineDetails answer={answer} links={links} onClose={onClose} />;
  }

  if (picked.kind === "page") {
    const page = model.pages.find((p) => p.id === picked.id);
    if (page) {
      const own = page.id !== GAP && page.id !== UNCHECKED;
      return (
        <>
          <InspectorHead kind={own ? "Your page" : page.id === GAP ? "Gap" : "Coverage"} site={own ? page.id : undefined} onClose={onClose}>
            {pageName(page.id, coverage.loading)}
          </InspectorHead>
          <InspectorSection title="Result">
            <Facts rows={[["Searches", fmt(page.searches.length)]]} />
          </InspectorSection>
          <InspectorSection title="Actions">
            {own && <OpenPage url={page.id} />}
            {links}
          </InspectorSection>
          <InspectorSection title={own ? "Searches it matches" : page.id === GAP ? "Searches to write for" : "Its searches"}>
            <ul className="flex flex-col gap-1.5">
              {page.searches.map((s) => (
                <li key={s.key}>
                  <button type="button" onClick={() => onPick({ kind: "search", key: s.key })} className={`flex w-full flex-col items-start gap-1 rounded-md bg-raise px-2.5 py-2 ${pickCls}`}>
                    <SearchText>{s.text}</SearchText>
                    <SearchCoverage search={s} checking={coverage.loading} />
                  </button>
                </li>
              ))}
            </ul>
          </InspectorSection>
        </>
      );
    }
  }

  return (
    <>
      <InspectorHead kind="Keyword" onClose={onClose}>
        <SearchText>{view.keyword}</SearchText>
      </InspectorHead>
      <InspectorSection title="Result">
        <Facts
          rows={[
            ["Searches in this run", view.run ? fmt(model.listed) : ""],
            ["Saved lookups", fmt(view.runs.length)],
            ["Seen in your checks", fmt(view.seen.length)],
            ["Run", view.run ? dateTime(view.run.at) : ""],
            ["Cost", view.run && view.run.cost > 0 ? usd(view.run.cost) : ""],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Actions">{links}</InspectorSection>
    </>
  );
}

function OpenPage({ url }: { url: string }) {
  return (
    <a href={hrefOf(url) ?? undefined} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
      <ExternalLink aria-hidden /> Open your page
    </a>
  );
}

function SearchDetails({ searchKey, view, model, coverage, property, links, onClose }: Props & { searchKey: string; links: ReactNode }) {
  const inRun = model.searches.find((s) => s.key === searchKey);
  const seen = view.seen.filter((s) => s.key === searchKey);
  const query = inRun?.text ?? seen[0]?.query ?? searchKey;
  const c = coverage.rows.get(searchKey) ?? null;
  const tools = useSearchTools({ query, rowKey: searchKey, view, property, page: c?.url ?? null });
  const engines: FanoutEngine[] = inRun?.engines ?? [...new Set(seen.map((s) => s.engine))];
  const since = inRun ? sinceLastRun(view.changes, searchKey, engines) : [];
  return (
    <>
      <InspectorHead kind={engines.length > 0 && engines.every((e) => e === "google_predicted") ? "Predicted search" : "Search"} onClose={onClose}>
        <SearchText>{query}</SearchText>
      </InspectorHead>
      <InspectorSection title="Result">
        <Facts
          rows={[
            ["Coverage", <SearchCoverage key="coverage" search={{ coverage: c }} checking={coverage.loading} />],
            ["Since the previous run", since.length > 1 ? since.map((x) => `${shortEngine(x.engine)}: ${x.word}`).join(", ") : (since[0]?.word ?? "")],
            ["Tracked", <TrackedMark key="tracked" tracked={tools.tracked} />],
          ]}
        />
        <ul className="flex flex-col gap-2">
          {engines.map((engine) => {
            const answer = inRun ? view.run?.answers.find((a) => a.engine === engine) : undefined;
            const check = seen.find((s) => s.engine === engine);
            const brand = answer ? brandOfAnswer(answer) : check?.brand;
            return (
              <li key={engine} className="flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2">
                <span className="text-[11px] text-ink2">{engine === "google_predicted" ? "Predicted for" : "Searched by"}</span>
                <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span className="inline-flex items-center gap-1.5">
                    <BrandIcon name={ENGINE_ICON[engine]} size={14} showTitle={false} />
                    {engine === "google_predicted" ? "Google" : ENGINE_LABEL[engine]}
                  </span>
                  {brand && engine !== "google_predicted" && <BrandCell row={brandRow(brand)} label={BRAND_WORD[brand]} />}
                </span>
              </li>
            );
          })}
        </ul>
        {c?.url && (
          <div className="flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2">
            <span className="text-[11px] text-ink2">{c.level === "none" ? "Your closest page" : "Your page"}</span>
            <PageRef url={c.url} />
            {c.heading && <span className="text-[11px] text-ink2 [overflow-wrap:anywhere]">{c.heading}</span>}
          </div>
        )}
      </InspectorSection>
      <InspectorSection title="Actions">
        <button type="button" onClick={tools.write} className="rn-btn rn-btn-pri w-full">
          <PenLine aria-hidden /> Write
        </button>
        {!tools.tracked && (
          <button type="button" disabled={tools.busy} onClick={tools.track} className="rn-btn w-full" title="Add it to AI Visibility's keywords, so a run checks your brand for it. Free: nothing is checked now.">
            <ListPlus aria-hidden /> Check in AI Visibility
          </button>
        )}
        {tools.error && (
          <p role="alert" className="font-medium text-danger">
            {tools.error}
          </p>
        )}
        {c?.url && <OpenPage url={c.url} />}
        {links}
      </InspectorSection>
      {c?.passage && (
        <InspectorSection title="Your closest passage">
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{c.passage}</p>
        </InspectorSection>
      )}
    </>
  );
}

function EngineDetails({ answer: a, links, onClose }: { answer: FanoutAnswer; links: ReactNode; onClose?: () => void }) {
  const brand = brandOfAnswer(a);
  const text = useMemo(() => answerPlain(a.text), [a.text]);
  const cited = new Set(a.citations.map((c) => c.url));
  const citations = [...new Map(a.citations.map((c) => [c.url, c])).values()];
  const readOnly = a.pool.filter((p) => !cited.has(p.url));
  return (
    <>
      <InspectorHead kind="Engine" onClose={onClose}>
        <span className="inline-flex items-center gap-1.5">
          <BrandIcon name={ENGINE_ICON[a.engine]} size={16} showTitle={false} />
          {ENGINE_LABEL[a.engine]}
        </span>
      </InspectorHead>
      <InspectorSection title="Result">
        <Facts
          rows={[
            ["Searches", a.fanOut.length ? `${fmt(a.fanOut.length)} ${a.predicted ? "predicted" : "real"}` : a.engine === "perplexity" ? "Not reported" : "None listed"],
            ["Your brand", <BrandCell key="brand" row={brandRow(brand)} label={brand === "cited" && a.brand.position ? `Cited, #${a.brand.position}` : BRAND_WORD[brand]} />],
            ["Model", a.model ?? ""],
            ["Cost", a.cost > 0 ? usd(a.cost) : ""],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Actions">{links}</InspectorSection>
      {!a.predicted && text && (
        <InspectorSection title="What it answered">
          <p className="leading-[18px] whitespace-pre-wrap text-ink2 [overflow-wrap:anywhere]">
            <SearchText>{text.length > CLIP ? `${text.slice(0, CLIP).trimEnd()}…` : text}</SearchText>
          </p>
          {text.length > CLIP && <p className="text-[11px] text-ink2">Open “The answer” on the page for all of it.</p>}
        </InspectorSection>
      )}
      {citations.length > 0 && (
        <InspectorSection title="Pages it cited">
          <ul className="flex flex-col gap-2">
            {citations.map((c) => (
              <li key={c.url} className="min-w-0">
                <PageRef url={c.url} domain={c.domain} />
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
      {readOnly.length > 0 && (
        <InspectorSection title="Read, but not cited">
          <ul className="flex flex-col gap-2">
            {readOnly.map((p) => (
              <li key={p.url} className="min-w-0">
                <PageRef url={p.url} domain={p.domain} />
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
    </>
  );
}
