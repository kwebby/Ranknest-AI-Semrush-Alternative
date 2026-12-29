/**
 * The release notes shown on /whats-new, newest first. CHANGELOG.md, at the top of the repository, says the same.
 *
 * Add an entry at the top of RELEASES for every version, and set the same version in both package.json files
 * (scripts/__tests__/version.test.mjs checks that they agree). Write for the people who use the app: "images you
 * upload now preview properly", not "fixed SEOFY_DATA_DIR resolution".
 *
 * Client-safe data only, no imports: the page renders it directly.
 */

export type ChangeKind = "feature" | "improvement" | "fix";

export interface Change {
  kind: ChangeKind;
  text: string;
}

export interface Release {
  version: string;
  /** ISO date; rendered with the viewer's locale. */
  date: string;
  title: string;
  changes: Change[];
}

const feature = (text: string): Change => ({ kind: "feature", text });
const fix = (text: string): Change => ({ kind: "fix", text });

export const RELEASES: Release[] = [
  {
    version: "0.8.1",
    date: "2026-12-29",
    title: "The first open-source release",
    changes: [
      feature("RanknestAI runs on your own computer, with your own keys. There's no account, no plan and no limit, and it contacts nothing until you use a tool that needs it."),
      feature("You pay each provider directly, at its own price. Lookups are bought only when you press a button or a schedule of yours comes up, and the larger ones show their price and ask first."),
      feature("Demo mode: npm run demo opens the whole app on made-up data, with no keys and no internet, beside your real data and apart from it."),
      feature("Search Console: performance, daily and hourly charts, new and lost keywords, cannibalization, content decay, indexing checks, and Bing beside Google."),
      feature("Site Audit: crawls a site, scores its health, explains each problem and how to fix it, and writes a branded client report as a PDF."),
      feature("AI Visibility: whether Google AI Overviews, AI Mode, ChatGPT, Gemini, Claude and Perplexity cite you, name you or leave you out, and the searches they ran to answer."),
      feature("Local Business: map grids, rank tracking, competitors, keyword gaps and reviews for your Google Maps listings."),
      feature("Research: keywords, backlinks, competitors, live search results, trends and brand performance."),
      feature("Writing: AI chat that does the work and asks before it spends, AI Flow for articles, a brand voice, a knowledge base of your own pages, and internal links."),
      feature("Social: carousels, thumbnails and X posts, a planner, and a library with every file the app makes."),
      feature("Live data from X is optional, and comes from X's own API with a token of yours. Writing posts and learning from your own works without it."),
      feature("Backups to a file, a folder, Google Drive or your own Supabase project, and a restore that's undone if anything goes wrong."),
      feature("The app says who it is when it reads a page (RanknestAI-SelfHosted) and obeys robots.txt. A site that names RanknestAI-SelfHosted or RanknestAIBot is always left alone where it asks for that. Rules for every robot are obeyed by site crawls, and can be turned off for a site of your own."),
      fix("An audit of a site that can't be read gives no score, says why, and doesn't buy AI Visibility for it."),
      fix("Trends explores a keyword only when you press Search, not when you change the country or come back from another tab. The last keyword and X's trending topics are still there after a reload."),
      fix("Price estimates follow DataForSEO's price list more closely: totals and top lists of AI mentions are one row each, and a site's history in Google is priced by the month."),
      fix("Spreadsheets you download can't run formulas hidden in a business name or a page title."),
    ],
  },
];
