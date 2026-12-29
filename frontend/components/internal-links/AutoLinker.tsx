"use client";

import { useEffect, useRef, useState } from "react";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import type { Block } from "@blocknote/core";
import { Check, Copy, ExternalLink, FileText, Globe, LoaderCircle, RotateCcw, Sparkles, Square, Target } from "lucide-react";
import { useIsDark } from "@/components/graph/useIsDark";
import { SiteInput } from "@/components/settings/primitives";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Segmented, type SegmentedOption } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { AUTOLINK_FATAL, AUTOLINK_MIN_TEXT, type AutolinkReason } from "@/lib/internal-links/autolink";
import { noteSiteError } from "@/lib/siteData";
import { NoticeBar } from "./AutolinkNotice";
import { DEMO_NOTICE, KEY_REFUSED, KEYWORD_ONLY, emptyScan, keywordNotice, reasonNotice, scanNotice, siteRefused, type AutolinkNotice, type ScanStats } from "./autolinkCopy";
import { existingLinksOf, hasLinkNode, inlineText, linkRanges, linkifyNodes, loneUrl, type AutoLink, type InlineNode } from "./autolinkSplice";
import InboundLinker, { type InboundHint } from "./InboundLinker";
import { short } from "./address";
import { FOCUS, Panel, TEXT_BUTTON } from "./parts";
import { PictureToolbar } from "@/lib/pictures/editor/PictureToolbar";
import { articlePictures, editorFile, hideAddresses, realInMarkdown } from "./pictures";
import { keptAddressesExtension, useKeptAddresses } from "./useKeptAddresses";

/**
 * The "AI Auto-Link" tab, two modes:
 *
 *  - Add links to an article: paste (or import) an article, then walk it paragraph by paragraph
 *    asking the Knowledge Base for matching pages and splicing real links into the BlockNote
 *    document (POST /api/internal-links/autolink, one paragraph per request).
 *  - Link to a page: links TO one page (an orphan) from paragraphs on the site's other pages
 *    (InboundLinker). The Orphans tab's AI-link button opens this mode on that page.
 *
 * Loaded via next/dynamic
 * with ssr:false — BlockNote touches `document` at module scope.
 *
 * Paragraphs are sent one at a time (not batched) so the scan line can show real
 * progress, and the small sleeps keep the editor responsive while it rewrites.
 *
 * A URL pasted into the import box is imported
 * before the scan, which would otherwise read the built-in sample; the run asks
 * first and names the AI it spends on; and when nothing is added the tab says why (no Knowledge
 * Base, no embeddings key, the model failing…) instead of falling back to its empty state.
 *
 * SAFETY: an article can be anyone's text, so no picture, sound or video in it is loaded unless it's
 * the app's own. Blocks go in through `hideAddresses`, the editor has `keptAddressesExtension`, `useKeptAddresses`,
 * `resolveFileUrl` and `PictureToolbar`, and Markdown comes out through `realInMarkdown`. Keep all of them (lib/pictures/editor).
 */

interface AddedLink extends AutoLink {
  para: string;
  /** In a paragraph that already had a link: why the AI judged one more clearly relevant. */
  reason?: string;
}

interface Readiness {
  ready: boolean;
  reason?: AutolinkReason;
  detail?: string;
  search?: "hybrid" | "keyword";
  ai: { ready: boolean; label: string };
}

interface ParagraphAnswer {
  links?: (AutoLink & { reason?: string })[];
  reason?: AutolinkReason;
  detail?: string;
  proposed?: number;
  search?: "hybrid" | "keyword";
  /** The embeddings key is set but was refused: the rest of the scan asks for keyword search only. */
  keyRefused?: boolean;
}

type Ask = {
  calls: number;
  linked: number;
  label: string;
  title: string;
  sample: boolean;
  keywordOnly: boolean;
  /** The imported page's address, while the editor still holds it: never offered as a link target. */
  exclude: string | null;
};

