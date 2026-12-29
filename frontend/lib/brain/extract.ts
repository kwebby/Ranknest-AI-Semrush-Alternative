/**
 * History row → BrainEvent.
 *
 * Every tool stores a different `data` payload, and those payloads have changed over
 * time: older rows lack fields that newer reports carry, a buffered row may have
 * failed to parse, and an audit report can be megabytes of crawled pages. So nothing in here
 * trusts a shape. Each accessor is guarded, every array is sliced BEFORE it is walked, and a
 * payload we cannot read still yields a run node from the row's own columns — a run with no
 * entities is better than a run missing from the brain.
 *
 * THIRD-PARTY TEXT IS NEVER KEPT. Summaries are replayed into AI chat, so a page title, an
 * assistant's answer or a site's own description — words somebody else wrote, possibly to
 * steer an AI — would come back as the user's own history. Summaries carry our numbers,
 * the user's own queries, keywords and addresses (domains, URLs); nothing written by others.
 *
 * What we extract is intentionally small and capped per kind. The graph is about what the
 * user's work was ABOUT (the seed keyword, the domains that ranked, the brands an assistant
 * named), not a copy of every row of every report; the report itself stays in history and the
 * node links back to the tool that can reopen it.
 *
 * Pure: no I/O. Server and client safe, although only the server uses it.
 */

import { NO_PAGE_READ, NOTHING_LINE, readNothing, unreadLine, unreadPages, whyNothingRead } from "@/lib/audit/outcome";
import type { HistoryTool } from "@/lib/history/types";
import { stripQuotedRows } from "@/lib/rowPrompt";
import type { BrainEntityKind, BrainEntityRef, BrainEvent, BrainEdgeKind } from "./types";
import {
  clip,
  domainsIn,
  entityKey,
  hostOf,
  keyphrases,
  nodeIdFor,
  normTerm,
  runKey,
  STOPWORDS,
  urlsIn,
} from "./normalize";

/** The history row as ingestion needs it; `data` is already parsed (or null). */
export interface BrainHistoryRow {
  id: string;
  tool: HistoryTool;
  /** The Brain the run was done in (history.scope). Absent or "" = General. */
  scope?: string | null;
  query: string;
  engine?: string | null;
  location?: string | null;
  language?: string | null;
  title?: string | null;
  subtitle?: string | null;
  createdAt?: string | null;
  data?: unknown;
}

const SUMMARY_MAX = 1500;

/** Per-kind entity caps — a single run must never turn into hundreds of edges. */
const CAPS: Record<BrainEntityKind, number> = {
  term: 24,
  site: 12,
  page: 12,
  prompt: 8,
  brand: 8,
  property: 2,
  account: 8,
};

/* ------------------------------------------------------------------ guards */

type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null;

/** An array, sliced first so a megabyte payload is never walked in full. */
const arr = (value: unknown, max = 200): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const fmt = (value: unknown): string => {
  const n = num(value);
  if (n === null) return "—";
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000)}k`;
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(1);
};

/* ------------------------------------------------------------------ entity collector */

/**
 * Collects entity refs with per-kind caps and dedupe on the CANONICAL key, so "Kelmio.example" and
 * "https://www.kelmio.example/" do not spend two of the twelve site slots.
 */
class Entities {
  private readonly list: BrainEntityRef[] = [];
  private readonly seen = new Map<string, BrainEntityRef>();
  private readonly counts = new Map<BrainEntityKind, number>();

  add(kind: BrainEntityKind, label: unknown, edge: BrainEdgeKind = "mentions", weight?: number): void {
    const key = entityKey(kind, label);
    if (!key) return;
    const id = nodeIdFor(kind, key);
    const existing = this.seen.get(id);
    if (existing) {
      // An entity that is both mentioned and the subject keeps the stronger "about".
      if (edge === "about") existing.edge = "about";
      return;
    }
    const used = this.counts.get(kind) ?? 0;
    // "about" entities are the point of the run; they are never dropped by the cap.
    if (used >= CAPS[kind] && edge !== "about") return;
    this.counts.set(kind, used + 1);
    const display =
      kind === "site" || kind === "page" || kind === "term"
        ? key
        : clip(typeof label === "string" ? label : key, kind === "prompt" ? 200 : 80);
    const href = kind === "site" ? `https://${key}` : kind === "page" ? key : null;
    const ref: BrainEntityRef = { kind, label: display, edge, weight, href };
    this.seen.set(id, ref);
    this.list.push(ref);
  }

  /** A URL contributes its page AND its site; the ingest step links page → site. */
  addUrl(url: unknown, edge: BrainEdgeKind = "mentions", withPage = true): void {
    if (withPage) this.add("page", url, edge);
    this.add("site", hostOf(url), edge);
  }

  all(): BrainEntityRef[] {
    return this.list;
  }
}

