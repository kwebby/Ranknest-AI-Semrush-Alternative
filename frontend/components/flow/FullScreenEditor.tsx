"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Gauge,
  LayoutTemplate,
  Link2,
  Loader2,
  Redo2,
  Search,
  ShieldCheck,
  Target,
  Undo2,
  X,
  Zap,
} from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { fileSizeWords, postImageOf } from "@/lib/flow/socialImages";
import { ask, messageIn, postJson } from "./ask";
import { FlowEditor, type EditorApi } from "./FlowEditor";
import { ProblemLine } from "./ProblemLine";
import { useFormats } from "./useFormats";
import { Menu, MenuChoice } from "./Menu";
import { FormatIcon, PLATFORM_LABEL, PlatformLogo, detectPlatform } from "./social";
import { formatKind, scoreTone, shortUrl, webLink } from "./words";
import type { Depth, FactClaim, FactVerdict, FlowNodeData, InternalLink, ResearchDigest } from "./types";

/**
 * The full-screen document editor with the SEO / Links / Facts side panels.
 *
 * The content score is computed locally on every keystroke from the research
 * digest, so the writer sees term coverage move as they type — nothing here
 * round-trips to the server.
 */

const TERM_STATUS: Record<TermScore["status"], { tone: StatusTone; word: string }> = {
  missing: { tone: "bad", word: "Missing" },
  low: { tone: "mid", word: "Low" },
  good: { tone: "ok", word: "Good" },
  over: { tone: "mid", word: "Over" },
};

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname || "/";
  } catch {
    return url;
  }
};

