// The Overview's "presence over time": the moments it steps through (finished scans, review pulls and AI
// checks only), what the map, the AI share and the reviews were as of each moment, where the business wins
// on a scan, and the empty case (nothing measured: no steps, and the panel says how to build history).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const p = await import("../presence");
const { PresencePanel } = await import("../PresencePanel");
const { TimelineBar } = await import("../../timeline/TimelineBar");

const at = (d: number, h = 12) => new Date(Date.UTC(2026, 11, d, h)).toISOString();
const run = (id: string, kind: string, finished: string, status = "done", summary: Record<string, unknown> | null = null) => ({
  id,
  businessId: "b",
  kind,
  label: id,
  status,
  cost: 0.01,
  note: null,
  createdAt: finished,
  finishedAt: status === "done" ? finished : null,
  summary,
});
const metrics = (solv: number, top1: number) => ({ points: 25, found: 25, arp: 2.5, atrp: 2.5, solv, top3: Math.round(solv * 25), top1 });

describe("the moments", () => {
  const runs = [
    run("g2", "grid", at(6)),
    run("ai1", "ai", at(5, 13), "done", { share: 0.5, mentioned: 5, answers: 10 }),
    run("g1", "grid", at(5)),
    run("gaps", "gaps", at(5, 18)),
    run("rv", "reviews", at(4)),
    run("run", "grid", at(6, 18), "running"),
    run("bad", "ai", at(3), "failed"),
  ];
  it("are the finished scans, review pulls and AI checks, oldest first", () => {
    const steps = p.presenceSteps(runs as never);
    assert.deepEqual(
      steps.map((s) => s.items.map((i) => i.runId)),
      [["rv"], ["g1"], ["ai1"], ["g2"]],
    );
    assert.equal(p.stepWords(steps[0]), "1 review pull");
  });
  it("say what happened when several things finished together", () => {
    const steps = p.presenceSteps([run("a", "grid", at(5, 12)), run("b", "grid", new Date(Date.parse(at(5, 12)) + 60_000).toISOString()), run("c", "ai", new Date(Date.parse(at(5, 12)) + 120_000).toISOString())] as never);
    assert.equal(steps.length, 1);
    assert.equal(p.stepWords(steps[0]), "2 scans, 1 AI check");
  });
  it("are none when nothing was measured", () => {
    assert.deepEqual(p.presenceSteps([]), []);
    assert.deepEqual(p.presenceSteps([run("gaps", "gaps", at(5))] as never), []);
  });

  it("show the AI share of the newest check by then, and none before the first", () => {
    assert.equal(p.aiAsOf(runs as never, at(5, 12)), null);
    assert.equal(p.aiAsOf(runs as never, at(6))?.share, 0.5);
    assert.equal(p.aiAsOf(runs as never, at(6))?.runId, "ai1");
  });
});

describe("the map as of a moment", () => {
  const tracking = {
    competitors: [],
    keywords: [
      { keyword: "dentist", tracked: true, running: false, scans: [
        { runId: "s3", at: at(7), size: 5, radiusKm: 3, shape: "square", queue: "standard", m: metrics(0.4, 3) },
        { runId: "s2", at: at(6), size: 5, radiusKm: 3, shape: "square", queue: "standard", m: metrics(0.3, 2) },
        { runId: "s1", at: at(5), size: 5, radiusKm: 3, shape: "square", queue: "standard", m: metrics(0.2, 1) },
      ] },
      { keyword: "emergency dentist", tracked: true, running: false, scans: [
        { runId: "e1", at: at(6, 18), size: 5, radiusKm: 3, shape: "square", queue: "standard", m: metrics(0.7, 6) },
      ] },
      { keyword: "dentist near me", tracked: true, running: false, scans: [] },
    ],
  };
  it("is the keyword's newest scan by then, and nothing before its first", () => {
    const k = p.keywordOf(tracking as never, "Dentist");
    assert.equal(p.scanAsOf(k, at(6, 13))?.runId, "s2");
    assert.equal(p.scanAsOf(k, at(9))?.runId, "s3");
    assert.equal(p.scanAsOf(k, at(4)), null);
    assert.equal(p.scanAsOf(p.keywordOf(tracking as never, "dentist near me"), at(9)), null);
    assert.equal(p.scanAsOf(null, at(9)), null);
  });
  it("starts on the keyword with the most scans, then the one scanned last", () => {
    assert.equal(p.defaultKeyword(tracking as never), "dentist");
    const tie = { competitors: [], keywords: tracking.keywords.map((k) => ({ ...k, scans: k.scans.slice(0, 1) })) };
    assert.equal(p.defaultKeyword(tie as never), "dentist", "dentist's one scan is the newest");
    assert.equal(p.defaultKeyword(null), null);
  });
  it("fetches only the scans some moment shows, plus each keyword's newest", () => {
    const steps = [{ at: at(5, 13) }, { at: at(6, 19) }];
    assert.deepEqual(p.scansNeeded(tracking as never, steps).sort(), ["e1", "s1", "s2", "s3"].sort());
    assert.deepEqual(p.scansNeeded(null, steps), []);
  });
});

