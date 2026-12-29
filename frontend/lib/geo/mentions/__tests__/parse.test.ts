// Made-up samples in DataForSEO's shape through the parser, plus what a hostile or sloppy payload does.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sample } from "./setup";
import { whoOf } from "../../visibility/parse";
import { CLIP, bestPerQuestion, clipAnswer, fanOutOf, isoOf, monthlyOf, parseBrands, parseHistory, parseSearch, recordOf } from "../parse";
import { markMentions, readableAnswer } from "../highlight";

type Env = { cost: number; tasks: { cost: number; result: Record<string, unknown>[] }[] };

describe("the search_mentions sample", () => {
  const env = sample<Env>("search-mentions-live");
  const result = env.tasks[0].result[0];
  const who = whoOf("en.wikipedia.org", "velmora");

  it("reads every field the docs name", () => {
    const page = parseSearch(result, "google", who);
    assert.equal(page.total, 12000);
    assert.equal(page.got, 3);
    const r = page.records[0];
    assert.equal(r.question, "velmora motor works");
    assert.equal(r.platform, "google");
    assert.equal(r.model, "google_ai_overview");
    assert.equal(r.locationCode, 2840);
    assert.equal(r.languageCode, "en");
    assert.equal(r.aiSearchVolume, 1500000);
    assert.equal(r.monthly.length, 12);
    assert.deepEqual(r.monthly.at(-1), { year: 2026, month: 3, volume: 1500000 }, "oldest month first");
    assert.equal(r.firstResponseAt, "2025-11-09T04:00:00.000Z");
    assert.equal(r.lastResponseAt, "2026-05-14T18:00:00.000Z");
    assert.equal(r.webSearch, true);
    assert.equal(r.sources.length, 7);
    assert.equal(r.citedUrl, "https://en.wikipedia.org/wiki/Cars_compared");
    assert.equal(r.citedRank, 2);
    assert.equal(r.sources[1].you, true);
    assert.equal(r.named, true, "the answer says Velmora");
    assert.deepEqual(r.searchResults, [], "null for Google");
    assert.deepEqual(r.brandEntities, []);
    assert.deepEqual(r.fanOut, []);
  });

  it("drops the #:~:text= fragment AI Overviews put on a source's link", () => {
    const page = parseSearch(result, "google", who);
    assert.ok(page.records[1].sources.every((s) => !s.url.includes("#:~:")));
  });

  it("accepts total_count missing, and offset under either name (the docs' table and JSON disagree)", () => {
    assert.equal(parseSearch({ items: [{ question: "q" }], current_offset: 0 }, "google", who).total, 1);
    assert.equal(parseSearch({ items: null }, "google", who).got, 0);
    assert.equal(parseSearch(null, "google", who).total, 0);
  });
});

describe("the Help Center's ChatGPT example: a differently-shaped row", () => {
  const item = sample<{ tasks: { result: Record<string, unknown>[] }[] }>("search-mentions-chatgpt-help").tasks[0].result[0];

  it("reads monthly_searches as an object and fan_out_queries as strings, with no rank on the sources", () => {
    const r = recordOf(item, "google", whoOf("www.flintmill.example", "Framely"))!;
    assert.equal(r.platform, "chat_gpt", "the row says which");
    assert.deepEqual(r.monthly, [
      { year: 2026, month: 3, volume: 5100 },
      { year: 2026, month: 4, volume: 5600 },
      { year: 2026, month: 5, volume: 5000 },
    ]);
    assert.deepEqual(r.fanOut, ["compare photo editors by layer control"]);
    assert.equal(r.citedRank, 2, "its place in the list, with no rank field");
    assert.ok(r.citedUrl?.startsWith("https://www.flintmill.example/"));
    assert.equal(r.named, true);
  });
});

