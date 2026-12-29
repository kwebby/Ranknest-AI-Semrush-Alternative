/**
 * What AI assistants answer to local questions ("best dentist in austin", "plumber near me" asked from a place):
 * they recommend 3–6 businesses of that kind in that town from ./local-world.ts, by name, in an order that differs a
 * little from one assistant to the next, citing directories and the businesses' own sites.
 *
 * `localAsk` returns null for every other question, and ./answers.ts answers those.
 */
import { sampleNow, seeded } from "../../world";
import { numbered, partMarkdown, plain, type Answer, type Engine, type Part, type Source } from "./answers";
import { str, type Payload } from "./envelope";
import type { Market } from "./keywords";
import {
  businesses, CATEGORIES, cityNamed, COUNTRY_CODES, isCountry, km, nameMatch, nearestCity, prominence, ratingOf, readQuery, relevance,
  type Area, type Biz, type Category, type City, type Country, type Cuisine, type Flags,
} from "./local-world";
import { header } from "./serp";

type Item = Record<string, unknown>;

export interface LocalAsk {
  prompt: string; city: City; category: Category; cuisine: Cuisine | null; area: Area | null;
  /** Where it's asked from, when the request says. */
  point: { lat: number; lng: number } | null;
  flags: Flags;
  /** A business the question names ("is Bright Smile Dental good"). */
  named: Biz | null;
}

export interface LocalAnswer extends Answer { places: Biz[]; ask: LocalAsk }

const ASKS_FOR_PLACES = /\b(best|top|recommend|recommended|recommendation|recommendations|find|where|who|which|good|great|near|nearby|local|around|closest|affordable|cheap|reliable|trusted|rated|options|list)\b/i;
const COORD = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/;
const ISO: Record<string, Country> = Object.fromEntries(Object.entries(COUNTRY_CODES).map(([c, v]) => [v.iso, c as Country]));

/** Where an AI request is asked from: web_search_city, location_coordinate or location_name. */
export function placeOfRequest(data: Payload): { city: City | null; country: Country | null; point: { lat: number; lng: number } | null } {
  const iso = str(data.web_search_country_iso_code).toUpperCase(), byIso = ISO[iso === "UK" ? "GB" : iso] ?? null;
  const name = str(data.location_name), parts = name.split(",").map((p) => p.trim()).filter(Boolean), last = parts[parts.length - 1] ?? "";
  const country: Country | null = byIso ?? (isCountry(last) ? last : null);
  const m = COORD.exec(str(data.location_coordinate)), point = m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
  const city = (str(data.web_search_city) ? cityNamed(str(data.web_search_city), country ?? undefined) ?? null : null)
    ?? (point ? nearestCity(point, 60) : null) ?? (parts.length > 1 ? cityNamed(parts[0], country ?? undefined) ?? null : null);
  return { city, country: country ?? city?.country ?? null, point };
}

/** Whether a question is local, and what it asks for. Null for every other question. */
export function localAsk(prompt: string, from: { city: City | null; country: Country | null; point: { lat: number; lng: number } | null }): LocalAsk | null {
  const text = prompt.replace(/\s+/g, " ").trim();
  if (!text || text.length > 600) return null;
  const q = readQuery(text, from.city, from.country);
  const city = q.town ?? from.city;
  if (!city) return null;
  // A business the question names, in that town.
  let named: Biz | null = null;
  if (q.leftover.length) {
    for (const cat of CATEGORIES) { named = businesses(city, cat).find((b) => nameMatch(b, q) === 2) ?? null; if (named) break; }
  }
  const category = q.category ?? named?.category ?? null;
  if (!category) return null;
  // A town in the question makes it local. Without one, it has to ask for places ("near me", "best …") from somewhere.
  if (!q.town && !named && !(q.flags.near || ASKS_FOR_PLACES.test(text))) return null;
  const point = q.area ? { lat: q.area.lat, lng: q.area.lng } : from.point && km(from.point, city) < 60 ? from.point : null;
  return { prompt: text, city, category, cuisine: q.cuisine, area: q.area, point, flags: q.flags, named };
}

/* ───────────────────────────── the answer ───────────────────────────── */

