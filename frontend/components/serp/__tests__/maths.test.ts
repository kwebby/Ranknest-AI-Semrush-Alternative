// The numbers behind the charts and extra views, and where pictures may come from.
import assert from "node:assert/strict";
import { createElement } from "react";
import { describe, it } from "node:test";
import { mountTree } from "./tree";
import { open } from "./page"; // It also sets up the browser stand-ins that the imports below need.

const { blocksAbove, isGap, isOwn, placesOf, LONG_GAP } = await import("../places");
const { heatLevel, logScale, placeNames, siteColors } = await import("@/components/domain/positions");
const { monthsOf } = await import("@/components/backlinks/months");
const { addedWord, isWin, shortName, topicsOf, topicKeyOf, OTHER_TOPIC, SEED_TOPIC, WIN_KD, WIN_VOLUME } = await import("../keywords/keywords");
const { opensWith } = await import("../AiModeView");
const { besideCount, longSections, resultsHeight } = await import("../split");
const { SerpAnalysis } = await import("../SerpAnalysis");
const { Thumb } = await import("../Thumb");
const { OTHER, PALETTE } = await import("@/components/charts/Viz");

type SerpRow = import("@/lib/serp/types").SerpRow;
type KeywordRow = import("@/lib/keywords/types").KeywordRow;

describe("the SERP Analyzer's Page view", () => {
  const row = (rank: number) => ({ rank }) as SerpRow;
  const shape = (ranks: number[]) => placesOf(ranks.map(row)).map((i) => (isGap(i) ? `${i.from}-${i.to}` : i.row ? i.place : `(${i.place})`));

  it("has one entry for each place, and marks the ones no result holds", () => {
    assert.deepEqual(shape([1, 2, 3]), [1, 2, 3]);
    assert.deepEqual(shape([5, 2, 3]), ["(1)", 2, 3, "(4)", 5], "in place order, whatever order they came in");
  });

  it("draws a long gap as one line, so a far-off result can't stretch the page", () => {
    assert.deepEqual(shape([1, 1 + LONG_GAP]), [1, ...Array.from({ length: LONG_GAP - 1 }, (_, i) => `(${i + 2})`), 1 + LONG_GAP]);
    assert.deepEqual(shape([1, 100_000]), [1, "2-99999", 100_000]);
  });

  it("keeps two results in the same place, and leaves out any without one", () => {
    assert.deepEqual(shape([2, 2, 0, Number.NaN]), ["(1)", 2, 2]);
    assert.equal(blocksAbove([row(4), row(7)]), 3);
    assert.equal(blocksAbove([row(1)]), 0);
    assert.equal(blocksAbove([row(0)]), null);
  });

  it("knows the user's own site and its subdomains, and not a name that only ends the same", () => {
    assert.ok(isOwn("www.me.example", "me.example"));
    assert.ok(isOwn("Blog.me.example", "www.me.example"));
    assert.ok(!isOwn("notme.example", "me.example"));
    assert.ok(!isOwn("me.example", null));
    assert.ok(!isOwn("", "me.example"));
  });
});

describe("Competitor Analysis' charts", () => {
  it("give five sites a colour, and the rest share Other", () => {
    const sites = Array.from({ length: 12 }, (_, i) => `s${i}.example`);
    const colors = siteColors([sites[0], ...sites]);
    assert.equal(PALETTE.length, 5);
    assert.deepEqual(sites.map((s) => colors.get(s)), [...PALETTE, ...Array(7).fill(OTHER)], "and a repeated site keeps its own");
  });

  it("make a better position darker, and a site that doesn't rank none", () => {
    assert.deepEqual([1, 3, 4, 10, 11, 20, 21, 50, 51, 900, null, undefined].map(heatLevel), [4, 4, 3, 3, 2, 2, 1, 1, 0, 0, null, null]);
  });

  it("fit every value on the log scale, with few enough grid lines to read", () => {
    for (const values of [[], [0], [1], [7, 7], [812, 96_400], [1, 4e9], [Number.NaN, 30]]) {
      const { lo, hi, ticks, at } = logScale(values);
      assert.ok(lo > 0 && lo < hi, `${values}: ${lo} to ${hi}`);
      assert.ok(ticks.length >= 2 && ticks.length <= 6, `${values}: ${ticks}`);
      assert.deepEqual([at(lo), at(hi), ticks[0], ticks[ticks.length - 1]], [0, 100, lo, hi]);
      for (const v of values) assert.ok(at(v) >= 0 && at(v) <= 100 && (!(v >= 1) || (v >= lo && v <= hi)), `${v} is on it, at ${at(v)}`);
      assert.deepEqual(ticks, [...ticks].sort((a, b) => a - b));
    }
  });

  it("never put a name over a dot, another name or the edge, and leave it out when it can't fit", () => {
    const dot = (x: number, y: number) => ({ x, y, r: 10, label: 80 });
    assert.deepEqual(placeNames([dot(100, 100)], 400, 200), ["right"]);
    assert.deepEqual(placeNames([dot(380, 100)], 400, 200), ["left"]);
    const pile = Array.from({ length: 6 }, () => dot(200, 100));
    assert.deepEqual(placeNames(pile, 400, 200), ["right", "left", "above", "below", null, null], "one name on each side, and no more");
    const [first, second] = placeNames([dot(100, 100), dot(150, 100)], 400, 200);
    assert.deepEqual([first, second], ["left", "right"], "a name never covers the dot beside it");
    assert.deepEqual(placeNames([dot(20, 20)], 40, 40), [null]);
  });
});

