/**
 * Every page of the made-up sites, in one place, so Search Console, URL Inspection, the sitemaps and the
 * pages themselves always agree. example.com has the 412 pages the demo shows, problems included.
 */
import { SITE_ICONS } from "./icons";
import { COMPETITORS, OTHER_SITES, seeded } from "./world";

export interface Shelf { path: string; name: string; nouns: string[] }
/** example.com's ten shop sections and what each one covers. The order matters: search.ts builds its long tail from it. */
export const SHELVES: Shelf[] = [
  { path: "/gear/tents", name: "Tents and shelters", nouns: ["camping tent", "backpacking tent", "bivy sack", "camping hammock", "tarp shelter", "tent footprint", "tent stakes"] },
  { path: "/gear/sleeping-bags", name: "Sleeping bags and pads", nouns: ["sleeping bag", "sleeping pad", "camping pillow"] },
  { path: "/gear/footwear", name: "Footwear", nouns: ["hiking boots", "trail runners", "hiking socks", "gaiters", "crampons"] },
  { path: "/gear/jackets", name: "Jackets", nouns: ["rain jacket", "down jacket", "fleece jacket", "softshell jacket"] },
  { path: "/gear/clothing", name: "Clothing", nouns: ["base layer", "hiking pants", "sun hoodie", "insulated gloves", "beanie", "sun hat"] },
  { path: "/gear/cooking", name: "Camp cooking", nouns: ["camping stove", "fuel canister", "cook set", "camping mug", "cooler"] },
  { path: "/gear/lighting", name: "Lighting", nouns: ["headlamp", "camping lantern"] },
  { path: "/gear/hydration", name: "Water and hydration", nouns: ["water filter", "water bottle", "hydration pack"] },
  { path: "/gear/backpacks", name: "Backpacks", nouns: ["daypack", "hiking backpack", "pack cover", "stuff sack", "dry bag"] },
  { path: "/gear/accessories", name: "Accessories", nouns: ["trekking poles", "camp chair", "camp table", "first aid kit", "multi tool", "bear canister", "map case", "repair kit"] },
];
export const NOUNS = SHELVES.flatMap((s) => s.nouns.map((noun) => ({ noun, shelf: s })));
export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What Google says about a page, and why. Pages marked live or extra have searches, so nothing needs to inspect them. Extra ones aren't in the sitemap. */
export type Reason = "live" | "submitted" | "extra" | "crawled" | "discovered" | "unseen" | "alternate" | "noindex" | "redirect" | "gone" | "duplicate" | "robots" | "failed" | "unknown";

export interface SitePage {
  host: string;
  /** The path, with any query. */
  path: string;
  title: string;
  /** What the page is about, which decides its text. */
  subject: string;
  reason: Reason;
  inSitemap: boolean;
  /** How many days ago it last changed. */
  changed: number;
  /** How many days ago it was published, when that's recent. */
  published?: number;
}

/** Whether a page was on its site that many days ago. */
export const existed = (page: SitePage, ago: number) => page.published === undefined || page.published >= ago;
/** How many days before today a page had last changed, as it stood that many days ago. */
export const changedBy = (page: SitePage, ago: number) =>
  page.changed >= ago ? page.changed : Math.min(page.published ?? Infinity, ago + 2 + Math.floor(seeded(`changed before ${page.host}${page.path}`) * 120));

