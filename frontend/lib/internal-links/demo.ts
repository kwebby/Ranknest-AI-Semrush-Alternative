import { buildIlMap, type IlBuiltMap, type IlEdgeSeed, type IlPageSeed } from "@/lib/internal-links/build";
import type { IlSuggestion } from "@/lib/internal-links/types";

/**
 * The sample "MailFlow" site shown before the user has run a real audit.
 *
 * `generatedAt` is pinned so the demo map is byte-identical on every render, and
 * the built map is memoised because the PageRank pass is O(n²) per node pair.
 */

export const DEMO_ORIGIN = "https://mailflow.example";

const u = (path: string) => `${DEMO_ORIGIN}${path}`;

/** [path, title, indexed, topQuery, words, coverageState?] */
type DemoRow = [string, string, boolean, string, number, string?];

const ROWS: DemoRow[] = [
  ["/", "MailFlow — Email Marketing Software", true, "email marketing software", 640],
  ["/pricing", "Pricing — MailFlow", true, "email marketing pricing", 520],
  ["/features", "Features — MailFlow", true, "email marketing features", 710],
  ["/blog", "The MailFlow Blog", true, "email marketing blog", 300],
  ["/guides/email-marketing", "The Complete Guide to Email Marketing", true, "email marketing", 3400],
  ["/blog/subject-lines", "27 Email Subject Lines That Convert", true, "email subject lines", 1900],
  ["/blog/email-automation", "Email Automation 101", true, "email automation", 2200],
  ["/blog/drip-campaigns", "How to Build a Drip Campaign", true, "drip campaign", 2100],
  ["/blog/segmentation", "Email List Segmentation, Explained", true, "email segmentation", 1800],
  ["/blog/deliverability", "How to Improve Email Deliverability", true, "email deliverability", 2600],
  ["/blog/ab-testing", "A/B Testing Your Emails", true, "email a/b testing", 1700],
  ["/blog/metrics", "The Email Marketing Metrics That Matter", true, "email marketing metrics", 1600],
  ["/blog/newsletter-templates", "15 Newsletter Templates for 2026", true, "newsletter templates", 1500],
  ["/blog/cold-email", "Cold Email Outreach: A Starter Guide", true, "cold email", 2000],
  ["/blog/gdpr", "Email Marketing & GDPR Compliance", true, "gdpr email marketing", 1400],
  ["/integrations", "Integrations — MailFlow", true, "email marketing integrations", 480],
  ["/integrations/shopify", "Shopify Email Integration", true, "shopify email", 900],
  ["/about", "About MailFlow", true, "about mailflow", 400],
  ["/contact", "Contact Us — MailFlow", false, "contact mailflow", 180, "Crawled - currently not indexed"],
];

const PAGES: IlPageSeed[] = ROWS.map(([path, title, indexed, topQuery, words, coverageState]) => ({
  url: u(path),
  title,
  indexed,
  topQuery,
  words,
  coverageState: coverageState ?? (indexed ? "Submitted and indexed" : "Discovered - currently not indexed"),
}));

/** Pages linked from the global nav — every page links to all of them. */
const HUBS = ["/", "/pricing", "/features", "/blog", "/integrations"];
const HUB_ANCHORS: Record<string, string> = {
  "/": "Home",
  "/pricing": "Pricing",
  "/features": "Features",
  "/blog": "Blog",
  "/integrations": "Integrations",
};

const BOILERPLATE: IlEdgeSeed[] = [];
for (const [path] of ROWS) {
  for (const hub of HUBS) {
    if (path !== hub) {
      BOILERPLATE.push({
        source: u(path),
        target: u(hub),
        anchor: HUB_ANCHORS[hub] ?? hub,
        placement: "boilerplate",
      });
    }
  }
}

const link = (from: string, to: string, anchor: string): IlEdgeSeed => ({
  source: u(from),
  target: u(to),
  anchor,
  placement: "content",
});

