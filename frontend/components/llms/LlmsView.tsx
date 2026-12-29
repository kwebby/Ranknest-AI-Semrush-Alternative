"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BookOpen, CircleAlert, Code2, Globe, LoaderCircle, Map, PanelsLeftRight, type LucideIcon } from "lucide-react";
import { Blank, FOCUS, FixLink, Meter, Notice, Tick, ToolLinks, shortDate } from "@/components/carousels/parts";
import { fixFor } from "@/components/carousels/refusal";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { useProperty } from "@/components/providers/PropertyProvider";
import { SiteInput } from "@/components/settings/primitives";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Frame } from "@/components/v2/Frame";
import { PageTools, usePageTitle } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { LLMS_LINKS } from "./links";
import { LlmsEditor } from "./LlmsEditor";
import { LlmsModelPicker, type LlmsModelChoice } from "./LlmsModelPicker";
import { LlmsPreview } from "./LlmsPreview";
import { normalizeDomain } from "./llms-txt";
import { FILE_NAME, FROM, buildFile, download, type FileKind } from "./outline";
import type { LlmsResult, LlmsSource } from "./types";
import { useLlms } from "./useLlms";

/**
 * /ai/llms-txt/new makes llms.txt and llms-full.txt for a site, and /ai/llms-txt/<id> opens a file that
 * was already made (`savedId`).
 *
 * Only Generate starts anything. Opening either page, and changing the view, the file or the page that's
 * marked, only reads. Edits here change what Copy and Download give, and aren't saved to the file.
 */

const VIEWS = ["split", "code", "read"] as const;

const SOURCES: { key: LlmsSource; label: string; icon: LucideIcon | null; hint: string }[] = [
  { key: "crawl", label: "Live crawl", icon: Globe, hint: "Discover URLs by crawling the site (crawl4ai)" },
  { key: "sitemap", label: "Sitemap URL", icon: Map, hint: "Read URLs from a sitemap you specify" },
  { key: "gsc", label: "GSC sitemaps", icon: null, hint: "Use the sitemaps submitted to Search Console" },
];

const MAX_PAGES = [50, 120, 300, 500, 1000, 2000];

