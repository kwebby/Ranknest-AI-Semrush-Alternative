import { Fragment, type ReactNode } from "react";
import { FileText, Hash, Lightbulb, ListChecks, Share2, Target, TriangleAlert } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { type BrandKey } from "@/lib/brand-icons";
import { SERP_ENGINES, type SerpAnalysis as SerpAnalysisData } from "@/lib/serp/types";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem, RowActionSource } from "@/components/actions/actionItems";
import { SiteText } from "@/components/v2/SiteIcon";
import { longSections, type LongSection } from "./split";

/**
 * The AI analysis of the SERP Analyzer. Every block is optional — the model returns whatever it
 * could extract, so each section self-hides when empty. Beside the results it can be split in two:
 * `part="beside"` draws the intent, the summary and the first `beside` long sections, and
 * `part="below"` draws the rest (see ./split).
 *
 * The user's AI model wrote all of it, so a site it names only gets an icon the app already has
 * (`untrusted`).
 */

/** Only these platforms have a logo; anything else falls back to the Share2 glyph. */
const SOCIAL_BRAND: Record<string, BrandKey> = {
  x: "x",
  instagram: "instagram",
  youtube: "youtube",
  linkedin: "linkedin",
  tiktok: "tiktok",
};

/** Text the model wrote, with icons for the sites it names. */
const Written = ({ children }: { children: string }) => <SiteText untrusted>{children}</SiteText>;

function Section({
  icon,
  title,
  count,
  actions,
  children,
}: {
  icon: ReactNode;
  title: string;
  count?: number;
  /** The whole section for the row actions (Add to notes · Copy · Ask AI). */
  actions?: RowActionSource;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border border-line bg-panel">
      <div className="flex min-h-11 items-center gap-2 border-b border-line px-4 py-2 text-xs">
        <span aria-hidden className="text-ink2 [&_svg]:size-3.5">
          {icon}
        </span>
        <h4 className="font-semibold text-ink">{title}</h4>
        {count != null && <span className="rn-tag">{count}</span>}
        {actions && <RowActions item={actions} alwaysVisible className="-my-1 ml-auto" />}
      </div>
      <div className="px-4 py-3 text-xs leading-[18px] text-ink">{children}</div>
    </section>
  );
}

/** The AI panel is the user's own report on the SERP: its sections are theirs to keep, not third-party. */
function sectionItem(
  analysis: SerpAnalysisData,
  section: string,
  fields: RowActionItem["fields"],
  text?: string,
): RowActionItem {
  return {
    source: "SERP analysis",
    title: `${section} for “${analysis.keyword}”`,
    fields: [
      ["Search", analysis.keyword],
      ["Engine", SERP_ENGINES.find((e) => e.key === analysis.engine)?.label ?? analysis.engine],
      ["Intent", analysis.intent],
      ...(fields ?? []),
    ],
    text,
  };
}

const numbered = (label: string, items: string[]) => items.map((item, i) => [`${label} ${i + 1}`, item] as const);

export function SerpAnalysis({
  analysis,
  wide = false,
  part = "all",
  beside = 0,
}: {
  analysis: SerpAnalysisData;
  /** Lays the sections out side by side, for a view of their own. */
  wide?: boolean;
  part?: "all" | "beside" | "below";
  /** With `part`: how many long sections go beside the results. */
  beside?: number;
}) {
  const long: Record<LongSection, ReactNode> = {
    facts: (
      <Section
        icon={<ListChecks />}
        title="Top facts"
        count={analysis.facts.length}
        actions={() => sectionItem(analysis, "Top facts", numbered("Fact", analysis.facts))}
      >
        <ul className="flex flex-col gap-2">
          {analysis.facts.map((fact, i) => (
            <li key={i} className="flex gap-2">
              <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-acc" />
              <span className="min-w-0">
                <Written>{fact}</Written>
              </span>
            </li>
          ))}
        </ul>
      </Section>
    ),
    words: (
      <Section
        icon={<Hash />}
        title="Related keywords"
        count={analysis.relatedKeywords.length}
        actions={() =>
          sectionItem(analysis, "Related keywords", [["Keywords", analysis.relatedKeywords.join(", ")]])
        }
      >
        <div className="flex flex-wrap gap-1">
          {analysis.relatedKeywords.map((kw, i) => (
            <span key={i} className="rn-tag max-w-full whitespace-normal">
              {kw}
            </span>
          ))}
        </div>
      </Section>
    ),
    ideas: (
      <Section
        icon={<Lightbulb />}
        title="Topic ideas"
        count={analysis.topicIdeas.length}
        actions={() => sectionItem(analysis, "Topic ideas", numbered("Idea", analysis.topicIdeas))}
      >
        <ol className="-my-1 flex flex-col">
          {analysis.topicIdeas.map((idea, i) => (
            <li key={i} className="group flex gap-2 border-t border-line py-1.5 first:border-t-0">
              <span className="w-5 shrink-0 text-ink2">{i + 1}.</span>
              <span className="min-w-0 flex-1">
                <Written>{idea}</Written>
              </span>
              <RowActions
                className="-my-1 shrink-0 self-start"
                item={() => ({
                  source: "Topic idea",
                  title: idea,
                  fields: [
                    ["Search", analysis.keyword],
                    ["Intent", analysis.intent],
                  ],
                })}
              />
            </li>
          ))}
        </ol>
      </Section>
    ),
    social: (
      <Section
        icon={<Share2 />}
        title="Social content ideas"
        actions={() =>
          sectionItem(
            analysis,
            "Social content ideas",
            analysis.social.map((b) => [b.platform, b.ideas.join(" · ")] as const),
          )
        }
      >
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-3">
          {analysis.social.map((block) => {
            const brand = SOCIAL_BRAND[block.platform.toLowerCase()];
            return (
              <div key={block.platform} className="flex flex-col gap-1.5">
                <h5 className="flex items-center gap-1.5 font-semibold">
                  {brand ? (
                    <BrandIcon name={brand} size={18} showTitle={false} />
                  ) : (
                    <Share2 aria-hidden className="size-3.5" />
                  )}
                  {block.platform}
                </h5>
                <ul className="flex flex-col gap-1.5">
                  {block.ideas.map((idea, i) => (
                    <li key={i} className="rounded-md bg-raise px-2.5 py-2 text-ink2">
                      <Written>{idea}</Written>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </Section>
    ),
  };
  const keys = longSections(analysis);
  const shown = part === "beside" ? keys.slice(0, beside) : part === "below" ? keys.slice(beside) : keys;
  const opening = part !== "below";
  if (!opening && shown.length === 0) return null;

  return (
    <div className={wide ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] items-start gap-3" : "flex flex-col gap-3"}>
      {opening && analysis.intent && (
        <div className="col-span-full flex items-start gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs leading-[18px] text-ink">
          <Target aria-hidden className="mt-0.5 size-3.5 shrink-0 text-acc-ink" />
          <span>
            <b className="font-semibold">Intent:</b> <Written>{analysis.intent}</Written>
          </span>
        </div>
      )}

      {opening && analysis.summary && (
        <div className="col-span-full">
          <Section
            icon={<FileText />}
            title="Summary"
            actions={() => sectionItem(analysis, "SERP summary", [], analysis.summary)}
          >
            <p>
              <Written>{analysis.summary}</Written>
            </p>
          </Section>
        </div>
      )}

      {shown.map((key) => (
        <Fragment key={key}>{long[key]}</Fragment>
      ))}

      {opening && analysis.note && (
        <div className="col-span-full flex items-start gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs leading-[18px] text-ink">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-mid" />
          {analysis.note}
        </div>
      )}
    </div>
  );
}