const CONTENT: IlEdgeSeed[] = [
  link("/", "/guides/email-marketing", "complete guide to email marketing"),
  link("/", "/features", "see all features"),
  link("/", "/blog", "read the blog"),
  link("/", "/about", "about MailFlow"),
  link("/features", "/pricing", "view pricing"),
  link("/features", "/integrations", "browse integrations"),
  link("/blog", "/guides/email-marketing", "start with our guide"),
  link("/guides/email-marketing", "/blog/subject-lines", "writing subject lines"),
  link("/guides/email-marketing", "/blog/email-automation", "email automation"),
  link("/guides/email-marketing", "/blog/segmentation", "segment your list"),
  link("/guides/email-marketing", "/blog/drip-campaigns", "drip campaigns"),
  link("/guides/email-marketing", "/blog/deliverability", "deliverability best practices"),
  link("/guides/email-marketing", "/blog/metrics", "the metrics that matter"),
  link("/guides/email-marketing", "/blog/newsletter-templates", "newsletter templates"),
  link("/blog/subject-lines", "/blog/ab-testing", "A/B test your subject lines"),
  link("/blog/subject-lines", "/guides/email-marketing", "email marketing guide"),
  link("/blog/email-automation", "/blog/drip-campaigns", "build a drip campaign"),
  link("/blog/email-automation", "/blog/segmentation", "segmentation"),
  link("/blog/drip-campaigns", "/blog/email-automation", "automation basics"),
  link("/blog/drip-campaigns", "/blog/metrics", "measure results"),
  link("/blog/segmentation", "/blog/metrics", "track the right metrics"),
  link("/blog/ab-testing", "/blog/metrics", "email metrics"),
  link("/blog/deliverability", "/guides/email-marketing", "email marketing guide"),
  link("/blog/newsletter-templates", "/guides/email-marketing", "our email guide"),
  link("/integrations", "/integrations/shopify", "Shopify integration"),
  link("/integrations/shopify", "/features", "MailFlow features"),
];

type DemoSuggestion = IlSuggestion & { reason: string };

const suggest = (
  target: string,
  source: string,
  direction: IlSuggestion["direction"],
  anchor: string,
  score: number,
  context: string,
): DemoSuggestion => ({
  targetUrl: u(target),
  sourceUrl: u(source),
  direction,
  anchor,
  score,
  context,
  reason: direction === "inlink" ? "Semantically related, no link yet" : "Hub page should reference this",
});

const SUGGESTIONS: DemoSuggestion[] = [
  suggest(
    "/blog/cold-email",
    "/guides/email-marketing",
    "inlink",
    "cold email outreach",
    0.86,
    "…beyond your existing list, you can also reach new prospects with **cold email outreach**…",
  ),
  suggest(
    "/blog/cold-email",
    "/blog/segmentation",
    "inlink",
    "cold outreach",
    0.71,
    "…unlike segmented campaigns, cold outreach targets people who haven't opted in…",
  ),
  suggest(
    "/blog/gdpr",
    "/guides/email-marketing",
    "inlink",
    "GDPR compliance",
    0.83,
    "…always collect consent and stay on the right side of **GDPR compliance**…",
  ),
  suggest(
    "/blog/gdpr",
    "/blog/deliverability",
    "inlink",
    "GDPR rules",
    0.68,
    "…following GDPR rules also improves sender reputation and deliverability…",
  ),
  suggest(
    "/blog/metrics",
    "/blog/newsletter-templates",
    "inlink",
    "track performance",
    0.64,
    "…once your newsletter ships, track performance with these key metrics…",
  ),
  suggest(
    "/blog/ab-testing",
    "/blog/email-automation",
    "inlink",
    "A/B testing",
    0.62,
    "…layer A/B testing on top of your automations to keep improving…",
  ),
  suggest(
    "/integrations/shopify",
    "/guides/email-marketing",
    "inlink",
    "Shopify email integration",
    0.6,
    "…ecommerce stores can connect their Shopify email integration to automate flows…",
  ),
  suggest(
    "/blog/deliverability",
    "/blog/subject-lines",
    "inlink",
    "deliverability",
    0.58,
    "…spammy subject lines hurt deliverability, so keep them honest…",
  ),
  suggest(
    "/blog/cold-email",
    "/guides/email-marketing",
    "outlink",
    "cold email",
    0.86,
    "Hub page: add a link to the cold email guide in the 'growing your list' section.",
  ),
  suggest(
    "/blog/gdpr",
    "/guides/email-marketing",
    "outlink",
    "GDPR & compliance",
    0.83,
    "Hub page: add a compliance callout linking to the GDPR post.",
  ),
];

let cached: IlBuiltMap | null = null;

/** The demo report, relabelled with the caller's property so the header reads right. */
export function demoMap(property?: string): IlBuiltMap {
  cached ??= buildIlMap({
    property: DEMO_ORIGIN,
    demo: true,
    pages: PAGES,
    edges: [...BOILERPLATE, ...CONTENT],
    suggestions: SUGGESTIONS,
    note: "Demo data — a sample site. Crawl your site's Knowledge Base and connect Search Console to run this on your own indexed pages.",
    now: "2026-01-01T00:00:00.000Z",
  });
  return property && property !== DEMO_ORIGIN ? { ...cached, property } : cached;
}
