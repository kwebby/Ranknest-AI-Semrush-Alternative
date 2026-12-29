/**
 * Made-up exports of Bing's AI Performance panel (Copilot citations) for example.com, in the CSV shape
 * Bing exports (Bing has no API for it, so people import these files):
 *
 *   overview   Date, Citations, Cited Pages        90 days
 *   pages      Page, Citations                     15 pages; their citations add up to the overview's
 *   queries    Grounding Query, Intent, Topic, Citations, Citation Share
 *              30 sampled queries (so they add up to less)
 *
 * The same `end` day always gives the same files. sample/bing/ai-*.csv are these, ending 2026-11-30,
 * for tests (a test keeps them equal).
 */

import { spread } from "../search";
import { seeded } from "../world";

export const AI_SAMPLE_PROPERTY = "sc-domain:example.com";
export const AI_SAMPLE_DAYS = 90;
/** The day the files in this folder end on. */
export const AI_FILES_END = "2026-11-30";

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const field = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (header: string[], rows: (string | number)[][]) => [header, ...rows].map((r) => r.map(field).join(",")).join("\r\n") + "\r\n";

function days(end: string): { date: string; citations: number; citedPages: number }[] {
  return Array.from({ length: AI_SAMPLE_DAYS }, (_, i) => {
    const date = addDays(end, -(AI_SAMPLE_DAYS - 1 - i));
    const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
    const citations = Math.round((38 + 0.55 * i) * (weekend ? 0.78 : 1) * (0.85 + 0.3 * seeded(`ai citations ${date}`)));
    const citedPages = Math.round((7 + 0.06 * i + seeded(`ai cited ${date}`) * 3) * 10) / 10;
    return { date, citations, citedPages };
  });
}

const total = (end: string) => days(end).reduce((s, d) => s + d.citations, 0);

export function aiOverviewCsv(end: string): string {
  return csv(["Date", "Citations", "Cited Pages"], days(end).map((d) => [d.date, d.citations, d.citedPages.toFixed(1)]));
}

const CITED_PAGES = [
  "/blog/waterproof-a-tent", "/guides/trail-running-shoes", "/blog/boots-vs-trail-runners", "/blog/winter-layering", "/blog/wash-a-down-jacket",
  "/blog/down-vs-synthetic", "/blog/clean-a-sleeping-bag", "/guides/sleeping-pad-r-value", "/blog/tent-pole-repair", "/gear/ultralight-backpacks",
  "/blog/day-hike-packing", "/guides/camping-stoves", "/guides/winter-tents", "/help/warranty", "/",
];

export function aiPagesCsv(end: string): string {
  const weights = CITED_PAGES.map((p, i) => (1 / Math.pow(i + 1, 0.7)) * (0.7 + 0.6 * seeded(`ai page ${p}`)));
  const counts = spread(total(end), weights);
  const rows = CITED_PAGES.map((p, i) => [`https://example.com${p}`, counts[i]] as [string, number]).sort((a, b) => b[1] - a[1]);
  return csv(["Page", "Citations"], rows);
}

/** [query, intent, topic]. Intents are Bing's own names. */
const GROUNDING: [string, string, string][] = [
  ["how to waterproof a tent before camping", "Learn and Solve", "Tents"],
  ["best trail running shoes for rocky terrain", "Commercial", "Footwear"],
  ["difference between hiking boots and trail runners", "Informational", "Footwear"],
  ["ultralight backpack under 1 kg", "Commercial", "Backpacks"],
  ["how to wash a down jacket at home", "Learn and Solve", "Clothing"],
  ["what to pack for a day hike checklist", "Informational", "Trip planning"],
  ["down vs synthetic insulation pros and cons", "Research", "Clothing"],
  ["how to clean a sleeping bag without a washer", "Learn and Solve", "Sleeping"],
  ["best camping stove for two people", "Commercial", "Cooking"],
  ["how to layer for winter hiking", "Informational", "Clothing"],
  ["sleeping pad r value explained", "Informational", "Sleeping"],
  ["how to repair a broken tent pole", "Learn and Solve", "Tents"],
  ["trekking pole length for my height", "Learn and Solve", "Accessories"],
  ["example outdoors return policy", "Navigational", "Example Outdoors"],
  ["example outdoors warranty claim", "Navigational", "Example Outdoors"],
  ["winter tent vs 3 season tent", "Research", "Tents"],
  ["how many lumens does a headlamp need", "Informational", "Accessories"],
  ["best rain jacket for hiking", "Commercial", "Clothing"],
  ["how to seal tent seams", "Learn and Solve", "Tents"],
  ["camping checklist for beginners", "Informational", "Trip planning"],
  ["how to break in new hiking boots fast", "Learn and Solve", "Footwear"],
  ["merino socks vs synthetic socks", "Research", "Footwear"],
  ["plan a 3 day backpacking trip", "Creation", "Trip planning"],
  ["write a packing list for a winter camping trip", "Creation", "Trip planning"],
  ["hiking gear shops near me", "Local", "Shopping"],
  ["outdoor gear store open on sunday", "Local", "Shopping"],
  ["how much water to carry on a hike", "Informational", "Trip planning"],
  ["best water filter for backpacking", "Commercial", "Accessories"],
  ["how to start a campfire in the rain", "Learn and Solve", "Cooking"],
  ["do you need snow gaiters for winter hiking", "Research", "Clothing"],
];

export function aiQueriesCsv(end: string): string {
  const weights = GROUNDING.map(([q], i) => (1 / Math.pow(i + 1, 0.55)) * (0.6 + 0.8 * seeded(`ai query ${q}`)));
  const counts = spread(Math.round(total(end) * 0.58), weights);
  const rows = GROUNDING.map(([q, intent, topic], i) => [q, intent, topic, counts[i], `${(Math.round((4 + 34 * seeded(`ai share ${q}`)) * 10) / 10).toFixed(1)}%`] as [string, string, string, number, string]);
  rows.sort((a, b) => b[3] - a[3] || (a[0] < b[0] ? -1 : 1));
  return csv(["Grounding Query", "Intent", "Topic", "Citations", "Citation Share"], rows);
}

/** The three files, named as Bing names its exports. */
export const aiSampleFiles = (end: string): { kind: "overview" | "pages" | "queries"; name: string; text: string }[] => [
  { kind: "overview", name: "AI Performance - Citations.csv", text: aiOverviewCsv(end) },
  { kind: "pages", name: "AI Performance - Pages.csv", text: aiPagesCsv(end) },
  { kind: "queries", name: "AI Performance - Grounding queries.csv", text: aiQueriesCsv(end) },
];
