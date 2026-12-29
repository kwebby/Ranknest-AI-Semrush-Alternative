/**
 * X Master's ideas, and the posts, threads and video scripts Composer writes. These are only words: nothing here
 * signs in to X, reads from it or posts to it.
 */
import fs from "node:fs";
import path from "node:path";
import { seeded } from "../../world";
import { at, number } from "./replies-search";
import { SITE_TOPICS, capitalise, isOutdoors, tidySubject, topicFor } from "./topics";
import { factsFrom, sentencesOf, social, thread } from "./writing";

const clean = (s: string): string => s.replace(/[—–]/g, ",").replace(/ ,/g, ",").replace(/#\w+/g, "").replace(/[ \t]+/g, " ").trim();
const firstWords = (s: string, max: number): string => s.split(/\s+/).slice(0, max).join(" ").replace(/[,;:.]+$/, "");
/** A short line for the screen. It stops at a pause when it can, and never on a word like "and". */
function shortLine(s: string, max: number): string {
  const pause = s.split(/[,;:.!?]|\s(?:because|so|but|when|which)\s/)[0].trim(), line = pause.split(/\s+/).length >= 3 && pause.split(/\s+/).length <= max ? pause : firstWords(s, max);
  return line.replace(/(?:\s+(?:a|an|the|and|or|but|so|to|of|in|on|for|with|than|that|they|it|it's|is|are|you|your|how|when|by|at|from|before|after))+$/i, "").replace(/[,;:.]+$/, "");
}
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/* ───────────────────────────── ideas ───────────────────────────── */

/** How a title ends. No two kinds share an ending, because the app finds duplicates by title and ignores the kind. */
const ENDINGS: Record<string, string[]> = {
  post: ["in one tip", "a quick reminder", "what people miss", "one thing to check", "the short version", "made simple", "worth saving", "a common mistake"],
  thread: ["step by step", "a short guide", "from the start", "as a checklist", "what to do first", "what to avoid", "your questions answered", "the full story"],
  video: ["on camera", "up close", "side by side", "in 30 seconds", "before and after", "one shot at a time", "with no talking", "a live test"],
};
const ANGLES: Record<string, string> = {
  post: "It gives people one useful thing they can check today.",
  thread: "It takes people through one job, so it's worth saving.",
  video: "It's easier to show than to explain.",
};

/**
 * The titles already suggested to each profile. They're saved in the demo's data folder, so a later run never
 * repeats one, even after a restart.
 */
const g = globalThis as { __rnSampleIdeas?: { folder: string; used: Record<string, string[]> } };
const file = (): string => path.join(process.env.SEOFY_DATA_DIR ?? "", "sample-x-ideas.json");
const MOST = 3000;
function usedTitles(): Record<string, string[]> {
  const folder = process.env.SEOFY_DATA_DIR ?? "";
  if (g.__rnSampleIdeas?.folder !== folder) {
    let saved: unknown = null;
    try { if (folder) saved = JSON.parse(fs.readFileSync(file(), "utf8")); } catch { /* None are saved yet. */ }
    const ok = saved && typeof saved === "object" && !Array.isArray(saved) ? Object.entries(saved).filter((x): x is [string, string[]] => Array.isArray(x[1]) && x[1].every((t) => typeof t === "string")) : [];
    g.__rnSampleIdeas = { folder, used: Object.assign(Object.create(null), Object.fromEntries(ok)) };
  }
  return g.__rnSampleIdeas!.used;
}
/** The app's own duplicate rule (lib/x/profiles.ts addIdeas). */
export const sameTitle = (title: string): string => title.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 180);

export function xIdeas(user: string) {
  const handle = at(user, /^ACCOUNT: @?(\S+)/m).toLowerCase() || "profile", niche = at(user, /NICHE: (.+)/).split(" — ")[0] || "your subject", count = Math.max(1, Math.min(12, number(user, /Generate (\d+) ideas/) || 6));
  const kinds = at(user, /across these kinds: ([^.\n]+)/).split(", ").filter((k) => ENDINGS[k]), signals = [...user.matchAll(/^Topic "([^"]+)" right now/gm)].map((m) => m[1]);
  const subjects = [...new Set([...signals, ...(topicFor(niche).page || isOutdoors(niche) ? ["trail running shoes", "how to waterproof a tent", "what to pack for a day hike", "camping stoves", "down vs synthetic jacket", "merino base layers", "ultralight backpack", "winter tents"] : [niche, `how to start with ${niche}`, `${niche} for beginners`, `planning ${niche}`])])];
  const all = usedTitles(), used = new Set(all[handle] ?? []), start = used.size;
  // Every title this profile could have, for one kind. Each profile has its own order.
  const choices = (kind: string) => subjects.flatMap((s, i) => { const t = topicFor(s); return t.sections.flatMap((section) => ENDINGS[kind].map((end) => ({ t, section, title: `${capitalise(t.name)}: ${lower(section.heading)}, ${end}`, at: seeded(`idea|${handle}|${kind}|${i}|${section.heading}|${end}`) }))); }).sort((a, b) => a.at - b.at);
  const ready = new Map<string, ReturnType<typeof choices>>();
  const ideas = Array.from({ length: count }, (_, i) => {
    const kind = kinds[(i + start) % Math.max(1, kinds.length)] ?? "post", list = ready.get(kind) ?? choices(kind);
    ready.set(kind, list);
    // Two ideas in a row are never about the same subject. Once every title is used, they get a number.
    const free = list.filter((c) => !used.has(sameTitle(c.title))), recent = subjects[(start + i) % subjects.length], pick = free.find((c) => c.t === topicFor(recent)) ?? free[0];
    let choice = pick ?? list[(start + i) % list.length], title = choice.title;
    for (let n = 2; used.has(sameTitle(title)); n += 1) title = `${choice.title} (${n})`;
    choice = { ...choice, title };
    used.add(sameTitle(title));
    const { t, section } = choice, next = t.sections[(t.sections.indexOf(section) + 1) % t.sections.length], says = section.text;
    const body = kind === "thread"
      ? [`${capitalise(t.name)}: ${lower(section.heading)}. Here's a short thread.`, ...says, ...next.text.slice(0, 2)].join("\n\n")
      : kind === "video" ? [`Hook: ${says[0]}`, `Show: ${lower(section.heading)}`, ...says.slice(1), "End with the finished result."].join("\n\n")
        : `${says[0]}\n\n${says[1] ?? t.short}`.slice(0, 275);
    return { kind, title, angle: ANGLES[kind], body: clean(body).replace(/\n /g, "\n") };
  });
  all[handle] = [...used].slice(-MOST);
  try { if (process.env.SEOFY_DATA_DIR) fs.writeFileSync(file(), JSON.stringify(all)); } catch { /* They still won't repeat until the app restarts. */ }
  return { ideas };
}

/* ───────────────────────────── drafts ───────────────────────────── */

/** The lines the app adds to each post it saves (lib/x/ingest.ts postToMarkdown). They're about the post, and aren't part of it. */
const ADDED = /^\s*(?:@\w{1,30} — (?:\d{4}-\d\d-\d\d|unknown date)|(?:Engagement|Media|Links): .*)\s*$/;
const CUT = ["Engagement: ", "Media: ", "Links: "];

/**
 * What each source says, without the lines the app added. The app joins the Brain's sources with "---", and cuts
 * each one to 400 characters, so one can end in the middle of an added line or a sentence.
 */
export function sourcesIn(material: string, fromBrain: boolean): string[] {
  return (fromBrain ? material.split(/\n---\n/) : [material]).map((part) => {
    const lines = part.split("\n"), cut = fromBrain && part.length >= 399;
    const end = lines[lines.length - 1].trim();
    if (cut && end && CUT.some((c) => c.startsWith(end))) lines.pop();
    let text = lines.filter((l) => !ADDED.test(l)).join("\n").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "").trim();
    if (cut && !lines.some((l) => l.startsWith("Engagement: ")) && !/[.!?…"”)]$/.test(text)) text = text.replace(/(^|[.!?…])[^.!?…]*$/, "$1").trim();
    return text;
  }).filter((t) => /\p{L}/u.test(t));
}

/** The sentences in a source, with none of its headings, tables or lists of links. */
function saidIn(text: string): string[] {
  const lines = text.split("\n").map((l) => l.replace(/^\s*>\s*/, "").trim()).filter((l) => l && !/^#{1,6} |^\||^[-=*_]{3,}$/.test(l)
    // A list item such as "Sealing over dirt." only makes sense below its heading.
    && !/^(?:[-*+•]|\d+[.)])\s+\p{L}+ing\b/iu.test(l)).map((l) => l.replace(/^(?:[-*+•]|\d+[.)])\s+/, "").replace(/[*_`]/g, ""));
  return lines.flatMap(sentencesOf).map(clean).filter((s) => s.split(/\s+/).length >= 3 && s.length <= 260 && !/^(?:in this video|read more|sign up|subscribe|cookie|these are\b|by \p{Lu})/iu.test(s)).map((s) => (/[.!?…:"”)]$/.test(s) ? s : `${s}.`));
}

const STOP = new Set("about after again all also and any are back been before being but can could did does don down each even ever every few for from get give good had has have here how into its it's just keep keeps know like look make more most much need never new not now off one only other our out over own pack put really same see should some still such take than that the their them then there these they thing things this those time tip too try two under use very want was way well were what when where which while who why will with without work would you your you're don't post thread write".split(" "));
const stem = (w: string): string => w.replace(/(?:'s|’s)$/, "").replace(/(?:ing|ed|es|s)$/, "");
const wordsIn = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}'’]{3,}/gu) ?? []).filter((w) => !STOP.has(w));
const overlap = (a: string, b: Set<string>): number => new Set(wordsIn(a).map(stem).filter((w) => b.has(w))).size;

/** Subjects we have names for, longest first. They're only used when the sources say them. */
let named: string[] | null = null;
const names = (): string[] => (named ??= [...new Set(SITE_TOPICS.flatMap((t) => [t.name, ...t.terms, ...t.keywords]).filter((n) => n.includes(" ") && n.split(" ").length <= 4 && !/^(?:how|what|is|are|do|does|can|best|which|why)\b|\bvs\b/.test(n)))].sort((a, b) => b.length - a.length));

/**
 * What the sources are mostly about, in words that are in them. It's a name when they use one, such as "sleeping
 * bags". Otherwise, it's how the source starts.
 */
function subjectIn(sources: string[]): string {
  const text = ` ${sources.join("\n").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const found = names().map((n) => ({ n, times: text.split(` ${n.toLowerCase()} `).length - 1 })).filter((x) => x.times).sort((a, b) => b.times * b.n.split(" ").length - a.times * a.n.split(" ").length || b.n.length - a.n.length)[0]?.n;
  if (found) return found;
  const start = sentencesOf(sources[0].replace(/^#.*$/gm, "").trim()).map(clean)[0] ?? sources[0];
  return shortLine(start, 8);
}

/** Joins parts while they fit. The first one is always there. */
const fit = (parts: string[], max: number): string => parts.reduce((all, p) => (all ? (`${all}\n\n${p}`.length <= max ? `${all}\n\n${p}` : all) : p.slice(0, max)), "");

/** A draft that only says what the sources say. A short source gives a shorter draft, and nothing is added to fill it. */
export function xPost(user: string, system: string) {
  const ask = at(user, /^The user asked for: (.+)$/m), [, label = "", material = ""] = /^SOURCE MATERIAL \(([^\n]*)\):\n([\s\S]*?)(?=\n(?:FRESH CONTEXT FROM THE WEB|TOPICS THIS ACCOUNT COVERS|MORE ON THE NICHE|LINK TO INCLUDE|MEASURED SHAPE CONSTRAINTS)|(?![\s\S]))/m.exec(user) ?? [];
  const link = at(user, /^LINK TO INCLUDE IN THE CALL TO ACTION: (\S+)/m), end = link ? `More here: ${link}` : "", isThread = system.includes('"parts":['), isVideo = system.includes('"hook":'), silent = /NO ONE SPEAKS/.test(system);
  const fromBrain = label === "your indexed material", sources = label === "template skeleton" ? [] : sourcesIn(material, fromBrain), wanted = new Set(wordsIn(ask).map(stem));
  // The sources that best fit what was asked for come first. Otherwise they stay in the app's order, which starts with the best match.
  const ranked = sources.map((text, i) => ({ text, i, score: overlap(text, wanted) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const main = ranked[0]?.text ?? "", about = new Set(wordsIn(main).map(stem));
  const related = ranked.slice(1).filter((s) => (wanted.size && ranked[0].score ? s.score > 0 : overlap(s.text, about) >= 2)).map((s) => s.text);
  const says = [...new Set([main, ...related].flatMap(saidIn))];
  if (!says.length) return fromTopic(ask || (label === "template skeleton" ? material : "") || at(user, /^NICHE: (.+)$/m) || "your subject", { isThread, isVideo, silent, link, posts: number(user, /Write (\d+) posts/) || 5 });

  // "your indexed material", "document" and "idea" only say where the text came from. A page's title says what it's about.
  const pageTitle = /^(?:your indexed material|document|idea|template skeleton)$/i.test(label) || /^https?:/.test(label) ? "" : label.replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, "");
  const heading = /^#\s+(.+)$/m.exec(main)?.[1]?.replace(/[*_`]/g, "").trim() ?? "", fromAsk = ask && overlap(ask, new Set(wordsIn(says.join(" ")).map(stem))) ? tidySubject(ask) : "";
  const title = capitalise(shortLine(clean(fromAsk || heading || pageTitle || subjectIn([main])), 9));
  // When the title is how the first sentence starts, the draft doesn't say it again.
  const repeats = says[0].toLowerCase().startsWith(title.toLowerCase()), asks = /[?!]$/.test(title), opener = repeats ? "A quick reminder:" : asks ? title : `${title}:`;
  if (isThread) {
    const most = Math.max(2, Math.min(15, number(user, /Write (\d+) posts/) || 5)) - 1 - (link ? 1 : 0), each = Math.max(1, Math.ceil(says.length / Math.max(1, most)));
    const posts = Array.from({ length: Math.min(most, Math.ceil(says.length / each)) }, (_, i) => fit(says.slice(i * each, (i + 1) * each), 270));
    return { title, parts: [repeats ? "A short thread:" : asks ? `${title} A short thread` : `${title}: a short thread`, ...posts, ...(end ? [end] : [])] };
  }
  if (isVideo) {
    const [hook, ...rest] = says, beats = (rest.length ? rest : [hook]).slice(0, 8);
    return {
      title, hook: silent ? shortLine(hook, 8) : hook,
      script: [...beats.map((b, i) => (silent ? `${i + 1}. ${shortLine(b, 8)}` : b)), ...(end && !silent ? [end] : [])].join("\n\n"),
      showcase: beats.slice(0, 5).map((b, i) => `${i + 1}. Show: ${lower(shortLine(b, 10))}`).join("\n"),
    };
  }
  // A short label on top, so a draft from one short post isn't just a copy of it.
  const room = 275 - (end ? end.length + 2 : 0), post = fit([opener, ...says], room);
  return { title, text: end ? `${post}\n\n${end}` : post };
}

/** When there's no source text, such as a template, the draft uses the sample guide for the subject. */
function fromTopic(subject: string, o: { isThread: boolean; isVideo: boolean; silent: boolean; link: string; posts: number }) {
  const t = topicFor(subject), f = factsFrom(t), title = firstWords(f.title, 8), end = o.link ? `More here: ${o.link}` : "Which would you check first?";
  if (o.isThread) {
    const parts = thread(f, o.posts).map(clean);
    if (o.link) parts[parts.length - 1] = end;
    return { title, parts };
  }
  if (o.isVideo) {
    const p = f.points.slice(0, 4);
    return { title, hook: clean(o.silent ? firstWords(p[0], 8) : p[0]), script: p.slice(1).concat(end).map((x, i) => clean(o.silent ? `${i + 1}. ${firstWords(x, 8)}` : x)).join("\n\n"), showcase: t.sections.slice(0, 4).map((s, i) => `${i + 1}. Show: ${s.heading.toLowerCase()}.`).join("\n") };
  }
  const post = /^# .+\n+([\s\S]+)$/.exec(social("x post", f, o.link ? 270 - o.link.length - 14 : 270))?.[1] ?? f.points[0];
  return { title, text: clean(o.link ? `${post}\n\n${end}` : post).slice(0, 280) };
}