describe("reviews as of a moment", () => {
  const reviews = [
    { at: at(6), rating: 1 },
    { at: at(4), rating: 5 },
    { at: at(2), rating: 5 },
    { at: at(1), rating: 4 },
  ];
  const base = { rating: 3.8, reviewsCount: 4, reviews, coverage: { complete: true, since: null, gap: false } };
  it("counts the reviews posted by then and moves Google's rating by how those differ from all of them", () => {
    const then = p.reviewsAsOf(base, at(5));
    assert.equal(then.count, 3);
    // All four average 3.75, the first three 4.67: Google's 3.8 moved up by 0.92.
    assert.equal(then.rating, Math.round((3.8 + (14 / 3 - 3.75)) * 100) / 100);
    assert.deepEqual(p.reviewsAsOf(base, at(9)), { count: 4, rating: 3.8 });
    // Never above 5 stars.
    assert.equal(p.reviewsAsOf({ ...base, rating: 4.9 }, at(5)).rating, 5);
  });
  it("is unknown before the pulls reach back without a hole, and with nothing pulled", () => {
    const partial = { ...base, coverage: { complete: false, since: at(3), gap: false } };
    assert.deepEqual(p.reviewsAsOf(partial, at(2)), { count: null, rating: null });
    assert.equal(p.reviewsAsOf(partial, at(5)).count, 3);
    assert.deepEqual(p.reviewsAsOf(null, at(5)), { count: null, rating: null });
  });
  it("has no rating before the first review", () => {
    assert.deepEqual(p.reviewsAsOf(base, at(1, 0)), { count: 0, rating: null });
  });
});

describe("where you win", () => {
  it("sorts a scan's points by your rank, leaving out points without a result", () => {
    const YOU = "1";
    const points = [
      { cids: [YOU, "2"] },
      { cids: ["2", YOU] },
      { cids: ["2", "3", "4", "5", YOU] },
      { cids: [...Array.from({ length: 11 }, (_, i) => String(100 + i)), YOU] },
      { cids: ["2"] },
      { cids: null },
    ];
    assert.deepEqual(p.winBands(points, YOU), { points: 5, first: 1, top3: 1, mid: 1, low: 1, none: 1 });
  });
});

describe("AI by engine", () => {
  it("is each check's share of answers naming you, per engine", () => {
    const named = { engine: "chatgpt", state: "named", position: 1, cited: false };
    const not = { engine: "gemini", state: "not named", position: null, cited: false };
    const none = { engine: "gemini", state: "no answer", position: null, cited: false };
    const history = {
      checks: [{ id: "c1", at: at(5), engines: ["chatgpt", "gemini"], mode: "standard" }],
      rows: [
        { text: "q1", tracked: true, cells: [{ engines: [named, not], answered: 2, named: 1, avgPosition: 1 }] },
        { text: "q2", tracked: true, cells: [{ engines: [named, none], answered: 1, named: 1, avgPosition: 1 }] },
        { text: "q3", tracked: true, cells: [null] },
      ],
    };
    const shares = p.engineShares(history as never);
    assert.deepEqual(shares.map((s) => [s.engine, s.named, s.answered, s.share]), [["chatgpt", 2, 2, 1], ["gemini", 0, 1, 0]]);
    assert.deepEqual(p.engineShares(null), []);
  });
});

