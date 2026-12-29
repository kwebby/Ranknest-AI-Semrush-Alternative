/**
 * A synthetic audit for "acme.com" — what the Audit screen shows before the user
 * has run anything real (and what `runAudit` falls back to when the target can't be
 * parsed into a domain).
 *
 * The fixture is deliberately imperfect: it seeds a 404, a 503, a redirect chain, a
 * noindex page, an HTTP page with mixed content, an orphan, duplicate product
 * descriptions, JS-only pages and blocked AI bots, so every part of the report has
 * something to show. It goes through the real `buildAuditReport`, so demo scores are
 * computed by exactly the same rules as live ones.
 *
 * Isomorphic (like lib/audit/report.ts) — the Audit screen imports it client-side.
 */

import { normalizeAiScopes } from "./config";
import { planAiScopes } from "./mentions/plan";
import { buildAuditReport } from "./report";
import type { AiBotStatus, AiPagePrompt, AiPageRow, AiScopesResult, AuditReport, GscPageRow, PageSnapshot } from "./types";

const DEMO_AI_BOTS: AiBotStatus[] = [
  { bot: "OAI-SearchBot", vendor: "OpenAI", kind: "search", allowed: true, critical: true },
  { bot: "ChatGPT-User", vendor: "OpenAI", kind: "user", allowed: true, critical: true },
  { bot: "GPTBot", vendor: "OpenAI", kind: "training", allowed: false, critical: false },
  { bot: "PerplexityBot", vendor: "Perplexity", kind: "search", allowed: false, critical: true },
  { bot: "Perplexity-User", vendor: "Perplexity", kind: "user", allowed: true, critical: true },
  { bot: "Claude-SearchBot", vendor: "Anthropic", kind: "search", allowed: true, critical: true },
  { bot: "ClaudeBot", vendor: "Anthropic", kind: "training", allowed: true, critical: false },
  { bot: "Googlebot", vendor: "Google", kind: "search", allowed: true, critical: true },
  { bot: "Google-Extended", vendor: "Google", kind: "training", allowed: false, critical: false },
  { bot: "CCBot", vendor: "Common Crawl", kind: "training", allowed: true, critical: false },
  { bot: "Bytespider", vendor: "ByteDance", kind: "training", allowed: false, critical: false },
  { bot: "Amazonbot", vendor: "Amazon", kind: "search", allowed: true, critical: false },
];

/** A "healthy page" baseline, so each fixture only spells out what makes it interesting. */
function demoPage(overrides: Partial<PageSnapshot> & { url: string }): PageSnapshot {
  return {
    finalUrl: overrides.url,
    statusCode: 200,
    redirectChain: [],
    contentType: "text/html",
    contentEncoding: "br",
    cacheControl: "max-age=3600",
    xRobotsTag: null,
    lastModified: "2026-05-01",
    hsts: true,
    https: true,
    mixedContent: false,
    title: "Untitled",
    metaDescription: "A description of this page.",
    metaRobots: "",
    canonical: overrides.url,
    hreflang: [],
    lang: "en",
    h1: ["Heading"],
    h2: [],
    h3: [],
    wordCount: 800,
    textRatio: 0.28,
    htmlSize: 90000,
    loadMs: 620,
    lcp: 2.1,
    cls: 0.04,
    images: [],
    internalLinks: [],
    externalLinks: [],
    jsonLd: [],
    schemaTypes: ["Article"],
    hasOpenGraph: true,
    hasTwitterCard: true,
    viewport: true,
    doctype: true,
    charset: "utf-8",
    contentOnlyInJs: false,
    renderedTitleDiff: false,
    renderedH1Diff: false,
    renderedCanonicalDiff: false,
    hasSemanticMain: true,
    questionHeadings: 1,
    hasSummaryBlock: true,
    hasTables: true,
    hasLists: true,
    statsCount: 2,
    author: "Jane Doe",
    publishedDate: "2026-03-10",
    modifiedDate: "2026-05-01",
    crawlDepth: 1,
    inSitemap: true,
    ...overrides,
  };
}

