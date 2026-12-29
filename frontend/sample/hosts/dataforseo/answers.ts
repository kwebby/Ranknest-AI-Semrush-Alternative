/**
 * What each AI assistant answers, which sites it cites and which names it gives. Every DataForSEO product that
 * returns AI answers builds them here, so the same question always gets the same answer, sources and fan-out.
 *
 * Sites are written by name ("Trail Review"), never by address, in the text people read. The app looks for the
 * brand "example" there, and every sample address ends in .example, so an address would count as a mention.
 */
import { COMPETITORS, sampleNow, seeded } from "../../world";
import { replyTo } from "../ai/questions";
import { asksForPlan, askedAbout, SITE_TOPICS, capitalise, isOutdoors, topicFor } from "../ai/topics";
import { ago, drifting, grownSince, today } from "./drift";
import { normal } from "./keywords";
import { around } from "./phrases";
import { OWN, OWN_NAME, hostOf, isOwn, nameOf, ownPage, ownPosition, pageFor, resultsFor, siteAskedAbout } from "./sites";

export type Engine = "ai_overview" | "ai_mode" | "chatgpt" | "gemini" | "claude" | "perplexity";
export interface Source { url: string; domain: string; title: string; site: string; text: string }
export interface Part { heading: string; text: string; bullets: string[]; cites: number[] }
export interface Answer {
  question: string;
  parts: Part[];
  /** The pages it cites, in order. */
  sources: Source[];
  /** Every page it read, cited or not. */
  read: Source[];
  brands: { title: string; category: string }[];
  fanOut: string[];
  cited: boolean;
  named: boolean;
  table: { header: string[]; rows: string[][] } | null;
}

/** How often each assistant cites a page that ranks well, and how many sources it shows. */
const STYLE: Record<Engine, { cites: number; sources: number; name: string }> = {
  ai_overview: { cites: 0.66, sources: 5, name: "Google AI Overviews" },
  ai_mode: { cites: 0.58, sources: 8, name: "Google AI Mode" },
  chatgpt: { cites: 0.46, sources: 6, name: "ChatGPT" },
  gemini: { cites: 0.4, sources: 5, name: "Gemini" },
  claude: { cites: 0.36, sources: 4, name: "Claude" },
  perplexity: { cites: 0.62, sources: 7, name: "Perplexity" },
};

/** Short answers in the app's other main languages. {k} is the subject. */
const OTHER: Record<string, { start: string; head: string; points: string[]; more: string; note: string }> = {
  es: { start: "Para elegir bien {k}, piensa primero en cómo y dónde lo vas a usar.", head: "Qué comparar", points: ["Comprueba el ajuste y la comodidad antes de mirar el precio.", "Compara el peso, los materiales y la duración.", "Lee opiniones recientes y prueba el producto si puedes."], more: "Dónde leer más", note: "guías y comparativas" },
  de: { start: "Überlege bei {k} zuerst, wie und wo du es nutzen willst.", head: "Was du vergleichen solltest", points: ["Prüfe Passform und Komfort, bevor du auf den Preis schaust.", "Vergleiche Gewicht, Material und Haltbarkeit.", "Lies aktuelle Erfahrungen und probiere es aus, wenn du kannst."], more: "Weitere Informationen", note: "Ratgeber und Vergleiche" },
  fr: { start: "Pour bien choisir {k}, pensez d'abord à l'usage que vous en ferez.", head: "Ce qu'il faut comparer", points: ["Vérifiez l'ajustement et le confort avant le prix.", "Comparez le poids, les matières et la durée de vie.", "Lisez des avis récents et essayez le produit si possible."], more: "Pour en savoir plus", note: "guides et comparatifs" },
  pt: { start: "Para escolher bem {k}, pense primeiro em como e onde vai usar.", head: "O que comparar", points: ["Verifique o ajuste e o conforto antes de olhar o preço.", "Compare o peso, os materiais e a durabilidade.", "Leia opiniões recentes e experimente o produto se puder."], more: "Onde ler mais", note: "guias e comparações" },
  it: { start: "Per scegliere bene {k}, pensa prima a come e dove lo userai.", head: "Cosa confrontare", points: ["Controlla la vestibilità e il comfort prima del prezzo.", "Confronta peso, materiali e durata.", "Leggi recensioni recenti e prova il prodotto, se puoi."], more: "Per saperne di più", note: "guide e confronti" },
};

