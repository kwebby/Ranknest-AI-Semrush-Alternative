// Google AI Mode's reader (lib/serp/aimode) against made-up samples in DataForSEO's shape
// (./fixtures): every part type its docs show (text with its own citations,
// table, shopping, ads, code) plus the ones they only describe (video, expandable section, follow-up chips,
// spell — built here from the docs' field tables and said so), nulls everywhere, an empty answer and the
// 40102 "No Search Results" task, citationsOf / findCitation, the request builders (Live and task_post),
// and the language check with its cache and built-in list. DataForSEO is answered by a stubbed fetch.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { madeUp, envelope, scratch, stubDfs, withLogin, withoutLogin } from "./setup";

const aimode = await import("../aimode");
const { AI_MODE_KEYWORD_MAX, AI_MODE_PATHS, aiModeLive, aiModePayload, aiModeTaskPayload, aiModeWords, checkAiModeLanguage, citationsOf, demoAiModeAnswer, findCitation, normalizeAiModeLanguage, parseAiMode } = aimode;

type Envelope = { tasks: { result: Record<string, unknown>[]; cost: number; status_code: number }[] };

const live = () => madeUp<Envelope>("ai-mode-live-advanced");
const kinds = (a: ReturnType<typeof parseAiMode>) => a.parts.map((p) => p.kind);

describe("parseAiMode on the Live sample", () => {
  const answer = parseAiMode(live());

  it("reads the answer's frame: keyword, market, Open-in-Google link, time; no spell, no chips, nothing unknown", () => {
    assert.equal(answer.keyword, "torvik 16 price comparison");
    assert.equal(answer.languageCode, "en");
    assert.equal(answer.locationCode, 1006886);
    assert.match(answer.checkUrl, /^https:\/\/www\.google\.com\/search\?q=torvik%2016%20price%20comparison&.*udm=50/);
    assert.equal(answer.datetime, "2026-02-24 14:00:00 +00:00");
    assert.equal(answer.spell, null);
    assert.deepEqual(answer.followUps, []);
    assert.deepEqual(answer.unknownTypes, []);
    assert.equal(answer.empty, false);
    assert.match(answer.markdown, /^Next to Torvik 16, \*\*£600 \/ \$600\*\*/);
  });

  it("keeps every block in Google's order: 8 text, 4 shopping, 1 table, 1 ad block, 1 code block", () => {
    assert.deepEqual(kinds(answer), ["text", "text", "shopping", "text", "table", "text", "shopping", "text", "shopping", "text", "shopping", "text", "text", "ads", "code"]);
  });

  it("one flat source list: the sources panel's 13 first, then the 6 pages only paragraphs cite, numbered 1…19, each page once", () => {
    const raw = live().tasks[0].result[0].items as { references: unknown[] }[];
    assert.equal(raw[0].references.length, 13);
    assert.equal(answer.references.length, 19);
    assert.deepEqual(answer.references.map((r) => r.position), Array.from({ length: 19 }, (_, i) => i + 1));
    assert.deepEqual(answer.references.slice(0, 2).map((r) => [r.source, r.domain, r.title]), [
      ["Thriftlane", "thriftlane.example", "Torvik 16 Pro: comparing phones on storage - Thriftlane"],
      ["Pricewren", "pricewren.example", answer.references[1].title],
    ]);
    assert.ok(answer.references.every((r) => r.url.startsWith("https://") && r.domain && !r.domain.startsWith("www.")));
    assert.deepEqual(answer.references.slice(13).map((r) => r.domain), ["planpilot.example", "bazaarly.example", "secondcircuit.example", "renewhaus.example", "cartwell-uk.example", "longdraft.example"]);
  });

  it("each paragraph keeps its own citations, numbered as in the flat list", () => {
    const text = answer.parts.filter((p) => p.kind === "text");
    assert.deepEqual(text[0].kind === "text" && text[0].references.map((r) => r.position), [5, 6, 8, 7, 14]);
    assert.deepEqual(text.map((p) => p.kind === "text" && p.title), ["", "How to choose a phone for small hands", "A closer look at trade-in value", "Storage tips for buyers", "", "", "", "Phones for a first phone: our notes"]);
    const first = text[0];
    assert.ok(first.kind === "text" && first.links.length === 4 && first.links.every((l) => l.url && l.title), "its links");
    for (const p of text) if (p.kind === "text") for (const r of p.references) assert.equal(answer.references[r.position - 1], r, "the same object as in the flat list");
  });

  it("a table whose header came as its first row (table_header: null in the sample)", () => {
    const table = answer.parts.find((p) => p.kind === "table");
    assert.ok(table?.kind === "table");
    assert.deepEqual(table.header, ["Model", "128GB", "256GB", "512GB", "1TB"]);
    assert.equal(table.rows.length, 5);
    assert.deepEqual(table.rows[0], ["Torvik 16e", "$600", "$700", "$900", "N/A"]);
  });

  it("shopping cards with price, rating and seller", () => {
    const shopping = answer.parts.filter((p) => p.kind === "shopping");
    assert.deepEqual(shopping.map((p) => p.kind === "shopping" && p.products.length), [2, 1, 1, 1]);
    const first = shopping[0].kind === "shopping" ? shopping[0].products[0] : null;
    assert.deepEqual(
      { title: first?.title, seller: first?.seller, price: first?.price, rating: first?.rating, image: !!first?.imageUrl },
      {
        title: "Aldertone: weight explained in plain words",
        seller: "Larkmart",
        price: { current: 130, regular: null, max: null, currency: "GBP", displayed: "£130.00 & more prices", isRange: false },
        rating: { value: 4.6, votes: 4500, max: 5, type: "Max5" },
        image: true,
      },
    );
  });

  it("ads inside the answer, apart from the citations: advertiser, site, snippet, image", () => {
    const ads = answer.parts.find((p) => p.kind === "ads");
    assert.ok(ads?.kind === "ads");
    assert.equal(ads.text, "It helps to write down what you need from charging speed first.");
    assert.deepEqual(
      ads.ads.map((a) => [a.websiteName, a.domain, a.url, !!a.snippet, !!a.imageUrl]),
      [
        ["Fernhill Insurance", "fernhill-insurance.example", "https://www.fernhill-insurance.example/", true, true],
        ["Oakridge Insurance", "oakridge-insurance.example", "https://www.oakridge-insurance.example/", true, true],
      ],
    );
    assert.ok(!answer.references.some((r) => /fernhill|oakridge/.test(r.domain)), "an ad is never a citation");
  });

  it("a code block with its language", () => {
    assert.deepEqual(answer.parts.at(-1), { kind: "code", language: "json", code: '{ "title" : "Small Cups", "author" : "Alex Morgan", "year" : 2020 }' });
  });

  it("reads the same from the result, the task, the envelope and the task_get sample", () => {
    const env = live();
    assert.deepEqual(parseAiMode(env.tasks[0]), answer);
    assert.deepEqual(parseAiMode(env.tasks[0].result[0]), answer);
    assert.deepEqual(parseAiMode(madeUp("ai-mode-task-get-advanced")), answer);
  });
});

