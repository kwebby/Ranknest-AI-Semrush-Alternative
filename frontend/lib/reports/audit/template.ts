/**
 * The client audit report as one self-contained HTML document, for the browser
 * that prints it (lib/pdf/print.ts) and for a browser's own Save as PDF when
 * that can't be done here.
 *
 *   (digest, narrative, brand, options) → HTML string. Pure: no I/O, no clock unless none is given.
 *
 * What it guarantees, because the document carries crawled URLs, AI text and user text to a
 * third party:
 *   - every string is escaped for where it lands: esc() for HTML text and attributes, cssString()
 *     for the running header and footer (CSS `content`), where any character that is not plainly
 *     safe becomes a hex escape — so neither "<script>" nor "</style>" can survive as markup;
 *   - no script, no event handler, no link, no external URL: the logo and fonts are data: URIs
 *     (checked again here), sample URLs are text, not links;
 *   - colours reach the CSS only as checked "#rrggbb", font stacks only as quoted letters.
 *
 * Layout: paged media. @page sets A4 or Letter and the margins; the running header and footer
 * (domain, client, footer line, "Page n of N") live in the page-margin boxes, so the shell needs
 * no header/footer template. The cover is a named page with no margin. The executive summary, the
 * findings and the appendix each open a page; the shorter sections (AI-search readiness,
 * performance, the roadmap) follow on the page before when they fit whole and start the next one
 * when they do not, so a findings list that ends near the top of a page does not leave the rest
 * of it blank. Findings, tiles and table rows do not split; headings stay with what follows. On
 * screen (the shell's cover capture, a browser fallback) the cover is exactly one page tall and
 * the rest reads as a centred column.
 */

import { contrast, readableOnWhite } from "@/lib/reports/brand/color";
import { SYSTEM_SANS_STACK, type ReportPageSize } from "@/lib/reports/brand/types";
import type { ResolvedBrand } from "@/lib/reports/brand/resolve";
import type { AuditDigest, DigestHint } from "./digest";
import { FINDINGS_FOR_DEPTH, type ReportDirections } from "./directions";
import { labelsWith, type ReportLabelKey, type ReportLabels } from "./labels";
import type { AuditNarrative, NarrativeFinding } from "./narrative";

export interface TemplateOptions {
  directions: ReportDirections;
  /** When the report was made (the cover date). Defaults to now. */
  madeAt?: string;
  /** Just the cover: the Settings preview. */
  coverOnly?: boolean;
}