/** Every page the article links to now: a paragraph that has a link never gets a second link to one of them. */
const linkedUrls = (doc: Block[]): string[] => [...new Set(doc.flatMap((b) => existingLinksOf(inline(b)).map((l) => l.url)))];

/** Property keys are `sc-domain:example.com` or a full URL: the bare host, for messages. */
const siteOf = (property: string | null): string => {
  if (!property) return "";
  try {
    return new URL(property.startsWith("http") ? property : `https://${property.replace(/^sc-domain:/, "")}`).host.replace(/^www\./, "");
  } catch {
    return property;
  }
};

const inline = (block: Block): InlineNode[] => (Array.isArray(block?.content) ? (block.content as unknown as InlineNode[]) : []);

const SAMPLE = `# How to grow your email list

Building an engaged audience starts with capturing the right subscribers. A well-timed popup and a clear value proposition go a long way.

Once people are on your list, segmentation lets you send the right message to the right person. Pair that with automation and you can nurture subscribers on autopilot.

Don't forget deliverability — even the best campaign fails if it lands in spam. Warm up your domain and keep your list clean.`;

const MODES: SegmentedOption<"article" | "inbound">[] = [
  { value: "article", label: "Add links to an article", icon: FileText },
  { value: "inbound", label: "Link to a page", icon: Target },
];

const resolveFileUrl = async (address: string) => editorFile(address);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long a new link is highlighted. */
const FRESH_MS = 2600;
/** A URL inside a CSS attribute selector's quotes. */
const cssString = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
const docTexts = (doc: Block[]): string[] => doc.map((b) => inlineText(inline(b)));

