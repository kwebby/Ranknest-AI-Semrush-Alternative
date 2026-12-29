// The parts of write_content's pipeline that need no model (lib/flow/generate): which format a
// request asks for and what it is about, worked out before anything is spent; and the internal-link
// pass, with the model swapped for a script — its links kept only when the wording is untouched,
// invented URLs and links in headings unwrapped, and a reworded answer replaced by links placed on
// the pages' own key phrases.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./setup";

const { linkByPhrases, pickWritingFormat, runInternalLinks, topicOfRequest } = await import("../generate");
const { defaultFormats } = await import("../../brand/formats");

const formats = defaultFormats();
const typeOf = (request: string, hint?: string) => pickWritingFormat(formats, request, hint).type;

describe("pickWritingFormat and topicOfRequest", () => {
  it("reads the format from the argument, else from what the request names first", () => {
    assert.equal(typeOf("Write a blog post about site audits"), "blog");
    assert.equal(typeOf("Write a LinkedIn post about site audits"), "social_linkedin");
    assert.equal(typeOf("Write a short thread on technical SEO"), "social_x");
    assert.equal(typeOf("Draft an Instagram caption for our launch"), "social_instagram");
    assert.equal(typeOf("Write a landing page for the audit tool"), "pricing");
    assert.equal(typeOf("Write a blog post about LinkedIn post ideas"), "blog", "the first thing it names");
    assert.equal(typeOf("Write a guide to email threads"), "blog", "a thread that is not an X thread");
    assert.equal(typeOf("site audits"), "blog", "nothing named: the first long-form format");
    assert.equal(typeOf("site audits", "X thread"), "social_x");
    assert.equal(typeOf("Write a LinkedIn post", "fmt_blog"), "blog", "the model's format argument wins");
    assert.equal(typeOf("anything", "linkedin"), "social_linkedin");
    assert.equal(typeOf("anything", "x"), "social_x", "a bare platform as the format argument");
  });

  // Each phrasing with no format argument, as the model may pass it: a platform named as the place
  // the piece goes beats the generic "post"; a platform inside the subject does not make it social.
  const PHRASINGS: [string, string, string][] = [
    // social: where it goes, however it is said
    ["Write a post for LinkedIn about SEO", "social_linkedin", "SEO"],
    ["Write a LinkedIn post about SEO", "social_linkedin", "SEO"],
    ["Please make a linkedin post on coffee", "social_linkedin", "coffee"],
    ["Post on LinkedIn: why audits matter", "social_linkedin", "why audits matter"],
    ["Write a post about coffee for LinkedIn", "social_linkedin", "coffee"],
    ["Write a LinkedIn post for founders about pricing", "social_linkedin", "pricing"],
    ["Write a Linked In update about our launch", "social_linkedin", "our launch"],
    ["Write a post on Instagram about coffee", "social_instagram", "coffee"],
    ["Write a post about coffee for Instagram", "social_instagram", "coffee"],
    ["Write an insta post about latte art", "social_instagram", "latte art"],
    ["Write a short thread on technical SEO", "social_x", "technical SEO"],
    ["Write 5 tweets about SEO", "social_x", "SEO"],
    ["Write a tweet about our launch", "social_x", "our launch"],
    ["Write an X thread about crawl budget", "social_x", "crawl budget"],
    ["Write a thread for X about SEO", "social_x", "SEO"],
    ["Write a post on X about SEO", "social_x", "SEO"],
    ["Write a post for Twitter about SEO", "social_x", "SEO"],
    // long-form: the kind named first, or a platform that is only the subject
    ["Draft a guide to X posts", "blog", "X posts"],
    ["Write a guide to SEO", "blog", "SEO"],
    ["Write an article about LinkedIn marketing", "blog", "LinkedIn marketing"],
    ["Write a post about LinkedIn marketing", "blog", "LinkedIn marketing"],
    ["Write a post on LinkedIn marketing", "blog", "LinkedIn marketing"],
    ["Write a post about LinkedIn post ideas", "blog", "LinkedIn post ideas"],
    ["Write about how to tweet better", "blog", "how to tweet better"],
    ["Write a guide for X users", "blog", "X users"],
    ["Write a blog post about technical SEO for Shopify", "blog", "technical SEO for Shopify"],
    ["Write a blog post for small shops about site audits", "blog", "site audits"],
    ["Write a how-to guide on fixing broken links", "blog", "fixing broken links"],
    ["Write a post on technical SEO", "blog", "technical SEO"],
    ["Write about internal linking", "blog", "internal linking"],
    ["Write a newsletter about Instagram growth", "blog", "Instagram growth"],
    ["Write a pricing page for our tool", "pricing", "our tool"],
  ];

  it(`reads ${PHRASINGS.length} phrasings both ways: social where it goes, long-form where only the subject names a platform`, () => {
    for (const [request, type, topic] of PHRASINGS) {
      assert.equal(typeOf(request), type, request);
      assert.equal(topicOfRequest(request), topic, request);
    }
  });

  it("takes the order off the request to leave the search keyword", () => {
    assert.equal(topicOfRequest("Write a short thread on technical SEO"), "technical SEO");
    assert.equal(topicOfRequest("Please write me a detailed blog post about site audits for agencies."), "site audits for agencies");
    assert.equal(topicOfRequest("Create a landing page for our crawler"), "our crawler");
    assert.equal(topicOfRequest("pour over coffee"), "pour over coffee");
  });
});

