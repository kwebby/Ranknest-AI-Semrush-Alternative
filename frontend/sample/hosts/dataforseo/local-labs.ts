/**
 * What DataForSEO Labs knows about the made-up local businesses' websites: the local searches each ranks for
 * ("dentist austin", "emergency dentist near me", "teeth whitening austin", its own name), with volumes, difficulty
 * and positions. Two businesses of the same kind rank for different searches, so a keyword gap between them finds
 * real-looking gaps. ./labs.ts uses these only when a request is about a local business's site or a local search.
 */
import { seeded } from "../../world";
import { today, wave } from "./drift";
import { marketSize, roundVolume, type Intent, type Market } from "./keywords";
import { businesses, byDomain, CATEGORIES, km, nameMatch, ratingOf, readQuery, type Biz, type Category, type City } from "./local-world";
import { clickShare, hostOf, type Ranked } from "./sites";

/** About how many people search "<kind> <city>" in a mid-sized city each month, and "<kind> near me" across the US. */
const VOLUME: Record<string, [city: number, near: number, cpc: number]> = {
  dentist: [2400, 823_000, 6.5], plumber: [1900, 550_000, 14], electrician: [1300, 450_000, 9], hvac: [880, 165_000, 18], locksmith: [1000, 301_000, 11], roofing: [1000, 201_000, 16],
  cleaning: [880, 246_000, 6], coffee: [1900, 1_500_000, 1.2], bakery: [1300, 673_000, 1], restaurant: [8100, 4_090_000, 1.1], "hair-salon": [1600, 1_220_000, 2.1], barber: [1300, 1_000_000, 1.4],
  "nail-salon": [1600, 1_830_000, 1.6], gym: [2400, 1_220_000, 2.8], florist: [1600, 450_000, 2.2], lawyer: [1000, 301_000, 38], "real-estate": [1600, 201_000, 3.4], "auto-repair": [1300, 673_000, 4.2],
  "car-wash": [880, 1_500_000, 1.3], vet: [1600, 1_000_000, 4.4], "pet-groomer": [1000, 673_000, 2], chiropractor: [1300, 368_000, 5.6],
};
/** How a city's searches compare with Austin's. */
const SIZE: Record<string, number> = { austin: 1, london: 2.6, sydney: 1.6, toronto: 1.8, denver: 1, manchester: 0.7, melbourne: 1.5, vancouver: 1, "new-york": 3.2, chicago: 2.2, "los-angeles": 2.8, houston: 1.8, dallas: 1.5, "san-antonio": 1.1, seattle: 1.2, boston: 1.1, miami: 1, atlanta: 1.1, portland: 0.9, "san-diego": 1, phoenix: 1.3, nashville: 0.9 };
const sizeOf = (c: City) => SIZE[c.id] ?? (c.suburb ? 0.12 : c.madeUp ? 0.15 : 0.7);

/** The word people search a kind of business by: "dentist", "plumber", "solicitor" in the UK. */
function termOf(c: Category, city: City | null): { one: string; many: string } {
  const uk = city?.country === "United Kingdom" || city?.country === "Australia";
  const special: Record<string, [string, string]> = { lawyer: uk ? ["solicitor", "solicitors"] : ["lawyer", "lawyers"], "real-estate": uk ? ["estate agent", "estate agents"] : ["realtor", "realtors"], hvac: ["hvac", "hvac companies"], coffee: ["coffee shop", "coffee shops"], cleaning: ["house cleaning", "house cleaners"], "auto-repair": uk ? ["garage", "garages"] : ["auto repair", "auto repair shops"], roofing: ["roofer", "roofers"], "car-wash": ["car wash", "car washes"], "pet-groomer": ["dog groomer", "dog groomers"], "hair-salon": ["hair salon", "hair salons"], "nail-salon": ["nail salon", "nail salons"], barber: ["barber", "barbers"], restaurant: ["restaurant", "restaurants"] };
  const [one, many] = special[c.id] ?? [c.terms[0], c.plural];
  return { one, many };
}