const STYLE: Record<Engine, { count: number; numbered: boolean }> = {
  chatgpt: { count: 5, numbered: true }, gemini: { count: 4, numbered: false }, ai_mode: { count: 5, numbered: true },
  ai_overview: { count: 4, numbered: false }, claude: { count: 3, numbered: false }, perplexity: { count: 6, numbered: true },
};
const PRAISE: Record<string, string[]> = {
  dentist: ["gentle cleanings", "short waits", "clear explanations of treatment", "a friendly front desk", "modern equipment", "being good with nervous patients"],
  restaurant: ["generous portions", "friendly service", "a relaxed atmosphere", "fresh ingredients", "good value", "a lively patio"],
  coffee: ["consistently good espresso", "friendly baristas", "plenty of seating", "good pastries", "a calm place to work"],
  bakery: ["fresh bread every morning", "excellent pastries", "custom cakes", "friendly staff"],
  plumber: ["showing up on time", "upfront pricing", "tidy work", "fixing problems on the first visit"],
  electrician: ["upfront quotes", "tidy work", "clear communication", "punctual electricians"],
  hvac: ["fast repairs", "honest advice", "upfront quotes", "friendly technicians"],
  lawyer: ["clear communication", "realistic advice", "responsiveness", "strong results"],
  gym: ["well kept equipment", "helpful trainers", "good classes", "a welcoming crowd"],
  "hair-salon": ["skilled colour work", "stylists who listen", "a relaxed salon", "easy booking"],
  barber: ["sharp fades", "friendly barbers", "short waits"],
  florist: ["fresh flowers", "reliable delivery", "beautiful arrangements"],
  vet: ["caring vets", "clear explanations", "gentle handling of nervous pets"],
  "auto-repair": ["honest quotes", "quick turnaround", "mechanics who explain the problem"],
};
const WHO: Record<string, string> = { dentist: "Patients", chiropractor: "Patients", restaurant: "Diners", coffee: "Regulars", bakery: "Customers", gym: "Members", lawyer: "Clients", vet: "Pet owners", "pet-groomer": "Pet owners" };
const TIPS: Record<string, string[]> = {
  dentist: ["Check which insurance plans each practice accepts before booking.", "Read recent reviews, since staff and dentists change over time.", "Ask whether they keep same-day slots for emergencies."],
  restaurant: ["Book ahead for weekend evenings.", "Check recent reviews for the dishes people order most."],
  lawyer: ["Ask about a free first consultation.", "Check how they bill: hourly, flat fee or on results."],
  plumber: ["Ask for a written quote before work starts.", "Check that they're licensed and insured."],
};
const GENERIC_TIPS = ["Read the most recent reviews, not just the overall rating.", "Call ahead to check hours and availability.", "Compare two or three options before you decide."];

const pick = <T,>(list: readonly T[], r: number): T => list[Math.floor(r * list.length) % list.length];
const singular = (c: Category) => c.name.replace(/^HVAC contractor$/, "HVAC company").toLowerCase();
const plural = (c: Category) => c.plural;
const placeName = (city: City) => (city.country === "United States" || city.country === "Canada" ? `${city.name}, ${city.regionCode}` : city.name);
const year = () => sampleNow().getUTCFullYear();
const monthName = () => sampleNow().toLocaleString("en-US", { month: "long", timeZone: "UTC" });