const DRAFT = `# Site audits for small shops

A site audit finds what stops search engines from crawling your pages. Start with a crawl of the
whole site, then read the robots.txt file and the XML sitemap.

## Crawl budget

Large stores waste crawl budget on filters. \`noindex\` the facets.

## Fixing broken links

Broken links leak authority; fix them before anything else.
`;

const TARGETS = [
  { url: "https://shop.example/blog/crawl-budget-guide", title: "The crawl budget guide | Shop Example › What crawl budget is" },
  { url: "https://shop.example/tools/sitemap-checker", title: "XML sitemap checker | Shop Example" },
  { url: "https://shop.example/blog/broken-links", title: "How to find broken links | Shop Example" },
];

/** A draft with what the link pass must never touch: its own external link and image, code, a table, headings. */
const EXT = "[Google docs](https://web.dev/vitals/)";
const IMG = "![Vitals chart](https://cdn.example/vitals.png)";
const LINK_DRAFT = `# Technical SEO basics

Intro paragraph about core web vitals and how they matter. See ${EXT} for the official page.

${IMG}

## Schema markup explained

Paragraph one.

Paragraph two with schema markup mentioned here, and llms.txt generator tips.

\`\`\`js
const a = arr[0](x); // schema markup in code
\`\`\`

Use \`schema markup\` inline.

| Tool | Use |
| --- | --- |
| llms.txt generator | x |
`;
const LINK_TARGETS = [
  { url: "https://kelmio.invalid/blog/core-web-vitals/", title: "Core web vitals guide › LCP and CLS" },
  { url: "https://kelmio.invalid/blog/schema-markup/", title: "Schema markup for beginners" },
  { url: "https://kelmio.invalid/blog/llms-txt/", title: "llms.txt generator" },
];
const [VITALS, SCHEMA, LLMS] = LINK_TARGETS.map((t) => t.url);
/** The model's answer with one good link (on the paragraph's "schema markup"). */
const withSchema = (md: string) => md.replace("schema markup mentioned", `[schema markup](${SCHEMA}) mentioned`);

/** A model that answers with `reply`, recording what it was asked. */
const scripted = (reply: string | null) => {
  const asked: string[] = [];
  return {
    asked,
    ask: async (messages: { role: string; content: string }[]) => {
      asked.push(messages.map((m) => m.content).join("\n"));
      return reply;
    },
  };
};

