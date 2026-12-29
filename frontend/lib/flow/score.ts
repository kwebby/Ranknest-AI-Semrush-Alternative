/**
 * Score a draft on SEO, GEO (how quotable it is to an answer engine) and readability.
 *
 * Moved out of POST /api/flow/score (which still answers AI Flow's score badge exactly as before)
 * so AI chat's flow_score scores in-process with the very same numbers.
 *
 * Deliberately heuristic and instant — this runs on every node, so it can't call a
 * model. SEO is length/structure/links/keyword placement; GEO rewards the things AI
 * engines actually lift: an FAQ, lists, question headings and coverage of the entities
 * the research turned up. Readability peaks at a 16-word average sentence.
 *
 * The overall score weights SEO 45 / GEO 35 / readability 20. Pure.
 */

export interface ScoreOptions {
  keyword?: string;
  /** The node's resolved internal links; falls back to counting them in the text. */
  internalLinks?: number;
  entities?: string[];
}

export interface ContentScore {
  overall: number;
  seo: number;
  geo: number;
  readability: number;
  words: number;
  internalLinks: number;
  keyword?: string;
  keywordCount?: number;
  notes: string[];
}

const clamp = (value: number, min = 0, max = 100): number => Math.max(min, Math.min(max, value));

export function scoreContent(markdown: string, opts: ScoreOptions = {}): ContentScore {
  const text = markdown || "";
  // strip code fences and Markdown punctuation so the counts measure prose
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~]|\[|\]|\((https?:\/\/[^)]+)\)/g, " ");

  const words = plain.split(/\s+/).filter(Boolean).length;
  const h2Count = (text.match(/^##\s+/gm) ?? []).length;
  const internalLinks = opts.internalLinks ?? (text.match(/\]\(https?:\/\//g) ?? []).length;
  const avgSentence = words / Math.max(1, (plain.match(/[.!?](\s|$)/g) ?? []).length);
  const listItems = (text.match(/^\s*([-*]|\d+[.)])\s/gm) ?? []).length;
  const questionHeadings = (text.match(/^#{2,3}\s+[^\n]*\?\s*$/gm) ?? []).length;
  const hasFaq = /(^|\n)#{2,3}\s*(faq|frequently asked)/i.test(text) || questionHeadings >= 2;

  const keyword = opts.keyword?.toLowerCase().trim();
  const lower = text.toLowerCase();
  const keywordCount = keyword ? lower.split(keyword).length - 1 : undefined;
  const density = keyword && words ? ((keywordCount as number) / words) * 100 : 0;
  const inTitle =
    !!keyword && new RegExp(`^#\\s+.*${keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "im").test(text);

  const entities = opts.entities ?? [];
  const covered = entities.filter((e) => lower.includes(e.toLowerCase())).length;
  // no research attached → assume middling coverage rather than punishing the draft
  const entityCoverage = entities.length ? covered / entities.length : 0.6;

  const notes: string[] = [];

  const readability = Math.round(clamp(100 - 4.5 * Math.abs(avgSentence - 16)));
  if (avgSentence > 24) notes.push("Sentences run long — shorten for readability.");

  let seo = 0 + clamp((words / 1200) * 35, 0, 35);
  if (words < 600) notes.push("Thin content — aim for 1,000+ words.");
  seo += clamp(((h2Count >= 3 && h2Count <= 8 ? 8 : Math.min(h2Count, 8)) / 8) * 20, 0, 20);
  if (h2Count < 3) notes.push("Add more H2 sections (3-8).");
  seo += clamp((internalLinks / 5) * 20, 0, 20);
  if (internalLinks < 3) notes.push("Add more internal links (3+).");
  seo += inTitle ? 10 : 0;
  if (keyword && !inTitle) notes.push(`Put "${opts.keyword}" in the title.`);
  seo += keyword ? (density >= 0.4 && density <= 2.6 ? 15 : density > 0 ? 8 : 0) : 12;
  if (keyword && density > 2.6) notes.push("Keyword density is high — ease off.");
  seo = Math.round(clamp(seo));

  let geo = 0 + (hasFaq ? 25 : 0);
  if (!hasFaq) notes.push("Add an FAQ section — AI engines cite Q&A.");
  geo += clamp((listItems / 6) * 20, 0, 20);
  if (listItems < 2) notes.push("Use lists/steps — easier for AI to extract.");
  geo += clamp(30 * entityCoverage, 0, 30);
  if (entityCoverage < 0.5 && entities.length) notes.push("Cover more of the key entities from research.");
  geo += clamp(5 * questionHeadings, 0, 15);
  geo += words > 300 ? 10 : 0;
  geo = Math.round(clamp(geo));

  return {
    overall: Math.round(0.45 * seo + 0.35 * geo + 0.2 * readability),
    seo,
    geo,
    readability,
    words,
    internalLinks,
    keyword: opts.keyword,
    keywordCount,
    notes: notes.slice(0, 6),
  };
}