/** The pages with the most searches. Their titles are here when the path alone doesn't make a good one. */
const NAMED: Record<string, string> = {
  "/": "Example Outdoors: gear and guides for every trail", "/gear": "All outdoor gear", "/reviews": "Example Outdoors reviews", "/outlet": "Outlet: last season's gear for less", "/stores": "Find a store",
  "/guides/trail-running-shoes": "Best trail running shoes, tested", "/guides/camping-stoves": "Best camping stoves for every trip", "/guides/backpack-buying-guide": "Backpack buying guide",
  "/guides/sleeping-bag-ratings": "Sleeping bag temperature ratings explained", "/guides/camping-tents": "Best camping tents", "/guides/tents-for-rain": "Best tents for rain", "/guides/sleeping-pads": "How to choose a sleeping pad",
  "/guides/sleeping-pad-r-value": "Sleeping pad R-value chart", "/guides/sleeping-bag-liners": "Best sleeping bag liners", "/guides/water-filters": "Water filters for hiking", "/guides/headlamp-lumens": "Headlamp lumens guide",
  "/guides/trekking-pole-length": "Trekking pole length chart", "/gear/ultralight-backpacks": "Ultralight backpacks", "/gear/waterproof-hiking-shoes": "Waterproof hiking shoes", "/gear/hiking-backpacks-women": "Hiking backpacks for women",
  "/blog/waterproof-a-tent": "How to waterproof a tent", "/blog/boots-vs-trail-runners": "Hiking boots vs trail runners", "/blog/pack-a-backpack": "How to pack a backpack", "/blog/day-hike-packing": "What to pack for a day hike",
  "/blog/winter-camping": "Winter camping for beginners", "/blog/down-vs-synthetic": "Down vs synthetic jackets", "/blog/clean-a-sleeping-bag": "How to clean a sleeping bag", "/blog/backpacking-food": "Backpacking food ideas",
  "/blog/hardshell-vs-softshell": "Hardshell vs softshell jackets", "/blog/winter-layering": "How to layer for winter hiking", "/blog/break-in-hiking-boots": "How to break in hiking boots", "/blog/camping-checklist": "Camping checklist",
  "/blog/wash-a-down-jacket": "How to wash a down jacket", "/blog/start-a-campfire": "How to start a campfire", "/blog/tent-pole-repair": "Tent pole repair, step by step", "/blog/seal-tent-seams": "How to seal tent seams",
  "/blog/guyline-knots": "Tent guyline knots worth learning", "/help/backpack-sizing": "Backpack sizing", "/help/warranty": "Gear warranty", "/help/discounts": "Student discount", "/help/returns": "Returns",
};
/** The four pages Google started showing in the last 28 days. search.ts gives each one its first day, the day after it was published. */
export const NEW_PAGES = ["/guides/winter-tents", "/blog/boot-waterproofing", "/gear/merino-socks", "/guides/snow-gaiters"] as const;
/** [days ago published, days ago last changed] */
const NEW_DATES: Record<string, [number, number]> = { "/guides/winter-tents": [20, 9], "/blog/boot-waterproofing": [17, 8], "/gear/merino-socks": [14, 10], "/guides/snow-gaiters": [12, 6] };
const NEW_TITLES: Record<string, string> = { "/guides/winter-tents": "Winter tents: how to choose one", "/blog/boot-waterproofing": "How to waterproof hiking boots", "/gear/merino-socks": "Merino socks", "/guides/snow-gaiters": "Snow gaiters: do you need them?" };
/** New on the site, but not in Google yet. The newest comes first. */
export const NOT_INDEXED_YET = ["/gear/merino-base-layers", "/gear/packs-kids", "/brands/sample-brand-9"] as const;