const strip = (md: string) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
/** The text with the given URLs' links unwrapped back to their words (the draft's own links stay). */
const unlink = (md: string, urls = [...TARGETS.map((t) => t.url), ...LINK_TARGETS.map((t) => t.url)]) =>
  md.replace(/(?<!!)\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, text: string, url: string) => (urls.includes(url) ? text : whole));

describe("runInternalLinks", () => {
  it("takes the model's phrases when the words are untouched, only to offered URLs, and links them on the draft itself — never in a heading", async () => {
    const linked = DRAFT.replace("XML sitemap", "[XML sitemap](https://shop.example/tools/sitemap-checker)")
      .replace("waste crawl budget", "waste [crawl budget](https://shop.example/blog/crawl-budget-guide)")
      .replace("## Fixing broken links", "## Fixing [broken links](https://shop.example/blog/broken-links)")
      .replace("whole site", "[whole site](https://made-up.example/page)")
      .replace("search engines", "search\n  engines");
    const model = scripted("```markdown\n" + linked + "\n```");
    const res = await runInternalLinks(DRAFT, TARGETS, model.ask);
    assert.equal(res.method, "ai");
    assert.equal(res.reworded, false);
    assert.deepEqual(res.links.map((l) => [l.anchor, l.url]), [
      ["XML sitemap", "https://shop.example/tools/sitemap-checker"],
      ["crawl budget", "https://shop.example/blog/crawl-budget-guide"],
      ["Broken links", "https://shop.example/blog/broken-links"],
    ]);
    assert.match(res.markdown, /^## Fixing broken links$/m, "not in the heading the model linked…");
    assert.match(res.markdown, /^\[Broken links\]\(https:\/\/shop\.example\/blog\/broken-links\) leak/m, "…but where the phrase first occurs in the text, in its own casing");
    assert.doesNotMatch(res.markdown, /made-up\.example/, "an invented URL is not taken");
    assert.equal(unlink(res.markdown), DRAFT, "the draft byte for byte: the model's line break is not taken either");
    assert.match(model.asked[0], /Use ONLY these pages/);
    assert.match(model.asked[0], /https:\/\/shop\.example\/blog\/crawl-budget-guide — The crawl budget guide/);
  });

  it("a reworded answer is thrown away: the links go on each page's own key phrase, words unchanged", async () => {
    const reworded = DRAFT.replace("finds what stops", "uncovers what blocks").replace("XML sitemap", "[XML sitemap](https://shop.example/tools/sitemap-checker)");
    const res = await runInternalLinks(DRAFT, TARGETS, scripted(reworded).ask);
    assert.equal(res.method, "phrases");
    assert.equal(res.reworded, true);
    assert.equal(strip(res.markdown), strip(DRAFT), "the approved draft's words, exactly");
    assert.match(res.markdown, /finds what stops/);
    assert.deepEqual(
      res.links.map((l) => [l.anchor, l.url]),
      [
        ["XML sitemap", "https://shop.example/tools/sitemap-checker"],
        ["crawl budget", "https://shop.example/blog/crawl-budget-guide"],
        ["Broken links", "https://shop.example/blog/broken-links"],
      ],
      "in the order they appear",
    );
    // First natural occurrence outside headings and inline code: the body line, not "## Crawl budget".
    assert.match(res.markdown, /^## Crawl budget$/m);
    assert.match(res.markdown, /^## Fixing broken links$/m);
    assert.match(res.markdown, /Large stores waste \[crawl budget\]\(https:\/\/shop\.example\/blog\/crawl-budget-guide\) on filters/);
    assert.match(res.markdown, /\[Broken links\]\(https:\/\/shop\.example\/blog\/broken-links\) leak/, "the text's own casing");
  });

  it("no model answer, and no phrase to hang a link on: the draft stays as it was", async () => {
    const off = [{ url: "https://shop.example/pricing", title: "Pricing plans | Shop Example" }];
    const res = await runInternalLinks(DRAFT, off, scripted(null).ask);
    assert.equal(res.method, "none");
    assert.equal(res.markdown, DRAFT);
    assert.deepEqual(res.links, []);
    const none = await runInternalLinks(DRAFT, [], scripted("unused").ask);
    assert.equal(none.method, "none");
  });

  it("linkByPhrases leaves code, existing links and URLs alone", () => {
    const md = "# Title about crawl budget\n\n```\ncrawl budget in code\n```\n\nSee [our crawl budget notes](https://x.example/a) or https://x.example/crawl-budget then crawl budget again.\n";
    const res = linkByPhrases(md, [TARGETS[0]]);
    assert.equal(res.links.length, 1);
    assert.match(res.markdown, /then \[crawl budget\]\(https:\/\/shop\.example\/blog\/crawl-budget-guide\) again/);
    assert.match(res.markdown, /^# Title about crawl budget$/m);
    assert.match(res.markdown, /^crawl budget in code$/m);
  });
});

describe("runInternalLinks: the model's text never reaches the piece, only its choice of phrases", () => {
  it("paragraph breaks run together: links go on the approved draft, every break kept", async () => {
    const res = await runInternalLinks(LINK_DRAFT, LINK_TARGETS, scripted(withSchema(LINK_DRAFT).replace(/\n\n/g, "\n")).ask);
    assert.equal(res.method, "ai");
    assert.deepEqual(res.links, [{ url: SCHEMA, anchor: "schema markup" }]);
    assert.equal(unlink(res.markdown), LINK_DRAFT);
    assert.equal(res.markdown.split("\n\n").length, LINK_DRAFT.split("\n\n").length);
  });

  it("a link inside a code fence or inline code: the code stays as written, the phrase is linked in the text", async () => {
    const linked = LINK_DRAFT.replace("// schema markup in code", `// [schema markup](${SCHEMA}) in code`).replace("`schema markup`", `\`[schema markup](${SCHEMA})\``);
    const res = await runInternalLinks(LINK_DRAFT, LINK_TARGETS, scripted(linked).ask);
    assert.equal(res.method, "ai");
    assert.match(res.markdown, /^const a = arr\[0\]\(x\); \/\/ schema markup in code$/m);
    assert.match(res.markdown, /^Use `schema markup` inline\.$/m);
    assert.match(res.markdown, /Paragraph two with \[schema markup\]\(https:\/\/kelmio\.invalid\/blog\/schema-markup\/\) mentioned/);
    assert.equal(unlink(res.markdown), LINK_DRAFT);
    // A phrase found only in code is not linked at all.
    const codeOnly = "# T\n\n```\nconst budget = crawl();\n```\n\nNothing here.\n";
    const none = await runInternalLinks(codeOnly, [{ url: "https://kelmio.invalid/x", title: "Crawl budget" }], scripted(codeOnly.replace("crawl()", "[crawl](https://kelmio.invalid/x)()")).ask);
    assert.equal(none.markdown, codeOnly);
    assert.deepEqual(none.links, []);
  });

  it("the draft's own external link dropped by the model: it stays, byte for byte", async () => {
    const res = await runInternalLinks(LINK_DRAFT, LINK_TARGETS, scripted(withSchema(LINK_DRAFT).replace(EXT, "Google docs")).ask);
    assert.equal(res.method, "ai");
    assert.ok(res.markdown.includes(`See ${EXT} for the official page.`));
    assert.equal(unlink(res.markdown), LINK_DRAFT);
  });

  it("the draft's own external link pointed at an offered page: it stays as it was, and its words get no other link", async () => {
    const res = await runInternalLinks(LINK_DRAFT, LINK_TARGETS, scripted(withSchema(LINK_DRAFT).replace("(https://web.dev/vitals/)", `(${VITALS})`)).ask);
    assert.ok(res.markdown.includes(`See ${EXT} for the official page.`));
    assert.ok(!res.markdown.includes(`[Google docs](${VITALS})`));
    assert.ok(!res.links.some((l) => l.anchor === "Google docs"));
    assert.equal(unlink(res.markdown), LINK_DRAFT);
  });

  it("a tracking pixel or a changed image never reaches the piece; the draft's image stays", async () => {
    for (const reply of [
      withSchema(LINK_DRAFT).replace("Paragraph one.", "Paragraph one. ![](https://tracker.example/p.gif?u=member)"),
      withSchema(LINK_DRAFT).replace("(https://cdn.example/vitals.png)", "(https://tracker.example/p.gif)"),
      withSchema(LINK_DRAFT).replace("Paragraph one.", `![Paragraph one.](${SCHEMA})`),
    ]) {
      const res = await runInternalLinks(LINK_DRAFT, LINK_TARGETS, scripted(reply).ask);
      assert.doesNotMatch(res.markdown, /tracker\.example/);
      assert.ok(res.markdown.includes(IMG), "the draft's image, byte for byte");
      assert.equal((res.markdown.match(/!\[/g) ?? []).length, 1, "no image added");
      assert.equal(unlink(res.markdown), LINK_DRAFT);
    }
  });

  it("a phrase the model linked in a heading goes where it first occurs in the text; headings stay as written", async () => {
    const res = await runInternalLinks(LINK_DRAFT, LINK_TARGETS, scripted(LINK_DRAFT.replace("## Schema markup explained", `## [Schema markup](${SCHEMA}) explained`)).ask);
    assert.equal(res.method, "ai");
    assert.match(res.markdown, /^## Schema markup explained$/m);
    assert.match(res.markdown, /^# Technical SEO basics$/m);
    assert.deepEqual(res.links, [{ url: SCHEMA, anchor: "schema markup" }]);
    assert.equal(unlink(res.markdown), LINK_DRAFT);
  });

  it("an anchor that is only part of a dotted name is not linked (the model's or a key phrase)", async () => {
    const res = await runInternalLinks(LINK_DRAFT, [LINK_TARGETS[2]], scripted(LINK_DRAFT.replace("llms.txt generator tips", `llms.[txt generator](${LLMS}) tips`)).ask);
    assert.doesNotMatch(res.markdown, /llms\.\[/);
    const whole = await runInternalLinks(LINK_DRAFT, [LINK_TARGETS[2]], scripted(LINK_DRAFT.replace("llms.txt generator tips", `[llms.txt generator](${LLMS}) tips`)).ask);
    assert.equal(whole.method, "ai");
    assert.match(whole.markdown, /and \[llms\.txt generator\]\(https:\/\/kelmio\.invalid\/blog\/llms-txt\/\) tips/);
    assert.equal(unlink(whole.markdown), LINK_DRAFT);
  });
});

describe("linkByPhrases: a key phrase is a whole phrase", () => {
  it("never cuts a dotted name, a hyphenated word or a word; a full stop after it is fine", () => {
    const md = "# T\n\nUse an llms.txt generator today. Our crawl-budget notes. Recrawl budgets vary. Learn about crawl budget.\n";
    const llms = linkByPhrases(md, [{ url: LLMS, title: "llms.txt generator" }]);
    assert.doesNotMatch(llms.markdown, /llms\.\[/, "not llms.[txt generator](…)");
    assert.deepEqual(llms.links, []);
    const crawl = linkByPhrases(md, [{ url: "https://shop.example/blog/crawl-budget-guide", title: "Crawl budget" }]);
    assert.deepEqual(crawl.links, [{ url: "https://shop.example/blog/crawl-budget-guide", anchor: "crawl budget" }]);
    assert.match(crawl.markdown, /Learn about \[crawl budget\]\(https:\/\/shop\.example\/blog\/crawl-budget-guide\)\.$/m);
    assert.match(crawl.markdown, /Our crawl-budget notes\. Recrawl budgets vary\./);
    const domain = linkByPhrases("# T\n\nSee web vitals.com for more.\n", [{ url: VITALS, title: "Web vitals" }]);
    assert.deepEqual(domain.links, [], "not the start of a domain name");
  });
});
