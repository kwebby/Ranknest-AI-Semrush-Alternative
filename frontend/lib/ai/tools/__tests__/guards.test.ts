// The guards the tools hold beyond their happy paths, each from a problem found by probing
// them: a no where nobody can be asked is "could not ask", not "declined"; sample (demo) data never
// becomes a deliverable or a source; an @-mentioned tool brings the free tools its result points
// to; a crawl or fetch the model aims never reaches a local or private address; a placeholder
// carousel script is not painted; a client report is never paid for twice; a run that crawled no
// page is not reported as healthy; export_table says what it saved; a Stopped wait says the job
// carries on. Same harness as the other tool tests: a REAL PGlite, every metered service stubbed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertFitsModel, assertWithinBudget, auditReport, ctxFor, reporter, saveRun, services, setToolServiceOverrides } from "./harness";
import type { CarouselDoc } from "../../../carousels/types";
import type { GenerateResult, ResearchDigest } from "../../../flow/types";

const { runTool, shownTable } = await import("../registry");
const { offLimitsHost, recallTable, rememberTable, rememberedTables } = await import("../kit");
const { waitEnded } = await import("../jobs");
const { crawlTrouble } = await import("../audit");
const { placeholderScript } = await import("../carousel");
const { sampleResearch } = await import("../content");
const { demoSerpReport } = await import("../../../serp/mappers");
const { getFlow } = await import("../../../flow/store");
const { listLibrary } = await import("../../../library/store");
const { createReportJob, failReportJob } = await import("../../../reports/jobs");
const { saveHistory } = await import("../../../history/store");
const { auditMetaOf } = await import("../../../history/meta");

/* ───────────────────────────── fixtures ───────────────────────────── */

const written = (over: Partial<GenerateResult> = {}): GenerateResult => ({
  title: "A short thread on technical SEO",
  markdown: "# A short thread on technical SEO\n\nCrawl first. Then fix what blocks indexing.\n",
  contentType: "x-thread",
  formatId: "fmt_x",
  formatName: "X thread",
  links: [],
  digest: null,
  ...over,
});

const research = (topic: string, over: Partial<ResearchDigest> = {}): ResearchDigest => ({
  topic,
  depth: "quick",
  sources: [],
  aiTakes: [],
  commonHeadings: [],
  entities: [],
  questions: [],
  gaps: [],
  targetTerms: [],
  wordTarget: 0,
  headingTarget: 0,
  asOf: "2026-10-07",
  ...over,
});

/** The "top pages" research reads when web search fell back to the sample SERP for `topic`. */
const sampleSources = (topic: string) =>
  demoSerpReport("google", topic, "United States", "en", "")
    .rows.slice(0, 5)
    .map((r, i) => ({ rank: i + 1, title: r.title, url: r.url, snippet: r.description }));

/* ───────────────────────────── asking ───────────────────────────── */

describe("askToSpend where no card can be shown (canAsk false: a legacy stream without cards)", () => {
  it("a no reads as 'could not ask', never as the user declining; with a card, a yes runs", async () => {
    let generated = 0;
    setToolServiceOverrides({
      aiConfigured: async () => true,
      hasDataForSeoCredentials: async () => false,
      runOutlineDraft: async () => ((generated++), { title: written().title, markdown: written().markdown }),
    });
    const no = reporter(false, { canAsk: false });
    const res = await runTool("write_content", { request: "Write a short thread on technical SEO", research: "none" }, ctxFor({ report: no.report }));
    assert.equal(res.summary.headline, "Not run: Write a short thread on technical SEO — it uses the user's AI model and this chat cannot ask the user first.");
    assert.doesNotMatch(JSON.stringify(res.summary), /did not approve|declined/);
    assert.equal(no.log.confirms.length, 1, "put to the reporter, which answers no where no card can be shown");
    assert.equal(generated, 0);
    assert.equal(res.raw, undefined);

    // Where the card can be shown (AI chat, X Master's interactive chat), the user's yes runs it
    // (and their approval of the draft delivers it).
    const yes = reporter(true);
    const withCard = { ...yes.report, choose: async () => ({ decision: "approve" }) };
    const ran = await runTool("write_content", { request: "Write a short thread on technical SEO", research: "none" }, ctxFor({ report: withCard }));
    assert.match(ran.summary.headline, /^Wrote “A short thread on technical SEO”/);
    assert.equal(yes.log.confirms.length, 1);
    assert.equal(generated, 1);
  });

  it("a card still waiting when the user presses Stop ends as a Stop, not a decline", async () => {
    setToolServiceOverrides({ hasDataForSeoCredentials: async () => true });
    const controller = new AbortController();
    const { report } = reporter(() => {
      controller.abort();
      return false;
    });
    const res = await runTool("keyword_research", { seed: "seo audit" }, ctxFor({ report, signal: controller.signal }));
    assert.equal(res.summary.headline, "Stopped.");
  });
});