/** Directory pages about a category in a town: the kind of site assistants read for local questions. All made up. */
function directories(ask: LocalAsk): Source[] {
  const { city, category } = ask, c = city.name, slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const what = category.plural.replace(/^./, (x) => x.toUpperCase()), page = `${slug(category.plural)}/${slug(c)}`, out: Source[] = [];
  const add = (domain: string, site: string, title: string, text: string) => out.push({ domain, site, url: `https://www.${domain}/${page}`, title, text });
  const food = ["restaurant", "coffee", "bakery"].includes(category.id), health = ["dentist", "chiropractor"].includes(category.id), trade = ["plumber", "electrician", "hvac", "roofing", "locksmith", "cleaning"].includes(category.id);
  add("townlist.example", "Townlist", `Best ${what} in ${placeName(city)}, ${monthName()} ${year()} - Townlist`, `Ratings and photos of ${category.plural} in ${c}.`);
  if (!food) add("fairtraders.example", "Fair Traders", `${what} near ${placeName(city)} | Fair Traders`, `${what} in ${c} that answer their customers' complaints.`);
  if (health) add("carecompare.example", "Care Compare", `${what} in ${placeName(city)} | Care Compare`, `Compare ${category.plural} in ${c} by what patients say.`);
  if (category.id === "lawyer") add("askcounsel.example", "Ask Counsel", `Find a lawyer in ${placeName(city)} | Ask Counsel`, `Lawyers in ${c}, with reviews from their clients.`);
  if (trade) add("handyfolk.example", "Handyfolk", `${what} in ${placeName(city)} | Handyfolk`, `Checked reviews of local ${category.plural}.`);
  if (food) add("platefinder.example", "Platefinder", `Where to eat in ${c}: ${category.plural} - Platefinder`, `What visitors say about ${category.plural} in ${c}.`);
  return out;
}

/** A business's own site, or its page on the town's main directory when it has none. */
function sourceOf(b: Biz, dirs: Source[]): Source {
  if (b.url && b.domain) return { url: b.url, domain: b.domain, site: b.name, title: `${b.name} | ${b.primary} in ${b.city.name}`, text: b.description };
  const d = dirs[0], slug = `${b.name}-${b.city.name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const url = `https://www.${d.domain}/business/${slug}`;
  return { url, domain: d.domain, site: d.site, title: `${b.name} - ${b.city.name} - ${d.site}`, text: b.description };
}

/** The businesses an assistant recommends, best first. Each engine weighs them a little differently. */
export function recommended(ask: LocalAsk, engine: Engine): Biz[] {
  const key = ask.prompt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const q = { ...readQuery(ask.prompt, ask.city, ask.city.country), category: ask.category, cuisine: ask.cuisine };
  const pool = businesses(ask.city, ask.category).filter((b) => relevance(b, q) > 0.3);
  const score = (b: Biz) => {
    const near = ask.point ? 1 / (1 + (km(ask.point, b) / 4) ** 2) : 1, noise = Math.exp(0.45 * (seeded(`ai-pick|${engine}|${b.cid}|${key}`) - 0.5));
    return relevance(b, q) * prominence(b, true) * b.ai * (1 + 0.35 * b.seo) * near * noise;
  };
  const ranked = pool.map((b) => ({ b, s: score(b) })).sort((x, y) => y.s - x.s).map((x) => x.b);
  const count = Math.max(3, Math.min(6, STYLE[engine].count + Math.floor(seeded(`ai-count|${engine}|${key}`) * 3) - 1));
  const list = ranked.slice(0, count);
  if (ask.named) return [ask.named, ...list.filter((b) => b.cid !== ask.named!.cid)].slice(0, Math.max(3, count - 1));
  return list;
}

function blurb(b: Biz, engine: Engine): string {
  const r = ratingOf(b), s = (n: string) => seeded(`ai-blurb|${engine}|${b.cid}|${n}`);
  const praise = PRAISE[b.category.id] ?? ["friendly staff", "fair prices", "reliable service"], first = pick(praise, s("p1"));
  let second = pick(praise, s("p2"));
  if (second === first) second = praise[(praise.indexOf(first) + 1) % praise.length];
  const services = b.services.slice(0, 3), place = b.area.name.replace(/ CBD$/, "");
  const lines = [
    r.votes ? `Rated ${r.value} stars from ${r.votes.toLocaleString("en-US")} Google reviews.` : "",
    `${WHO[b.category.id] ?? "Customers"} mention ${first} and ${second}.`,
    services.length ? `${b.cuisine && b.category.id === "restaurant" ? `${b.cuisine.name.replace(/ restaurant$/, "")} food in ${place}` : `In ${place}`}, offering ${services.join(", ").replace(/, ([^,]*)$/, " and $1")}.` : `In ${place}.`,
    b.hours.allDay ? "Open 24 hours." : b.emergency ? "Takes same-day emergency calls." : "",
  ];
  return lines.filter(Boolean).join(" ");
}