/* ------------------------------------------------------------------ hrefs */

const TOOL_HREF: Record<HistoryTool, string> = {
  keyword: "/seo/keyword-research",
  // The SERP deep link (?keyword=) RE-RUNS a paid lookup rather than reopening the saved one,
  // so the brain links to the plain page and lets the user reopen it from its history drawer.
  serp: "/seo/serp-analyzer",
  backlinks: "/seo/backlinks",
  domain: "/seo/domain",
  audit: "/seo/audit",
  aivis: "/geo/ai-visibility/mentions",
  brandperf: "/geo/brand-performance",
  promptresearch: "/geo/prompt-research",
  airesponses: "/geo/ai-responses",
  llms: "/ai/llms-txt",
  chat: "/ai/chat",
};

const hrefFor = (row: BrainHistoryRow, data: Obj | null): string => {
  const base = TOOL_HREF[row.tool] ?? "/dashboard";
  const id = encodeURIComponent(row.id);
  switch (row.tool) {
    // Each saved run has its own page; /seo/audit itself is the list of runs.
    case "audit":
    case "brandperf":
    case "llms":
      return `${base}/${id}`;
    // These two deep links check the saved run first and only spend credits when none exists.
    case "domain": {
      const ov = obj(data?.overview);
      const q = new URLSearchParams({ target: str(ov?.target) || row.query });
      if (row.location) q.set("location", row.location);
      if (row.language) q.set("language", row.language);
      return `${base}?${q.toString()}`;
    }
    case "backlinks": {
      const q = new URLSearchParams({ target: row.query });
      if (row.engine) q.set("mode", row.engine);
      return `${base}?${q.toString()}`;
    }
    default:
      return base;
  }
};

/* ------------------------------------------------------------------ per-tool extraction */

interface Extracted {
  label?: string;
  summary: string;
  meta?: Obj;
  property?: string | null;
}

type Extractor = (row: BrainHistoryRow, data: Obj | null, ents: Entities) => Extracted;

/** Words that carry no topic in a seed ("how AI", "prompts for"). */
const SEED_STOP = new Set(["how", "what", "why", "who", "when", "where", "which", "for", "with", "the", "and", "best", "top", "free"]);

const keyword: Extractor = (row, data, ents) => {
  const seed = str(data?.seed) || row.query;
  ents.add("term", seed, "about");
  const rows = arr(data?.rows, 3000)
    .map(obj)
    .filter((r): r is Obj => !!r && !!str(r.keyword))
    .map((r) => ({ keyword: str(r.keyword), vol: num(r.searchVolume) ?? num(r.aiSearchVolume) ?? 0, kd: num(r.difficulty) }));
  const seedKey = normTerm(seed);
  // Relevance first, then volume. Sorting by volume alone linked "how GEO" to "how much is geo
  // dash on steam" and "chatgpt prompts for" to "is chatgpt down": the highest-volume rows in a
  // broad report are usually the least related to what was researched, and each one becomes a
  // hub that ties unrelated runs together. A keyword must share at least one meaningful word
  // with the seed to be remembered, unless nothing does.
  const seedWords = new Set((seedKey ?? "").split(" ").filter((w) => w.length > 2 && !SEED_STOP.has(w)));
  const overlap = (k: string): number => {
    const words = (normTerm(k) ?? "").split(" ");
    let n = 0;
    for (const w of new Set(words)) if (seedWords.has(w)) n++;
    return seedWords.size ? n / seedWords.size : 0;
  };
  const scored = rows
    .filter((r) => normTerm(r.keyword) !== seedKey)
    .map((r) => ({ ...r, rel: overlap(r.keyword) }))
    .sort((a, b) => b.rel - a.rel || b.vol - a.vol);
  const related = scored.filter((r) => r.rel > 0);
  const top = (related.length ? related : scored).slice(0, 23);
  for (const r of top) ents.add("term", r.keyword, "mentions");
  const totals = obj(data?.totals);
  const summary = [
    `Keyword research for "${seed}"${row.location ? ` in ${row.location}` : ""}${str(data?.source) ? ` (${str(data?.source)} data)` : ""}.`,
    totals
      ? `${fmt(totals.count)} keywords, total volume ${fmt(totals.totalVolume)}, average difficulty ${fmt(totals.avgDifficulty)}.`
      : "",
    top.length
      ? `Top keywords: ${top.slice(0, 15).map((r) => `${r.keyword} (${fmt(r.vol)}${r.kd !== null ? `, KD ${Math.round(r.kd)}` : ""})`).join("; ")}.`
      : "",
  ];
  return { summary: summary.join(" "), meta: { keywords: num(totals?.count), volume: num(totals?.totalVolume) } };
};

