/** Search result pages: Google, Bing, Yahoo, Baidu, Google AI Mode, Google News, YouTube and Amazon. */
import { sampleNow, seeded } from "../../world";
import { askedAbout, capitalise, topicFor } from "../ai/topics";
import { picture } from "../ai/images";
import { answerFor, numbered, partMarkdown, plain } from "./answers";
import { ago, grownSince, today, wave } from "./drift";
import { featuresOf, intentOf, keywordFacts, normal, relatedTo, type Market } from "./keywords";
import { stamp, type Payload } from "./envelope";
import { locationCode } from "./places";
import { nameOf, resultsFor, siteSize } from "./sites";
import { aboutVideo, cutShort, transcript, videoId } from "./videos";

type Item = Record<string, unknown>;
const round = (n: number): number => Math.round(n);

export const header = (keyword: string, market: Market, se: string, type: string): Item => ({
  keyword, type, se_domain: `${se}.com`, location_code: locationCode(market.location), language_code: market.language, datetime: stamp(sampleNow()), spell: null,
});

/**
 * The AI Overview block, with its own citations. As in real replies, a part's heading is only in its `title`, and
 * the whole answer's markdown has "### Heading". The app shows a part's title above its markdown.
 */
export function overviewItem(keyword: string, market: Market): Item {
  const a = answerFor(keyword, "ai_overview", market.language), mark = numbered(a);
  const ref = (i: number): Item => ({ type: "ai_overview_reference", position: "right", source: a.sources[i].site, domain: a.sources[i].domain, url: a.sources[i].url, title: a.sources[i].title, text: a.sources[i].text });
  return {
    type: "ai_overview", position: "left", asynchronous_ai_overview: false,
    markdown: a.parts.map((p) => partMarkdown(p, mark)).join("\n\n"),
    items: a.parts.map((p) => ({ type: "ai_overview_element", position: "left", title: p.heading || null, text: plain(partMarkdown({ ...p, heading: "" })), markdown: partMarkdown({ ...p, heading: "" }, mark), links: null, images: null, references: p.cites.map(ref) })),
    references: a.sources.map((_, i) => ref(i)),
  };
}

const organicItem = (r: ReturnType<typeof resultsFor>[number], keyword: string, snippetAt: number | null): Item => ({
  type: "organic", rank_group: r.position, position: "left", domain: r.domain, website_name: r.site, title: r.title, url: r.url,
  breadcrumb: `https://${r.domain} › ${r.url.split("/").slice(3, -1).join(" › ") || "guide"}`, description: r.description,
  is_featured_snippet: r.position === snippetAt, is_video: false, is_image: false, is_malicious: false, is_web_story: false, highlighted: normal(keyword).split(" ").slice(0, 3),
  rating: seeded(`rating|${r.url}`) < 0.3 && intentOf(keyword) !== "informational" ? { rating_type: "Max5", value: Math.round((4 + seeded(`stars|${r.url}`) * 0.9) * 10) / 10, votes_count: 12 + round(seeded(`votes|${r.url}`) * 480), rating_max: 5 } : null,
  backlinks_info: { referring_domains: round(siteSize(r.domain).domains * (0.01 + seeded(`rd|${r.url}`) * 0.06)), backlinks: round(siteSize(r.domain).backlinks * 0.01) },
});