export function LlmsView({ savedId }: { savedId?: string } = {}) {
  const { properties, selected, connected, loading: propertiesLoading } = useProperty();
  const { result, loading, progress, error, refusal, generate, patch, load } = useLlms();

  const [source, setSource] = useState<LlmsSource>("crawl");
  const [domainInput, setDomainInput] = useState<string | null>(null);
  const [sitemapInput, setSitemapInput] = useState<string | null>(null);
  const [maxPages, setMaxPages] = useState(120);
  const [useAi, setUseAi] = useState(true);
  const [aiModel, setAiModel] = useState<LlmsModelChoice>({ provider: null, model: "" });
  const [loadingSaved, setLoadingSaved] = useState(!!savedId);

  // /ai/llms-txt/[id] opens an existing file rather than the generator.
  useEffect(() => {
    if (!savedId) return;
    void (async () => {
      try {
        const res = (await fetch(`/api/llms/saved?id=${encodeURIComponent(savedId)}`, {
          cache: "no-store",
        }).then((r) => r.json())) as { found?: boolean; doc?: LlmsResult };
        if (res.found && res.doc) {
          load(res.doc);
        }
      } catch {
        /* said below: it couldn't be opened */
      } finally {
        setLoadingSaved(false);
      }
    })();
  }, [savedId, load]);

  const propertyDomain = useMemo(() => (selected ? normalizeDomain(selected.siteUrl) : ""), [selected]);
  const domain = domainInput ?? propertyDomain;
  const sitemapUrl = sitemapInput ?? (domain ? `https://${domain}/sitemap.xml` : "");
  // Two properties can have the same domain (sc-domain:x and https://x/), each with its own brand voice.
  // So it's the selected one, or the only one, and never just the first.
  const matchedProperty = useMemo(() => {
    const same = properties.filter((p) => normalizeDomain(p.siteUrl) === normalizeDomain(domain));
    return same.find((p) => p.siteUrl === selected?.siteUrl) ?? (same.length === 1 ? same[0] : undefined);
  }, [properties, selected, domain]);
  // Their sitemaps come from Search Console, so the domain has to be one of the user's sites there.
  const needsSite = source === "gsc" && !matchedProperty;
  const canRun = !needsSite && !!(source === "sitemap" ? sitemapUrl.trim() : normalizeDomain(domain));

  const run = () => {
    const clean = normalizeDomain(domain);
    if (!canRun) return;
    void generate({
      source,
      domain: clean,
      siteUrl: matchedProperty?.siteUrl ?? null,
      sitemapUrl: source === "sitemap" ? sitemapUrl.trim() : undefined,
      maxPages,
      useAi,
      aiProvider: aiModel.provider ?? undefined,
      aiModel: aiModel.model || undefined,
    });
  };

  const pct = progress && progress.total ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;

  const fix = refusal ? fixFor(error) : null;

  usePageTitle(savedId && result ? `llms.txt: ${result.domain}` : null);
  const [view, setView] = useViewParam(VIEWS, "split");
  const [kind, setKind] = useState<FileKind>("txt");
  const [sel, setSel] = useState<string | null>(null);

  const ask = result ? `How can I improve the llms.txt for ${result.domain}?` : "Which pages should my llms.txt list first?";
  const tools = (
    <PageTools
      views={
        savedId && result
          ? [
              { value: "split", label: "Side by side", icon: PanelsLeftRight },
              { value: "code", label: "Code", icon: Code2 },
              { value: "read", label: "Readable", icon: BookOpen },
            ]
          : undefined
      }
      view={view}
      onView={setView}
      onExport={result ? () => download(buildFile(result, kind), FILE_NAME[kind]) : undefined}
      exportLabel={`Download ${FILE_NAME[kind]}`}
      ask={ask}
    />
  );

  // A new file always opens beside its editor. The other views are for a saved one.
  const shown = savedId ? view : "split";
  // It fills what's left of the window. In a short one, the page scrolls instead of squashing it.
  const workspace = result && (
    <div className="flex min-h-0 flex-[1_0_400px] gap-3">
      {shown === "split" && (
        <div className="flex min-h-0 min-w-72 flex-1 flex-col gap-3 overflow-y-auto">
          <LlmsEditor result={result} patch={patch} sel={sel} onPick={setSel} />
        </div>
      )}
      <LlmsPreview result={result} kind={kind} onKind={setKind} read={shown === "read"} sel={sel} onPick={setSel} jump={shown !== "split"} />
    </div>
  );

  if (savedId) {
    const made = result && shortDate(result.generatedAt);
    return (
      <>
        {tools}
        <Frame
          title={
            result ? (
              <span className="flex flex-wrap items-center gap-x-1.5">
                llms.txt for <Site site={result.domain} wrap />
              </span>
            ) : (
              "LLMs.txt Generator"
            )
          }
          meta={
            result && (
              <span className="tabular-nums">
                {`${made ? `Made ${made}` : "Made"} from ${FROM[result.source] ?? result.source}. ${result.fetched.toLocaleString("en-US")} of ${result.totalUrls.toLocaleString("en-US")} URLs read.${result.aiEnhanced ? " AI summary." : ""}`}
              </span>
            )
          }
          tabs={<ToolLinks label="LLMs.txt pages" links={LLMS_LINKS} />}
          className="text-xs"
        >
          {workspace ||
            (loadingSaved ? (
              <Blank icon={LoaderCircle} role="status">
                <p>Opening the saved file…</p>
              </Blank>
            ) : (
              <Blank icon={CircleAlert} title="This file couldn't be opened" role="alert">
                <p>It may have been replaced by a newer version, or deleted.</p>
                <Link href="/ai/llms-txt" className="rn-btn rn-btn-pri">
                  See all your files
                </Link>
              </Blank>
            ))}
        </Frame>
      </>
    );
  }

  return (
    <>
      {tools}
      <Frame
        title="New llms.txt"
        subtitle="Generate a spec-compliant llms.txt (and llms-full.txt) that maps your best pages for AI assistants."
        tabs={<ToolLinks label="LLMs.txt pages" links={LLMS_LINKS} current="/ai/llms-txt/new" />}
        className="text-xs"
      >
        <section aria-label="New file" className="flex flex-col gap-3 rounded-lg border border-line bg-panel p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="rn-label min-w-48 flex-1">
              Domain
              <SiteInput value={domain} onChange={(e) => setDomainInput(e.target.value)} placeholder="example.com" />
            </label>
            <label className="rn-label w-28">
              Max pages
              <select value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))} className="rn-in">
                {MAX_PAGES.map((n) => (
                  <option key={n} value={n}>
                    {n === 2000 ? "Max" : n}
                  </option>
                ))}
              </select>
            </label>
            <Tick checked={useAi} onChange={(e) => setUseAi(e.target.checked)} className="h-8 !items-center">
              AI summary
            </Tick>
            <button type="button" onClick={run} disabled={loading || !canRun} aria-describedby={needsSite && !propertiesLoading ? "needs-site" : undefined} className="rn-btn rn-btn-pri">
              {loading && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {loading ? "Generating…" : "Generate"}
            </button>
          </div>

          <LlmsModelPicker value={aiModel} onChange={setAiModel} disabled={!useAi} />

          <div role="group" aria-label="URL source" className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden className="mr-1 text-ink2">
              URL source
            </span>
            {SOURCES.map((s) => {
              const Icon = s.icon;
              const off = s.key === "gsc" && !connected;
              return (
                // On a wrapper, because a button that's off shows no tooltip in some browsers.
                <span key={s.key} title={off ? "Connect Search Console first" : s.hint}>
                  <button type="button" aria-pressed={source === s.key} disabled={off} onClick={() => setSource(s.key)} className={`rn-chip ${FOCUS}`}>
                    {Icon ? (
                      <Icon aria-hidden />
                    ) : (
                      <span aria-hidden className="flex">
                        <BrandIcon name="google" size={16} showTitle={false} />
                      </span>
                    )}
                    {s.label}
                  </button>
                </span>
              );
            })}
            <span className="ml-1 text-[11px] text-ink2">{SOURCES.find((s) => s.key === source)?.hint}</span>
          </div>

          {needsSite && !propertiesLoading && (
            <p id="needs-site" role="status" className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <StatusMark tone="mid" wrap>
                {normalizeDomain(domain)
                  ? `GSC sitemaps only work for a site you've connected, and ${normalizeDomain(domain)} isn't one. Change the domain, connect it, or choose another source.`
                  : "GSC sitemaps only work for a site you've connected. Add its domain, or choose another source."}
              </StatusMark>
              <FixLink fix="sites" />
            </p>
          )}

          {source === "sitemap" && (
            <SiteInput value={sitemapUrl} onChange={(e) => setSitemapInput(e.target.value)} aria-label="Sitemap URL" placeholder="https://example.com/sitemap.xml" />
          )}
        </section>

        {loading && (
          <section aria-label="Progress" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span role="status" className="flex items-center gap-2 font-medium text-ink">
                <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> {progress?.phase ?? "Starting…"}
              </span>
              <span className="text-ink2 tabular-nums">
                {progress?.total ? `${progress.done}/${progress.total} pages` : ""}
                {pct != null ? ` · ${pct}%` : ""}
              </span>
            </div>
            <Meter live label={progress?.phase ?? "Starting"} value={pct} />
          </section>
        )}

        {error && (
          <Notice role="alert" actions={fix && <FixLink fix={fix} />}>
            <StatusMark tone="bad" wrap>
              {refusal ? `Couldn't generate the file. ${refusal}` : `Generation failed: ${error}. Check the source/URL and try again.`}
            </StatusMark>
          </Notice>
        )}

        {/* Before the first run the page would otherwise be a form floating in white space. */}
        {!loading && !result && <WhatYouGet />}

        {workspace}
      </Frame>
    </>
  );
}

