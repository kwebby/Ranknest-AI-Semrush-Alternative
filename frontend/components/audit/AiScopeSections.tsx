"use client";

import { useMemo, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { compactNumber as compactK } from "@/components/charts/Viz";
import { Figure, Figures, Key, Panel } from "@/components/reports/kit";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { usd } from "@/lib/dataforseo/prices";
import { AI_SCOPE_LABEL, unknownCostText } from "@/lib/audit/mentions/plan";
import type { AiPageRow, AiPagePrompts, AiPlatformCount, AiScopeId, AiScopeRun, AiScopesResult, AiSectionRow } from "@/lib/audit/types";
import { PlatformLabel, platformName } from "./AiPlanParts";
import { pathOf } from "./pageMap";
import { MoreRows, OpenLink, PageIcon, PickRow, TABLE, TablePanel, URL_TH, UrlCell, pluralOf, rowPick } from "./reportParts";

/**
 * The AI Visibility tab's scope sections: the summary tiles, the pages AI answers cite (chart and table
 * together), the score per folder, the pages ChatGPT read but didn't cite, and the prompts behind the
 * most-cited pages. Each section says how its scope went: not run (and why), failed, partly failed, or
 * ran with nothing to show.
 *
 * Questions and answers come from AI answers DataForSEO stored, so every site named in them is shown
 * through SiteText with `untrusted`: the app uses icons it already has and contacts no site an AI named.
 */

const n = (v: number) => v.toLocaleString("en-US");
/** 1,284,000 → "1.28M"; below a million as the app writes it ("128k"). */
const compactNumber = (v: number): string => (v >= 1e6 ? `${Number((v / 1e6).toPrecision(3))}M` : compactK(v));
const PLATFORM_ORDER = ["google", "chat_gpt"];
const PLATFORM_COLOR: Record<string, string> = { google: "var(--s1)", chat_gpt: "var(--s2)" };
const colorOf = (key: string) => PLATFORM_COLOR[key] ?? "var(--ref)";
const countOf = (platforms: AiPlatformCount[], key: string) => platforms.find((p) => p.platform === key)?.mentions ?? 0;

/* ───────────────────────────── how a scope went ───────────────────────────── */

/** A line saying how a scope went, when there's something to say. `off` names where to switch it on. */
/** "1 call", "3 calls". */
const callsWord = (n: number) => (n === 1 ? "1 call" : `${n} calls`);

export function ScopeNote({ id, run, hideNote = false }: { id: AiScopeId; run: AiScopeRun | undefined; hideNote?: boolean }) {
  // Calls that ended with no cost are never shown as $0.
  const unknown = run?.unknownCalls ? ` ${callsWord(run.unknownCalls)} ended without a cost: ${unknownCostText(run.unknownCost ?? 0)}.` : "";
  if (!run || run.state === "ran") {
    const note = hideNote ? "" : (run?.note ?? "");
    if (!note && !unknown) return null;
    return <p className="text-[11px] leading-4 text-ink2">{`${note}${unknown}`.trim()}</p>;
  }
  if (run.state === "off") {
    return (
      <StatusMark tone="off" wrap>
        Not run: {AI_SCOPE_LABEL[id]} was off for this audit. Turn it on under Audit settings → AI Visibility on Site Audits.
      </StatusMark>
    );
  }
  if (run.state === "skipped") return <StatusMark tone="off" wrap>{run.note || "Not run."}</StatusMark>;
  return (
    <StatusMark tone={run.state === "failed" ? "bad" : "mid"} wrap>
      {run.state === "failed" ? "Failed" : "Partly failed"}: {run.error ?? "DataForSEO didn't answer."}
      {run.state === "partial" ? " What did come back is below." : ""}
      {unknown}
    </StatusMark>
  );
}

/** A section whose scope has nothing to show: how it went, in a small panel. */
function ScopePanel({ title, id, run, empty }: { title: string; id: AiScopeId; run: AiScopeRun | undefined; empty: string }) {
  return (
    <Panel title={title}>
      <div className="px-4 py-3 text-xs leading-[18px] text-ink2">{run && run.state !== "ran" ? <ScopeNote id={id} run={run} /> : <p>{empty}</p>}</div>
    </Panel>
  );
}

/** Platform logos with their counts, for a table cell. */
function PlatformCounts({ platforms }: { platforms: AiPlatformCount[] }) {
  const shown = [...platforms].sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform)).filter((p) => p.mentions > 0);
  if (!shown.length) return <span className="text-ink3">—</span>;
  return (
    <span className="flex items-center gap-x-2.5 whitespace-nowrap">
      {shown.map((p) => (
        <span key={p.platform} title={`${platformName(p.platform)}: ${n(p.mentions)}`}>
          <PlatformLabel platform={p.platform}>
            <span className="tabular-nums">{n(p.mentions)}</span>
            <span className="sr-only"> {platformName(p.platform)}</span>
          </PlatformLabel>
        </span>
      ))}
    </span>
  );
}