/** The organic endpoints. Other engines show fewer blocks, and order the same sites a little differently. */
export function organic(engine: string, keyword: string, market: Market, depth: number): Item | null {
  if (/^(no results|zzz+)$/i.test(keyword.trim())) return null;
  // Like an AI answer, a long question gets results for its subject, so its instructions aren't in any page's title or address.
  const google = engine === "google", k = normal(askedAbout(keyword)), features = featuresOf(k);
  let results = resultsFor(k, Math.max(10, Math.min(100, depth)));
  if (!google) {
    const moved = [...results].sort((a, b) => a.position + seeded(`${engine}|${k}|${a.url}`) * 3 - (b.position + seeded(`${engine}|${k}|${b.url}`) * 3));
    results = moved.map((r, i) => ({ ...r, position: i + 1 }));
  }
  const snippetAt = google && /^(how|what|why)/.test(k) && seeded(`snippet-at|${k}`) < 0.5 ? 1 : null;
  const related = relatedTo(k, market.language).slice(0, 8), topic = topicFor(k);
  const block: Record<string, () => Item> = {
    ai_overview: () => overviewItem(keyword, market),
    paid: () => ({ type: "paid", title: `${capitalise(topic.name)} on sale`, domain: "gearlist.example", url: "https://gearlist.example/offers", description: "Compare sizes, prices and delivery times.", website_name: nameOf("gearlist.example") }),
    people_also_ask: () => ({ type: "people_also_ask", items: topic.faq.map(([q, a], i) => ({ type: "people_also_ask_element", title: q, seed_question: null, expanded_element: [{ type: "people_also_ask_expanded_element", featured_title: null, url: results[i]?.url, domain: results[i]?.domain, title: results[i]?.title, description: a }] })) }),
    video: () => ({ type: "video", items: [1, 2, 3].map((n) => ({ type: "video_element", source: "YouTube", title: `${capitalise(k)}, part ${n}`, url: `https://www.youtube.com/watch?v=${videoId(`${capitalise(k)}, part ${n}`)}` })) }),
    images: () => ({ type: "images", title: `Images for ${k}`, items: results.slice(0, 4).map((r) => ({ type: "images_element", alt: r.title, url: r.url })) }),
    popular_products: () => ({ type: "popular_products", title: "Popular products", items: topic.options.slice(0, 3).map(([name], i) => ({ type: "popular_products_element", title: name, seller: "Gear List", price: { current: 60 + i * 35, currency: "USD" } })) }),
    local_pack: () => ({ type: "local_pack", title: `${capitalise(topic.name)} shop`, domain: "localtrails.example", url: "https://localtrails.example/shops", description: "Open today" }),
    discussions_and_forums: () => ({ type: "discussions_and_forums", items: [{ type: "discussions_and_forums_element", title: `What do you think about ${k}?`, url: `https://hikeforum.example/threads/${k.replace(/[^a-z0-9]+/g, "-")}`, domain: "hikeforum.example", source: "Hike Forum", posts_count: 12 + round(seeded(`posts|${k}`) * 60) }] }),
    related_searches: () => ({ type: "related_searches", items: related }),
  };
  const shown = google ? features : features.filter((f) => ["organic", "images", "video", "related_searches", "paid"].includes(f));
  const items: Item[] = [];
  const before: string[] = shown.filter((f) => f === "paid" || f === "ai_overview"), end: string[] = shown.filter((f) => f === "related_searches");
  const middle = shown.filter((f) => f !== "organic" && !before.includes(f) && !end.includes(f));
  for (const f of before) items.push(block[f]());
  results.forEach((r, i) => {
    items.push(organicItem(r, k, snippetAt));
    if (i % 2 === 0 && middle.length) items.push(block[middle.shift()!]());
  });
  for (const f of [...middle, ...end]) items.push(block[f]());
  items.forEach((item, i) => { item.rank_absolute = i + 1; item.rank_group ??= 1; item.position ??= "left"; });
  const count = keywordFacts(k, market).volume * 900 + round(seeded(`count|${engine}|${k}`) * 4_000_000);
  return {
    ...header(keyword, market, engine, "organic"), check_url: `https://www.${engine}.com/search?q=${encodeURIComponent(keyword)}`,
    refinement_chips: null, item_types: [...new Set(items.map((i) => i.type))], se_results_count: count, pages_count: Math.ceil(results.length / 10), items_count: items.length, items,
  };
}