function examplePages(): SitePage[] {
  const out: SitePage[] = [], host = "example.com";
  const add = (path: string, title: string, subject: string, reason: Reason, changed: number, inSitemap = true, published?: number) => out.push({ host, path, title, subject, reason, inSitemap, changed, ...(published === undefined ? {} : { published }) });
  // Spread out, so the sitemap's dates look like real edits rather than one big update.
  const age = (path: string, from = 20, range = 400) => from + Math.floor(seeded(`changed ${path}`) * range);

  for (const [path, title] of Object.entries(NAMED)) add(path, title, title.replace(/^(Best|All) /, "").replace(/:.*$/, "").toLowerCase(), "live", age(path, 5, 160));
  for (const shelf of SHELVES) add(shelf.path, shelf.name, shelf.name.toLowerCase(), "live", age(shelf.path, 4, 60));
  for (const path of NEW_PAGES) add(path, NEW_TITLES[path], NEW_TITLES[path].replace(/:.*$/, "").toLowerCase(), "live", NEW_DATES[path][1], true, NEW_DATES[path][0]);
  // 280 pages have searches: the 51 above and the four new ones, and the rest are one of these per product.
  const forms: [(noun: string) => string, (noun: string) => string][] = [
    [(n) => `/gear/reviews/${slug(n)}`, (n) => `${capital(n)} reviews: what testers found`],
    [(n) => `/guides/choosing-${slug(n)}`, (n) => `Choosing ${n}: a practical guide`],
    [(n) => `/blog/${slug(n)}-mistakes`, (n) => `${capital(n)} mistakes to avoid`],
    [(n) => `/blog/${slug(n)}-repair`, (n) => `How to repair your ${n}`],
    [(n) => `/guides/${slug(n)}-sizes`, (n) => `${capital(n)} sizes explained`],
  ];
  const rest = 280 - out.length;
  for (let j = 0; j < rest; j += 1) {
    const { noun } = NOUNS[j % NOUNS.length], [path, title] = forms[Math.floor(j / NOUNS.length)];
    add(path(noun), title(noun), noun, "live", age(path(noun)));
  }

  const noun = (i: number) => NOUNS[i % NOUNS.length].noun;
  const group = (n: number, reason: Reason, path: (noun: string) => string, title: (noun: string) => string, inSitemap = true) => {
    for (let i = 0; i < n; i += 1) add(path(slug(noun(i))), title(noun(i)), noun(i), reason, age(path(slug(noun(i))), 30), inSitemap);
  };
  // In Google, though nobody has searched for them yet.
  group(20, "submitted", (n) => `/blog/${n}-checklist`, (n) => `${capital(n)} checklist`);
  for (let i = 1; i <= 12; i += 1) if (i !== 9) add(`/brands/sample-brand-${i}`, `Sample brand ${i} at Example Outdoors`, "outdoor brands", "submitted", age(`brand ${i}`, 40));
  group(5, "extra", (n) => `/collections/${n}`, (n) => `The ${n} collection`, false);
  add("/about", "About Example Outdoors", "about us", "submitted", 210);
  add("/contact", "Contact Example Outdoors", "contact us", "submitted", 260);
  // Left out of Google, each for its own reason.
  group(21, "crawled", (n) => `/tags/${n}`, () => "Tagged posts");
  add(NOT_INDEXED_YET[0], "Merino base layers", "merino base layers", "discovered", 4, true, 4);
  add(NOT_INDEXED_YET[1], "Backpacks for kids", "backpacks for kids", "discovered", 7, true, 7);
  add(NOT_INDEXED_YET[2], "Sample brand 9 at Example Outdoors", "outdoor brands", "discovered", 11, true, 11);
  group(8, "discovered", (n) => `/gear/compare/${n}`, (n) => `Compare every ${n}`);
  group(3, "unseen", (n) => `/gear/new/${n}`, (n) => `New: ${n}`);
  for (const shelf of SHELVES.slice(0, 9)) add(`${shelf.path}?sort=price`, shelf.name, shelf.name.toLowerCase(), "alternate", age(`${shelf.path} sort`, 30));
  group(7, "noindex", (n) => `/deals/${n}`, (n) => `${capital(n)} deals`);
  group(5, "redirect", (n) => `/shop/${n}`, (n) => capital(n));
  group(3, "gone", (n) => `/sale/${n}-2024`, (n) => `${capital(n)} sale`);
  group(2, "duplicate", (n) => `/guides/choosing-${n}-copy`, (n) => `Choosing ${n}: a practical guide`);
  group(1, "robots", (n) => `/search/${n}`, (n) => `Search: ${n}`);
  group(2, "failed", (n) => `/gear/parts/${n}`, (n) => `${capital(n)} parts`);
  group(30, "unknown", (n) => `/blog/${n}-care`, (n) => `How to look after your ${n}`);
  return out;
}

function shopPages(): SitePage[] {
  const host = "shop.example.com", out: SitePage[] = [];
  const add = (path: string, title: string, subject: string, reason: Reason = "live") => out.push({ host, path, title, subject, reason, inSitemap: true, changed: 6 + Math.floor(seeded(host + path) * 150) });
  add("/", "Example Outdoors shop", "outdoor gear");
  for (const shelf of SHELVES) add(`/collections/${shelf.path.split("/").pop()}`, `Shop ${shelf.name.toLowerCase()}`, shelf.name.toLowerCase());
  NOUNS.forEach(({ noun }, i) => add(`/products/${slug(noun)}`, `${capital(noun)} by Example Outdoors`, noun, i >= 45 ? "crawled" : "live"));
  add("/pages/shipping", "Shipping and delivery", "shipping", "submitted");
  add("/pages/returns", "Returns and exchanges", "returns", "submitted");
  return out;
}

