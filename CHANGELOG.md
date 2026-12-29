# Changelog

The app shows the same notes under What's New (`frontend/lib/changelog.ts`).

## 0.8.1

The first open-source release.

- Runs on your own computer, with your own keys. There's no account, no plan and no limit, and it contacts nothing until
  you use a tool that needs it.
- You pay each provider directly, at its own price. Lookups are bought only when you press a button or a schedule of yours
  comes up, and the larger ones show their price and ask first.
- Demo mode (`npm run demo`) opens the whole app on made-up data, with no keys and no internet.
- Search Console, Site Audit, AI Visibility, Local Business, research, writing and social tools. The
  [README](README.md) lists them.
- Live data from X is optional, and comes from X's own API with a token of yours.
- PDFs are printed by Chrome, Edge, Brave or Chromium on your computer. The browser-based crawler is an optional install.
- The app says who it is when it reads a page (`RanknestAI-SelfHosted`) and obeys robots.txt. A site that names
  `RanknestAI-SelfHosted` or `RanknestAIBot` is always left alone where it asks for that. Rules for every robot are obeyed
  by site crawls, and can be turned off for a site of your own.
- An audit of a site that can't be read gives no score, says why, and doesn't buy AI Visibility for it.
- Trends explores a keyword only when you press Search, not when you change the country or come back from another tab. The
  last keyword and X's trending topics are still there after a reload.
- Price estimates follow DataForSEO's price list more closely: totals and top lists of AI mentions are one row each, and a
  site's history in Google is priced by the month.
- Spreadsheets you download can't run formulas hidden in a business name or a page title.