export interface LocalFacts { volume: number; cpc: number; competition: number; level: "LOW" | "MEDIUM" | "HIGH"; difficulty: number; intent: Intent; features: string[] }

const plainName = (b: Biz) => b.name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * The facts about a local search: always the same for the same search in the same town. `near` is the town it's
 * read in when it names none ("hyde park dentist"), and `known` a business whose own name it may be. Null for any
 * other search.
 */
export function localFacts(raw: string, market: Market, near: City | null = null, known?: Biz): LocalFacts | null {
  const k = raw.toLowerCase().replace(/\s+/g, " ").trim(), q = readQuery(k, near, near?.country ?? null);
  // A business's own name: about as many searches as it has reviews.
  const home = q.town ?? near;
  const brand = known && k.startsWith(plainName(known)) ? known : q.leftover.length && home ? CATEGORIES.flatMap((c) => businesses(home, c)).find((b) => nameMatch(b, q) === 2) : undefined;
  const cat = brand?.category ?? q.category;
  if (!cat || (q.leftover.length && !brand)) return null;
  const [cityVolume, nearVolume, cpcBase] = VOLUME[cat.id] ?? [800, 200_000, 3];
  const r = (n: string) => seeded(`local-kw|${n}|${k}`), country = marketSize(market.location), town = q.town;
  let volume: number, kind: "brand" | "city" | "near" | "plain";
  if (brand) { volume = Math.max(10, ratingOf(brand).votes * (0.3 + r("brand") * 0.6) * (/\breviews?\b/.test(k) ? 0.2 : 1)); kind = "brand"; }
  else {
    kind = town ? "city" : q.flags.near ? "near" : "plain";
    volume = town ? cityVolume * sizeOf(town) : q.flags.near ? nearVolume * country : nearVolume * 0.45 * country;
    if (q.cuisine && cat.id === "restaurant") volume *= 0.3;
    if (q.cuisine && cat.id === "lawyer") volume *= 0.45;
    // "emergency dentist" is a service and an extra word at once: it's counted once.
    if (q.service && !(q.flags.emergency && /emergency/.test(q.service))) volume *= 0.08 + 0.2 * seeded(`service-volume|${q.service}`);
    if (q.flags.best) volume *= 0.35;
    if (q.flags.emergency) volume *= 0.09;
    if (q.flags.cheap) volume *= 0.05;
    if (q.flags.kids) volume *= 0.07;
    if (q.flags.allDay) volume *= 0.06;
    if (q.area) volume *= 0.03;
    if (town && q.tokens.includes(town.regionCode.toLowerCase())) volume *= 0.28;
    if (/\b(open|saturday|sunday|weekend|now)\b/.test(k)) volume *= 0.04;
    if (/\b(cost|price|prices|reviews)\b/.test(k)) volume *= 0.12;
    volume *= 0.75 + r("volume") * 0.5;
  }
  volume = roundVolume(Math.max(10, volume * (1 + 0.06 * wave(`local-volume|${k}`, today(), 30))));
  const cpc = Math.round(cpcBase * (kind === "brand" ? 0.3 : kind === "near" ? 1.2 : 1) * (0.7 + r("cpc") * 0.6) * 100) / 100;
  const competition = Math.round(Math.min(1, (kind === "brand" ? 0.15 : cpcBase > 5 ? 0.7 : 0.4) + r("competition") * 0.3) * 100) / 100;
  const difficulty = kind === "brand" ? Math.round(r("kd") * 6) : Math.max(4, Math.min(80, Math.round((kind === "near" ? 38 : 6) + Math.log10(volume + 10) * 7 + r("kd") * 14 - (q.area ? 6 : 0))));
  const intent: Intent = kind === "brand" ? "navigational" : q.flags.near || q.flags.emergency || q.flags.allDay ? "transactional" : "commercial";
  const features = kind === "brand" ? ["organic", "knowledge_graph", "local_pack", "related_searches"] : ["local_pack", "organic", "people_also_ask", ...(kind === "near" ? ["map"] : []), "related_searches"];
  return { volume, cpc, competition, level: competition < 0.34 ? "LOW" : competition < 0.67 ? "MEDIUM" : "HIGH", difficulty, intent, features };
}