/* ───────────────────────────── escaping ───────────────────────────── */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Text for HTML content or a quoted attribute. Control characters go too. */
export function esc(v: unknown): string {
  return String(v ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[&<>"']/g, (c) => ESC[c]);
}

/**
 * A CSS string literal, quotes included. Letters, digits, spaces and a few marks pass; everything
 * else — quotes, backslashes, "<", newlines, any non-ASCII — becomes a hex escape, which CSS reads
 * back as the same character but no HTML parser can see as a tag.
 */
export function cssString(v: unknown): string {
  // eslint-disable-next-line no-control-regex
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
  let out = "";
  for (const ch of s) {
    if (/[A-Za-z0-9 .,:·@&!?()+-]/.test(ch) && ch !== "\\") out += ch;
    else out += `\\${(ch.codePointAt(0) as number).toString(16)} `;
  }
  return `"${out}"`;
}

const HEX_RE = /^#[0-9a-f]{6}$/;
const color = (v: string, fallback: string) => (HEX_RE.test(v) ? v : fallback);
/** A font stack as CSS: quoted names and generic keywords only. */
const stack = (v: string) => (/^[A-Za-z0-9 ,"'-]+$/.test(v) ? v : SYSTEM_SANS_STACK);
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+=*$/;

/* ───────────────────────────── formatting ───────────────────────────── */

const LOCALES: Record<string, string> = {
  English: "en-GB",
  Spanish: "es-ES",
  French: "fr-FR",
  German: "de-DE",
  Portuguese: "pt-PT",
  Italian: "it-IT",
  Dutch: "nl-NL",
  Polish: "pl-PL",
  Swedish: "sv-SE",
  Danish: "da-DK",
  Norwegian: "nb-NO",
  Finnish: "fi-FI",
  Czech: "cs-CZ",
  Romanian: "ro-RO",
  Turkish: "tr-TR",
  Indonesian: "id-ID",
  Hindi: "hi-IN",
  Japanese: "ja-JP",
  Korean: "ko-KR",
  "Chinese (Simplified)": "zh-CN",
};
const LANG_CODES: Record<string, string> = Object.fromEntries(Object.entries(LOCALES).map(([k, v]) => [k, v.split("-")[0]]));

function fmtDate(iso: string, lang: string, style: "long" | "short" = "long"): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  try {
    return new Date(t).toLocaleDateString(LOCALES[lang] ?? "en-GB", {
      day: "numeric",
      month: style === "long" ? "long" : "short",
      year: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return new Date(t).toISOString().slice(0, 10);
  }
}

function fmtNum(n: number, lang: string): string {
  try {
    return new Intl.NumberFormat(LOCALES[lang] ?? "en-GB", { maximumFractionDigits: 2 }).format(n);
  } catch {
    return String(n);
  }
}

function fmtDuration(ms: number | null, L: ReportLabels): string {
  if (!ms) return L.unknown;
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return s ? `${m} min ${s} s` : `${m} min`;
  return s ? `${s} s` : "< 1 s";
}

type Tone = "good" | "fair" | "poor";
const scoreTone = (v: number): Tone => (v >= 75 ? "good" : v >= 50 ? "fair" : "poor");
const TONE_STROKE: Record<Tone, string> = { good: "#10b981", fair: "#f59e0b", poor: "#ef4444" };

/** The run's grade word (lib/audit AuditGrade) → its label. "Critical" is the grade's, not a crawler's. */
const GRADE_LABELS: Record<string, ReportLabelKey> = {
  excellent: "excellent",
  good: "good",
  fair: "fair",
  poor: "poor",
  critical: "criticalGrade",
};

function gradeWord(v: number, L: ReportLabels): string {
  if (v >= 90) return L.excellent;
  if (v >= 75) return L.good;
  if (v >= 50) return L.fair;
  if (v >= 25) return L.poor;
  return L.criticalGrade;
}

/** Up/down arrow, sign and size of a change; `goodWhen` says which direction is good news. */
function delta(v: number | null, goodWhen: "up" | "down", lang: string, L: ReportLabels): string {
  if (v === null) return "";
  if (v === 0) return `<span class="delta flat">${esc(L.unchanged)}</span>`;
  const up = v > 0;
  const good = goodWhen === "up" ? up : !up;
  return `<span class="delta ${good ? "pos" : "neg"}"><span aria-hidden="true">${up ? "↑" : "↓"}</span> ${up ? "+" : "−"}${esc(fmtNum(Math.abs(v), lang))}</span>`;
}

/* ───────────────────────────── pieces ───────────────────────────── */

const CIRC = 2 * Math.PI * 15.9;

function ring(value: number, size: string): string {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const tone = scoreTone(v);
  return `<svg class="ring" viewBox="0 0 36 36" width="${size}" height="${size}" role="img" aria-label="${v} / 100">
<circle cx="18" cy="18" r="15.9" fill="none" stroke="#e8eaee" stroke-width="2.6"/>
<circle cx="18" cy="18" r="15.9" fill="none" stroke="${TONE_STROKE[tone]}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="${((v / 100) * CIRC).toFixed(2)} ${CIRC.toFixed(2)}" transform="rotate(-90 18 18)"/>
<text x="18" y="20.2" text-anchor="middle" class="ring-num">${v}</text>
<text x="18" y="25.4" text-anchor="middle" class="ring-of">/ 100</text>
</svg>`;
}

function bar(label: string, score: number, extra = ""): string {
  const v = Math.max(0, Math.min(100, Math.round(score)));
  return `<div class="bar-row"><span class="bar-label">${esc(label)}${extra}</span><span class="bar-track"><span class="bar-fill ${scoreTone(v)}" style="width:${v}%"></span></span><span class="bar-val">${v}</span></div>`;
}

/** Three dots, `n` of them filled: a level without colour alone (the word sits next to it). */
function dots(n: number): string {
  return `<span class="dots" aria-hidden="true">${[1, 2, 3].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span>`;
}

const IMPACT_N = { high: 3, medium: 2, low: 1 } as const;
const EFFORT_N = { small: 1, medium: 2, large: 3 } as const;

/** Fixed rules listed on the summary page; the rest are counted ("+ 2 more"). */
const FIXED_SHOWN = 4;
/** An executive summary longer than this prints a size smaller (the writer's limit is 1,400). */
const DENSE_SUMMARY_CHARS = 1000;

function sectionHead(num: number, title: string, intro?: string): string {
  return `<header class="sec-head"><div class="sec-num">${String(num).padStart(2, "0")}</div><h2>${esc(title)}</h2>${intro ? `<p class="sec-intro">${esc(intro)}</p>` : ""}</header>`;
}

function paragraphs(text: string, cls = ""): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p${cls ? ` class="${cls}"` : ""}>${esc(p)}</p>`)
    .join("");
}

function reach(h: DigestHint, L: ReportLabels, lang: string, short = false): string {
  if (h.siteLevel) return esc(L.siteWide);
  return `${esc(fmtNum(h.count, lang))} ${esc(h.count === 1 ? L.page : L.pages)} · ${esc(fmtNum(h.coverage, lang))}%${short ? "" : ` ${esc(L.ofPagesChecked)}`}`;
}

function trend(h: DigestHint, L: ReportLabels, lang: string): string {
  if (h.trend === null) return "";
  if (h.trend === "new") return `<span class="trend neg">${esc(L.newSinceLast)}</span>`;
  if (h.trend === "same" || h.previousCount === null) return "";
  return `<span class="trend ${h.trend === "better" ? "pos" : "neg"}">${esc(L.previously)}: ${esc(fmtNum(h.previousCount, lang))}</span>`;
}

function severityTag(sev: DigestHint["severity"], L: ReportLabels): string {
  return `<span class="sev sev-${sev}">${esc(L[sev])}</span>`;
}

/* ───────────────────────────── sections ───────────────────────────── */

function cover(d: AuditDigest, brand: ResolvedBrand, dir: ReportDirections, L: ReportLabels, madeAt: string): string {
  const lang = dir.language;
  const logo = brand.logo && DATA_IMAGE_RE.test(brand.logo) ? brand.logo : null;
  const mark = logo
    ? `<img class="cover-logo" src="${esc(logo)}" alt="${esc(brand.name || "Logo")}">`
    : brand.name
      ? `<div class="cover-wordmark">${esc(brand.name)}</div>`
      : "";
  const domainSize = d.domain.length <= 16 ? 44 : d.domain.length <= 24 ? 36 : d.domain.length <= 34 ? 28 : 22;
  const facts: string[] = [];
  if (dir.clientName) facts.push(`<div class="fact"><div class="fact-k">${esc(L.preparedFor)}</div><div class="fact-v">${esc(dir.clientName)}</div></div>`);
  if (brand.preparedBy) facts.push(`<div class="fact"><div class="fact-k">${esc(L.preparedBy)}</div><div class="fact-v">${esc(brand.preparedBy)}</div></div>`);
  facts.push(`<div class="fact"><div class="fact-k">${esc(L.date)}</div><div class="fact-v">${esc(fmtDate(madeAt, lang))}</div></div>`);
  return `<section class="cover">
<div class="cover-top">${mark}<div class="cover-kicker">${esc(L.coverEyebrow)}</div></div>
<div class="cover-main">
<div class="cover-rule"></div>
<h1 class="cover-domain" style="font-size:${domainSize}pt">${esc(d.domain)}</h1>
<p class="cover-sub">${esc(L.coverSubtitle)}</p>
${d.demo ? `<p class="cover-demo">${esc(L.sampleData)}</p>` : ""}
</div>
<div class="cover-band">
<div class="cover-facts">${facts.join("")}</div>
${brand.contact ? `<div class="cover-contact">${esc(brand.contact)}</div>` : ""}
</div>
</section>`;
}

function executive(d: AuditDigest, n: AuditNarrative, dir: ReportDirections, L: ReportLabels, num: number): string {
  const lang = dir.language;
  const compare = dir.compare && d.previous && d.delta ? d.delta : null;
  const since = compare && d.previous ? `<div class="since">${esc(L.sinceLast)} · ${esc(fmtDate(d.previous.savedAt, lang, "short"))}</div>` : "";
  const score = (label: string, value: number, grade: string, change: number | null) =>
    `<div class="score">${ring(value, "26mm")}<div class="score-text"><div class="score-label">${esc(label)}</div><div class="score-grade ${scoreTone(value)}">${esc(grade)}</div>${compare ? `<div>${delta(change, "up", lang, L)}</div>` : ""}</div></div>`;
  const tile = (label: string, value: number, change: number | null, goodWhen: "up" | "down") =>
    `<div class="tile"><div class="tile-v">${esc(fmtNum(value, lang))}</div><div class="tile-k">${esc(label)}</div>${compare ? delta(change, goodWhen, lang, L) : ""}</div>`;
  const gradeKey = GRADE_LABELS[(d.grade || "").toLowerCase()];
  const grade = gradeKey ? L[gradeKey] : d.grade;
  // What the last audit had and this one does not. It sits under the AI-search column, in the
  // space the shorter list leaves: as a block of its own at the foot of the page, a long summary
  // pushed it onto a page by itself.
  const fixed =
    compare && d.resolved.length
      ? `<div class="fixed keep"><div class="lbl">${esc(L.fixedSinceLast)}</div><ul>${d.resolved
          .slice(0, FIXED_SHOWN)
          .map((r) => `<li><span class="tick" aria-hidden="true">✓</span>${esc(r.label)} <span class="muted">(${esc(L.previously)}: ${esc(fmtNum(r.previousCount, lang))})</span></li>`)
          .join("")}</ul>${d.resolved.length > FIXED_SHOWN ? `<div class="fixed-more">+ ${esc(fmtNum(d.resolved.length - FIXED_SHOWN, lang))} ${esc(L.more)}</div>` : ""}</div>`
      : "";
  // A summary near the writer's limit sets a size smaller, so the page still holds the scores,
  // the summary and both category lists.
  const dense = n.executiveSummary.length > DENSE_SUMMARY_CHARS;
  return `<section class="section">
${sectionHead(num, L.executiveSummary)}
<div class="scores keep">
${score(L.siteHealth, d.siteHealth, grade, compare?.siteHealth ?? null)}
${score(L.aiReadiness, d.geoScore, gradeWord(d.geoScore, L), compare?.geoScore ?? null)}
<div class="tiles">
${tile(L.pagesCrawled, d.pagesCrawled, null, "up")}
${tile(L.errors, d.counts.errors, compare?.errors ?? null, "down")}
${tile(L.warnings, d.counts.warnings, compare?.warnings ?? null, "down")}
${tile(L.notices, d.counts.notices, compare?.notices ?? null, "down")}
</div>
</div>
${since}
<div class="lead${dense ? " dense" : ""}">${paragraphs(n.executiveSummary)}</div>
<div class="cats keep">
<div class="cat-col"><div class="lbl">${esc(L.seoCategories)}</div>${d.categories.map((c) => bar(c.label, c.score)).join("")}</div>
<div class="cat-col"><div class="lbl">${esc(L.geoCategories)}</div>${d.geoCategories.map((c) => bar(c.label, c.score)).join("")}${fixed}</div>
</div>
</section>`;
}

function finding(f: NarrativeFinding, h: DigestHint, i: number, L: ReportLabels, lang: string, compact: boolean): string {
  const tags = `<div class="f-tags">${severityTag(h.severity, L)}<span class="tag">${esc(h.categoryLabel)}</span><span class="meter">${esc(L.impact)} ${dots(IMPACT_N[f.impact])} ${esc(L[f.impact])}</span><span class="meter">${esc(L.effort)} ${dots(EFFORT_N[f.effort])} ${esc(L[f.effort])}</span></div>`;
  const found = `<div class="f-found"><span class="f-reach">${reach(h, L, lang)}</span>${h.siteLevel ? "" : `<span class="cov"><span class="cov-fill" style="width:${Math.max(2, Math.min(100, h.coverage))}%"></span></span>`}${trend(h, L, lang)}</div>`;
  if (compact) {
    // The summary's card: the number beside the title only, then every line at the card's full
    // width — severity, category and reach on one line, impact and effort on the next — so four
    // written findings and the roadmap share one page.
    return `<article class="finding compact">
<div class="f-head"><span class="f-num">${i}</span><h3>${esc(f.title)}</h3></div>
<div class="f-tags">${severityTag(h.severity, L)}<span class="tag">${esc(h.categoryLabel)}</span><span class="f-reach">${reach(h, L, lang, true)}</span>${trend(h, L, lang)}</div>
<div class="f-tags f-meters"><span class="meter">${esc(L.impact)} ${dots(IMPACT_N[f.impact])} ${esc(L[f.impact])}</span><span class="meter">${esc(L.effort)} ${dots(EFFORT_N[f.effort])} ${esc(L[f.effort])}</span></div>
<p class="f-fix"><span class="lbl-inline">${esc(L.howToFix)}</span> ${esc(f.fix)}</p>
</article>`;
  }
  // The rule's own name under "What we found", unless the heading already is it (the built-in
  // summary titles findings by the rule name; the AI writes its own titles).
  const what = f.title.trim().toLowerCase() === h.label.trim().toLowerCase() ? "" : `<p class="f-what">${esc(h.label)}</p>`;
  const urls = h.samples.length
    ? `<div class="f-urls"><div class="lbl">${esc(L.affectedPages)}${h.count > h.samples.length ? ` · ${esc(fmtNum(h.samples.length, lang))} ${esc(L.pageOf)} ${esc(fmtNum(h.count, lang))}` : ""}</div><ul>${h.samples.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></div>`
    : "";
  return `<article class="finding">
<div class="f-head"><span class="f-num">${i}</span><div class="f-title"><h3>${esc(f.title)}</h3>${tags}</div></div>
<div class="f-body">
<div class="f-col"><div class="lbl">${esc(L.whatWeFound)}</div>${what}${found}<div class="lbl">${esc(L.whyItMatters)}</div><p>${esc(f.whyItMatters)}</p></div>
<div class="f-col"><div class="lbl">${esc(L.howToFix)}</div><p>${esc(f.fix)}</p>${urls}</div>
</div>
</article>`;
}

/** The findings the report prints: the narrative's, for rules the digest has, capped by depth. */
function featuredFindings(d: AuditDigest, n: AuditNarrative, dir: ReportDirections): { f: NarrativeFinding; h: DigestHint }[] {
  const byId = new Map(d.hints.map((h) => [h.id, h]));
  return n.keyFindings
    .slice(0, FINDINGS_FOR_DEPTH[dir.depth])
    .map((f) => ({ f, h: byId.get(f.hintId) }))
    .filter((x): x is { f: NarrativeFinding; h: DigestHint } => !!x.h);
}

function findings(list: { f: NarrativeFinding; h: DigestHint }[], dir: ReportDirections, L: ReportLabels, num: number, compact: boolean): string {
  return `<section class="section${compact ? " compact-section" : ""}">
${sectionHead(num, L.keyFindings, L.keyFindingsIntro)}
<div class="${compact ? "findings-grid" : "findings"}">${list.map((x, i) => finding(x.f, x.h, i + 1, L, dir.language, compact)).join("")}</div>
</section>`;
}

/**
 * Where AI answers cite the site (the audit's AI Visibility scopes), under the crawler table: the counts,
 * the most-cited pages and folders. Addresses are text, never links. Empty when the scopes didn't run.
 */
function aiCitations(d: AuditDigest, L: ReportLabels, lang: string): string {
  const a = d.aiCitations;
  if (!a) return "";
  const platformLabel = (p: string) => (p === "google" ? L.aiOverviews : p === "chat_gpt" ? L.chatGpt : p);
  const tile = (label: string, value: number) => `<div class="tile"><div class="tile-v">${esc(fmtNum(value, lang))}</div><div class="tile-k">${esc(label)}</div></div>`;
  const tiles = [
    ...(a.mentions !== null ? [tile(L.citedMentions, a.mentions)] : []),
    ...(a.volume !== null ? [tile(L.aiSearchVolume, a.volume)] : []),
    ...a.platforms.map((p) => tile(platformLabel(p.platform), p.mentions)),
    ...(a.readNotCited !== null ? [tile(L.readNotCited, a.readNotCited)] : []),
  ].join("");
  const pages = a.pages.length
    ? `<table class="tbl aicite keep"><thead><tr><th>${esc(L.mostCitedPages)}</th><th class="num">${esc(L.mentions)}</th><th class="num">${esc(L.aiSearchVolume)}</th></tr></thead><tbody>${a.pages
        .map((p) => `<tr><td class="url">${esc(p.url)}</td><td class="num">${esc(fmtNum(p.mentions, lang))}</td><td class="num">${esc(fmtNum(p.volume, lang))}</td></tr>`)
        .join("")}</tbody></table>`
    : "";
  const folders = a.sections.length
    ? `<table class="tbl aicite keep"><thead><tr><th>${esc(L.citedFolders)}</th><th class="num">${esc(L.pagesCrawled)}</th><th class="num">${esc(L.mentions)}</th></tr></thead><tbody>${a.sections
        .map((x) => `<tr><td class="url">${esc(x.path)}</td><td class="num">${esc(fmtNum(x.pages, lang))}</td><td class="num">${esc(fmtNum(x.mentions, lang))}</td></tr>`)
        .join("")}</tbody></table>`
    : "";
  return `<div class="aicite-block"><div class="lbl">${esc(L.aiCitations)} <span class="muted">· ${esc(a.market)}</span></div>
${tiles ? `<div class="aicite-tiles keep">${tiles}</div>` : ""}
${pages}
${folders}</div>`;
}

/**
 * Google and Bing for the audited site's property (only when it has Bing connected): each engine's
 * clicks and impressions, Bing's share, and a few sentences worked out from the numbers. Text only.
 */
function searchEngines(d: AuditDigest, L: ReportLabels, num: number, lang: string): string {
  const s = d.searchEngines;
  if (!s) return "";
  const row = (name: string, v: { clicks: number; impressions: number } | null) =>
    v ? `<tr><td class="strong">${esc(name)}</td><td class="num">${esc(fmtNum(v.clicks, lang))}</td><td class="num">${esc(fmtNum(v.impressions, lang))}</td></tr>` : "";
  const share = s.bingShare === null ? "" : `<div class="aicite-tiles keep"><div class="tile"><div class="tile-v">${esc(fmtNum(Math.round(s.bingShare * 10) / 10, lang))}%</div><div class="tile-k">${esc(L.bingShare)}</div></div></div>`;
  const notes = s.sentences.length ? `<div class="lbl">${esc(L.whatStandsOut)}</div><ul class="engines-notes keep">${s.sentences.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "";
  return `<section class="section flow engines">
${sectionHead(num, L.searchEngines, L.searchEnginesIntro)}
<table class="tbl engines keep"><thead><tr><th>${esc(L.searchEngine)}</th><th class="num">${esc(L.clicks)}</th><th class="num">${esc(L.impressions)}</th></tr></thead><tbody>${row("Google", s.google)}${row("Bing", s.bing)}</tbody></table>
${share}
${notes}
${s.window ? `<p class="muted engines-window">${esc(s.window)}</p>` : ""}
</section>`;
}

function aiReadiness(d: AuditDigest, n: AuditNarrative, L: ReportLabels, num: number, lang = "English"): string {
  const kind = (k: string) => (k === "search" ? L.search : k === "user" ? L.user : L.training);
  const rows = d.aiBots
    .map(
      (b) =>
        `<tr><td class="strong bot">${esc(b.bot)}${b.critical ? ` <span class="crit">${esc(L.critical)}</span>` : ""}</td><td>${esc(b.vendor)}</td><td>${esc(kind(b.kind))}</td><td>${
          b.allowed ? `<span class="ok"><span aria-hidden="true">✓</span> ${esc(L.allowed)}</span>` : `<span class="bad"><span aria-hidden="true">✕</span> ${esc(L.blocked)}</span>`
        }</td></tr>`,
    )
    .join("");
  const check = (label: string, ok: boolean) =>
    `<div class="check"><span class="${ok ? "ok" : "bad"}"><span aria-hidden="true">${ok ? "✓" : "✕"}</span> ${esc(ok ? L.yes : L.no)}</span><span>${esc(label)}</span></div>`;
  // The crawler table runs the full width, one line a crawler (in a side column every row wrapped
  // to two), and the llms.txt checks take one line under it. The GEO category scores are on the
  // executive summary page already; repeated here they made the section too tall to follow the
  // findings on their last page.
  return `<section class="section flow">
${sectionHead(num, L.aiReadiness)}
<div class="lead">${paragraphs(n.geoSummary)}</div>
<div class="lbl">${esc(L.aiCrawlers)}</div>
${rows ? `<table class="tbl bots"><thead><tr><th>${esc(L.crawler)}</th><th>${esc(L.company)}</th><th>${esc(L.usedFor)}</th><th>${esc(L.access)}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="muted">${esc(L.unknown)}</p>`}
<div class="panel llms keep"><div class="lbl">${esc(L.llmsTxt)}</div><div class="checks">${check(L.llmsPresent, d.llmsTxt.found)}${check(L.llmsValid, d.llmsTxt.valid)}${check(L.llmsFull, d.llmsTxt.fullFound)}</div></div>
${aiCitations(d, L, lang)}
</section>`;
}

function performance(d: AuditDigest, n: AuditNarrative, dir: ReportDirections, L: ReportLabels, num: number): string {
  const lang = dir.language;
  const lcpTone = (v: number | null): Tone | null => (v === null ? null : v <= 2.5 ? "good" : v <= 4 ? "fair" : "poor");
  const clsTone = (v: number | null): Tone | null => (v === null ? null : v <= 0.1 ? "good" : v <= 0.25 ? "fair" : "poor");
  const tbtTone = (v: number | null): Tone | null => (v === null ? null : v <= 200 ? "good" : v <= 600 ? "fair" : "poor");
  const perfTone = (v: number | null): Tone | null => (v === null ? null : v >= 90 ? "good" : v >= 50 ? "fair" : "poor");
  const word = (t: Tone | null) => (t === "good" ? L.good : t === "fair" ? L.needsWork : t === "poor" ? L.poor : "");
  const cell = (v: number | null, t: Tone | null, unit = "") =>
    v === null ? `<td class="num muted">–</td>` : `<td class="num"><span class="pill ${t}">${esc(fmtNum(v, lang))}${unit}</span></td>`;
  let vitals = "";
  if (d.cwv.measured && d.cwv.median) {
    const m = d.cwv.median;
    const vt = (label: string, v: number | null, t: Tone | null, unit: string) =>
      `<div class="vital ${t ?? ""}"><div class="vital-v">${v === null ? "–" : `${esc(fmtNum(v, lang))}<small>${unit}</small>`}</div><div class="vital-k">${esc(label)}</div><div class="vital-w">${esc(word(t))}</div></div>`;
    vitals = `<div class="lbl">${esc(L.coreWebVitals)}</div>
<div class="vitals keep">${vt(L.performanceScore, m.performance, perfTone(m.performance), "")}${vt("LCP", m.lcp, lcpTone(m.lcp), " s")}${vt("CLS", m.cls, clsTone(m.cls), "")}${vt("TBT", m.tbt, tbtTone(m.tbt), " ms")}</div>
<table class="tbl cwv"><thead><tr><th>${esc(L.url)}</th><th class="num">${esc(L.performanceScore)}</th><th class="num">LCP</th><th class="num">CLS</th><th class="num">TBT</th></tr></thead><tbody>${d.cwv.rows
      .map((r) => `<tr><td class="url">${esc(r.url)}</td>${cell(r.performance, perfTone(r.performance))}${cell(r.lcp, lcpTone(r.lcp), " s")}${cell(r.cls, clsTone(r.cls))}${cell(r.tbt, tbtTone(r.tbt), " ms")}</tr>`)
      .join("")}</tbody></table>`;
  }
  return `<section class="section flow">
${sectionHead(num, L.performance)}
<div class="lead">${paragraphs(n.performanceSummary)}</div>
${vitals}
</section>`;
}

function roadmap(d: AuditDigest, n: AuditNarrative, dir: ReportDirections, brand: ResolvedBrand, L: ReportLabels, num: number, compact: boolean): string {
  const byId = new Map(d.hints.map((h) => [h.id, h]));
  const featured = new Map(n.keyFindings.map((f, i) => [f.hintId, i + 1]));
  // A site with nothing to fix gets the closing words and the contact, not three empty columns.
  const empty = !n.roadmap.now.length && !n.roadmap.next.length && !n.roadmap.later.length;
  const col = (key: "now" | "next" | "later", hint: string) => {
    // The summary keeps to two pages after the cover: three steps a column.
    const items = n.roadmap[key].slice(0, compact ? 3 : undefined);
    return `<div class="rm-col rm-${key}"><div class="rm-head"><div class="rm-title">${esc(L[key])}</div><div class="rm-hint">${esc(hint)}</div></div><ol>${items
      .map((it) => {
        const h = it.hintId ? byId.get(it.hintId) : undefined;
        // The summary points at its finding ("#2") at the end of the line; the full roadmap adds
        // how far the issue reaches on a line of its own.
        const ref = !h
          ? ""
          : compact
            ? featured.has(h.id)
              ? ` <span class="rm-ref">#${featured.get(h.id)}</span>`
              : ""
            : `<div class="rm-ref">${featured.has(h.id) ? `#${featured.get(h.id)} · ` : ""}${reach(h, L, dir.language)}</div>`;
        return `<li><span class="box" aria-hidden="true"></span><div>${esc(it.action)}${ref}</div></li>`;
      })
      .join("")}</ol></div>`;
  };
  const contact =
    !compact && (brand.preparedBy || brand.contact)
      ? `<div class="contact keep"><div class="lbl">${esc(L.questions)}</div>${brand.preparedBy ? `<div class="strong">${esc(brand.preparedBy)}</div>` : ""}${brand.contact ? `<div>${esc(brand.contact)}</div>` : ""}</div>`
      : "";
  // The summary has no room for a closing paragraph under the columns (one line alone on a third
  // page): its closing words introduce the roadmap instead.
  const intro = compact && n.closing ? n.closing.replace(/\s*\n+\s*/g, " ") : L.roadmapIntro;
  return `<section class="section flow${compact ? " compact-section" : ""}">
${sectionHead(num, L.roadmap, intro)}
${empty ? "" : `<div class="roadmap keep">${col("now", L.nowHint)}${col("next", L.nextHint)}${col("later", L.laterHint)}</div>`}
${!compact && n.closing ? `<div class="closing keep">${paragraphs(n.closing)}</div>` : ""}
${contact}
</section>`;
}

function appendix(d: AuditDigest, dir: ReportDirections, L: ReportLabels, num: number): string {
  const lang = dir.language;
  const rows = d.hints
    .map(
      (h) =>
        `<tr><td>${severityTag(h.severity, L)}</td><td class="strong">${esc(h.label)}</td><td>${esc(h.categoryLabel)}</td><td class="num">${h.siteLevel ? esc(L.siteWide) : esc(fmtNum(h.count, lang))}</td><td class="num">${h.siteLevel ? "–" : `${esc(fmtNum(h.coverage, lang))}%`}</td></tr>`,
    )
    .join("");
  const m = d.methodology;
  const limits = [m.maxPages !== null ? `${fmtNum(m.maxPages, lang)} ${L.pages}` : "", m.maxDepth !== null ? `${L.maxDepth} ${fmtNum(m.maxDepth, lang)}` : ""].filter(Boolean).join(" · ");
  const def = (k: string, v: string) => `<div class="def"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`;
  return `<section class="section">
${sectionHead(num, `${L.appendix} · ${L.allIssues}`)}
<table class="tbl issues"><thead><tr><th>${esc(L.severity)}</th><th>${esc(L.issue)}</th><th>${esc(L.category)}</th><th class="num">${esc(L.pages)}</th><th class="num">${esc(L.coverage)}</th></tr></thead><tbody>${rows}</tbody></table>
<div class="method keep">
<h3 class="method-title">${esc(L.methodology)}</h3>
<dl>
${def(L.auditDate, fmtDate(m.generatedAt, lang))}
${def(L.pagesCrawled, fmtNum(m.pagesCrawled, lang))}
${def(L.rendering, m.jsRendered ? L.jsRendered : L.htmlOnly)}
${def(L.crawlTime, fmtDuration(m.durationMs, L))}
${limits ? def(L.crawlLimits, limits) : ""}
${m.respectRobots !== null ? def(L.robotsTxt, m.respectRobots ? L.respected : L.ignored) : ""}
${m.includeSubdomains !== null ? def(L.subdomains, m.includeSubdomains ? L.included : L.excluded) : ""}
${def(L.searchConsole, m.gscConnected ? L.connected : L.notConnected)}
${def(L.coreWebVitals, m.cwvPages ? `${fmtNum(m.cwvPages, lang)} ${L.pages}` : L.notMeasured)}
${def(L.scoring, L.scoringText)}
</dl>
</div>
</section>`;
}

/* ───────────────────────────── styles ───────────────────────────── */

const PAGE: Record<ReportPageSize, { w: string; h: string }> = {
  A4: { w: "210mm", h: "297mm" },
  Letter: { w: "215.9mm", h: "279.4mm" },
};

function styles(brand: ResolvedBrand, size: ReportPageSize, running: { topLeft: string; topRight: string; bottomLeft: string }, L: ReportLabels): string {
  const p = brand.palette;
  const primary = color(p.primary, "#1e293b");
  const onPrimary = color(p.onPrimary, "#ffffff");
  const primaryText = color(p.primaryText, "#1e293b");
  const accent = color(p.accent, primary);
  const accentText = color(p.accentText, primaryText);
  const wash = color(p.primaryWash, "#f1f5f9");
  const accentWash = color(p.accentWash, "#f1f5f9");
  // The secondary colour carries the supporting text and the table rules (what Settings promises
  // for it): darkened as far as each needs to read on white — text at 4.5:1, a rule at 3:1.
  const secondary = color(p.secondary, "#475569");
  const secondaryText = readableOnWhite(secondary, 4.5);
  const secondaryRule = readableOnWhite(secondary, 3);
  // The band's second stripe only when the accent shows against the primary.
  const stripe = contrast(accent, primary) >= 1.6 ? accent : onPrimary === "#ffffff" ? "#ffffff" : "#111827";
  const heading = stack(brand.heading.stack);
  const body = stack(brand.body.stack);
  const page = PAGE[size];
  const box = `font-family: ${body}; font-size: 7.5pt; color: #6b7280;`;
  // Running header and footer: CSS strings, escaped (cssString), in the page-margin boxes.
  return `
@page { size: ${size === "A4" ? "A4" : "letter"}; margin: 21mm 17mm 19mm 17mm;
  @top-left { content: ${cssString(running.topLeft)}; ${box} vertical-align: bottom; padding-bottom: 5mm; }
  @top-right { content: ${cssString(running.topRight)}; ${box} vertical-align: bottom; padding-bottom: 5mm; }
  @bottom-left { content: ${cssString(running.bottomLeft)}; ${box} vertical-align: top; padding-top: 5mm; }
  @bottom-right { content: ${cssString(`${L.pageWord} `)} counter(page) ${cssString(` ${L.pageOf} `)} counter(pages); ${box} vertical-align: top; padding-top: 5mm; }
}
@page cover { margin: 0; @top-left { content: none } @top-right { content: none } @bottom-left { content: none } @bottom-right { content: none } }
:root { --primary: ${primary}; --on-primary: ${onPrimary}; --primary-text: ${primaryText}; --accent: ${accent}; --accent-text: ${accentText};
  --wash: ${wash}; --accent-wash: ${accentWash}; --stripe: ${stripe}; --secondary-text: ${secondaryText}; --secondary-rule: ${secondaryRule}; --ink: #111827; --body: #1f2937; --muted: #6b7280; --line: #e5e7eb; --soft: #f7f8fa;
  --good: #047857; --fair: #b45309; --poor: #b91c1c; --heading: ${heading}; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: ${body}; font-size: 9.4pt; line-height: 1.5; color: var(--body); background: #fff; font-kerning: normal; }
h1, h2, h3, .ring-num, .tile-v, .vital-v, .f-num, .rm-title, .cover-wordmark { font-family: var(--heading); color: var(--ink); }
p { margin: 0 0 2.2mm; orphans: 3; widows: 3; }
ul, ol { margin: 0; padding: 0; list-style: none; }
.muted { color: var(--muted); }
.strong { font-weight: 700; color: var(--ink); }
.keep { break-inside: avoid; }
.lbl { font-size: 7pt; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: var(--muted); margin: 0 0 1.6mm; break-after: avoid; }
.lbl-inline { font-size: 7pt; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: var(--muted); margin-right: 1.2mm; }

/* cover */
.cover { page: cover; position: relative; width: 100%; height: ${page.h}; overflow: hidden; break-after: page; background: #fff; }
.cover-top { display: flex; align-items: center; justify-content: space-between; gap: 10mm; padding: 17mm 18mm 0; }
.cover-logo { max-height: 15mm; max-width: 70mm; object-fit: contain; object-position: left center; display: block; }
.cover-wordmark { font-size: 15pt; font-weight: 700; color: var(--primary-text); letter-spacing: -.01em; max-width: 110mm; }
.cover-kicker { font-size: 7.5pt; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: var(--secondary-text); margin-left: auto; white-space: nowrap; }
.cover-kicker:first-child { margin-left: 0; } /* no logo or name: the kicker opens the page on the left */
.cover-main { position: absolute; left: 18mm; right: 18mm; top: 92mm; }
.cover-rule { width: 22mm; height: 2.2mm; background: var(--accent); margin-bottom: 9mm; }
.cover-domain { margin: 0; font-weight: 700; line-height: 1.04; letter-spacing: -.025em; overflow-wrap: anywhere; color: var(--ink); }
.cover-sub { margin: 6mm 0 0; font-size: 13pt; line-height: 1.4; color: var(--secondary-text); max-width: 130mm; }
.cover-demo { display: inline-block; margin-top: 5mm; padding: 1mm 3mm; border: .3mm solid var(--line); border-radius: 1mm; font-size: 8pt; color: var(--muted); }
.cover-band { position: absolute; left: 0; right: 0; bottom: 0; min-height: 62mm; padding: 15mm 18mm 14mm; background: var(--primary); color: var(--on-primary); border-top: 2.2mm solid var(--stripe); }
.cover-facts { display: flex; flex-wrap: wrap; gap: 6mm 14mm; }
.fact { min-width: 38mm; max-width: 80mm; }
.fact-k { font-size: 7pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; opacity: .78; margin-bottom: 1.4mm; }
.fact-v { font-size: 12pt; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; font-family: var(--heading); color: var(--on-primary); }
.cover-contact { margin-top: 8mm; font-size: 9pt; opacity: .88; overflow-wrap: anywhere; }

/* sections */
.section { break-before: page; }
/* A short section follows on the same page when it fits whole, else it starts the next one. */
.section.flow { break-before: auto; break-inside: avoid; margin-top: 13mm; }
.sec-head { margin: 0 0 6mm; break-after: avoid; break-inside: avoid; }
.sec-num { font-family: var(--heading); font-size: 9pt; font-weight: 700; color: var(--accent-text); letter-spacing: .08em; margin-bottom: 1.5mm; }
.sec-head h2 { margin: 0; font-size: 21pt; line-height: 1.12; letter-spacing: -.015em; padding-bottom: 3.2mm; border-bottom: .5mm solid var(--primary); }
.sec-intro { margin: 2.6mm 0 0; color: var(--secondary-text); }
.lead p { font-size: 10pt; line-height: 1.55; color: var(--body); }
.lead.dense p { font-size: 9.4pt; line-height: 1.5; margin-bottom: 1.6mm; }
.lead { margin-bottom: 5.4mm; }

/* scores */
.scores { display: flex; align-items: center; gap: 6mm; padding: 4.4mm 5.4mm; background: var(--soft); border-radius: 2.5mm; margin-bottom: 2mm; }
.score { display: flex; align-items: center; gap: 3.4mm; }
.ring { display: block; flex: none; }
.ring-num { font-size: 10.5px; font-weight: 700; fill: var(--ink); }
.ring-of { font-size: 3px; fill: var(--muted); font-family: inherit; letter-spacing: .02em; }
.score-label { font-size: 8pt; font-weight: 700; color: var(--ink); line-height: 1.25; max-width: 26mm; }
.score-grade { font-size: 8pt; font-weight: 700; margin-top: .6mm; }
.score-grade.good { color: var(--good); } .score-grade.fair { color: var(--fair); } .score-grade.poor { color: var(--poor); }
.tiles { margin-left: auto; display: grid; grid-template-columns: repeat(2, 25mm); gap: 2.4mm; }
.tile { background: #fff; border: .3mm solid var(--line); border-radius: 1.8mm; padding: 2mm 2.8mm 2.2mm; }
.tile-v { font-size: 13pt; font-weight: 700; line-height: 1.1; }
.tile-k { font-size: 7pt; color: var(--muted); margin-top: .5mm; }
.delta { display: inline-block; font-size: 7.4pt; font-weight: 700; margin-top: .5mm; white-space: nowrap; }
.delta.pos { color: var(--good); } .delta.neg { color: var(--poor); } .delta.flat { color: var(--muted); }
.since { font-size: 7.5pt; color: var(--muted); text-align: right; margin-bottom: 3.4mm; }
.since::first-letter { text-transform: uppercase; }
.scores + .lead { margin-top: 5mm; } /* no comparison line between them */

/* category bars */
.cats { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm; margin-top: 2mm; }
.bar-row { display: grid; grid-template-columns: 1fr 26mm 7mm; align-items: center; gap: 2.4mm; font-size: 8.4pt; padding: .85mm 0; border-bottom: .2mm solid #f0f1f3; }
.bar-label { color: var(--body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { height: 1.7mm; background: #eceef1; border-radius: 1mm; overflow: hidden; }
.bar-fill { display: block; height: 100%; border-radius: 1mm; }
.bar-fill.good { background: #10b981; } .bar-fill.fair { background: #f59e0b; } .bar-fill.poor { background: #ef4444; }
.bar-val { text-align: right; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; }
.fixed { margin-top: 5mm; padding: 3.2mm 4mm; border-left: 1mm solid var(--good); background: #f3faf7; }
.fixed li { padding: .5mm 0 .5mm 4.2mm; text-indent: -4.2mm; font-size: 8.4pt; line-height: 1.4; }
.fixed-more { font-size: 7.6pt; color: var(--muted); margin: .6mm 0 0 4.2mm; }
.tick { color: var(--good); font-weight: 700; margin-right: 1.6mm; }

/* findings */
.finding { break-inside: avoid; border: .3mm solid var(--line); border-radius: 2.5mm; padding: 5mm 5.4mm 4.6mm; margin-bottom: 4.4mm; }
.f-head { display: flex; gap: 3.6mm; align-items: flex-start; margin-bottom: 3.4mm; break-after: avoid; }
.f-num { flex: none; width: 7.4mm; height: 7.4mm; border-radius: 50%; background: var(--primary); color: var(--on-primary); font-size: 9.5pt; font-weight: 700; display: flex; align-items: center; justify-content: center; }
.f-title { min-width: 0; flex: 1; }
.f-title h3 { margin: .4mm 0 1.8mm; font-size: 12pt; line-height: 1.28; letter-spacing: -.005em; }
.f-tags { display: flex; flex-wrap: wrap; gap: 1.4mm 2.6mm; align-items: center; font-size: 7.4pt; color: var(--muted); }
.tag { padding: .5mm 2mm; border-radius: 1mm; background: var(--soft); color: #374151; font-weight: 600; }
.sev { padding: .5mm 2mm; border-radius: 1mm; font-weight: 700; font-size: 7.2pt; letter-spacing: .02em; white-space: nowrap; }
.sev-error { background: #fdecec; color: #991b1b; } .sev-warning { background: #fdf3e2; color: #92400e; } .sev-notice { background: #eef2f7; color: #374151; }
.meter { display: inline-flex; align-items: center; gap: 1.2mm; white-space: nowrap; }
.dots { display: inline-flex; gap: .7mm; }
.dots i { width: 1.6mm; height: 1.6mm; border-radius: 50%; border: .25mm solid #9ca3af; display: inline-block; }
.dots i.on { background: var(--primary); border-color: var(--primary); }
.f-body { display: grid; grid-template-columns: 1fr 1fr; gap: 6mm; }
.f-col p { font-size: 9pt; margin-bottom: 3.2mm; }
.f-what { font-weight: 700; color: var(--ink); margin-bottom: 1.2mm !important; }
.f-found { display: flex; flex-wrap: wrap; align-items: center; gap: 1.6mm 2.6mm; margin-bottom: 3.4mm; font-size: 8pt; color: #374151; }
.f-reach { font-weight: 600; }
.cov { width: 20mm; height: 1.5mm; background: #eceef1; border-radius: 1mm; overflow: hidden; display: inline-block; }
.cov-fill { display: block; height: 100%; background: var(--accent); }
.trend { font-size: 7.4pt; font-weight: 700; }
.trend.pos { color: var(--good); } .trend.neg { color: var(--poor); }
.f-urls { margin-top: 1mm; }
.f-urls li { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 7.2pt; color: #374151; padding: .8mm 0; border-bottom: .2mm dashed var(--line); overflow-wrap: anywhere; word-break: break-all; }
.findings-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
.finding.compact { margin: 0; padding: 3.6mm 4.2mm 3.8mm; }
.finding.compact .f-head { gap: 2.6mm; margin-bottom: 2.2mm; }
.finding.compact .f-num { width: 6.2mm; height: 6.2mm; font-size: 8.4pt; }
.finding.compact h3 { margin: .5mm 0 0; font-size: 10.2pt; line-height: 1.28; }
.finding.compact .f-tags { gap: 1.2mm 2.2mm; margin-bottom: 1.6mm; color: #374151; }
.finding.compact .f-meters { color: var(--muted); margin-bottom: 2.2mm; }
.finding.compact .f-fix { font-size: 8.5pt; line-height: 1.45; margin: 0; }

/* AI readiness */
.tbl.bots td { padding-top: 1.35mm; padding-bottom: 1.35mm; }
.tbl.bots td.bot { white-space: nowrap; }
.panel { background: var(--soft); border-radius: 2.5mm; padding: 4mm 4.4mm; }
.panel.llms { margin-top: 5mm; padding: 3.4mm 4.4mm 3mm; }
.checks { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0 5mm; }
.check { display: flex; gap: 2.4mm; align-items: baseline; font-size: 8.6pt; padding: 1mm 0; }
.check > span:first-child { flex: none; width: 11mm; }
.ok { color: var(--good); font-weight: 700; white-space: nowrap; } .bad { color: var(--poor); font-weight: 700; white-space: nowrap; }
.aicite-block { margin-top: 5mm; }
.aicite-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(30mm, 1fr)); gap: 2.4mm; margin: 1.6mm 0 3mm; }
.tbl.aicite { margin-top: 2mm; }
.tbl.engines { margin: 1mm 0 3mm; }
.engines-notes { margin: 0 0 2.4mm; padding-left: 4.5mm; font-size: 9.4pt; line-height: 1.5; color: var(--body); }
.engines-notes li { margin-bottom: 1.2mm; }
.engines-window { font-size: 7.4pt; margin-top: 1mm; }
.crit { font-size: 6.4pt; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: #374151; background: #fff; border: .25mm solid #9ca3af; border-radius: .8mm; padding: .1mm 1.1mm; margin-left: 1.4mm; vertical-align: .2mm; }

/* tables */
.tbl { width: 100%; border-collapse: collapse; font-size: 8.2pt; }
.tbl thead { display: table-header-group; }
.tbl th { text-align: left; font-size: 6.8pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); padding: 1.6mm 2mm; border-bottom: .4mm solid var(--secondary-rule); }
.tbl td { padding: 1.7mm 2mm; border-bottom: .2mm solid var(--line); vertical-align: top; }
.tbl tr { break-inside: avoid; }
.tbl .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.tbl.cwv td { vertical-align: middle; }
.tbl td.url { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 7.2pt; overflow-wrap: anywhere; word-break: break-all; }
.tbl.issues td:first-child { width: 20mm; }
.pill { display: inline-block; min-width: 10mm; text-align: center; padding: .3mm 1.6mm; border-radius: 1mm; font-weight: 700; font-size: 7.8pt; }
.pill.good { background: #e7f6ef; color: var(--good); } .pill.fair { background: #fdf3e2; color: var(--fair); } .pill.poor { background: #fdecec; color: var(--poor); }

/* performance */
.vitals { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; margin-bottom: 5mm; }
.vital { border: .3mm solid var(--line); border-top: 1.2mm solid #d1d5db; border-radius: 1.8mm; padding: 3mm 3.4mm; }
.vital.good { border-top-color: #10b981; } .vital.fair { border-top-color: #f59e0b; } .vital.poor { border-top-color: #ef4444; }
.vital-v { font-size: 16pt; font-weight: 700; line-height: 1.1; }
.vital-v small { font-size: 8pt; font-weight: 600; color: var(--muted); }
.vital-k { font-size: 7.4pt; color: var(--muted); margin-top: .8mm; }
.vital-w { font-size: 7.4pt; font-weight: 700; margin-top: .6mm; }
.vital.good .vital-w { color: var(--good); } .vital.fair .vital-w { color: var(--fair); } .vital.poor .vital-w { color: var(--poor); }

/* roadmap */
.roadmap { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; margin-bottom: 7mm; }
.rm-col { border: .3mm solid var(--line); border-radius: 2.5mm; overflow: hidden; }
.rm-head { padding: 3.6mm 4mm 3.2mm; }
.rm-now .rm-head { background: var(--primary); color: var(--on-primary); }
.rm-now .rm-title { color: var(--on-primary); }
.rm-next .rm-head { background: var(--accent-wash); }
.rm-later .rm-head { background: var(--soft); }
.rm-title { font-size: 13pt; font-weight: 700; line-height: 1.1; }
.rm-hint { font-size: 7.4pt; margin-top: .8mm; opacity: .8; }
.rm-col ol { padding: 2.4mm 4mm 3mm; }
.rm-col li { display: flex; gap: 2.4mm; padding: 2mm 0; border-bottom: .2mm solid #f0f1f3; font-size: 8.6pt; line-height: 1.4; break-inside: avoid; }
.rm-col li:last-child { border-bottom: 0; }
.box { flex: none; width: 2.8mm; height: 2.8mm; border: .3mm solid #9ca3af; border-radius: .6mm; margin-top: .9mm; }
.rm-ref { font-size: 7.2pt; color: var(--muted); margin-top: .6mm; }
.closing p { font-size: 10pt; }
.contact { margin-top: 6mm; padding: 4.4mm 5mm; border-left: 1mm solid var(--primary); background: var(--wash); font-size: 9pt; }
.contact .lbl { margin-bottom: 1mm; }

/* appendix */
.method { margin-top: 9mm; }
.method-title { font-size: 13pt; margin: 0 0 3mm; padding-bottom: 2mm; border-bottom: .4mm solid var(--secondary-rule); break-after: avoid; }
.method dl { margin: 0; }
.def { display: grid; grid-template-columns: 42mm 1fr; gap: 4mm; padding: 1.8mm 0; border-bottom: .2mm solid var(--line); font-size: 8.6pt; break-inside: avoid; }
.def dt { font-weight: 700; color: var(--ink); }
.def dd { margin: 0; }

/* summary depth */
.compact-section .sec-head { margin-bottom: 3.6mm; }
.compact-section .sec-head h2 { font-size: 17pt; padding-bottom: 2.2mm; }
.compact-section .sec-intro { margin-top: 2.2mm; }
.section.flow.compact-section { margin-top: 10mm; }
.compact-section .roadmap { margin-bottom: 0; }
.compact-section .rm-head { padding: 2.6mm 3.4mm 2.2mm; }
.compact-section .rm-title { font-size: 11pt; }
.compact-section .rm-col ol { padding: 1.2mm 3.4mm 1.6mm; }
.compact-section .rm-col li { padding: 1.4mm 0; font-size: 8.2pt; }
.compact-section .rm-ref { font-weight: 700; white-space: nowrap; }

@media screen {
  body { background: #e9ebef; }
  .cover { width: ${page.w}; margin: 0 auto; }
  .doc { width: ${page.w}; margin: 0 auto; background: #fff; padding: 21mm 17mm 19mm; }
  .section { margin-top: 0; padding-top: 14mm; }
  .section:first-child { padding-top: 0; }
}
@media print { .doc { padding: 0; } }
`;
}

/* ───────────────────────────── the document ───────────────────────────── */

/**
 * The report document. `brand.fontCss` (data: @font-face rules from lib/reports/brand/fonts) is
 * trusted only after a check that it cannot end the <style> element.
 */
export function renderAuditReportHtml(d: AuditDigest, n: AuditNarrative, brand: ResolvedBrand, opts: TemplateOptions): string {
  const dir = opts.directions;
  const L = labelsWith(n.labels ?? null);
  const madeAt = opts.madeAt ?? new Date().toISOString();
  const lang = LANG_CODES[dir.language] ?? "en";
  const fontCss = brand.fontCss && !/[<>]/.test(brand.fontCss) && !/@import|url\((?!data:font\/woff2;base64,)/i.test(brand.fontCss) ? brand.fontCss : "";
  const bottomLeft = [brand.footer || brand.preparedBy || brand.name, brand.madeWith ? L.madeWith : ""].filter(Boolean).join("  ·  ");
  const running = {
    topLeft: `${d.domain}  ·  ${L.coverEyebrow}`,
    topRight: dir.clientName ? `${L.preparedFor} ${dir.clientName}` : "",
    bottomLeft,
  };
  const title = [dir.clientName, `${d.domain} — ${L.coverEyebrow}`].filter(Boolean).join(" · ");

  const parts: string[] = [cover(d, brand, dir, L, madeAt)];
  if (!opts.coverOnly) {
    const summary = dir.depth === "summary";
    // Sections that have something to say, numbered in the order they print.
    const sections: ((num: number) => string)[] = [(k) => executive(d, n, dir, L, k)];
    const featured = featuredFindings(d, n, dir);
    if (featured.length) sections.push((k) => findings(featured, dir, L, k, summary));
    if (!summary) {
      sections.push((k) => aiReadiness(d, n, L, k, dir.language));
      const perfHints = d.hints.some((h) => h.category === "performance");
      if (d.cwv.measured || perfHints) sections.push((k) => performance(d, n, dir, L, k));
      if (d.searchEngines) sections.push((k) => searchEngines(d, L, k, dir.language));
    }
    sections.push((k) => roadmap(d, n, dir, brand, L, k, summary));
    if (dir.appendix || dir.depth === "full") sections.push((k) => appendix(d, dir, L, k));
    parts.push(`<main class="doc">${sections.map((s, i) => s(i + 1)).join("\n")}</main>`);
  }

  return `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${esc(title)}</title>
<style>
${fontCss}
${styles(brand, dir.pageSize, running, L)}
</style>
</head>
<body>
${parts.join("\n")}
</body>
</html>`;
}