const answers = new Map<string, LocalAnswer>();

/** The answer an assistant gives to a local question. The same question always gets the same answer on a day. */
export function localAnswer(ask: LocalAsk, engine: Engine): LocalAnswer {
  const day = Math.floor(sampleNow().getTime() / 86_400_000), key = `${day}|${engine}|${ask.city.id}|${ask.prompt.toLowerCase()}|${ask.point ? `${ask.point.lat.toFixed(3)},${ask.point.lng.toFixed(3)}` : ""}`;
  const known = answers.get(key);
  if (known) return known;
  const places = recommended(ask, engine), dirs = directories(ask), style = STYLE[engine];
  const own = places.map((b) => sourceOf(b, dirs));
  // Directories first, then each place's own page, with no page twice.
  const sources: Source[] = [];
  for (const s of [...dirs.slice(0, engine === "perplexity" ? 3 : 2), ...own]) if (!sources.some((x) => x.url === s.url)) sources.push(s);
  const citeOf = (i: number) => sources.findIndex((s) => s.url === own[i].url);
  const where = ask.area ? `${ask.area.name.replace(/ CBD$/, "")}, ${ask.city.name}` : placeName(ask.city), what = ask.cuisine && ask.category.id === "restaurant" ? `${ask.cuisine.name.replace(/ restaurant$/, "")} restaurants` : plural(ask.category);
  const intro = ask.named
    ? `${ask.named.name} is ${/^[aeiou]/i.test(ask.named.primary) ? "an" : "a"} ${ask.named.primary.replace(/^[A-Z](?=[a-z])/, (m) => m.toLowerCase())} in ${ask.named.area.name.replace(/ CBD$/, "")}, ${ask.named.city.name}. Here's how it compares with others nearby:`
    : pick([
      `Here are some well-reviewed ${what} in ${where}, based on recent reviews and what each is known for:`,
      `Several ${what} in ${where} stand out for their reviews and service:`,
      `If you're looking for ${what} in ${where}, these are consistently well reviewed:`,
    ], seeded(`ai-intro|${engine}|${key}`));
  const parts: Part[] = [{ heading: "", text: intro, bullets: [], cites: [0] }];
  // Numbered headings on some engines, a bold name starting the paragraph on others.
  places.forEach((b, i) => parts.push(style.numbered
    ? { heading: `${i + 1}. ${b.name}`, text: blurb(b, engine), bullets: [], cites: [Math.max(0, citeOf(i))] }
    : { heading: "", text: `**${b.name}** (${b.area.name.replace(/ CBD$/, "")}): ${blurb(b, engine)}`, bullets: [], cites: [Math.max(0, citeOf(i))] }));
  const tips = TIPS[ask.category.id] ?? GENERIC_TIPS;
  if (engine !== "claude") parts.push({ heading: "Tips for choosing", text: "", bullets: tips.slice(0, 2 + Math.floor(seeded(`ai-tips|${engine}|${key}`) * 2)), cites: [Math.min(1, sources.length - 1)] });
  const fanOut = [`best ${what} in ${ask.city.name}`, `${singular(ask.category)} ${ask.city.name.toLowerCase()} reviews`, `top rated ${what} ${ask.city.name.toLowerCase()}`, ...(ask.area ? [`${singular(ask.category)} near ${ask.area.name.toLowerCase()}`] : []), `${singular(ask.category)} ${ask.city.name.toLowerCase()} open now`]
    .slice(0, 3 + Math.floor(seeded(`ai-fan|${engine}|${key}`) * 2));
  const answer: LocalAnswer = {
    question: ask.prompt, parts, sources, read: [...sources, ...dirs.slice(engine === "perplexity" ? 3 : 2)], brands: places.map((b) => ({ title: b.name, category: b.primary })), fanOut,
    cited: false, named: false, table: null, places, ask,
  };
  if (answers.size > 2000) answers.clear();
  answers.set(key, answer);
  return answer;
}

/** The local question an AI request asks, if it is one. */
export function localQuestion(prompt: string, data: Payload): LocalAsk | null {
  return localAsk(prompt, placeOfRequest(data));
}

/* ───────────────────────────── ChatGPT's places block ───────────────────────────── */