const serp: Extractor = (row, data, ents) => {
  const report = obj(data?.report);
  const analysis = obj(data?.analysis);
  const kw = str(report?.keyword) || row.query;
  ents.add("term", kw, "about");
  const rows = arr(report?.rows, 30).map(obj).filter((r): r is Obj => !!r);
  rows.slice(0, 12).forEach((r, i) => {
    ents.add("site", str(r.domain) || hostOf(r.url), "mentions", Math.max(0.3, 1 - i * 0.06));
    if (i < 10) ents.add("page", r.url, "mentions");
  });
  // The analysis model read the ranking pages' titles and descriptions, so its related keywords
  // are only kept as topics when they look like a keyword about this search — short, and
  // sharing a word with it — and its intent and wording never reach the summary.
  const seedWords = new Set((normTerm(kw) ?? "").split(" ").filter((w) => w.length > 2 && !STOPWORDS.has(w)));
  const related = arr(analysis?.relatedKeywords, 12)
    .map((rel) => normTerm(rel))
    .filter((rel): rel is string => !!rel && rel.split(" ").length <= 5 && rel.split(" ").some((w) => seedWords.has(w)));
  for (const rel of related) ents.add("term", rel, "mentions");
  const summary = [
    `SERP analysis for "${kw}" on ${row.engine || str(report?.engine) || "google"}${row.location ? `, ${row.location}` : ""}.`,
    // Positions and domains only — result titles are the ranking sites' own words.
    rows.length
      ? `Top results: ${rows
          .slice(0, 8)
          .map((r) => `${num(r.rank) ?? "?"}. ${str(r.domain) || hostOf(r.url) || "?"}`)
          .join("; ")}.`
      : "",
    related.length ? `Related: ${related.slice(0, 8).join(", ")}.` : "",
  ];
  return { summary: summary.filter(Boolean).join(" "), meta: { results: rows.length } };
};

const backlinks: Extractor = (row, data, ents) => {
  const ov = obj(data?.overview);
  const target = str(ov?.target) || row.query;
  const mode = str(ov?.mode) || row.engine || "domain";
  if (mode === "url") ents.add("page", target, "about");
  ents.add("site", target, "about");
  for (const c of arr(ov?.competitors, 12)) ents.add("site", obj(c)?.domain, "mentions");
  for (const n of arr(ov?.networkNodes, 20)) ents.add("site", obj(n)?.domain, "mentions");
  for (const p of arr(ov?.topPages, 6)) ents.add("page", obj(p)?.url, "mentions");
  const health = obj(ov?.health);
  const summary = [
    `Backlink profile of ${target} (${mode}).`,
    ov
      ? `${fmt(ov.backlinks)} backlinks from ${fmt(ov.referringDomains)} referring domains, rank ${fmt(ov.rank)}, spam score ${fmt(ov.spamScore)}.`
      : "",
    health ? `Link health ${fmt(health.score)} (${str(health.grade)}).` : "",
    // No AI verdict or opportunities: that analysis quotes other sites' anchor text.
    arr(ov?.competitors, 6).length
      ? `Competing domains: ${arr(ov?.competitors, 6).map((c) => str(obj(c)?.domain)).filter(Boolean).join(", ")}.`
      : "",
  ];
  return {
    summary: summary.filter(Boolean).join(" "),
    property: hostOf(target),
    meta: { backlinks: num(ov?.backlinks), referringDomains: num(ov?.referringDomains), rank: num(ov?.rank) },
  };
};