function demoPages(domain: string): PageSnapshot[] {
  const base = `https://${domain}`;
  const pages: PageSnapshot[] = [];

  pages.push(
    demoPage({
      url: base + "/",
      title: "Acme — Project Management for Teams",
      h1: ["Project management, simplified"],
      crawlDepth: 0,
      wordCount: 1200,
      questionHeadings: 0,
      schemaTypes: ["Organization", "WebSite"],
      internalLinks: [],
    }),
  );
  pages.push(
    demoPage({
      url: base + "/blog",
      title: "Blog — Acme",
      h1: ["The Acme Blog"],
      crawlDepth: 1,
      wordCount: 350,
    }),
  );

  for (let i = 1; i <= 18; i++) {
    const duplicateTitle = i % 7 === 0;
    pages.push(
      demoPage({
        url: `${base}/blog/post-${i}`,
        title: duplicateTitle ? "How to plan a sprint" : `Guide ${i}: getting more done with Acme`,
        metaDescription: i % 5 === 0 ? "" : `Practical tips for topic ${i}.`,
        h1: i % 9 === 0 ? [] : [`Guide ${i}`],
        h2: i % 2 === 0 ? ["What is sprint planning?", "How to run a retro"] : ["Overview"],
        wordCount: i % 6 === 0 ? 120 : 900 + 10 * i,
        questionHeadings: i % 2 === 0 ? 2 : 0,
        hasSummaryBlock: i % 3 !== 0,
        statsCount: i % 4 !== 0 ? 3 : 0,
        author: i % 5 === 0 ? null : "Jane Doe",
        schemaTypes: i % 8 === 0 ? [] : ["Article"],
        contentOnlyInJs: i % 11 === 0,
        renderedH1Diff: i % 11 === 0,
        crawlDepth: 2,
      }),
    );
  }

  for (let i = 1; i <= 8; i++) {
    pages.push(
      demoPage({
        url: `${base}/products/item-${i}`,
        title:
          i <= 2
            ? "Acme Pro plan — pricing and features for growing teams worldwide today"
            : `Product ${i} — Acme`,
        metaDescription: "Same boilerplate description for every product.",
        h1: [`Product ${i}`],
        wordCount: 400,
        schemaTypes: ["Product"],
        loadMs: i % 3 === 0 ? 2400 : 700,
        lcp: i % 3 === 0 ? 3.4 : 1.9,
        crawlDepth: 2,
      }),
    );
  }

  for (let i = 1; i <= 10; i++) {
    pages.push(
      demoPage({
        url: `${base}/docs/section/page-${i}`,
        title: `Docs ${i} — Acme`,
        h1: [`Docs ${i}`],
        wordCount: 600,
        crawlDepth: i > 6 ? 5 : 3,
        hasTables: i % 2 === 0,
        hasLists: true,
        schemaTypes: [],
        contentEncoding: i % 4 === 0 ? null : "gzip",
      }),
    );
  }

  pages.push(
    demoPage({
      url: base + "/old-landing",
      statusCode: 404,
      title: "",
      h1: [],
      canonical: "",
      crawlDepth: 2,
      inSitemap: false,
    }),
  );
  pages.push(
    demoPage({
      url: base + "/server-down",
      statusCode: 503,
      title: "",
      h1: [],
      canonical: "",
      crawlDepth: 3,
      inSitemap: false,
    }),
  );
  pages.push(
    demoPage({
      url: base + "/moved",
      statusCode: 301,
      redirectChain: [base + "/moved", base + "/new-home", base + "/"],
      title: "",
      h1: [],
      crawlDepth: 2,
    }),
  );
  pages.push(
    demoPage({
      url: base + "/legacy",
      title: "Legacy page",
      h1: ["Legacy"],
      metaRobots: "noindex,follow",
      crawlDepth: 3,
      inSitemap: false,
    }),
  );
  pages.push(
    demoPage({
      url: base + "/insecure",
      https: false,
      mixedContent: true,
      hsts: false,
      title: "HTTP only page",
      crawlDepth: 3,
    }),
  );
  pages.push(
    demoPage({
      url: base + "/orphan-deep",
      title: "Orphaned content",
      h1: ["Orphan"],
      crawlDepth: 4,
      inSitemap: false,
    }),
  );

  // Wire up internal links so the Link Score / graph panels have something to render.
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  const link = (from: string, to: string, position: "content" | "navigation" = "content") => {
    const source = byUrl.get(from);
    if (!source || !byUrl.has(to) || from === to) return;
    source.internalLinks.push({ href: to, anchor: "link", nofollow: false, position });
  };
  const home = base + "/";

  link(home, base + "/blog", "navigation");
  link(home, base + "/docs/section/page-1", "navigation");
  link(home, base + "/insecure");
  link(home, base + "/old-landing");

  for (let i = 1; i <= 8; i++) {
    link(home, `${base}/products/item-${i}`);
    link(`${base}/products/item-${i}`, home, "navigation");
    if (i < 8) link(`${base}/products/item-${i}`, `${base}/products/item-${i + 1}`);
  }
  for (let i = 1; i <= 18; i++) {
    link(base + "/blog", `${base}/blog/post-${i}`);
    link(`${base}/blog/post-${i}`, home, "navigation");
    link(`${base}/blog/post-${i}`, `${base}/blog/post-${(i % 18) + 1}`);
    if (i > 1) link(`${base}/blog/post-${i}`, `${base}/blog/post-${i - 1}`);
  }
  for (let i = 1; i <= 10; i++) {
    link(base + "/docs/section/page-1", `${base}/docs/section/page-${i}`);
    if (i < 10) link(`${base}/docs/section/page-${i}`, `${base}/docs/section/page-${i + 1}`);
    link(`${base}/docs/section/page-${i}`, home, "navigation");
  }

  return pages;
}


