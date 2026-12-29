"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ClipboardList, Copy, ExternalLink, LoaderCircle, WandSparkles } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { AutolinkReason, InlinkSuggestion } from "@/lib/internal-links/autolink";
import { NO_ANSWER } from "@/lib/gsc/ask";
import { noteSiteError } from "@/lib/siteData";
import { DEMO_NOTICE, keywordNotice, reasonNotice, siteRefused, type AutolinkNotice } from "./autolinkCopy";
import { NoticeBar } from "./AutolinkNotice";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { short } from "./address";
import { FOCUS, Panel } from "./parts";

/**
 * AI Auto-Link's "Link to a page" mode: pick a page that needs links (an orphan, from the Orphans
 * tab's AI-link button or the list here), see which paragraphs on the site's other pages talk about
 * its topic (free: the Knowledge Base, plus the Internal Links crawl's own suggestions), then — after
 * the user confirms the one AI call — the words in each to link, checked by the auto-linker's
 * guard (POST /api/internal-links/inlinks). Suggestions only: the user copies the link into their
 * CMS; nothing on the site changes.
 */

interface Page {
  url: string;
  title: string;
}

export interface InboundHint {
  sourceUrl: string;
  targetUrl: string;
  context: string;
}

interface Source {
  url: string;
  title: string;
  text: string;
}

interface Answer {
  target: Page | null;
  sources: Source[];
  suggestions: InlinkSuggestion[];
  ai: { ready: boolean; label: string; reasoning: boolean };
  /** "keyword": found by keywords alone (no embeddings key) — said, not a blocker. */
  search?: "hybrid" | "keyword";
  reason?: AutolinkReason;
  detail?: string;
  proposed?: number;
}

type Phase =
  | { kind: "idle" }
  | { kind: "finding" }
  | { kind: "found"; answer: Answer }
  | { kind: "running"; answer: Answer }
  | { kind: "done"; answer: Answer }
  | { kind: "error"; message: string };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pagesIn = (sources: Source[]) => new Set(sources.map((s) => s.url)).size;

/** Markdown checklist of every suggestion: what to change, where, for the user's CMS or a writer. */
function stepsMarkdown(target: Page, suggestions: InlinkSuggestion[]): string {
  return [
    `# Internal links to add → ${target.title || short(target.url)}`,
    "",
    `Target page: ${target.url}`,
    "",
    ...suggestions.map(
      (s, i) =>
        `${i + 1}. On ${s.sourceUrl}\n   In the paragraph starting “${s.paragraph.slice(0, 80).trim()}…”, link the words “${s.anchor}” → ${target.url}\n   Markdown: [${s.anchor}](${target.url})`,
    ),
    "",
  ].join("\n");
}

