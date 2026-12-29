"use client";

import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Facts, InspectorActions, InspectorHead, InspectorSection } from "@/components/reports/kit";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import { buildAuditIssuePrompt } from "@/lib/llm-prompt/audit";
import type { AuditHint, AuditPage } from "@/lib/audit/types";
import { BUCKET_LABELS, formatDuration, issueRowItem, pageRowItem } from "./AuditParts";
import { pageName, pathOf, webAddress } from "./pageMap";
import { leftOutPages, unreadPages } from "@/lib/audit/outcome";
import { AddressBlock, FOCUS, PageIcon, SEVERITY, SeverityMark, categoryLabel, geoWord, gradeTone, pluralOf, scoreText, scoreTone, statusTone, vitalText } from "./reportParts";
import { useReport } from "./reportState";

/**
 * A report's details panel: the issue, page or row that was picked, or the audit itself when nothing
 * is. `onClose` is for small windows, where the panel opens under the page.
 */
export function AuditDetails({ onClose }: { onClose?: () => void }) {
  const { report, picked, pageByUrl } = useReport();
  if (picked?.kind === "issue") {
    const hint = report.hints.find((h) => h.id === picked.id);
    if (hint) return <IssueDetails hint={hint} onClose={onClose} />;
  }
  if (picked?.kind === "page") {
    const page = pageByUrl.get(picked.url);
    if (page) return <PageDetails page={page} onClose={onClose} />;
  }
  if (picked?.kind === "row") return <RowDetails item={picked.item} onClose={onClose} />;
  return <Summary onClose={onClose} />;
}

const LIST = "flex max-h-72 flex-col gap-1 overflow-y-auto";
const LIST_BUTTON = `flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-md bg-raise px-2.5 py-2 text-left hover:text-acc-ink ${FOCUS}`;
/** The panel's lists stop here. The Issues list, the exports and the LLM prompt have the rest. */
const LIST_MAX = 60;

function SiteValue() {
  const { report } = useReport();
  return (
    <span className="inline-flex items-center gap-1.5">
      <PageIcon url={report.target} size={14} />
      {report.target}
    </span>
  );
}

