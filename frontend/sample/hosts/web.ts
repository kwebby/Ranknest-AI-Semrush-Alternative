/**
 * The made-up websites: pages, pictures, icons, robots.txt, sitemaps and llms.txt. site.ts says which pages
 * exist, and copy.ts what they say. example.com has a believable set of SEO problems: every one is in
 * PROBLEMS or in its reason in site.ts. Its shop, its blog and the other sites are in better shape.
 */
import { daysAgo } from "../asof";
import { copyFor, type Copy } from "../copy";
import { SITE_ICONS } from "../icons";
import { escapeXml as esc, picture, text } from "../reply";
import { CLOSED, NAMES_US, NO_ICON, NOT_INDEXED_YET, NOUNS, SHELVES, capital, changedBy, existed, findPage, isSampleSite, pagesOf, siteName, siteOf, sitemapsOf, slug, urlOf, type SitePage } from "../site";
import type { SampleRequest, SampleService } from "../types";
import { MEMBER, day, iso, seeded } from "../world";
import { topicFor } from "./ai/topics";

/** The problems on example.com that don't come from a page's reason. */
const PROBLEMS = {
  noTitle: ["/blog/camping-mug-mistakes", "/gear/reviews/map-case"],
  noH1: ["/stores", "/gear/reviews/cooler"],
  twoH1: ["/blog/winter-camping", "/gear/cooking"],
  noCanonical: ["/blog/backpacking-food", "/gear/reviews/beanie", "/guides/choosing-cooler", "/blog/gaiters-repair"],
  /** This page's canonical names another page. */
  canonicalElsewhere: { "/help/returns": "/help/warranty" } as Record<string, string>,
  /** This page's canonical names a page that no longer exists. */
  canonicalBroken: { "/outlet": "/sale/camping-tent-2024" } as Record<string, string>,
  /** These link to a page that no longer exists. */
  brokenLinks: ["/outlet", "/blog/backpacking-food", "/blog/camping-checklist"],
  insecureImage: ["/blog/start-a-campfire"],
  noSocialTags: ["/help/warranty", "/help/returns", "/help/discounts", "/help/backpack-sizing", "/stores"],
  /** Slow to answer. */
  slow: ["/gear/accessories"],
};
/**
 * What example.com had wrong in the past and has since fixed, by how many days ago it was fixed. An audit of
 * an earlier day still finds these, so audits over time show real progress.
 */
const FIXED = { missingTitles: 6, compareErrors: 12, returnLinks: 13, guideTitles: 18, sameAs: 20, reviewTitles: 23, perplexityAllowed: 26, deadLinks: 30, llmsAdded: 33, footerLink: 35, chatgptAllowed: 40, httpsOnly: 47 };
const FORMER_NO_TITLE = ["/guides/water-filters", "/guides/headlamp-lumens", "/guides/sleeping-bag-liners"];
const FORMER_RETURN_LINKS = ["/guides/trail-running-shoes", "/guides/camping-stoves", "/guides/tents-for-rain", "/guides/sleeping-bag-ratings", "/help/warranty"];
const FORMER_DEAD_LINKS = ["/guides/camping-tents", "/guides/sleeping-pads", "/gear", "/guides/backpack-buying-guide", "/blog/winter-camping"];
/**
 * Pages that use JavaScript, by what only appears once it has run. A browser sees it, and so does the made-up
 * crawler (see hosts/crawler/html.ts). Anything that reads the page as it was sent doesn't.
 */
const SCRIPTED = { title: ["/reviews"], heading: ["/about"], content: ["/stores"] };
const afterScripts = (id: string, html: string) => `<script type="text/plain" data-sample-into="${id}">${html}</script>`;
/** Today's date, for dates on pages. They're worked out from the real day, then held back to the day asked about. */
const dateOf = (page: SitePage) => iso(day(changedBy(page, daysAgo()), new Date()));
/**
 * Pages with a problem: `now` of them still have it, and the rest of `before` had it until it was fixed, on
 * a different day for each page.
 */
const share = (problem: string, key: string, now: number, before: number) => {
  const at = seeded(`${problem} ${key}`);
  return at < now || (at < before && daysAgo() > 5 + seeded(`fixed ${problem} ${key}`) * 50);
};
const has = (list: string[], page: SitePage) => page.host === "example.com" && list.includes(page.path);

/** Where each old /shop/ address leads. The first takes two steps. */
const REDIRECTS: Record<string, string> = Object.fromEntries([
  ...NOUNS.slice(0, 5).map(({ noun }) => [`/shop/${slug(noun)}`, `/gear/reviews/${slug(noun)}`]),
  [`/shop/${slug(NOUNS[0].noun)}`, `/shop/old/${slug(NOUNS[0].noun)}`], [`/shop/old/${slug(NOUNS[0].noun)}`, `/gear/reviews/${slug(NOUNS[0].noun)}`],
]);

