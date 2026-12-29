/**
 * LLM prompts for the Internal Links tool: "fix these orphan pages with inline links" (Orphans tab),
 * "strengthen these weakly linked pages" (Pages tab) and "add these link opportunities"
 * (Opportunities tab).
 *
 * Free and local: everything comes from the map already on screen, no AI call. For each page that
 * needs links, the best pages to link FROM are ranked from what the crawl already knows, strongest
 * signal first:
 *
 *   1. the source page's body already mentions the target's topic (a suggestion from
 *      lib/internal-links/suggest, with the exact sentence) — the link can go on words that exist;
 *   2. topic overlap between the two pages' titles, top search queries and URL slugs, weighted by
 *      how rare each word is on the site (every MailFlow page says "email"; few say "outreach");
 *   3. structure: the target's parent hub (/integrations for /integrations/shopify), or the same
 *      section (/blog/…);
 *   4. internal authority (PageRank) and whether the page already links out from its body copy.
 *
 * A source must be a page an editor can actually add a link to and that passes something on: it
 * loaded with status 200 and does not redirect (maps saved before the crawl recorded status don't
 * say, and are taken as they are), and — when the URLs came from Search Console — it is indexed.
 *
 * Topic overlap is found through an inverted word index, not by comparing every page with every
 * other: a 5,000-page site with 2,500 orphans was 25 s of blocked tab doing it pairwise.
 *
 * Pure; safe on client and server.
 */

import type { IlBuiltMap, IlBuiltPage, IlEdgeSeed } from "@/lib/internal-links/build";
import { brandTokens } from "@/lib/internal-links/suggest";
import type { IlSuggestion } from "@/lib/internal-links/types";
import {
  composePrompt,
  mdCell,
  mdQuote,
  mdTable,
  mdText,
  mdUrl,
  num,
  promptDoc,
  siteHost,
  utcStamp,
  withParts,
  type LlmPromptDoc,
  type PartInfo,
  type PromptParts,
} from "./md";

/** Candidate source pages listed per target. The task asks for 2–3 links, so this leaves a choice. */
export const CANDIDATES_PER_PAGE = 5;
/** Pages per part when a long list is split so each part fits a chat. */
export const PAGES_PER_PART = 100;
const ANCHORS_PER_PAGE = 4;
/** Below this weighted topic overlap a page is only offered when something else ties it in. */
const MIN_TOPIC_SIM = 0.12;
/** "Weak": indexed, not an orphan, fewer body-text links in than this (the Pages tab's own line). */
export const WEAK_INLINKS = 3;

const STOPWORDS = new Set(
  "the a an of for to and or in on at by with your you our we it is are be as that this these those how what why best top guide guides tips ways complete ultimate explained vs review reviews get make use using can will more most when where who which from into out about over under they them their its also than then home page index html htm php www com net org blog post posts article news category tag us".split(
    " ",
  ),
);

export interface LinkCandidate {
  url: string;
  title: string;
  authority: number;
  /** 0–1, how good a place this is for the link. */
  score: number;
  /** Plain-language reasons, strongest first ("its body already mentions “cold email outreach”"). */
  reasons: string[];
  /** A phrase already on the source page that can become the link. */
  anchor?: string;
  /** The sentence on the source page around that phrase. */
  context?: string;
}

export interface LinkPlanRow {
  page: IlBuiltPage;
  /** Links from navigation, header, footer or sidebar (they don't count, but they exist). */
  chromeInlinks: number;
  /** Clicks from the homepage following any link; null = no link of any kind reaches it. */
  depth: number | null;
  /** Pages that already link here from body text (followed links). */
  linkedFrom: string[];
  /** Pages that link here from body text with rel="nofollow" — those links pass nothing. */
  nofollowFrom: string[];
  /** False when the page itself doesn't load or redirects: it needs fixing, not links. */
  linkable: boolean;
  candidates: LinkCandidate[];
  /** Natural anchor phrases for this page, best first. */
  anchors: string[];
}

/** Kept for callers of the first version. */
export type OrphanCandidate = LinkCandidate;
export type OrphanPlanRow = LinkPlanRow;

const isRoot = (url: string): boolean => {
  try {
    return new URL(url).pathname.replace(/\/$/, "") === "";
  } catch {
    return false;
  }
};

const segments = (url: string): string[] => {
  try {
    return new URL(url).pathname.split("/").filter(Boolean);
  } catch {
    return [];
  }
};

/** Loaded fine and stays put: status 200 (or not recorded, on maps saved before it was) and no redirect. */
export const loads = (p: Pick<IlBuiltPage, "status" | "redirectTo">): boolean => !p.redirectTo && (p.status === undefined || p.status === 200);

/** Whether the map's URLs came with an index verdict (Search Console), or only from a sitemap / the KB. */
export function hasIndexSignal(map: Pick<IlBuiltMap, "note" | "demo" | "pages">): boolean {
  return ilSourceLabel(map).startsWith("Search Console") || map.pages.some((p) => !!p.coverageState);
}

/** A page an editor can add a link on that passes something on. */
const usableSource = (p: IlBuiltPage, signal: boolean): boolean => loads(p) && (!signal || p.indexed);

/** "200", "404 — doesn't load", "301 — redirects to …", or "not recorded". Escaped Markdown. */
export function statusText(p: Pick<IlBuiltPage, "status" | "redirectTo">): string {
  if (p.redirectTo) return `${p.status ?? "3xx"} — redirects to ${mdUrl(p.redirectTo)}`;
  if (p.status === undefined) return "not recorded (re-run the crawl to check)";
  if (p.status === 0) return "could not be fetched";
  return p.status === 200 ? "200" : `${p.status} — doesn't load`;
}