export default function AutoLinker({
  orphans = [],
  seedUrl = null,
  target = null,
  pages = [],
  hints = [],
  property = null,
  demo = false,
}: {
  /**
   * The site of the report on screen, never the sidebar's: its orphan pages and its Knowledge Base
   * must be the same site's. null for the demo, or before a report's site is known.
   */
  property?: string | null;
  /** The demo report: its pages are sample data, so nothing is linked or spent for them. */
  demo?: boolean;
  orphans?: { url: string; title: string }[];
  /** Import this page into the editor on open (the Pages tab's "Auto-link"). */
  seedUrl?: string | null;
  /** Open in "Link to a page" mode on this page (the Orphans tab's AI-link button). */
  target?: string | null;
  /** Every page of the report, for "Link to a page"'s page list. */
  pages?: { url: string; title: string }[];
  /** The report's own "add a link from X to Y" suggestions: extra paragraphs for "Link to a page". */
  hints?: InboundHint[];
}) {
  const site = siteOf(property);
  const [keptAddresses] = useState(keptAddressesExtension);
  const editor = useCreateBlockNote({ resolveFileUrl, extensions: [keptAddresses] });
  useKeptAddresses(editor);

  const [mode, setMode] = useState<"article" | "inbound">(target ? "inbound" : "article");
  const isDark = useIsDark();
  const [url, setUrl] = useState("");
  /** The address the editor's article came from (where it landed): never offered as a link target. */
  const [importedUrl, setImportedUrl] = useState<string | null>(null);
  /** What was typed when it was imported: a different address in the box is imported before a scan. */
  const [importedFrom, setImportedFrom] = useState<string | null>(null);
  /** The imported page's title, for the ask ("Auto-link “…” with AI?"). */
  const [importedTitle, setImportedTitle] = useState("");
  const [fetching, setFetching] = useState(false);
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState("");
  const [added, setAdded] = useState<AddedLink[]>([]);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<AutolinkNotice | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [stopping, setStopping] = useState(false);
  /** Pages just linked by the scan: their links glow for a moment, so the user sees each one land. */
  const [fresh, setFresh] = useState<string[]>([]);
  const stopRef = useRef(false);
  /** The paragraph request in flight: Stop (and leaving the tab) aborts it, and the model call with it. */
  const inflight = useRef<AbortController | null>(null);
  const sampleRef = useRef<string>("");
  /** How the editor read right after an import: once it no longer starts so, the import is stale. */
  const importedHead = useRef("");

  /** The page's title when it was imported, null when it was not. */
  async function importArticle(from?: string): Promise<string | null> {
    const typed = (from ?? url).trim();
    if (!/^https?:\/\//i.test(typed)) {
      setError("Enter a full URL (https://…)");
      return null;
    }
    if (from) setUrl(from);
    setFetching(true);
    setError("");
    setNotice(null);
    setAdded([]);
    try {
      const res = await fetch("/api/internal-links/article", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: typed }),
      });
      const json = (await res.json().catch(() => ({}))) as { markdown?: string; error?: string; message?: string; url?: string; title?: string };
      if (json.error || !json.markdown) {
        throw new Error(json.error === "kept_out" && json.message ? json.message : json.error === "not_public" ? "That address isn't a public web page, so it can't be imported." : "Couldn't fetch that page's content.");
      }
      const blocks = hideAddresses(await editor.tryParseMarkdownToBlocks(json.markdown));
      if (blocks.length) editor.replaceBlocks(editor.document, blocks);
      importedHead.current = docTexts(editor.document).join("\n").slice(0, 200);
      // "Post title • Site name" → "Post title".
      const title = (json.title || "").replace(/\s+[|•·–—-]\s+[^|•·–—-]+$/, "").trim();
      setImportedUrl(json.url || typed);
      setImportedFrom(typed);
      setImportedTitle(title);
      return title;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setFetching(false);
    }
  }

  /**
   * The paragraphs a scan sends: prose blocks of 40+ characters. One that already has a link is
   * sent too: it gets one more link at most, only when the
   * AI judges it clearly relevant — the server holds it to that.
   */
  function eligibleBlocks() {
    const out: Block[] = [];
    let linked = 0;
    let shortOnes = 0;
    for (const b of editor.document) {
      if (b.type !== "paragraph") continue;
      const nodes = inline(b);
      const text = inlineText(nodes).trim();
      if (!text) continue;
      if (text.length < AUTOLINK_MIN_TEXT) shortOnes++;
      else {
        out.push(b);
        if (hasLinkNode(nodes)) linked++;
      }
    }
    return { blocks: out, linked, shortOnes };
  }

  /** "Auto-link with AI": import what the box (or a lone pasted link) names, check, then ask. */
  async function startAutoLink() {
    setError("");
    setNotice(null);
    if (demo) return void setNotice(DEMO_NOTICE);
    if (!property) return void setNotice(reasonNotice("no_property"));

    // An import the user has since replaced (pasted their own text over it) is forgotten: its
    // title and address would be the wrong article's, and its URL still in the box must not be
    // imported again over their text.
    const stale = !!importedFrom && !docTexts(editor.document).join("\n").startsWith(importedHead.current);
    let typed = url.trim();
    if (stale) {
      setImportedFrom(null);
      setImportedUrl(null);
      setImportedTitle("");
      importedHead.current = "";
      if (typed === importedFrom) {
        setUrl("");
        typed = "";
      }
    }
    const fromImport = stale ? null : importedFrom;

    // With a link pasted into the box and then this button, a scan would walk the
    // sample article instead, because only Fetch reads the box. Import it first.
    const pasted = loneUrl(docTexts(editor.document));
    // State set by an import here is not visible in this call yet: carry its title along.
    let justImported: string | null = null;
    let importedNow: string | null = null;
    const toImport = typed && typed !== fromImport ? typed : !typed && pasted ? pasted : null;
    if (toImport) {
      justImported = await importArticle(toImport);
      if (justImported === null) return;
      importedNow = toImport;
    }

    const { blocks, linked, shortOnes } = eligibleBlocks();
    if (!blocks.length) return void setNotice(scanNotice({ ...emptyScan(), shortSkipped: shortOnes }, site));

    setChecking(true);
    try {
      const readiness = (await fetch(`/api/internal-links/autolink?property=${encodeURIComponent(property)}`, { cache: "no-store" }).then((r) =>
        r.json(),
      )) as Readiness;
      if (siteRefused(readiness.reason, readiness.detail)) noteSiteError("unknown_property", property);
      if (!readiness.ready) return void setNotice(reasonNotice(readiness.reason ?? "no_ai", { site, detail: readiness.detail }));
      const sample = !!sampleRef.current && docTexts(editor.document).join("\n") === sampleRef.current;
      // The page's own title when it was imported; else the article's H1 (never a "Table of contents").
      const h1 = editor.document.find((b) => b.type === "heading" && (b.props as { level?: number })?.level === 1);
      const title = (sample ? "" : justImported !== null ? justImported : fromImport ? importedTitle : h1 ? inlineText(inline(h1)) : "").trim();
      // Where the import landed is only known after a render; the typed address stands in until then
      // (the server matches either spelling).
      const exclude = importedNow ?? (fromImport ? importedUrl : null);
      setAsk({ calls: blocks.length, linked, label: readiness.ai.label, title, sample, keywordOnly: readiness.search === "keyword", exclude });
    } catch {
      setError("Couldn't check your Knowledge Base and AI model. Try again.");
    } finally {
      setChecking(false);
    }
  }

  async function runScan(run: Ask) {
    setAsk(null);
    setStopping(false);
    const { blocks, linked, shortOnes } = eligibleBlocks();
    const stats: ScanStats = { ...emptyScan(), eligible: blocks.length, linkedEligible: linked, shortSkipped: shortOnes };
    let keywordOnly = false;
    // A refused key is tried once per scan: every later paragraph goes straight to keyword search.
    let keyRefused = false;
    stopRef.current = false;
    setScanning(true);
    setError("");
    setNotice(null);
    setAdded([]);
    setDone(0);
    setTotal(blocks.length);

    let failedInARow = 0;
    for (const original of blocks) {
      if (stopRef.current) {
        stats.stopped = true;
        break;
      }
      // The user may have edited it while earlier paragraphs were linked: take it as it is now.
      const block = editor.getBlock(original.id);
      setDone(stats.read + 1);
      const nodes = block ? inline(block) : [];
      const text = inlineText(nodes);
      setCurrent(text.slice(0, 90));
      if (!block || text.trim().length < AUTOLINK_MIN_TEXT) {
        stats.read++;
        continue;
      }
      // A paragraph with a link says where its links are, and what the whole article links to now
      // (links this scan added included), so the server can hold it to one more, clearly relevant.
      const existing = existingLinksOf(nodes);
      let answer: ParagraphAnswer;
      const ctl = new AbortController();
      inflight.current = ctl;
      try {
        const res = await fetch("/api/internal-links/autolink", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctl.signal,
          body: JSON.stringify({
            property,
            text,
            exclude: run.exclude,
            title: run.title || undefined,
            // Every page the article links to now, the links this scan added included: one link per page.
            articleLinks: linkedUrls(editor.document),
            ...(existing.length ? { links: existing } : {}),
            ...(keyRefused ? { keywordOnly: true } : {}),
          }),
        });
        // A refusal comes with its reason: the scan stops and says so.
        const json = (await res.json().catch(() => null)) as ParagraphAnswer | null;
        answer = json && (res.ok || json.reason) ? json : { reason: "ai_failed", detail: `the server answered ${res.status}` };
        if (siteRefused(answer.reason, answer.detail)) noteSiteError("unknown_property", property);
      } catch {
        if (ctl.signal.aborted) {
          stats.stopped = true;
          break;
        }
        answer = { reason: "ai_failed", detail: "the app's server could not be reached" };
      } finally {
        inflight.current = null;
      }
      stats.read++;
      if (answer.search === "keyword") keywordOnly = true;
      if (answer.keyRefused) keyRefused = true;
      const links = answer.links ?? [];
      const spliced = links.length ? linkifyNodes(nodes, links) : null;
      if (spliced) {
        editor.updateBlock(block, { content: spliced as never });
        // Two anchors on the same words: only the first is placed, and only placed links are listed.
        const hrefs = new Set(linkRanges(text, links, existing).map((r) => r.url));
        const placed = links.filter((l) => hrefs.has(l.url));
        stats.added += placed.length;
        if (existing.length) stats.addedInLinked += placed.length;
        setAdded((prev) => [...prev, ...placed.map((l) => ({ ...l, para: text.slice(0, 130) }))]);
        // One link per page per article, so the address names the new link alone.
        const urls = placed.map((l) => l.url);
        setFresh((prev) => [...prev, ...urls]);
        setTimeout(() => setFresh((prev) => prev.filter((u) => !urls.includes(u))), FRESH_MS);
        failedInARow = 0;
      } else {
        const reason = answer.reason ?? "no_match";
        stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
        stats.dropped += answer.proposed ?? 0;
        failedInARow = reason === "ai_failed" ? failedInARow + 1 : 0;
        // What fails one paragraph this way fails them all: stop before spending more.
        if (AUTOLINK_FATAL.has(reason) || failedInARow >= 2) {
          stats.fatal = { reason, detail: answer.detail };
          break;
        }
      }
      await sleep(60);
    }

    setScanning(false);
    setStopping(false);
    setCurrent("");
    const outcome = scanNotice(stats, site);
    // Keyword search only is said with the outcome, not instead of it.
    const how = keyRefused ? KEY_REFUSED : keywordOnly ? KEYWORD_ONLY : "";
    setNotice(how && !stats.fatal ? { ...outcome, text: `${outcome.text} ${how}`, action: outcome.action ?? keywordNotice().action } : outcome);
  }

  async function copyMarkdown() {
    const md = realInMarkdown(await editor.blocksToMarkdownLossy(hideAddresses(editor.document)));
    navigator.clipboard?.writeText(md);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  }

  // Leaving the tab mid-scan stops it: the paragraph in flight is aborted and no more are sent.
  useEffect(
    () => () => {
      stopRef.current = true;
      inflight.current?.abort();
    },
    [],
  );

  useEffect(() => {
    void (async () => {
      const blocks = hideAddresses(await editor.tryParseMarkdownToBlocks(SAMPLE));
      if (blocks.length) editor.replaceBlocks(editor.document, blocks);
      // What the untouched sample reads as, so the ask can say "this is the sample".
      sampleRef.current = docTexts(editor.document).join("\n");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (seedUrl) void importArticle(seedUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedUrl]);

  useEffect(() => {
    if (target) setMode("inbound");
  }, [target]);

  const pct = total ? Math.round((done / total) * 100) : 0;
  const busy = fetching || checking || scanning;

  const modeSwitch = (
    <Segmented label="What to link" options={scanning ? MODES.map((m) => ({ ...m, disabled: true })) : MODES} value={mode} onChange={setMode} className="self-start" />
  );

  if (mode === "inbound") {
    return (
      <>
        {modeSwitch}
        <InboundLinker property={property} demo={demo} site={site} pages={pages} orphans={orphans} hints={hints} initialTarget={target} />
      </>
    );
  }

  return (
    <>
      {modeSwitch}
      <div className="grid items-start gap-3 min-[1280px]:grid-cols-[minmax(0,1fr)_280px]">
        <section aria-label="Article" className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel text-xs text-ink">
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-2 pl-4">
            <form
              className="flex min-w-60 flex-[1_1_240px] items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void importArticle();
              }}
            >
              <div className="min-w-0 flex-1">
                <SiteInput
                  value={url}
                  ready={/^https?:\/\//i.test(url.trim())}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="Paste a blog URL to import…"
                  aria-label="Article URL to import"
                  inputMode="url"
                />
              </div>
              <button type="submit" disabled={busy} className="rn-btn">
                {fetching ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Globe aria-hidden />} Fetch
              </button>
            </form>
            {scanning ? (
              <button
                type="button"
                onClick={() => {
                  // At once: the paragraph in flight is aborted (its model call with it), none is sent after.
                  stopRef.current = true;
                  setStopping(true);
                  inflight.current?.abort();
                }}
                disabled={stopping}
                className="rn-btn"
              >
                {stopping ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Square aria-hidden className="fill-current" />}
                {stopping ? "Stopping…" : "Stop"}
              </button>
            ) : (
              <button type="button" onClick={() => void startAutoLink()} disabled={busy} className="rn-btn rn-btn-pri">
                {checking || fetching ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Sparkles aria-hidden />}
                Auto-link with AI
              </button>
            )}
            <button type="button" onClick={copyMarkdown} disabled={scanning} title="Copy the linked article as markdown" className="rn-btn">
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? "Copied" : "Copy"}
            </button>
          </div>

          {scanning && (
            <div className="flex flex-col gap-1.5 border-b border-line bg-sunk px-4 py-2" role="status">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate">Scanning: {current || "…"}</span>
                <span className="shrink-0 text-ink2">
                  {done}/{total}
                </span>
              </div>
              <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-acc transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}

          {error && <NoticeBar notice={{ tone: "error", text: error }} />}
          {notice && !scanning && <NoticeBar notice={notice} />}

          <div className={`il-autolink min-h-[360px] py-3 ${scanning ? "il-scanning" : ""}`}>
            <BlockNoteView editor={editor} theme={isDark ? "dark" : "light"} formattingToolbar={false}>
              <PictureToolbar pictures={articlePictures} />
            </BlockNoteView>
          </div>

          <style>
            {
              ".il-autolink .bn-container{--bn-font-family:inherit}.il-autolink .bn-editor{background:transparent;color:var(--ink);font-size:13px;transition:opacity .3s ease}.il-autolink [data-content-type=heading]{--level:20px!important}.il-autolink [data-content-type=heading][data-level]{--level:14px!important}.il-autolink [data-content-type=heading][data-level=\"1\"]{--level:20px!important}.il-autolink [data-content-type=heading][data-level=\"2\"]{--level:16px!important}.il-scanning .bn-editor{opacity:.6}@media (prefers-reduced-motion:reduce){.il-autolink .bn-editor{transition:none}}" +
                // Links in the editor look like links (the app's reset leaves them as body text): the
                // scan's links were there but read as plain words — "it didn't add any link" (V2b).
                ".il-autolink .bn-editor a{color:var(--acc-ink);text-decoration:underline;text-underline-offset:3px;font-weight:600;border-radius:3px}@keyframes ilnew{0%,45%{background:var(--tint)}100%{background:transparent}}"
            }
          </style>
          {fresh.length > 0 && (
            <style>
              {`${fresh.map((u) => `.il-autolink .bn-editor a[href="${cssString(u)}"]`).join(",")}{animation:ilnew ${FRESH_MS}ms ease-out}` +
                `@media (prefers-reduced-motion:reduce){${fresh.map((u) => `.il-autolink .bn-editor a[href="${cssString(u)}"]`).join(",")}{animation:none;background:var(--tint)}}`}
            </style>
          )}
        </section>

        <div className="flex min-w-0 flex-col gap-3">
          <Panel title="Links added" extra={<span className="pr-2 text-ink2">{added.length}</span>}>
            <div className="max-h-[480px] overflow-y-auto">
              {scanning && added.length === 0 && (
                <p className="flex items-center gap-2 px-4 py-3 text-ink2">
                  <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" /> Analyzing each paragraph against your Knowledge Base…
                </p>
              )}
              {!scanning && added.length === 0 && (
                <p className="px-4 py-3 text-ink2">
                  Paste your blog (or import it by URL), then <strong className="font-semibold text-ink">Auto-link with AI</strong>. It reads each paragraph, finds matching pages in your
                  Knowledge Base, and inserts natural internal links — reviewed here. It asks before it uses your AI model.
                </p>
              )}
              <ul>
                {added.map((l, i) => (
                  <li key={i} className="flex flex-col gap-1 border-line px-4 py-2.5 not-first:border-t">
                    <span className="[overflow-wrap:anywhere]">
                      <span className="font-medium text-acc-ink">{l.anchor}</span> <span className="text-ink2">links to</span>{" "}
                      {/* An AI model picked the page, so its icon may not make the app contact the site. */}
                      <a href={l.url} target="_blank" rel="noreferrer" title={l.url} className={`font-medium hover:underline ${FOCUS}`}>
                        <SiteIcon site={l.url} size={14} untrusted className="mr-1" />
                        {short(l.url)} <ExternalLink aria-hidden className="inline size-3 align-[-1px]" />
                      </a>
                    </span>
                    <span className="truncate text-[11px] text-ink2">…{l.para}…</span>
                    {l.reason && (
                      <span className="text-[11px] leading-4 text-ink2">
                        <span className="font-medium text-ink">Already had a link — added because:</span> {l.reason}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {!scanning && added.length > 0 && (
                <div className="border-t border-line p-2">
                  <button type="button" onClick={() => setAdded([])} className="rn-btn rn-btn-quiet rn-btn-sm">
                    <RotateCcw aria-hidden /> Clear review
                  </button>
                </div>
              )}
            </div>
          </Panel>

          {orphans.length > 0 && (
            <Panel title="Orphan pages" extra={<span className="pr-2 text-ink2">{orphans.length}</span>}>
              <div className="max-h-[300px] overflow-y-auto p-2">
                <p className="px-2 pb-1.5 pt-0.5 text-[11px] leading-4 text-ink2">
                  Pages with no internal links pointing to them. Click one to load its content and add links from it — or switch to{" "}
                  <button type="button" onClick={() => setMode("inbound")} className={TEXT_BUTTON}>
                    Link to a page
                  </button>{" "}
                  to find pages that can link to it.
                </p>
                {orphans.map((o) => (
                  <button key={o.url} type="button" onClick={() => void importArticle(o.url)} disabled={busy} title={`Load & link: ${o.url}`} className="rn-pop-item disabled:opacity-50">
                    <span className="min-w-0 truncate">{o.title || short(o.url)}</span>
                  </button>
                ))}
              </div>
            </Panel>
          )}
        </div>
      </div>

      {ask && (
        <ConfirmDialog
          title={ask.sample ? "Auto-link the sample article with AI?" : ask.title ? `Auto-link “${ask.title.slice(0, 80)}” with AI?` : "Auto-link this article with AI?"}
          tone="primary"
          confirmLabel={`Run (up to ${ask.calls} AI call${ask.calls === 1 ? "" : "s"})`}
          detail={
            <>
              Uses your AI model ({ask.label || "from Settings"}): <strong>up to {ask.calls} call{ask.calls === 1 ? "" : "s"}</strong> — one for each paragraph
              that has matching pages in your Knowledge Base
              {ask.linked > 0 &&
                ` (${ask.linked} of them already ${ask.linked === 1 ? "has a link and gets" : "have a link and get"} one more at most, only where the AI finds it clearly relevant)`}
              . Links are added in the editor for you to review; nothing on your site changes.
              {ask.keywordOnly && <span className="mt-2 block">{KEYWORD_ONLY}</span>}
              {ask.sample && (
                <span className="mt-2 block font-semibold text-ink">
                  This is the built-in sample article. Paste yours, or import it by URL, to link your own.
                </span>
              )}
            </>
          }
          onConfirm={() => void runScan(ask)}
          onCancel={() => setAsk(null)}
        />
      )}
    </>
  );
}