export default function InboundLinker({
  property,
  demo = false,
  site,
  pages,
  orphans,
  hints,
  initialTarget,
}: {
  /** The site of the report on screen (AutoLinker's `property`): its pages and its Knowledge Base. */
  property: string | null;
  /** The demo report: sample pages, so nothing is looked for or spent. */
  demo?: boolean;
  /** The property's site, as the user knows it ("example.com"). */
  site: string;
  pages: Page[];
  orphans: Page[];
  hints: InboundHint[];
  initialTarget?: string | null;
}) {
  const [target, setTarget] = useState<string>(initialTarget || "");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const seq = useRef(0);

  const byUrl = useMemo(() => new Map(pages.map((p) => [p.url, p])), [pages]);
  const targetPage: Page | null = target ? (byUrl.get(target) ?? { url: target, title: "" }) : null;
  const orphanSet = useMemo(() => new Set(orphans.map((o) => o.url)), [orphans]);
  const others = useMemo(() => pages.filter((p) => !orphanSet.has(p.url)), [pages, orphanSet]);

  const ask = useCallback(
    async (run: boolean): Promise<Answer | null> => {
      if (!targetPage || demo) return null;
      let res: Response;
      try {
        res = await fetch("/api/internal-links/inlinks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          property,
          target: targetPage.url,
          title: targetPage.title,
          hints: hints
            .filter((h) => h.targetUrl === targetPage.url)
            .slice(0, 8)
            .map((h) => ({ sourceUrl: h.sourceUrl, sourceTitle: byUrl.get(h.sourceUrl)?.title ?? "", context: h.context })),
          run,
        }),
        });
      } catch {
        throw new Error(NO_ANSWER);
      }
      // A refusal is an answer with its reason, said in words; anything else unreadable is said as such, never raw.
      const answer = (await res.json().catch(() => null)) as Answer | null;
      if (siteRefused(answer?.reason, answer?.detail)) noteSiteError("unknown_property", property);
      if (!answer || !Array.isArray(answer.sources) || (!res.ok && !answer.reason)) {
        throw new Error(res.ok ? "The link finder's answer couldn't be read. Nothing was changed. Try again." : `The link finder didn't work (${res.status}). Nothing was changed. Try again.`);
      }
      return answer;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [property, demo, targetPage?.url, targetPage?.title, hints, byUrl],
  );

  // Picking a page looks for paragraphs about it straight away, with no AI model. With a key for embeddings, a
  // search by meaning costs a tiny part of a cent, so no page is picked before the user picks one.
  useEffect(() => {
    if (!targetPage || demo) return;
    const mine = ++seq.current;
    setPhase({ kind: "finding" });
    ask(false)
      .then((answer) => {
        if (mine === seq.current && answer) setPhase({ kind: "found", answer });
      })
      .catch((e: Error) => {
        if (mine === seq.current) setPhase({ kind: "error", message: e.message || "Couldn't look for pages." });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetPage?.url, property, demo]);

  const found = phase.kind === "found" || phase.kind === "running" || phase.kind === "done" ? phase.answer : null;
  // A finished run can be asked again (it asks again): the model may pick differently.
  const canRun = !!found?.sources.length && found.ai.ready && (phase.kind === "found" ? !found.reason : phase.kind === "done");

  async function run() {
    if (!found) return;
    setAsking(false);
    const mine = ++seq.current;
    setPhase({ kind: "running", answer: found });
    try {
      const answer = await ask(true);
      if (mine === seq.current && answer) setPhase({ kind: "done", answer });
    } catch (e) {
      if (mine === seq.current) setPhase({ kind: "error", message: (e as Error).message || "The AI run failed." });
    }
  }

  function copy(key: string, text: string) {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(key);
    setTimeout(() => setCopied((k) => (k === key ? null : k)), 1400);
  }

  const notice = ((): AutolinkNotice | null => {
    if (demo) return DEMO_NOTICE;
    if (phase.kind === "error") return { tone: "error", text: phase.message };
    if (!found?.reason) return found?.search === "keyword" && phase.kind !== "finding" ? keywordNotice() : null;
    return reasonNotice(found.reason, { site, detail: found.detail, proposed: found.proposed, read: found.sources.length });
  })();
  const suggestions = phase.kind === "done" ? phase.answer.suggestions : [];

  return (
    <>
      <div className="grid items-start gap-3 min-[1280px]:grid-cols-[minmax(0,1fr)_280px]">
        <section aria-label="Places to add a link" className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel text-xs text-ink">
          <div className="flex flex-wrap items-end gap-2 border-b border-line p-2 pl-4">
            <label className="rn-label min-w-48 flex-[1_1_280px]" htmlFor="il-inbound-target">
              Page to link to
              <select id="il-inbound-target" value={target} onChange={(e) => setTarget(e.target.value)} disabled={phase.kind === "running"} className="rn-in disabled:opacity-50">
                {!target && <option value="">Choose a page…</option>}
                {target && !byUrl.has(target) && <option value={target}>{short(target)}</option>}
                {orphans.length > 0 && (
                  <optgroup label="Orphan pages (no links in)">
                    {orphans.map((p) => (
                      <option key={p.url} value={p.url}>
                        {p.title || short(p.url)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {others.length > 0 && (
                  <optgroup label="Other pages">
                    {others.map((p) => (
                      <option key={p.url} value={p.url}>
                        {p.title || short(p.url)}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
            {targetPage && (
              <a href={targetPage.url} target="_blank" rel="noreferrer" title={`Open ${targetPage.url}`} aria-label="Open the page in a new tab" className="rn-btn rn-btn-icon">
                <ExternalLink aria-hidden />
              </a>
            )}
            <button type="button" onClick={() => setAsking(true)} disabled={!canRun} className="rn-btn rn-btn-pri">
              {phase.kind === "running" ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <WandSparkles aria-hidden />}
              {phase.kind === "running" ? "Suggesting…" : "Suggest links with AI"}
            </button>
          </div>

          {notice && <NoticeBar notice={notice} />}

          <div className="min-h-40 px-4 py-3" aria-live="polite" aria-busy={phase.kind === "finding" || phase.kind === "running"}>
            {!targetPage && <p className="text-ink2">Choose the page you want more internal links to point at.</p>}

            {phase.kind === "finding" && (
              <div className="flex flex-col gap-2" aria-label="Looking for paragraphs about this page">
                <p className="flex items-center gap-2 text-ink2">
                  <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> Looking through your Knowledge Base for paragraphs about this page…
                </p>
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-14 animate-pulse rounded-md bg-raise motion-reduce:animate-none" />
                ))}
              </div>
            )}

            {found && found.sources.length > 0 && !suggestions.length && (
              <>
                <p className="mb-2.5 text-ink2">
                  {plural(found.sources.length, "paragraph")} on {plural(pagesIn(found.sources), "page")} of your site talk about this topic.{" "}
                  {phase.kind === "running"
                    ? `Your AI model is choosing the words to link in ${found.sources.length === 1 ? "it" : "them"}…`
                    : found.ai.ready && phase.kind === "found"
                      ? "Suggest links with AI to have your AI model pick the words to link in them."
                      : ""}
                </p>
                <ul className="flex flex-col gap-2">
                  {found.sources.map((s, i) => (
                    <li key={i} className="rounded-md border border-line px-3 py-2">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                          <SiteIcon site={s.url} size={14} untrusted className="mr-1.5" />
                          {s.title || short(s.url)}
                        </span>
                        <span title={s.url} className="min-w-0 text-[11px] text-ink2 [overflow-wrap:anywhere]">
                          {short(s.url)}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 leading-[18px] text-ink2">{s.text}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {phase.kind === "done" && suggestions.length > 0 && targetPage && (
              <>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">
                    {plural(suggestions.length, "place")} to link to {targetPage.title ? `“${targetPage.title}”` : short(targetPage.url)}
                  </p>
                  <button type="button" onClick={() => copy("all", stepsMarkdown(targetPage, suggestions))} className="rn-btn rn-btn-sm">
                    {copied === "all" ? <Check aria-hidden /> : <ClipboardList aria-hidden />}
                    {copied === "all" ? "Copied" : "Copy all as steps"}
                  </button>
                </div>
                <p className="mb-2.5 text-[11px] text-ink2">{"Suggestions only — add each link in your site's editor. Nothing on your site was changed."}</p>
                <ul className="flex flex-col gap-2">
                  {suggestions.map((s, i) => (
                    <li key={i} className="flex flex-col gap-2 rounded-md border border-line px-3 py-2.5">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="text-ink2">On</span>{" "}
                          <a href={s.sourceUrl} target="_blank" rel="noreferrer" className={`font-medium hover:underline ${FOCUS}`}>
                            <SiteIcon site={s.sourceUrl} size={14} untrusted className="mr-1" />
                            {s.sourceTitle || short(s.sourceUrl)} <ExternalLink aria-hidden className="inline size-3 align-[-1px]" />
                          </a>
                        </span>
                        <span title={s.sourceUrl} className="min-w-0 text-[11px] text-ink2 [overflow-wrap:anywhere]">
                          {short(s.sourceUrl)}
                        </span>
                      </div>
                      <p className="leading-[19px] text-ink2 [overflow-wrap:anywhere]">
                        {s.paragraph.slice(0, s.start)}
                        <mark className="rounded-sm bg-tint px-0.5 font-medium text-acc-ink underline">{s.paragraph.slice(s.start, s.start + s.anchor.length)}</mark>
                        {s.paragraph.slice(s.start + s.anchor.length)}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => copy(`md${i}`, `[${s.anchor}](${targetPage.url})`)} className="rn-btn rn-btn-sm">
                          {copied === `md${i}` ? <Check aria-hidden /> : <Copy aria-hidden />} Copy as Markdown
                        </button>
                        <button
                          type="button"
                          onClick={() => copy(`html${i}`, `<a href="${targetPage.url.replace(/"/g, "&quot;")}">${s.anchor.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</a>`)}
                          className="rn-btn rn-btn-sm"
                        >
                          {copied === `html${i}` ? <Check aria-hidden /> : <Copy aria-hidden />} Copy as HTML
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-3">
          <p className="rounded-lg border border-line bg-panel px-4 py-3 text-xs leading-[18px] text-ink2">
            Finding paragraphs is free: it searches your Knowledge Base. <strong className="font-semibold text-ink">Suggest links with AI</strong> asks first, then makes one call to
            your AI model that picks the words to link in each paragraph.
          </p>
          <Panel title="Orphan pages" extra={<span className="pr-2 text-ink2">{orphans.length}</span>}>
            <div className="max-h-[300px] overflow-y-auto p-2">
              <p className="px-2 pb-1.5 pt-0.5 text-[11px] leading-4 text-ink2">
                {orphans.length === 0
                  ? "No orphan pages in this report — pick any page above to find more places to link to it."
                  : "Nothing links to these yet. Pick one to find pages that can link to it."}
              </p>
              {orphans.map((o) => (
                <button
                  key={o.url}
                  type="button"
                  onClick={() => setTarget(o.url)}
                  disabled={phase.kind === "running"}
                  aria-pressed={o.url === target}
                  title={o.url}
                  className={`rn-pop-item disabled:opacity-50 ${o.url === target ? "bg-tint!" : ""}`}
                >
                  <span className="min-w-0 truncate">{o.title || short(o.url)}</span>
                </button>
              ))}
            </div>
          </Panel>
        </div>
      </div>

      {asking && found && targetPage && (
        <ConfirmDialog
          title={`Suggest links to “${targetPage.title || short(targetPage.url)}” with AI?`}
          tone="primary"
          confirmLabel="Suggest links (1 AI call)"
          detail={
            <>
              Uses your AI model ({found.ai.label || "from Settings"}): <strong>1 call</strong> that reads {plural(found.sources.length, "paragraph")} from{" "}
              {plural(pagesIn(found.sources), "page")} of your site. Suggestions only — nothing on your site changes.
            </>
          }
          onConfirm={() => void run()}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