/** Words that carry a topic: lowercased, de-branded, stopwords dropped, a plural "s" folded. */
function topicWords(text: string, brand: Set<string>): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !brand.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

function pageWords(p: IlBuiltPage, brand: Set<string>): Set<string> {
  const slugWords = segments(p.url).join(" ").replace(/[-_]+/g, " ");
  return new Set(topicWords(`${p.title} ${p.topQuery ?? ""} ${slugWords}`, brand));
}

/**
 * Which of two suggestions for the same page pair to keep: a phrase found in the body text
 * ("inlink") over a hub note ("outlink"), then the stronger match.
 */
const better = (a: IlSuggestion, b: IlSuggestion): boolean => (a.direction !== b.direction ? a.direction === "inlink" : a.score > b.score);

/** The site a map is about. The demo map is relabelled with the user's property, but its pages are the sample site's. */
export function ilSite(map: Pick<IlBuiltMap, "property" | "demo" | "pages">): string {
  return (map.demo ? siteHost(map.pages[0]?.url) : siteHost(map.property)) || map.property;
}

/** "Source: Search Console (indexed) · 19 pages crawled" → "Search Console (indexed)". */
export function ilSourceLabel(map: Pick<IlBuiltMap, "note" | "demo">): string {
  if (map.demo) return "built-in sample site";
  const m = /^Source:\s*([^·]+?)\s*(?:·|$)/.exec(map.note ?? "");
  return m?.[1] ?? "crawl";
}

/** Click depth from the homepage over every link (body and chrome alike). */
function clickDepths(pages: IlBuiltPage[], edges: IlEdgeSeed[]): Map<string, number> {
  const out = new Map<string, number>();
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const list = next.get(e.source);
    if (list) list.push(e.target);
    else next.set(e.source, [e.target]);
  }
  const queue = pages.filter((p) => isRoot(p.url)).map((p) => p.url);
  for (const u of queue) out.set(u, 0);
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i];
    const d = out.get(at) ?? 0;
    for (const t of next.get(at) ?? []) {
      if (!out.has(t)) {
        out.set(t, d + 1);
        queue.push(t);
      }
    }
  }
  return out;
}

