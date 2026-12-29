"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Check, Copy, ExternalLink, FileText, LoaderCircle, Mail, Video, X } from "lucide-react";
import type { RelatedNews, TrendItem } from "@/lib/trends/types";
import type { RowActionItem } from "@/components/actions/actionItems";
import { RowActions } from "@/components/actions/RowActions";
import { useFocusTrap } from "@/components/planner/useFocusTrap";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { FOCUS, safeHref } from "./parts";
import { httpsUrl, trendSourceLabel } from "./trendActions";

/**
 * "Analyze" on any trend item — from any source — opens this. It POSTs the whole
 * item to /api/trends/analyze and renders the AI's take: why it's trending, angles,
 * and ready-to-paste content + social ideas.
 *
 * Every idea line has a hover-to-copy button, because the whole point is pasting
 * these straight into a post. The header's row actions take the whole analysis instead:
 * into today's notes, onto the clipboard, or into AI chat as a follow-up. Each "Why it's popular"
 * article has its own row actions too, so one story can be kept without the rest.
 *
 * An AI wrote all of it, so every site it names is `untrusted`: only icons the app already has.
 */

export interface TrendContentIdeas {
  category: string;
  ideas: string[];
}

export interface TrendSocialIdeas {
  x_post: string[];
  x_thread: string[];
  instagram_carousel: string[];
  linkedin: string[];
}

export interface TrendAnalysis {
  summary: string;
  sources?: RelatedNews[];
  angles?: string[];
  contentIdeas: TrendContentIdeas[];
  social: TrendSocialIdeas;
}