/** Google AI Mode: one answer, with its blocks, sources, products, ads and follow-ups. */
export function aiMode(keyword: string, market: Market): Item | null {
  if (/^(no results|zzz+)$/i.test(keyword.trim())) return null;
  const k = normal(askedAbout(keyword)), a = answerFor(keyword, "ai_mode", market.language), mark = numbered(a), intent = intentOf(k);
  const ref = (i: number): Item => ({ type: "ai_overview_reference", source: a.sources[i].site, domain: a.sources[i].domain, url: a.sources[i].url, title: a.sources[i].title, text: a.sources[i].text });
  const items: Item[] = a.parts.map((p) => ({ type: "ai_overview_element", title: p.heading || null, text: plain(partMarkdown({ ...p, heading: "" })), markdown: partMarkdown({ ...p, heading: "" }, mark), references: p.cites.map(ref), links: null, images: null }));
  const topic = topicFor(k);
  if (a.table) {
    const md = [a.table.header, a.table.header.map(() => "---"), ...a.table.rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
    items.splice(Math.min(2, items.length), 0, { type: "ai_overview_table_element", markdown: md, table: { table_element: "table_element", table_header: a.table.header, table_content: a.table.rows }, references: [ref(Math.min(1, a.sources.length - 1))] });
  }
  if (market.language.startsWith("en") && (intent === "commercial" || intent === "transactional")) {
    items.push({
      type: "ai_overview_shopping", title: "Options to compare", markdown: topic.options.map(([n, best]) => `- **${n}**: ${best}`).join("\n"),
      items: topic.options.slice(0, 3).map(([n], i) => {
        const price = 45 + round(seeded(`price|${k}|${n}`) * 160);
        return { type: "ai_overview_shopping_element", title: `${n} (sample product)`, url: "https://gearlist.example/products", domain: "gearlist.example", seller: "Gear List", marketplace: null, image_url: null, snippet: topic.options[i][1], price: { current: price, regular: null, max_value: null, currency: "USD", is_price_range: false, displayed_price: `$${price}.00` }, rating: { rating_type: "Max5", value: 4.3, votes_count: 120 + i * 40, rating_max: 5 } };
      }),
    });
    if (seeded(`ads|${k}`) < 0.5) {
      items.push({ type: "ai_overview_paid", text: "Sponsored", markdown: "", items: [{ type: "ai_overview_paid_element", title: `${capitalise(topic.name)} offers`, url: "https://gearlist.example/offers", domain: "gearlist.example", website_name: "Gear List", breadcrumb: "https://gearlist.example › offers", snippet: "Compare sizes and prices.", images: null }] });
    }
  }
  const overview: Item = { type: "ai_overview", rank_group: 1, rank_absolute: 1, position: "left", markdown: a.parts.map((p) => partMarkdown(p, mark)).join("\n\n"), items, references: a.sources.map((_, i) => ref(i)) };
  return {
    ...header(keyword, market, "google", "ai_mode"), check_url: `https://www.google.com/search?q=${encodeURIComponent(keyword)}&udm=50`,
    refinement_chips: { type: "refinement_chips", items: a.fanOut.slice(0, 4).map((q) => ({ type: "refinement_chips_element", title: capitalise(q), url: `https://www.google.com/search?q=${encodeURIComponent(q)}&udm=50`, domain: "www.google.com", options: null })) },
    item_types: ["ai_overview"], items_count: 1, items: [overview],
  };
}

/* ───────────────────────────── YouTube, Amazon and Google News ───────────────────────────── */

const CHANNELS = ["Trail Review", "Camp Notes", "Run Lab", "Outdoor Lab", "Pack Light", "Summit Notes", "Gear Notes", "Hikers Digest"];

/** YouTube results. Their thumbnails are drawn here and sent inside the reply, so no image is loaded from the web. */
export async function youtube(keyword: string, market: Market, depth: number): Promise<Item> {
  const k = normal(keyword), topic = topicFor(k), titles = [topic.title, `${capitalise(k)} for beginners`, `${capitalise(k)}: 5 things to check`, `I tested ${topic.name.replace(/^how to /, "how you ")}`, `${capitalise(k)} in 10 minutes`, `Common mistakes with ${topic.name.replace(/^how to .*/, "this job")}`, `${capitalise(k)} on a budget`, `${capitalise(k)}: your questions answered`];
  const count = Math.max(1, Math.min(20, depth));
  const items = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const r = seeded(`yt|${k}|${i}`), title = i < titles.length ? titles[i] : `${titles[i % titles.length]} (part ${Math.floor(i / titles.length) + 1})`;
    const id = videoId(title), channel = CHANNELS[Math.floor(seeded(`channel|${k}|${i}`) * CHANNELS.length)], seconds = r < 0.15 ? 30 + round(r * 200) : 240 + round(r * 900), // Videos keep the same publish date, so they get older.
    days = Math.max(1, 4 + round(seeded(`age|${k}|${i}`) * 700) - ago());
    const png = await picture({ prompt: title, width: 320, height: 180, headline: title.split(" ").slice(0, 5).join(" "), seed: `${k}|${i}` });
    return {
      type: "youtube_video", rank_group: i + 1, rank_absolute: i + 1, block_rank: 1, block_name: null, title, url: `https://www.youtube.com/watch?v=${id}`, video_id: id,
      thumbnail_url: `data:image/png;base64,${png.toString("base64")}`, channel_id: `sample-${channel.toLowerCase().replace(/\W+/g, "-")}`, channel_name: channel, channel_url: `https://www.youtube.com/@sample-${channel.toLowerCase().replace(/\W+/g, "-")}`, channel_logo: null,
      description: topic.sections[i % topic.sections.length].text.slice(0, 2).join(" "), badges: null, is_live: false, is_shorts: seconds < 61, is_movie: false, highlighted: null,
      views_count: round((1500 + seeded(`views|${k}|${i}`) ** 3 * 900_000) * grownSince(`views|${k}|${i}`, 0.09, 0)), publication_date: days < 30 ? `${days} days ago` : days < 365 ? `${Math.floor(days / 30)} months ago` : `${Math.floor(days / 365)} years ago`.replace(/^1 years/, "1 year"),
      timestamp: stamp(new Date(sampleNow().getTime() - days * 86_400_000)), duration_time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`, duration_time_seconds: seconds,
    };
  }));
  return { ...header(keyword, market, "youtube", "organic"), check_url: `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}`, item_types: ["youtube_video"], se_results_count: 120_000, items_count: items.length, items };
}

export function videoInfo(id: string): Item | null {
  if (cutShort(id)) return null;
  const { topic, title } = aboutVideo(id);
  return { type: "video_info", se_domain: "youtube.com", video_id: id, datetime: stamp(sampleNow()), items_count: 1, items: [{ type: "youtube_video_info", rank_group: 1, video_id: id, title, description: topic.short, channel_name: "Camp Notes", views_count: 18400, likes_count: 640, comments_count: 72, duration_time_seconds: 540, category: "Sports" }] };
}

export function videoSubtitles(id: string): Item | null {
  if (cutShort(id)) return null;
  const lines = transcript(id);
  return { type: "video_subtitles", video_id: id, datetime: stamp(sampleNow()), origin_language: "en", items_count: lines.length, items: lines.map((text, i) => ({ type: "youtube_subtitles", rank_group: i + 1, text, start_time: i * 6, end_time: i * 6 + 5, duration_time: 5 })) };
}

export async function amazon(keyword: string, market: Market, depth: number): Promise<Item> {
  const k = normal(keyword), topic = topicFor(k), count = Math.max(1, Math.min(40, depth));
  const items: Item[] = await Promise.all(Array.from({ length: count }, async (_, i): Promise<Item> => {
    const [name, best] = topic.options[i % topic.options.length], r = (n: string) => seeded(`amazon|${n}|${k}|${i}`), price = Math.round((18 + r("price") * 190) * (1 + 0.06 * wave(`price|${k}|${i}`, today(), 10)) * 100) / 100;
    const png = i < 12 ? await picture({ prompt: `${k} product`, width: 200, height: 200, seed: `amazon|${k}|${i}` }) : null;
    return {
      type: i === 2 || i === 9 ? "amazon_paid" : "amazon_serp", rank_group: i + 1, rank_absolute: i + 1, domain: "www.amazon.com", title: `Sample ${topic.name.replace(/^(how to|what to) .*/, "outdoor kit")}, ${name.toLowerCase()} (${best.toLowerCase()})`,
      url: `https://www.amazon.com/dp/SAMPLE${String(i + 1).padStart(4, "0")}`, asin: `SAMPLE${String(i + 1).padStart(4, "0")}`, data_asin: `SAMPLE${String(i + 1).padStart(4, "0")}`, image_url: png ? `data:image/png;base64,${png.toString("base64")}` : null,
      price_from: price, price_to: null, currency: "USD", special_offers: null, is_best_seller: i === 1, is_amazon_choice: i === 0, bought_past_month: 50 * Math.ceil(r("bought") * 30),
      rating: { rating_type: "Max5", value: Math.round((3.8 + r("stars")) * 10) / 10, votes_count: round((20 + r("votes") * 4200) * grownSince(`votes|${k}|${i}`, 0.04, 0)), rating_max: 5 },
    };
  }));
  items.push({ type: "related_searches", rank_group: 1, rank_absolute: items.length + 1, items: relatedTo(k).slice(0, 6) });
  return { ...header(keyword, market, "amazon", "products"), check_url: `https://www.amazon.com/s?k=${encodeURIComponent(keyword)}`, item_types: ["amazon_serp", "amazon_paid", "related_searches"], se_results_count: 4000, items_count: items.length, items };
}