const domain: Extractor = (row, data, ents) => {
  const ov = obj(data?.overview);
  const target = str(ov?.target) || row.query;
  ents.add("site", target, "about");
  const summary = [
    `Competitor analysis of ${target}${row.location ? ` in ${row.location}` : ""}.`,
    ov
      ? `Organic traffic ${fmt(ov.organicTraffic)} from ${fmt(ov.organicKeywords)} keywords; paid traffic ${fmt(ov.paidTraffic)}; authority ${fmt(ov.authority)}; ${fmt(ov.referringDomains)} referring domains.`
      : "",
  ];
  return {
    summary: summary.filter(Boolean).join(" "),
    property: hostOf(target),
    meta: { traffic: num(ov?.organicTraffic), keywords: num(ov?.organicKeywords), authority: num(ov?.authority) },
  };
};

const audit: Extractor = (row, data, ents) => {
  const report = obj(data?.report);
  const analysis = obj(data?.analysis);
  const target = str(report?.target) || row.query;
  ents.add("site", target, "about");
  const nothing = !!report && readNothing(report);
  // Only `hints` is read into the note, never `pages`, which is the megabyte part of an audit.
  const hints = arr(nothing ? [] : report?.hints, 300)
    .map(obj)
    .filter((h): h is Obj => !!h && !!str(h.label) && (num(h.count) ?? 0) > 0)
    .sort((a, b) => (num(b.count) ?? 0) - (num(a.count) ?? 0));
  for (const h of hints.slice(0, 10)) ents.add("term", h.label, "mentions");
  const unread = report ? unreadLine(unreadPages(report), num(report.pagesCrawled)) : null;
  const counts = obj(report?.counts);
  const summary = [
    `Site audit of ${target}.`,
    !report
      ? ""
      : nothing
        ? `${NO_PAGE_READ}, so it has no score. ${whyNothingRead(report, target)}`
        : `Health ${fmt(report.siteHealth)}, GEO score ${fmt(report.geoScore)}, ${fmt(report.pagesCrawled)} pages crawled; ${fmt(counts?.errors)} errors, ${fmt(counts?.warnings)} warnings.${unread ? ` ${unread}.` : ""}`,
    hints.length ? `Top issues: ${hints.slice(0, 8).map((h) => `${str(h.label)} (${fmt(h.count)})`).join("; ")}.` : "",
    clip(nothing ? "" : analysis?.seoVerdict, 300),
    clip(nothing ? "" : analysis?.geoVerdict, 300),
  ];
  return {
    summary: summary.filter(Boolean).join(" "),
    property: hostOf(target),
    meta: { ...(nothing ? { subtitle: NOTHING_LINE } : {}), health: nothing ? null : num(report?.siteHealth), geo: nothing ? null : num(report?.geoScore), pages: num(report?.pagesCrawled) },
  };
};

const aivis: Extractor = (row, data, ents) => {
  const bundle = obj(data?.bundle);
  const combined = obj(bundle?.combined) ?? obj(bundle?.google);
  const brand = str(bundle?.brand) || str(combined?.brand);
  const site = str(bundle?.domain) || row.title || "";
  if (brand) ents.add("brand", brand, "about");
  ents.add("site", site, "about");
  const prompts = arr(combined?.prompts, 60)
    .map(obj)
    .filter((p): p is Obj => !!p && !!str(p.question))
    .sort((a, b) => (num(b.volume) ?? 0) - (num(a.volume) ?? 0));
  for (const p of prompts.slice(0, 8)) ents.add("prompt", p.question, "mentions");
  for (const s of arr(combined?.sov, 12)) ents.add("site", obj(s)?.domain, "mentions");
  for (const p of arr(combined?.topPages, 8)) ents.add("page", obj(p)?.url, "mentions");
  for (const c of arr(combined?.coMentions, 8)) ents.add("brand", obj(c)?.brand, "mentions");
  for (const k of arr(combined?.mentionKeywords, 10)) ents.add("term", obj(k)?.keyword, "mentions");
  const summary = [
    `AI visibility of ${brand || site}${site && brand ? ` (${site})` : ""}${row.location ? ` in ${row.location}` : ""}.`,
    combined
      ? `Score ${fmt(combined.score)}, ${fmt(combined.mentions)} mentions, ${fmt(combined.citations)} citations, share of voice ${fmt(combined.sovShare)}%.`
      : "",
    prompts.length ? `Prompts: ${prompts.slice(0, 5).map((p) => clip(p.question, 90)).join("; ")}.` : "",
    arr(combined?.sov, 6).length
      ? `Competing domains: ${arr(combined?.sov, 6).map((s) => str(obj(s)?.domain)).filter(Boolean).join(", ")}.`
      : "",
  ];
  return {
    label: brand && site ? `${brand} · ${site}` : undefined,
    summary: summary.filter(Boolean).join(" "),
    property: hostOf(site),
    meta: { score: num(combined?.score), mentions: num(combined?.mentions), citations: num(combined?.citations) },
  };
};