export function TrendAnalysisModal({
  item,
  country,
  onClose,
}: {
  item: TrendItem;
  country: string;
  onClose: () => void;
}) {
  const [analysis, setAnalysis] = useState<TrendAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const json = await fetch("/api/trends/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ item, country }),
        }).then((r) => r.json());
        if (!cancelled) {
          setAnalysis(json?.analysis ?? null);
          setFailed(!json?.analysis);
        }
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [item, country]);

  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // First, so it remembers what opened the window and gives the focus back to it.
  useFocusTrap(dialog);
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    // On the window, so Escape works wherever the focus is. A menu or dialog that used it comes first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      className="rn-scrim z-[60] flex items-start justify-center overflow-auto px-4 py-[6vh]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} className="rn-dialog flex max-h-[84vh] w-full max-w-[720px] flex-col overflow-hidden text-xs">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="text-[11px] text-ink2">AI analysis</p>
            <h2 id={titleId} className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
              <SiteText untrusted>{item.title}</SiteText>
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!loading && analysis && <RowActions item={() => analysisActionItem(item, analysis, country)} alwaysVisible />}
            <button ref={closeButton} type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
              <X aria-hidden />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {loading ? (
            <p role="status" className="flex items-center justify-center gap-2 py-16 text-ink2">
              <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Analyzing trend + drafting content ideas…
            </p>
          ) : failed || !analysis ? (
            <div role="alert" className="flex flex-col items-center gap-2 py-10 text-center text-ink">
              <StatusMark tone="bad" wrap>
                Couldn&apos;t analyze this item. Check your AI keys in Settings and try again.
              </StatusMark>
              <Link href="/settings/keys" className="rn-btn rn-btn-sm">
                API keys &amp; models
              </Link>
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              <Section title="Summary">
                <p className="max-w-[68ch] text-[13px] leading-[21px] text-ink">
                  <SiteText untrusted>{analysis.summary}</SiteText>
                </p>
              </Section>

              {analysis.sources && analysis.sources.length > 0 && (
                <Section title="Why it's popular — in the news">
                  <ul className="flex flex-col gap-0.5">
                    {analysis.sources.map((source, i) => (
                      <li key={i} className="group flex items-start gap-2">
                        <a href={safeHref(source.url)} target="_blank" rel="noopener noreferrer" className={`flex min-w-0 flex-1 items-start gap-1.5 py-1.5 leading-4 text-ink hover:text-acc-ink ${FOCUS}`}>
                          <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-ink2" aria-hidden />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            <SiteText untrusted>{source.title}</SiteText>
                            {source.source && (
                              <span className="text-ink2">
                                {" · "}
                                <SiteIcon site={source.url} size={14} untrusted className="mr-1" />
                                {source.source}
                              </span>
                            )}
                          </span>
                        </a>
                        <RowActions item={() => sourceActionItem(source, item)} className="shrink-0" />
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {analysis.angles && analysis.angles.length > 0 && (
                <Section title="Angles">
                  <ul className="flex list-disc flex-col gap-1.5 pl-4 leading-[18px] text-ink marker:text-ink3">
                    {analysis.angles.map((angle, i) => (
                      <li key={i}>
                        <SiteText untrusted>{angle}</SiteText>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {analysis.contentIdeas.length > 0 && (
                <Section title="Content ideas">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {analysis.contentIdeas.map((group, i) => {
                      const category = group.category.toLowerCase();
                      const Icon =
                        category.includes("video") || category.includes("short")
                          ? Video
                          : category.includes("news") || category.includes("email")
                            ? Mail
                            : FileText;
                      return <IdeaList key={i} icon={<Icon className="h-3.5 w-3.5 text-ink2" aria-hidden />} label={group.category} items={group.ideas} />;
                    })}
                  </div>
                </Section>
              )}

              <Section title="Social media ideas">
                <div className="grid gap-3 sm:grid-cols-2">
                  <IdeaList icon={<BrandIcon name="x" size={18} showTitle={false} />} label="X posts" items={analysis.social.x_post} />
                  <IdeaList icon={<BrandIcon name="x" size={18} showTitle={false} />} label="X threads" items={analysis.social.x_thread} />
                  <IdeaList icon={<BrandIcon name="instagram" size={18} showTitle={false} />} label="Instagram carousel" items={analysis.social.instagram_carousel} />
                  <IdeaList icon={<BrandIcon name="linkedin" size={18} showTitle={false} />} label="LinkedIn" items={analysis.social.linkedin} />
                </div>
              </Section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The analysis as one note. A Trends term is the user's own research; any other item's
 * headline is somebody else's, so that note opens with "Saved from Trend analysis" instead.
 */
function analysisActionItem(item: TrendItem, analysis: TrendAnalysis, country: string): RowActionItem {
  const list = (ideas?: string[]) => (ideas ?? []).join("; ");
  return {
    source: "Trend analysis",
    title: item.title,
    fields: [
      ["Source", trendSourceLabel(item)],
      ["Signal", item.metric],
      ["Country", country],
      // One line per article, in the order "Why it's popular — in the news" lists them.
      ...(analysis.sources ?? []).map(
        (news) => ["News", [news.title, news.source, httpsUrl(news.url)].filter(Boolean).join(" · ")] as const,
      ),
      ["Angles", list(analysis.angles)],
      ...analysis.contentIdeas.map((group) => [group.category, list(group.ideas)] as const),
      ["X posts", list(analysis.social.x_post)],
      ["X threads", list(analysis.social.x_thread)],
      ["Instagram carousel", list(analysis.social.instagram_carousel)],
      ["LinkedIn", list(analysis.social.linkedin)],
    ],
    text: analysis.summary,
    url: httpsUrl(item.url),
    thirdParty: item.source !== "trends",
  };
}

/** One "Why it's popular — in the news" article: a publisher's headline, so always third-party. */
function sourceActionItem(news: RelatedNews, item: TrendItem): RowActionItem {
  return {
    source: "News",
    title: news.title,
    fields: [
      ["Publisher", news.source],
      ["Trend", item.title],
    ],
    url: httpsUrl(news.url),
    thirdParty: true,
  };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function IdeaList({ icon, label, items }: { icon: ReactNode; label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="rounded-lg border border-line px-3 py-2.5">
      <h4 className="mb-1.5 flex items-center gap-2 font-medium text-ink">
        {icon} {label}
      </h4>
      <ul className="flex flex-col gap-1.5">
        {items.map((text, i) => (
          <CopyLine key={i} text={text} />
        ))}
      </ul>
    </div>
  );
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <li className="flex items-start gap-1.5">
      <p className="min-w-0 flex-1 leading-[18px] whitespace-pre-line text-ink2 [overflow-wrap:anywhere]">
        <SiteText untrusted>{text}</SiteText>
      </p>
      <button
        type="button"
        onClick={() => {
          if (navigator.clipboard) {
            navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }
        }}
        title={copied ? "Copied" : "Copy"}
        aria-label={`${copied ? "Copied" : "Copy"}: ${text.slice(0, 60)}`}
        className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -my-1"
      >
        {copied ? <Check className="text-acc-ink" aria-hidden /> : <Copy aria-hidden />}
      </button>
    </li>
  );
}