/** "27 Email Subject Lines That Convert — MailFlow" → "email subject lines that convert". */
function titleAnchor(title: string, brand: Set<string>): string {
  let t = title.split(/\s[—|–-]\s/)[0] ?? title;
  // A trailing brand-only segment is gone; a colon subtitle is dropped ("Cold Email Outreach: A Starter Guide").
  t = t.split(":")[0] ?? t;
  t = t
    .replace(/^\s*\d+\s+/, "")
    .replace(/\b(19|20)\d{2}\b/g, "")
    .replace(/^(the|a|an)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const words = t.split(" ").filter((w) => !brand.has(w.toLowerCase()));
  t = words.join(" ");
  // Title Case words read as shouting inside a sentence; acronyms ("GDPR", "A/B") keep their capitals.
  return t.replace(/\b[A-Z][a-z]+\b/g, (w) => w.toLowerCase());
}

/**
 * The shared ranking: for each target page, its candidate sources, anchor ideas and how it is
 * linked now. Built once per map (word index, weights, edge tallies), then asked per target.
 */
function planner(map: IlBuiltMap) {
  const pages = map.pages;
  const signal = hasIndexSignal(map);
  const brand = new Set(brandTokens(map.property).map((b) => b.toLowerCase()));
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  const depths = clickDepths(pages, map.edges);

  // Rarity weights: a word on half the site says nothing about which page is related.
  const words = new Map(pages.map((p) => [p.url, pageWords(p, brand)]));
  const index = new Map<string, string[]>();
  for (const [url, set] of words) {
    for (const w of set) {
      const list = index.get(w);
      if (list) list.push(url);
      else index.set(w, [url]);
    }
  }
  const weight = (w: string) => Math.log((pages.length + 1) / ((index.get(w)?.length ?? 0) + 1));
  const norm = new Map<string, number>();
  for (const [url, set] of words) {
    let s = 0;
    for (const w of set) s += weight(w) ** 2;
    norm.set(url, Math.sqrt(s));
  }
  // Words on a large share of the site add almost nothing to a similarity score, and walking their
  // posting lists is what made this quadratic. Skip them when gathering candidates.
  const maxPosting = Math.max(50, Math.ceil(pages.length * 0.1));

  const contentOut = new Map<string, number>();
  const linkedFrom = new Map<string, string[]>();
  const nofollowTo = new Map<string, string[]>();
  for (const e of map.edges) {
    if (e.placement !== "content") continue;
    contentOut.set(e.source, (contentOut.get(e.source) ?? 0) + 1);
    const into = e.nofollow ? nofollowTo : linkedFrom;
    const list = into.get(e.target) ?? [];
    if (!list.includes(e.source)) list.push(e.source);
    into.set(e.target, list);
  }

  const suggestionsTo = new Map<string, IlSuggestion[]>();
  for (const s of map.suggestions) {
    const list = suggestionsTo.get(s.targetUrl) ?? [];
    list.push(s);
    suggestionsTo.set(s.targetUrl, list);
  }

  const byPath = new Map<string, string>();
  for (const p of pages) {
    const key = `/${segments(p.url).join("/")}`;
    if (!byPath.has(key)) byPath.set(key, p.url);
  }

  // The strongest usable pages: the fallback when nothing ties a page to anything.
  const strongest = pages
    .filter((p) => usableSource(p, signal))
    .sort((a, b) => b.authority - a.authority || (b.words ?? 0) - (a.words ?? 0) || a.url.localeCompare(b.url))
    .slice(0, CANDIDATES_PER_PAGE + 1);

  function row(target: IlBuiltPage): LinkPlanRow {
    const linkable = loads(target);
    const already = new Set(linkedFrom.get(target.url) ?? []);
    const base = {
      page: target,
      chromeInlinks: Math.max(0, (target.inlinks ?? 0) - target.inlinksContextual),
      depth: depths.get(target.url) ?? null,
      linkedFrom: [...already].filter((u) => byUrl.has(u)).sort(),
      nofollowFrom: (nofollowTo.get(target.url) ?? []).filter((u) => byUrl.has(u)).sort(),
      linkable,
    };
    if (!linkable) return { ...base, candidates: [], anchors: [] };

    const tWords = words.get(target.url) ?? new Set<string>();
    const tNorm = norm.get(target.url) ?? 0;
    const tSeg = segments(target.url);
    const parentPath = tSeg.length > 1 ? `/${tSeg.slice(0, -1).join("/")}` : null;

    // Weighted overlap with every page that shares a distinctive word, via the index.
    const dot = new Map<string, number>();
    for (const w of tWords) {
      const posting = index.get(w) ?? [];
      if (posting.length > maxPosting) continue;
      const ww = weight(w) ** 2;
      for (const u of posting) if (u !== target.url) dot.set(u, (dot.get(u) ?? 0) + ww);
    }
    const bestSuggestion = new Map<string, IlSuggestion>();
    for (const s of suggestionsTo.get(target.url) ?? []) {
      const cur = bestSuggestion.get(s.sourceUrl);
      if (!cur || better(s, cur)) bestSuggestion.set(s.sourceUrl, s);
    }
    const pool = new Set<string>([...dot.keys(), ...bestSuggestion.keys()]);
    const parentUrl = parentPath ? byPath.get(parentPath) : undefined;
    if (parentUrl) pool.add(parentUrl);

    const candidates: LinkCandidate[] = [];
    for (const url of pool) {
      const src = byUrl.get(url);
      if (!src || src.url === target.url || already.has(src.url) || !usableSource(src, signal)) continue;
      const sNorm = norm.get(url) ?? 0;
      const sim = tNorm && sNorm ? (dot.get(url) ?? 0) / (tNorm * sNorm) : 0;
      const sSeg = segments(url);
      const isParent = url === parentUrl;
      const sameSection = !isParent && tSeg.length > 1 && sSeg.length > 1 && sSeg[0] === tSeg[0];
      const sug = bestSuggestion.get(url);
      if (!sug && sim < MIN_TOPIC_SIM && !isParent && !(sameSection && sim > 0)) continue;

      const sWords = words.get(url) ?? new Set<string>();
      const shared = [...tWords].filter((w) => sWords.has(w)).sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
      const reasons: string[] = [];
      if (sug) reasons.push(`its body already mentions “${sug.anchor}”`);
      if (shared.length && sim >= MIN_TOPIC_SIM / 2) reasons.push(`same topic (${shared.slice(0, 3).map((w) => `“${w}”`).join(", ")})`);
      if (isParent) reasons.push("parent section hub");
      else if (sameSection) reasons.push(`same section (/${sSeg[0]}/)`);
      if (src.authority >= 50) reasons.push(`strong page (authority ${src.authority}/100)`);
      if ((contentOut.get(url) ?? 0) >= 3) reasons.push("already links out from its body copy");
      if (src.isOrphan) reasons.push("note: itself an orphan");

      const score =
        (sug ? 0.5 + 0.2 * sug.score : 0) +
        0.35 * Math.min(1, sim) +
        (isParent ? 0.15 : sameSection ? 0.06 : 0) +
        0.1 * (src.authority / 100) +
        ((contentOut.get(url) ?? 0) >= 3 ? 0.03 : 0) -
        (src.isOrphan ? 0.05 : 0);
      candidates.push({
        url,
        title: src.title,
        authority: src.authority,
        score: Math.round(Math.max(0, Math.min(1, score)) * 100) / 100,
        reasons,
        anchor: sug?.anchor,
        context: sug?.context,
      });
    }
    candidates.sort((a, b) => b.score - a.score || b.authority - a.authority || a.url.localeCompare(b.url));

    const anchors: string[] = [];
    const addAnchor = (a: string | undefined) => {
      const v = (a ?? "").replace(/\s+/g, " ").trim();
      if (v.length < 4 || v.split(" ").length > 8) return;
      if (anchors.some((x) => x.toLowerCase() === v.toLowerCase())) return;
      if (brand.has(v.toLowerCase())) return;
      anchors.push(v);
    };
    for (const c of candidates) addAnchor(c.anchor);
    addAnchor(target.topQuery);
    addAnchor(titleAnchor(target.title, brand));

    return { ...base, candidates: candidates.slice(0, CANDIDATES_PER_PAGE), anchors: anchors.slice(0, ANCHORS_PER_PAGE) };
  }

  return { row, signal, strongest };
}

type Planner = ReturnType<typeof planner>;

/** Most words first (more content = more worth linking); pages that need fixing rather than links last. */
const byValue = (a: IlBuiltPage, b: IlBuiltPage) =>
  Number(loads(b)) - Number(loads(a)) || (b.words ?? 0) - (a.words ?? 0) || a.url.localeCompare(b.url);

/**
 * The orphan plan behind the prompt: every orphan, most words first, each with its ranked candidate
 * sources and anchor ideas; orphans that don't load or redirect come last, with no candidates.
 */
export function orphanLinkPlan(map: IlBuiltMap, pl: Planner = planner(map)): LinkPlanRow[] {
  return map.pages
    .filter((p) => p.isOrphan)
    .sort(byValue)
    .map(pl.row);
}

/** Indexed pages that are not orphans but have fewer than WEAK_INLINKS body-text links in. */
/**
 * A weakly linked page, as the Pages tab marks it — minus the homepage, which every page reaches
 * through the navigation and which nobody needs more body links to.
 */
export const isWeak = (p: IlBuiltPage): boolean => p.indexed && !p.isOrphan && p.inlinksContextual < WEAK_INLINKS && !isRoot(p.url);

export function weakLinkPlan(map: IlBuiltMap, pl: Planner = planner(map)): LinkPlanRow[] {
  return map.pages
    .filter(isWeak)
    .sort((a, b) => a.inlinksContextual - b.inlinksContextual || byValue(a, b))
    .map(pl.row);
}

function ilContext(map: IlBuiltMap, extra: PromptParts["context"]): PromptParts["context"] {
  const statusKnown = map.pages.some((p) => p.status !== undefined);
  return [
    { label: "Site", value: ilSite(map) },
    { label: "Search Console property", value: map.demo ? "none (sample data)" : map.property },
    { label: "Data collected", value: utcStamp(map.generatedAt), raw: true },
    {
      label: "Where the URLs came from",
      value: `${ilSourceLabel(map)}${hasIndexSignal(map) ? "" : " — this source doesn't say whether Google indexes a page, so nothing here is called indexed"}`,
    },
    { label: "Produced by", value: "RanknestAI Internal Links — a crawl of every page's links, split into body-text links and navigation/footer links" },
    ...(statusKnown ? [] : [{ label: "Page status", value: "not recorded in this saved crawl — re-run it to rule out pages that 404 or redirect" }]),
    ...extra,
  ];
}

/** The fixed text that tells the reader how to fill "Original sentence" without inventing one. */
const SENTENCE_RULE =
  "“Original sentence” must be text that is really on the source page: copy it word for word from the data (the last column of the candidates table), or from the page itself if you can open it. When you have neither, write `(open the page; place in a paragraph about <topic>)` instead, draft the new sentence, and mark the row **[check]**. Never present a sentence you wrote as one that is already on the page.";

const LINK_TABLE = "| Link from (URL) | Anchor text | Original sentence | New sentence with the link |\n| --- | --- | --- | --- |";

/** One page block for the orphan and weak-page prompts: facts, candidates (or a fallback), anchors. */
function pageBlock(map: IlBuiltMap, row: LinkPlanRow, heading: string, signal: boolean, strongest: IlBuiltPage[], weak: boolean): string {
  const p = row.page;
  const reach =
    row.depth === null ? "no link of any kind reaches it from the homepage" : `${row.depth} click${row.depth === 1 ? "" : "s"} from the homepage`;
  const lines = [
    `### ${heading}`,
    "",
    `- **URL:** ${mdUrl(p.url)}`,
    `- **Title:** ${mdQuote(p.title, 200)}`,
    `- **Status:** ${statusText(p)}`,
    `- **Found in:** ${mdText(ilSourceLabel(map))}${p.coverageState ? ` — Google says ${mdQuote(p.coverageState, 80)}` : ""}`,
    weak
      ? `- **Links in now:** ${num(p.inlinksContextual)} from body text${row.linkedFrom.length ? ` (${row.linkedFrom.map((u) => mdUrl(u)).join(", ")})` : ""} · ${num(row.chromeInlinks)} from navigation, header or footer · ${reach}`
      : `- **Links in now:** 0 from body text · ${num(row.chromeInlinks)} from navigation, header or footer · ${reach}`,
  ];
  if (row.nofollowFrom.length) lines.push(`- **Body links with rel="nofollow" (pass nothing):** ${row.nofollowFrom.map((u) => mdUrl(u)).join(", ")}`);
  if (!row.linkable) {
    lines.push(
      "",
      p.redirectTo
        ? "This URL redirects, so it needs no links of its own: link to where it lands instead, and take the old URL out of the sitemap and the navigation."
        : "This page doesn't load, so don't send links to it: restore it, or 301-redirect it to the closest live page and take it out of the sitemap.",
    );
    return lines.join("\n");
  }
  if (p.topQuery) lines.push(`- **Top search query:** ${mdQuote(p.topQuery, 120)}`);
  if (p.words) lines.push(`- **Words on the page:** ${num(p.words)}`);
  lines.push(`- **Anchor ideas:** ${row.anchors.length ? row.anchors.map((a) => mdQuote(a, 80)).join(", ") : "—"}`, "");
  if (row.candidates.length) {
    lines.push(
      mdTable(
        ["#", "Link from", "Page title", "Authority", "Why this page", "Suggested anchor", "Sentence already on that page"],
        row.candidates.map((c, j) => [
          String(j + 1),
          mdUrl(c.url),
          mdQuote(c.title, 120),
          String(c.authority),
          mdCell(c.reasons.join("; "), 240),
          c.anchor ? mdQuote(c.anchor, 80) : "—",
          c.context ? mdQuote(c.context, 300) : "—",
        ]),
      ),
    );
  } else {
    const fallback = strongest.filter((s) => s.url !== p.url && !row.linkedFrom.includes(s.url)).slice(0, CANDIDATES_PER_PAGE);
    lines.push(
      `No page in the crawl shares this page's topic or section. As a fallback, the strongest pages on the site — link from one only where its body text has a natural place for this topic:`,
      "",
      fallback.length
        ? mdTable(
            ["#", "Link from", "Page title", "Authority"],
            fallback.map((s, j) => [String(j + 1), mdUrl(s.url), mdQuote(s.title, 120), String(s.authority)]),
          )
        : "No other page in the crawl loads with status 200.",
    );
  }
  return lines.join("\n");
}

const rangeOf = <T>(list: T[], part?: PartInfo): T[] => (part ? list.slice(part.from, part.to) : list);

/* ───────────────────────────── orphans ───────────────────────────── */

export function buildOrphanLinksPrompt(map: IlBuiltMap): LlmPromptDoc {
  const pl = planner(map);
  const plan = orphanLinkPlan(map, pl);
  const { signal, strongest } = pl;
  const site = ilSite(map);
  const broken = plan.filter((r) => !r.linkable).length;
  return withParts(plan.length, PAGES_PER_PART, (part) => {
    const rows = rangeOf(plan, part);
    const first = part?.from ?? 0;
    const markdown = composePrompt({
      title: `Fix ${num(plan.length)} orphan page${plan.length === 1 ? "" : "s"} on ${mdText(site, 80)} with inline internal links`,
      demo: map.demo,
      part,
      context: ilContext(map, [
        {
          label: "What an orphan is here",
          value: `${signal ? "an indexed page" : "a page from the crawl"} that no other page links to from its body text. Navigation, header, footer and sidebar links don't count — they sit on every page and tell search engines little about the topic`,
        },
        {
          label: "Totals",
          value: `${num(map.stats.pages)} pages analysed${signal ? `, ${num(map.stats.indexedPages)} indexed` : ""}, ${num(plan.length)} orphans${broken ? ` (${num(broken)} of them don't load or redirect)` : ""}, ${num(map.stats.contextualLinks)} body-text links`,
        },
        {
          label: "How candidates were ranked",
          value: `pages whose body already mentions the orphan's topic first, then topic overlap in titles, search queries and URLs, then the same site section, then internal authority (0–100). Only pages that load with status 200 and don't redirect are offered${signal ? ", and only indexed ones" : ""}`,
        },
      ]),
      role: "an experienced SEO editor who adds internal links by hand, the way a careful writer would",
      task: [
        "For every orphan page in section 4 that loads, choose **2–3 pages on this site to link from** and write the exact edit for each: the sentence to change and the new sentence with the link in it.",
        "Start from the candidates listed under each orphan — they are ranked best first. Where a candidate already has a sentence that mentions the topic (the last column), turn words in that sentence into the link instead of writing new copy. You may pick another page from the data if it fits better; say why in one line.",
        ...(broken ? ["Orphans whose status says they don't load or redirect come last: for those, say what to do with the URL instead of adding links."] : []),
      ],
      rules: [
        "Put every link inside an existing body paragraph of the source page — never in the navigation, header, footer, sidebar, a “related posts” widget, an author box or a tag list.",
        "2–3 links per orphan, each from a different source page. One link to the same orphan per source page.",
        SENTENCE_RULE,
        "Anchor text: 2–6 natural words that describe the orphan page. Vary it across the source pages — no exact-match keyword used more than once per orphan, no “click here”, “read more” or bare URLs.",
        "Don't change the paragraph's meaning, facts or tone. Change as few words as the link needs; when no sentence fits, add at most one short sentence that genuinely helps the reader.",
        "Prefer sources that are both relevant and strong (higher authority, more words). Only link from pages that load and don't redirect.",
        "Link to the orphan's live URL as shown (match the site's usual trailing-slash style); if it redirects, link to where it lands. No tracking parameters.",
        "Don't remove or change existing links, and don't link to pages that are not in the data.",
      ],
      data: {
        summary: `${num(plan.length)} orphan page${plan.length === 1 ? "" : "s"}, most words first${broken ? ", the ones that don't load or redirect last" : ""}. Under each: its status, where it was found, how it is linked now, anchor ideas, and up to ${CANDIDATES_PER_PAGE} candidate pages to link from, best first (or the strongest pages on the site when nothing matches its topic).`,
        count: plan.length,
        noun: ["orphan page", "orphan pages"],
        blocks: rows.map((r, i) => pageBlock(map, r, `Orphan ${num(first + i + 1)} of ${num(plan.length)}`, signal, strongest, false)),
        empty: "No orphan pages: every page already has at least one link from another page's body text. Nothing to fix.",
      },
      output: [
        "One section per orphan, in the same order as section 4, headed `### Orphan N — <its URL>`, with this table (one row per link, 2–3 rows):",
        LINK_TABLE,
        'Write the new sentence with the link as HTML, for example `…see our <a href="https://example.com/guide">email deliverability checklist</a> before you send.`',
        "After the last orphan, a list headed **Skipped** naming any orphan you could not link naturally, and what to do instead (merge it into another page, redirect it, or noindex it) — and, for orphans that don't load or redirect, the fix for the URL.",
        "If you are a coding agent with access to the site's content files: make the edits directly, one sentence per link, then send back the same tables as the change log.",
      ],
      steps: [
        "Open the orphan page and check it deserves links: it loads (status 200), is indexable (no noindex, its canonical points to itself) and is worth a visit. If not, redirect, merge or noindex it instead and skip it.",
        "Pick 2–3 source pages from its candidates — the most relevant and the highest authority first. Pages with a sentence in the last column already talk about the topic, so they are the quickest wins.",
        "In each source page's editor, find that sentence (or the most relevant paragraph of the body copy) and turn the phrase into a link to the orphan. If nothing fits, add one short, useful sentence.",
        "Use a descriptive anchor from “Anchor ideas”, a different one on each source page. Avoid repeating the exact keyword and never use “click here”.",
        "Keep the link in the main content — not in the menu, footer, sidebar or a related-posts block.",
        "Publish, then open each source page: it should load, and the new link should go straight to the orphan without a redirect.",
        "Back in RanknestAI, press Refresh on the Orphans tab to re-crawl and confirm the page has left the list. If the orphan isn't indexed yet, request indexing for it in Search Console (URL Inspection).",
      ],
    });
    return promptDoc({ what: "Orphan pages", site, sourceId: "internal-links:orphans", markdown, count: plan.length });
  });
}

/* ───────────────────────────── weakly linked pages ───────────────────────────── */

/**
 * The Pages tab's "weak" pages: indexed, not orphans, but with fewer than three body-text links in.
 * Fewest links first. The reader adds one or two more from new pages — the ones already linking
 * are listed so they are not asked again, and their anchors can be varied against.
 */
export function buildWeakPagesPrompt(map: IlBuiltMap): LlmPromptDoc {
  const pl = planner(map);
  const plan = weakLinkPlan(map, pl);
  const { signal, strongest } = pl;
  const site = ilSite(map);
  return withParts(plan.length, PAGES_PER_PART, (part) => {
    const rows = rangeOf(plan, part);
    const first = part?.from ?? 0;
    const markdown = composePrompt({
      title: `Strengthen ${num(plan.length)} weakly linked page${plan.length === 1 ? "" : "s"} on ${mdText(site, 80)}`,
      demo: map.demo,
      part,
      context: ilContext(map, [
        {
          label: "What “weakly linked” means here",
          value: `${signal ? "an indexed page" : "a page from the crawl"} that is not an orphan but has fewer than ${WEAK_INLINKS} links in from other pages' body text — too few for search engines to treat it as important. Navigation and footer links don't count`,
        },
        { label: "Totals", value: `${num(map.stats.pages)} pages analysed, ${num(plan.length)} weakly linked, ${num(map.stats.orphans)} orphans (exported from the Orphans tab)` },
      ]),
      role: "an experienced SEO editor who adds internal links by hand",
      task: [
        `For every page in section 4, add links from new source pages until it has at least ${WEAK_INLINKS} body-text links in (so 1–2 more each), and write the exact edit for each link.`,
        "Use the ranked candidates under each page; never use a page listed under “Links in now” — it already links there. Vary the anchor text against the anchors those pages already use.",
      ],
      rules: [
        "Put every link inside an existing body paragraph — never navigation, footer, sidebar or related-posts blocks.",
        "One link per source page per target; each new link from a different page.",
        SENTENCE_RULE,
        "Descriptive anchors of 2–6 words; no repeated exact-match keyword, no “click here”.",
        "Don't change the meaning, facts or tone of the paragraph; don't remove existing links.",
      ],
      data: {
        summary: `${num(plan.length)} weakly linked page${plan.length === 1 ? "" : "s"}, fewest body-text links first. Under each: its status, the pages that already link to it, anchor ideas, and up to ${CANDIDATES_PER_PAGE} new pages to link from, best first.`,
        count: plan.length,
        noun: ["weakly linked page", "weakly linked pages"],
        blocks: rows.map((r, i) => pageBlock(map, r, `Page ${num(first + i + 1)} of ${num(plan.length)}`, signal, strongest, true)),
        empty: `No weakly linked pages: every page that isn't an orphan already has ${WEAK_INLINKS} or more body-text links in.`,
      },
      output: [
        "One section per page, in the order of section 4, headed `### Page N — <its URL>`, with this table (one row per new link):",
        LINK_TABLE,
        'Write the new sentence with the link as HTML: `<a href="https://example.com/page">anchor text</a>`.',
        "Then a list headed **Skipped** for any page you could not link naturally, with the reason.",
      ],
      steps: [
        "Start with the pages that have 0–1 body-text links in and the most words.",
        "Open a candidate source page, find the sentence in the last column (or a paragraph on the same topic) and link the phrase to the weak page.",
        "Use a different anchor from the ones the existing links already use.",
        "Publish, click the new link to check it goes straight to the page (no redirect).",
        "Press Refresh on the Internal Links report and check the page no longer shows as weak.",
      ],
    });
    return promptDoc({ what: "Weakly linked pages", site, sourceId: "internal-links:weak", markdown, count: plan.length });
  });
}

/* ───────────────────────────── link opportunities ───────────────────────────── */

export interface OpportunityPlan {
  /** Rows to apply, grouped by the page to edit. `linkTo` is the target, or where it redirects. */
  groups: { source: string; list: (IlSuggestion & { linkTo: string })[] }[];
  /** How many rows the tab shows (the raw suggestion list). */
  listed: number;
  /** Rows folded into another because they named the same page pair. */
  merged: number;
  /** Rows left out because the page to edit doesn't load or redirects. */
  badSource: number;
  /** Rows left out because the target doesn't load (and doesn't redirect anywhere usable). */
  deadTarget: IlSuggestion[];
  /** Rows left out because the target redirects to the very page that would carry the link. */
  selfRedirect: number;
}

/**
 * Every applicable link opportunity, grouped by the page an editor has to open. A page that
 * doesn't load or redirects can't be edited; a target that doesn't load is no place to send a
 * reader; a target that redirects gets the link to where it lands.
 */
export function opportunityPlan(map: IlBuiltMap): OpportunityPlan {
  const byUrl = new Map(map.pages.map((p) => [p.url, p]));
  const pairs = new Map<string, IlSuggestion>();
  for (const s of map.suggestions) {
    const key = `${s.sourceUrl}\0${s.targetUrl}`;
    const cur = pairs.get(key);
    if (!cur || better(s, cur)) pairs.set(key, s);
  }
  let badSource = 0;
  let selfRedirect = 0;
  const deadTarget: IlSuggestion[] = [];
  const bySource = new Map<string, (IlSuggestion & { linkTo: string })[]>();
  for (const s of pairs.values()) {
    const src = byUrl.get(s.sourceUrl);
    if (src && !loads(src)) {
      badSource++;
      continue;
    }
    const tgt = byUrl.get(s.targetUrl);
    let linkTo = s.targetUrl;
    if (tgt?.redirectTo) {
      const dest = byUrl.get(tgt.redirectTo);
      if (dest && !loads(dest)) {
        deadTarget.push(s);
        continue;
      }
      linkTo = tgt.redirectTo;
    } else if (tgt && !loads(tgt)) {
      deadTarget.push(s);
      continue;
    }
    if (linkTo === s.sourceUrl) {
      selfRedirect++;
      continue;
    }
    const list = bySource.get(s.sourceUrl) ?? [];
    list.push({ ...s, linkTo });
    bySource.set(s.sourceUrl, list);
  }
  const inlinks = (u: string) => byUrl.get(u)?.inlinksContextual ?? 0;
  const groups = [...bySource.entries()]
    .map(([source, list]) => ({
      source,
      list: list.sort((a, b) => inlinks(a.linkTo) - inlinks(b.linkTo) || b.score - a.score || a.linkTo.localeCompare(b.linkTo)),
      best: Math.max(...list.map((s) => s.score)),
    }))
    .sort((a, b) => b.best - a.best || b.list.length - a.list.length || a.source.localeCompare(b.source))
    .map(({ source, list }) => ({ source, list }));
  return { groups, listed: map.suggestions.length, merged: map.suggestions.length - pairs.size, badSource, deadTarget, selfRedirect };
}

/**
 * Every applicable link opportunity, grouped by the page to edit: one visit per page, all its links
 * at once. Targets with few body-text links in come first inside each page, because the first link
 * to a page is worth far more than its ninth.
 */
export function buildLinkOpportunitiesPrompt(map: IlBuiltMap): LlmPromptDoc {
  const site = ilSite(map);
  const byUrl = new Map(map.pages.map((p) => [p.url, p]));
  const plan = opportunityPlan(map);
  const total = plan.groups.reduce((n, g) => n + g.list.length, 0);
  const weak = map.pages.filter(isWeak).length;

  // Item numbers run across pages; a part holds whole pages, about PAGES_PER_PART items each.
  const starts: number[] = [];
  let at = 0;
  for (const g of plan.groups) {
    starts.push(at);
    at += g.list.length;
  }

  const targetNow = (t: IlBuiltPage | undefined, linkTo: string, listed: string) => {
    const dest = byUrl.get(linkTo);
    const p = dest ?? t;
    const links = !p ? "not in the crawl" : p.isOrphan ? "orphan (0 body links in)" : p.inlinksContextual < WEAK_INLINKS ? `weak (${p.inlinksContextual} body link${p.inlinksContextual === 1 ? "" : "s"} in)` : `${p.inlinksContextual} body links in`;
    return linkTo !== listed ? `${links}; the suggested URL ${mdUrl(listed)} redirects here` : `${links}; status ${statusText(t ?? {})}`;
  };

  const notes: string[] = [];
  if (plan.merged) notes.push(`${num(plan.merged)} folded into another row for the same pair of pages`);
  if (plan.badSource) notes.push(`${num(plan.badSource)} left out because the page to edit doesn't load or redirects`);
  if (plan.selfRedirect) notes.push(`${num(plan.selfRedirect)} left out because the target redirects to the page that would carry the link`);
  if (plan.deadTarget.length) notes.push(`${num(plan.deadTarget.length)} left out because the target doesn't load (listed at the end)`);
  const tabNote = notes.length ? ` The Opportunities tab lists ${num(plan.listed)}: ${notes.join("; ")}.` : "";

  const deadBlock = plan.deadTarget.length
    ? [
        `#### Not applied: the target doesn't load (${num(plan.deadTarget.length)})`,
        mdTable(
          ["Page with the mention", "Target", "Target status", "Anchor"],
          plan.deadTarget.map((s) => [mdUrl(s.sourceUrl), mdUrl(s.targetUrl), statusText(byUrl.get(s.targetUrl) ?? {}), mdQuote(s.anchor, 80)]),
        ),
      ].join("\n\n")
    : null;

  // Parts split by page to edit, never inside one: whole groups of about PAGES_PER_PART items.
  const partRanges: [number, number][] = [];
  for (let i = 0; i < plan.groups.length; ) {
    let j = i;
    let n = 0;
    while (j < plan.groups.length && (n === 0 || n + plan.groups[j].list.length <= PAGES_PER_PART)) n += plan.groups[j++].list.length;
    partRanges.push([i, j]);
    i = j;
  }

  return withParts(partRanges.length, 1, (part) => {
    const [gFrom, gTo] = part ? partRanges[part.index - 1] : [0, plan.groups.length];
    const groups = plan.groups.slice(gFrom, gTo);
    const itemFrom = starts[gFrom] ?? 0;
    const itemTo = gTo < starts.length ? starts[gTo] : total;
    const itemPart = part ? { ...part, from: itemFrom, to: itemTo, of: total } : undefined;
    const blocks = groups.map((g, gi) => {
      const src = byUrl.get(g.source);
      let n = starts[gFrom + gi];
      return [
        `### Page ${num(gFrom + gi + 1)} of ${num(plan.groups.length)} to edit`,
        "",
        `- **Edit this page:** ${mdUrl(g.source)}`,
        `- **Title:** ${mdQuote(src?.title, 200)}`,
        `- **Links to add here:** ${g.list.length}`,
        "",
        mdTable(
          ["Item", "Link to", "Target title", "Target now", "Anchor (already in the text)", "Sentence on this page", "Match"],
          g.list.map((s) => {
            const t = byUrl.get(s.targetUrl);
            n++;
            return [
              String(n),
              mdUrl(s.linkTo),
              mdQuote(byUrl.get(s.linkTo)?.title ?? t?.title, 120),
              targetNow(t, s.linkTo, s.targetUrl),
              mdQuote(s.anchor, 80),
              mdQuote(s.context, 300),
              `${Math.round(s.score * 100)}%`,
            ];
          }),
        ),
      ].join("\n");
    });
    if (deadBlock && (!part || part.index === part.total)) blocks.push(deadBlock);

    const markdown = composePrompt({
      title: `Add ${num(total)} contextual internal link${total === 1 ? "" : "s"} on ${mdText(site, 80)}`,
      demo: map.demo,
      part: itemPart,
      context: ilContext(map, [
        {
          label: "How the opportunities were found",
          value: "each target page's topic phrases (its top search query, its title, phrases repeated in its body) were searched for in the body text of every other page that doesn't link to it yet. Each row quotes the sentence where the phrase was found",
        },
        {
          label: "Totals",
          value: `${num(total)} links to add on ${num(plan.groups.length)} pages; ${num(map.stats.orphans)} orphan pages and ${num(weak)} weakly linked pages (fewer than ${WEAK_INLINKS} body-text links in) on the site`,
        },
      ]),
      role: "a careful SEO editor applying internal-link edits to existing articles",
      task: [
        "Section 4 lists pages to edit. For each one, turn the anchor phrase in the quoted sentence into a link to the “Link to” URL — or reword that one sentence minimally when the phrase reads badly as a link.",
        "Work page by page: an editor opens each source page once and adds all its links. Within a page, the targets with the fewest links in come first — do those even if you skip others.",
      ],
      rules: [
        "Only edit the quoted sentence's paragraph, in the body copy — never navigation, footer, sidebar or related-posts blocks.",
        "One link per target per page, and at most one link per paragraph unless the paragraph is long.",
        "Keep the anchor descriptive and natural (2–6 words). If two rows would put the same exact-match anchor on several pages, vary the wording.",
        "Don't change meaning, facts or tone; skip a row rather than force a link that reads badly, and say why.",
        "Link to the “Link to” URL exactly — it is already the final address when the suggested page redirects. No tracking parameters. Don't remove existing links.",
      ],
      data: {
        summary: `${num(total)} link${total === 1 ? "" : "s"} to add on ${num(plan.groups.length)} page${plan.groups.length === 1 ? "" : "s"} to edit. Pages are ordered by their best match; inside each page, the least-linked targets come first.${tabNote}`,
        count: total,
        noun: ["link to add", "links to add"],
        blocks,
        empty: `No link to add${plan.listed ? ` (the ${num(plan.listed)} listed on the tab all point at pages that don't load, or sit on pages that can't be edited)` : ": no page's body text mentions another page's topic without already linking to it"}.`,
      },
      output: [
        "One section per page to edit, in the order of section 4, headed `### <URL of the page to edit>`, with this table (one row per item you applied):",
        "| Item | Link to | Original sentence | New sentence with the link |\n| --- | --- | --- | --- |",
        'Write the link as HTML: `<a href="https://example.com/target">anchor text</a>`.',
        "Then a list headed **Skipped** with the item numbers you didn't apply and a short reason each.",
      ],
      steps: [
        "Start with the first page in the list and open it in your CMS editor.",
        "For each row, search the page for the quoted sentence (Ctrl/Cmd+F with a few of its words).",
        "Select the anchor phrase inside that sentence and link it to the “Link to” URL. Rephrase only if the link would read badly.",
        "Do the orphan and weak targets first — a first link to a page is worth far more than a ninth.",
        "Save, open the live page, and click each new link to check it goes straight to the target (no redirect, no 404).",
        "Move to the next page. When you are done, press Refresh in RanknestAI Internal Links to re-crawl and see the orphan and weak-page counts drop.",
      ],
    });
    return promptDoc({ what: "Link opportunities", site, sourceId: "internal-links:opportunities", markdown, count: total });
  });
}

