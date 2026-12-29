"use client";

import { useMemo } from "react";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Panel } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { StatusMark } from "@/components/v2/StatusMark";
import type { AiBotKind, AuditPage } from "@/lib/audit/types";
import { pageRowItem } from "./AuditParts";
import { TABLE, URL_TH, Flag, PickButton, PickRow, ScoreRing, ScoreRows, TablePanel, UrlCell, geoWord, pluralOf, rowPick, scoreTone } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The GEO Report section: AI answer-engine readiness — the weighted score, which AI crawlers
 * robots.txt lets through, llms.txt, entity signals, and the pages an assistant would struggle with
 * most.
 */

const KIND_LABELS: Record<AiBotKind, string> = {
  search: "Search / index",
  user: "On-demand fetch",
  training: "Model training",
};

const KINDS: AiBotKind[] = ["search", "user", "training"];

/** The official logos the app has for these companies. */
const VENDOR_LOGO: Record<string, string> = {
  OpenAI: "chatgpt",
  Anthropic: "claude",
  Perplexity: "perplexity",
  Google: "google",
  Amazon: "amazon",
};

// Reorders the 20 lowest-scoring pages; which 20 they are does not change with the sort.
const SORT: SortColumns<AuditPage> = {
  url: (p) => p.url,
  jsOnly: (p) => p.contentOnlyInJs,
  schema: (p) => (p.schemaTypes.length ? p.schemaTypes.slice(0, 2).join(", ") : null),
  geo: (p) => p.geoScore,
};