/* ───────────────────────────── what each business ranks for ───────────────────────────── */

interface Want { keyword: string; page: string; title: string; chance: number; best: number; spread: number }
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

/** The local searches a business could rank for, how likely it is to and how high. */
function universe(b: Biz): Want[] {
  const c = b.city.name.toLowerCase(), r = b.city.regionCode.toLowerCase(), { one, many } = termOf(b.category, b.city), s = b.seo;
  const home = { page: "/", title: `${b.name} | ${b.primary} in ${b.city.name}${b.city.country === "United States" ? `, ${b.city.regionCode}` : ""}` };
  const out: Want[] = [];
  const add = (keyword: string, at: { page: string; title: string }, chance: number, best: number, spread: number) => { if (!out.some((w) => w.keyword === keyword)) out.push({ keyword, ...at, chance, best, spread }); };
  const name = plainName(b);
  add(name, home, 1, 1, 0);
  add(`${name} reviews`, { page: "/reviews", title: `Reviews | ${b.name}` }, 0.9, 1, 2);
  add(`${name} ${c}`, home, 0.95, 1, 1);
  const kinds = b.cuisine && b.category.id === "restaurant" ? [b.cuisine.name.toLowerCase().replace(/ restaurant$/, "")] : [];
  for (const [kw, chance, best] of [
    [`${one} ${c}`, 0.35 + 0.6 * s, 2], [`${one} ${c} ${r}`, 0.3 + 0.6 * s, 2], [`best ${one} in ${c}`, 0.25 + 0.6 * s, 3], [`${many} in ${c}`, 0.25 + 0.55 * s, 3], [`${many} ${c}`, 0.3 + 0.55 * s, 3],
    [`top rated ${one} ${c}`, 0.2 + 0.5 * s, 4], [`affordable ${one} ${c}`, 0.15 + 0.4 * s, 4], [`${one} near me`, 0.25 + 0.55 * s, 6], [`${many} near me`, 0.2 + 0.5 * s, 7], [`best ${one} near me`, 0.15 + 0.5 * s, 7],
    ...(b.emergency ? [[`emergency ${one} ${c}`, 0.7, 2], [`emergency ${one} near me`, 0.45, 5]] : []),
    ...(b.kids && b.category.kids ? [[`${b.category.kids.toLowerCase()} ${c}`, 0.7, 2]] : []),
    ...kinds.flatMap((k) => [[`${k} restaurant ${c}`, 0.55 + 0.4 * s, 2], [`best ${k} ${c}`, 0.4 + 0.4 * s, 3], [`${k} near me`, 0.3 + 0.4 * s, 6]]),
    ...(b.cuisine && b.category.id === "lawyer" ? [[`${b.cuisine.terms[0]} lawyer ${c}`, 0.6 + 0.35 * s, 2], [`${b.cuisine.terms[0]} attorney ${c}`, 0.5 + 0.35 * s, 2], [`${b.cuisine.terms[0]} lawyer near me`, 0.3 + 0.4 * s, 6]] : []),
  ] as [string, number, number][]) add(kw, home, chance, best, 12 + (1 - s) * 40);
  for (const svc of b.services.slice(0, 6)) {
    const page = { page: `/services/${slug(svc)}`, title: `${cap(svc)} in ${b.city.name} | ${b.name}` };
    add(`${svc} ${c}`, page, 0.45 + 0.45 * s, 2, 10 + (1 - s) * 30);
    add(`${svc} near me`, page, 0.2 + 0.45 * s, 5, 25 + (1 - s) * 40);
    add(`${svc} cost`, page, 0.15 + 0.35 * s, 6, 30 + (1 - s) * 40);
  }
  // Its own neighbourhood and the ones next to it.
  const near = [...b.city.areas].sort((x, y) => km(b, x) - km(b, y)).slice(0, 3);
  near.forEach((a, i) => { add(`${a.name.toLowerCase().replace(/ cbd$/, "")} ${one}`, home, i === 0 ? 0.92 : 0.55 - i * 0.1, i === 0 ? 1 : 2, 6 + i * 6); });
  if (/^\d{5}$/.test(b.zip)) add(`${one} ${b.zip}`, home, 0.6, 1, 8);
  return out;
}