const iconFor = (host: string) => SITE_ICONS[siteOf(host)] ?? ([["#0f7a43", "#2a6fcb", "#7a4bb5", "#b4501f", "#0c7489"][Math.floor(seeded(siteOf(host)) * 5)], "<path d='M3 20 9 8l4 7 3-5 5 10z'/>"] as const);
const iconSvg = (host: string, size = 64) => {
  const [colour, symbol] = iconFor(host);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}"><rect width="32" height="32" rx="7" fill="${colour}"/><g transform="translate(6 6) scale(.8333)" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${symbol}</g></svg>`;
};

/* ── links between pages ─────────────────────────────────────────────────── */

const label = (p: SitePage) => p.title.replace(/:.*$/, "");
/** Pages nothing links to, like a page added in a hurry would be. */
const ORPHANS = new Set<string>([...NOT_INDEXED_YET, ...pagesOf("example.com").filter((p) => p.reason === "unseen" || p.reason === "duplicate").map((p) => p.path)]);

function related(page: SitePage, count: number): SitePage[] {
  const all = pagesOf(page.host).filter((p) => p !== page && !["gone", "redirect", "robots", "failed", "alternate", "noindex"].includes(p.reason) && !(p.host === "example.com" && ORPHANS.has(p.path)) && existed(p, daysAgo()));
  const score = (p: SitePage) => (p.subject === page.subject ? 2 : 0) + (p.path.split("/")[1] === page.path.split("/")[1] ? 0.4 : 0) + seeded(`${page.path} to ${p.path}`);
  return all.map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s).slice(0, count).map((x) => x.p);
}

const NAV: Record<string, [string, string][]> = {
  "example.com": [["Gear", "/gear"], ["Guides", "/guides/backpack-buying-guide"], ["Blog", "/blog/day-hike-packing"], ["Reviews", "/reviews"], ["Outlet", "/outlet"], ["Stores", "/stores"], ["About", "/about"]],
  "shop.example.com": [["Tents", "/collections/tents"], ["Footwear", "/collections/footwear"], ["Backpacks", "/collections/backpacks"], ["Shipping", "/pages/shipping"], ["Returns", "/pages/returns"]],
  "blog.example.com": [["Hiking", "/topics/hiking"], ["Camping", "/topics/camping"], ["Trail running", "/topics/trail-running"], ["Cooking", "/topics/cooking"], ["Winter", "/topics/winter"]],
};
const navOf = (host: string): [string, string][] => NAV[host] ?? [...pagesOf(host).slice(1, 5).map((p): [string, string] => [label(p), p.path]), ["About", "/about"]];

/* ── a page ──────────────────────────────────────────────────────────────── */

/* ───────────── pages on other sites that AI answers cite ───────────── */

/**
 * AI answers cite pages on other sites (dataforseo/sites.ts) that aren't listed on those sites. Each has its own style,
 * always the same, so comparing them with example.com's page shows something. On some subjects, they have things example.com's page doesn't: numbered steps, a
 * table of measurements and more detail. On the others, example.com's page does better: theirs answer late, have
 * fewer headings, or have no author or date. Only unlisted pages change, so no audit or sitemap does.
 *
 * SAFETY: the fact checks compare exact sentences in paragraphs and list items, and quote the text around them
 * (crawler/search.ts). So no paragraph or list item is ever added, removed, changed or moved here, except the byline. New text
 * only goes in a div or a table, and never says anything about gear. /articles/ is only for the fact checks, so it's left alone.
 */