/** Whole-word count for single words, whitespace-tolerant for phrases. */
function countTerm(text: string, term: string): number {
  const needle = term.toLowerCase().trim();
  if (!needle) return 0;
  const pattern = /^[\w'-]+$/.test(needle)
    ? `\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`
    : needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return (text.match(new RegExp(pattern, "g")) ?? []).length;
}

interface TermScore {
  term: string;
  used: number;
  recommended: number;
  status: "missing" | "low" | "good" | "over";
}

interface ContentScore {
  score: number;
  words: number;
  wordTarget: number;
  headings: number;
  headingTarget: number;
  coverage: number;
  terms: TermScore[];
  questions: { q: string; answered: boolean }[];
}

function scoreContent(markdown: string, digest?: ResearchDigest): ContentScore {
  const raw = markdown || "";
  const plain = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/[#>*_`~]/g, " ")
    .toLowerCase();

  const words = (plain.match(/\S+/g) ?? []).length;
  const headings = (raw.match(/^#{2,}\s+/gm) ?? []).length;

  const targetTerms = digest?.targetTerms?.length
    ? digest.targetTerms
    : (digest?.entities ?? []).map((term) => ({ term, recommended: 2, weight: 1 }));
  const wordTarget = digest?.wordTarget || 1200;
  const headingTarget = digest?.headingTarget || 5;

  const terms: TermScore[] = targetTerms.map((t) => {
    const used = countTerm(plain, t.term);
    const status =
      used === 0
        ? "missing"
        : used < Math.ceil(t.recommended / 2)
          ? "low"
          : used <= Math.max(2, Math.round(1.8 * t.recommended))
            ? "good"
            : "over";
    return { term: t.term, used, recommended: t.recommended, status };
  });

  const weightTotal = targetTerms.reduce((sum, t) => sum + (t.weight || 1), 0) || 1;
  const coverage = Math.min(
    1,
    targetTerms.reduce((sum, t, i) => {
      const used = terms[i].used;
      const weight = t.weight || 1;
      return sum + (used >= Math.ceil(t.recommended / 2) ? weight : used > 0 ? 0.4 * weight : 0);
    }, 0) / weightTotal,
  );

  const questions = (digest?.questions ?? []).slice(0, 10).map((q) => {
    const tokens = q
      .toLowerCase()
      .split(/\W+/)
      .filter((t) => t.length > 3);
    const hits = tokens.filter((t) => plain.includes(t)).length;
    return { q, answered: !!tokens.length && hits / tokens.length >= 0.6 };
  });

  const score = Math.round(
    Math.max(
      0,
      Math.min(
        100,
        55 * coverage +
          20 * Math.min(1, words / (wordTarget || 1000)) +
          15 * Math.min(1, headings / (headingTarget || 5)) +
          10 * (questions.length ? questions.filter((q) => q.answered).length / questions.length : 1),
      ),
    ),
  );

  return { score, words, wordTarget, headings, headingTarget, coverage, terms, questions };
}

function Stat({ label, value, target }: { label: string; value: number; target?: number }) {
  return (
    <div className="rounded-[5px] bg-raise px-2.5 py-1.5">
      <dt className="text-[11px] leading-4 text-ink2">{label}</dt>
      <dd className="text-xs tabular-nums">
        <span className="font-semibold text-ink">{value.toLocaleString()}</span>{" "}
        <span className="text-[11px] text-ink3">/ {target ? target.toLocaleString() : "—"}</span>
      </dd>
    </div>
  );
}

/**
 * A panel's scrolling part. The app's corner buttons float over the column of tabs beside it and the
 * next 32px, so its right edge stays clear of them.
 */
const PANEL = "min-h-0 flex-1 overflow-y-auto pt-3.5 pr-9 pb-6 pl-4 text-xs text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc";

function Heading({ children, note }: { children: ReactNode; note?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2">
      <h3 className="text-xs font-semibold text-ink">{children}</h3>
      {note && <span className="text-[11px] tabular-nums text-ink3">{note}</span>}
    </div>
  );
}

function SeoPanel({
  data,
  score,
  onAnalyze,
}: {
  data: FlowNodeData;
  score: ContentScore;
  /** Why it didn't work, unless the page says so itself. */
  onAnalyze: (keyword: string, depth: Depth) => Promise<string | void>;
}) {
  const [keyword, setKeyword] = useState(data.title || data.topic || "");
  const [depth, setDepth] = useState<Depth>("deep");
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const analyzed = !!data.digest?.targetTerms?.length || !!data.digest?.entities?.length;

  const analyze = async () => {
    if (!keyword.trim()) return;
    setRunning(true);
    setProblem(null);
    try {
      setProblem((await onAnalyze(keyword.trim(), depth)) ?? null);
    } finally {
      setRunning(false);
    }
  };

  const md = (data.markdown ?? "") || "";
  const questionHeadings = (md.match(/^#{2,3}\s+[^\n]*\?\s*$/gm) ?? []).length;
  const hasFaq = /(^|\n)#{2,3}\s*(faq|frequently asked|q&a|questions)/i.test(md) || questionHeadings >= 2;
  const listItems = (md.match(/^\s*([-*]|\d+[.)])\s/gm) ?? []).length;
  const hasTable = /\n\|[^\n]+\|\s*\n\s*\|[\s:|-]+\|/.test(md);
  const stats = (md.match(/\b\d+(?:\.\d+)?\s?%|\$\s?\d|\b\d{2,}\b/g) ?? []).length;
  const h2 = (md.match(/^##\s+/gm) ?? []).length;
  const definitions = (md.match(/\b(?:is|are|refers to|means|is defined as)\b/gi) ?? []).length;
  const paragraphs = md
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith("#") && !p.startsWith("|"));
  const avgWords = paragraphs.length
    ? paragraphs.reduce((sum, p) => sum + (p.match(/\S+/g) ?? []).length, 0) / paragraphs.length
    : 0;

  const geoChecks = [
    { key: "faq", label: "FAQ / Q&A section", ok: hasFaq, hint: "AI engines pull answers straight from Q&A." },
    { key: "lists", label: "Lists & steps", ok: listItems >= 3, hint: "Bullets and steps are easy for AI to extract." },
    { key: "tables", label: "Comparison table", ok: hasTable, hint: "Tables get cited for comparisons." },
    { key: "stats", label: "Statistics & data", ok: stats >= 3, hint: "Concrete numbers become quotable facts." },
    {
      key: "defs",
      label: "Direct answers",
      ok: definitions >= 4,
      hint: "Definitive statements / definitions get cited.",
    },
    { key: "headings", label: "Scannable H2 structure", ok: h2 >= 3, hint: "Clear sections help AI retrieval." },
    {
      key: "concise",
      label: "Concise passages",
      ok: avgWords > 0 && avgWords <= 90,
      hint: "Short, self-contained passages are citable.",
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 gap-1.5 border-b border-line px-3.5 py-2.5">
        <input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !running && analyze()}
          placeholder="Target keyword…"
          aria-label="Target keyword"
          className="rn-in min-w-0 flex-1"
        />
        <button
          type="button"
          onClick={() => setDepth((d) => (d === "deep" ? "quick" : "deep"))}
          title={`Research depth: ${depth}`}
          aria-label={`Research depth: ${depth}. Change to ${depth === "deep" ? "quick" : "deep"}`}
          className="rn-btn rn-btn-icon"
        >
          {depth === "deep" ? <Target aria-hidden /> : <Zap aria-hidden />}
        </button>
        <button
          type="button"
          onClick={analyze}
          disabled={running || !keyword.trim()}
          aria-label="Analyze"
          title="Analyze (asks first, with the price)"
          className="rn-btn rn-btn-pri rn-btn-icon"
        >
          {running ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Search aria-hidden />}
        </button>
      </div>

      <div tabIndex={0} role="group" aria-label="SEO" className={`${PANEL} space-y-4`}>
        {problem && <ProblemLine>{problem}</ProblemLine>}
        {analyzed ? (
          <>
            <div className="flex items-center gap-3">
              <span
                role="img"
                aria-label={`Content score ${score.score} out of 100`}
                className="relative inline-flex h-14 w-14 shrink-0 items-center justify-center"
              >
                <svg aria-hidden viewBox="0 0 36 36" className="absolute inset-0 -rotate-90">
                  <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--line)" strokeWidth="3.2" />
                  <circle
                    cx="18"
                    cy="18"
                    r="15.5"
                    fill="none"
                    stroke={scoreTone(score.score)}
                    strokeWidth="3.2"
                    strokeDasharray={`${(score.score / 100) * 97.4} 97.4`}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="text-base font-semibold tabular-nums">{score.score}</span>
              </span>
              <div>
                <h3 className="text-[13px] font-semibold">Content score</h3>
                <p className="text-[11px] text-ink2">{Math.round(100 * score.coverage)}% term coverage · live</p>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-2">
              <Stat label="Words" value={score.words} target={score.wordTarget} />
              <Stat label="Headings" value={score.headings} target={score.headingTarget} />
            </dl>

            <section>
              <Heading note={`${score.terms.filter((t) => t.status !== "missing").length}/${score.terms.length}`}>
                Terms to include
              </Heading>
              <ul>
                {score.terms.map((term) => (
                  <li key={term.term} className="flex min-h-[26px] items-center gap-2">
                    <span className="min-w-0 flex-1 truncate" title={term.term}>
                      {term.term}
                    </span>
                    <StatusMark tone={TERM_STATUS[term.status].tone} className="shrink-0">
                      {TERM_STATUS[term.status].word}
                    </StatusMark>
                    <span className="min-w-[28px] shrink-0 text-right text-[11px] tabular-nums text-ink3">
                      {term.used}/{term.recommended}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            {score.questions.length > 0 && (
              <section>
                <Heading>Questions to answer</Heading>
                <ul className="space-y-1.5">
                  {score.questions.map((question, i) => (
                    <li key={i} className="flex items-start justify-between gap-2.5">
                      <span className={`min-w-0 text-ink2 ${question.answered ? "line-through" : ""}`}>{question.q}</span>
                      <StatusMark tone={question.answered ? "ok" : "off"} className="shrink-0">
                        {question.answered ? "Answered" : "Not yet"}
                      </StatusMark>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line2 bg-raise px-4 py-5 text-center text-ink2">
            <Target aria-hidden className="h-[22px] w-[22px] text-ink3" />
            <p>
              Enter a target keyword + <b>Analyze</b> to score against the live SERP.
            </p>
          </div>
        )}

        <section>
          <Heading note={`${geoChecks.filter((c) => c.ok).length}/${geoChecks.length}`}>GEO readiness</Heading>
          <p className="mb-2 text-[11px] leading-4 text-ink2">
            Signals that make AI engines (ChatGPT, Perplexity, AI Overviews) cite you.
          </p>
          <ul className="space-y-2">
            {geoChecks.map((check) => (
              <li key={check.key}>
                <span className="flex items-center justify-between gap-2">
                  {check.label}
                  <StatusMark tone={check.ok ? "ok" : "off"} className="shrink-0">
                    {check.ok ? "Yes" : "Not yet"}
                  </StatusMark>
                </span>
                <span className="block text-[11px] leading-4 text-ink3">{check.hint}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function LinksPanel({ property, text, title }: { property: string | null; text: string; title: string }) {
  const [links, setLinks] = useState<InternalLink[] | null>(null);
  /** Why they couldn't be found. That's never the same as there being none. */
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const asked = useRef(0);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    setLoading(true);
    const { data, problem: said } = await ask<{ links?: InternalLink[]; error?: string }>(
      "/api/flow/links",
      "The links couldn’t be found. Try again.",
      postJson({ property, query: `${title}\n${text}`.slice(0, 2400) }),
    );
    // The words changed meanwhile, so a newer answer is on its way.
    if (mine !== asked.current) return;
    setLoading(false);
    const why = said ?? (data?.error === "no_property" ? "Choose a property to find links to its pages." : data?.error ? (messageIn(data) ?? "The links couldn’t be found. Try again.") : null);
    setProblem(why);
    // Links that were already found stay if looking again doesn't work.
    if (why === null) setLinks(data?.links ?? []);
  }, [property, text, title]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  return (
    <div tabIndex={0} role="group" aria-label="Links" className={PANEL}>
      <div className="mb-3 flex items-start gap-2">
        <p className="min-w-0 flex-1 text-ink2">
          Internal links from your site (RAG) — copy the markdown and drop it in.
        </p>
        <button type="button" onClick={() => void load()} disabled={loading} className="rn-btn rn-btn-sm">
          {loading && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />} refresh
        </button>
      </div>

      {problem && !loading && (
        <ProblemLine className="mb-3" onRetry={() => void load()}>
          {problem}
        </ProblemLine>
      )}

      {problem && !loading && !links?.length ? null : links === null || loading ? (
        <div role="status" aria-label="Finding links" className="flex justify-center py-10">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin text-ink3 motion-reduce:animate-none" />
        </div>
      ) : links.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-2 py-8 text-center text-ink2">
          <p>No internal links found. Build the Knowledge Base for this property first.</p>
          <Link href="/kb" className="font-medium text-acc-ink hover:underline">
            Open Knowledge Base
          </Link>
        </div>
      ) : (
        <ul className="space-y-2">
          {links.map((link) => (
            <li key={link.url} className="rounded-md bg-raise px-2.5 py-2">
              <div className="mb-1 flex items-center gap-2">
                <a
                  href={webLink(link.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={link.url}
                  className="inline-flex min-w-0 flex-1 items-center gap-1 font-medium text-acc-ink hover:underline"
                >
                  <span className="truncate">{pathOf(link.url)}</span> <ExternalLink aria-hidden className="h-3 w-3 shrink-0" />
                </a>
                <span className="rn-tag tabular-nums" title="How close this page is to your text">
                  {Math.round(100 * link.similarity)}%
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(`[${link.title}](${link.url})`);
                    setCopied(link.url);
                    setTimeout(() => setCopied(null), 1400);
                  }}
                  title="Copy markdown link"
                  aria-label={copied === link.url ? "Copied" : `Copy a markdown link to ${pathOf(link.url)}`}
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink2 hover:bg-line hover:text-ink"
                >
                  {copied === link.url ? <Check aria-hidden className="h-3.5 w-3.5 text-acc-ink" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
                </button>
              </div>
              <p className="line-clamp-2 text-[11px] leading-4 text-ink2">{link.snippet}</p>
            </li>
          ))}
        </ul>
      )}
      <span role="status" className="sr-only">
        {copied ? "Copied the link" : ""}
      </span>
    </div>
  );
}

const VERDICT: Record<FactVerdict, { tone: StatusTone; label: string }> = {
  supported: { tone: "ok", label: "Supported" },
  contradicted: { tone: "bad", label: "Contradicted" },
  unverified: { tone: "off", label: "Unverified" },
};

function FactsPanel({
  claims,
  hasMd,
  onFactCheck,
}: {
  claims: FactClaim[] | null;
  hasMd: boolean;
  /** As above. */
  onFactCheck: () => Promise<string | void>;
}) {
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async () => {
    setRunning(true);
    setProblem(null);
    try {
      setProblem((await onFactCheck()) ?? null);
    } finally {
      setRunning(false);
    }
  };

  const totals = claims
    ? {
        supported: claims.filter((c) => c.verdict === "supported").length,
        contradicted: claims.filter((c) => c.verdict === "contradicted").length,
        unverified: claims.filter((c) => c.verdict === "unverified").length,
      }
    : null;

  return (
    <div tabIndex={0} role="group" aria-label="Facts" className={`${PANEL} space-y-3`}>
      <button type="button" onClick={run} disabled={running || !hasMd} className="rn-btn rn-btn-pri w-full">
        {running ? (
          <>
            <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> Fact-checking the web…
          </>
        ) : (
          <>
            <ShieldCheck aria-hidden /> {claims ? "Re-check facts" : "Fact-check this draft"}
          </>
        )}
      </button>

      {problem && <ProblemLine>{problem}</ProblemLine>}

      {running && (
        <p role="status" className="text-ink2">
          Extracting claims → searching the web → judging each.
        </p>
      )}

      {!claims && !running && (
        <p className="leading-[18px] text-ink2">
          Scans the piece claim by claim, searches the web for each, and reports whether it&apos;s supported,
          contradicted, or unverified.
        </p>
      )}

      {totals && (
        <div className="flex flex-wrap gap-x-3.5 gap-y-1.5">
          <StatusMark tone="ok">{totals.supported} supported</StatusMark>
          <StatusMark tone="bad">{totals.contradicted} contradicted</StatusMark>
          <StatusMark tone="off">{totals.unverified} unverified</StatusMark>
        </div>
      )}

      {claims && claims.length === 0 && (
        <p className="py-6 text-center text-ink2">No checkable factual claims found in this draft.</p>
      )}

      <ul className="space-y-2">
        {(claims ?? []).map((claim, i) => {
          const verdict = VERDICT[claim.verdict];
          const href = webLink(claim.source);
          return (
            <li key={i} className="rounded-md bg-raise px-2.5 py-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <StatusMark tone={verdict.tone}>{verdict.label}</StatusMark>
                {claim.confidence > 0 && (
                  <span className="text-[11px] tabular-nums text-ink3" title="How sure the check is">
                    {Math.round(100 * claim.confidence)}%
                  </span>
                )}
              </div>
              <p className="leading-[18px]">{claim.claim}</p>
              {claim.evidence && <p className="mt-1 text-[11px] leading-4 text-ink2">{claim.evidence}</p>}
              {href && (
                // The address came from an AI: an icon the app already has, or the site's first letter.
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={href}
                  className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-acc-ink hover:underline"
                >
                  <SiteIcon site={href} size={16} untrusted />
                  <span className="truncate">{shortUrl(href)}</span>
                  <ExternalLink aria-hidden className="h-3 w-3 shrink-0" />
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const CHECKS = [
  { key: "seo", label: "SEO", icon: Gauge },
  { key: "links", label: "Links", icon: Link2 },
  { key: "facts", label: "Facts", icon: ShieldCheck },
] as const;

/** The image on a social post, under its text. It's changed on the card, where the price is asked first. */
function PostPicture({ data }: { data: FlowNodeData }) {
  const image = data.kind === "social" ? postImageOf(data.image) : null;
  if (!image) return null;
  return (
    <figure className="mt-2 pl-[54px] max-[1060px]:pl-12">
      {/* eslint-disable-next-line @next/next/no-img-element -- the app's own saved file */}
      <img
        src={image.url}
        alt={`Image for the ${PLATFORM_LABEL[image.platform] ?? ""} post “${data.title ?? ""}”`}
        width={image.w}
        height={image.h}
        className="block h-auto max-h-[560px] w-auto max-w-full rounded-md"
      />
      <figcaption className="mt-1.5 text-[11px] text-ink3">
        {image.ratio} · {image.w}×{image.h} · {fileSizeWords(image.bytes)} · {image.modelName}
      </figcaption>
    </figure>
  );
}

export function FullScreenEditor({
  nodeId,
  data,
  property,
  onClose,
  onUpdateMarkdown,
  onUpdateTitle,
  onUpdateFormat,
  onAnalyze,
  onFactCheck,
  onExport,
}: {
  nodeId: string;
  data: FlowNodeData;
  property: string | null;
  onClose: () => void;
  onUpdateMarkdown: (markdown: string) => void;
  onUpdateTitle: (title: string) => void;
  onUpdateFormat: (id: string, name: string) => void;
  /** Why it didn't work, unless the page says so itself. */
  onAnalyze: (keyword: string, depth: Depth) => Promise<string | void>;
  /** As above. */
  onFactCheck: () => Promise<string | void>;
  onExport: (format: string) => void;
}) {
  const panelId = useId();
  const [tab, setTab] = useState<"seo" | "links" | "facts">("seo");
  const [api, setApi] = useState<EditorApi | null>(null);
  const { formats, problem: formatsProblem, reload: reloadFormats } = useFormats(property);
  const [formatOpen, setFormatOpen] = useState(false);

  const score = useMemo(() => scoreContent(data.markdown ?? "", data.digest), [data.markdown, data.digest]);
  const handleApi = useCallback((next: EditorApi | null) => setApi(next), []);

  const platform = detectPlatform(data);

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = CHECKS.findIndex((c) => c.key === tab);
    const to = { ArrowDown: (at + 1) % CHECKS.length, ArrowUp: (at + CHECKS.length - 1) % CHECKS.length, Home: 0, End: CHECKS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setTab(CHECKS[to].key);
    e.currentTarget.querySelectorAll<HTMLElement>("[role='tab']")[to]?.focus();
  };

  return (
    <section aria-label="Full-screen editor" className="absolute inset-0 z-30 flex flex-col bg-panel text-ink">
      <header className="flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line bg-panel py-2 pr-3 pl-4">
        {platform ? <PlatformLogo platform={platform} /> : <FileText aria-hidden className="h-4 w-4 shrink-0 text-acc-ink" />}
        <input
          value={data.title ?? ""}
          onChange={(e) => onUpdateTitle(e.target.value)}
          placeholder="Untitled document"
          aria-label="Document title"
          className="h-[34px] min-w-0 flex-[1_1_110px] truncate rounded-md bg-transparent px-2 text-[15px] font-semibold text-ink placeholder:text-ink3 hover:bg-raise focus:bg-raise"
        />

        <div className="flex shrink-0 items-center gap-0.5">
          <button type="button" onClick={() => api?.undo()} title="Undo (⌘Z)" aria-label="Undo" className="rn-btn rn-btn-quiet rn-btn-icon">
            <Undo2 aria-hidden />
          </button>
          <button type="button" onClick={() => api?.redo()} title="Redo (⌘⇧Z)" aria-label="Redo" className="rn-btn rn-btn-quiet rn-btn-icon">
            <Redo2 aria-hidden />
          </button>
        </div>

        <div data-menu-host className="relative shrink-0">
          <button
            type="button"
            onClick={() => setFormatOpen((o) => !o)}
            title="Content format (steers AI writes)"
            aria-haspopup="menu"
            aria-expanded={formatOpen}
            className="rn-btn max-w-[170px]"
          >
            <LayoutTemplate aria-hidden />
            <span className="truncate">{data.formatName || "Format"}</span>
            <ChevronDown aria-hidden className="!size-3" />
          </button>

          {formatOpen && (
            <Menu
              label="Content format"
              onClose={() => setFormatOpen(false)}
              className="absolute top-full right-0 z-50 mt-1.5 max-h-72 w-[250px] overflow-y-auto"
            >
              {formats.length === 0 && (
                <p className="px-2.5 py-2 text-[11px] text-ink2">
                  {!property ? "Select a property first." : (formatsProblem ?? "No formats yet.")}
                </p>
              )}
              {formats.map((format) => (
                <MenuChoice
                  key={format.id}
                  on={data.formatId === format.id || data.formatName === format.name}
                  label={format.name}
                  note={formatKind(format.type)}
                  icon={<FormatIcon format={format} />}
                  onPick={() => {
                    onUpdateFormat(format.id, format.name);
                    setFormatOpen(false);
                  }}
                />
              ))}
            </Menu>
          )}
        </div>

        <div role="group" aria-label="Download" className="flex shrink-0 items-center gap-1 text-ink2">
          <Download aria-hidden className="mr-0.5 h-3.5 w-3.5" />
          {["pdf", "docx", "md", "html"].map((format) => (
            <button
              key={format}
              type="button"
              onClick={() => onExport(format)}
              aria-label={`Download as ${format}`}
              title={`Download as ${format}`}
              className="h-7 rounded-md border border-line2 px-2 text-[11px] font-medium hover:border-acc hover:text-ink"
            >
              {format}
            </button>
          ))}
        </div>

        <button type="button" onClick={onClose} className="rn-btn ml-auto">
          <X aria-hidden /> Close
        </button>
      </header>

      {formatsProblem && (
        <ProblemLine onRetry={reloadFormats} className="shrink-0 border-b border-line bg-sunk py-2 pr-3 pl-4">
          {formatsProblem}
        </ProblemLine>
      )}

      <div className="flex min-h-0 flex-1">
        <div
          data-flow-start
          tabIndex={-1}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
        >
          <div className="max-w-[830px] pt-6 pr-10 pb-20 pl-4 max-[1060px]:pr-5 max-[1060px]:pl-2">
            <FlowEditor
              // `rev` moves when the words were replaced from outside (AI chat's edit taken in):
              // the editor reads its text once, so it starts again with the new text.
              key={`fs-${nodeId}-${data.rev ?? 0}`}
              full
              initialMarkdown={data.markdown ?? ""}
              onChange={onUpdateMarkdown}
              property={property}
              digest={data.digest}
              formatName={data.formatName}
              onApi={handleApi}
            />
            <PostPicture data={data} />
          </div>
        </div>

        <aside
          aria-label="Document checks"
          className="flex w-[366px] shrink-0 border-l border-line bg-panel max-[1060px]:w-[300px]"
        >
          <div role="tabpanel" id={`${panelId}-panel`} aria-labelledby={`${panelId}-${tab}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
            {tab === "seo" && <SeoPanel data={data} score={score} onAnalyze={onAnalyze} />}
            {tab === "links" && (
              // One property's links never show for another.
              <LinksPanel key={property} property={property} text={data.markdown ?? ""} title={data.title ?? ""} />
            )}
            {tab === "facts" && (
              <FactsPanel
                claims={data.factReport?.claims ?? null}
                hasMd={!!data.markdown?.trim()}
                onFactCheck={onFactCheck}
              />
            )}
          </div>

          <div
            role="tablist"
            aria-label="Checks"
            aria-orientation="vertical"
            onKeyDown={onTabKey}
            className="flex w-[58px] shrink-0 flex-col border-l border-line bg-sunk"
          >
            {CHECKS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`${panelId}-${key}`}
                aria-selected={tab === key}
                aria-controls={`${panelId}-panel`}
                tabIndex={tab === key ? 0 : -1}
                onClick={() => setTab(key)}
                className={`flex h-[62px] flex-col items-center justify-center gap-1.5 text-[11px] focus-visible:-outline-offset-2 ${
                  tab === key ? "bg-tint font-medium text-acc-ink" : "text-ink2 hover:text-ink"
                }`}
              >
                <Icon aria-hidden className="h-4 w-4" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </aside>
      </div>
    </section>
  );
}