describe("parseAiMode: the parts the sample lacks (built from the docs' field tables, not a sample)", () => {
  const result = {
    keyword: "how to brew pour over",
    language_code: "en",
    location_code: 2840,
    check_url: "https://www.google.com/search?q=how+to+brew+pour+over&udm=50",
    spell: { keyword: "how to brew pour-over", type: "showing_results_for" },
    refinement_chips: {
      type: "refinement_chips",
      items: [
        { type: "refinement_chips_element", title: "Ratio", url: "https://www.google.com/search?q=pour+over+ratio&udm=50", domain: "www.google.com", options: [{ type: "refinement_chips_option", title: "1:16", url: "/search?q=pour+over+ratio+1%3A16" }] },
        { type: "refinement_chips_element", title: "Grind", url: null, options: null },
        { type: "refinement_chips_element", title: null },
      ],
    },
    items: [
      {
        type: "ai_overview",
        markdown: null,
        references: null,
        items: [
          { type: "ai_overview_element", title: "Steps", text: "Rinse the filter.", markdown: "Rinse the filter.", references: [{ type: "ai_overview_reference", source: "Brew Guide", domain: "www.brew.example", url: "https://www.brew.example/pour-over#:~:text=Rinse", title: "Pour over", text: "Rinse" }], links: null, images: null },
          { type: "ai_overview_video_element", title: "Pour over in 3 minutes", snippet: "A walkthrough", url: "https://www.youtube.com/watch?v=x", domain: "www.youtube.com", image_url: "https://i.ytimg.com/x.jpg", source: "YouTube", date: "Apr 26, 2024", timestamp: "2024-04-26 00:00:00 +00:00" },
          {
            type: "ai_overview_expanded_element",
            title: "Equipment",
            text: "What you need",
            components: [
              { type: "ai_overview_expanded_component", title: "Kettle", text: "A gooseneck kettle", markdown: "A **gooseneck** kettle", images: [{ type: "images_element", alt: "kettle", url: null, image_url: "https://img.example/k.png" }], links: null, references: [{ url: "https://www.brew.example/pour-over#:~:text=kettle", domain: "brew.example", source: "Brew Guide", title: "", text: "" }, { url: "https://gear.example/kettles/", title: "Kettles", source: "Gear" }] },
              null,
            ],
          },
          { type: "ai_overview_future_widget", markdown: "A block from a future payload." },
          { type: "ai_overview_future_empty" },
        ],
      },
      { type: "people_also_ask", items: [] },
    ],
  };
  const answer = parseAiMode(result);

  it("video, expandable section, an unknown block kept as text; both unknown types listed", () => {
    assert.deepEqual(kinds(answer), ["text", "video", "expanded", "text"]);
    const video = answer.parts[1];
    assert.deepEqual(video, { kind: "video", title: "Pour over in 3 minutes", url: "https://www.youtube.com/watch?v=x", domain: "youtube.com", source: "YouTube", snippet: "A walkthrough", imageUrl: "https://i.ytimg.com/x.jpg", date: "Apr 26, 2024" });
    const expanded = answer.parts[2];
    assert.ok(expanded.kind === "expanded");
    assert.equal(expanded.components.length, 1, "a null component is skipped");
    assert.deepEqual(expanded.components[0].images, [{ url: "", imageUrl: "https://img.example/k.png", alt: "kettle" }]);
    assert.deepEqual(expanded.components[0].references.map((r) => r.position), [1, 2], "the same page under another highlight is the same source");
    assert.deepEqual(answer.unknownTypes.sort(), ["ai_overview_future_empty", "ai_overview_future_widget", "people_also_ask"]);
    assert.equal(answer.parts[3].kind === "text" && answer.parts[3].markdown, "A block from a future payload.");
  });

  it("follow-ups: each chip and option once, with the query a click searches for; spell; markdown rebuilt from the parts", () => {
    assert.deepEqual(answer.followUps, [
      { title: "Ratio", query: "pour over ratio", url: "https://www.google.com/search?q=pour+over+ratio&udm=50" },
      { title: "1:16", query: "pour over ratio 1:16", url: "/search?q=pour+over+ratio+1%3A16" },
      { title: "Grind", query: "how to brew pour over Grind", url: "" },
    ]);
    assert.deepEqual(answer.spell, { keyword: "how to brew pour-over", type: "showing_results_for" });
    assert.match(answer.markdown, /^Rinse the filter\.\n\n\[Pour over in 3 minutes\]\(https:\/\/www\.youtube\.com\/watch\?v=x\)\n\n### Equipment/);
    assert.deepEqual(answer.references.map((r) => [r.position, r.domain, r.title]), [[1, "brew.example", "Pour over"], [2, "gear.example", "Kettles"]]);
  });
});

describe("parseAiMode: nulls, empty answers, No Search Results", () => {
  it("never throws on junk and reads it as an empty answer", () => {
    for (const junk of [null, undefined, 0, "", "text", [], {}, { tasks: [] }, { tasks: [null] }, { tasks: [{ result: null }] }, { result: [] }, { items: null }, { items: [null, 1, "x"] }]) {
      const a = parseAiMode(junk);
      assert.equal(a.empty, true, JSON.stringify(junk));
      assert.deepEqual([a.parts, a.references, a.followUps], [[], [], []]);
    }
  });

  it("every field of every block null: blocks kept with empty fields, nothing invented", () => {
    const nulled = {
      keyword: null,
      check_url: null,
      spell: null,
      refinement_chips: null,
      items: [
        {
          type: "ai_overview",
          markdown: null,
          references: [null, { url: null }, { url: "https://ok.example/a", title: null, domain: null, source: null, text: null }],
          items: [
            { type: "ai_overview_element", title: null, text: null, markdown: null, references: null, links: [null, { url: null, title: null }], images: [{ image_url: null }] },
            { type: "ai_overview_table_element", markdown: null, table: null, references: null },
            { type: "ai_overview_shopping", title: null, markdown: null, items: [{ title: null, url: null }, { title: "Kettle", price: { current: null, displayed_price: null }, rating: { value: null } }] },
            { type: "ai_overview_paid", text: null, markdown: null, items: null },
            { type: "ai_overview_code_block_element", code_type: null, text: null },
            { type: "ai_overview_video_element" },
            { type: "ai_overview_expanded_element", components: null },
          ],
        },
      ],
    };
    const a = parseAiMode(nulled);
    assert.deepEqual(kinds(a), ["text", "table", "shopping", "ads", "code", "video", "expanded"]);
    assert.deepEqual(a.references, [{ position: 1, source: "", domain: "ok.example", url: "https://ok.example/a", title: "", text: "" }]);
    const shop = a.parts[2];
    assert.ok(shop.kind === "shopping" && shop.products.length === 1 && shop.products[0].price === null && shop.products[0].rating === null);
    assert.ok(a.parts[0].kind === "text" && a.parts[0].links.length === 0 && a.parts[0].images.length === 0);
    assert.ok(a.parts[1].kind === "table" && a.parts[1].header.length === 0 && a.parts[1].rows.length === 0);
    assert.equal(a.empty, false, "it has blocks");
    assert.equal(a.checkUrl, "");
  });

  it("an ai_overview with nothing in it, and DataForSEO's 40102 'No Search Results' task, are empty answers", () => {
    assert.equal(parseAiMode({ keyword: "x", items: [{ type: "ai_overview", markdown: "", items: [], references: [] }] }).empty, true);
    const a = parseAiMode({ status_code: 20000, tasks: [{ status_code: 40102, status_message: "No Search Results.", result: null }] });
    assert.equal(a.empty, true);
  });
});

describe("citationsOf / findCitation", () => {
  const answer = parseAiMode(live());
  const cited = citationsOf(answer);

  it("each cited site once, by its first position, with every page of it", () => {
    assert.deepEqual(cited.map((c) => [c.position, c.domain, c.urls.length]), [
      [1, "thriftlane.example", 1],
      [2, "pricewren.example", 2],
      [4, "dealperch.example", 1],
      [5, "voltreview.example", 1],
      [6, "gearnotes.example", 1],
      [7, "google.com", 7],
      [14, "planpilot.example", 1],
      [15, "bazaarly.example", 1],
      [16, "secondcircuit.example", 1],
      [17, "renewhaus.example", 1],
      [18, "cartwell-uk.example", 1],
      [19, "longdraft.example", 1],
    ]);
    assert.equal(cited[1].url, answer.references[1].url, "its first page");
    assert.deepEqual(citationsOf(null), []);
    assert.deepEqual(citationsOf(parseAiMode(null)), []);
  });

  it("finds a domain by any spelling, a subdomain counts, a look-alike does not", () => {
    for (const d of ["voltreview.example", "https://www.VoltReview.example/deals", "www.voltreview.example", "voltreview.example/"]) assert.equal(findCitation(cited, d)?.position, 5, d);
    assert.equal(findCitation(cited, "cartwell-uk.example")?.position, 18);
    assert.equal(findCitation([{ domain: "blog.example.com", position: 3, url: "u", title: "", urls: ["u"] }], "example.com")?.position, 3);
    assert.equal(findCitation(cited, "review.example"), null);
    assert.equal(findCitation(cited, "cartwell.example"), null);
    assert.equal(findCitation(cited, ""), null);
  });
});

describe("request builders", () => {
  it("one payload for Live and task_post: keyword, location, mapped language, device, os, tag", () => {
    assert.deepEqual(aiModePayload({ keyword: "  best  running\nshoes ", locationName: "United Kingdom", languageCode: "pt", device: "mobile", os: "ios", tag: "kw-1" }), {
      keyword: "best running shoes",
      location_name: "United Kingdom",
      language_code: "pt-BR",
      device: "mobile",
      os: "ios",
      tag: "kw-1",
    });
    assert.deepEqual(aiModePayload({ keyword: "x" }), { keyword: "x", location_name: "United States", language_code: "en", device: "desktop" });
    assert.equal(aiModePayload({ keyword: "x", locationCode: 2840, locationName: "Germany" }).location_code, 2840, "a code wins");
    assert.equal(aiModePayload({ keyword: "x", locationCode: 2840 }).location_name, undefined);
    assert.equal(aiModePayload({ keyword: "x", device: "desktop", os: "ios" }).os, undefined, "ios is a phone's os, not sent for desktop");
    assert.equal(aiModePayload({ keyword: "x", device: "desktop", os: "macos" }).os, "macos");
    assert.equal(String(aiModePayload({ keyword: "x", tag: "t".repeat(300) }).tag).length, 255);
    assert.deepEqual(aiModeTaskPayload({ keyword: "x" }), { keyword: "x", location_name: "United States", language_code: "en", device: "desktop", priority: 1 });
    assert.equal(aiModeTaskPayload({ keyword: "x" }, 2).priority, 2);
    assert.throws(() => aiModePayload({ keyword: "   " }), /empty_keyword/);
  });

  it("% and + survive DataForSEO's decoding, and the keyword is at most 700 characters as sent", () => {
    assert.equal(aiModePayload({ keyword: "100% c++ guide" }).keyword, "100%25 c%2B%2B guide");
    const long = aiModePayload({ keyword: "word ".repeat(300) }).keyword as string;
    assert.ok(long.length <= AI_MODE_KEYWORD_MAX && long.length > 690, String(long.length));
    const escaped = aiModePayload({ keyword: "%".repeat(400) }).keyword as string;
    assert.ok(escaped.length <= AI_MODE_KEYWORD_MAX && /^(%25)+$/.test(escaped), "never half an escape");
  });

  it("the paths the queued form uses", () => {
    assert.equal(AI_MODE_PATHS.live, "/serp/google/ai_mode/live/advanced");
    assert.equal(AI_MODE_PATHS.taskPost, "/serp/google/ai_mode/task_post");
    assert.equal(AI_MODE_PATHS.tasksReady, "/serp/google/ai_mode/tasks_ready");
    assert.equal(AI_MODE_PATHS.taskGet("01010000-1535-0000-0000-000000000001"), "/serp/google/ai_mode/task_get/advanced/01010000-1535-0000-0000-000000000001");
    // The tasks_ready sample names the same path for each ready task.
    const ready = madeUp<{ tasks: { result: { id: string; endpoint_advanced: string }[] }[] }>("ai-mode-tasks-ready").tasks[0].result[0];
    assert.equal(`/v3${AI_MODE_PATHS.taskGet(ready.id)}`, ready.endpoint_advanced);
    const posted = madeUp<{ tasks: { data: Record<string, unknown> }[] }>("ai-mode-task-post").tasks[0].data;
    for (const k of ["keyword", "language_code", "device", "os"]) assert.ok(k in posted, `the task_post sample sends ${k}`);
  });
});

describe("languages", () => {
  const file = path.join(scratch, ".data", "ai-mode-languages.json");
  afterEach(() => {
    withoutLogin();
    rmSync(file, { force: true });
  });

  it("without a login: the docs' 43, mapped codes, and an unsupported language explained before anything is paid", async () => {
    const stub = stubDfs(() => {
      throw new Error("must not be called");
    });
    try {
      assert.deepEqual(await checkAiModeLanguage("en"), { ok: true, code: "en", name: "English" });
      assert.deepEqual(await checkAiModeLanguage("pt"), { ok: true, code: "pt-BR", name: "Portuguese (Brazil)" });
      assert.deepEqual(await checkAiModeLanguage("zh"), { ok: true, code: "zh-CN", name: "Chinese (Simplified)" });
      assert.equal((await checkAiModeLanguage("zh-tw")).code, "zh-TW");
      assert.equal((await checkAiModeLanguage("en-GB")).code, "en");
      assert.equal((await checkAiModeLanguage("de_AT")).code, "de");
      assert.equal((await checkAiModeLanguage("")).code, "en", "no language: English, as the pages default");
      const af = await checkAiModeLanguage("af");
      assert.equal(af.ok, false);
      assert.ok(!af.ok && af.supported.length === 43 && af.supported.includes("pt-BR"));
      assert.equal(af.ok ? "" : af.message, "Google AI Mode doesn't answer in Afrikaans (af) yet. It works in 43 languages, among them English, Spanish, German, French, Hindi, Japanese. Pick one of those to ask it; nothing was charged.");
      assert.equal((await checkAiModeLanguage("pt-PT")).ok, false, "only Brazilian Portuguese is listed");
      assert.equal(stub.sent.length, 0);
      assert.equal(normalizeAiModeLanguage("zh"), "zh-CN");
      assert.equal(normalizeAiModeLanguage("xx"), "xx", "unknown codes pass through (the check refuses them)");
    } finally {
      stub.restore();
    }
  });

  it("with a login: DataForSEO's free list, read once and kept for a week under the data folder", async () => {
    withLogin();
    const sample = madeUp<{ tasks: { result: { language_code: string; language_name: string }[] }[] }>("ai-mode-languages");
    // A list that differs from the built-in one, so the test can tell which answered.
    sample.tasks[0].result.push({ language_name: "Afrikaans", language_code: "af" });
    const stub = stubDfs(() => sample);
    try {
      const { aiModeLanguages } = aimode;
      const first = await aiModeLanguages({ refresh: true });
      assert.equal(first.source, "live");
      assert.equal(first.languages.length, 44);
      assert.equal(stub.sent.length, 1);
      assert.equal(stub.sent[0].url, `https://api.dataforseo.com/v3${AI_MODE_PATHS.languages}`);
      assert.equal(stub.sent[0].method, "GET");
      assert.ok(existsSync(file), "saved in the data folder");
      assert.equal(JSON.parse(readFileSync(file, "utf8")).languages.length, 44);
      assert.equal((await checkAiModeLanguage("af")).ok, true, "the live list answers");
      assert.equal(stub.sent.length, 1, "from the cache, no second request");
    } finally {
      stub.restore();
    }
  });

  it("a list that can't be read: the built-in 43, nothing cached", async () => {
    withLogin();
    const stub = stubDfs(() => new Response("down", { status: 500 }));
    try {
      const out = await aimode.aiModeLanguages({ refresh: true });
      assert.equal(out.source, "builtin");
      assert.equal(out.languages.length, 43);
      assert.ok(!existsSync(file));
    } finally {
      stub.restore();
    }
  });
});

describe("aiModeLive", () => {
  afterEach(withoutLogin);

  it("one POST to live/advanced with the payload; the answer parsed and DataForSEO's own cost", async () => {
    withLogin();
    const stub = stubDfs(() => live());
    try {
      const { answer, cost } = await aiModeLive({ keyword: "torvik 16 price comparison", locationName: "United Kingdom", languageCode: "en", device: "mobile" });
      assert.equal(stub.sent.length, 1);
      assert.equal(stub.sent[0].url, `https://api.dataforseo.com/v3${AI_MODE_PATHS.live}`);
      assert.deepEqual(stub.sent[0].body, [{ keyword: "torvik 16 price comparison", location_name: "United Kingdom", language_code: "en", device: "mobile" }]);
      assert.equal(cost, 0.004);
      assert.equal(answer.references.length, 19);
    } finally {
      stub.restore();
    }
  });

  it("40102: an empty answer with what it cost; another task error throws; no login throws not_configured", async () => {
    withLogin();
    let code = 40102;
    const stub = stubDfs(() => envelope({ status_code: code, status_message: code === 40102 ? "No Search Results." : "Invalid Field: 'language_code'.", cost: 0, result: null }));
    try {
      const none = await aiModeLive({ keyword: "zzqx nothing", languageCode: "pt" });
      assert.equal(none.answer.empty, true);
      assert.equal(none.answer.keyword, "zzqx nothing");
      assert.equal(none.answer.languageCode, "pt-BR");
      assert.equal(none.cost, 0);
      code = 40501;
      await assert.rejects(aiModeLive({ keyword: "x" }), /^Error: dataforseo task 40501: Invalid Field: 'language_code'\.$/);
    } finally {
      stub.restore();
    }
    withoutLogin();
    await assert.rejects(aiModeLive({ keyword: "x" }), /dataforseo_not_configured/);
  });
});

describe("demoAiModeAnswer", () => {
  it("a plainly-marked sample with text, citations, a table and follow-ups", () => {
    const a = demoAiModeAnswer("pour over coffee");
    assert.match(a.markdown, /\*\*sample\*\* Google AI Mode answer/);
    assert.deepEqual(kinds(a), ["text", "text", "table"]);
    assert.equal(a.references.length, 3);
    assert.equal(a.followUps.length, 3);
    assert.equal(a.empty, false);
  });
});

/* ───────── Named vs cited, drift, merged overviews, hostile URLs, ratings, codes ───────── */

describe("aiModeWords: a citation is not a mention (AI Visibility tracking and AI chat read the same words)", () => {
  it("drops citation markers and link targets, keeps link text", () => {
    assert.equal(aiModeWords("Buy at [Larkmart](https://www.larkmart.example/x) today.[[1]](https://www.voltreview.example/a) ![x](https://img.example/a.png)"), "Buy at Larkmart today. ");
    assert.equal(aiModeWords(null), "");
  });

  it("the sample: four sites are cited but never named — tracking says so", async () => {
    const { parseAiModeFacts } = await import("../../geo/visibility/platforms");
    const { whoOf } = await import("../../geo/visibility/parse");
    for (const [domain, brand, position] of [["planpilot.example", "planpilot", 14], ["voltreview.example", "voltreview", 5], ["secondcircuit.example", "secondcircuit", 16], ["bazaarly.example", "bazaarly", 15]] as const) {
      const facts = parseAiModeFacts(live(), whoOf(domain, brand));
      assert.deepEqual([facts.c, facts.m, facts.p], [true, false, position], domain);
    }
    // A brand the answer does write out is still named: Larkmart is a link's text in the first paragraph.
    assert.equal(parseAiModeFacts(live(), whoOf("larkmart.example", "larkmart")).m, true);
  });
});

describe("payload drift and odd shapes", () => {
  it("an unknown block's nested items are read for their text and sources; its type is listed", () => {
    const a = parseAiMode({
      keyword: "k",
      items: [
        {
          type: "ai_overview",
          markdown: "Intro.",
          items: [
            { type: "ai_overview_carousel", items: [{ type: "ai_overview_carousel_item", title: "Card one", items: [{ markdown: "Deep text.", references: [{ url: "https://deep.example/a", domain: "deep.example" }] }] }, { type: "x", text: "Card two text." }] },
          ],
        },
      ],
    });
    assert.deepEqual(a.unknownTypes, ["ai_overview_carousel"]);
    const salvaged = a.parts[0];
    assert.ok(salvaged.kind === "text");
    assert.equal(salvaged.markdown, "Deep text.\n\nCard two text.");
    assert.deepEqual(salvaged.references.map((r) => r.domain), ["deep.example"]);
  });

  it("aiModeLive writes one log line naming the block types it could not draw", async () => {
    withLogin();
    const sampleWithDrift = live();
    (sampleWithDrift.tasks[0].result[0].items as Record<string, unknown>[])[0].items = [{ type: "ai_overview_future_widget", markdown: "x" }];
    const stub = stubDfs(() => sampleWithDrift);
    const warned: string[] = [];
    const realWarn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
    try {
      await aiModeLive({ keyword: "drift check" });
      assert.deepEqual(warned, ['[ai-mode] block types not drawn as such: ai_overview_future_widget (keyword "drift check")']);
    } finally {
      console.warn = realWarn;
      stub.restore();
      withoutLogin();
    }
  });

  it("a second ai_overview item is merged, not dropped: its blocks and sources after the first's", () => {
    const one = { type: "ai_overview", markdown: "First.", references: [{ url: "https://a.example/1", domain: "a.example" }], items: [{ type: "ai_overview_element", markdown: "First." }] };
    const two = { type: "ai_overview", markdown: "Second.", references: [{ url: "https://b.example/2", domain: "b.example" }], items: [{ type: "ai_overview_element", markdown: "Second." }] };
    const a = parseAiMode({ keyword: "k", items: [one, two] });
    assert.equal(a.markdown, "First.\n\nSecond.");
    assert.equal(a.parts.length, 2);
    assert.deepEqual(a.references.map((r) => [r.position, r.domain]), [[1, "a.example"], [2, "b.example"]]);
    assert.deepEqual(a.unknownTypes, []);
  });

  it("javascript: and data: addresses never reach a link or an image; Open in Google only for https google", async () => {
    const { googleCheckUrl } = await import("../aimode-view");
    const bad = "javascript:alert(1)";
    const a = parseAiMode({
      check_url: bad,
      items: [
        {
          type: "ai_overview",
          markdown: "x",
          references: [{ url: bad, domain: "evil.example" }, { url: "data:text/html,<script>alert(1)</script>" }, { url: "https://ok.example/a" }],
          items: [
            { type: "ai_overview_element", markdown: "x", links: [{ url: bad, title: "l" }], images: [{ image_url: "data:image/svg+xml,<svg onload=alert(1)>" }] },
            { type: "ai_overview_shopping", items: [{ title: "P", url: bad, image_url: bad }] },
            { type: "ai_overview_paid", items: [{ title: "Ad", url: bad, images: [{ image_url: bad }] }] },
            { type: "ai_overview_video_element", title: "V", url: bad, image_url: bad },
          ],
        },
      ],
    });
    const urls = JSON.stringify(a);
    assert.doesNotMatch(urls, /javascript:|data:/);
    assert.deepEqual(a.references.map((r) => r.url), ["https://ok.example/a"]);
    assert.equal(a.checkUrl, "");
    assert.equal(googleCheckUrl("https://www.google.com/search?q=x"), "https://www.google.com/search?q=x");
    assert.equal(googleCheckUrl("https://www.google.co.uk/search?q=x"), "https://www.google.co.uk/search?q=x");
    for (const u of ["http://www.google.com/search", "https://google.com.evil.example/x", "https://evil.example/?google.com", "javascript:alert(1)"]) assert.equal(googleCheckUrl(u), "", u);
  });

  it("a rating keeps its type: Percents is a share, CustomMax is out of its own maximum, else stars", async () => {
    const { ratingText } = await import("../aimode-view");
    const a = parseAiMode({ items: [{ type: "ai_overview", items: [{ type: "ai_overview_shopping", items: [{ title: "P", rating: { rating_type: "Percents", value: 92, votes_count: 1200, rating_max: 100 } }] }] }] });
    const p = a.parts[0];
    assert.ok(p.kind === "shopping");
    assert.deepEqual(p.products[0].rating, { value: 92, votes: 1200, max: 100, type: "Percents" });
    assert.deepEqual(ratingText(p.products[0].rating), { text: "92%", star: false });
    assert.deepEqual(ratingText({ value: 8, max: 10, type: "CustomMax" }), { text: "8/10", star: false });
    assert.deepEqual(ratingText({ value: 4.6, max: 5, type: "Max5" }), { text: "4.6", star: true });
    assert.deepEqual(ratingText({ value: 4.6, max: 5 }), { text: "4.6", star: true }, "a run saved before the type was kept");
  });

  it("DataForSEO's own reason, out of the error the server passed on", async () => {
    const { dataForSeoReason } = await import("../aimode-view");
    assert.equal(dataForSeoReason("dataforseo task 40501: Invalid Field: 'language_code'."), "Invalid Field: 'language_code'. (40501)");
    assert.equal(dataForSeoReason("dataforseo 500: upstream down"), "upstream down (500)");
    assert.equal(dataForSeoReason("fetch failed"), "");
  });
});

describe("keyword and language edge cases", () => {
  it("clipping never leaves half an emoji", () => {
    const k = aiModePayload({ keyword: "a" + "😀".repeat(400) }).keyword as string;
    assert.ok(k.length <= AI_MODE_KEYWORD_MAX);
    assert.doesNotMatch(k, /[\ud800-\udbff](?![\udc00-\udfff])/, "no lone high surrogate");
    assert.doesNotMatch(k, /(?<![\ud800-\udbff])[\udc00-\udfff]/, "no lone low surrogate");
  });

  it("regional and script forms map; pt-PT is refused honestly, naming pt-BR", async () => {
    for (const [given, code] of [["nb-NO", "no"], ["nn-NO", "no"], ["nb", "no"], ["iw-IL", "he"], ["zh-Hans-CN", "zh-CN"], ["zh-Hant-TW", "zh-TW"], ["zh-HK", "zh-TW"], ["zh_SG", "zh-CN"], ["en-US", "en"]] as const) {
      const r = await checkAiModeLanguage(given);
      assert.equal(r.ok && r.code, code, given);
    }
    const pt = await checkAiModeLanguage("pt-PT");
    assert.equal(pt.ok, false);
    assert.match(pt.ok ? "" : pt.message, /yet; it answers in Portuguese \(Brazil\) \(pt-BR\)\. Ask in that instead; nothing was charged\.$/);
  });
});

describe("a shorter AI Mode answer (./fixtures/ai-mode.sample.json)", () => {
  const env = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/ai-mode.sample.json"), "utf8")) as { note: string; cost: number; result: Record<string, unknown>[] };
  const answer = aimode.parseAiMode(env.result[0]);

  it("is marked made up and cost the Live price", () => {
    assert.match(env.note, /^Made-up sample/);
    assert.equal(env.cost, 0.004);
  });

  it("reads whole: no part it doesn't know, its words, and the pages it cites", () => {
    assert.equal(answer.empty, false);
    assert.deepEqual(answer.unknownTypes, []);
    assert.equal(answer.parts.length, 9);
    assert.ok(aiModeWords(answer).length > 2000);
    assert.match(aiModeWords(answer), /rankwell/i);
    const cited = citationsOf(answer);
    assert.ok(cited.length >= 1);
    assert.equal(cited[0].domain, "tidewater-media.example");
    assert.equal(cited[0].url, "https://tidewater-media.example/best-seo-tools-for-a-local-business/link-data-and-site-auditing");
  });
});