interface CitedStyle { late: number; steps: boolean; measured: boolean; detail: boolean; tableFirst: boolean; flat: boolean; author: string | null; date: string | null; published: string | null; faq: boolean }
const listed = new Map<string, Set<string>>();
const isListed = (page: SitePage): boolean => {
  if (!listed.has(page.host)) listed.set(page.host, new Set(pagesOf(page.host).map((p) => p.path)));
  return listed.get(page.host)!.has(page.path);
};
function citedStyle(page: SitePage): CitedStyle | null {
  if (/(^|\.)example\.com$/.test(page.host) || !/^\/(guides|reviews|threads)\//.test(page.path) || isListed(page)) return null;
  // Whether cited pages do better than example.com's page depends on the subject, so they mostly agree with each other.
  const r = (name: string) => seeded(`cited ${name} ${page.host}${page.path}`), ahead = seeded(`cited pages on ${topicFor(page.subject).id}`) < 0.5;
  const updated = changedBy(page, daysAgo()) + Math.floor(r("age") * (ahead ? 90 : 600)), on = (before: number) => iso(day(updated + before, new Date()));
  const signed = r("author") < (ahead ? 0.85 : 0.45), dated = r("date") < (ahead ? 0.9 : 0.5);
  return {
    late: r("late") < (ahead ? 0.15 : 0.75) ? 1 + Math.floor(r("how late") * 3) : 0,
    steps: r("steps") < (ahead ? 0.75 : 0.1), measured: ahead && r("measured") < 0.8, detail: ahead && r("detail") < 0.65,
    tableFirst: ahead && r("table") < 0.5, flat: !ahead && r("flat") < 0.55, faq: ahead ? r("faq") < 0.8 : r("faq") < 0.35,
    author: signed ? `The ${siteName(page.host)} team` : null,
    date: dated ? on(0) : null, published: dated ? on(30 + Math.floor(r("published") * 400)) : null,
  };
}
const INTROS = [
  "Readers ask us about this more than almost anything else, so this page has been on our list for a long time. We wanted to take our time and get it right, instead of adding one more quick list to the internet.",
  "First, a little about how we work. Our small team reads every message, keeps notes on each trip and talks through each draft together before it goes up. If we can't agree, we say so on the page.",
  "We wrote the first version two summers ago. Since then, we've changed the order, taken out the parts nobody used and added new questions from readers. Thank you to everyone who wrote in.",
  "There's a lot to cover, so we'll tell you how this page came about before we get to the point. It began as a few notes for friends, and it grew each time someone asked us something new.",
];
const BEFORE = ["Before we start", "How this page came about", "A quick word first", "About this page"], AFTER = ["What we tell people", "The short version", "Our answer", "What we'd say first"];
/**
 * Text before the answer, so the answer comes later. The app scores each passage with its heading (passagesOf in
 * lib/geo/grounding/compare.ts). Straight under the page's title, this text would count as the answer, so it has its
 * own heading, and the answer has another. Neither names the subject.
 */
function introOf(page: SitePage, count: number): string {
  if (!count) return "";
  const r = (name: string) => seeded(`${name} ${page.host}${page.path}`), said = [...INTROS].sort((a, b) => r(a) - r(b)).slice(0, count);
  return `<h2>${BEFORE[Math.floor(r("before") * BEFORE.length)]}</h2><div class="intro">${said.map(esc).join(" ")}</div><h2>${AFTER[Math.floor(r("after") * AFTER.length)]}</h2>`;
}
/** How a site says it worked on a page: numbers, but nothing about any gear. */
function measuredOf(page: SitePage): string {
  const n = (name: string, least: number, most: number) => least + Math.floor(seeded(`measured ${name} ${page.host}${page.path}`) * (most - least + 1));
  const rows = [["People on the team", n("people", 3, 9)], ["Days spent on this page", n("days", 12, 64)], ["Reader questions we used", n("questions", 18, 140)], ["Drafts before it went up", n("drafts", 2, 7)], ["Times we've updated it", n("updates", 1, 11)]];
  return `<section><h2>This page in numbers</h2><table><thead><tr><th>What</th><th>How many</th></tr></thead><tbody>${rows.map(([what, count]) => `<tr><td>${what}</td><td>${count}</td></tr>`).join("")}</tbody></table></section>`;
}
const detailOf = (page: SitePage): string => `<section><h2>How we put this page together</h2><div>${esc(`${siteName(page.host)} starts each page with the questions readers send in. We group the ones that ask the same thing, then put the most common first. Two people write each draft separately, and we keep whichever explanation is easier to follow.`)}</div><h3>How we keep it up to date</h3><div>${esc("We look at each page again twice a year. If readers still write in with the same question, we rewrite that part. We keep a list of every change, so we can see what helped.")}</div></section>`;

const link = (href: string, words: string, extra = "") => `<a href="${esc(href)}"${extra}>${esc(words)}</a>`;
const list = (items: string[]) => `<ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;

function schema(page: SitePage, copy: Copy, style: CitedStyle | null): object[] {
  const url = urlOf(page), org = { "@type": "Organization", name: siteName(page.host), url: `https://${page.host}/`, logo: `https://${page.host}/logo.svg` };
  if (page.path === "/") return [{ "@context": "https://schema.org", ...org, ...(page.host === "example.com" && daysAgo() > FIXED.sameAs ? {} : { sameAs: ["https://hikeclub.example/members/example-outdoors", "https://trailclub.example/partners/example-outdoors"] }) }, { "@context": "https://schema.org", "@type": "WebSite", name: siteName(page.host), url }];
  if (/^\/(tags|help|stores|outlet|deals|search|brands)/.test(page.path)) return [];
  const crumbs = { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [["Home", `https://${page.host}/`], [label(page), url]].map(([name, item], i) => ({ "@type": "ListItem", position: i + 1, name, item })) };
  if (/^\/(products|gear\/reviews)\//.test(page.path)) return [{ "@context": "https://schema.org", "@type": "Product", name: capital(page.subject), description: copy.lead, brand: { "@type": "Brand", name: "Example Outdoors" } }, crumbs];
  if (/^\/(gear|collections)/.test(page.path)) return [{ "@context": "https://schema.org", "@type": "CollectionPage", name: page.title, url }, crumbs];
  const faq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: copy.faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) };
  if (style) {
    // Only what the page itself shows: no author or date when it doesn't have one.
    return [{ "@context": "https://schema.org", "@type": "Article", headline: page.title, ...(style.author ? { author: { "@type": "Organization", name: style.author } } : {}), publisher: org, ...(style.date ? { datePublished: style.published, dateModified: style.date } : {}), mainEntityOfPage: url }, crumbs, ...(style.faq ? [faq] : [])];
  }
  return [{ "@context": "https://schema.org", "@type": "Article", headline: page.title, author: { "@type": "Person", name: page.host.endsWith("example.com") ? MEMBER.name : "The editors" }, publisher: org, datePublished: iso(day(page.published ?? changedBy(page, daysAgo()) + 200, new Date())), dateModified: dateOf(page), mainEntityOfPage: url }, crumbs, ...(seeded(`faq ${url}`) < 0.6 ? [faq] : [])];
}