/* ───────────────────────────── summary ───────────────────────────── */

export function AiSummaryTiles({ result }: { result: AiScopesResult }) {
  const s = result.summary;
  const run = result.scopes.summary;
  const tiles: ReactNode[] = [];
  if (s) {
    tiles.push(
      <Figure key="m" label="Cited mentions" hint="AI answers citing this site">
        {n(s.mentions)}
      </Figure>,
      <Figure key="v" label="AI search volume" hint="monthly, across those answers' questions">
        {compactNumber(s.volume)}
      </Figure>,
    );
    for (const key of PLATFORM_ORDER) {
      const p = s.platforms.find((x) => x.platform === key);
      if (!p && !(key === "chat_gpt" && result.market.chatGpt)) continue;
      tiles.push(
        <Figure key={key} label={<PlatformLabel platform={key} size={16} />} hint={p ? `${compactNumber(p.volume)} AI search volume` : "no citations"}>
          {n(p?.mentions ?? 0)}
        </Figure>,
      );
    }
    if (s.read) {
      tiles.push(
        <Figure key="r" label="Read by ChatGPT" hint="answers where ChatGPT read the site">
          {n(s.read.mentions)}
        </Figure>,
      );
    }
  }
  tiles.push(
    <Figure
      key="spend"
      label="Spend"
      hint={`${result.approved ? `of ${usd(result.approved)} approved` : "nothing was approved"}${result.unknownCalls ? `; plus ${callsWord(result.unknownCalls)} with ${unknownCostText(result.unknownCost ?? 0)}` : ""}`}
    >
      {usd(result.spent)}
    </Figure>,
  );
  return (
    <>
      <Figures label="AI visibility summary">{tiles}</Figures>
      {(!s || (run && run.state !== "ran")) && (
        <div className="text-xs leading-[18px] text-ink2">
          <ScopeNote id="summary" run={run} />
        </div>
      )}
    </>
  );
}

/* ───────────────────────────── pages AI cites ───────────────────────────── */

const PAGE_SORT: SortColumns<AiPageRow> = {
  url: (r) => pathOf(r.url),
  mentions: (r) => r.mentions,
  volume: (r) => r.volume,
  google: (r) => countOf(r.platforms, "google"),
  chatgpt: (r) => countOf(r.platforms, "chat_gpt"),
  read: (r) => r.read,
};

const pageItem = (row: AiPageRow): RowActionItem => ({
  source: "Site audit (pages AI cites)",
  title: row.url,
  fields: [
    ["Cited mentions", row.mentions],
    ["AI search volume", row.volume],
    ["AI Overviews", countOf(row.platforms, "google")],
    ["ChatGPT", countOf(row.platforms, "chat_gpt")],
    ["Read by ChatGPT", row.read],
    ["Read but not cited", row.readNotCited ? "yes" : null],
  ],
  url: row.url,
});

const MAX_ROWS = 300;
const CHART_ROWS = 10;