/** ChatGPT shows the places it names in a block of its own (`chat_gpt_local_businesses`), as in DataForSEO's docs. */
export function chatGptPlaces(a: LocalAnswer): Item {
  const link = (u: string) => `${u}${u.includes("?") ? "&" : "?"}utm_source=chatgpt.com`;
  const rows = a.places.map((b) => {
    const r = ratingOf(b), open = seeded(`gpt-open|${b.cid}|${Math.floor(sampleNow().getTime() / 3_600_000)}`) < 0.6 ? "Open" : "Closed";
    const head = b.url ? `**[${b.name}](${link(b.url)})**` : `**${b.name}**`;
    return {
      markdown: `${head}  \n**${open} · ${b.primary} · ${b.price === "inexpensive" ? "$" : b.price === "expensive" ? "$$$" : "$$"} · ${r.value} (${r.votes} reviews)**  \n_${b.address}_  \n${blurb(b, "chatgpt").split(". ").slice(1, 2).join("")}`,
      item: { type: "chat_gpt_local_businesses_element", title: b.name, description: b.description, address: b.address, phone: b.phone.replace(/[\s-]/g, ""), reviews_count: r.votes, url: b.url ? link(b.url) : null, domain: b.url ? new URL(b.url).hostname : null, rating: { rating_type: "Max5", value: r.value, votes_count: r.votes, rating_max: 5 } },
    };
  });
  return { type: "chat_gpt_local_businesses", rank_group: 1, rank_absolute: 2, markdown: rows.map((x) => x.markdown).join("\n\n"), items: rows.map((x) => x.item) };
}

/* ───────────────────────────── Google AI Mode ───────────────────────────── */

/** Google AI Mode's answer to a local question, in the shape ./serp.ts gives every other answer. */
export function localAiMode(keyword: string, data: Payload, market: Market): Item | null {
  const ask = localQuestion(keyword, data);
  if (!ask) return null;
  const a = localAnswer(ask, "ai_mode"), mark = numbered(a);
  const ref = (i: number): Item => ({ type: "ai_overview_reference", source: a.sources[i].site, domain: a.sources[i].domain, url: a.sources[i].url, title: a.sources[i].title, text: a.sources[i].text });
  const items: Item[] = a.parts.map((p) => ({ type: "ai_overview_element", title: p.heading || null, text: plain(partMarkdown({ ...p, heading: "" })), markdown: partMarkdown({ ...p, heading: "" }, mark), references: p.cites.map(ref), links: null, images: null }));
  const rows = a.places.map((b) => { const r = ratingOf(b); return [b.name, `${r.value} (${r.votes})`, b.area.name.replace(/ CBD$/, "")]; }), head = ["Name", "Rating", "Neighborhood"];
  items.splice(Math.min(items.length, a.places.length + 1), 0, {
    type: "ai_overview_table_element", markdown: [head, head.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n"),
    table: { table_element: "table_element", table_header: head, table_content: rows }, references: [ref(0)],
  });
  const overview: Item = { type: "ai_overview", rank_group: 1, rank_absolute: 1, position: "left", markdown: a.parts.map((p) => partMarkdown(p, mark)).join("\n\n"), items, references: a.sources.map((_, i) => ref(i)) };
  return {
    ...header(keyword, { ...market, location: ask.city.country }, "google", "ai_mode"), check_url: `https://www.google.com/search?q=${encodeURIComponent(keyword)}&udm=50`,
    refinement_chips: { type: "refinement_chips", items: a.fanOut.slice(0, 4).map((q) => ({ type: "refinement_chips_element", title: q.replace(/^./, (c) => c.toUpperCase()), url: `https://www.google.com/search?q=${encodeURIComponent(q)}&udm=50`, domain: "www.google.com", options: null })) },
    item_types: ["ai_overview"], items_count: 1, items: [overview],
  };
}

/** The engine an LLM Responses or LLM Scraper provider answers as. */
export const engineOf = (provider: string): Engine => (({ chat_gpt: "chatgpt", gemini: "gemini", claude: "claude", perplexity: "perplexity" }) as Record<string, Engine>)[provider] ?? "chatgpt";