export function GeoTab() {
  const { report, pickedKey, hintsOf } = useReport();
  const llms = report.llmsTxt;
  const worst = useMemo(
    () =>
      report.pages
        .filter((p) => p.statusCode >= 200 && p.statusCode < 300)
        .slice()
        .sort((a, b) => a.geoScore - b.geoScore)
        .slice(0, 20),
    [report.pages],
  );
  const sort = useTableSort(worst, SORT);

  // One item for the whole card: the bots only mean something next to each other.
  const botsItem = (): RowActionItem => ({
    source: "Site audit (GEO report)",
    title: `AI crawler access for ${report.target}`,
    fields: report.aiBots.map(
      (bot) => [`${bot.bot} (${bot.vendor}, ${KIND_LABELS[bot.kind].toLowerCase()})`, bot.allowed ? "Allowed" : bot.critical ? "Blocked (critical)" : "Blocked"] as const,
    ),
    url: report.target,
  });
  const score = (key: string) => report.geoCategories.find((c) => c.key === key)?.score ?? 0;

  return (
    <>
      <div className="grid grid-cols-[minmax(160px,1fr)_minmax(0,3fr)] gap-3 max-[1060px]:grid-cols-[minmax(140px,1fr)_minmax(0,2fr)]">
        <section aria-label="GEO Score" className="flex items-center justify-center rounded-lg border border-line bg-panel px-4 py-3.5">
          <ScoreRing value={report.geoScore} label="GEO Score" word={geoWord(report.geoScore)} tone={scoreTone(report.geoScore)} />
        </section>
        <section aria-label="Readiness by Category" className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="text-xs font-semibold text-ink">Readiness by Category</h2>
            <span className="text-[11px] text-ink2">Weighted: {report.geoScore}/100</span>
          </div>
          <ScoreRows color="var(--s3)" rows={report.geoCategories.map((cat) => ({ label: cat.label, score: cat.score, note: `${cat.weight}%` }))} />
        </section>
      </div>

      <Panel
        title={
          <PickButton id="row:geo:bots" make={() => rowPick("geo", "bots", botsItem())} className="font-semibold">
            AI Crawler Access
          </PickButton>
        }
        label="AI Crawler Access"
        subtitle="Blocking a search/fetch bot makes you invisible to that engine"
        className={pickedKey === "row:geo:bots" ? "ring-1 ring-acc" : ""}
        actions={
          <>
            <ExportMenu
              name="audit-ai-bots"
              getData={() => ({
                headers: ["Bot", "Vendor", "Type", "Access", "Critical"],
                rows: report.aiBots.map((bot) => [bot.bot, bot.vendor, bot.kind, bot.allowed ? "allowed" : "blocked", bot.critical ? "yes" : "no"]),
              })}
            />
            <RowActions alwaysVisible className="shrink-0" item={botsItem} />
          </>
        }
      >
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(230px,100%),1fr))]">
          {KINDS.map((kind) => (
            <section key={kind} aria-label={KIND_LABELS[kind]} className="flex flex-col gap-2 px-4 py-3 text-xs">
              <h3 className="font-semibold text-ink">{KIND_LABELS[kind]}</h3>
              <ul className="flex flex-col gap-2">
                {report.aiBots
                  .filter((bot) => bot.kind === kind)
                  .map((bot) => (
                    <li key={bot.bot} className="flex min-h-5 items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {/* Keeps the names in line where there's no logo. */}
                        {VENDOR_LOGO[bot.vendor] ? <BrandIcon name={VENDOR_LOGO[bot.vendor]} size={18} showTitle={false} /> : <span aria-hidden className="size-[18px] shrink-0" />}
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {bot.bot} <span className="text-[11px] text-ink3">{bot.vendor}</span>
                        </span>
                      </span>
                      <StatusMark tone={bot.allowed ? "ok" : bot.critical ? "bad" : "mid"} className="shrink-0">
                        {bot.allowed ? "Allowed" : bot.critical ? "Blocked, critical" : "Blocked"}
                      </StatusMark>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      </Panel>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-3">
        <section aria-label="llms.txt" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3.5 text-xs">
          <h2 className="font-semibold text-ink">llms.txt</h2>
          <ul className="flex flex-col gap-2">
            <CheckRow ok={llms.found} label="/llms.txt present" />
            <CheckRow ok={llms.valid} label="Valid structure (spec-compliant)" />
            <CheckRow ok={llms.fullFound} label="/llms-full.txt present" />
          </ul>
          {!llms.found && <p className="text-[11px] leading-4 text-ink2">Publish an llms.txt to give assistants a curated map of your best content.</p>}
        </section>

        <section aria-label="Entity Signals" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3.5 text-xs">
          <h2 className="font-semibold text-ink">Entity Signals</h2>
          <ul className="flex flex-col gap-2">
            <CheckRow ok={score("geo-schema") >= 50} label="Structured data depth" />
            <CheckRow ok={score("geo-eeat") >= 50} label="E-E-A-T (authors, dates, about/contact)" />
            <CheckRow ok={score("geo-entity") >= 50} label="Brand entity linked to knowledge graph" />
          </ul>
        </section>
      </div>

      <TablePanel
        title="Lowest GEO-scoring pages"
        note={pluralOf(worst.length, "page", "pages")}
        actions={
          <ExportMenu
            name="audit-geo-pages"
            getData={() => ({
              headers: ["URL", "GEO score", "JS-only", "Schema", "Words"],
              rows: report.pages.map((page) => [page.url, page.geoScore, page.contentOnlyInJs ? "yes" : "no", page.schemaTypes.join("|"), page.wordCount]),
            })}
          />
        }
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="url" className={URL_TH}>URL</SortableTh>
              <SortableTh sort={sort} col="jsOnly">JS-only</SortableTh>
              <SortableTh sort={sort} col="schema">Schema</SortableTh>
              <SortableTh sort={sort} col="geo">GEO</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((page) => (
              <PickRow key={page.url} id={`page:${page.url}`}>
                <UrlCell url={page.url} pick={() => ({ kind: "page", url: page.url })} />
                <td><Flag on={page.contentOnlyInJs} /></td>
                <td className="whitespace-nowrap text-ink2" title={page.schemaTypes.join(", ") || undefined}>
                  {page.schemaTypes.length ? page.schemaTypes.slice(0, 2).join(", ") : "None"}
                </td>
                <td>
                  <StatusMark tone={scoreTone(page.geoScore)}>{page.geoScore}</StatusMark>
                </td>
                <RowActionsCell
                  item={() => ({
                    ...pageRowItem(page, hintsOf(page)),
                    source: "Site audit (GEO report)",
                    fields: [
                      ["Content only in JS", page.contentOnlyInJs],
                      ["Schema", page.schemaTypes.join(", ") || "None"],
                      ["GEO score", page.geoScore],
                    ],
                  })}
                />
              </PickRow>
            ))}
          </tbody>
        </table>
      </TablePanel>
    </>
  );
}

function CheckRow({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="text-ink">{label}</span>
      <StatusMark tone={ok ? "ok" : "bad"} className="shrink-0">
        {ok ? "Yes" : "No"}
      </StatusMark>
    </li>
  );
}