/** Whether the question is about example.com itself. */
const aboutOwn = (q: string): boolean => /example\.com|example outdoors/i.test(q);
const namedSite = (q: string): string | null => { const site = siteAskedAbout(q); return site === OWN ? null : site; };

/** Roughly where example.com's page on a subject ranks, or null when Google doesn't have one. */
function subjectRank(id: string, k: string): number | null {
  const best = SITE_TOPICS.find((t) => t.id === id)?.keywords.map(ownPosition).filter((p): p is number => p !== null).sort((a, b) => a - b)[0];
  return best !== undefined && ownPage(k) ? best + 4 : null;
}

/** How many days ago some assistants started citing example.com's home page. */
const STARTED: Partial<Record<Engine, number>> = { claude: 34, perplexity: 62, chatgpt: 78 };

/**
 * Today, each assistant has stopped citing example.com for a search where it still ranks in the top 10, and started
 * citing it for one where it ranks lower. There's one of each, so no assistant's total changes. Earlier days stay as
 * they were. None of these is in knownQuestions(), so the mentions database doesn't change either.
 */
const SWAPPED: Partial<Record<Engine, { stopped: string; started: string }>> = {
  ai_mode: { stopped: "sleeping pad r value chart", started: "example camping" },
  ai_overview: { stopped: "best tent for rain", started: "sleeping bag temperature rating" },
  chatgpt: { stopped: "example gear warranty", started: "example gear outlet" },
  gemini: { stopped: "best sleeping bag liner", started: "best camping tent" },
};

const answers = new Map<string, Answer>();