/** The two files' shapes, with made-up lines. */
const SHAPES: { name: string; lines: string[]; note: string }[] = [
  {
    name: "llms.txt",
    lines: [
      "# Site name",
      "",
      "> One sentence about the site",
      "",
      "## Guides",
      "- [Page title](link): what it covers",
      "- [Page title](link): what it covers",
      "",
      "## Optional",
      "- [Page title](link): good to have",
    ],
    note: "The index: your site summary and the pages worth reading, grouped by section. Goes at the root of your domain.",
  },
  {
    name: "llms-full.txt",
    lines: ["# Site name", "", "> One sentence about the site", "", "---", "", "# Page title", "Source: link", "", "An excerpt of the page itself"],
    note: "The long form — the same index plus an excerpt of each page, for assistants that can take the whole thing in one read.",
  },
];

function WhatYouGet() {
  return (
    <section aria-labelledby="llms-what" className="flex flex-col gap-3 pt-1">
      <div className="max-w-[100ch]">
        <h2 id="llms-what" className="font-semibold text-ink">
          Two files, generated from your live site
        </h2>
        <p className="mt-0.5 text-ink2">
          Pick a URL source above and hit Generate. Every page is fetched, titled, grouped into sections and ranked, so an assistant reading your
          site gets a map instead of guessing.
        </p>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] items-start gap-3">
        {SHAPES.map((shape) => (
          <figure key={shape.name}>
            <figcaption className="mb-1.5 text-[11px] leading-4 text-ink2">{shape.name}</figcaption>
            <div className="border border-line bg-panel">
              <div className="bg-sunk py-3 font-mono text-xs leading-5 text-ink">
                {shape.lines.map((line, i) => (
                  <div key={i} className="grid grid-cols-[36px_minmax(0,1fr)] gap-3 pr-4">
                    <span aria-hidden className="text-right text-ink3 select-none">
                      {i + 1}
                    </span>
                    <span className="min-h-5 truncate">{line}</span>
                  </div>
                ))}
              </div>
              <p className="border-t border-line px-4 py-3 text-ink2">{shape.note}</p>
            </div>
          </figure>
        ))}
      </div>
      <p className="text-ink2">
        Everything you generate is saved.{" "}
        <Link href="/ai/llms-txt" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
          See all your files
        </Link>
        .
      </p>
    </section>
  );
}