/**
 * What the AI Visibility scopes found on the demo site: every scope ran, with the "read but not cited"
 * add-on, so each part of the tab has something to show. Made-up numbers in a realistic range.
 */
function demoAiScopes(domain: string): AiScopesResult {
  const base = `https://${domain}`;
  const config = normalizeAiScopes({ summary: true, fullSite: true, sections: true, sectionPaths: ["/blog/", "/products/", "/docs/"], exactPages: true, exactLimit: 50, pagePrompts: true, pagePromptPages: 3, pagePromptLimit: 20, promptList: true, readNotCited: true });
  const approved = planAiScopes(config).total;
  const g = (mentions: number, volume: number) => ({ platform: "google", mentions, volume });
  const c = (mentions: number, volume: number) => ({ platform: "chat_gpt", mentions, volume });
  const page = (path: string, google: [number, number], gpt: [number, number], read: number, from: AiPageRow["from"]): AiPageRow => ({
    url: `${base}${path}`,
    mentions: google[0] + gpt[0],
    volume: google[1] + gpt[1],
    platforms: [g(...google), c(...gpt)].filter((x) => x.mentions > 0).sort((a, b) => b.mentions - a.mentions),
    read,
    readNotCited: read > 0 && gpt[0] === 0,
    from,
  });
  const pages: AiPageRow[] = [
    page("/products/item-1", [38, 241000], [17, 96000], 29, ["fullSite", "exactPages"]),
    page("/", [29, 198000], [12, 88000], 22, ["fullSite", "exactPages"]),
    page("/blog/post-2", [21, 121000], [9, 47000], 14, ["fullSite", "exactPages"]),
    page("/blog/post-4", [14, 76000], [11, 52000], 15, ["fullSite", "exactPages"]),
    page("/products/item-3", [12, 60500], [4, 18100], 6, ["fullSite", "exactPages"]),
    page("/docs/section/page-1", [9, 33100], [3, 9900], 5, ["fullSite", "exactPages"]),
    page("/blog/post-6", [7, 27100], [0, 0], 8, ["fullSite", "exactPages"]),
    page("/blog/post-8", [5, 14800], [2, 6600], 3, ["exactPages"]),
    page("/products/item-5", [4, 12100], [0, 0], 6, ["fullSite", "exactPages"]),
    page("/blog", [3, 9900], [1, 2400], 2, ["exactPages"]),
    page("/docs/section/page-4", [0, 0], [0, 0], 4, ["exactPages"]),
    page("/blog/post-12", [0, 0], [0, 0], 0, ["exactPages"]),
    page("/blog/post-14", [0, 0], [0, 0], 0, ["exactPages"]),
  ];
  const prompt = (question: string, platform: string, volume: number, rank: number, answer: string): AiPagePrompt => ({ question, platform, volume, rank, sources: 6, answer });
  return {
    market: { locationName: "United States", languageCode: "en", chatGpt: true },
    approved,
    spent: 1.795,
    scopes: {
      summary: { state: "ran", cost: 0.202, calls: 2 },
      fullSite: { state: "ran", cost: 0.274, calls: 2, note: "61 of the rows were other sites' pages in the same answers: billed by DataForSEO, and left out here." },
      sections: { state: "ran", cost: 0.206, calls: 2 },
      exactPages: { state: "ran", cost: 0.65, calls: 6, note: "Pages with Search Console impressions: 25." },
      pagePrompts: { state: "ran", cost: 0.358, calls: 3 },
      promptList: { state: "ran", cost: 0.105, calls: 1 },
    },
    summary: { mentions: 214, volume: 1284000, platforms: [g(151, 880000), c(63, 404000)], read: { mentions: 97, volume: 512000 } },
    pages,
    fullSiteOther: 61,
    exactList: "gsc",
    exactListSize: 25,
    sections: [
      { path: "/products/", url: `${base}/products/`, pages: 8, mentions: 71, volume: 427700, platforms: [g(52, 318000), c(19, 109700)], read: 41 },
      { path: "/blog/", url: `${base}/blog/`, pages: 19, mentions: 64, volume: 318900, platforms: [g(43, 214000), c(21, 104900)], read: 48 },
      { path: "/docs/", url: `${base}/docs/`, pages: 10, mentions: 12, volume: 43000, platforms: [g(9, 33100), c(3, 9900)], read: 11 },
    ],
    readNotCited: [
      { url: `${base}/blog/post-6`, read: 8, volume: 31200 },
      { url: `${base}/products/item-5`, read: 6, volume: 19800 },
      { url: `${base}/docs/section/page-4`, read: 4, volume: 8100 },
    ],
    prompts: [
      {
        url: `${base}/products/item-1`,
        total: 55,
        prompts: [
          prompt("What are the best project management tools for small teams?", "chat_gpt", 165000, 3, "For small teams, look for a tool that keeps planning, tasks and updates in one place. Popular picks include boards for visual work, timelines for deadlines, and simple reporting.\n\n• Boards suit teams that move work through stages.\n• Timelines help when tasks depend on each other.\n• Built-in reporting saves a weekly status meeting."),
          prompt("Project management software with a free plan", "google", 74000, 2, "Several tools offer a free plan with limits on users or projects. Compare how many members the free plan allows, whether it includes timelines, and what happens to your data when you upgrade."),
          prompt("Kanban vs scrum tools", "google", 22200, 5, "Kanban tools focus on a continuous flow of work with limits on work in progress, while scrum tools are built around sprints, backlogs and retrospectives. Many tools support both."),
        ],
      },
      {
        url: `${base}/`,
        total: 41,
        prompts: [
          prompt("Is Acme a good project management tool?", "google", 90500, 1, "Acme is a project management tool for teams. Reviewers mention its simple boards and sprint planning; some say its reporting is basic compared with larger suites."),
          prompt("Acme alternatives", "chat_gpt", 18100, 4, "If you're comparing options, look at how each handles sprints, timelines and integrations. Try two or three on a real project before deciding."),
        ],
      },
      {
        url: `${base}/blog/post-2`,
        total: 30,
        prompts: [
          prompt("How do you plan a sprint?", "google", 74000, 3, "Start from a prioritised backlog, agree on a sprint goal, estimate the work the team can finish, and break stories into tasks. Keep a little capacity free for surprises."),
          prompt("Sprint planning checklist", "chat_gpt", 12100, 2, "• Confirm the sprint goal.\n• Review the top of the backlog.\n• Check the team's capacity.\n• Split large stories.\n• Agree how you'll track progress."),
        ],
      },
    ],
  };
}

