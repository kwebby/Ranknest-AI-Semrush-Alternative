/**
 * The made-up world every sample service describes, so all screens agree. It moves along
 * with today's date. Only made-up names: sites end in .example or are example.com, and no real company, person,
 * handle or result appears.
 */
export const MEMBER = { name: "Sam Rivera", email: "sam@example.com" };

export const PROPERTIES = [
  { siteUrl: "sc-domain:example.com", host: "example.com", label: "Example Outdoors", permission: "siteOwner", share: 1 },
  { siteUrl: "https://shop.example.com/", host: "shop.example.com", label: "Example Outdoors shop", permission: "siteFullUser", share: 0.34 },
  { siteUrl: "https://blog.example.com/", host: "blog.example.com", label: "Example Outdoors blog", permission: "siteFullUser", share: 0.21 },
] as const;

export const COMPETITORS = ["trailreview.example", "runlab.example", "peakgear.example", "campnotes.example", "hillrunner.example"] as const;
/** Other sites that link to, mention or rank beside example.com. Nearly all have an icon: see NO_ICON in site.ts. */
export const OTHER_SITES = ["hikeforum.example", "outdoorlab.example", "gearnotes.example", "summitnotes.example", "packlight.example", "hikersdigest.example", "footguide.example", "shoedoctor.example", "shoefit.example", "runnersguild.example", "trailclub.example", "gearlist.example", "outsideweekly.example", "tentforum.example", "stovetalk.example", "trailmaps.example", "parksguide.example", "dayhikers.example", "ridgeblog.example", "localtrails.example"] as const;

/** Clicks for each of the last 28 days, oldest first, and for the 28 days before. They total 18,420 and 16,388. */
export const CLICKS_NOW = [492, 614, 634, 626, 627, 649, 545, 544, 684, 660, 682, 673, 672, 539, 550, 730, 729, 733, 738, 708, 576, 595, 755, 768, 775, 732, 768, 622];
export const CLICKS_BEFORE = [487, 594, 609, 591, 633, 631, 493, 484, 636, 620, 636, 636, 620, 493, 502, 619, 606, 614, 640, 603, 483, 507, 617, 631, 629, 623, 657, 494];
export const TOTALS = {
  now: { clicks: 18420, impressions: 642900, position: 14.2 },
  before: { clicks: 16388, impressions: 594700, position: 15.5 },
};

export interface SampleQuery { q: string; page: string; clicks: number; impressions: number; position: number; before: { clicks: number; position: number } }
/** The eight main queries. Services add the long tail themselves, the same way every time. */
export const QUERIES: SampleQuery[] = [
  { q: "best trail running shoes", page: "/guides/trail-running-shoes", clicks: 1284, impressions: 31900, position: 4.2, before: { clicks: 1066, position: 5.0 } },
  { q: "how to waterproof a tent", page: "/blog/waterproof-a-tent", clicks: 962, impressions: 18450, position: 3.1, before: { clicks: 905, position: 3.4 } },
  { q: "ultralight backpack", page: "/gear/ultralight-backpacks", clicks: 748, impressions: 27610, position: 6.8, before: { clicks: 862, position: 6.3 } },
  { q: "hiking boots vs trail runners", page: "/blog/boots-vs-trail-runners", clicks: 611, impressions: 12080, position: 2.7, before: { clicks: 588, position: 2.9 } },
  { q: "down vs synthetic jacket", page: "/blog/down-vs-synthetic", clicks: 540, impressions: 16920, position: 5.4, before: { clicks: 566, position: 5.2 } },
  { q: "how to clean a sleeping bag", page: "/blog/clean-a-sleeping-bag", clicks: 498, impressions: 9640, position: 3.3, before: { clicks: 441, position: 4.4 } },
  { q: "best camping stove", page: "/guides/camping-stoves", clicks: 417, impressions: 24300, position: 9.6, before: { clicks: 331, position: 11.0 } },
  { q: "what to pack for a day hike", page: "/blog/day-hike-packing", clicks: 389, impressions: 14750, position: 7.1, before: { clicks: 402, position: 7.1 } },
];

export const PAGES = [
  { path: "/", title: "Example Outdoors: gear and guides for every trail" },
  { path: "/guides/trail-running-shoes", title: "Best trail running shoes, tested" },
  { path: "/guides/camping-stoves", title: "Best camping stoves for every trip" },
  { path: "/guides/winter-tents", title: "Winter tents: how to choose one" },
  { path: "/gear/ultralight-backpacks", title: "Ultralight backpacks" },
  { path: "/gear/merino-base-layers", title: "Merino base layers" },
  { path: "/blog/waterproof-a-tent", title: "How to waterproof a tent" },
  { path: "/blog/boots-vs-trail-runners", title: "Hiking boots vs trail runners" },
  { path: "/blog/down-vs-synthetic", title: "Down vs synthetic jackets" },
  { path: "/blog/clean-a-sleeping-bag", title: "How to clean a sleeping bag" },
  { path: "/blog/day-hike-packing", title: "What to pack for a day hike" },
] as const;

/**
 * Now, or the same time on the earlier day this request is about (asof.ts). This file is also used by code
 * that can't load Node modules, so it asks through globalThis.
 */
export const sampleNow = () => new Date(Date.now() - ((globalThis as { __rnSampleDaysAgo?: () => number }).__rnSampleDaysAgo?.() ?? 0) * 86_400_000);
/** Midnight UTC, `back` days before today (or before the day this request is about). */
export const day = (back: number, now = sampleNow()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back));
export const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Search Console's newest final day: two days ago. */
export const LAST_DAY_BACK = 2;
/** Every 28-day period in the app ends three days ago (lib/gsc/ranges), so CLICKS_NOW ends there too. */
export const WINDOW_END_BACK = 3;

/** The AI source and model setup.ts chooses: an OpenRouter key that isn't real, and a model that doesn't exist. */
export const SAMPLE_AI = { provider: "openrouter", model: "sample/trail-writer", name: "Sample Trail Writer" } as const;
/** Every made-up key starts with this, so nobody can mistake one for a real key. */
export const SAMPLE_KEY = "SAMPLE-not-a-real-key";

/** A number from 0 up to (not including) 1 that is always the same for the same text, so every run shows the same data. */
export function seeded(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