/**
 * Some of trailreview.example's pages are only reached by following links, as none of them are in its sitemap. Each
 * one links to the next, so an audit finds them 1 to 5 clicks deep. (An audit starts from every page in a site's
 * sitemaps, and counts those as 0 clicks deep.)
 */
const SERIES = ["/how-to-layer-for-winter-hiking", "/winter-hut-trip/setting-off", "/winter-hut-trip/the-first-night", "/winter-hut-trip/over-the-pass", "/winter-hut-trip/a-day-of-storms", "/winter-hut-trip/home-again"];
const nextInSeries = (page: SitePage) => (page.host === "trailreview.example" ? SERIES[SERIES.indexOf(page.path) + 1] : undefined);

/** Where the stores are, and a guide for what each one does best. */
const STORES = [["North store, 1 Sample Street", "Boots, packs and free fittings", "/guides/backpack-buying-guide", "How to choose a backpack"], ["Harbour store, 2 Sample Street", "Tents, stoves and camping meals", "/guides/camping-tents", "How to choose a tent"], ["Valley store, 3 Sample Street", "Trail shoes, warm layers and repairs", "/guides/trail-running-shoes", "How to choose trail shoes"]]
  .map(([where, what, path, words]) => `<section><h2>${where}</h2><p>${what}. Open from 9 am to 6 pm, Monday to Saturday. Read ${link(path, words)} before you visit.</p></section>`).join("");

