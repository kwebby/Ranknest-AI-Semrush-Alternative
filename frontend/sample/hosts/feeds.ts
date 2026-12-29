/**
 * Google Trends, YouTube (its API, feeds, pages and thumbnails) and each made-up site's news feed. Every
 * headline, channel and video is made up, and pictures are data: addresses, so showing one never contacts
 * another site. News search results come from DataForSEO, which is in dataforseo.ts.
 */
import { escapeXml as esc, googleError, json, picture, text } from "../reply";
import { capital, isSampleSite, pagesOf, siteName, siteOf, slug, urlOf } from "../site";
import type { SampleRequest, SampleService } from "../types";
import { SAMPLE_KEY, seeded } from "../world";
import { topicFor } from "./ai/topics";

const MINUTE = 60_000;
/** Counted back from the start of this hour, so an item keeps its time for a while between reloads. */
const ago = (minutes: number) => new Date(Math.floor(Date.now() / (60 * MINUTE)) * 60 * MINUTE - minutes * MINUTE);
const XML = "application/rss+xml; charset=utf-8";

/* ── Google Trends ───────────────────────────────────────────────────────── */

type Topic = [title: string, searches: number, hours: number, site: string];
const TOPICS: Topic[] = [
  ["first snow forecast", 100000, 4, "weatherdesk.example"], ["meteor shower tonight", 100000, 7, "outsideweekly.example"], ["power outage map", 50000, 5, "mountainradio.example"], ["ski season opening dates", 50000, 10, "trailreview.example"],
  ["national park reservations", 20000, 5, "parksguide.example"], ["winter solstice hikes", 20000, 9, "wildroutes.example"], ["frost warning", 20000, 8, "weatherdesk.example"], ["snow tires or chains", 20000, 11, "hikersdigest.example"],
  ["how to layer for cold weather", 10000, 4, "outdoorclass.example"], ["tent sale", 10000, 6, "gearnotes.example"], ["trail closures near me", 10000, 7, "localtrails.example"], ["hand warmers", 10000, 9, "gearnotes.example"],
  ["best time to see the northern lights", 10000, 12, "outsideweekly.example"], ["avalanche forecast", 5000, 4, "mountainradio.example"], ["winter camping checklist", 5000, 5, "campnotes.example"], ["ice on windshield", 5000, 6, "weatherdesk.example"],
  ["hot chocolate recipe", 5000, 8, "campcooks.example"], ["sunset time today", 5000, 10, "dayhikers.example"], ["road conditions", 2000, 3, "mountainradio.example"], ["wool socks", 2000, 5, "footguide.example"],
  ["emergency kit for the car", 2000, 6, "packlist.example"], ["how cold is too cold to hike", 2000, 8, "hikeclub.example"], ["headlamp batteries", 2000, 11, "gearnotes.example"], ["snowshoe rental", 1000, 4, "northpath.example"],
  ["dry bag sizes", 1000, 6, "packlight.example"], ["boot dryer", 1000, 7, "shoedoctor.example"], ["thermos that stays hot", 1000, 9, "campcooks.example"], ["cabin heating tips", 1000, 10, "lakeside.example"],
];
const WHY: Record<string, [string, string][]> = {
  "first snow forecast": [["First snow reaches the northern passes tonight", "trailreview.example"], ["Which trails close after the first snow", "peakgear.example"], ["Road crews get ready for the first snow", "weatherdesk.example"]],
  "meteor shower tonight": [["Where to look for tonight's meteor shower", "outsideweekly.example"], ["Clear skies expected across most of the north", "weatherdesk.example"]],
  "power outage map": [["High winds cut power in two valleys", "mountainradio.example"]],
  "ski season opening dates": [["Ski areas move opening days forward after the forecast", "trailreview.example"], ["Three areas open a week early", "mountainradio.example"]],
  "national park reservations": [["Winter reservations open on Tuesday", "parksguide.example"]],
  "winter solstice hikes": [["Nine short hikes for the shortest day", "wildroutes.example"]],
  "frost warning": [["Frost expected in the valleys overnight", "weatherdesk.example"]],
  "trail closures near me": [["Seasonal gates that close this week", "localtrails.example"]],
};