const brandperf: Extractor = (_row, data, ents) => {
  const report = obj(data?.report);
  const brand = str(report?.brand);
  const site = str(report?.domain);
  if (brand) ents.add("brand", brand, "about");
  ents.add("site", site, "about");
  for (const c of arr(report?.competitors, 10)) {
    const comp = obj(c);
    if (comp && comp.isYou !== true) ents.add("brand", comp.brand, "mentions");
  }
  for (const d of arr(report?.topDomains, 12)) ents.add("site", obj(d)?.domain, "mentions");
  for (const d of arr(report?.drivers, 10)) ents.add("term", obj(d)?.name, "mentions");
  const sentiment = obj(report?.sentiment);
  const summary = [
    `Brand performance of ${brand || site}${site ? ` (${site})` : ""}.`,
    report
      ? `Share of voice ${fmt(report.sov)}% (rank ${fmt(report.sovRank)}), sentiment ${fmt(sentiment?.score)}, ${fmt(report.mentions)} mentions.`
      : "",
    // The insight, strengths and weaknesses are prose written from AI assistants' answers.
    arr(report?.drivers, 6).length
      ? `Drivers: ${arr(report?.drivers, 6).map((d) => normTerm(obj(d)?.name)).filter(Boolean).join(", ")}.`
      : "",
  ];
  return {
    label: brand ? `${brand} — Brand Performance` : undefined,
    summary: summary.filter(Boolean).join(" "),
    property: hostOf(site),
    meta: { sov: num(report?.sov), sentiment: num(sentiment?.score) },
  };
};

const promptresearch: Extractor = (row, data, ents) => {
  const research = obj(data?.research);
  const seed = str(research?.seed) || row.title || row.query.split("::")[0] || row.query;
  ents.add("term", seed, "about");
  const cards: Obj[] = [];
  const categories = arr(research?.categories, 40).map(obj).filter((c): c is Obj => !!c);
  for (const cat of categories) {
    for (const card of arr(cat.cards, 40)) {
      const c = obj(card);
      if (c && str(c.prompt)) cards.push(c);
    }
  }
  cards.sort((a, b) => (num(b.aiSearchVolume) ?? 0) - (num(a.aiSearchVolume) ?? 0));
  for (const c of cards.slice(0, 8)) ents.add("prompt", c.prompt, "mentions");
  for (const cat of categories.slice(0, 10)) ents.add("term", cat.name, "mentions");
  const totals = obj(research?.totals);
  const summary = [
    `Prompt research for "${seed}"${row.location ? ` in ${row.location}` : ""}.`,
    totals ? `${fmt(totals.prompts)} prompts in ${fmt(totals.categories)} categories, ${fmt(totals.totalAiVolume)} AI search volume.` : "",
    categories.length ? `Categories: ${categories.slice(0, 8).map((c) => str(c.name)).filter(Boolean).join(", ")}.` : "",
    cards.length ? `Top prompts: ${cards.slice(0, 6).map((c) => clip(c.prompt, 90)).join("; ")}.` : "",
  ];
  return {
    label: seed,
    summary: summary.filter(Boolean).join(" "),
    meta: { prompts: num(totals?.prompts), volume: num(totals?.totalAiVolume) },
  };
};

