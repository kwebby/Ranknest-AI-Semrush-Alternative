/** Replies for the content tasks: carousels, Brand Voice, AI Flow, X Master, llms.txt, client reports, snippets and pictures. */
import { siteName } from "../../site";
import { seeded } from "../../world";
import { type Fact, factFor, isFullStatement, isStatement, kindIn, noteFor, notesAbout, saysIt, standalone } from "./facts";
import { coloursOf, pictureSize } from "./images";
import { at, list, number } from "./replies-search";
import { capitalise, tidySubject, topicFor, type Topic } from "./topics";
import { factsFrom, factsIn, sentencesOf, wordsIn, type Facts } from "./writing";

const words = (s: string, max: number): string => s.split(/\s+/).slice(0, max).join(" ").replace(/[,;:]$/, "");
const parse = <T,>(text: string, open: string, close: string): T | null => { const a = text.indexOf(open), b = text.lastIndexOf(close); try { return a < 0 || b <= a ? null : (JSON.parse(text.slice(a, b + 1)) as T); } catch { return null; } };

/* ───────────────────────────── carousels ───────────────────────────── */

interface Slide { role: string; headline: string; body: string; visual: string }
const HOOKS: Record<string, string> = { "trail-shoes": "Wrong shoes hurt", "waterproof-tent": "Your tent leaks", backpack: "Your pack's too heavy", "boots-vs-runners": "Boots aren't always better", "down-synthetic": "Down hates rain", "sleeping-bag": "Stop washing it wrong", stove: "Boil time misleads", "day-hike": "You're packing wrong", "winter-tent": "Your tent isn't ready", "base-layer": "Cotton keeps you cold" };

function middleSlides(t: Topic, f: Facts, count: number): Slide[] {
  const drawing = ["single bold icon beside a short list", "side-by-side comparison with clear labels", "large number and one simple drawing", "checklist with three bold ticks", "simple step-by-step drawing"];
  const own = f.title !== t.title ? f.points.map((p): [string, string] => [capitalise(words(p.replace(/[.,;:].*$/, ""), 5)), p]) : [];
  const all: [string, string][] = [...own, ...t.sections.map((s): [string, string] => [words(s.heading, 6), s.text.slice(0, 2).join(" / ")]), ...t.mistakes.map((m): [string, string] => ["A mistake to avoid", m]), ...t.options.map(([n, b]): [string, string] => [words(n, 6), `Best for ${b.toLowerCase()}.`])];
  return Array.from({ length: count }, (_, i) => { const [h, b] = all[i % all.length]; return { role: "body", headline: h, body: words(b, 22), visual: drawing[i % drawing.length] }; });
}

export function carousel(user: string): Slide[] {
  const count = Math.max(3, Math.min(12, number(user, /for a (\d+)-slide/) || 6)), topic = at(user, /TOPIC: (.+)/), digest = /RESEARCH \/ SOURCE MATERIAL[^\n]*\n([\s\S]+?)(?=\n\nMatch the energy|\n\nCOPY RULES)/.exec(user)?.[1] ?? "";
  const t = topicFor(topic), f = digest ? factsIn(`# ${topic}\n\n${digest}`) : factsFrom(t), handle = at(user, /handle (@?[^\s,]+),/), site = at(user, /website ([^\s.]+(?:\.[^\s.]+)+)\./);
  const credit = [handle && handle !== "(none)" ? `Follow ${handle}` : "Follow for more", site && site !== "(none)" ? `Read more at ${site}` : "Share it with a friend"].join(" / ");
  return [
    { role: "hook", headline: HOOKS[t.id] ?? "Stop guessing", body: words(`${capitalise(t.name)}, made simple`, 9), visual: "one large headline with a simple drawing" },
    ...middleSlides(t, f, count - 2),
    { role: "cta", headline: "Save this for later", body: words(credit, 22), visual: "clean layout with one bold bookmark icon" },
  ];
}

/** Changes a script as the notes ask, and keeps the rest. */
export function carouselRevised(user: string): Slide[] {
  const slides = parse<Slide[]>(/CURRENT SCRIPT \(JSON\):\n([\s\S]*?)\n\nWHAT THE \w+ WANTS/.exec(user)?.[1] ?? "", "[", "]") ?? [], notes = /"""\n([\s\S]*?)\n"""/.exec(user)?.[1] ?? "", low = notes.toLowerCase(), out = slides.map((s) => ({ ...s }));
  if (!out.length) return out;
  const t = topicFor(at(user, /carousel about: ([^\n]+?)\.?\n/) || out[0].headline), said = /["“]([^"”]{2,80})["”]/.exec(notes)?.[1];
  const which = /\b(cover|hook|first slide)\b/.test(low) ? 0 : /\b(last|final|cta|call to action)\b/.test(low) ? out.length - 1 : number(low, /slide (\d+)/) - 1, one = out[which];
  if (one && said) { one.headline = words(said, which ? 6 : 4); return out; }
  if (/\b(short|shorter|less text|simpler|tighter|punchier)\b/.test(low)) { for (const s of one ? [one] : out) s.body = words(sentencesOf(s.body.split(" / ")[0])[0] ?? s.body, 10); return out; }
  if (one && which === 0) { one.headline = one.headline === "Check this first" ? "Don't skip this" : "Check this first"; one.body = words(t.short, 14); return out; }
  if (one) { const s = t.sections[which % t.sections.length]; one.headline = words(s.heading, 6); one.body = words(s.text.slice(1, 3).join(" / "), 22); return out; }
  const about = /\b(?:about|mention|include|add|cover)\s+(.{3,60}?)(?:[.!?]|$)/i.exec(notes)?.[1];
  const target = out[Math.max(1, out.length - 2)] ?? out[0], x = topicFor(about ?? t.name);
  target.headline = about ? capitalise(words(tidySubject(about), 5)) : words(t.sections[4].heading, 6);
  target.body = words(about ? x.sections[0].text[0] : t.sections[4].text[0], 22);
  return out;
}