describe("tolerant, and safe to store", () => {
  const who = whoOf("kelmio.example", "Kelmio");

  it("fan_out_queries: strings or objects, deduped, clipped", () => {
    assert.deepEqual(fanOutOf(["a b", " A  B ", { query: "c" }, { text: "d" }, { keyword: "e" }, { nope: 1 }, null, 7]), ["a b", "c", "d", "e"]);
    assert.equal(fanOutOf(Array.from({ length: 50 }, (_, i) => `q${i}`)).length, CLIP.fanOut);
    assert.deepEqual(fanOutOf("not a list"), []);
  });

  it("legacy position→rank, a brand entity as a bare string, a javascript: link dropped", () => {
    const r = recordOf(
      {
        question: "q",
        sources: [
          { url: "javascript:alert(1)", title: "x" },
          { url: "https://kelmio.example/a?utm_source=chatgpt.com", domain: "www.kelmio.example", position: 4 },
        ],
        brand_entities: ["Kelmio", { title: "Other", category: "seo", rank: 2 }],
      },
      "chat_gpt",
      who,
    )!;
    assert.equal(r.sources.length, 1);
    assert.equal(r.citedUrl, "https://kelmio.example/a");
    assert.equal(r.citedRank, 4);
    assert.deepEqual(r.brandEntities[0], { title: "Kelmio", category: "", rank: 1 });
    assert.equal(r.named, true, "named by the brand entities, even with no answer text");
  });

  it("a javascript: link is not a citation, even when its domain field says it's yours", () => {
    const r = recordOf({ question: "q", sources: [{ url: "javascript:alert(1)", domain: "kelmio.example", title: "x" }, { url: "data:text/html,x", domain: "www.kelmio.example" }] }, "chat_gpt", who)!;
    assert.equal(r.citedUrl, null);
    assert.equal(r.sources.length, 0);
    const bare = recordOf({ question: "q", sources: [{ domain: "kelmio.example", title: "domain only" }] }, "chat_gpt", who)!;
    assert.equal(bare.citedUrl, "https://kelmio.example", "a source with only a domain still counts");
  });

  it("no question, no row; a NUL or control character never reaches Postgres", () => {
    assert.equal(recordOf({ question: "  " }, "google", who), null);
    const r = recordOf({ question: "a\u0000b", answer: "x\u0000y\nz", sources: [{ url: "https://a.com", snippet: "s\u0000", title: "t\u0007" }] }, "google", who)!;
    const all = JSON.stringify(r);
    assert.ok(!all.includes("\\u0000") && !all.includes("\\u0007"));
    assert.equal(r.answer, "xy\nz", "lines stay");
  });

  it("a clip through an emoji, or a lone surrogate in the payload, can't sink a batch of JSONB", () => {
    const r = recordOf({ question: `${"q".repeat(CLIP.question - 1)}😀 tail`, sources: [{ url: "https://a.com", title: `${"t".repeat(CLIP.title - 1)}😀`, snippet: "x\ud83d y" }], fan_out_queries: ["\ude00 lone"] }, "google", who)!;
    const all = JSON.stringify(r);
    assert.ok(!/\\ud[89ab]/i.test(all) && !/\\ud[c-f]/i.test(all), all.slice(0, 200));
    assert.equal(r.sources[0].text, "x y");
  });

  it("clips what a hostile payload sends, and never loses your own entry past the clip", () => {
    const sources = Array.from({ length: 60 }, (_, i) => ({ url: `https://s${i}.com/${"p".repeat(2000)}`, title: "T".repeat(900), snippet: "S".repeat(900), rank: i + 1 }));
    sources.push({ url: "https://kelmio.example/deep", title: "Mine", snippet: "", rank: 61 });
    const r = recordOf({ question: "Q".repeat(5000), answer: "A".repeat(50_000), sources }, "google", who)!;
    assert.equal(r.question.length, CLIP.question);
    assert.ok(r.answer.length <= CLIP.answer);
    assert.equal(r.sources.length, CLIP.sources);
    assert.ok(r.sources.every((s) => s.url.length <= CLIP.url && s.title.length <= CLIP.title && s.text.length <= CLIP.text));
    assert.ok(r.sources.some((s) => s.you), "your source is kept");
    assert.equal(r.citedRank, 61);
    assert.ok(JSON.stringify(r).length < 50_000);
  });

  it("a mention past the clip stays in the clipped answer", () => {
    const answer = `${"word ".repeat(4000)}Kelmio is mentioned here. ${"tail ".repeat(100)}`;
    const clipped = clipAnswer(answer, who);
    assert.ok(clipped.length <= CLIP.answer);
    assert.ok(clipped.includes("Kelmio"));
  });

  it("dates: DataForSEO's format or nothing", () => {
    assert.equal(isoOf("2025-11-09 04:05:50 +00:00"), "2025-11-09T04:05:50.000Z");
    assert.equal(isoOf("nonsense"), null);
    assert.equal(isoOf(null), null);
  });

  it("monthly: junk months are left out, and the newest 24 kept", () => {
    assert.deepEqual(monthlyOf([{ year: 2026, month: 13, search_volume: 1 }, { year: 2026, month: 1, search_volume: 2 }, {}]), [{ year: 2026, month: 1, volume: 2 }]);
    assert.equal(monthlyOf(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`20${20 + Math.floor(i / 12)}-${(i % 12) + 1}`, i]))).length, CLIP.months);
    assert.deepEqual(monthlyOf(null), []);
  });

  it("one row per question × platform × market: the one that cites you wins", () => {
    const a = recordOf({ question: "Same Q", model_name: "m1", sources: [{ url: "https://other.com" }], last_response_at: "2026-01-02 00:00:00 +00:00" }, "chat_gpt", who)!;
    const b = recordOf({ question: "same  q", model_name: "m2", sources: [{ url: "https://kelmio.example/x" }], last_response_at: "2026-01-01 00:00:00 +00:00" }, "chat_gpt", who)!;
    const c = recordOf({ question: "same q", location_code: 2276, language_code: "de" }, "chat_gpt", who)!;
    const out = bestPerQuestion([a, b, c]);
    assert.equal(out.length, 2, "another market is its own row");
    assert.equal(out.find((r) => r.locationCode === 2840)?.model, "m2");
  });
});