const OUTLETS = ["outsideweekly.example", "hikersdigest.example", "outdoorlab.example", "summitnotes.example", "ridgeblog.example", "gearnotes.example"];

/** Google News. It keeps to the time limit asked for, and dates move with today. */
export function news(keyword: string, market: Market, data: Payload): Item {
  const k = normal(keyword), tbs = String(data.search_param ?? ""), depth = Math.min(200, Math.max(10, Number(data.depth) || 10)), subject = capitalise(topicFor(k).name);
  const hours = /qdr:h/.test(tbs) ? 1 : /qdr:d/.test(tbs) ? 24 : /qdr:w/.test(tbs) ? 168 : /qdr:m/.test(tbs) ? 720 : /qdr:y/.test(tbs) ? 8760 : 2160;
  const titles = [`${subject}: what's new this season`, `A beginner's guide to ${k}`, `Why more people are asking about ${k}`, `${subject}: five questions answered`, `How to save money on ${k}`, `${subject}: what our testers learned`, `The small changes coming to ${k}`, `${subject} explained in plain words`, `What to know about ${k} before you buy`, `Readers share their tips on ${k}`, `${subject}: the checklist to keep`, `${subject}: the mistakes people make most`];
  const total = Math.min(depth, hours === 1 ? 4 : hours === 24 ? 14 : 24);
  let items = Array.from({ length: total }, (_, i) => {
    const minutes = Math.max(6, Math.round(seeded(`news|${k}|${hours}|${i}|${today()}`) ** 1.6 * hours * 58)), domain = OUTLETS[(i + Math.floor(seeded(`outlet|${k}`) * 6)) % OUTLETS.length];
    // Different stories lead each day.
    const n = (i + today()) % titles.length, title = i < titles.length ? titles[n] : `${titles[n]}: part ${Math.floor(i / titles.length) + 1}`;
    const when = minutes < 60 ? `${minutes} minutes ago` : minutes < 2880 ? `${Math.round(minutes / 60)} hours ago` : `${Math.round(minutes / 1440)} days ago`;
    return { type: "news_search", domain, title, url: `https://${domain}/news/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`, image_url: null, snippet: topicFor(k).sections[i % 5].text[0], time_published: when, source: nameOf(domain), date: when.replace("1 hours", "1 hour"), timestamp: stamp(new Date(sampleNow().getTime() - minutes * 60_000)), minutes };
  });
  if (/sbd:1/.test(tbs)) items = items.sort((a, b) => a.minutes - b.minutes);
  const rows = items.map(({ minutes: _minutes, ...item }, i) => ({ ...item, rank_group: i + 1, rank_absolute: i + 1 }));
  return { ...header(keyword, market, "google", "news"), check_url: `https://www.google.com/search?q=${encodeURIComponent(keyword)}&tbm=nws`, item_types: ["news_search"], se_results_count: 9000, items_count: rows.length, items: rows };
}