/** Build the full demo report. `target` is only used for the displayed domain. */
export function demoAuditReport(target: string): AuditReport {
  const domain =
    (target || "acme.com")
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/^www\./, "") || "acme.com";

  const pages = demoPages(domain);

  // The last three rows exist only in GSC — they drive the "orphan in GSC" bucket.
  const gscRows: GscPageRow[] = [
    ...pages
      .filter((p) => p.statusCode === 200)
      .slice(0, 22)
      .map((p, i) => ({
        url: p.url,
        clicks: Math.max(0, 180 - 9 * i - (i % 3) * 20),
        impressions: 4200 - 130 * i,
        position: 6 + (i % 9),
      })),
    { url: `https://${domain}/products/item-2`, clicks: 0, impressions: 980, position: 14.2 },
    { url: `https://${domain}/promo/spring-sale`, clicks: 64, impressions: 2100, position: 8.1 },
    { url: `https://${domain}/blog/unlinked-archive`, clicks: 12, impressions: 540, position: 19 },
  ];

  return buildAuditReport({
    target: domain,
    siteUrl: null,
    pages,
    site: {
      domain,
      robotsFound: true,
      aiBots: DEMO_AI_BOTS,
      llmsTxt: { found: false, valid: false, fullFound: false },
      hasAbout: true,
      hasContact: false,
      orgSchema: true,
      orgSameAs: false,
      multiLang: false,
    },
    gscRows,
    tier: "demo",
    crawl: { jsRendered: true, durationMs: 4200, source: "demo" },
    cwv: [
      {
        url: `https://${domain}/`,
        performance: 78,
        accessibility: 95,
        bestPractices: 92,
        seo: 91,
        lcp: 2.1,
        cls: 0.04,
        tbt: 180,
      },
      {
        url: `https://${domain}/blog`,
        performance: 64,
        accessibility: 88,
        bestPractices: 92,
        seo: 83,
        lcp: 2.9,
        cls: 0.11,
        tbt: 320,
      },
      {
        url: `https://${domain}/products/item-1`,
        performance: 52,
        accessibility: 90,
        bestPractices: 83,
        seo: 96,
        lcp: 3.4,
        cls: 0.18,
        tbt: 540,
      },
      {
        url: `https://${domain}/products/item-3`,
        performance: 71,
        accessibility: 86,
        bestPractices: 92,
        seo: 89,
        lcp: 2.4,
        cls: 0.06,
        tbt: 260,
      },
      {
        url: `https://${domain}/docs/section/page-1`,
        performance: 88,
        accessibility: 93,
        bestPractices: 100,
        seo: 92,
        lcp: 1.6,
        cls: 0.02,
        tbt: 90,
      },
      {
        url: `https://${domain}/blog/post-2`,
        performance: 59,
        accessibility: 84,
        bestPractices: 83,
        seo: 78,
        lcp: 3.1,
        cls: 0.14,
        tbt: 410,
      },
    ],
    aiVisibility: {
      available: true,
      cost: 0.105,
      error: null,
      scopes: demoAiScopes(domain),
      total: 5,
      totalVolume: 412100,
      mentions: [
        {
          query: "best project management tools",
          platform: "ChatGPT",
          position: 3,
          url: `https://${domain}/products/item-1`,
          volume: 165000,
        },
        {
          query: "acme vs competitors",
          platform: "AI Overview",
          position: 1,
          url: `https://${domain}/`,
          volume: 90500,
        },
        {
          query: "agile sprint planning software",
          platform: "AI Overview",
          position: 5,
          url: `https://${domain}/blog/post-2`,
          volume: 74000,
        },
        {
          query: "how to run a retrospective",
          platform: "ChatGPT",
          position: 2,
          url: `https://${domain}/blog/post-4`,
          volume: 49500,
        },
        {
          query: "free kanban board",
          platform: "AI Overview",
          position: 7,
          url: `https://${domain}/products/item-3`,
          volume: 33100,
        },
      ],
    },
  });
}
