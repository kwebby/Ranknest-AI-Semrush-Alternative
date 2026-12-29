"use client";

import Link from "next/link";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Figure, Figures } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { SiteText } from "@/components/v2/SiteIcon";
import { formatNumber } from "@/lib/gsc/core";
import { detectBrand } from "@/lib/brand-icons";
import type { AiVisibilityMention, AiVisibilitySummary } from "@/lib/audit/types";
import { StatusMark } from "@/components/v2/StatusMark";
import { usd } from "@/lib/dataforseo/prices";
import { pathOf } from "./pageMap";
import { PlatformsLine } from "./AiPlanParts";
import { AiPagePromptsSection, AiPagesSection, AiReadNotCitedSection, AiSectionsSection, AiSummaryTiles, ScopeNote } from "./AiScopeSections";
import { planAiScopes, unknownCostText } from "@/lib/audit/mentions/plan";
import { TABLE, EmptySection, OpenLink, PageIcon, PickButton, PickRow, TablePanel, pluralOf, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The AI Visibility section: where AI answer engines already cite this domain. Needs DataForSEO
 * credentials — without them the section explains how to enable it.
 *
 * Since 2026-12 it shows the scopes the user picked and approved on Site Audits (lib/audit/mentions):
 * the summary tiles with the spend, the pages AI answers cite (chart and table), a score per folder,
 * the pages ChatGPT read but didn't cite, and the prompts behind the most-cited pages. The prompt list
 * it always had comes last. Reports saved before the scopes existed show only that list.
 */

const SORT: SortColumns<AiVisibilityMention> = {
  query: (m) => m.query,
  platform: (m) => m.platform,
  // Lower is better, so the first click lists the top citations first.
  position: { value: (m) => m.position, first: "asc" },
  volume: (m) => m.volume,
  url: (m) => (m.url ? pathOf(m.url) : null),
};

const logoOf = (platform: string): string | null => (/google|ai overview|ai mode/i.test(platform) ? "google" : detectBrand(platform));

const mentionKey = (m: AiVisibilityMention): string => `${m.query}|${m.platform}|${m.position ?? ""}|${m.url}`;

/** The user's own citations: queries and their pages, no answer text — so not thirdParty. */
const mentionItem = (mention: AiVisibilityMention): RowActionItem => ({
  source: "Site audit (AI visibility)",
  title: mention.query,
  fields: [
    ["Platform", mention.platform],
    ["Position", mention.position == null ? null : `#${mention.position}`],
    ["AI search volume", mention.volume],
    ["Cited page", mention.url],
  ],
  url: mention.url,
});

export function AiVisibilityTab() {
  const { report } = useReport();
  const ai = report.aiVisibility;

  if (!ai.available) {
    if (ai.reason === "off")
      return (
        <EmptySection title="AI Visibility was off for this audit">
          Turn on AI Visibility under Audit settings → Data sources on Site Audits, pick what to check and see its price, then run the audit again.
        </EmptySection>
      );
    if (ai.reason === "held")
      return (
        <EmptySection title="AI Visibility didn't run">
          This audit ran with nobody there to approve its price (a schedule), and paid checks only run when you ask. Run it from Site Audits to see where AI answers cite this site.
        </EmptySection>
      );
    return (
      <EmptySection
        title="AI Visibility is not set up"
        action={
          <Link href="/settings/keys" className="rn-btn rn-btn-pri">
            Open API keys &amp; models
          </Link>
        }
      >
        AI Visibility tracks where your domain is cited by Google AI Overviews and ChatGPT. Configure DataForSEO in Settings → API keys &amp; models and re-run the audit.
      </EmptySection>
    );
  }

  const scopes = ai.scopes;
  return (
    <>
      {scopes && <ScopesHead scopes={scopes} />}
      {scopes && <AiSummaryTiles result={scopes} />}
      {scopes && <AiPagesSection result={scopes} />}
      {scopes && <AiSectionsSection result={scopes} />}
      {scopes && <AiReadNotCitedSection result={scopes} />}
      {scopes && <AiPagePromptsSection result={scopes} />}
      <PromptList />
    </>
  );
}

/** The run's market, its platforms and what it spent of what was approved. */
function ScopesHead({ scopes }: { scopes: NonNullable<AiVisibilitySummary["scopes"]> }) {
  const plan = planAiScopes({ locationName: scopes.market.locationName, languageCode: scopes.market.languageCode });
  return (
    <section aria-label="AI Visibility run" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs">
      <PlatformsLine plan={plan} />
      <span className="text-ink2">
        {scopes.approved ? (
          <>
            Spent <b className="font-semibold text-ink tabular-nums">{usd(scopes.spent)}</b> of {usd(scopes.approved)} approved, as DataForSEO reported it
            {scopes.unknownCalls ? `, plus ${scopes.unknownCalls === 1 ? "1 call" : `${scopes.unknownCalls} calls`} with ${unknownCostText(scopes.unknownCost ?? 0)}` : ""}
          </>
        ) : scopes.spent ? (
          <>
            Spent <b className="font-semibold text-ink tabular-nums">{usd(scopes.spent)}</b> on the prompt list
          </>
        ) : (
          "Nothing was spent on AI Visibility"
        )}
      </span>
    </section>
  );
}

/** The prompts that cite the site: the list this tab always had. */
function PromptList() {
  const { report } = useReport();
  const ai = report.aiVisibility;
  const sort = useTableSort(ai.mentions, SORT);
  const run = ai.scopes?.scopes.promptList;
  const title = "Queries where AI engines cite you";

  if (run && (run.state === "off" || run.state === "skipped"))
    return (
      <section aria-label={title} className="rounded-lg border border-line bg-panel px-4 py-3 text-xs">
        <h2 className="mb-1 font-semibold text-ink">{title}</h2>
        <ScopeNote id="promptList" run={run} />
      </section>
    );

  if (ai.error && ai.mentions.length === 0)
    return (
      <section aria-label={title} role="status" className="rounded-lg border border-line bg-panel px-4 py-3 text-xs">
        <h2 className="mb-1 font-semibold text-ink">{title}</h2>
        <StatusMark tone="bad" wrap>
          Failed: {ai.error} Nothing else in this audit was affected.
        </StatusMark>
      </section>
    );

  if (ai.mentions.length === 0)
    return (
      <EmptySection title="No AI citations found yet">
        {!ai.scopes || !ai.scopes.market.chatGpt
          ? "No AI citations found yet for this domain in Google AI Overviews. As your content earns authority, cited queries will appear here."
          : "No AI citations found yet for this domain in Google AI Overviews or ChatGPT. As your content earns authority, cited queries will appear here."}
      </EmptySection>
    );

  const positions = ai.mentions.map((m) => m.position).filter((p): p is number => p != null);

  return (
    <>
      {/* The scopes' tiles say the same and more; a report without them keeps these. */}
      {!ai.scopes && (
        <Figures label="AI visibility">
          <Figure label="AI citations" hint="answers citing this domain">
            {formatNumber(ai.total)}
          </Figure>
          <Figure label="AI search volume reached" hint="monthly searches across cited queries">
            {formatNumber(ai.totalVolume)}
          </Figure>
          <Figure label="Avg citation position" hint="lower is better">
            {positions.length ? "#" + (positions.reduce((a, b) => a + b, 0) / positions.length).toFixed(1) : "—"}
          </Figure>
        </Figures>
      )}

      <TablePanel
        title={title}
        note={`${pluralOf(ai.mentions.length, "query", "queries")}${ai.total > ai.mentions.length ? ` of ${ai.total.toLocaleString("en-US")} in the database` : ""}${positions.length ? ` · average place in the sources #${(positions.reduce((a, b) => a + b, 0) / positions.length).toFixed(1)}` : ""}`}
        actions={
          <ExportMenu
            name="audit-ai-visibility"
            getData={() => ({
              headers: ["Query", "Platform", "Position", "AI search volume", "Cited URL"],
              rows: ai.mentions.map((m) => [m.query, m.platform, m.position ?? "", m.volume, m.url]),
            })}
          />
        }
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="query" className="min-w-44">Query</SortableTh>
              <SortableTh sort={sort} col="platform">Platform</SortableTh>
              <SortableTh sort={sort} col="position" align="right" className="text-right">Position</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">AI volume</SortableTh>
              <SortableTh sort={sort} col="url" className="w-2/5 min-w-44">Cited page</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((mention, i) => {
              const key = mentionKey(mention);
              const logo = logoOf(mention.platform);
              return (
                <PickRow key={`${key} ${i}`} id={`row:ai:${key}`}>
                  <td>
                    <PickButton id={`row:ai:${key}`} make={() => rowPick("ai", key, mentionItem(mention))}>
                      <SiteText untrusted>{mention.query}</SiteText>
                    </PickButton>
                  </td>
                  <td>
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      {logo && <BrandIcon name={logo} size={18} showTitle={false} />}
                      {mention.platform}
                    </span>
                  </td>
                  <td className="text-right">{mention.position == null ? <span className="text-ink3">—</span> : `#${mention.position}`}</td>
                  <td className="text-right text-ink2">{formatNumber(mention.volume)}</td>
                  <td className="max-w-0">
                    {mention.url ? (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <PageIcon url={mention.url} />
                        <span className="truncate text-ink2" title={mention.url}>
                          {pathOf(mention.url)}
                        </span>
                        <OpenLink url={mention.url} />
                      </span>
                    ) : (
                      <span className="text-ink3">—</span>
                    )}
                  </td>
                  <RowActionsCell item={() => mentionItem(mention)} />
                </PickRow>
              );
            })}
          </tbody>
        </table>
      </TablePanel>
    </>
  );
}