describe("the top_mentioned_brands sample", () => {
  const result = sample<Env>("top-mentioned-brands-live").tasks[0].result[0];
  it("reads brand + total; most mentioned first; marks you", () => {
    const rows = parseBrands(result, whoOf("velmora.example", "Velmora"));
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.find((r) => r.brand === "Velmora"), { brand: "Velmora", mentions: 600, aiSearchVolume: 6000, you: true });
    assert.equal(rows.filter((r) => r.you).length, 1);
  });
  it("no total: falls back to the platform facet; junk items are left out", () => {
    const rows = parseBrands({ items: [{ brand: "A", platform: [{ key: "chat_gpt", mentions: 3, ai_search_volume: 9 }] }, { nope: 1 }] }, whoOf("x.com", "x"));
    assert.deepEqual(rows, [{ brand: "A", mentions: 3, aiSearchVolume: 9, you: false }]);
    assert.deepEqual(parseBrands(null, whoOf("x.com", "x")), []);
  });
});

describe("the historical sample", () => {
  it("one row per month, oldest first", () => {
    const rows = parseHistory(sample<Env>("historical-live").tasks[0].result[0]);
    assert.equal(rows.length, 12);
    assert.ok(rows[0].year * 12 + rows[0].month < rows[11].year * 12 + rows[11].month);
    assert.deepEqual(rows[11], { year: 2026, month: 6, mentions: 8, aiSearchVolume: 340 });
    assert.deepEqual(parseHistory({ items: [{ year: 2026, month: 99, metrics: {} }] }), []);
  });
});

describe("the answer as text with your mention marked", () => {
  const who = whoOf("kelmio.example", "Kelmio");
  it("reads markdown as text: links gone, citation numbers kept", () => {
    assert.equal(readableAnswer("**Kelmio** is `good`.[](https://x.com) [[1]](https://x.com/a) ![pic](https://x.com/p.png) see [the docs](https://y.com)"), "Kelmio is good.[1]  see the docs");
  });
  it("marks the brand and the domain, any case, and nothing inside another word", () => {
    const parts = markMentions("Try KELMIO or www.kelmio.example, not kelmioish.", who);
    assert.deepEqual(parts.filter((p) => p.mark).map((p) => p.text), ["KELMIO", "www.kelmio.example"]);
    assert.equal(parts.map((p) => p.text).join(""), "Try KELMIO or www.kelmio.example, not kelmioish.", "not a character lost");
  });
  it("is text: HTML in an answer stays characters", () => {
    const parts = markMentions("<img src=x onerror=alert(1)> Kelmio", who);
    assert.equal(parts[0].mark, false);
    assert.ok(parts[0].text.includes("<img"), "handed over as a text part; React renders it as text");
    assert.deepEqual(markMentions("", who), []);
  });
  it("marks every name the user goes by: the report's brand and the one the rows were fetched for", () => {
    const parts = markMentions("Kelmio Tools and Kelmio, at kelmio.example.", [whoOf("kelmio.example", "Kelmio Tools"), whoOf("kelmio.example", "Kelmio")]);
    assert.deepEqual(parts.filter((p) => p.mark).map((p) => p.text), ["Kelmio Tools", "Kelmio", "kelmio.example"]);
  });
  it("a domain with regex characters in it can't break the pattern", () => {
    assert.ok(markMentions("a(b.com", { domain: "a(b.com", re: null }).some((p) => p.mark));
  });
});