/* ───────────────────────────── sample data ───────────────────────────── */

describe("sample (demo) data is never a source or a deliverable", () => {
  it("keyword_research without a DataForSEO login says demo, and export_table files neither it nor an older real table", async () => {
    setToolServiceOverrides({ hasDataForSeoCredentials: async () => false });
    const { report, log } = reporter(true);
    const ctx = ctxFor({ report, conversationId: "conv-demo-keywords" });
    // A real table from earlier in the chat: after a sample result, "save that" must not find it.
    rememberTable(ctx, "keyword_research", { title: "Real keyword ideas", headers: ["Keyword"], rows: [["real one"]] });
    const kw = await runTool("keyword_research", { seed: "seo audit" }, ctx);
    assertFitsModel(kw);
    assert.equal(log.confirms.length, 0, "sample data spends nothing, so nothing is asked");
    assert.match(kw.summary.headline, /\(demo\)$/);
    assert.equal(kw.summary.headline.match(/\(demo\)/g)?.length, 1);
    assert.match(kw.summary.note ?? "", /^Sample data: no DataForSEO login is set up/);
    assert.ok(!rememberedTables(ctx).includes("keyword_research"), "not offered as a table to save");

    const saved = await runTool("export_table", { from_tool: "keyword_research", title: "kelmio keyword ideas" }, ctx);
    assert.match(saved.summary.headline, /^Not saved: the last keyword_research result in this chat was sample data/);
    assert.equal(saved.summary.link?.href, "/settings/keys");
    assert.equal(saved.raw, undefined);
    assert.equal(log.artifacts.length, 0);
    const lib = await listLibrary({ scope: "kelmio.example", q: "kelmio keyword ideas", kinds: ["csv"] });
    assert.equal(lib.items.length, 0, "nothing filed in the Library");
  });

  it("the gap tools and the SERP analyzer mark their sample rows too", async () => {
    setToolServiceOverrides({ hasDataForSeoCredentials: async () => false });
    const ctx = ctxFor({ conversationId: "conv-demo-gaps" });
    const links = await runTool("backlinks_gap", { competitors: ["a-rival.example", "b-rival.example"] }, ctx);
    assert.match(links.summary.headline, /^\d+ domains link to your competitors but not kelmio\.example \(demo\)$/);
    assert.equal((links.raw as { demo?: boolean }).demo, true);
    const words = await runTool("domain_keyword_gap", { competitors: ["a-rival.example"] }, ctx);
    assert.match(words.summary.headline, /^\d+ missing keywords vs 1 competitor · United States, en \(demo\)$/);
    const serp = await runTool("serp_analyzer", { keyword: "seo audit" }, ctx);
    assert.match(serp.summary.headline, /\(demo\)$/);
    assert.deepEqual(rememberedTables(ctx), [], "none of them can be saved");
  });

  it("web_search with no DataForSEO login falls back to nothing: no sample sources, no sample page opened", async () => {
    setToolServiceOverrides({ hasDataForSeoCredentials: async () => false });
    const crawler = process.env.CRAWL_SERVICE_URL;
    delete process.env.CRAWL_SERVICE_URL;
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    // Web search opens its top results; nothing here may reach the network.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetched.push(String(input instanceof Request ? input.url : input));
      throw new TypeError("blocked in the test");
    }) as typeof fetch;
    try {
      const res = await runTool("web_search", { query: "best seo audit tools" }, ctxFor());
      assert.match(res.summary.headline, /^No web results for "best seo audit tools" — the free search found none, and DataForSEO is not connected/);
      assert.equal(res.summary.link?.href, "/settings/keys");
      assert.equal(res.summary.sources, undefined);
      assert.equal(res.raw, undefined);
      // The SERP service's sample page (harborlane.example, trailnotes.example …) was never asked for or opened.
      assert.deepEqual(fetched, []);
    } finally {
      globalThis.fetch = realFetch;
      if (crawler !== undefined) process.env.CRAWL_SERVICE_URL = crawler;
    }
  });

  it("content_brief saves no sample 'top pages', and no brief of nothing read", async () => {
    const topic = "best seo audit tools";
    let digest = research(topic, { sources: sampleSources(topic), commonHeadings: ["Made up from sample titles"] });
    setToolServiceOverrides({
      aiConfigured: async () => true,
      hasDataForSeoCredentials: async () => false,
      runResearch: async () => digest,
      createFlowWithNodes: async () => assert.fail("must not save a brief"),
    });
    const { report, log } = reporter(true);
    const sample = await runTool("content_brief", { topic }, ctxFor({ report }));
    assert.match(sample.summary.headline, /^No brief saved for “best seo audit tools”: web search found no real results/);
    assert.equal(sample.raw, undefined);
    assert.equal(log.artifacts.length, 0);

    // Real search results, but not one page could be opened and research distilled nothing.
    digest = research(topic, { sources: [{ rank: 1, title: "A guide", url: "https://ranker.example/guide", snippet: "s" }] });
    const unread = await runTool("content_brief", { topic }, ctxFor({ report }));
    assert.match(unread.summary.headline, /^Found nothing to build a brief on for “best seo audit tools”: no top-ranking page could be read\./);

    // With a DataForSEO login the search service never answers with its sample.
    assert.equal(sampleResearch(research(topic, { sources: sampleSources(topic) }), true), false);
    assert.equal(sampleResearch(research(topic, { sources: sampleSources(topic) }), false), true);
    assert.equal(sampleResearch(research(topic, { sources: [...sampleSources(topic), { rank: 6, title: "Real", url: "https://real.example/", snippet: "" }] }), false), false);
  });

  it("write_content planned from sample results says it had no research, and keeps none on the document", async () => {
    const topic = "technical seo";
    let outlinedFrom: unknown = "not called";
    setToolServiceOverrides({
      aiConfigured: async () => true,
      hasDataForSeoCredentials: async () => false,
      sidecarAvailable: async () => false,
      runResearch: async () => research(topic, { sources: sampleSources(topic), commonHeadings: ["Made up"] }),
      runBrandOutline: async (input) => ((outlinedFrom = input.digest), { title: "Technical SEO", markdown: "# Technical SEO\n## Crawl\n- crawl" }),
      runOutlineDraft: async () => ({ title: "Technical SEO", markdown: "# Technical SEO\n\nCrawl first.\n\n## Crawl\nText.\n" }),
      internalLinkTargets: async () => ({ targets: [], indexed: 0 }),
    });
    const { report } = reporter(true);
    const withCard = { ...report, choose: async () => ({ decision: "approve" }) };
    const res = await runTool("write_content", { request: "Write a guide to technical SEO", topic }, ctxFor({ report: withCard }));
    assertWithinBudget(res);
    assert.equal(outlinedFrom, null, "sample results are not handed to the outline");
    assert.match(res.summary.note ?? "", /Research found no top-ranking pages to read .* planned from the Brand Voice and the request alone/);
    assert.doesNotMatch(res.summary.note ?? "", /pages read/);
    const raw = res.raw as { flowId: string; researched: boolean };
    assert.equal(raw.researched, false);
    const flow = await getFlow(raw.flowId);
    assert.ok(!flow?.nodes.some((n) => (n as { type: string }).type === "research"), "no research node");
    const node = flow?.nodes.at(-1) as { data: { digest?: unknown } };
    assert.equal(node.data.digest, undefined);
  });
});