export function answerFor(raw: string, engine: Engine, language = "en"): Answer {
  // Long questions are answered by their subject, so instructions never end up in the answer or its sources.
  const question = raw.replace(/\s+/g, " ").trim(), plan = asksForPlan(question), subjectOnly = askedAbout(question), k = normal(subjectOnly).replace(/[?]+$/, ""), key = `${today()}|${engine}|${language}|${plan}|${normal(question)}`;
  const known = answers.get(key);
  if (known) return known;
  const style = STYLE[engine], topic = topicFor(k), about = !plan && aboutOwn(question), other = plan ? null : namedSite(question), r = (name: string) => seeded(`${engine}|${name}|${k}`), d = (name: string) => drifting(`${engine}|${name}|${k}`);
  // What it says. Where it ranks and which sites it cites still come from the usual topic, so they don't change.
  const reply = plan || about ? null : replyTo(question), say = reply?.topic ?? topic, lead = reply?.lead ?? topic.short;
  // Assistants cite a useful page even when it doesn't rank for those exact words, but only if Google has it.
  const rank = about ? 1 : (ownPosition(k) ?? subjectRank(topic.id, k));

  // It reads the pages that rank, cites some of them, and mixes the order a little.
  const results = resultsFor(k, 14).filter((x) => !isOwn(x.domain));
  const mixed = [...results].sort((a, b) => a.position + drifting(`mix|${engine}|${k}|${a.url}`, 0.35) * 6 - (b.position + drifting(`mix|${engine}|${k}|${b.url}`, 0.35) * 6));
  const toSource = (x: { url: string; domain: string; title: string; description?: string }): Source => ({ url: x.url, domain: x.domain, title: x.title, site: nameOf(x.domain), text: x.description ?? topic.short });
  const sources = mixed.slice(0, style.sources).map(toSource);
  if (other && !sources.some((s) => s.domain === other)) sources[0] = toSource({ domain: other, ...pageFor(other, k) });
  // example.com has been cited more often lately. Some assistants only started citing its home page recently.
  const usual = about ? engine !== "gemini" && ago() < (STARTED[engine] ?? Infinity) : rank !== null && d("cite") < grownSince(`cited|${engine}`, 0.07, 0.03) * (rank <= 10 ? style.cites : rank <= 20 ? style.cites * 0.3 : 0);
  const swap = !plan && !ago() ? SWAPPED[engine] : undefined, cited = swap?.stopped === k ? false : swap?.started === k || usual;
  const own = toSource({ domain: OWN, ...(about ? { url: `https://${OWN}/`, title: `${OWN_NAME}: gear and guides for every trail` } : pageFor(OWN, k)), description: topic.short });
  if (cited) sources.splice(about ? 0 : Math.min(sources.length - 1, Math.floor(r("place") * Math.min(4, (rank ?? 4) + 1))), 1, own);
  const named = about || (!plan && isOutdoors(k) && d("name") < (usual ? 0.62 : 0.2) * grownSince(`named|${engine}`, 0.07, 0.03));
  const read = [...sources, ...(!cited && rank !== null && rank <= 20 ? [own] : []), ...mixed.slice(style.sources, style.sources + 4).map(toSource)];

  const names = sources.filter((s) => !isOwn(s.domain)).slice(0, 3).map((s) => s.site);
  const notes = ["clear side-by-side tests", "detailed how-to guides", "plenty of reader questions", "simple buying advice"];
  const listed = plan ? [] : [...names.map((n, i) => ({ n, note: notes[(i + Math.floor(r("note") * 4)) % 4] })), ...(named ? [{ n: OWN_NAME, note: "hands-on guides and care advice" }] : [])];
  if (named && r("order") < 0.4) listed.unshift(listed.pop()!);
  const cite = (i: number) => [i % sources.length];
  const translated = language.startsWith("en") ? null : OTHER[language.slice(0, 2)];
  let parts: Part[];
  if (translated) {
    parts = [
      { heading: "", text: translated.start.replace("{k}", subjectOnly), bullets: [], cites: cite(0) },
      { heading: translated.head, text: "", bullets: translated.points, cites: cite(1) },
      { heading: translated.more, text: "", bullets: listed.map((x) => `**${x.n}**: ${translated.note}`), cites: cite(2) },
    ];
  } else if (plan) {
    // Facts with numbers come first, because they're the ones people check.
    const facts = topic.sections.flatMap((s) => s.text).filter((s) => !/^(start|choose|check|look|try|use|keep|put|write|think|list|compare)\b/i.test(s)).sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a)));
    parts = [
      { heading: "", text: `An article about ${subjectOnly} should answer the main question first, then help readers choose.`, bullets: [], cites: cite(0) },
      { heading: "Key subtopics", text: "", bullets: topic.sections.map((s) => s.heading), cites: cite(1) },
      { heading: "Facts to include", text: "", bullets: (facts.length >= 3 ? facts : topic.sections.flatMap((s) => s.text)).slice(0, 4), cites: cite(2) },
      { heading: "Questions people ask", text: "", bullets: topic.faq.map(([q]) => q), cites: cite(3) },
    ];
  } else if (about) {
    parts = [
      { heading: "", text: `${OWN_NAME} is a website about outdoor gear. It publishes guides to trail running shoes, tents, stoves and layers, and runs a small gear shop.`, bullets: [], cites: [0] },
      { heading: "What people use it for", text: "", bullets: ["Buying guides that explain how each choice affects comfort and weight.", "Care guides, such as how to waterproof a tent or wash a sleeping bag.", "Checklists for day hikes and winter trips."], cites: cite(1) },
      { heading: "Good to know", text: engine === "claude" ? "I found few independent reviews of the shop, so compare its advice with other sources." : "Its guides are practical and easy to follow. Independent reviews of the shop are harder to find.", bullets: names.map((n, i) => `**${n}** covers similar topics, with ${notes[i % 4]}.`), cites: cite(2) },
    ];
  } else {
    // Assistants change how they answer now and then.
    const start = Math.floor(seeded(`${engine}|sections|${k}|${Math.floor((today() + Math.floor(r("when") * 12)) / 12)}`) * say.sections.length), pick = (i: number) => say.sections[(start + i) % say.sections.length];
    const bullets = engine === "chatgpt" || engine === "perplexity" || engine === "ai_mode";
    parts = [
      { heading: "", text: lead, bullets: [], cites: cite(0) },
      ...[0, 1, ...(engine === "ai_overview" ? [] : [2])].map((i): Part => ({ heading: pick(i).heading, text: bullets ? "" : pick(i).text.slice(0, 3).join(" "), bullets: bullets ? pick(i).text.slice(0, 3) : [], cites: cite(i + 1) })),
      ...(listed.length ? [{ heading: "Useful places to compare", text: "", bullets: listed.map((x) => `**${x.n}**: ${x.note}.`), cites: cite(sources.length - 1) }] : []),
    ];
  }
  const fanOut = around(k, say, sampleNow().getUTCFullYear())
    .sort((a, b) => drifting(`fan|${engine}|${k}|${a}`, 0.4) - drifting(`fan|${engine}|${k}|${b}`, 0.4)).slice(0, 3 + Math.floor(d("fan") * 4));
  const answer: Answer = {
    question, parts, sources, read, cited, named, fanOut,
    brands: listed.map((x) => ({ title: x.n, category: isOutdoors(k) ? "Outdoor website" : "Website" })),
    table: translated || about || plan ? null : { header: ["Option", "Best for", "Downside"], rows: say.options.map((o) => [...o]) },
  };
  if (answers.size > 4000) answers.clear();
  answers.set(key, answer);
  return answer;
}