describe("Backlink Analyzer's months", () => {
  const total = (date: string, rank = 412) => ({ date, rank, backlinks: 90, referringDomains: 30 });
  const change = (date: string) => ({ date, newBacklinks: 5, lostBacklinks: 2, newReferringDomains: 4, lostReferringDomains: 1 });
  const monthsFrom = (history: unknown[], newLost: unknown[]) => monthsOf({ history, newLost } as Parameters<typeof monthsOf>[0]);

  it("join both lists by month, oldest first, and leave what's missing empty instead of 0", () => {
    const [sep, oct, nov] = monthsFrom([total("2026-11-01"), total("2026-10-01")], [change("2026-11-30 00:00:00 +00:00"), change("2026-09-30")]);
    assert.deepEqual([sep.label, oct.label, nov.label], ["Sep 2026", "Oct 2026", "Nov 2026"]);
    assert.deepEqual([nov.domains, nov.newDomains, nov.lostDomains, nov.backlinks, nov.newBacklinks, nov.lostBacklinks], [30, 4, 1, 90, 5, 2]);
    assert.deepEqual([oct.newDomains, oct.lostBacklinks, sep.domains, sep.authority], [null, null, null, null]);
  });

  it("show authority from 0 to 100, like the score beside it", () => {
    assert.deepEqual([0, 412, 1000].map((rank) => monthsFrom([total("2026-11-01", rank)], [])[0].authority), [0, 41, 100]);
  });

  it("keep the last 12, and skip dates that aren't dates", () => {
    const dates = Array.from({ length: 14 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`);
    const months = monthsFrom([...dates.map((d) => total(d)), total("2026-13-01"), total("soon")], []);
    assert.deepEqual([months.length, months[0].key, months[11].key], [12, "2025-03", "2026-02"]);
  });
});

describe("Keyword Research's extra views", () => {
  const word = (keyword: string, searchVolume = 100) => ({ keyword, searchVolume }) as KeywordRow;
  const volume = (r: KeywordRow) => r.searchVolume ?? 0;

  it("count an easy win by both limits, and never without a difficulty", () => {
    assert.ok(isWin(WIN_KD, WIN_VOLUME));
    assert.ok(!isWin(WIN_KD + 1, WIN_VOLUME));
    assert.ok(!isWin(WIN_KD, WIN_VOLUME - 1));
    assert.ok(!isWin(null, 1e6));
  });

  it("find the first word a keyword adds, in any language, and treat a plural as the same word", () => {
    const seed = new Set(["tent"]);
    assert.deepEqual(["best tent", "tents", "tent for rain", "Tent", "čtyři tent"].map((k) => addedWord(k, seed)), ["best", "", "for", "", "čtyři"]);
  });

  it("put every keyword with volume in exactly one topic, with Other last", () => {
    const rows = [word("tent", 50), word("best tent", 10), word("best tents", 20), word("rare tent", 9999), word("no volume tent", 0)];
    const topics = topicsOf(rows, "tent", volume);
    assert.deepEqual(topics.map((t) => t.key), [SEED_TOPIC, "best", OTHER_TOPIC], "a word only one keyword adds is in Other");
    assert.deepEqual(topics.map((t) => t.volume), [50, 30, 9999]);
    assert.deepEqual(topics.flatMap((t) => t.rows).length, 4);
    assert.deepEqual(rows.map((r) => topicKeyOf(r, topics)), [SEED_TOPIC, "best", "best", OTHER_TOPIC, null]);
  });

  it("never draw more than eight topics", () => {
    const rows = [word("tent"), ...Array.from({ length: 20 }, (_, i) => [word(`w${i} tent`), word(`w${i} tents`)]).flat()];
    const topics = topicsOf(rows, "tent", volume);
    assert.equal(topics.length, 8);
    assert.equal(topics.flatMap((t) => t.rows).length, rows.length, "and none goes missing");
    assert.equal(topics[7].key, OTHER_TOPIC);
  });

  it("shorten a tile's name without losing which keyword it is", () => {
    assert.deepEqual(["best tent", "tent for rain", "best tent for rain", "tent", "boots"].map((k) => shortName(k, "tent")), ["best", "for rain", "best … for rain", "tent", "boots"]);
    assert.equal(shortName("boots", ""), "boots");
  });
});

describe("the AI analysis beside the results", () => {
  type Report = Parameters<typeof resultsHeight>[0];
  type Analysis = Parameters<typeof SerpAnalysis>[0]["analysis"];
  const analysis = (over: Partial<Analysis> = {}): Analysis =>
    ({ engine: "google", keyword: "x", intent: "Buy", summary: "Sum", facts: ["f"], relatedKeywords: ["w"], topicIdeas: ["i"], social: [{ platform: "X", ideas: ["s"] }], model: "sample", note: "Careful", ...over }) as Analysis;
  const rows = (n: number) => ({ rows: Array(n).fill({}) }) as unknown as Report;

  it("goes as far down as the results do, so neither side is left empty", () => {
    const all = longSections(analysis());
    const besideOf = (report: Report) => besideCount(all, resultsHeight(report, 10));
    assert.equal(besideOf(rows(0)), 0);
    assert.equal(besideOf(rows(5)), 1);
    assert.equal(besideOf(rows(10)), 2);
    assert.equal(besideOf(rows(100)), 2, "only one page of them shows");
    assert.equal(besideOf({ ...rows(8), aiSummary: "A long answer" }), 3);
    assert.deepEqual(longSections(analysis({ facts: [], social: [] })), ["words", "ideas"], "a section with nothing in it takes no room");
  });

  it("shows every section once, however it's split", async () => {
    const names = async (part: "all" | "beside" | "below", beside: number) => {
      const p = await open(() => createElement(SerpAnalysis, { analysis: analysis(), part, beside }));
      const found = [...p.find("section").map((el) => String(el.props["aria-label"])), ...["Intent:", "Careful"].filter((t) => p.tree.root.text.includes(t))];
      p.close();
      return found;
    };
    const whole = await names("all", 0);
    assert.deepEqual([...whole].sort(), ["Careful", "Intent:", "Related keywords", "Social content ideas", "Summary", "Top facts", "Topic ideas"]);
    for (let n = 0; n <= 4; n += 1) assert.deepEqual([...(await names("beside", n)), ...(await names("below", n))].sort(), [...whole].sort(), `${n} beside`);
  });
});

describe("AI Mode's answer", () => {
  it("shows a block's title once when its text already opens with it", () => {
    assert.ok(opensWith("### **Top picks:**\n\nText", "Top picks"));
    assert.ok(opensWith("\n  Top picks\nText", "top picks"));
    assert.ok(!opensWith("Top picks for rain\nText", "Top picks"));
    assert.ok(!opensWith("Text", ""));
  });
});

describe("pictures", () => {
  const shown = (src: string | null | undefined) => {
    const tree = mountTree(createElement(Thumb, { src, icon: "stand-in", className: "size-8" }));
    return { tree, img: () => tree.root.all.find((el) => el.tag === "img") };
  };

  it("come through this app, never straight from the site they're on", () => {
    for (const src of ["https://pictures.example/a.jpg", "//pictures.example/a.jpg"]) {
      const { tree, img } = shown(src);
      assert.match(String(img()?.props.src), /^\/api\/picture\?u=https%3A%2F%2Fpictures\.example%2Fa\.jpg&k=[0-9a-f]{32}$/);
      tree.unmount();
    }
  });

  it("are a stand-in when there's none, the address isn't safe, or it won't load", async () => {
    for (const src of [null, undefined, "", "javascript:alert(1)", "/api/cron", "http://127.0.0.1:7171/api/cron", "http://192.168.1.1/x.png"]) {
      const { tree, img } = shown(src);
      assert.equal(img(), undefined, String(src));
      assert.equal(tree.root.text, "stand-in", String(src));
      tree.unmount();
    }
    const { tree, img } = shown("https://pictures.example/gone.jpg");
    (img()!.props.onError as () => void)();
    await tree.settle();
    assert.equal(img(), undefined);
    assert.equal(tree.root.text, "stand-in");
    tree.unmount();
  });
});