/** The most-cited pages as bars, split by platform. One measure (mentions), one scale. */
function PagesChart({ rows }: { rows: AiPageRow[] }) {
  const top = rows.filter((r) => r.mentions > 0).slice(0, CHART_ROWS);
  const peak = Math.max(1, ...top.map((r) => r.mentions));
  const platforms = PLATFORM_ORDER.filter((key) => top.some((r) => countOf(r.platforms, key) > 0));
  if (!top.length) return null;
  return (
    <figure aria-label={`The ${top.length} most-cited pages, by AI answers citing each. The table below has every number.`} className="flex flex-col gap-2 px-4 py-3">
      {platforms.length > 1 && (
        <figcaption className="flex flex-wrap gap-3">
          {platforms.map((key) => (
            <Key key={key} color={colorOf(key)} shape="square">
              {platformName(key)}
            </Key>
          ))}
        </figcaption>
      )}
      <ul className="flex flex-col gap-1.5">
        {top.map((r) => {
          const parts = platforms.map((key) => ({ key, value: countOf(r.platforms, key) }));
          const other = Math.max(0, r.mentions - parts.reduce((s, p) => s + p.value, 0));
          const tip = `${pathOf(r.url)}: ${n(r.mentions)} cited mentions${parts.map((p) => `, ${platformName(p.key)} ${n(p.value)}`).join("")}`;
          return (
            <li key={r.url} title={tip} className="grid grid-cols-[minmax(0,14rem)_1fr_auto] items-center gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-1.5">
                <PageIcon url={r.url} size={14} />
                <span className="truncate text-ink2">{pathOf(r.url)}</span>
              </span>
              <span aria-hidden className="flex h-2.5 overflow-hidden rounded-sm bg-raise">
                {parts.map((p) => (p.value ? <span key={p.key} style={{ width: `${(p.value / peak) * 100}%`, backgroundColor: colorOf(p.key) }} /> : null))}
                {other > 0 && <span style={{ width: `${(other / peak) * 100}%`, backgroundColor: "var(--ref)" }} />}
              </span>
              <span className="font-medium text-ink tabular-nums">{n(r.mentions)}</span>
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

export function AiPagesSection({ result }: { result: AiScopesResult }) {
  const sort = useTableSort(result.pages, PAGE_SORT);
  const full = result.scopes.fullSite;
  const exact = result.scopes.exactPages;
  const ranAny = [full, exact].some((r) => r && (r.state === "ran" || r.state === "partial"));
  const read = result.pages.some((p) => p.read !== null);
  if (!result.pages.length) {
    if (!ranAny) {
      const run = [full, exact].find((r) => r && r.state !== "off") ?? full ?? exact;
      return <ScopePanel title="Pages AI cites" id={run === exact ? "exactPages" : "fullSite"} run={run} empty="No page of this site is cited in these AI answers yet." />;
    }
    // One ran and found nothing: say so, and why the other didn't run.
    return (
      <Panel title="Pages AI cites">
        <div className="flex flex-col gap-1.5 px-4 py-3 text-xs leading-[18px] text-ink2">
          <p>No page of this site is cited in these AI answers yet.</p>
          {full && full.state !== "ran" && full.state !== "off" && <ScopeNote id="fullSite" run={full} />}
          {exact && exact.state !== "ran" && exact.state !== "off" && <ScopeNote id="exactPages" run={exact} />}
        </div>
      </Panel>
    );
  }
  const cited = result.pages.filter((p) => p.mentions > 0).length;
  return (
    <>
      <Panel title="Pages AI cites" count={cited} subtitle="Full site and Indexed pages together, one row per page">
        <PagesChart rows={result.pages} />
        {[full, exact].some((r) => r && r.state !== "off" && (r.state !== "ran" || r.note)) && (
          <div className="flex flex-col gap-1 border-t border-line px-4 py-2.5 text-xs leading-[18px] text-ink2">
            {full && full.state !== "off" && <ScopeNote id="fullSite" run={full} />}
            {exact && exact.state !== "off" && <ScopeNote id="exactPages" run={exact} />}
          </div>
        )}
      </Panel>
      <TablePanel
        title="Pages AI cites: every page"
        note={pluralOf(result.pages.length, "page", "pages")}
        actions={
          <ExportMenu
            name="audit-ai-pages"
            getData={() => ({
              headers: ["URL", "Cited mentions", "AI search volume", "AI Overviews", "ChatGPT", "Read by ChatGPT", "Read but not cited"],
              rows: result.pages.map((p) => [p.url, p.mentions, p.volume, countOf(p.platforms, "google"), countOf(p.platforms, "chat_gpt"), p.read ?? "", p.readNotCited ? "yes" : "no"]),
            })}
          />
        }
        footer={<MoreRows shown={MAX_ROWS} total={result.pages.length} />}
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="url" className={URL_TH}>Page</SortableTh>
              <SortableTh sort={sort} col="mentions" align="right" className="text-right">Cited</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">AI volume</SortableTh>
              <th scope="col">Platforms</th>
              {read && <SortableTh sort={sort} col="read" align="right" className="text-right">Read by ChatGPT</SortableTh>}
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, MAX_ROWS).map((row) => {
              const pick = () => rowPick("aipage", row.url, pageItem(row));
              return (
                <PickRow key={row.url} id={`row:aipage:${row.url}`}>
                  <UrlCell url={row.url} pick={pick} sub={row.readNotCited ? "ChatGPT read it and didn't cite it" : undefined} />
                  <td className="text-right font-medium">{n(row.mentions)}</td>
                  <td className="text-right text-ink2">{compactNumber(row.volume)}</td>
                  <td>
                    <PlatformCounts platforms={row.platforms} />
                  </td>
                  {read && (
                    <td className="text-right">
                      {row.read === null ? (
                        <span className="text-ink3">—</span>
                      ) : row.readNotCited ? (
                        <StatusMark tone="mid" className="justify-end">
                          {n(row.read)}, not cited
                        </StatusMark>
                      ) : (
                        <span className="text-ink2">{n(row.read)}</span>
                      )}
                    </td>
                  )}
                  <RowActionsCell item={() => pageItem(row)} />
                </PickRow>
              );
            })}
          </tbody>
        </table>
      </TablePanel>
    </>
  );
}

/* ───────────────────────────── sections ───────────────────────────── */

const SECTION_SORT: SortColumns<AiSectionRow> = {
  path: (r) => r.path,
  pages: (r) => r.pages,
  mentions: (r) => r.mentions,
  volume: (r) => r.volume,
  perPage: (r) => (r.pages ? r.mentions / r.pages : null),
  read: (r) => r.read,
};

export function AiSectionsSection({ result }: { result: AiScopesResult }) {
  const run = result.scopes.sections;
  const sort = useTableSort(result.sections, SECTION_SORT);
  const peak = useMemo(() => Math.max(1, ...result.sections.map((s) => s.mentions)), [result.sections]);
  if (!result.sections.length) {
    if (!run || run.state === "off") return null;
    return <ScopePanel title="Sections" id="sections" run={run} empty="None of the folders checked is cited in these AI answers yet." />;
  }
  const read = result.sections.some((s) => s.read !== null);
  return (
    <>
      <Panel title="Sections" count={result.sections.length} subtitle="Cited mentions per folder, every page below it counted">
        <figure aria-label="Cited mentions per folder. The table below has every number." className="px-4 py-3">
          <ul className="flex flex-col gap-2">
            {result.sections.map((s) => (
              <li key={s.path} title={`${s.path}: ${n(s.mentions)} cited mentions, ${n(s.pages)} pages crawled`} className="flex flex-col gap-1 text-xs">
                <span className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <PageIcon url={s.url} size={14} />
                    <span className="truncate font-mono text-ink">{s.path}</span>
                  </span>
                  <span className="shrink-0 font-semibold text-ink tabular-nums">{n(s.mentions)}</span>
                </span>
                <span aria-hidden className="block h-1.5 overflow-hidden rounded-sm bg-raise">
                  <span className="block h-full rounded-sm" style={{ width: `${Math.max(1, (s.mentions / peak) * 100)}%`, backgroundColor: "var(--s1)" }} />
                </span>
              </li>
            ))}
          </ul>
        </figure>
        {run && run.state !== "ran" && (
          <div className="border-t border-line px-4 py-2.5 text-xs">
            <ScopeNote id="sections" run={run} />
          </div>
        )}
      </Panel>
      <TablePanel
        title="Sections: every folder"
        note={pluralOf(result.sections.length, "folder", "folders")}
        actions={
          <ExportMenu
            name="audit-ai-sections"
            getData={() => ({
              headers: ["Folder", "URL", "Pages crawled", "Cited mentions", "AI search volume", "AI Overviews", "ChatGPT", "Read by ChatGPT"],
              rows: result.sections.map((s) => [s.path, s.url, s.pages, s.mentions, s.volume, countOf(s.platforms, "google"), countOf(s.platforms, "chat_gpt"), s.read ?? ""]),
            })}
          />
        }
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="path" className={URL_TH}>Folder</SortableTh>
              <SortableTh sort={sort} col="pages" align="right" className="text-right">Pages</SortableTh>
              <SortableTh sort={sort} col="mentions" align="right" className="text-right">Cited</SortableTh>
              <SortableTh sort={sort} col="perPage" align="right" className="text-right">Per page</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">AI volume</SortableTh>
              <th scope="col">Platforms</th>
              {read && <SortableTh sort={sort} col="read" align="right" className="text-right">Read by ChatGPT</SortableTh>}
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((s) => (
              <tr key={s.path}>
                <td className="max-w-0">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <PageIcon url={s.url} />
                    <span className="truncate font-mono text-ink" title={s.url}>
                      {s.path}
                    </span>
                    <OpenLink url={s.url} />
                  </span>
                </td>
                <td className="text-right text-ink2">{s.pages ? n(s.pages) : <span className="text-ink3">—</span>}</td>
                <td className="text-right font-medium">{n(s.mentions)}</td>
                <td className="text-right text-ink2">{s.pages ? (s.mentions / s.pages).toFixed(1) : <span className="text-ink3">—</span>}</td>
                <td className="text-right text-ink2">{compactNumber(s.volume)}</td>
                <td>
                  <PlatformCounts platforms={s.platforms} />
                </td>
                {read && <td className="text-right text-ink2">{s.read === null ? "—" : n(s.read)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </TablePanel>
    </>
  );
}

/* ───────────────────────────── read but not cited ───────────────────────────── */

export function AiReadNotCitedSection({ result }: { result: AiScopesResult }) {
  const list = result.readNotCited;
  if (list === null) return null;
  if (!list.length) {
    return (
      <Panel title="Read but not cited">
        <p className="px-4 py-3 text-xs leading-[18px] text-ink2">Every page ChatGPT read while answering, it also cited. Nothing to win back here.</p>
      </Panel>
    );
  }
  return (
    <TablePanel title="Read but not cited" note={`${pluralOf(list.length, "page", "pages")} ChatGPT read while answering, then cited other pages instead: the easiest wins`}>
      <table className={TABLE}>
        <thead>
          <tr>
            <th scope="col" className={URL_TH}>Page</th>
            <th scope="col" className="text-right">Answers that read it</th>
            <th scope="col" className="text-right">AI volume</th>
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.url}>
              <td className="max-w-0">
                <span className="flex min-w-0 items-center gap-1.5">
                  <PageIcon url={r.url} />
                  <span className="truncate text-ink" title={r.url}>
                    {pathOf(r.url)}
                  </span>
                  <OpenLink url={r.url} />
                </span>
              </td>
              <td className="text-right font-medium">{n(r.read)}</td>
              <td className="text-right text-ink2">{compactNumber(r.volume)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TablePanel>
  );
}

/* ───────────────────────────── prompts behind pages ───────────────────────────── */

function PagePrompts({ page }: { page: AiPagePrompts }) {
  return (
    <section aria-label={`Prompts behind ${pathOf(page.url)}`} className="border-t border-line first:border-t-0">
      <h3 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 pt-3 pb-1.5 text-xs">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold text-ink">
          <PageIcon url={page.url} />
          <span className="truncate" title={page.url}>
            {pathOf(page.url)}
          </span>
          <OpenLink url={page.url} />
        </span>
        <span className="font-normal text-ink2">{page.total > page.prompts.length ? `${n(page.prompts.length)} of ${n(page.total)} prompts` : pluralOf(page.prompts.length, "prompt", "prompts")}</span>
      </h3>
      {page.error ? (
        <p className="px-4 pb-3 text-xs">
          <StatusMark tone="bad" wrap>
            Failed: {page.error}
          </StatusMark>
        </p>
      ) : !page.prompts.length ? (
        <p className="px-4 pb-3 text-xs text-ink2">No prompts came back for this page.</p>
      ) : (
        <ul className="flex flex-col pb-2">
          {page.prompts.map((q, i) => (
            <li key={`${q.question}|${i}`} className="px-4">
              <details className="group rounded-md open:bg-raise">
                <summary className="flex cursor-pointer list-none items-start gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-raise focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc [&::-webkit-details-marker]:hidden">
                  <ChevronDown aria-hidden className="mt-0.5 size-3.5 shrink-0 -rotate-90 text-ink3 group-open:rotate-0 motion-reduce:transition-none" />
                  <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">
                    <SiteText untrusted>{q.question}</SiteText>
                  </span>
                  <span className="flex shrink-0 items-center gap-2.5 text-ink2">
                    <PlatformLabel platform={q.platform} size={16}>
                      <span className="sr-only">{platformName(q.platform)}</span>
                    </PlatformLabel>
                    <span className="tabular-nums" title="AI search volume">
                      {compactNumber(q.volume)}
                    </span>
                    {q.rank !== null && (
                      <span className="tabular-nums" title={`Your page is source ${q.rank} of ${q.sources}`}>
                        #{q.rank}
                      </span>
                    )}
                  </span>
                </summary>
                <div className="flex flex-col gap-1 px-2 pt-0.5 pb-2.5 pl-[30px] text-xs leading-[18px] text-ink2">
                  <span className="text-[11px] text-ink2">
                    {platformName(q.platform)}&apos;s answer{q.rank !== null ? `, citing your page as source ${q.rank} of ${q.sources}` : ""}. AI-written: check before you use it.
                  </span>
                  <p className="whitespace-pre-line [overflow-wrap:anywhere]">{q.answer ? <SiteText untrusted>{q.answer}</SiteText> : "No answer text was stored."}</p>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AiPagePromptsSection({ result }: { result: AiScopesResult }) {
  const run = result.scopes.pagePrompts;
  if (!result.prompts.length) {
    if (!run || run.state === "off") return null;
    return <ScopePanel title="Prompts behind pages" id="pagePrompts" run={run} empty="No prompts came back for the most-cited pages." />;
  }
  const total = result.prompts.reduce((s, p) => s + p.prompts.length, 0);
  return (
    <Panel
      title="Prompts behind pages"
      count={total}
      subtitle="The questions whose AI answers cite your most-cited pages, highest AI search volume first. Open one to read the answer."
      actions={
        <ExportMenu
          name="audit-ai-prompts"
          getData={() => ({
            headers: ["Page", "Question", "Platform", "AI search volume", "Place in sources", "Answer (start)"],
            rows: result.prompts.flatMap((p) => p.prompts.map((q) => [p.url, q.question, platformName(q.platform), q.volume, q.rank ?? "", q.answer])),
          })}
        />
      }
    >
      {run && run.state !== "ran" && (
        <div className="border-b border-line px-4 py-2.5 text-xs">
          <ScopeNote id="pagePrompts" run={run} />
        </div>
      )}
      {result.prompts.map((p) => (
        <PagePrompts key={p.url} page={p} />
      ))}
    </Panel>
  );
}