/* ───────────────────────────── where a crawl may go ───────────────────────────── */

describe("a crawl or fetch the model aims never reaches a local or private address", () => {
  const chat = { siteUrl: "sc-domain:kelmio.example", property: "kelmio.example" };

  it("offLimitsHost judges the address, not its spelling, and lets the chat's own property through", () => {
    for (const target of [
      "127.0.0.1:7171",
      "localhost",
      "169.254.169.254",
      "192.168.1.1",
      "10.0.0.5",
      "[::1]",
      "http://0x7f000001/",
      "http://2130706433/",
      "http://[::ffff:10.0.0.1]/",
      "foo.local",
      "metadata.google.internal",
      "router.lan",
      "nas.corp",
      "wiki.intranet",
      "printer.home.arpa",
      "127.0.0.1.nip.io",
      "intranet",
      "example.com:8080",
      "ftp://example.com/",
    ]) {
      assert.ok(offLimitsHost(target, chat), `${target} is off limits`);
    }
    for (const target of ["kelmio.example", "www.kelmio.example", "https://www.other.com/x", "kelmio.invalid", "8.8.8.8", "https://example.com/sitemap.xml"]) {
      assert.equal(offLimitsHost(target, chat), null, `${target} may be crawled`);
    }
    // A user whose property is their dev box can still audit it from chat — and only it.
    const dev = { siteUrl: "http://localhost:3000/", property: "localhost:3000" };
    assert.equal(offLimitsHost("localhost:3000", dev), null);
    assert.equal(offLimitsHost("http://localhost:3000/blog", dev), null);
    assert.ok(offLimitsHost("127.0.0.1:7171", dev));
  });

  it("audit_start, llms_txt_generate, create_carousel and fetch_url refuse such a target before anything starts or is asked", async () => {
    const started: string[] = [];
    setToolServiceOverrides({
      hasDataForSeoCredentials: async () => true,
      aiConfigured: async () => true,
      imageConfigured: async () => true,
      findRunningAuditJob: () => null,
      startAuditJob: (input) => {
        started.push(input.target);
        return "aaaaaaaa-0000-0000-0000-00000000f00d";
      },
      startLlmsJob: () => assert.fail("must not build an llms.txt of a local address"),
      startCarouselJob: () => assert.fail("must not read a local address for a carousel"),
    });
    const { report, log } = reporter(true);
    for (const domain of ["127.0.0.1:7171", "localhost", "169.254.169.254", "192.168.1.1", "10.0.0.5", "router.lan", "nas.corp"]) {
      const res = await runTool("audit_start", { domain, cwv: false, ai_visibility: false, preset: "deep" }, ctxFor({ report }));
      assert.match(res.summary.headline, /^Not run: .+ is a local or private address, and AI chat only crawls public sites/, domain);
      assert.equal(res.summary.link?.href, "/seo/audit");
      assert.equal(res.raw, undefined);
    }
    const llms = await runTool("llms_txt_generate", { domain: "169.254.169.254", source: "crawl", use_ai: false }, ctxFor({ report }));
    assert.match(llms.summary.headline, /^Not run: 169\.254\.169\.254 is a local or private address/);
    const lan = await runTool("llms_txt_generate", { domain: "router.lan", source: "crawl", use_ai: false }, ctxFor({ report }));
    assert.match(lan.summary.headline, /^Not run: router\.lan is a local or private address/);
    const sitemap = await runTool("llms_txt_generate", { domain: "other.com", source: "sitemap", sitemap_url: "http://10.0.0.5/sitemap.xml" }, ctxFor({ report }));
    assert.match(sitemap.summary.headline, /^Not run: 10\.0\.0\.5 is a local or private address/);
    const carousel = await runTool("create_carousel", { topic: "settings", url: "http://127.0.0.1:7171/api/history" }, ctxFor({ report }));
    assert.match(carousel.summary.headline, /^Not run: 127\.0\.0\.1:7171 is a local or private address, and AI chat only reads public sites/);
    const read = await runTool("fetch_url", { url: "http://127.0.0.1:7171/api/history" }, ctxFor({ report }));
    assert.match(read.summary.headline, /^Not run: 127\.0\.0\.1:7171 is a local or private address/);
    assert.equal(log.confirms.length, 0, "refused before any card");
    assert.deepEqual(started, []);

    // The chat's own property, even on a dev box, is audited as before.
    const own = await runTool("audit_start", { cwv: false, ai_visibility: false }, ctxFor({ siteUrl: "http://localhost:3000/", property: "localhost:3000" }));
    assert.match(own.summary.headline, /^Started a site audit of localhost:3000/);
    assert.deepEqual(started, ["localhost:3000"]);
  });
});