const cache = new Map<string, Ranked[]>();

/** Every local search a business's site ranks for, the most visited first. Null when the site isn't one of the world's businesses. */
export function localRanked(target: string, market: Market): Ranked[] | null {
  const b = byDomain(hostOf(target));
  if (!b) return null;
  const key = `${b.cid}|${market.location}|${today()}`, known = cache.get(key);
  if (known) return known;
  const list: Ranked[] = [];
  for (const w of universe(b)) {
    const r = (n: string) => seeded(`local-rank|${b.cid}|${w.keyword}|${n}`);
    if (r("in") >= w.chance) continue;
    const facts = localFacts(w.keyword, market, b.city, b);
    if (!facts) continue;
    // Positions move a little from day to day, except a fixed one (spread 0), such as a search for its own name.
    const drift = w.spread ? wave(`local-pos|${b.cid}|${w.keyword}`, today(), 9) * 1.4 : 0;
    const position = Math.max(1, Math.min(100, Math.round(w.best + r("at") ** 1.6 * w.spread + drift)));
    const moved = r("moved"), before = moved < 0.06 ? null : Math.max(1, Math.min(100, position + Math.round((r("was") - 0.5) * 6)));
    const etv = Math.round(facts.volume * clickShare(position) * 100) / 100;
    list.push({ keyword: w.keyword, page: w.page, topic: b.category.id, position, before, isNew: before === null, isUp: before !== null && before > position, isDown: before !== null && before < position, url: `${b.url!.replace(/\/$/, "")}${w.page}`, title: w.title, volume: facts.volume, etv, cost: Math.round(etv * facts.cpc * 100) / 100 });
  }
  list.sort((x, y) => y.etv - x.etv || x.position - y.position);
  if (cache.size > 500) cache.clear();
  cache.set(key, list);
  return list;
}

/** Whether a site is one of the world's businesses. */
export const isLocalSite = (target: string): boolean => !!target && !!byDomain(hostOf(target));

/** The other businesses of the same kind in the same city that have websites: a local site's competitors. */
export function localCompetitors(target: string): string[] {
  const b = byDomain(hostOf(target));
  if (!b) return [];
  return businesses(b.city, b.category).filter((x) => x.domain && x.cid !== b.cid).sort((x, y) => km(b, x) - km(b, y)).slice(0, 12).map((x) => x.domain!);
}

/** keyword_suggestions for a local search: the search with the words people add to it. Null for any other search. */
export function localSuggestions(seed: string): string[] | null {
  const k = seed.toLowerCase().replace(/\s+/g, " ").trim(), q = readQuery(k, null, null);
  if (!q.category || q.leftover.length || !(q.town || q.flags.near)) return null;
  const { one } = termOf(q.category, q.town), town = q.town;
  const before = ["best", "top rated", "affordable", "cheap", ...(q.category.emergency ? ["emergency"] : []), ...(q.category.kids ? [q.category.kids.toLowerCase().replace(/ .*$/, "")] : []), ...(q.category.id === "dentist" ? ["cosmetic", "family"] : []), "local"];
  const after = [...(town ? [town.regionCode.toLowerCase(), "downtown", ...town.areas.slice(0, 6).map((a) => a.name.toLowerCase().replace(/ cbd$/, ""))] : []), "open now", "open saturday", "open sunday", "reviews", "prices", "phone number", ...(q.category.open24 ? ["24 hours"] : [])];
  const out = new Set<string>([k]);
  for (const b of before) if (!k.startsWith(`${b} `)) out.add(`${b} ${k}`);
  for (const a of after) if (!k.endsWith(` ${a}`)) out.add(`${k} ${a}`);
  for (const svc of q.category.services.slice(0, 5)) if (!k.includes(svc)) out.add(`${k} ${svc}`);
  if (!k.includes(one)) out.add(`${k} ${one}`);
  return [...out];
}