describe("the panel with nothing to play", () => {
  const business = { id: "biz-1", cid: "1", name: "Bright Smile Dental" };
  const tl = { count: 0, index: 0, playing: false, reduced: true, previous: null, setIndex() {}, play() {}, pause() {}, toggle() {}, step() {}, onKeyDown() {} };
  const html = renderToStaticMarkup(
    createElement(PresencePanel, {
      business: business as never,
      tl,
      keywords: [],
      keyword: null,
      onKeyword() {},
      now: { at: null, label: "Now", scan: null, ai: null, reviews: { count: null, rating: null } },
      before: null,
      data: null,
      fromData: null,
      loadingScan: false,
    }),
  );
  it("says how to build history, with links to scan, pull reviews and check AI", () => {
    assert.match(html, /no history to play/);
    for (const section of ["grid", "reviews", "ai"]) assert.ok(html.includes(`href="/local/${section}?business=biz-1"`), section);
  });
  it("can't play, and still shows every tile", () => {
    const bar = renderToStaticMarkup(createElement(TimelineBar, { tl, labels: [], compact: true }));
    assert.match(bar, /<button[^>]*disabled=""[^>]*aria-pressed="false"[^>]*>.*?Play/);
    for (const label of ["Top 3 share", "Average rank (ARP)", "#1 points", "Google rating", "Google reviews", "AI answers naming you"]) assert.ok(html.includes(label), label);
  });
});