const airesponses: Extractor = (row, data, ents) => {
  const bundle = obj(data?.bundle);
  const analysis = obj(bundle?.analysis);
  const prompt = str(bundle?.prompt) || row.query;
  ents.add("prompt", prompt, "about");
  const answers = arr(bundle?.answers, 8).map(obj).filter((a): a is Obj => !!a);
  for (const a of answers) {
    for (const s of arr(a.sources, 10)) ents.addUrl(obj(s)?.url, "mentions", true);
  }
  for (const b of arr(analysis?.brands, 10)) ents.add("brand", obj(b)?.name, "mentions");
  for (const t of arr(analysis?.relatedTopics, 10)) ents.add("term", t, "mentions");
  const summary = [
    `AI responses to "${clip(prompt, 200)}" from ${answers.map((a) => str(a.provider)).filter(Boolean).join(", ") || "assistants"}.`,
    // What the assistants said is theirs; which brands and sources they named is data.
    arr(analysis?.brands, 8).length
      ? `Brands named: ${arr(analysis?.brands, 8).map((b) => clip(obj(b)?.name, 40)).filter(Boolean).join(", ")}.`
      : "",
    `${answers.reduce((n, a) => n + arr(a.sources, 10).length, 0)} sources cited.`,
  ];
  return { label: clip(prompt, 120), summary: summary.filter(Boolean).join(" "), meta: { answers: answers.length } };
};

const llms: Extractor = (row, data, ents) => {
  const doc = obj(data?.doc);
  const site = str(doc?.domain) || row.query;
  ents.add("site", site, "about");
  const pages = arr(doc?.pages, 60).map(obj).filter((p): p is Obj => !!p);
  for (const p of pages.slice(0, 12)) ents.add("page", p.url, "mentions");
  const sections = arr(doc?.sectionOrder, 12).map(str).filter(Boolean);
  // By domain: the site's own name, description and section titles are its words, not ours.
  const summary = [
    `llms.txt for ${hostOf(site) ?? site}.`,
    doc ? `${fmt(doc.fetched)} pages read of ${fmt(doc.totalUrls)} discovered, ${sections.length} sections.` : "",
  ];
  return {
    label: `llms.txt · ${hostOf(site) ?? site}`,
    summary: summary.filter(Boolean).join(" "),
    property: hostOf(site),
    meta: { pages: num(doc?.fetched) },
  };
};

const chat: Extractor = (row, data, ents) => {
  const conversation = obj(data?.conversation);
  // A row's "Ask AI" quotes somebody else's content between fences (lib/rowPrompt.ts): the model
  // needed the words, the Brain must not keep them. Swap each quote for its source and link
  // before anything below reads the user's messages.
  let quotedRow = false;
  const messages = arr(conversation?.messages, 400)
    .map(obj)
    .filter((m): m is Obj => !!m && typeof m.content === "string")
    .map((m) => {
      if (m.role !== "user") return m;
      const stripped = stripQuotedRows(str(m.content));
      if (!stripped.quoted) return m;
      quotedRow = true;
      return { ...m, content: stripped.text };
    });
  const userText = messages
    .filter((m) => m.role === "user")
    .map((m) => str(m.content).slice(0, 4000))
    .join("\n");
  for (const phrase of keyphrases(userText, 8)) ents.add("term", phrase, "mentions");
  // URLs and domains from ANY message: an assistant citing a page is part of the conversation.
  const allText = messages.map((m) => str(m.content).slice(0, 6000)).join("\n");
  for (const url of urlsIn(allText, 20)) ents.addUrl(url, "mentions", true);
  for (const host of domainsIn(allText, 12)) ents.add("site", host, "mentions");
  const property = str(conversation?.property) || null;
  if (property && !property.startsWith("x:@")) ents.add("property", property, "about");

  const firstUser = messages.find((m) => m.role === "user");
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant" && str(m.content).trim());
  const title = str(conversation?.title) || row.title || "Conversation";
  // An answer written from tools — a fetched page, a web search, posts — paraphrases other
  // people's words, and so does a later "make it shorter" that ran no tools of its own but
  // restates them. So the answer is kept only when nothing in the whole conversation used a
  // tool or handed the model a link.
  const toolRuns = messages
    .filter((m) => m.role === "assistant")
    .reduce((n, m) => n + arr(m.toolRuns, 50).length, 0);
  const linked = quotedRow || messages.some((m) => m.role === "user" && urlsIn(str(m.content), 1).length > 0);
  // An @-mentioned earlier conversation is quoted to the model, answers from its tools included.
  const referenced = messages.some(
    (m) => m.role === "user" && arr(m.references, 20).some((r) => obj(r)?.type === "conversation"),
  );
  // An attached file or an included page can hold anybody's words (a saved article, a page
  // quoting search results), and the answer restates them like a tool's.
  const attached = messages.some((m) => m.role === "user" && (arr(m.attachments, 10).length > 0 || !!obj(m.pageContext)));
  const summary = [
    `Chat: ${clip(title, 120)}.`,
    firstUser ? `Asked: ${clip(firstUser.content, 500)}` : "",
    lastAssistant
      ? toolRuns
        ? `Answered using ${toolRuns} tool call${toolRuns === 1 ? "" : "s"}.`
        : linked
          ? "Answered from a linked page."
          : attached
            ? "Answered from attached files or an included page."
            : referenced
              ? "Answered from an earlier conversation."
              : `Answer: ${clip(lastAssistant.content, 800)}`
      : "",
  ];
  return {
    label: clip(title, 120),
    summary: summary.filter(Boolean).join("\n"),
    property,
    meta: { messages: messages.length, model: str(conversation?.model) || null },
  };
};