function trends(geo: string): string {
  // Other countries have the same kind of topics, in another order and size.
  const home = geo === "US" || !geo, list = home ? TOPICS : TOPICS.map((t) => ({ t, at: seeded(`${geo} ${t[0]}`) })).sort((a, b) => a.at - b.at).slice(0, 18).map(({ t }, i): Topic => [t[0], [50000, 20000, 10000, 5000, 2000, 1000][Math.floor(i / 3)], t[2], t[3]]);
  const items = list.map(([title, searches, hours, site]) => {
    const stories = WHY[title] ?? [[`What to know about ${title}`, site] as [string, string]];
    return `<item><title>${esc(title)}</title><ht:approx_traffic>${searches}+</ht:approx_traffic><description></description><link>https://trends.google.com/trending/rss?geo=${esc(geo || "US")}</link><pubDate>${ago(hours * 60).toUTCString()}</pubDate><ht:picture>${picture(title, 320, 200)}</ht:picture><ht:picture_source>${esc(siteName(stories[0][1]))}</ht:picture_source>${stories.map(([headline, host]) => `<ht:news_item><ht:news_item_title>${esc(headline)}</ht:news_item_title><ht:news_item_snippet></ht:news_item_snippet><ht:news_item_url>https://${host}/news/${slug(headline)}</ht:news_item_url><ht:news_item_picture>${picture(headline, 320, 200)}</ht:news_item_picture><ht:news_item_source>${esc(siteName(host))}</ht:news_item_source></ht:news_item>`).join("")}</item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ht="https://trends.google.com/trending/rss" version="2.0"><channel><title>Daily Search Trends</title><description>Recent searches</description><link>https://trends.google.com/trending/rss?geo=${esc(geo || "US")}</link>${items.join("")}</channel></rss>`;
}

/* ── YouTube ─────────────────────────────────────────────────────────────── */

interface Video { id: string; title: string; channel: string; views: number; seconds: number; minutes: number; category: string; about: string }
const CATEGORIES: [string, string][] = [["19", "Travel & Events"], ["26", "Howto & Style"], ["28", "Science & Technology"], ["17", "Sports"], ["22", "People & Blogs"], ["27", "Education"]];
const VIDEOS: Video[] = ([
  ["I hiked 100 miles in the first snow", "Sample Trail Channel", 1240000, 872, 540, "19", "Five days, two storms and one very good stove."], ["Meteor shower, explained", "Sample Science", 980000, 221, 300, "28", "Where to look, and why it happens at the same time each year."],
  ["Ski season preview", "Sample Sports", 655000, 1337, 1800, "17", "What to expect from the snow this winter."], ["Waterproof your tent in 6 minutes", "Example Outdoors", 412000, 368, 1200, "26", "Clean it, find the worn seams, reseal them, then test it."],
  ["Testing 5 camping stoves in the cold", "Example Outdoors", 288000, 1130, 4320, "26", "One liter of water, five stoves and a windy ridge."], ["A quiet night in a winter tent", "Sample Trail Channel", 1600000, 3483, 8640, "19", "No talking, just wind and a warm sleeping bag."],
  ["How to walk on ice without falling", "Sample Trail Channel", 174000, 412, 2100, "26", "Short steps, flat feet and bent knees."], ["Why snow is white", "Sample Science", 530000, 305, 5200, "28", "Snow is made of clear ice, so why doesn't it look clear?"],
  ["Packing for a three-day trip", "Sample Trail Channel", 96000, 745, 12900, "19", "Every item, weighed on camera."], ["My worst campsite ever", "Sample Trail Channel", 238000, 611, 15800, "22", "What I should have checked on the map."],
  ["Boots or trail runners? Choose by load", "Example Outdoors", 143000, 498, 17300, "26", "Light pack: runners. Heavy pack: boots."], ["Wash a down sleeping bag at home", "Example Outdoors", 87000, 533, 20200, "26", "Five steps and one evening, without clumping the down."],
  ["Read a trail map in ten minutes", "Sample Map School", 61000, 602, 24500, "27", "Contour lines, scale and what the colors mean."], ["Three knots every camper needs", "Sample Map School", 305000, 287, 30200, "27", "One to tie down, one to join and one to adjust."],
  ["One-pot meals for cold nights", "Sample Camp Kitchen", 119000, 689, 9100, "26", "Four warm meals, and hardly any washing up."], ["Trail running on steep hills", "Sample Sports", 204000, 455, 21600, "17", "How to save your legs on the way up and down."],
  ["How a sleeping pad keeps you warm", "Sample Science", 78000, 342, 14400, "28", "What the R-value measures, and what it doesn't."], ["Family camping, first try", "Sample Family Trips", 152000, 934, 18700, "22", "What worked, what didn't, and what we'd leave at home."],
] as [string, string, number, number, number, string, string][]).map(([title, channel, views, seconds, minutes, category, about], i) => ({ id: `SAMPLE-not-a-real-video-${i + 1}`, title, channel, views, seconds, minutes, category, about }));

const duration = (s: number) => `PT${s >= 3600 ? `${Math.floor(s / 3600)}H` : ""}${Math.floor((s % 3600) / 60)}M${s % 60}S`;
const PER_PAGE = 24;

/** More videos about whatever was searched for, so every search finds something. */
function videosFor(q: string): Video[] {
  const words = q.toLowerCase().split(/\W+/).filter((w) => w.length > 2), known = VIDEOS.filter((v) => words.some((w) => `${v.title} ${v.about}`.toLowerCase().includes(w)));
  const subject = q.trim().slice(0, 60).toLowerCase(), topic = topicFor(subject);
  const ideas = [`${subject}: a beginner's guide`, `5 mistakes with ${subject}`, `${subject} explained in 5 minutes`, `What I'd tell a beginner about ${subject}`, `${subject}: step by step`, `Is it worth it? ${subject}`, `${subject}: your questions answered`, `A simple checklist for ${subject}`, `${subject} on a budget`, `How I got better at ${subject}`,
    ...topic.sections.map((s) => s.heading), ...topic.faq.map(([question]) => question), ...topic.keywords.map((k) => `${k}: what to know`), ...topic.mistakes.map((m) => `${m}: how to avoid it`)];
  const seen = new Set<string>(known.map((v) => v.id));
  return [...known, ...ideas.map((title, i): Video => ({
    id: `SAMPLE-not-a-real-video-${slug(title).slice(0, 48)}`, title: capital(title), channel: ["Sample Trail Channel", "Sample Map School", "Sample Camp Kitchen", "Example Outdoors", "Sample Family Trips"][i % 5],
    views: Math.round(Math.exp(6 + seeded(`views ${title}`) * 7)), seconds: 90 + Math.floor(seeded(`length ${title}`) * 1500), minutes: 400 + Math.floor(seeded(`age ${title}`) * 300000), category: CATEGORIES[i % 6][0], about: topic.sections[i % topic.sections.length].text[0],
  })).filter((v) => !seen.has(v.id) && seen.add(v.id))];
}
function findVideo(id: string): Video | undefined {
  const known = VIDEOS.find((v) => v.id === id);
  if (known || !/^SAMPLE-not-a-real-video-[a-z0-9-]{1,60}$/.test(id)) return known;
  const title = capital(id.replace("SAMPLE-not-a-real-video-", "").replace(/-/g, " "));
  return { id, title, channel: "Sample Trail Channel", views: Math.round(Math.exp(6 + seeded(`views ${title}`) * 7)), seconds: 90 + Math.floor(seeded(`length ${title}`) * 1500), minutes: 400 + Math.floor(seeded(`age ${title}`) * 300000), category: "26", about: topicFor(title).short };
}

function youtubeItem(v: Video, search: boolean) {
  const thumb = { url: picture(v.title, 480, 270), width: 480, height: 270 };
  const snippet = { title: v.title, description: v.about, channelTitle: v.channel, channelId: `SAMPLE-${slug(v.channel)}`, publishedAt: ago(v.minutes).toISOString(), categoryId: v.category, thumbnails: { default: thumb, medium: thumb, high: thumb } };
  return search ? { kind: "youtube#searchResult", id: { kind: "youtube#video", videoId: v.id }, snippet } : { kind: "youtube#video", id: v.id, snippet, statistics: { viewCount: String(v.views), likeCount: String(Math.round(v.views * 0.034)), commentCount: String(Math.round(v.views * 0.002)) }, contentDetails: { duration: duration(v.seconds) } };
}

function youtubeApi(req: SampleRequest): Response | undefined {
  const q = req.url.searchParams, path = req.url.pathname;
  if (!q.get("key")?.startsWith(SAMPLE_KEY)) return googleError(400, "API key not valid. Please pass a valid API key.", "badRequest");
  if (path === "/youtube/v3/videoCategories") return json({ items: CATEGORIES.map(([id, title]) => ({ id, snippet: { title, assignable: true } })) });
  const search = path === "/youtube/v3/search";
  if (!search && path !== "/youtube/v3/videos") return undefined;
  const ids = q.get("id");
  if (!search && ids !== null) return json({ items: ids.split(",").map(findVideo).filter((v): v is Video => !!v).map((v) => youtubeItem(v, false)) });

  const region = q.get("regionCode") ?? "US", category = q.get("videoCategoryId");
  let found = search ? videosFor(q.get("q") ?? "") : region === "US" ? VIDEOS : [...VIDEOS].sort((a, b) => seeded(`${region} ${a.id}`) - seeded(`${region} ${b.id}`));
  if (category) found = found.filter((v) => v.category === category);
  const after = Date.parse(q.get("publishedAfter") ?? "");
  if (Number.isFinite(after)) found = found.filter((v) => ago(v.minutes).getTime() >= after);
  const length = q.get("videoDuration");
  if (length === "short") found = found.filter((v) => v.seconds < 240);
  if (length === "medium") found = found.filter((v) => v.seconds >= 240 && v.seconds <= 1200);
  if (length === "long") found = found.filter((v) => v.seconds > 1200);
  if (q.get("order") === "viewCount") found = [...found].sort((a, b) => b.views - a.views);
  if (q.get("order") === "date") found = [...found].sort((a, b) => a.minutes - b.minutes);
  const size = Math.min(50, Math.max(1, Number(q.get("maxResults")) || PER_PAGE)), start = Number(/^SAMPLE-page-(\d+)$/.exec(q.get("pageToken") ?? "")?.[1] ?? 0);
  return json({ items: found.slice(start, start + size).map((v) => youtubeItem(v, search)), ...(start + size < found.length ? { nextPageToken: `SAMPLE-page-${start + size}` } : {}), pageInfo: { totalResults: found.length, resultsPerPage: size } });
}

function youtubeSite(req: SampleRequest): Response | undefined {
  if (req.url.pathname === "/robots.txt") return text("User-agent: *\nDisallow: /results\n", "text/plain");
  const { pathname, searchParams } = req.url;
  if (req.method !== "GET" && req.method !== "HEAD") return undefined;
  if (pathname === "/feeds/videos.xml") {
    const channel = VIDEOS.map((v) => v.channel).find((c) => `SAMPLE-${slug(c)}` === searchParams.get("channel_id")) ?? (searchParams.get("channel_id") === "SAMPLE" ? "Sample Trail Channel" : "");
    if (!channel) return text("Not found", "text/plain", 404);
    const entries = VIDEOS.filter((v) => v.channel === channel).map((v) => `<entry><id>yt:video:${v.id}</id><title>${esc(v.title)}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${v.id}"/><author><name>${esc(v.channel)}</name></author><published>${ago(v.minutes).toISOString()}</published><updated>${ago(v.minutes).toISOString()}</updated><summary>${esc(v.about)}</summary></entry>`);
    return text(`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${esc(channel)}</title><link rel="alternate" href="https://www.youtube.com/"/>${entries.join("")}</feed>`, "application/atom+xml; charset=utf-8");
  }
  const video = pathname === "/watch" ? findVideo(searchParams.get("v") ?? "") : undefined;
  if (!video) return undefined;
  const topic = topicFor(video.title);
  return text(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(video.title)}</title><meta name="description" content="${esc(video.about)}"></head><body><main><h1>${esc(video.title)}</h1><p>${esc(video.channel)}, ${video.views.toLocaleString("en-US")} views</p><p>${esc(video.about)}</p><h2>Transcript</h2>${topic.sections.map((s) => `<h3>${esc(s.heading)}</h3><p>${esc(s.text.join(" "))}</p>`).join("")}</main></body></html>`, "text/html; charset=utf-8");
}

async function youtubeThumbnail(req: SampleRequest): Promise<Response | undefined> {
  const id = /^\/vi\/([^/]+)\/[a-z]+\.jpg$/.exec(req.url.pathname)?.[1], video = id ? findVideo(id) : undefined;
  if (!video) return text("Not found", "text/plain", 404);
  const { picture: draw } = await import("./ai/images");
  return new Response(new Uint8Array(await draw({ prompt: video.title, headline: video.title, width: 1280, height: 720 })), { headers: { "content-type": "image/png" } });
}

/* ── each site's news feed ───────────────────────────────────────────────── */

interface Post { title: string; summary: string; url: string; minutes: number }
const OWN_POSTS: Record<string, [string, number, string][]> = {
  "trailreview.example": [["Wide-foot trail shoes: what changed this year", 180, "Four brands widened the toe box. Two only changed the label."], ["Are microspikes worth it?", 1500, "On packed snow, yes. On bare rock they wear out fast."], ["Our winter tent test, in numbers", 2900, "Wind, weight and how long each one took to pitch."], ["Rock plates, explained", 5800, "What a rock plate does, and when you can skip it."], ["How we measure grip", 8700, "The wet-granite rig we use for every shoe."], ["Reader questions: boot fit", 11600, "Heel lift, toe bang and the socks that fix both."]],
  "runlab.example": [["Cushioning loss after 300 miles", 300, "Foam loses about a tenth of its height by mile 300."], ["Running in slush: three shoes tested", 1600, "Drainage matters more than a waterproof lining."], ["Lug depth and speed", 4300, "Deeper lugs cost time on hard ground."], ["How to dry shoes overnight", 7200, "Paper, airflow and no direct heat."], ["Laces that stay tied", 10100, "Flat laces beat round ones in every test."], ["What stack height means", 13000, "A short guide with diagrams."]],
  "peakgear.example": [["Stoves that still light at freezing", 420, "Liquid fuel wins below freezing."], ["Down or synthetic this winter?", 2880, "It depends on how wet your trips are."], ["Pack weight calculator updated", 8640, "It now adds food and water by the day."]],
  "campnotes.example": [["Keep condensation out of a winter tent", 640, "Open two vents, even when it feels too cold."], ["The winter camping checklist", 3100, "Print it, then cross out what you never use."], ["Where to pitch when the ground is frozen", 6100, "Deadman anchors, rocks and buried stuff sacks."], ["Quick breakfasts for cold mornings", 9400, "Four that need one pot and five minutes."], ["Choosing a sleeping pad by its number", 12400, "What the insulation rating means at night."]],
};
const OLDER = ["What we learned about {n} this season", "{n}: your questions answered", "A quick checklist for {n}", "The simplest way to choose {n}", "Three mistakes with {n}, and how to fix them", "When to replace {n}"];
const THINGS = ["trail shoes", "winter tents", "camping stoves", "down jackets", "sleeping pads", "daypacks", "headlamps", "water filters", "trekking poles", "rain jackets"];
const FEED_PAGE = 20, FEED_PAGES = 3;

function postsOf(host: string): Post[] {
  const own = host.endsWith("example.com") ? pagesOf(host).filter((p) => /^\/(blog|posts)\//.test(p.path) && p.reason === "live").sort((a, b) => a.changed - b.changed).map((p): Post => ({ title: p.title, summary: topicFor(p.title).short, url: urlOf(p), minutes: p.changed * 1440 + 300 })) : [];
  const listed = (OWN_POSTS[host] ?? []).map(([title, minutes, summary]): Post => ({ title, summary, url: `https://${host}/news/${slug(title)}`, minutes }));
  const list = [...own, ...listed], last = list.length ? list[list.length - 1].minutes : 120;
  if (!own.length) for (let i = 0; list.length < FEED_PAGE * FEED_PAGES; i += 1) {
    const thing = THINGS[(i + Math.floor(seeded(host) * 10)) % THINGS.length], title = capital(OLDER[Math.floor(i / THINGS.length) % OLDER.length].replace("{n}", thing));
    list.push({ title, summary: topicFor(thing).sections[i % 5].text[0], url: `https://${host}/news/${slug(title)}`, minutes: last + 1900 * (i + 1) + Math.floor(seeded(`${host} ${title}`) * 900) });
  }
  return list.slice(0, FEED_PAGE * FEED_PAGES);
}

const FEED_PATH = /^\/(feed|rss|feed\.xml|rss\.xml|atom\.xml|journal\.rss|index\.xml)\/?$/;
function feed(req: SampleRequest): Response {
  const host = siteOf(req.url.hostname), n = Math.max(1, Number(req.url.searchParams.get("paged") ?? req.url.searchParams.get("page") ?? 1) || 1);
  const posts = postsOf(host).slice((n - 1) * FEED_PAGE, n * FEED_PAGE), name = siteName(host);
  if (!posts.length) return text("Not found", "text/plain", 404);
  if (req.url.pathname.startsWith("/atom")) {
    return text(`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${esc(name)}</title><link rel="alternate" href="https://${host}/"/>${posts.map((p) => `<entry><id>${esc(p.url)}</id><title>${esc(p.title)}</title><link rel="alternate" href="${esc(p.url)}"/><author><name>${esc(name)}</name></author><published>${ago(p.minutes).toISOString()}</published><updated>${ago(p.minutes).toISOString()}</updated><summary>${esc(p.summary)}</summary></entry>`).join("")}</feed>`, "application/atom+xml; charset=utf-8");
  }
  return text(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${esc(name)}</title><link>https://${host}/</link><description>News from ${esc(name)}</description>${posts.map((p) => `<item><title>${esc(p.title)}</title><link>${esc(p.url)}</link><guid isPermaLink="true">${esc(p.url)}</guid><dc:creator>${esc(name)}</dc:creator><pubDate>${ago(p.minutes).toUTCString()}</pubDate><description>${esc(p.summary)}</description><enclosure url="${picture(p.title, 480, 270)}" type="image/svg+xml" length="900"/></item>`).join("")}</channel></rss>`, XML);
}

export const services: SampleService[] = [
  { name: "Google Trends", match: (host) => host === "trends.google.com", handle: (req) => (req.url.pathname === "/trending/rss" ? text(trends((req.url.searchParams.get("geo") ?? "US").toUpperCase()), XML) : undefined) },
  { name: "YouTube API", match: (host, url) => host === "www.googleapis.com" && url.pathname.startsWith("/youtube/v3/"), handle: youtubeApi },
  { name: "YouTube pages and feeds", match: (host) => host === "www.youtube.com", handle: youtubeSite },
  { name: "YouTube thumbnails", match: (host) => host === "i.ytimg.com", handle: youtubeThumbnail },
  { name: "Site feeds", match: (host, url) => isSampleSite(host) && host === siteOf(host) && url.protocol === "https:" && FEED_PATH.test(url.pathname), handle: feed },
];