function IssueDetails({ hint, onClose }: { hint: AuditHint; onClose?: () => void }) {
  const { report, pick, pageByUrl, setView, inline } = useReport();
  // Every affected page, from the pages themselves: `sample` stops at 60. An old report's pages don't
  // list their issues, so there it's the sample.
  const listed = hint.siteLevel ? [] : report.pages.filter((p) => (p.issueIds ?? []).includes(hint.id)).map((p) => p.url);
  const urls = listed.length ? listed : hint.siteLevel ? [] : hint.sample;
  return (
    <>
      <InspectorHead kind={`${SEVERITY[hint.severity].label}, ${hint.group.toUpperCase()}`} onClose={onClose}>
        {hint.label}
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["Site", <SiteValue key="site" />],
            ["Severity", <SeverityMark key="severity" sev={hint.severity} />],
            ["Group", hint.group.toUpperCase()],
            ["Category", categoryLabel(report, hint.category)],
            ["Affected", hint.siteLevel ? "Whole site" : pluralOf(hint.count, "page", "pages")],
            ["Coverage", hint.siteLevel ? null : `${hint.coverage}% of pages`],
            ["Indexable", hint.siteLevel ? null : formatNumber(hint.indexable)],
            ["Non-indexable", hint.siteLevel ? null : formatNumber(hint.nonIndexable)],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Why it matters">
        <p className="leading-[18px]">{hint.why}</p>
        <h2 className="text-xs font-bold">How to fix</h2>
        <p className="leading-[18px]">{hint.how}</p>
      </InspectorSection>
      <InspectorSection title="LLM prompt">
        <p className="text-[11px] leading-4 text-ink2">
          {hint.siteLevel ? "Hand this fix to an AI or your developer." : `Hand ${hint.count === 1 ? "the URL" : `all ${formatNumber(hint.count)} URLs`} and the fix to an AI or your developer.`}
        </p>
        <IssuePrompt hint={hint} />
      </InspectorSection>
      {urls.length > 0 && (
        <InspectorSection
          title={
            <span className="flex items-baseline justify-between gap-2">
              Affected URLs <span className="text-[11px] font-normal text-ink2">{formatNumber(hint.count)}</span>
            </span>
          }
        >
          <ul className={LIST}>
            {urls.slice(0, LIST_MAX).map((url) => (
              <li key={url}>
                <button type="button" onClick={() => pick({ kind: "page", url })} disabled={!pageByUrl.has(url)} title={url} className={LIST_BUTTON}>
                  <span className="flex min-w-0 items-start gap-1.5">
                    <PageIcon url={url} size={14} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{url}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {hint.count > Math.min(urls.length, LIST_MAX) && <p className="text-[11px] text-ink2">+ {formatNumber(hint.count - Math.min(urls.length, LIST_MAX))} more</p>}
          {!inline && (
            <button type="button" onClick={() => setView("map")} className="rn-btn w-full">
              See them on the site map
            </button>
          )}
        </InspectorSection>
      )}
      <InspectorActions item={() => issueRowItem(hint, report.target)} />
    </>
  );
}

/** One issue's fix, with every affected page, as a prompt. */
export function IssuePrompt({ hint }: { hint: AuditHint }) {
  const { report } = useReport();
  return (
    <LlmPromptButton
      siteUrl={report.siteUrl}
      build={() => buildAuditIssuePrompt(report, hint.id)}
      hint={
        hint.siteLevel
          ? "This finding and the fix as a Markdown prompt — for ChatGPT, Claude, a coding agent or your developer"
          : `All ${hint.count} affected URLs and how to fix them, as a Markdown prompt — for ChatGPT, Claude, a coding agent or your developer`
      }
    />
  );
}

function PageDetails({ page, onClose }: { page: AuditPage; onClose?: () => void }) {
  const { report, hintsOf, pick } = useReport();
  const hints = hintsOf(page);
  const loaded = page.statusCode >= 200 && page.statusCode < 300;
  const vitals = report.cwv?.find((r) => r.url === page.url);
  const diff = report.jsDiff.pages.find((p) => p.url === page.url);
  const search = report.gscCoverage.connected ? report.gscCoverage.rows.find((r) => r.url === page.url) : undefined;
  const yesNo = (on: boolean) => (on ? "Yes" : "No");
  return (
    <>
      <InspectorHead kind="Page" onClose={onClose}>
        {page.title || pageName(page.url)}
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["Status", <StatusMark key="status" tone={statusTone(page.statusCode)}>{page.statusCode || "No answer"}</StatusMark>],
            ["Group", BUCKET_LABELS[page.bucket]],
            ["Depth", page.depth],
            ["Link Score", page.linkScore],
            ["Links in", formatNumber(page.inbound)],
            ["Links out", formatNumber(page.outbound)],
            ["Words", formatNumber(page.wordCount)],
            ["Title length", pluralOf(page.titleLen, "character", "characters")],
            ["Indexable", yesNo(page.indexable)],
            ["GEO score", page.geoScore],
            ["Schema", loaded ? page.schemaTypes.join(", ") || "None" : null],
            ["Content only in JS", loaded && report.crawl.jsRendered ? yesNo(page.contentOnlyInJs) : null],
            ["Title differs", diff ? yesNo(diff.titleDiff) : null],
            ["H1 differs", diff ? yesNo(diff.h1Diff) : null],
            ["Canonical differs", diff ? yesNo(diff.canonicalDiff) : null],
          ]}
        />
      </InspectorSection>
      {search && (
        <InspectorSection title="Search Console">
          <Facts
            rows={[
              ["Clicks", formatNumber(search.clicks)],
              ["Impressions", formatNumber(search.impressions)],
              ["Position", search.position ? search.position.toFixed(1) : null],
            ]}
          />
        </InspectorSection>
      )}
      {vitals && (
        <InspectorSection title="Core Web Vitals">
          <Facts
            rows={[
              ["Performance", vitals.performance],
              ["Accessibility", vitals.accessibility],
              ["Best Practices", vitals.bestPractices],
              ["SEO", vitals.seo],
              ["LCP", vitalText.lcp(vitals.lcp)],
              ["CLS", vitalText.cls(vitals.cls)],
              ["TBT", vitalText.tbt(vitals.tbt)],
            ]}
          />
        </InspectorSection>
      )}
      {hints.length > 0 && (
        <InspectorSection
          title={
            <span className="flex items-baseline justify-between gap-2">
              Issues on this page <span className="text-[11px] font-normal text-ink2">{hints.length}</span>
            </span>
          }
        >
          <ul className={LIST}>
            {hints.map((hint) => (
              <li key={hint.id}>
                <button type="button" onClick={() => pick({ kind: "issue", id: hint.id })} className={LIST_BUTTON}>
                  <span className="[overflow-wrap:anywhere]">{hint.label}</span>
                  <span className="flex items-start gap-1.5 text-[11px] leading-4 text-ink2">
                    <SeverityMark sev={hint.severity} className="shrink-0" />
                  </span>
                  <span className="text-[11px] leading-4 text-ink2">{hint.how}</span>
                </button>
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
      <InspectorSection title="Address">
        <AddressBlock url={page.url} />
      </InspectorSection>
      <InspectorActions item={() => pageRowItem(page, hints)} />
    </>
  );
}

/** A fact as text, with an icon before any site in it. */
function FactValue({ value }: { value: string | number | boolean }) {
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (typeof value === "number") return <>{formatNumber(value)}</>;
  return <SiteText untrusted>{value}</SiteText>;
}

/**
 * Anything else that was picked: the facts its row actions use. The words can be the AI analysis's,
 * so a site named in them only gets an icon the app already has.
 */
function RowDetails({ item, onClose }: { item: RowActionItem; onClose?: () => void }) {
  // The title already says which address it is.
  const address = item.url ? webAddress(item.url) : null;
  return (
    <>
      <InspectorHead kind={item.source.replace(/^Site audit \((.+)\)$/, (_, name: string) => name.charAt(0).toUpperCase() + name.slice(1))} onClose={onClose}>
        {address && webAddress(item.title) === address ? pathOf(address) : <SiteText untrusted>{item.title}</SiteText>}
      </InspectorHead>
      {!!item.fields?.length && (
        <InspectorSection title="Details">
          <Facts rows={item.fields.map(([label, v]) => [label, v === null || v === undefined || v === "" ? null : <FactValue key={label} value={v} />])} />
        </InspectorSection>
      )}
      {item.text && (
        <InspectorSection>
          <p className="leading-[18px] [overflow-wrap:anywhere]">
            <SiteText untrusted>{item.text}</SiteText>
          </p>
        </InspectorSection>
      )}
      {address && (
        <InspectorSection title="Address">
          <AddressBlock url={address} label={item.source === "Site audit (images)" ? "Open image" : "Open page"} />
        </InspectorSection>
      )}
      <InspectorActions item={item} />
    </>
  );
}

function Summary({ onClose }: { onClose?: () => void }) {
  const { report } = useReport();
  const { siteHealth, geoScore, grade, counts, crawl } = report;
  const took = crawl.durationMs > 0 ? formatDuration(crawl.durationMs) : null;
  const unread = unreadPages(report);
  const left = leftOutPages(report);
  return (
    <>
      <InspectorHead kind="Audit" site={report.target} untrusted={report.demo} onClose={onClose}>
        {report.target}
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["Site Health", <StatusMark key="health" tone={gradeTone(grade)}>{scoreText(siteHealth, grade)}</StatusMark>],
            ["GEO Score", <StatusMark key="geo" tone={scoreTone(geoScore)}>{scoreText(geoScore, geoWord(geoScore))}</StatusMark>],
            ["Pages", formatNumber(report.pagesCrawled)],
            ["Could not be read", unread ? formatNumber(unread) : null],
            ["Left out by robots.txt", left ? formatNumber(left) : null],
            ["Errors", formatNumber(counts.errors)],
            ["Warnings", formatNumber(counts.warnings)],
            ["Notices", formatNumber(counts.notices)],
            ["Crawl time", took],
          ]}
        />
        <p className="text-[11px] leading-4 text-ink2">Pick an issue, a page or any row to see its details here.</p>
      </InspectorSection>
      <InspectorActions
        item={() => ({
          source: "Site audit",
          title: `Site audit of ${report.target}`,
          fields: [
            ["Site Health", scoreText(siteHealth, grade)],
            ["GEO Score", scoreText(geoScore, geoWord(geoScore))],
            ["Pages", report.pagesCrawled],
            ["Could not be read", unread || null],
            ["Left out by robots.txt", left || null],
            ["Errors", counts.errors],
            ["Warnings", counts.warnings],
            ["Notices", counts.notices],
            ["Crawl time", took],
          ],
        })}
      />
    </>
  );
}