describe("AI visibility over time", async () => {
  const { OverTime } = await import("../../ai/Playback");
  const { Leaderboard, Sources } = await import("../../ai/Results");
  const tl = (count: number) => ({ count, index: Math.max(0, count - 1), playing: false, reduced: true, previous: null, setIndex() {}, play() {}, pause() {}, toggle() {}, step() {}, onKeyDown() {} });
  const check = (id: string, at: string, share: number) => ({ id, at, a: { share, mentioned: Math.round(share * 10), answers: 10, avgPosition: 2 } });
  it("with one finished check, says how to build history and offers Ask all again", () => {
    const html = renderToStaticMarkup(createElement(OverTime, { tl: tl(1), checks: [check("c1", "2026-12-05T12:00:00Z", 0.5)] as never, cursor: "2026-12-05T12:00:00Z", domain: null, tracked: 13, onAskAll() {}, busy: false, disabled: false }));
    assert.match(html, /nothing to play yet/);
    assert.match(html, /Ask all 13 tracked questions again/);
  });
  it("with several, draws the share and the place over the checks, with no Ask all", () => {
    const checks = [check("c1", "2026-12-01T12:00:00Z", 0.4), check("c2", "2026-12-03T12:00:00Z", 0.5), check("c3", "2026-12-05T12:00:00Z", 0.6)];
    const html = renderToStaticMarkup(createElement(OverTime, { tl: tl(3), checks: checks as never, cursor: "2026-12-05T12:00:00Z", domain: ["2026-12-01T12:00:00Z", "2026-12-05T12:00:00Z"], tracked: 13, onAskAll() {}, busy: false, disabled: false }));
    assert.doesNotMatch(html, /Ask all/);
    assert.match(html, /Share of answers naming you, each check, as of [^"]*\. Named you: 60%/);
    assert.match(html, /Your average place/);
  });
  it("the compact bar in the tab bar names the check shown", () => {
    const html = renderToStaticMarkup(createElement(TimelineBar, { tl: tl(3), labels: ["Dec 1", "Dec 3", "Dec 5"], details: ["a", "b", "c"], compact: true }));
    assert.match(html, /aria-valuetext="Dec 5: c, 3 of 3"/);
  });
  const contender = (key: string, name: string, answers: number, you = false) => ({ key, name, domain: you ? "you.example" : null, cid: you ? null : key, you, known: true, answers, share: answers / 10, avgPosition: 2, first: 0, engines: [] });
  const a = {
    prompts: 2, asked: 10, answers: 10, mentioned: 4, share: 0.4, avgPosition: 2, cited: 1, waiting: 0, failed: 0, cost: 0, cells: [], engines: [],
    leaderboard: [contender("c:1", "Lakeside <b>Dental</b>", 8), contender("c:2", "Congress Dental", 6), contender("you", "Bright Smile Dental", 4, true)],
    sources: [{ domain: "yelp.com", answers: 9, share: 0.9, kind: "other", name: null }],
  };
  it("ranks who AI recommends with a crown and #1 on the first, names as plain text, and You marked", () => {
    const html = renderToStaticMarkup(createElement(Leaderboard, { a: a as never, reduced: true, compact: true }));
    assert.match(html, /#1/);
    assert.match(html, /aria-label="#1"|<svg[^>]*aria-hidden="true"/);
    assert.ok(html.includes("Lakeside &lt;b&gt;Dental&lt;/b&gt;"), "an AI's name is text, never markup");
    assert.match(html, /Bright Smile Dental<\/span>.*You/s);
    const order = ["Lakeside", "Congress", "Bright Smile"].map((n) => html.indexOf(n));
    assert.deepEqual([...order].sort((x, y) => x - y), order, "in rank order in the page");
  });
  it("lists the sites without a crown", () => {
    const html = renderToStaticMarkup(createElement(Sources, { a: a as never, reduced: true }));
    assert.doesNotMatch(html, /#1/);
    assert.match(html, /9 of 10 answers/);
  });
});

describe("AI visibility's Summary previews", async () => {
  const { SummaryPreviews, missedQuestions } = await import("../../ai/Previews");
  const cell = (prompt: number, engine: string, position: number | null, answered = true) => ({ key: `${prompt}:${engine}`, prompt, engine, status: "done", answered, named: [], position, cited: false, error: null, cost: 0 });
  const cells = [cell(0, "chatgpt", 1), cell(0, "gemini", null), cell(1, "chatgpt", null), cell(1, "gemini", null), cell(2, "chatgpt", 2), cell(2, "gemini", null, false)];
  it("lists the questions where engines answered without naming you, the most missed first", () => {
    const missed = missedQuestions({ cells } as never, ["best dentist", "dentist near <me>", "open saturday"]);
    assert.deepEqual(missed, [
      { prompt: "dentist near <me>", missed: ["chatgpt", "gemini"], answered: 2 },
      { prompt: "best dentist", missed: ["gemini"], answered: 2 },
    ]);
  });
  it("previews the top five with you highlighted, each engine's share, and the missed questions, each opening its tab", () => {
    const contender = (key: string, name: string, answers: number, you = false) => ({ key, name, domain: null, cid: you ? null : key, you, known: true, answers, share: answers / 10, avgPosition: 2, first: 0, engines: [] });
    const a = {
      cells,
      answers: 10,
      leaderboard: [contender("c:1", "A", 9), contender("c:2", "B", 8), contender("c:3", "C", 7), contender("c:4", "D", 6), contender("c:5", "E", 5), contender("c:6", "F", 4), contender("you", "Bright Smile Dental", 3, true)],
      engines: [{ engine: "chatgpt", asked: 3, answers: 3, mentioned: 2, share: 2 / 3, avgPosition: 1.5, cited: 0, waiting: 0, failed: 0 }],
      sources: [],
    };
    const html = renderToStaticMarkup(createElement(SummaryPreviews, { a: a as never, prompts: ["best dentist", "dentist near <me>", "open saturday"], reduced: true, onOpen() {} }));
    assert.doesNotMatch(html, />F</, "only the top five, plus you");
    assert.match(html, /Bright Smile Dental<\/span>.*You/s);
    assert.match(html, /67% · 2 of 3/);
    assert.ok(html.includes("dentist near &lt;me&gt;"), "questions are text");
    for (const open of ["See all", "Open engines", "Open questions"]) assert.ok(html.includes(open), open);
  });
});