const POSTS = ["Ten easy overnight hikes for beginners", "How to plan a three-day backpacking trip", "What to eat on a long hike", "Leave no trace, explained simply", "How to read a trail map", "Hiking in the rain without getting soaked", "How to choose a campsite",
  "Beginner's guide to trail running", "Trail running form on steep hills", "How to avoid blisters", "Camping with kids for the first time", "Cold weather camping checklist", "How to stay warm in a tent", "How to pack light for a weekend", "Hiking with a dog",
  "How to cross a stream safely", "Sunrise hikes: how to start in the dark", "How to fix gear on the trail", "Winter hiking safety basics", "How to store camping gear at home", "Camp coffee, five simple ways", "One-pot camping meals", "How to keep food safe in bear country",
  "How to dry wet boots overnight", "Trail snacks that don't melt", "How to train for a big hike", "Solo hiking tips for beginners", "How to hang a tarp", "How to use trekking poles", "Altitude basics for hikers", "How to pick a daypack", "Autumn hiking layers",
  "How to sleep well outdoors", "How to patch a sleeping pad", "Rainy day camping ideas", "How to set a steady hiking pace", "First aid for common trail injuries", "How to check the weather before a hike"];

function blogPages(): SitePage[] {
  const host = "blog.example.com", out: SitePage[] = [];
  const add = (path: string, title: string, subject: string, changed: number, reason: Reason = "live") => out.push({ host, path, title, subject, reason, inSitemap: true, changed });
  add("/", "The Example Outdoors blog", "hiking and camping", 2);
  POSTS.forEach((title, i) => add(`/posts/${slug(title)}`, title, title.replace(/^(How to|Beginner's guide to) /, "").toLowerCase(), 3 + i * 11, i >= 36 ? "discovered" : "live"));
  for (const t of ["hiking", "camping", "trail-running", "cooking", "winter"]) add(`/topics/${t}`, `${capital(t.replace("-", " "))} posts`, t.replace("-", " "), 12, "submitted");
  return out;
}

const PAGES_BY_HOST: Record<string, SitePage[]> = { "example.com": examplePages(), "shop.example.com": shopPages(), "blog.example.com": blogPages() };

/** The three sites the sample account owns have the pages above. Every other site has a home page and eight articles. */
export function pagesOf(host: string): SitePage[] {
  return (PAGES_BY_HOST[host] ??= isSampleSite(host) ? articleSite(host) : []);
}
export function findPage(host: string, path: string): SitePage | undefined {
  return pagesOf(host).find((p) => p.path === path) ?? article(host, path);
}
/**
 * Other sites have an article at any readable address, so a search result, link or news story that another
 * made-up service names can be opened. The three sites the account owns have only the pages listed here.
 */
function article(host: string, path: string): SitePage | undefined {
  if (host.endsWith("example.com") || !isSampleSite(host)) return undefined;
  if (path.length > 160 || !/^(\/[a-z0-9-]+){1,4}$/.test(path) || /\/(missing|deleted|old|404)\b/.test(path)) return undefined;
  const words = path.split("/").pop()!.replace(/-/g, " ").trim();
  return words ? { host, path, title: capital(words), subject: words, reason: "live", inSitemap: false, changed: 1 + Math.floor(seeded(host + path) * 200) } : undefined;
}
export const urlOf = (page: SitePage) => `https://${page.host}${page.path}`;

/**
 * The sitemap files of a site. example.com's /sitemap.xml lists its three, and every other site has just one.
 * The pages file comes first, and its pages are mixed (the home page stays first), so a normal audit finds
 * the redirects, 404s and duplicates too.
 */
export function sitemapsOf(host: string, ago = 0): { path: string; pages: SitePage[]; warnings: number; errors: number }[] {
  const pages = pagesOf(host).filter((p) => p.inSitemap && existed(p, ago));
  if (host !== "example.com") return [{ path: "/sitemap.xml", pages, warnings: 0, errors: 0 }];
  const part = (p: SitePage) => (/^\/gear/.test(p.path) ? "gear" : /^\/(blog|tags)\b/.test(p.path) ? "blog" : "pages");
  const mixed = [...pages].sort((a, b) => Number(b.path === "/") - Number(a.path === "/") || seeded(`order ${a.path}`) - seeded(`order ${b.path}`));
  return ["pages", "gear", "blog"].map((name) => ({ path: `/sitemap-${name}.xml`, pages: (name === "pages" ? mixed : pages).filter((p) => part(p) === name), warnings: name === "gear" ? 2 : 0, errors: name === "blog" ? 1 : 0 }));
}

/* ── the other sites ─────────────────────────────────────────────────────── */

const NAMES: Record<string, string> = {
  "trailreview.example": "Trail Review", "runlab.example": "Run Lab", "peakgear.example": "Peak Gear", "campnotes.example": "Camp Notes", "hillrunner.example": "Hill Runner", "hikeforum.example": "Hike Forum",
  "outdoorlab.example": "Outdoor Lab", "gearnotes.example": "Gear Notes", "summitnotes.example": "Summit Notes", "packlight.example": "Pack Light", "hikersdigest.example": "Hikers Digest", "footguide.example": "Foot Guide",
  "shoedoctor.example": "Shoe Doctor", "shoefit.example": "Shoe Fit", "runnersguild.example": "Runners Guild", "trailclub.example": "Trail Club", "gearlist.example": "Gear List", "outsideweekly.example": "Outside Weekly",
  "tentforum.example": "Tent Forum", "stovetalk.example": "Stove Talk", "trailmaps.example": "Trail Maps", "parksguide.example": "Parks Guide", "dayhikers.example": "Day Hikers", "ridgeblog.example": "Ridge Blog",
  "localtrails.example": "Local Trails", "hikeclub.example": "Hike Club", "campforum.example": "Camp Forum", "newsletter.example": "The Trail Newsletter", "assistant.example": "Sample Assistant",
  "example.com": "Example Outdoors", "shop.example.com": "Example Outdoors shop", "blog.example.com": "Example Outdoors blog",
};
/** These have no icon on purpose, so the app's letter shows instead. */
export const NO_ICON = new Set(["newsletter.example", "ridgeblog.example", "dayhikers.example"]);
/** Never answers, for seeing what a site that's down looks like. */
export const DOWN = "offline.example";
/** Two sites that keep crawlers out: the robots.txt of the first names RanknestAIBot, the second's closes the site to all of them. */
export const NAMES_US = "keepout.example";
export const CLOSED = "closed.example";

const KNOWN = new Set<string>([...Object.keys(SITE_ICONS), ...Object.keys(NAMES), ...COMPETITORS, ...OTHER_SITES]);
/** The site a host means: www. is the same site. */
export const siteOf = (host: string) => host.toLowerCase().replace(/^www\./, "");
/** Any other name ending in .example is a small site too, so a site another made-up service names can be opened. */
export const isSampleSite = (host: string) => {
  const h = siteOf(host);
  return h !== DOWN && (KNOWN.has(h) || /^[a-z0-9-]{1,40}\.example$/.test(h));
};
export const siteName = (host: string) => NAMES[siteOf(host)] ?? capital(siteOf(host).split(".")[0].replace(/-/g, " "));

const ARTICLES: [string, string][] = [
  ["Best trail running shoes", "trail running shoes"], ["How to waterproof a tent", "how to waterproof a tent"], ["Ultralight backpacks compared", "ultralight backpack"], ["Hiking boots vs trail runners", "hiking boots vs trail runners"],
  ["Down vs synthetic jackets", "down vs synthetic jacket"], ["How to clean a sleeping bag", "how to clean a sleeping bag"], ["Best camping stoves", "camping stoves"], ["What to pack for a day hike", "what to pack for a day hike"],
  ["Choosing a winter tent", "winter tents"], ["Merino base layers explained", "merino base layers"], ["How to layer for winter hiking", "winter layering"], ["Sleeping pad R-values explained", "sleeping pad"],
];
function articleSite(host: string): SitePage[] {
  const start = Math.floor(seeded(`articles ${host}`) * ARTICLES.length);
  const page = (path: string, title: string, subject: string, changed: number): SitePage => ({ host, path, title, subject, reason: "live", inSitemap: true, changed });
  return [
    page("/", `${siteName(host)}: gear, trips and advice`, "hiking and camping", 1),
    ...Array.from({ length: 8 }, (_, i) => {
      const [title, subject] = ARTICLES[(start + i) % ARTICLES.length];
      return page(`/${slug(title)}`, title, subject, 4 + Math.floor(seeded(host + title) * 300));
    }),
    page("/about", `About ${siteName(host)}`, "about us", 320),
  ];
}
