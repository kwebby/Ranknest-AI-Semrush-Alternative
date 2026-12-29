/** Writes and edits sample text: articles, outlines, social posts, rewrites and links. */
import { capitalise, isOutdoors, sentencesOf, tidySubject, topicFor, topicIsOutdoors, topicSentences, type Topic } from "./topics";
import { seeded } from "../../world";
import { answerAll, headingFor, isBroad, subjectOf, tableOf as table, type Answered } from "./direct-answers";
import { requestIn, type WriteRequest } from "./handoffs";

export { sentencesOf };
export const wordsIn = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const endWith = (s: string): string => (/[.!?:]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const clip = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…`);
/** Cuts at the end of a sentence. */
const fitTo = (parts: string[], max: number, join = "\n\n"): string => { let out = ""; for (const p of parts) { const next = out ? out + join + p : p; if (next.length > max) break; out = next; } return out || parts[0].slice(0, max); };

/** Extra advice for longer pieces. It works for any gear, or for any other subject. */
export const OUTDOOR_TIPS = [
  "Start with the trips you take most, not the one you dream about. Gear that suits your usual weekends gets used more and costs less in the end. You can borrow or rent something for a trip that's very different.",
  "Try it at home first. Wear it, pitch it or light it in good weather, when nothing depends on it. You'll find missing parts and awkward steps, and it'll feel familiar when you're cold, wet or tired.",
  "Weather changes everything. Something that works well on a dry summer day can struggle in wind, rain or cold. Check the forecast the night before, then plan for slightly worse conditions than it says.",
  "After each trip, write down what you used and what stayed in your pack. After three or four trips, you'll know what to keep, what to leave at home and what's worth replacing.",
  "Small problems grow over a long day. You can ignore a seam that rubs or a strap that slips for ten minutes, but not for five hours. Fix it at home before your next trip.",
  "A higher price doesn't always mean a better choice. Cheaper gear often does the same main job and weighs a little more. Spend more where a failure would spoil the trip, and save on things that are easy to replace.",
  "Ask people who hike where you do. Local clubs and shops know the ground, the weather and the usual problems. Their tips are often more useful than a long list of features.",
  "Good care saves money. Clean and dry everything after each trip, store it loosely and fix small damage early. Ten minutes of care can add years of use.",
];
export const GENERAL_TIPS = [
  "Keep your first version small. A short test shows you more than a long plan, and it costs less if you change your mind. Set an end date before you start, so you know when to decide.",
  "Write down what you expect to happen. When you check back, you can compare the result with your notes instead of your memory. This also makes it easier to explain your choice to other people.",
  "Ask someone who wasn't involved to look at it. They'll notice missing steps and unclear words that you can't see any more. Give them one real task and watch where they stop.",
  "Make one change at a time. If you change three things and the result improves, you won't know which one helped. A simple list of changes and dates is enough.",
  "Plan for the costs people forget. Setup, learning and regular upkeep often take more time than the main job. Add them up for a whole year before you compare options.",
  "Use what you already have before you buy anything new. Many problems come from unclear steps, not missing tools. If the problem is still there after that, you'll know exactly what to look for.",
  "Decide who looks after it. When everyone is responsible, small problems wait too long. One person can keep the notes, answer questions and choose when to review it.",
  "Review it regularly. A short check each month catches problems while they're still easy to fix. Keep the things that help, and stop doing the things that don't.",
];
const tipsFor = (t: Topic): string[] => { const all = topicIsOutdoors(t) ? OUTDOOR_TIPS : GENERAL_TIPS, start = Math.floor(seeded(`tips|${t.id}`) * all.length); return [...all.slice(start), ...all.slice(0, start)]; };

/* ───────────────────────────── the format and research in a prompt ───────────────────────────── */

export interface Format { name: string; social: boolean; max: number | null; sections: { kind: string; heading: string; min: number }[] }

export function formatIn(prompt: string): Format | null {
  const m = /Format "([^"\n]+)" \((social|long-form)[^)]*\):\n((?:\d+\. \[[^\n]+\n?)*)(?:Constraints: ([^\n]*))?/.exec(prompt);
  if (!m) return null;
  return {
    name: m[1], social: m[2] === "social", max: Number(/≤(\d+) chars/.exec(m[4] ?? "")?.[1]) || null,
    sections: [...m[3].matchAll(/^\d+\. \[([^\]]+)\] (.+?)(?: \(≥(\d+) words\))? — /gm)].map((x) => ({ kind: x[1].toLowerCase(), heading: x[2].trim(), min: Number(x[3]) || 0 })),
  };
}

const listAfter = (prompt: string, label: string, split = /;\s*/): string[] => (new RegExp(`^${label}[^:\\n]*: (.+)$`, "m").exec(prompt)?.[1] ?? "").split(split).map((s) => s.trim()).filter(Boolean);
export interface Research { headings: string[]; terms: string[]; questions: string[]; gaps: string[]; words: number }
export const researchIn = (prompt: string): Research => ({
  headings: listAfter(prompt, "Subtopics the top pages cover"), terms: listAfter(prompt, "Terms to use", /,\s*/).map((t) => t.replace(/\s*\(\d+×\)$/, "")),
  questions: listAfter(prompt, "Questions people ask"), gaps: listAfter(prompt, "Angles the top pages miss"), words: Number(/Median length of the top pages: about (\d[\d,]*\d|\d) words/.exec(prompt)?.[1]?.replace(/,/g, "")) || 0,
});

const block = (prompt: string, tag: string): string => new RegExp(`<${tag}>\\n?([\\s\\S]*?)\\n?</${tag}>`).exec(prompt)?.[1]?.trim() ?? "";
const notesIn = (prompt: string): string => /CHANGES THE \w+ ASKED FOR \(apply them\): ([\s\S]+?)(?=\n\n|\nWrite the |\nStart with |$)/.exec(prompt)?.[1]?.trim() ?? "";

/* ───────────────────────────── articles ───────────────────────────── */

const bulleted = (list: string[]): string => list.map((x) => `- ${x}`).join("\n");
const faqBlock = (faq: [string, string][]): string => faq.map(([q, a]) => `### ${q}\n\n${a}`).join("\n\n");

/** How many words two texts share. */
const shared = (a: string, b: string): number => { const x = new Set(a.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []); return [...new Set(b.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter((w) => x.has(w)).length; };

/** The topic's best unused section for a heading, or null when none fits. */
function takeSection(t: Topic, heading: string, used: Set<number>): Topic["sections"][number] | null {
  const best = t.sections.map((s, i) => ({ i, score: used.has(i) ? -1 : shared(`${s.heading} ${s.text.join(" ")}`, heading) + (s.heading.toLowerCase() === heading.toLowerCase() ? 10 : 0) })).sort((a, b) => b.score - a.score)[0];
  const at = best && best.score > 0 ? best.i : t.sections.findIndex((_, i) => !used.has(i));
  if (at < 0) return null;
  used.add(at);
  return t.sections[at];
}

/** Makes sure a piece uses the research's terms, in a list near the end. */
function withTerms(body: string, terms: string[]): string {
  const missing = terms.filter((x) => x.length > 2 && !body.toLowerCase().includes(x.toLowerCase())).slice(0, 8);
  return missing.length ? `${body}\n\n## Words to know\n\nYou'll often see these when you compare options:\n\n${bulleted(missing.map((x) => `**${capitalise(x)}**`))}` : body;
}

/** What a Write button's article is about, or null for any other request. */
const buttonTopic = (button: WriteRequest | null): Topic | null => (button ? subjectOf("", [...button.questions, button.title]) : null);

export function article(prompt: string, subject: string, given?: Topic): string {
  const button = requestIn(prompt), t = given ?? buttonTopic(button) ?? topicFor(subject), format = formatIn(prompt), research = researchIn(prompt), outline = block(prompt, "outline"), tips = tipsFor(t);
  const own = /CONTEXT FROM CONNECTED NODES[^\n]*:\n([\s\S]{20,1500}?)(?=\n\n[A-Z]{4}|$)/.exec(prompt)?.[1];
  const intro = [`${t.short}`, t.kind === "howto" ? "This guide takes you through each step, with the mistakes to avoid and answers to common questions." : "This guide explains what to look for, compares your options and answers common questions."].join(" ");
  const close = topicIsOutdoors(t) ? "Choose one thing from this guide to check before your next trip. If you're still deciding, compare our other guides and make a short list." : "Choose one step from this guide and try it this week. Write down the result, so your next decision is easier.";
  let next = 0;
  const tip = () => tips[next++ % tips.length];
  const used = new Set<number>();

  if (outline) return withTerms(fromOutline(outline, t, tip, used, close, button ? answerAll(t, button.questions).answered : undefined), research.terms.slice(0, 16));
  if (format && !format.social && format.sections.length) {
    const out = [`# ${t.title}`];
    for (const s of format.sections) {
      const named = s.heading.includes("{{") ? "" : s.heading;
      if (s.kind === "intro") out.push(padTo(intro, s.min, tip));
      else if (s.kind === "faq") out.push(`## ${named || "FAQ"}`, faqBlock([...t.faq, ...research.questions.filter((q) => !t.faq.some(([x]) => shared(x, q) > 2)).slice(0, 2).map((q): [string, string] => [capitalise(q.replace(/\??$/, "?")), topicSentences(t).sort((a, b) => shared(b, q) - shared(a, q)).slice(0, 2).join(" ")])]));
      else if (s.kind === "cta") out.push(`## ${named || "Next steps"}`, padTo(close, s.min, tip));
      else if (/plan/i.test(named) && /pricing/i.test(format.name)) out.push(`## ${named}`, t.options.map(([name, best, down]) => `### ${name}\n\nBest for: ${best.toLowerCase()}. Good to know: ${down.toLowerCase()}.`).join("\n\n"), tip());
      else { const found = takeSection(t, named, used); out.push(`## ${named || found?.heading || "More to think about"}`, padTo(found?.text.join(" ") ?? tip(), Math.max(60, s.min), tip)); }
    }
    const rest = t.sections.filter((_, i) => !used.has(i)), at = out.findIndex((x) => /^## (FAQ|Pricing FAQ|Frequently)/i.test(x));
    const extra = rest.flatMap((s) => [`## ${s.heading}`, `${s.text.join(" ")}\n\n${tip()}`]);
    const compare = [`## ${t.kind === "howto" ? "Which method to use" : "Your options compared"}`, table(t), "## Mistakes to avoid", bulleted(t.mistakes.map(endWith))];
    if (!/pricing/i.test(format.name)) out.splice(at > 0 ? at : out.length, 0, ...extra, ...compare);
    if (own) out.splice(2, 0, sentencesOf(own.replace(/^#+ .*$/gm, "").replace(/[*_`]/g, "")).slice(0, 2).join(" "));
    return withTerms(out.filter(Boolean).join("\n\n"), research.terms.slice(0, 16));
  }
  const body = t.sections.flatMap((s) => [`## ${s.heading}`, `${s.text.join(" ")}\n\n${tip()}`]);
  return withTerms([`# ${t.title}`, intro, ...body, "## Your options compared", table(t), "## Mistakes to avoid", bulleted(t.mistakes.map(endWith)), "## FAQ", faqBlock(t.faq), "## Next steps", close].join("\n\n"), research.terms.slice(0, 16));
}

const padTo = (text: string, min: number, tip: () => string): string => { let out = text; for (let i = 0; i < 4 && wordsIn(out) < min; i += 1) out += `\n\n${tip()}`; return out; };

/** A piece that follows an approved outline: its title, its headings in order, and every point. */
function fromOutline(outline: string, t: Topic, tip: () => string, used: Set<number>, close: string, direct?: Answered[]): string {
  const title = /^#\s+(.+)$/m.exec(outline)?.[1] ?? t.title, lines = outline.split("\n").map((l) => l.trim());
  const out = [`# ${title}`, direct ? "Each section starts with a short answer, followed by the details that help you choose." : `${t.short} This guide covers the choices, the mistakes to avoid and the questions people ask most.`];
  let heading = "", points: string[] = [], started = false, tabled = false;
  const flush = () => {
    if (!started) return;
    // A Write button's question gets its answer and nothing else. A table can't go in an outline, so it's added here.
    const answer = direct?.find((x) => `## ${x.heading}`.toLowerCase() === heading.toLowerCase());
    if (answer) {
      const compare = answer.text.includes(table(t));
      out.push(heading, points.map((p) => endWith(capitalise(p))).join(" "), compare ? table(t) : "");
      tabled = tabled || compare;
    } else if (direct && /mistake/i.test(heading)) out.push(heading, bulleted(points.map((p) => endWith(capitalise(p)))));
    else if (/^## .*(faq|questions)/i.test(heading)) {
      const asked = points.filter((p) => p.endsWith("?"));
      out.push(heading, faqBlock((asked.length ? asked : t.faq.map(([q]) => q)).map((q): [string, string] => [q, t.faq.find(([x]) => x.toLowerCase() === q.toLowerCase())?.[1] ?? topicSentences(t).sort((a, b) => shared(b, q) - shared(a, q)).slice(0, 2).join(" ")])));
    } else {
      const found = heading.startsWith("## ") ? takeSection(t, `${heading} ${points.join(" ")}`, used) : null;
      const text = points.map((p) => endWith(capitalise(p.replace(/\*\*/g, "")))), more = (found?.text ?? []).filter((s) => !text.some((x) => shared(x, s) >= 4) && !(direct && out.some((x) => x.includes(s))));
      out.push(heading, [[...text, ...more].join(" "), ...(heading.startsWith("## ") ? [tip()] : [])].filter(Boolean).join("\n\n"));
      if (!tabled && /compar|option|choose|which/i.test(heading)) { out.push(table(t)); tabled = true; }
      if (/mistake/i.test(heading)) out.push(bulleted(t.mistakes.map(endWith)));
    }
  };
  for (const line of lines) {
    if (/^#{2,3} /.test(line)) { flush(); heading = line; points = []; started = true; } else if (/^[-*] /.test(line) && started) points.push(line.slice(2).trim());
  }
  flush();
  if (!out.some((l) => /^## .*(next|conclusion|summary|start|final)/i.test(l))) out.push("## Next steps", close);
  return out.filter(Boolean).join("\n\n");
}

export function outline(prompt: string, subject: string): string {
  const previous = block(prompt, "outline"), notes = notesIn(prompt), t = topicFor(subject), r = researchIn(prompt);
  if (previous) return applyNotes(previous, notes || "make it sharper", true);
  const button = requestIn(prompt), main = buttonTopic(button), direct = button && main ? answerAll(main, button.questions).answered : [];
  const format = formatIn(prompt), asked = Number(/target length near (\d[\d,]*\d|\d) words/.exec(prompt)?.[1]?.replace(/,/g, "")) || 0;
  const point = (s: string) => s.replace(/\.$/, "");
  if (button && main) {
    // Its own title and questions, each answered under its own heading.
    const extra = main.sections.filter((s) => !direct.some((x) => s.text.some((line) => x.text.includes(line)))).slice(0, direct.length ? 3 : 5);
    return [
      `# ${headingFor(button.title || (isBroad(main) ? button.questions[0] : "") || main.title)}`, `**Angle:** Direct answers to the questions people ask AI${isBroad(main) ? "" : ` about ${main.name}`}.`, `**Target length:** about ${asked || 1200} words`,
      ...direct.flatMap((x) => [`## ${x.heading}`, bulleted(sentencesOf(x.text.split("\n\n")[0]).map(point))]), ...extra.flatMap((s) => [`## ${s.heading}`, bulleted(s.text.slice(0, 3).map(point))]),
      ...(direct.some((x) => /mistake/i.test(x.heading)) ? [] : ["## Mistakes to avoid", bulleted(main.mistakes)]), `**Key terms:** ${[...new Set([...r.terms.slice(0, 8), ...main.terms])].slice(0, 12).join(", ")}`,
    ].join("\n").replace(/\n(## |\*\*Key)/g, "\n\n$1");
  }
  const parts = [`# ${t.title}`, `**Angle:** Practical advice for people choosing or doing this for the first time, with clear trade-offs and a simple next step.`, `**Target length:** about ${asked || 1200} words`];
  if (format && !format.social && /pricing/i.test(format.name)) for (const s of format.sections) parts.push(`## ${s.heading}`, bulleted([capitalise(point(t.short.split(". ")[0])), ...t.options.slice(0, 2).map(([n, b]) => `${n}: ${b.toLowerCase()}`)]));
  else {
    parts.push("## The short answer", bulleted(sentencesOf(t.short).map(point)));
    for (const s of t.sections) parts.push(`## ${s.heading}`, bulleted(s.text.slice(0, 3).map(point)));
    parts.push(`## ${t.kind === "howto" ? "Which method to use" : "Your options compared"}`, bulleted(t.options.map(([n, b, d]) => `${n}: best for ${b.toLowerCase()}. Downside: ${d.toLowerCase()}`)));
    const extra = [...r.gaps, ...t.gaps].filter((g, i, all) => all.indexOf(g) === i).slice(0, 3);
    if (extra.length) parts.push("## What other guides miss", bulleted(extra.map(point)));
    parts.push("## Mistakes to avoid", bulleted(t.mistakes));
  }
  if (!parts.some((p) => /^## .*FAQ/.test(p))) parts.push("## FAQ", bulleted([...new Set([...r.questions.slice(0, 2).map((q) => capitalise(q.replace(/\??$/, "?"))), ...t.faq.map(([q]) => q)])].slice(0, 5)));
  parts.push(`**Key terms:** ${[...new Set([...r.terms.slice(0, 8), ...t.terms])].slice(0, 12).join(", ")}`);
  return parts.join("\n").replace(/\n(## |\*\*Key)/g, "\n\n$1");
}

/** The whole piece for a writing request, including rewrites of a draft. */
export function written(prompt: string, subject: string): string {
  const draft = block(prompt, "draft"), notes = notesIn(prompt);
  if (draft) return applyNotes(draft, notes || "make it clearer");
  const format = formatIn(prompt);
  return format?.social || /^Write a social_\w+ social post/m.test(prompt) ? social(/social_(\w+) social post/.exec(prompt)?.[1] ?? format?.name ?? "", factsFrom(topicFor(subject)), format?.max ?? null) : article(prompt, subject);
}

/* ───────────────────────────── changing a document ───────────────────────────── */

interface Section { head: string; level: number; body: string }
/** A document's parts: what comes before its first heading below the title, then each heading with its text. */
function split(markdown: string): Section[] {
  const out: Section[] = [{ head: "", level: 0, body: "" }];
  let code = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    const h = code ? null : /^(#{1,6})\s+\S/.exec(line);
    if (h) out.push({ head: line, level: h[1].length, body: "" }); else out[out.length - 1].body += `${line}\n`;
  }
  return out.map((s) => ({ ...s, body: s.body.trim() }));
}
const joined = (s: Section[]): string => s.map((x) => [x.head, x.body].filter(Boolean).join("\n\n")).filter(Boolean).join("\n\n");
const isProse = (p: string): boolean => !/^\s*(#|[-*+] |\d+[.)] |\||>|```|!\[)/.test(p) && !!p.trim();
const prose = (markdown: string, change: (p: string, i: number) => string): string => { let n = 0; return markdown.split(/\n{2,}/).map((p) => (isProse(p) ? change(p, n++) : p)).filter(Boolean).join("\n\n"); };

const PLAINER: [RegExp, string][] = [
  [/\bin order to\b/gi, "to"], [/\bdue to the fact that\b/gi, "because"], [/\butili[sz]e(s|d)?\b/gi, "use$1"], [/\ba large number of\b/gi, "many"], [/\bat this point in time\b/gi, "now"], [/\bprior to\b/gi, "before"], [/\bsubsequently\b/gi, "then"],
  [/\bassist\b/gi, "help"], [/\bpurchase\b/gi, "buy"], [/\bapproximately\b/gi, "about"], [/\bnumerous\b/gi, "many"], [/\brequires?\b/gi, "needs"], [/\bin addition\b/gi, "also"], [/\bhowever, /gi, "but "], [/\b(very|really|quite|basically|actually|simply) /gi, ""], [/\bit is important to\b/gi, "you need to"], [/\bleverage\b/gi, "use"],
];
/** A clearer version that's never exactly the same. Links are left alone. */
export function clearer(text: string): string {
  let out = text;
  for (const [from, to] of PLAINER) out = out.replace(from, (m: string, ...groups: unknown[]) => { const s = to.replace("$1", typeof groups[0] === "string" ? groups[0] : ""); return /^[A-Z]/.test(m) ? capitalise(s) : s; });
  out = out.replace(/(^|[.!?]\s+)([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
  if (out.trim() !== text.trim()) return out;
  const s = sentencesOf(text);
  if (s.length > 1 && s[0].length + s[1].length < 220 && /[.]$/.test(s[0]) && !/^(I|I'\w+)\b/.test(s[1])) return [`${s[0].slice(0, -1)}, and ${s[1].charAt(0).toLowerCase()}${s[1].slice(1)}`, ...s.slice(2)].join(" ");
  const cut = /^(.{25,}?), (and|but|so) (.{15,})$/.exec(text.trim());
  if (cut) return `${cut[1]}. ${capitalise(cut[2] === "and" ? cut[3] : `${cut[2]} ${cut[3]}`)}`;
  return `In short, ${/^(I\b|[A-Z]{2})/.test(text.trim()) ? text.trim() : text.trim().charAt(0).toLowerCase() + text.trim().slice(1)}`;
}

export function shorter(text: string): string {
  const keep = (s: string[]) => s.slice(0, Math.max(1, Math.ceil(s.length * 0.55)));
  const trimmed = text.replace(/\s*\([^()\][]*\)(?!\()/g, "");
  const s = sentencesOf(trimmed);
  if (s.length > 1) return keep(s).join(" ");
  const part = trimmed.split(/,\s+(?:and|but|which|because|so)\b/)[0];
  return part.length < text.length * 0.9 && part.length > 12 ? endWith(part) : clip(trimmed.trim(), Math.max(20, Math.round(text.length * 0.65))).replace(/…$/, ".");
}

export function longer(text: string): string {
  const t = topicFor(text), have = text.toLowerCase(), more = [...topicSentences(t).sort((a, b) => shared(b, text) - shared(a, text)), ...tipsFor(t).flatMap(sentencesOf)].filter((s) => !have.includes(s.toLowerCase().slice(0, 30)));
  let out = text.trim();
  for (const s of more) { if (wordsIn(out) >= wordsIn(text) * 1.9) break; out += ` ${s}`; }
  return out;
}

/** Keeps every link while a paragraph is shortened: a sentence that has a link is never cut. */
const shorterKeepingLinks = (p: string): string => { const s = sentencesOf(p); return s.length < 2 ? p : s.filter((x, i) => i < Math.ceil(s.length * 0.55) || /\]\(|https?:/.test(x)).join(" "); };

/** Makes the change a user asked for, in their own words. Everything else stays the same. */
export function applyNotes(markdown: string, notes: string, isOutline = false): string {
  const n = notes.replace(/\s+/g, " ").trim(), low = n.toLowerCase(), parts = split(markdown), title = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? "", t = topicFor(title || markdown.slice(0, 300));
  const find = (words: string) => parts.findIndex((s) => s.level >= 2 && shared(s.head, words) > 0);
  const body = parts.findIndex((s) => s.level <= 1 && s.body), newText = (about: string) => { const x = topicFor(about), y = takeSection(x, about, new Set()); return isOutline ? bulleted((y?.text ?? x.sections[0].text).slice(0, 3).map((s) => s.replace(/\.$/, ""))) : `${(y?.text ?? x.sections[0].text).join(" ")}\n\n${tipsFor(x)[0]}`; };
  const addBeforeEnd = (section: Section) => { const at = parts.findIndex((s) => s.level === 2 && /faq|questions|next steps|conclusion|final/i.test(s.head)); parts.splice(at < 0 ? parts.length : at, 0, section); };

  let m: RegExpExecArray | null;
  if ((m = /replace\s+["“](.+?)["”]\s+with\s+["“](.+?)["”]/i.exec(n))) return markdown.split(m[1]).join(m[2]);
  if ((m = /(?:change|rename|set|make|update)\s+(?:the\s+)?(?:title|headline)\s+(?:to|as)?:?\s*["“]?(.+?)["”]?[.!]?$/i.exec(n)) || (m = /^title:\s*(.+)$/i.exec(n))) return /^#\s+.+$/m.test(markdown) ? markdown.replace(/^#\s+.+$/m, `# ${m[1].trim()}`) : `# ${m[1].trim()}\n\n${markdown}`;
  if ((m = /(?:remove|delete|drop|cut|take out)\s+(?:the\s+)?(.+?)(?:\s+section|\s+part|\s+heading)?[.!]?$/i.exec(n)) && !/short|word/.test(m[1])) {
    const at = find(m[1]) >= 0 ? find(m[1]) : /faq/i.test(m[1]) ? parts.findIndex((s) => /faq/i.test(s.head)) : /table/i.test(m[1]) ? -2 : -1;
    if (at === -2) return markdown.split(/\n{2,}/).filter((p) => !/^\s*\|/.test(p)).join("\n\n");
    if (at > 0) { let end = at + 1; while (end < parts.length && parts[end].level > parts[at].level) end += 1; parts.splice(at, end - at); return joined(parts); }
  }
  if (/\b(add|include|insert)\b.*\btable\b/.test(low)) { addBeforeEnd({ head: "## Your options compared", level: 2, body: isOutline ? bulleted(t.options.map(([a, b]) => `${a}: ${b.toLowerCase()}`)) : table(t) }); return joined(parts); }
  if (/\b(add|include|insert)\b.*\b(faqs?|questions)\b/.test(low)) { const at = parts.findIndex((s) => /faq/i.test(s.head)), list = isOutline ? bulleted(t.faq.map(([q]) => q)) : faqBlock(t.faq); if (at < 0) parts.push({ head: "## FAQ", level: 2, body: list }); else parts.splice(at + 1, 0, { head: "### What else should I know?", level: 3, body: tipsFor(t)[1] }); return joined(parts); }
  if (/\b(add|include|insert)\b.*\bchecklist\b/.test(low)) { addBeforeEnd({ head: "## Quick checklist", level: 2, body: bulleted(t.sections.map((s) => s.text[0].replace(/\.$/, ""))) }); return joined(parts); }
  if ((m = /\b(?:add|include|insert|write|mention|cover)\b\s+(?:an?\s+|the\s+|more\s+)?(?:new\s+|short\s+)?(?:section|paragraph|part|heading|something|info|information|details?|bit|point)?\s*(?:on|about|for|covering|explaining|that explains)?\s+(.{3,90}?)[.!]?$/i.exec(n))) {
    const about = tidySubject(m[1]) || m[1];
    addBeforeEnd({ head: `## ${capitalise(about)}`, level: 2, body: newText(about) });
    return joined(parts);
  }
  if (/\b(intro|introduction|opening|first paragraph)\b/.test(low) && body >= 0) {
    const first = parts[body];
    first.body = prose(first.body, (p, i) => (i ? p : /short|trim|tight|concise/.test(low) ? shorterKeepingLinks(p) : /long|more|expand/.test(low) ? longer(p) : clearer(p)));
    return joined(parts);
  }
  if (/\b(continue|keep going|carry on|finish|write more from)\b/.test(low)) return `${markdown.trim()}\n\n## ${capitalise(t.sections[t.sections.length - 1].heading)}\n\n${t.sections[t.sections.length - 1].text.join(" ")}\n\n${tipsFor(t)[2]}`;
  if (/\b(short|shorter|shorten|concise|trim|tighter|cut it|less|brief)\b/.test(low)) return isOutline ? joined(parts.map((s) => ({ ...s, body: s.body.split("\n").filter((l, i) => !/^- /.test(l) || i < 2).join("\n") }))) : prose(markdown, shorterKeepingLinks);
  if (/\b(long|longer|expand|detail|detailed|more depth|deeper)\b/.test(low)) return isOutline ? joined([...parts.slice(0, -1), { head: "## More detail", level: 2, body: bulleted(tipsFor(t).slice(0, 3).map((s) => sentencesOf(s)[0].replace(/\.$/, ""))) }, ...parts.slice(-1)]) : prose(markdown, (p, i) => (i % 2 ? p : `${p}\n\n${tipsFor(t)[(i / 2) % 8]}`));
  if (/\b(grammar|spelling|typos?|fix|errors?|proofread)\b/.test(low)) return markdown.replace(/\bteh\b/g, "the").replace(/\brecieve/g, "receive").replace(/\bseperate/g, "separate").replace(/\b(a) (a)\b/g, "$1").replace(/\b(the|and|to|of|in|is) \1\b/gi, "$1").replace(/([^\n|]) {2,}(?=\S)/g, "$1 ").replace(/ +([,.!?])(?=\s|$)/g, "$1").replace(/(^|[.!?]\s+)i\b/g, "$1I");
  if (isOutline) { addBeforeEnd({ head: `## ${capitalise(clip(tidySubject(n) || n, 60))}`, level: 2, body: bulleted(tipsFor(t).slice(0, 2).map((s) => sentencesOf(s)[0].replace(/\.$/, ""))) }); return joined(parts); }
  // Anything else, such as "make it friendlier", is a clearer rewrite of the text around its links.
  return prose(markdown, (p) => (/\]\(|https?:/.test(p) ? p : clearer(p)));
}

/* ───────────────────────────── the editor's buttons ───────────────────────────── */

export function continued(context: string): string {
  const t = topicFor(/^#\s+(.+)$/m.exec(context)?.[1] ?? context.slice(-600)), have = context.toLowerCase();
  const fresh = [...topicSentences(t), ...tipsFor(t).flatMap(sentencesOf)].filter((s) => !have.includes(s.toLowerCase().slice(0, 34)));
  const near = [...fresh].sort((a, b) => shared(b, context.slice(-300)) - shared(a, context.slice(-300)));
  let out = "";
  for (const s of near) { if (wordsIn(out) > 34) break; out += `${out ? " " : ""}${s}`; }
  // It carries on from an unfinished sentence, and starts a new one after a full stop.
  return /[.!?:)\]"”]\s*$/.test(context) || !context.trim() ? `${/\s$/.test(context) ? "" : " "}${out}` : ` and ${out.charAt(0).toLowerCase()}${out.slice(1)}`;
}

/** New text for the editor's "Ask AI", in the shape the instruction asks for. */
export function asked(prompt: string): string {
  const instruction = /INSTRUCTION: ([\s\S]+?)(?=\n\n|$)/.exec(prompt)?.[1]?.trim() ?? prompt.slice(0, 300), doc = /DOCUMENT SO FAR[^\n]*:\n([\s\S]+)$/.exec(prompt)?.[1] ?? "", low = instruction.toLowerCase();
  const subject = tidySubject(instruction.replace(/\b(a |an |the )?(table|list|bullets?|bullet points|faqs?|intro(duction)?|conclusion|summary|paragraph|section|headings?|titles?|headlines?|checklist|steps?|call to action|cta)\b/gi, " ").replace(/\b(comparing|compare|of|this|it|here|document|with|five|ten|\d+)\b/gi, " "));
  const t = topicFor(wordsIn(subject) > 1 || (subject && !doc) ? subject : doc.slice(0, 400) || instruction), count = Math.min(10, Number(/\b(\d{1,2})\b/.exec(low)?.[1]) || ({ three: 3, four: 4, five: 5, ten: 10 } as Record<string, number>)[/\b(three|four|five|ten)\b/.exec(low)?.[1] ?? ""] || 5);
  if (/\btable\b|\bcompar/.test(low)) return table(t);
  if (/\bfaqs?\b|\bquestions\b/.test(low)) return `## FAQ\n\n${faqBlock(t.faq)}`;
  if (/\b(titles?|headlines?|hooks?)\b/.test(low)) return bulleted([t.title, `${capitalise(t.name)}: what to know before you start`, `${t.mistakes.length} mistakes to avoid with ${t.name.replace(/^how to .*/, "this job")}`, `A simple guide: ${t.name}`, `${capitalise(t.name)}: your questions answered`, `${capitalise(t.name)} for beginners`, `${capitalise(t.name)}: a quick checklist`, `${capitalise(t.name)}, explained in plain words`, `What people get wrong about ${t.name.replace(/^how to .*/, "this job")}`, `${capitalise(t.name)}: the options compared`].slice(0, count));
  if (/\bsteps?\b|\bhow to\b/.test(low)) return t.sections.slice(0, count).map((s, i) => `${i + 1}. **${s.heading}.** ${s.text[0]}`).join("\n");
  if (/\bchecklist\b|\blist\b|\bbullets?\b|\btips\b|\bideas\b/.test(low)) return bulleted([...t.sections.map((s) => s.text[0]), ...t.sections.map((s) => s.text[1])].filter(Boolean).slice(0, count));
  if (/\bconclusion|summary|summari[sz]e|wrap up\b/.test(low)) return `## In short\n\n${t.short} Start small, check the result and make one change at a time.`;
  if (/\bintro|opening\b/.test(low)) return `${t.short} Below you'll find what to look for, the mistakes to avoid and answers to common questions.`;
  if (/\bcta|call to action\b/.test(low)) return "Ready to choose? Compare the options above and save your favourite for your next trip.";
  const s = takeSection(t, instruction, new Set()) ?? t.sections[0];
  return `${/\bsection|heading\b/.test(low) ? `## ${s.heading}\n\n` : ""}${s.text.join(" ")}\n\n${tipsFor(t)[0]}`;
}

/* ───────────────────────────── social posts ───────────────────────────── */

export interface Facts { title: string; points: string[]; name: string; outdoors: boolean }
export const factsFrom = (t: Topic): Facts => ({ title: t.title, name: t.name, points: t.sections.map((s) => s.text[0]).concat(t.sections.map((s) => s.text[1]).filter(Boolean)), outdoors: topicIsOutdoors(t) });

/** A source's own title and main points, so a post says what its source says. */
export function factsIn(source: string): Facts {
  const title = /^#\s+(.+)$/m.exec(source)?.[1]?.replace(/[*_`]/g, "").trim() ?? clip(sentencesOf(source)[0] ?? "", 80), t = topicFor(title || source.slice(0, 200));
  const text = source.replace(/```[\s\S]*?```/g, " ").replace(/^\s*(#.*|\|.*|>.*|!\[.*)$/gm, " ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^\s*(?:[-*+]|\d+[.)])\s+(.+?)[.]?$/gm, "$1.").replace(/[*_`]/g, "");
  const points = sentencesOf(text).filter((s) => s.length > 28 && s.length < 170 && !/^this guide/i.test(s) && !/\?$/.test(s));
  return points.length >= 3 ? { title, name: t.name, points: [...points].sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a))).slice(0, 12), outdoors: isOutdoors(title) || topicIsOutdoors(t) } : { ...factsFrom(t), title: title || t.title };
}

const tags = (f: Facts, n: number): string => [...new Set([...f.name.replace(/^(how to|what to)\s+/, "").split(/\s+/).filter((w) => w.length > 3 && /^[a-z]+$/i.test(w)).slice(0, 2), ...(f.outdoors ? ["hiking", "camping", "outdoors", "traillife"] : ["howto", "tips", "learning", "smallsteps"])].map((w) => `#${w.toLowerCase()}`))].slice(0, n).join(" ");
const hookFor = (f: Facts): string => (/ vs /.test(f.name) ? `${capitalise(f.name)}? It depends on what you'll do most.` : /^how to/.test(f.name) ? `Most people skip the first step when they ${f.name.replace(/^how to\s+/, "").replace(/^(\w+) an? /, "$1 their ")}.` : `Choosing ${f.name.replace(/^what to pack for/, "what to pack for").replace(/^(?=what )/, "")}? Start with the basics.`);

/** A post in the platform's usual shape. `max` is the most characters it may have. */
export function social(kind: string, f: Facts, max: number | null): string {
  const k = kind.toLowerCase(), p = f.points, hook = hookFor(f);
  if (/thread/.test(k) && /\bx\b|twitter/.test(k)) return `# X thread\n\n${thread(f, 6).map((t, i) => `${i + 1}/ ${t}`).join("\n\n")}`;
  if (/carousel/.test(k)) {
    const heads = ["Start here", "Check this first", "Don't skip this", "Compare your options", "Plan ahead", "Keep it simple"];
    const slides = [`**${clip(hook, 70)}**\nSave this for later.`, ...p.slice(0, 5).map((x, i) => `**${heads[i]}**\n${twoLines(x)}`), "**Found this useful?**\nSave it, then share it with a friend."];
    return `# Instagram carousel\n\n${slides.map((s, i) => `Slide ${i + 1}: ${s}`).join("\n\n")}\n\n**Caption:** ${f.title}. Which tip will you try first?\n\n${tags(f, 6)}`;
  }
  if (/reel/.test(k)) return `# Instagram Reel script\n\n**HOOK (0–2 seconds):** ${hook}\n\n${p.slice(0, 4).map((x, i) => `**Beat ${i + 1}:** [On-screen text: ${clip(x, 36)}]\nVoiceover: ${x}`).join("\n\n")}\n\n**CTA:** Save this for your next ${f.outdoors ? "trip" : "project"}.\n\n**Caption:** ${f.title}\n\n${tags(f, 5)}`;
  if (/shorts|youtube/.test(k)) return `# YouTube Shorts script\n\n**Hook (0–2 seconds):** ${hook}\n\n${p.slice(0, 4).map((x, i) => `**Beat ${i + 1}:** [Visual: ${["a close-up", "a side-by-side view", "each step in order", "the finished result"][i]}]\n${x}`).join("\n\n")}\n\n**CTA:** Subscribe for more short guides.\n\n**Title:** ${clip(f.title, 90)}\n\n**Description:** ${p[0]} ${p[1] ?? ""}`;
  if (/pin/.test(k)) return `# Pinterest pin ideas\n\n${[[f.title, p[0], "A clean flat lay with one clear headline"], [`${capitalise(f.name)} checklist`, p[1] ?? p[0], "A simple checklist on a pale background"], [`${capitalise(f.name)}: mistakes to avoid`, p[2] ?? p[0], "A before-and-after picture"]].map(([title, text, image], i) => `## Pin ${i + 1}\n\n**Pin title:** ${clip(title, 100)}\n\n**Description:** ${text} Save this for later.\n\n**Image idea:** ${image}`).join("\n\n")}`;
  if (/bluesky|bsky/.test(k)) return `# Bluesky post\n\n${fitTo([hook, p[0], "What would you add?"], 290)}`;
  if (/threads/.test(k)) return `# Threads post\n\n${hook}\n\n${p[0]} ${p[1] ?? ""}\n\nWhat's worked for you?`;
  if (/linkedin/.test(k)) return `# ${/post/.test(k) ? "LinkedIn post" : f.title}\n\n${fitTo([hook, "Here's what I'd check:", ...p.slice(0, 4).map((x) => `→ ${x}`), "Start with one. You can do the rest later.", "Which one do people forget most often?", tags(f, 3)], max ?? 2900)}`;
  if (/instagram/.test(k)) return `# ${f.title}\n\n${fitTo([hook, p.slice(0, 3).join(" "), "Save this for later, and tell us which tip you'd add.", tags(f, 6)], max ?? 2100)}`;
  if (/facebook/.test(k)) return `# Facebook post\n\n${hook}\n\n${p.slice(0, 3).join(" ")}\n\nWhat would you add?`;
  // X, and anything else short: one post under the limit.
  const limit = Math.min(max ?? 270, 270), body = fitTo([hook, p[0], p[1] ?? ""].filter(Boolean), limit);
  return `# ${/post/.test(k) ? "X post" : f.title}\n\n${body}`;
}
const twoLines = (text: string): string => { const w = text.split(" "); return w.length <= 12 ? text : `${w.slice(0, 12).join(" ")}\n${w.slice(12, 24).join(" ")}`; };

/** The posts of a thread, without numbers. Each is under 270 characters. */
export function thread(f: Facts, count: number): string[] {
  const n = Math.max(2, Math.min(15, count)), middle = Array.from({ length: n - 2 }, (_, i) => f.points[i % f.points.length] + (i >= f.points.length ? " It's worth checking twice." : ""));
  return [`${hookFor(f)} Here's a short guide.`, ...middle, "Start with one of these this week. Which one would you add?"].slice(0, n).map((x) => clip(x, 270));
}

/* ───────────────────────────── links between pages ───────────────────────────── */

export interface PageRef { url: string; title: string }
const STOP = new Set("a an the and or of to in on for with your you how what why when which is are best guide page home blog our we it its this that vs into about step steps every".split(" "));

/** Words in the text that name a page, exactly as they're written there. */
export function phraseFor(text: string, p: PageRef): string | null {
  let slug = "";
  try { slug = decodeURIComponent(new URL(p.url).pathname.split("/").filter(Boolean).pop() ?? "").replace(/[-_]+/g, " "); } catch { /* not a full address */ }
  for (const source of [p.title.split(/\s[|–—]\s|›/)[0], slug]) {
    const words = source.toLowerCase().match(/[a-z0-9][a-z0-9'’]*/g) ?? [];
    for (let n = Math.min(5, words.length); n >= 1; n -= 1) {
      for (let i = 0; i + n <= words.length; i += 1) {
        const run = words.slice(i, i + n);
        if (STOP.has(run[0]) || STOP.has(run[n - 1]) || (n === 1 && run[0].length < 7)) continue;
        const hit = new RegExp(`(?<![\\w.'’-])${run.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/s$/, "s?")).join("\\s+")}s?(?![\\w-])`, "i").exec(text);
        if (hit) return hit[0];
      }
    }
  }
  return null;
}

/** The same document with links on words it already has. Nothing else changes. */
export function linkDocument(doc: string, pages: PageRef[]): string {
  const lines = doc.split("\n");
  let code = false, count = 0;
  for (const p of pages) {
    if (count >= 8) break;
    if (doc.includes(`](${p.url})`)) continue;
    for (let i = 0; i < lines.length; i += 1) {
      if (/^\s*(```|~~~)/.test(lines[i])) code = !code;
      if (code || /^\s*(#|\||>|$)/.test(lines[i])) continue;
      const free = lines[i].replace(/!?\[[^\]]*\]\([^)]*\)|`[^`]*`|https?:\/\/\S+|<[^>]+>/g, (x) => " ".repeat(x.length)), phrase = phraseFor(free, p);
      if (!phrase) continue;
      const at = free.indexOf(phrase);
      lines[i] = `${lines[i].slice(0, at)}[${lines[i].slice(at, at + phrase.length)}](${p.url})${lines[i].slice(at + phrase.length)}`;
      count += 1;
      break;
    }
    code = false;
  }
  return lines.join("\n");
}