const EXTRACTORS: Record<HistoryTool, Extractor> = {
  keyword,
  serp,
  backlinks,
  domain,
  audit,
  aivis,
  brandperf,
  promptresearch,
  airesponses,
  llms,
  chat,
};

/** The columns that decide which item a saved result becomes. */
export type ResultKey = Pick<BrainHistoryRow, "id" | "tool" | "scope" | "query" | "engine" | "location" | "language">;

const sourceKeyOf = (id: string): string => `history:${id}`;

/** Chat rows are keyed by conversation id already; every other tool by its lookup fields. */
const keyOf = (row: ResultKey): string =>
  row.tool === "chat" ? row.query : runKey(row.query, row.engine, row.location, row.language);

/** The item a saved result becomes: the same id ./ingest gives its event. */
export const itemIdOf = (row: ResultKey): string => nodeIdFor(row.tool, keyOf(row) || sourceKeyOf(row.id), row.scope ?? "");

/**
 * One history row as a brain event. Never throws: an unreadable payload degrades to a bare
 * run node built from the row's own columns.
 */
export const eventFromHistory = (row: BrainHistoryRow): BrainEvent => {
  let data = obj(row.data);
  // A buffered row can still carry its JSON as a string.
  if (!data && typeof row.data === "string") {
    try {
      data = obj(JSON.parse(row.data));
    } catch {
      data = null;
    }
  }

  const ents = new Entities();
  let extracted: Extracted = { summary: "" };
  try {
    const extractor = EXTRACTORS[row.tool];
    if (extractor) extracted = extractor(row, data, ents);
  } catch {
    // Shape drift in an old row — keep the bare run node.
    extracted = { summary: "" };
  }

  const fallbackSummary = [row.title, row.subtitle].filter(Boolean).join(" — ");
  const summary = clip(extracted.summary || fallbackSummary || row.query, SUMMARY_MAX);

  return {
    sourceKey: sourceKeyOf(row.id),
    kind: row.tool,
    scope: row.scope ?? "",
    runKey: keyOf(row),
    label: clip(extracted.label || row.title || row.query || row.tool, 140),
    summary: summary || null,
    ref: row.id,
    href: hrefFor(row, data),
    property: extracted.property ?? null,
    meta: {
      historyId: row.id,
      query: row.query,
      engine: row.engine ?? null,
      location: row.location ?? null,
      language: row.language ?? null,
      subtitle: row.subtitle ?? null,
      ...(extracted.meta ?? {}),
    },
    entities: ents.all(),
    at: row.createdAt ?? undefined,
    replace: true,
  };
};

/** Keyphrase terms as entity refs — shared by the non-history events (trends, drafts). */
export const termEntities = (text: string, limit = 8): BrainEntityRef[] =>
  keyphrases(text, limit).map((label) => ({ kind: "term" as const, label, edge: "mentions" as const }));