/** The page's own part, between the header and footer. */
function main(page: SitePage, copy: Copy, style: CitedStyle | null): string {
  const p = page.path, image = (n: number, alt: string | null) => {
    const src = has(PROBLEMS.insecureImage, page) && n === 1 ? `http://${page.host}/images/${slug(page.subject)}-1.svg` : `/images/${slug(page.subject)}-${n}.svg`;
    return `<img src="${src}" width="800" height="450"${alt === null ? "" : ` alt="${esc(alt)}"`}>`;
  };
  const skipAlt = page.host === "example.com" && share("alt", p, 0.22, 0.42);
  const h1 = has(PROBLEMS.noH1, page) ? `<p class="title">${esc(page.title)}</p>` : `<h1>${esc(seeded(`h1 ${p}`) < 0.2 ? page.title : p === "/" ? `Welcome to ${siteName(page.host)}` : `${label(page)}${/^(best|how|what|choosing)/i.test(page.title) ? "" : " for your next trip"}`)}</h1>`;
  const second = has(PROBLEMS.twoH1, page) ? `<h1>More about ${esc(page.subject)}</h1>` : "";
  const more = (title: string, pages: SitePage[]) => (pages.length ? `<section><h2>${esc(title)}</h2>${list(pages.map((x) => link(x.path, label(x))))}</section>` : "");
  const broken = has(PROBLEMS.brokenLinks, page) || (has(FORMER_DEAD_LINKS, page) && daysAgo() > FIXED.deadLinks) || (has(FORMER_RETURN_LINKS, page) && daysAgo() > FIXED.returnLinks) ? `<p>Missed our ${link("/sale/camping-tent-2024", "2024 tent sale")}? The next one is in spring.</p>` : "";

  if (p === "/" && page.host === "example.com") {
    const top = pagesOf(page.host).filter((x) => /^\/(guides|blog)\//.test(x.path) && x.reason === "live").slice(0, 34);
    return `${h1}<p>Example Outdoors helps people choose outdoor gear, look after it and enjoy using it. Our guides are written by people who hike, camp and run on trails, and our shop sells what we use ourselves.</p>${image(1, "A trail through green hills")}
<section><h2>What are you looking for?</h2>${list(SHELVES.map((s) => link(s.path, s.name)))}</section>
<section><h2>How we choose our gear</h2><p>We use each product for several weeks, in both wet and dry weather. We check how it fits, how it wears and how easy it is to repair. We don't recommend anything we wouldn't take on our own trips. About 40% of what we try never reaches the shop.</p></section>
${more("Popular guides", top.slice(0, 18))}${more("From the blog", top.slice(18))}<p>${link("/deals/camping-tent", "This week's deals", ' rel="nofollow"')} and ${link("/help/warranty", "our warranty")}.</p>`;
  }
  if (p === "/") {
    const pages = pagesOf(page.host).filter((x) => x !== page && x.path !== "/about");
    return `${h1}<p>${esc(siteName(page.host))} covers hiking, camping and trail running: what to buy, where to go and how to look after your gear.</p>${image(1, "Hills at sunrise")}<p>${esc(copy.lead)}</p>${more("Latest", pages.slice(0, 40))}`;
  }
  if (p.startsWith("/tags/") || p.startsWith("/search/")) return `${h1}<p>Posts about ${esc(page.subject)}.</p>${more("Posts", related(page, 4))}`;
  if (p === "/stores") return `<p class="title">Find a store</p><p>We have three stores. Each one is open from 9 am to 6 pm, Monday to Saturday. Ask for a fitting if you're buying boots or a pack.</p>${has(SCRIPTED.content, page) ? `<div id="store-list"></div>${afterScripts("store-list", STORES)}` : list(["North store, 1 Sample Street", "Harbour store, 2 Sample Street", "Valley store, 3 Sample Street"])}`;
  if (p === "/contact") return `${h1}<p>Write to hello@example.com, or visit one of ${link("/stores", "our stores")}. We answer within one working day.</p><h2>What should you include?</h2><p>Your order number, what happened, and a photo if something is damaged.</p>`;
  if (p === "/about") return `${has(SCRIPTED.heading, page) ? h1.replace(/^<h1>(.*)<\/h1>$/s, (_, words: string) => `<h1 id="page-heading"></h1>${afterScripts("page-heading", words)}`) : h1}<p>${esc(siteName(page.host))} began with a small group of friends who lent each other camping gear. Today we write guides, answer questions and help people buy less and choose better.</p><h2>Who writes our guides?</h2><p>Our guides are written by people who use the gear, and edited by ${esc(page.host.endsWith("example.com") ? MEMBER.name : "our editors")}. We update each one when our advice changes.</p><h2>How do we stay independent?</h2><p>Nobody pays to be in a guide. If we sell something we recommend, we say so.</p>${more("Start here", related(page, 6))}`;
  if (p.startsWith("/help/") || p.startsWith("/pages/")) {
    return `${h1}<p>Here's how ${esc(label(page).toLowerCase())} works at ${esc(siteName(page.host))}.</p><h2>How does it work?</h2><p>Keep your receipt or order number. You have 60 days to return unused items. Gear that fails because of how it was made is covered for two years. Normal wear, accidents and changes you make yourself aren't covered.</p><h2>What do you need?</h2>${list(["Your order number", "A short note about the problem", "A clear photo if something is damaged"])}<h2>How long does it take?</h2><p>Most requests take about five working days. If we need to inspect the item, we'll send you a prepaid label. Repairs usually take two to three weeks, and we'll let you know at each step. If a repair isn't possible, we'll offer a replacement or your money back.</p><p>Still stuck? ${link("/contact", "Contact us")} and we'll help.</p>`;
  }
  if (p.startsWith("/brands/")) return `${h1}<p>${esc(label(page))} makes simple, sturdy outdoor gear that's easy to repair. Everything we stock from this made-up brand comes with our own two-year warranty.</p><h2>What do we stock?</h2>${more("Related guides", related(page, 5))}`;

  const section = (s: Copy["sections"][number], i: number) => `<section><h2>${esc(s.heading)}</h2>${s.text.length > 3 ? `<p>${esc(s.text.slice(0, 2).join(" "))}</p>${list(s.text.slice(2).map(esc))}` : `<p>${esc(s.text.join(" "))}</p>`}${s.list ? list(s.list.map(esc)) : ""}${i === 1 ? image(2, skipAlt ? null : `${capital(page.subject)} on the trail`) : ""}</section>`;
  const table = copy.table ? `<section><h2>At a glance</h2><table><thead><tr>${copy.table.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${copy.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></section>` : "";
  const links = related(page, 7), shelf = SHELVES.find((s) => s.path === p);
  const inText = links[0] ? `<p>For more on this, read ${link(links[0].path, label(links[0]))}${links[1] ? ` or ${link(links[1].path, label(links[1]))}` : ""}.</p>` : "";
  const products = shelf ? `<section><h2>Products in ${esc(shelf.name.toLowerCase())}</h2>${list(shelf.nouns.map((n, i) => (page.host === "example.com" && i === 0 && REDIRECTS[`/shop/${slug(n)}`] ? link(`/shop/${slug(n)}`, capital(n)) : link(`/gear/reviews/${slug(n)}`, capital(n)))))}</section><p>${link(`${shelf.path}?sort=price`, "Sort by price")}</p>` : "";
  const gear = p === "/gear" ? `<section><h2>All sections</h2>${list(SHELVES.map((s) => link(s.path, s.name)))}</section>${more("Compare", pagesOf(page.host).filter((x) => x.path.startsWith("/gear/compare/")))}` : "";
  const part = SERIES.includes(p) ? nextInSeries(page) : undefined, nextPart = part ? `<p>Next in this series: ${link(part, capital(part.split("/").pop()!.replace(/-/g, " ")))}.</p>` : "";
  if (style) {
    const body = copy.sections.map(section).join(""), asked = copy.faq.map(([q, a]) => (style.flat ? `<div class="question">${esc(q)}</div><p>${esc(a)}</p>` : `<h3>${esc(q)}</h3><p>${esc(a)}</p>`)).join("");
    const by = [style.author && `By ${esc(style.author)}.`, style.date && `Updated <time datetime="${style.date}">${style.date}</time>.`].filter(Boolean).join(" ");
    // Only headings, divs and tables are added or moved. A list becomes numbered steps, with the same items in the same order.
    return `${h1}${introOf(page, style.late)}<p class="lead">${esc(copy.lead)}</p>${image(1, skipAlt ? null : capital(page.subject))}${style.tableFirst ? table : ""}${style.steps ? body.replace("<ul>", "<ol>").replace("</ul>", "</ol>") : body}${inText}${style.tableFirst ? "" : table}${style.measured ? measuredOf(page) : ""}
<section>${style.flat ? '<div class="part">Questions people ask</div>' : "<h2>Questions people ask</h2>"}${asked}</section>${nextPart}${broken}${style.detail ? detailOf(page) : ""}${more("Read next", links.slice(2))}${by ? `
<p class="by">${by}</p>` : ""}`;
  }
  const buy = /^\/(products|gear\/reviews)\//.test(p) ? `<p class="price">$${39 + Math.floor(seeded(`price ${page.subject}`) * 260)}.00, with free returns for 60 days.</p>` : "";
  return `${h1}<p class="lead">${esc(copy.lead)}</p>${buy}${image(1, skipAlt ? null : capital(page.subject))}${second}${products}${gear}${copy.sections.map(section).join("")}${inText}${table}
<section><h2>Questions people ask</h2>${copy.faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join("")}</section>${nextPart}${broken}${more("Read next", links.slice(2))}
<p class="by">By ${esc(page.host.endsWith("example.com") ? MEMBER.name : "the editors")}. Updated <time datetime="${dateOf(page)}">${dateOf(page)}</time>.</p>`;
}

function titleOf(page: SitePage): string {
  if (has(PROBLEMS.noTitle, page) || (has(FORMER_NO_TITLE, page) && daysAgo() > FIXED.missingTitles)) return "";
  if (page.path === "/stores" || page.path === "/outlet") return page.path === "/stores" ? "Stores" : "Outlet";
  if (page.host === "example.com" && page.path.startsWith("/guides/choosing-") && share("long", page.path.replace(/-copy$/, ""), 0.25, 0.5)) return `${page.title} for hiking, camping, backpacking and everything in between`;
  // Every buying guide, and every review, had the same title until its template was fixed.
  if (page.host === "example.com" && page.path.startsWith("/guides/choosing-") && daysAgo() > FIXED.guideTitles) return "Buying guide | Example Outdoors";
  if (page.host === "example.com" && page.path.startsWith("/gear/reviews/") && daysAgo() > FIXED.reviewTitles) return "Gear reviews | Example Outdoors";
  const full = `${page.title} | ${siteName(page.host)}`;
  return full.length <= 60 && page.path !== "/" ? full : page.title;
}

/** `varied` is only false in tests, to compare a cited page with how it was without its own style. */
export function renderPage(page: SitePage, varied = true): string {
  // The two copies say exactly what the originals say, which is the problem.
  const original = page.reason === "duplicate" ? (findPage(page.host, page.path.replace(/-copy$/, "")) ?? page) : page;
  const copy = copyFor(original), url = urlOf(page), title = titleOf(page), own = page.host === "example.com", [colour] = iconFor(page.host);
  const description = page.path.startsWith("/brands/") ? "Simple, sturdy outdoor gear from a brand we trust, with free returns." : own && share("description", original.path, 0.1, 0.24) && page.path !== "/" ? "" : page.path === "/" ? `${siteName(page.host)}: honest outdoor gear guides, reviews and advice for hiking, camping and trail running.` : copy.description.slice(0, 158);
  const canonical = has(PROBLEMS.noCanonical, page) ? "" : own && PROBLEMS.canonicalElsewhere[page.path] ? `https://${page.host}${PROBLEMS.canonicalElsewhere[page.path]}` : own && PROBLEMS.canonicalBroken[page.path] ? `https://${page.host}${PROBLEMS.canonicalBroken[page.path]}` : url.split("?")[0];
  const social = !has(PROBLEMS.noSocialTags, page), style = varied ? citedStyle(page) : null, author = style ? style.author : own || page.host.endsWith("example.com") ? MEMBER.name : "The editors";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${!title ? "" : has(SCRIPTED.title, page) ? `<title id="page-title"></title>${afterScripts("page-title", esc(title))}` : `<title>${esc(title)}</title>`}
${description ? `<meta name="description" content="${esc(description)}">` : ""}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}
${page.reason === "noindex" ? `<meta name="robots" content="noindex, follow">` : ""}
${NO_ICON.has(siteOf(page.host)) ? "" : `<link rel="icon" type="image/svg+xml" sizes="64x64" href="/favicon.svg">`}
<link rel="alternate" type="application/rss+xml" title="${esc(siteName(page.host))}" href="/feed">
${social ? `<meta property="og:type" content="${page.path === "/" ? "website" : "article"}"><meta property="og:title" content="${esc(page.title)}"><meta property="og:image" content="https://${page.host}/images/share-1.svg"><meta property="og:site_name" content="${esc(siteName(page.host))}"><meta name="twitter:card" content="summary_large_image">` : ""}
${page.path === "/" || /^\/(help|tags|stores|brands|contact)/.test(page.path) || !author ? "" : `<meta name="author" content="${esc(author)}">`}
${schema(page, copy, style).map((s) => `<script type="application/ld+json">${JSON.stringify(s).replace(/</g, "\\u003c")}</script>`).join("\n")}
<style>:root{--brand:${colour};--ink:#1f2a24;--soft:#f4f7f2;--line:#d9e2da;--accent:#d97b29}body{margin:0;font:16px/1.6 "Nunito Sans",system-ui,sans-serif;color:#1f2a24;background:#ffffff}h1,h2,h3{font-family:"Fraunces",Georgia,serif;color:${colour}}header,footer{background:#f4f7f2;border-bottom:1px solid #d9e2da;padding:16px}a{color:${colour}}main{max-width:720px;margin:0 auto;padding:24px 16px}img{max-width:100%;height:auto;border-radius:12px}.price{color:#d97b29;font-weight:600}.button{background:${colour};color:#ffffff;border-radius:8px;padding:10px 16px}</style>
</head>
<body>
<header><a href="/"><img src="/logo.svg" width="32" height="32" alt="${esc(siteName(page.host))} logo"></a><nav>${navOf(page.host).map(([words, href]) => link(href, words)).join(" ")}</nav></header>
<main>
${main(original, copy, style)}
</main>
<footer><p>${esc(siteName(page.host))} is a made-up site for RanknestAI's demo mode.</p><nav>${link("/", "Home")} ${own && daysAgo() > FIXED.footerLink ? `${link("/sale/camping-tent-2024", "Summer sale")} ` : ""}${findPage(page.host, "/help/warranty") ? `${link("/help/warranty", "Warranty")} ${link("/help/returns", "Returns")} ${link("/contact", "Contact")}` : link("/about", "About")}</nav></footer>
</body>
</html>`;
}

/* ── the other files ─────────────────────────────────────────────────────── */

const urlset = (pages: SitePage[]) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `<url><loc>${esc(urlOf(p))}</loc><lastmod>${dateOf(p)}</lastmod></url>`).join("\n")}\n</urlset>\n`;

function robots(host: string): string {
  const map = `Sitemap: https://${host}/sitemap.xml\n`;
  // example.com keeps one AI training crawler out, which the audit points out.
  if (host === "example.com") {
    const blocked = ["GPTBot", ...(daysAgo() > FIXED.perplexityAllowed ? ["PerplexityBot"] : []), ...(daysAgo() > FIXED.chatgptAllowed ? ["OAI-SearchBot"] : [])];
    return `User-agent: *\nDisallow: /search/\nDisallow: /cart\n\n${blocked.map((bot) => `User-agent: ${bot}\nDisallow: /\n\n`).join("")}${map}`;
  }
  if (host === NAMES_US) return `User-agent: *\nDisallow: /cart\n\nUser-agent: RanknestAIBot\nDisallow: /\n\n${map}`;
  return `User-agent: *\nDisallow: ${host === CLOSED ? "/" : "/cart"}\n\n${map}`;
}

function llms(): string {
  const pick = (start: string, n: number) => pagesOf("example.com").filter((p) => p.path.startsWith(start) && p.reason === "live").slice(0, n).map((p) => `- [${label(p)}](${urlOf(p)}): ${copyFor(p).description}`).join("\n");
  return `# Example Outdoors\n\n> Outdoor gear guides, reviews and a shop for hiking, camping and trail running.\n\n## Guides\n\n${pick("/guides/", 12)}\n\n## Blog\n\n${pick("/blog/", 12)}\n\n## Gear\n\n${pick("/gear/", 10)}\n`;
}

const HTML = "text/html; charset=utf-8";
const errorPage = (status: number, host: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${status === 404 ? "Page not found" : "Something went wrong"}</title></head><body><main><h1>${status === 404 ? "We can't find that page" : "Something went wrong"}</h1><p><a href="https://${host}/">Go to the home page</a></p></main></body></html>`;

async function website(req: SampleRequest): Promise<Response | undefined> {
  const host = siteOf(req.url.hostname), path = req.url.pathname;
  if (req.method !== "GET" && req.method !== "HEAD") return text(errorPage(405, host), HTML, 405, { allow: "GET, HEAD" });
  // www. and plain http both lead to the main address.
  if (req.url.hostname !== host || req.url.protocol === "http:") return new Response(null, { status: 301, headers: { location: `https://${host}${path}${req.url.search}` } });
  const ago = daysAgo(), headers: Record<string, string> = { ...(host === "example.com" && ago > FIXED.httpsOnly ? {} : { "strict-transport-security": "max-age=31536000" }), "cache-control": "public, max-age=600" };
  if (path === "/robots.txt") return text(robots(host), "text/plain; charset=utf-8", 200, headers);
  if (path === "/llms.txt" && host === "example.com" && ago <= FIXED.llmsAdded) return text(llms(), "text/plain; charset=utf-8", 200, headers);
  if (/^\/(favicon\.(svg|ico)|apple-touch-icon\.png)$/.test(path)) return NO_ICON.has(host) ? text("Not found", "text/plain", 404) : text(iconSvg(host), "image/svg+xml", 200, headers);
  if (path === "/logo.svg") return text(iconSvg(host, 256), "image/svg+xml", 200, headers);
  const image = /^\/images\/([a-z0-9-]{1,80})\.svg$/.exec(path);
  if (image) return text(Buffer.from(picture(`${host} ${image[1]}`, 800, 450).split(",")[1], "base64").toString("utf8"), "image/svg+xml", 200, headers);
  const maps = sitemapsOf(host, ago);
  if (path === "/sitemap.xml" && maps.length > 1) {
    return text(`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${maps.map((m) => `<sitemap><loc>https://${host}${m.path}</loc><lastmod>${m.pages.map(dateOf).sort().at(-1)}</lastmod></sitemap>`).join("\n")}\n</sitemapindex>\n`, "application/xml; charset=utf-8", 200, headers);
  }
  const map = maps.find((m) => m.path === path);
  if (map) return text(urlset(map.pages), "application/xml; charset=utf-8", 200, headers);

  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (host === "example.com" && REDIRECTS[clean]) return new Response(null, { status: 301, headers: { ...headers, location: REDIRECTS[clean] } });
  if (clean !== path) return new Response(null, { status: 301, headers: { ...headers, location: `${clean}${req.url.search}` } });
  // Sorting is the only part of a page's query that makes another page. Anything else, such as a tracking tag, doesn't.
  const page = findPage(host, req.url.searchParams.has("sort") ? `${path}?sort=${req.url.searchParams.get("sort")}` : path);
  if (!page || page.reason === "gone" || !existed(page, ago)) return text(errorPage(404, host), HTML, 404, headers);
  if (page.reason === "failed" || (host === "example.com" && page.path.startsWith("/gear/compare/") && ago > FIXED.compareErrors)) return text(errorPage(500, host), HTML, 500, headers);
  if (has(PROBLEMS.slow, page)) await new Promise((done) => setTimeout(done, 1700));
  const cited = citedStyle(page), changed = cited ? cited.date : dateOf(page);
  return text(renderPage(page), HTML, 200, { ...headers, ...(changed ? { "last-modified": new Date(changed).toUTCString() } : {}) });
}

export const services: SampleService[] = [{ name: "Made-up websites", match: (host) => isSampleSite(host), handle: website }];