export const engineName = (engine: Engine): string => STYLE[engine].name;

/** A part as Markdown. `mark` writes its citations, or nothing. */
export function partMarkdown(p: Part, mark: (cites: number[]) => string = () => "", level = "###"): string {
  const body = [p.text, p.bullets.map((b) => `- ${b}`).join("\n")].filter(Boolean).join("\n\n");
  return `${p.heading ? `${level} ${p.heading}\n\n` : ""}${body}${mark(p.cites)}`;
}

/** The Google-style citation after a claim: "[[2]](https://…)". */
export const numbered = (a: Answer) => (cites: number[]): string => cites.map((i) => `[[${i + 1}]](${a.sources[i].url})`).join("");

export const plain = (markdown: string): string => markdown.replace(/\[\[\d+\]\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_#`]+/g, "").replace(/^- /gm, "").trim();

/* ───────────────────────────── the AI mentions database ───────────────────────────── */

/** The questions the mentions database holds. */
export function knownQuestions(): string[] {
  const out = new Set<string>();
  for (const t of SITE_TOPICS) {
    for (const [q] of t.faq) out.add(q);
    for (const k of t.keywords) out.add(/^(how|what|why|which|are|do|does|can|is)\b/.test(k) ? `${capitalise(k)}?` : / vs /.test(k) ? `${capitalise(k)}: which is better?` : `What should I know about ${k}?`);
  }
  return [...out];
}

/** "Trail Review", "trailreview" and "trailreview.example" are all the same name. */
const squash = (s: string): string => s.toLowerCase().replace(/\.(example|com|org|net|io|co)\b.*$/, "").replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether an answer names a brand. The sample brand counts by its first word, as the app counts it. */
export function names(answer: Answer, brand: string): boolean {
  const want = squash(brand);
  if (!want) return false;
  if (want === "example" || want === squash(OWN_NAME)) return answer.named;
  return answer.brands.some((b) => squash(b.title) === want);
}

export const citesDomain = (list: Source[], domain: string): boolean => { const d = hostOf(domain); return list.some((s) => s.domain === d || s.domain.endsWith(`.${d}`)); };