/* ───────────────────────────── carousels ───────────────────────────── */

/** The script lib/carousels/script falls back to when the AI's answer is unusable. */
function stockScript(topic: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i}`,
    index: i,
    role: (i === 0 ? "hook" : i === count - 1 ? "cta" : "body") as "hook" | "cta" | "body",
    headline: i === 0 ? topic.split(" ").slice(0, 4).join(" ") : i === count - 1 ? "Follow for more" : `${topic} — point ${i}`,
    body: i === count - 1 ? "Save this and share it." : "",
    visual: "clean bold typographic layout",
    imagePrompt: "",
    imageUrl: null,
    status: "draft" as const,
  }));
}

describe("create_carousel after a failed script", () => {
  it("paints nothing from the placeholder script and says the script failed", async () => {
    const rendered: number[] = [];
    const doc = {
      id: "c0ffee00-0000-4000-8000-0000000000bb",
      seq: 9,
      property: "sc-domain:kelmio.example",
      title: "five audit mistakes",
      presetId: "",
      ratio: "4:5",
      slideCount: 4,
      quality: "medium",
      source: { kind: "topic", topic: "five audit mistakes" },
      brand: { source: "none", colors: [] },
      credit: { handle: "", website: "", showOnAll: true },
      slides: stockScript("five audit mistakes", 4),
    } as unknown as CarouselDoc;
    const state = { id: "job-c2", status: "running" as "running" | "done", phase: "Writing slide scripts", done: 1, total: 3, startedAt: Date.now(), doc: undefined as CarouselDoc | undefined };
    setToolServiceOverrides({
      aiConfigured: async () => true,
      imageConfigured: async () => true,
      pollMs: 1,
      sleep: async () => {
        Object.assign(state, { status: "done", phase: "Ready", done: 3, doc });
      },
      startCarouselJob: () => "c0ffee00-0000-4000-8000-0000000000cc",
      getCarouselJob: () => state as never,
      renderCarouselSlide: async (_id, i) => {
        rendered.push(i);
        return { url: "", slide: doc.slides[i], doc };
      },
      getCarousel: async () => doc,
    });
    const { report, log } = reporter(true);
    const res = await runTool("create_carousel", { topic: "five audit mistakes", slides: 4 }, ctxFor({ report }));
    assert.equal(res.summary.headline, "The AI model did not return a usable slide script for “five audit mistakes”, so no slide was painted and no image credits were used.");
    assert.equal(res.summary.link?.href, "/ai/carousels/c0ffee00-0000-4000-8000-0000000000bb");
    assert.deepEqual(rendered, []);
    assert.equal(log.artifacts.length, 0, "a placeholder is not a deliverable");
    assert.equal(res.raw, undefined);
  });

  it("placeholderScript tells the stock script from a written one", () => {
    assert.equal(placeholderScript(stockScript("site audits", 3)), true);
    assert.equal(placeholderScript(stockScript("five audit mistakes for small shops", 8)), true);
    const writtenSlides = stockScript("site audits", 6).map((sl, i) => (i === 2 ? { ...sl, headline: "Crawl budget is real", body: "Big sites run out of it." } : sl));
    assert.equal(placeholderScript(writtenSlides), false);
    assert.equal(placeholderScript([{ headline: "One", body: "" }, { headline: "Follow for more", body: "Save this and share it." }]), false);
  });
});

/* ───────────────────────────── audits ───────────────────────────── */

describe("audit deliverables", () => {
  it("audit_report_pdf starts no second report when the audit page started one while the card waited", async () => {
    const runId = await saveRun("race.example", "kelmio.example", "2026-10-05T10:00:00.000Z", 70);
    let pageJob: ReturnType<typeof createReportJob> | null = null;
    setToolServiceOverrides({
      pdfAvailable: () => true,
      aiConfigured: async () => true,
      generateAuditReport: (async () => assert.fail("must not pay for a second narrative")) as unknown as ReturnType<typeof services>["generateAuditReport"],
    });
    const { report, log } = reporter(() => {
      // The user started the same report from the audit page before answering the card.
      pageJob = createReportJob(runId);
      return true;
    });
    const res = await runTool("audit_report_pdf", { run_id: runId }, ctxFor({ report }));
    assert.equal(log.confirms.length, 1);
    assert.equal(res.summary.headline, "A client report of the race.example audit is already being made.");
    failReportJob(pageJob!, { code: "canceled", message: "Stopped." });
    setToolServiceOverrides(null);
  });

  it("a run that crawled no page is reported as unreachable, never with its scores", async () => {
    assert.match(crawlTrouble({ pages: [], pagesCrawled: 0 }, "empty.invalid") ?? "", /^No page of empty\.invalid could be read, so this audit has no score\./);
    // A run whose page list was not kept, but which did crawl, is not "nothing".
    assert.equal(crawlTrouble({ pages: [], pagesCrawled: 12 }, "kept.invalid"), null);

    const empty = auditReport("empty.invalid", "2026-10-06T10:00:00.000Z", 96);
    empty.pages = [];
    empty.pagesCrawled = 0;
    const runId = await saveHistory({
      tool: "audit",
      query: "empty.invalid",
      engine: null,
      title: "empty.invalid",
      subtitle: "Health 96",
      dedupe: false,
      data: { report: empty, config: null },
      scope: "kelmio.example",
      meta: auditMetaOf(empty),
    });
    const read = await runTool("audit_report", { run_id: runId }, ctxFor());
    assert.match(read.summary.headline, /^empty\.invalid audit \(.+\): no page could be read, so it has no score — summary$/);
    setToolServiceOverrides({
      aiConfigured: async () => true,
      pdfAvailable: () => true,
      generateAuditReport: (async () => assert.fail("no client report of a site that never answered")) as unknown as ReturnType<typeof services>["generateAuditReport"],
    });
    const { report, log } = reporter(true);
    const pdf = await runTool("audit_report_pdf", { run_id: runId }, ctxFor({ report }));
    assert.match(pdf.summary.headline, /^The empty\.invalid audit read no page/);
    assert.equal(log.confirms.length, 0);
    setToolServiceOverrides(null);
  });
});

/* ───────────────────────────── export_table ───────────────────────────── */

describe("export_table says what it saved", () => {
  it("each audit_report section keeps its own table; a section with none saves the shown rows and says so", async () => {
    setToolServiceOverrides(null);
    const { report, log } = reporter(true);
    const ctx = ctxFor({ report, conversationId: "conv-sections" });
    await runTool("audit_report", { section: "issues" }, ctx);
    await runTool("audit_report", { section: "pages" }, ctx);

    await runTool("export_table", { title: "Latest section", from_tool: "audit_report" }, ctx);
    assert.equal(log.artifacts.at(-1)?.preview?.headers?.[0], "URL", "without a section: the one read last");
    const issues = await runTool("export_table", { title: "The issues", from_tool: "audit_report", section: "issues" }, ctx);
    assert.doesNotMatch(issues.summary.headline, /only the rows shown/);
    assert.equal(log.artifacts.at(-1)?.preview?.headers?.[0], "Severity");
    await runTool("export_table", { title: "The issues again", from_tool: "audit_report:issues" }, ctx);
    assert.equal(log.artifacts.at(-1)?.preview?.headers?.[0], "Severity");

    // geo keeps no table of its own: what the result showed is saved, and the result says so.
    await runTool("audit_report", { section: "geo" }, ctx);
    const geo = await runTool("export_table", { title: "GEO categories", from_tool: "audit_report", section: "geo" }, ctx);
    assert.match(geo.summary.headline, /, only the rows shown in chat/);
    assert.match(geo.summary.note ?? "", /keeps no full table/);
    assert.equal((geo.raw as { partial?: boolean }).partial, true);
    assert.equal(recallTable(ctx, "audit_report:geo")?.partial, true);

    const missing = await runTool("export_table", { title: "x", from_tool: "audit_report", section: "cwv" }, ctx);
    assert.match(missing.summary.headline, /^No table from audit_report:cwv in this chat to save\./);
    assert.match(missing.summary.note ?? "", /audit_report:issues/);
  });

  it("the shown rows come back with their numbers as numbers", () => {
    const kept = shownTable({
      headline: "kelmio.example: DR 41 · 1,234 backlinks",
      table: { columns: ["Anchor", "Backlinks", "Share"], rows: [["seo tools", "1,234", "12.5%"], ["(empty)", "87", "—"], ["2026 guide", "-3", "x"]] },
    });
    assert.deepEqual(kept?.rows, [
      ["seo tools", 1234, "12.5%"],
      ["(empty)", 87, "—"],
      ["2026 guide", -3, "x"],
    ]);
    assert.equal(kept?.partial, true);
    assert.equal(shownTable({ headline: "nothing shown" }), undefined);
  });
});

/* ───────────────────────────── job_wait after a Stop ───────────────────────────── */

describe("job_wait after a Stop", () => {
  it("says the job keeps running and where it will be saved", () => {
    const audit = waitEnded("audit", "11111111-2222-3333-4444-555555555555", "kelmio.example", "aborted", null, 0);
    assert.equal(audit.summary.headline, "Stopped. The audit of kelmio.example keeps running and will be saved on the audit page.");
    assert.equal(audit.summary.link?.href, "/seo/audit");
    const llms = waitEnded("llms", "x", "kelmio.example", "aborted", null, 0);
    assert.equal(llms.summary.headline, "Stopped. The llms.txt build of kelmio.example keeps running and will be saved on the llms.txt page.");
  });
});