export async function carouselTemplate(user: string, images: string[]) {
  const read = images[0]?.startsWith("data:") ? await coloursOf(Buffer.from(images[0].split(",")[1] ?? "", "base64")) : [], colors = read.length ? read : ["#173b2d", "#f2b84b", "#f4ead7"];
  return {
    handle: "", topic: "Custom sample carousel", hook: "Your headline here", style: "bold type with simple shapes", colors, preset: "bold-editorial",
    imagePrompt: `A clean cover in ${list(colors)}. Use one very large headline, plenty of empty space and a single simple shape. Keep strong contrast and a clear left edge.`,
    bodyPrompt: `An inner slide in ${list(colors)}. Put a medium headline at the top, with three short points and small line icons below. Keep the same margins as the cover.`,
  };
}

/* ───────────────────────────── Brand Voice ───────────────────────────── */

const COLOUR_WORDS: [number, string][] = [[15, "Clay"], [45, "Amber"], [70, "Sun"], [165, "Forest"], [200, "Lake"], [255, "Sky"], [290, "Violet"], [340, "Heather"], [361, "Clay"]];
function colourName(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 24) return max > 235 ? "Snow" : max > 150 ? "Stone" : max > 70 ? "Slate" : "Ink";
  const hue = ((max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360, name = COLOUR_WORDS.find(([to]) => hue < to)?.[1] ?? "Clay";
  return `${max < 110 ? "Deep " : min > 170 ? "Pale " : ""}${name}`;
}

export function brandVoice(user: string) {
  const site = at(user, /BRAND: (.+)/).replace(/^sc-domain:|^https?:\/\/|\/$/g, ""), title = at(user, /Page title: (.+)/), meta = at(user, /Meta: (.+)/), copy = /"""([\s\S]*?)"""/.exec(user)?.[1] ?? "";
  const palette = [...at(user, /Palette[^:]*: (.+)/).matchAll(/(#[0-9a-f]{6}) \(([^)]+)\)/gi)], you = (copy.match(/\b(you|your)\b/gi) ?? []).length, we = (copy.match(/\b(we|our|us)\b/gi) ?? []).length;
  const heads = [...new Set(copy.split(/\n|(?<=[.!?])\s+/).map((l) => l.replace(/^#+\s*/, "").trim()).filter((l) => l.length > 12 && l.length < 70 && !/[{}<>|]/.test(l)))].slice(0, 5), s = sentencesOf(copy), average = s.length ? Math.round(wordsIn(copy) / s.length) : 12;
  return {
    oneLiner: (meta && meta !== "undefined" ? sentencesOf(meta)[0] : "") || `${title || site}: clear, practical help.`,
    companyContext: `${title || site} helps people make practical choices with clear guides and advice. Its readers want to understand the trade-offs before they act.`,
    voice: {
      summary: "A calm, practical guide. It explains the reason behind each tip and stays honest about the downsides.", tone: ["practical", "friendly", "clear", "honest"],
      casing: "Headlines, buttons and body text all use sentence case.", sentenceShape: `Short, direct sentences, about ${Math.max(8, Math.min(20, average))} words each, with the main point first.`,
      person: you >= we ? "you-first" : we > you * 1.5 ? "we-first" : "neutral", emoji: /\p{Extended_Pictographic}/u.test(copy) ? "Used a little, never in headings." : "Not used.",
      do: ["Start with the answer, then explain why", "Name the downside as well as the benefit", "Use everyday words and exact numbers", "End with one clear next step"], dont: ["Don't promise results", "Don't use jargon without explaining it", "Don't use exclamation marks to sell", "Don't hide the downsides"],
      headlines: heads.length >= 3 ? heads : [title || site, "Choose what suits your needs", "Simple advice you can use today"],
    },
    visualMood: "Simple and natural, with plenty of space. Photos show things in use, and colours stay calm, with one accent.", iconography: "Simple line icons with rounded ends, used only when they make something clearer.",
    colorNames: palette.map(([, hex, role], i) => ({ hex, name: `${colourName(hex)}${palette.slice(0, i).some(([, h]) => colourName(h) === colourName(hex)) ? ` ${i + 1}` : ""}`, role: /brand/.test(role) ? (i ? "secondary" : "primary") : role })), roboticWords: [],
  };
}

/* ───────────────────────────── AI Flow ───────────────────────────── */

export function classified(user: string) {
  const request = at(user, /Request: "([\s\S]*?)"\nAvailable/), formats = [...at(user, /Available formats: (.+)/).matchAll(/([^,]+?) \(([^)]+)\)/g)].map((m) => ({ name: m[1].trim(), type: m[2] })), low = request.toLowerCase();
  const wants: [RegExp, RegExp][] = [[/linked\s?in/, /linkedin/i], [/instagram|caption/, /instagram/i], [/\bx\b|twitter|tweet|thread/, /social_x|twitter/i], [/pricing|landing|sales page/, /pricing/i]];
  const type = wants.find(([re]) => re.test(low))?.[1] ?? /blog/i, hit = formats.find((f) => low.includes(f.name.toLowerCase())) ?? formats.find((f) => type.test(`${f.name} ${f.type}`)) ?? formats[0];
  return { topic: tidySubject(request) || request, format: hit?.name ?? "Blog post", contentType: hit?.type ?? "blog" };
}

export function flowRoute(user: string) {
  const message = /USER MESSAGE: """([\s\S]*?)"""/.exec(user)?.[1]?.trim() ?? "", low = message.toLowerCase(), url = /https?:\/\/[^\s)<>"]+/.exec(message)?.[0] ?? null, selected = /currently selected/.test(user) && /A document titled/.test(user);
  const topic = tidySubject(message.replace(/\b(research|repurpose|quick|quickly|keyword|topic)\b/gi, " ")) || message, depth = /\bquick/.test(low) ? "quick" : "deep";
  const format = /linked\s?in/.test(low) ? "linkedin" : /instagram|caption/.test(low) ? "instagram" : /\btweet|\bthread\b|\bx post|twitter/.test(low) ? "x" : /pricing|landing page/.test(low) ? "pricing" : /blog|article|guide/.test(low) ? "blog" : null;
  if (/repurpose|multipurpose|(into|as) (social|posts)|social (media )?posts from/.test(low) && (url || selected)) return { tool: "repurpose_to_socials", topic, format: null, url, depth, message: "I'll turn this into a post for each social platform." };
  if (/^(please )?(research|analy[sz]e|look into)\b|\bserp\b/.test(low) && !/\b(write|draft|create)\b/.test(low)) return { tool: "research", topic, format: null, url: null, depth, message: `I'll research ${topic}.` };
  if (/\b(write|draft|create|make|generate|post about|article|blog)\b/.test(low)) return { tool: "write_content", topic, format, url: null, depth, message: `I'll write about ${topic}.` };
  if (/^(hi|hello|hey|thanks)\b|\?$|^(what|how|why|can|do|does|is|are|when|which|who)\b/.test(low)) {
    const t = topicFor(message);
    return { tool: "answer", topic: "", format: null, url: null, depth, message: /^(hi|hello|hey)\b/.test(low) ? "Hello! I can research a topic, write a piece or turn an article into social posts. What would you like to make?" : /^thanks/.test(low) ? "You're welcome. What would you like to make next?" : /what (can|do) you|help/.test(low) ? "I can research a topic, write an article or post in your brand voice, or turn an article into social posts." : `${t.short} If you'd like a full article about it, ask me to write one.` };
  }
  return { tool: "write_content", topic, format, url: null, depth, message: `I'll write about ${topic}.` };
}

export function flowOutline(user: string) {
  const t = topicFor(at(user, /Topic: "([^"]+)"/)), theirs = at(user, /Recurring competitor subtopics: (.+)/).split("; ").filter((h) => h.length > 4).slice(0, 2);
  return { sections: [...t.sections.map((s) => ({ heading: s.heading, guidance: s.text.join(" ") })), ...theirs.filter((h) => !t.sections.some((s) => s.heading.toLowerCase() === h.toLowerCase())).map((heading) => ({ heading, guidance: "Explain this in your own words, with details people can check." })), { heading: "FAQ", guidance: `Answer: ${t.faq.map(([q]) => q).join(" ")}` }].slice(0, 8) };
}

export function researchBrief(user: string) {
  const topic = at(user, /TOPIC: (.+)/), t = topicFor(topic), seen = new Map<string, number>();
  for (const m of user.matchAll(/^Headings: (.+)$/gm)) for (const h of new Set(m[1].split(" · ").map((x) => x.trim()))) if (h.length > 4 && h.length < 80 && !/cookie|menu|related|comment|share|newsletter|footer/i.test(h)) seen.set(h, (seen.get(h) ?? 0) + 1);
  const common = [...seen].sort((a, b) => b[1] - a[1]).map(([h]) => h);
  return { commonHeadings: [...new Set([...common.slice(0, 5), ...t.sections.map((s) => s.heading)])].slice(0, 10), entities: t.terms, questions: t.faq.map(([q]) => q).concat(t.kind === "guide" ? [`How do I choose ${t.name.replace(/^what to /, "what to ")}?`] : []), gaps: t.gaps };
}

/** An article's paragraphs, list items and table rows, as plain text. A table row starts with the table's headings. */
export function passages(markdown: string): { text: string; row: boolean }[] {
  const out: { text: string; row: boolean }[] = [], words = (s: string) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").trim();
  let lines: string[] = [], head: string[] | null = null;
  const end = () => { if (lines.length) out.push({ text: words(lines.join(" ")), row: false }); lines = []; };
  for (const line of markdown.split("\n").map((l) => l.replace(/^\s*>?\s*/, "").trim())) {
    if (line.startsWith("|")) {
      end();
      const cells = line.split("|").map(words).filter(Boolean);
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (head) out.push({ text: [...head, ...cells].join(" | "), row: true }); else head = cells;
      continue;
    }
    head = null;
    const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?(.+)$/i.exec(line);
    if (!line || item || line.startsWith("#")) end();
    if (item) out.push({ text: words(item[1]).replace(/([^.!?:])$/, "$1."), row: false });
    else if (line && !line.startsWith("#")) lines.push(line);
  }
  end();
  return out;
}

export function claims(user: string): { claims: string[] } {
  const text = user.split(/from:\n\n/).slice(1).join("\n"), title = /^#\s+(.+)$/m.exec(text)?.[1] ?? sentencesOf(text)[0] ?? "", notes = notesAbout(title), kind = kindIn(title);
  const all: { says: string; fact: Fact | null }[] = [], add = (says: string, fact: Fact | null) => { if (!all.some((x) => x.says === says)) all.push({ says, fact }); };
  for (const { text: words, row } of passages(text)) {
    const list = row ? [words] : sentencesOf(words);
    for (let i = 0; i < list.length; i += 1) {
      // A claim can take up to three sentences, such as "Feel for lumps. If you find any, it isn't dry yet."
      const size = [3, 2, 1].find((n) => i + n <= list.length && noteFor(notes, list.slice(i, i + n).join(" ")));
      if (size) { const fact = noteFor(notes, list.slice(i, i + size).join(" "))!; add(fact.says, fact); i += size - 1; continue; }
      // Facts only: no advice, no table rows, and nothing about the article or its readers.
      const s = list[i], fact = row ? null : factFor(s);
      if (!row && s.length > 25 && s.length < 220 && (fact ? isStatement(s) : isFullStatement(s)) && !/\b(this guide|this article|these are|our|we|their tips|you'll know)\b/i.test(s)) add(s, fact);
    }
  }
  const list = all.map((x) => ({ ...x, score: (x.fact?.kind === kind ? 5 : 0) + (/\d/.test(x.says) ? 3 : 0) + (/\b(is|are|lasts?|weighs?|needs?|keeps?|takes?|than)\b/i.test(x.says) ? 1 : 0) })).sort((x, y) => y.score - x.score);
  // Some of each kind when the article has them, with those about its own subject first. Anything we don't know that has a name or a number comes next, because that's what people most need checked.
  const picked: typeof list = [], take = (which: (x: (typeof list)[number]) => boolean, most: number) => { let n = 0; for (const x of list) if (n < most && picked.length < 8 && which(x) && !picked.includes(x) && !(x.fact?.instead && picked.some((p) => p.fact?.instead === x.fact!.instead))) { picked.push(x); n += 1; } };
  take((x) => x.fact?.stance === "disputed", 2);
  take((x) => x.fact?.stance === "unclear" && !x.fact.tip, 1);
  if (!picked.some((x) => x.fact?.stance === "unclear")) take((x) => !!x.fact?.tip, 1);
  take((x) => x.fact?.stance === "supported", 3);
  take((x) => !x.fact && /\d|\s[A-Z][\p{L}]/u.test(x.says), 2);
  if (picked.length < 4) { take((x) => !x.fact, 4 - picked.length); take(() => true, 4 - picked.length); }
  return { claims: all.flatMap((a) => { const x = picked.find((p) => p.says === a.says); return x ? [standalone(x.says, x.fact, title)] : []; }) };
}

/**
 * Judges a claim only by the pages it's given. A claim that isn't from the sample guides is always unverified,
 * whatever the pages say, so sample text can never back or dispute something about the real world. The app links to the page in
 * `sourceIndex`, so an unverified claim gets the closest related page that doesn't repeat it, if there is one.
 */
export function verdict(user: string) {
  const claim = at(user, /CLAIM: ([\s\S]+?)(?=\n\nWEB EVIDENCE|$)/), fact = factFor(claim), sure = (low: number, high: number) => Math.round((low + seeded(`sure|${claim}`) * (high - low)) * 100) / 100;
  const pages = [...user.matchAll(/^\[(\d+)\] (.+?) — (https?:\/\/\S+)\n([\s\S]*?)(?=\n\n\[\d+\] |\n\nReturn ONLY)/gm)].map((m) => ({ n: Number(m[1]), site: siteName(new URL(m[3]).hostname), text: m[4] }));
  if (!pages.length) return { verdict: "unverified", confidence: sure(0.2, 0.3), evidence: "No sources were found for this.", sourceIndex: null };
  const agree = fact ? pages.filter((p) => saysIt(p.text, fact.says)) : [], disagree = fact?.instead ? pages.filter((p) => saysIt(p.text, fact.instead!)) : [];
  const names = (list: typeof pages) => { const n = [...new Set(list.map((p) => p.site))]; return n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n.at(-1)}` : n[0]; };
  if (disagree.length) return { verdict: "contradicted", confidence: sure(0.62, 0.8), evidence: `${names(disagree)} ${new Set(disagree.map((p) => p.site)).size > 1 ? "disagree" : "disagrees"}: “${fact!.instead}”${agree.length ? ` But ${names(agree)} ${new Set(agree.map((p) => p.site)).size > 1 ? "say" : "says"} the same as this claim.` : ""}`, sourceIndex: disagree[0].n };
  if (agree.length) return { verdict: "supported", confidence: agree.length > 1 ? sure(0.82, 0.94) : sure(0.68, 0.76), evidence: `${names(agree)} ${new Set(agree.map((p) => p.site)).size > 1 ? "say" : "says"} the same thing.`, sourceIndex: agree[0].n };
  return { verdict: "unverified", confidence: sure(0.3, 0.45), evidence: `${names(pages)} ${new Set(pages.map((p) => p.site)).size > 1 ? "cover" : "covers"} related subjects, but ${pages.length > 1 ? "none of the pages found" : "the page found"} clearly backs or disputes this.`, sourceIndex: pages.find((p) => !saysIt(p.text, claim))?.n ?? null };
}

/* ───────────────────────────── trends, memory and llms.txt ───────────────────────────── */

export function trendPlan(user: string) {
  const title = at(user, /^Title: (.+)$/m), t = topicFor(title), name = capitalise(tidySubject(title) || t.name), news = [...user.matchAll(/^- (.+?)(?: \([^)]+\))?$/gm)].map((m) => m[1]).slice(0, 3), f = { ...factsFrom(t), title: name };
  return {
    summary: `${name} is getting more attention. ${news.length ? `Recent coverage includes “${news[0]}”.` : "No recent coverage was included, so check why before you publish."} A short, useful explanation would help people who are hearing about it for the first time.`,
    angles: ["Explain it in plain words", "Say who it affects, and how", `Answer the most common question about ${name}`, "Share one useful thing people can do today"],
    contentIdeas: [{ category: "Blog / SEO", ideas: [`${name}: what to know`, `${name}: your questions answered`] }, { category: "Video / Shorts", ideas: [`${name} in 30 seconds`, `One thing people miss about ${name}`] }, { category: "Newsletter / Email", ideas: [`This week's topic: ${name}`] }],
    social: { x_post: [`${name} is trending. Before you share it, check what's new and who it affects.`.slice(0, 280), `${t.sections[0].text[0]} That's a good place to start with ${name}.`.slice(0, 280)], x_thread: [`${name}: what to know\n1. What's changed\n2. Who it affects\n3. What we don't know yet\n4. One thing to do next`], instagram_carousel: [`Don't share yet\n- What ${name} is\n- What's new\n- Who it affects\n- What we don't know\n- What to do next`], linkedin: [`${name}: the useful question is what to do next. ${f.points[0]}`] },
  };
}

export function memories(user: string): { kind: string; content: string; importance: number }[] {
  const said = /USER: ([\s\S]*?)\n\nASSISTANT:/.exec(user)?.[1] ?? "", out: { kind: string; content: string; importance: number }[] = [];
  for (const s of sentencesOf(said)) {
    const rule: [RegExp, string][] = [[/\b(i|we) (always |usually )?(prefer|like|want you to|don't like|never use)\b|\balways (write|use|answer)\b/i, "preference"], [/\b(my|our) (competitors?|rivals?) (is|are)\b/i, "entity"], [/\b(my|our) (goal|target|aim) is\b|\b(i|we)('re| are) trying to\b/i, "goal"], [/\b(my|our) (site|website|business|company|customers|audience|readers) (is|are|sells?|serves?)\b|\b(i|we) (sell|run|serve|target)\b/i, "fact"]];
    const hit = rule.find(([re]) => re.test(s));
    if (hit && !/\?$/.test(s) && s.length < 300) out.push({ kind: hit[1], content: `The user said: ${s}`, importance: hit[1] === "preference" ? 0.8 : 0.7 });
  }
  return out.slice(0, 5);
}

export function llmsSummary(user: string) {
  const site = at(user, /Site: (.+?) \(/), pages = [...user.matchAll(/^- \[([^\]]*)\] (.+?)(?: — .*)?$/gm)], sections = [...new Set(pages.map((m) => m[1]).filter((s) => s && !/^(other|optional|home)/i.test(s)))].slice(0, 3), titles = pages.map((m) => m[2]).filter((x) => x.length < 60).slice(1, 4);
  return { summary: `${site} publishes ${sections.length ? list(sections.map((s) => s.toLowerCase())) : "useful pages"} for its readers.${titles.length ? ` Its pages include ${list(titles.map((x) => `“${x}”`))}.` : ""}`, intro: pages.length > 4 ? "The links below go to its most useful pages, grouped by type." : "" };
}

/* ───────────────────────────── X Master ───────────────────────────── */

export const xNeedsTools = (user: string): string => (/\b(my|our|today|week|post|posts|draft|drafts|idea|ideas|working|best|calendar|schedule|write|save|thread)\b/i.test(user) ? "TOOLS" : "SIMPLE");

/* ───────────────────────────── client reports ───────────────────────────── */

interface Hint { id: string; severity: string; category: string; label: string; reach: string; why: string; fix: string }

/** The report's words in the languages the sample covers. Others come back in English. */
const REPORT_WORDS: Record<string, { summary: (d: Record<string, string>) => string; matters: string; issues: string; find: (l: string) => string; why: (r: string) => string; fix: string; geo: (d: Record<string, string>) => string; speed: string; first: (l: string) => string; later: string; close: string; labels: Record<string, string> }> = {
  Spanish: {
    summary: (d) => `${d.site} obtiene ${d.health}/100 en salud del sitio y ${d.geo}/100 en preparación para la búsqueda con IA, según ${d.pages} páginas rastreadas.`, matters: "Las prioridades son", issues: "La auditoría encontró {e} errores y {w} advertencias.", find: (l) => `Corregir: “${l}”`, why: (r) => `Este problema afecta a esta parte del sitio: ${r}. Puede dificultar que los buscadores y los usuarios aprovechen el contenido.`, fix: "Revise las páginas afectadas, corrija la plantilla común y vuelva a rastrear el sitio para comprobarlo.",
    geo: (d) => `La preparación para la búsqueda con IA es de ${d.geo}/100. Revise el acceso de los rastreadores de IA y las áreas con menor puntuación.`, speed: "Consulte las métricas de rendimiento de esta auditoría antes de hacer cambios.", first: (l) => `Corrija “${l}” en las páginas más importantes.`, later: "Repita la auditoría después de los cambios.", close: "Empiece por la primera columna. Una nueva auditoría mostrará el cambio en ambas puntuaciones.",
    labels: { coverEyebrow: "Auditoría web", coverSubtitle: "Salud SEO técnica y preparación para la búsqueda con IA", preparedFor: "Preparado para", preparedBy: "Preparado por", date: "Fecha", executiveSummary: "Resumen ejecutivo", siteHealth: "Salud del sitio", aiReadiness: "Preparación para la IA", pagesCrawled: "Páginas rastreadas", errors: "Errores", warnings: "Advertencias", notices: "Avisos", keyFindings: "Hallazgos clave", whyItMatters: "Por qué importa", howToFix: "Cómo solucionarlo", affectedPages: "Páginas afectadas", impact: "Impacto", effort: "Esfuerzo", high: "Alto", medium: "Medio", low: "Bajo", small: "Pequeño", large: "Grande", performance: "Rendimiento", roadmap: "Plan de acción", now: "Ahora", next: "Siguiente", later: "Más adelante", questions: "Preguntas sobre este informe", appendix: "Apéndice", allIssues: "Todos los problemas", methodology: "Metodología", yes: "Sí", no: "No", good: "Bueno", poor: "Deficiente", allowed: "Permitido", blocked: "Bloqueado", pageWord: "Página", pageOf: "de" },
  },
  German: {
    summary: (d) => `${d.site} erreicht ${d.health}/100 bei der technischen Qualität und ${d.geo}/100 bei der Eignung für die KI-Suche, basierend auf ${d.pages} gecrawlten Seiten.`, matters: "Am wichtigsten sind", issues: "Die Prüfung fand {e} Fehler und {w} Warnungen.", find: (l) => `Beheben: „${l}“`, why: (r) => `Dieses Problem betrifft: ${r}. Es kann Suchmaschinen und Besuchern den Zugang zu den Inhalten erschweren.`, fix: "Prüfen Sie die betroffenen Seiten, korrigieren Sie die gemeinsame Vorlage und crawlen Sie die Website erneut.",
    geo: (d) => `Die Eignung für die KI-Suche liegt bei ${d.geo}/100. Prüfen Sie den Zugang für KI-Crawler und die schwächsten Bereiche.`, speed: "Prüfen Sie vor Änderungen die Leistungswerte dieses Berichts.", first: (l) => `Beheben Sie „${l}“ auf den wichtigsten Seiten.`, later: "Wiederholen Sie die Prüfung nach den Änderungen.", close: "Beginnen Sie mit der ersten Spalte. Eine neue Prüfung zeigt, wie sich beide Werte verändert haben.",
    labels: { coverEyebrow: "Website-Prüfung", coverSubtitle: "Technische SEO und Eignung für die KI-Suche", preparedFor: "Erstellt für", preparedBy: "Erstellt von", date: "Datum", executiveSummary: "Zusammenfassung", siteHealth: "Website-Qualität", aiReadiness: "Eignung für KI-Suche", pagesCrawled: "Gecrawlte Seiten", errors: "Fehler", warnings: "Warnungen", notices: "Hinweise", keyFindings: "Wichtigste Ergebnisse", whyItMatters: "Warum es wichtig ist", howToFix: "So beheben Sie es", affectedPages: "Betroffene Seiten", impact: "Wirkung", effort: "Aufwand", high: "Hoch", medium: "Mittel", low: "Niedrig", small: "Klein", large: "Groß", performance: "Leistung", roadmap: "Maßnahmenplan", now: "Jetzt", next: "Als Nächstes", later: "Später", questions: "Fragen zu diesem Bericht", appendix: "Anhang", allIssues: "Alle Probleme", methodology: "Methodik", yes: "Ja", no: "Nein", good: "Gut", poor: "Schlecht", allowed: "Erlaubt", blocked: "Blockiert", pageWord: "Seite", pageOf: "von" },
  },
  French: {
    summary: (d) => `${d.site} obtient ${d.health}/100 pour la santé du site et ${d.geo}/100 pour la préparation à la recherche par IA, sur ${d.pages} pages explorées.`, matters: "Les priorités sont", issues: "L'audit a relevé {e} erreurs et {w} avertissements.", find: (l) => `Corriger : « ${l} »`, why: (r) => `Ce problème concerne : ${r}. Il peut compliquer l'accès au contenu pour les moteurs de recherche et les visiteurs.`, fix: "Vérifiez les pages concernées, corrigez le modèle commun, puis explorez à nouveau le site.",
    geo: (d) => `La préparation à la recherche par IA est de ${d.geo}/100. Vérifiez l'accès des robots d'IA et les domaines les plus faibles.`, speed: "Consultez les mesures de performance de cet audit avant toute modification.", first: (l) => `Corrigez « ${l} » sur les pages les plus importantes.`, later: "Refaites l'audit après les modifications.", close: "Commencez par la première colonne. Un nouvel audit montrera l'évolution des deux scores.",
    labels: { coverEyebrow: "Audit du site", coverSubtitle: "Santé technique SEO et préparation à la recherche par IA", preparedFor: "Préparé pour", preparedBy: "Préparé par", date: "Date", executiveSummary: "Synthèse", siteHealth: "Santé du site", aiReadiness: "Préparation à l'IA", pagesCrawled: "Pages explorées", errors: "Erreurs", warnings: "Avertissements", notices: "Remarques", keyFindings: "Constats principaux", whyItMatters: "Pourquoi c'est important", howToFix: "Comment corriger", affectedPages: "Pages concernées", impact: "Impact", effort: "Effort", high: "Élevé", medium: "Moyen", low: "Faible", small: "Petit", large: "Important", performance: "Performance", roadmap: "Plan d'action", now: "Maintenant", next: "Ensuite", later: "Plus tard", questions: "Questions sur ce rapport", appendix: "Annexe", allIssues: "Tous les problèmes", methodology: "Méthodologie", yes: "Oui", no: "Non", good: "Bon", poor: "Faible", allowed: "Autorisé", blocked: "Bloqué", pageWord: "Page", pageOf: "sur" },
  },
};

/** A client report. It only uses figures from the digest, because the app removes any sentence with another number. */
export function reportStory(user: string) {
  const digest = /AUDIT DIGEST \(data\):\n"""\n([\s\S]*?)\n"""/.exec(user)?.[1] ?? user, language = at(user, /^Language: (.+)$/m), count = number(user, /Key findings: exactly (\d+)/) || 5, audience = at(user, /^Audience: ([^—]+) —/m);
  const hints = [...digest.matchAll(/^- \[([^\]]+)\] (ERROR|WARNING|NOTICE) · (.+?) · (.+?) · (site-wide|[\d,]+ pages? \([\d.]+%\))[^\n]*\n {2}why: (.+)\n {2}fix: (.+)$/gm)].map((m): Hint => ({ id: m[1], severity: m[2], category: m[3], label: m[4], reach: m[5].replace(/ \(.*/, ""), why: m[6], fix: m[7] }));
  const focus = at(user, /focus areas \(([^;]+);/), chosen = [...hints].sort((a, b) => Number(focus.includes(b.category.toLowerCase())) - Number(focus.includes(a.category.toLowerCase())) || ["ERROR", "WARNING", "NOTICE"].indexOf(a.severity) - ["ERROR", "WARNING", "NOTICE"].indexOf(b.severity)).slice(0, count);
  const d: Record<string, string> = { site: at(digest, /^Site: (\S+)/m), health: at(digest, /Site Health: (\d+)/), geo: at(digest, /GEO[^:]*: (\d+)\/100/), pages: at(digest, /· (\d[\d,]*\d|\d) pages crawled/), errors: at(digest, /Issues: (\d[\d,]*\d|\d) errors/), warnings: at(digest, /errors, (\d[\d,]*\d|\d) warnings/) };
  const impact = (h: Hint) => (h.severity === "ERROR" ? "high" : h.severity === "WARNING" ? "medium" : "low"), effort = (h: Hint) => (h.reach === "site-wide" ? "small" : Number(h.reach.split(" ")[0].replace(/,/g, "")) > 25 ? "large" : "medium");
  const bucket = (from: number, n: number) => (chosen.slice(from, from + n).length ? chosen.slice(from, from + n) : chosen.slice(-1));
  const w = REPORT_WORDS[language];
  if (w) {
    return {
      executiveSummary: `${w.summary(d)}\n\n${w.issues.replace("{e}", d.errors).replace("{w}", d.warnings)} ${chosen.length ? `${w.matters}: ${chosen.slice(0, 3).map((h) => `“${h.label}”`).join(", ")}.` : ""}`,
      keyFindings: chosen.map((h) => ({ hintId: h.id, title: w.find(h.label), whyItMatters: w.why(h.reach), fix: w.fix, impact: impact(h), effort: effort(h) })), geoSummary: w.geo(d), performanceSummary: w.speed,
      roadmap: { now: bucket(0, 3).map((h) => ({ action: w.first(h.label), hintId: h.id })), next: bucket(3, 3).map((h) => ({ action: w.first(h.label), hintId: h.id })), later: [{ action: w.later, hintId: null }] }, closing: w.close, labels: w.labels,
    };
  }
  const changes = /^Previous audit .+?: Site Health \d+ \(change ([+-]?\d+)\), GEO \d+ \(change ([+-]?\d+)\)/m.exec(digest), compare = /^Compare: mention/m.test(user) && changes, change = (v: string) => (Number(v) === 0 ? "hasn't changed" : `is ${Number(v) > 0 ? "up" : "down"} ${Math.abs(Number(v))} point${Math.abs(Number(v)) === 1 ? "" : "s"}`);
  const weak = at(digest, /^GEO categories: (.+)$/m).split(", ").map((c) => ({ name: c.replace(/ \d+$/, ""), score: Number(/(\d+)$/.exec(c)?.[1] ?? 100) })).sort((a, b) => a.score - b.score).slice(0, 2), blocked = at(digest, /^AI crawlers blocked in robots\.txt: (.+)$/m), vitals = /^Core Web Vitals \(lab, (\d+) pages, medians\): performance (\S+), LCP (\S+) s, CLS (\S+), TBT (\S+) ms/m.exec(digest);
  const point = /developers/i.test(audience) ? "Each finding below explains the cause and the fix." : "Fixing these first will make the site easier to find, read and use.";
  return {
    executiveSummary: `${d.site} scores ${d.health}/100 for site health and ${d.geo}/100 for AI search readiness, based on ${d.pages} crawled pages.${compare ? ` Since the last audit, site health ${change(changes![1])} and AI search readiness ${change(changes![2])}.` : ""}\n\nThe audit found ${d.errors} errors and ${d.warnings} warnings. ${chosen.length ? `The main priorities are ${list(chosen.slice(0, 3).map((h) => `“${h.label}”`))}.` : "It found no serious problems."} ${point}`,
    keyFindings: chosen.map((h) => ({ hintId: h.id, title: words(h.label, 12), whyItMatters: h.why, fix: h.fix, impact: impact(h), effort: effort(h) })),
    geoSummary: `AI search readiness is ${d.geo}/100. ${!blocked || blocked === "none" ? "robots.txt doesn't block any of the AI crawlers checked." : `robots.txt blocks ${blocked.replace(/ \([^)]*\)/g, "")}.`} llms.txt is ${at(digest, /^llms\.txt: ([^;]+)/m) || "missing"}. ${weak.length && weak[0].name ? `The weakest areas are ${list(weak.map((c) => `${c.name} (${c.score})`))}.` : ""}`,
    performanceSummary: vitals ? `Lab tests of ${vitals[1]} pages gave a middle performance score of ${vitals[2]}, with an LCP of ${vitals[3]} s, a CLS of ${vitals[4]} and a TBT of ${vitals[5]} ms.` : "Core Web Vitals weren't measured in this audit, so there are no speed results to report.",
    roadmap: {
      now: bucket(0, 3).map((h) => ({ action: `Fix “${h.label}” on the most important pages.`, hintId: h.id })), next: bucket(3, 3).map((h) => ({ action: `Plan a fix for “${h.label}”.`, hintId: h.id })),
      later: [{ action: "Run the audit again after the fixes and compare the results.", hintId: null }, { action: "Include these checks in each site release.", hintId: null }],
    },
    closing: "Start with the Now list. After those fixes, run another audit to see how both scores have changed.",
  };
}

/* ───────────────────────────── pictures ───────────────────────────── */

/** The sample can't recognise what's in a picture, so it gives its size and colours and says what it can't do. */
export async function described(images: string[]): Promise<string> {
  const each = await Promise.all(images.slice(0, 6).map(async (src, i) => {
    const bytes = src.startsWith("data:") ? Buffer.from(src.split(",")[1] ?? "", "base64") : null, size = bytes ? await pictureSize(bytes) : null, colours = bytes ? await coloursOf(bytes) : [];
    const start = images.length > 1 ? `Picture ${i + 1}: ` : "";
    return size ? `${start}a ${size.width} × ${size.height} ${size.width > size.height ? "wide" : size.height > size.width ? "tall" : "square"} picture. Its main colours are ${list(colours)}.` : `${start}this picture couldn't be opened.`;
  }));
  return [`1. What it shows: ${each.join(" ")}`, "2. Text: demo mode can't read the words in a picture.", "3. Charts and tables: demo mode can't read their numbers. Paste them as text to use them.", "4. This sample description only uses the picture's size and colours."].join("\n");
}
