// The four engine charts drawn to HTML (react-dom/server), as a screen reader and the first paint see
// them: an accessible name and a hidden summary, a legend for two or more series, the series' own
// colours (and never on text), the order rows are drawn in, and the empty, single-item, zero-total-day
// and missing-value cases. No NaN anywhere.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Dumbbell, Lanes, QuadrantScatter, ShareArea, Waffle, type EngineSeries } from "../index";

const G: EngineSeries = { key: "google", label: "Google", color: "var(--s1)", icon: createElement("i", { "data-logo": "google" }) };
const B: EngineSeries = { key: "bing", label: "Bing", color: "var(--s2)", icon: createElement("i", { "data-logo": "bing" }) };

// The components are generic; the tests hand them plain props.
const draw = (type: unknown, props: object): string => renderToStaticMarkup(createElement(type as (p: object) => null, props));

/** The text of the element whose id the chart's aria-describedby names. */
function summaryOf(html: string): string {
  const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
  assert.ok(id, "the chart points at a summary");
  const text = new RegExp(`id="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>([^<]*)<`).exec(html)?.[1];
  assert.ok(text, "the summary is in the page");
  assert.match(html, new RegExp(`<p id="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" class="sr-only">`), "the summary is visually hidden");
  return text.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
}

const count = (html: string, re: RegExp): number => (html.match(new RegExp(re.source, "g")) ?? []).length;
const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

/** Checks that hold for every chart: no NaN, and no text in a series colour. */
function sound(html: string) {
  assert.doesNotMatch(html, /NaN|Infinity|undefined/);
  assert.doesNotMatch(html, /(^|[^-])color:var\(--s\d\)/, "text is in ink, never in a series colour");
}

describe("ShareArea", () => {
  const days = [
    { date: "2026-11-01", google: 900, bing: 100 },
    { date: "2026-11-02", google: 850, bing: 150 },
    { date: "2026-11-03", google: 0, bing: 0 },
    { date: "2026-11-04", google: 700 },
    { date: "2026-11-05", google: 600, bing: 200 },
  ];
  const html = draw(ShareArea, { points: days, series: [G, B], label: "Share of clicks by search engine", unit: "clicks" });

  it("has a name, a hidden summary with each engine's total and share, and a focusable plot", () => {
    sound(html);
    assert.match(html, /role="img" aria-label="Share of clicks by search engine"/);
    assert.match(html, /tabindex="0"/);
    const summary = summaryOf(html);
    assert.match(summary, /Nov 1, 2026 to Nov 5, 2026/);
    assert.match(summary, /Google 3,050 clicks \(87\.1%\), Bing 450 clicks \(12\.9%\)\. Total 3,500 clicks\./);
    assert.match(summary, /One day has no clicks and is left as a gap/);
  });
  it("has a legend in the series' order, with their colours, logos and shares", () => {
    const legend = /data-legend[^]*?<\/div>/.exec(html)?.[0] ?? "";
    assert.ok(legend.indexOf("Google") < legend.indexOf("Bing"));
    assert.match(legend, /background-color:var\(--s1\)[^]*data-logo="google"[^]*Google[^]*87\.1%/);
    assert.match(legend, /background-color:var\(--s2\)[^]*data-logo="bing"[^]*Bing[^]*12\.9%/);
    assert.match(legend, /aria-hidden="true" class="inline-flex shrink-0 items-center"><i data-logo/, "the logo is hidden beside the written name");
  });
  it("draws a 0–100% scale, and leaves the zero-total day as a gap between two runs", () => {
    assert.match(text(html), /0% 50% 100%/);
    // Days 1–2 are one run, day 4–5 another: two bands for each engine, never one across the gap.
    assert.equal(count(html, /<path d="M[^"]*" fill="var\(--s1\)"/), 2);
    assert.equal(count(html, /<path d="M[^"]*" fill="var\(--s2\)"/), 2);
    // Only Google's band has a line on top: Bing's top is the chart's 100% edge.
    assert.equal(count(html, /stroke="var\(--s1\)" stroke-width="2"/), 2);
    assert.equal(count(html, /stroke="var\(--s2\)"/), 0);
  });
  it("stacks raw values on one scale when absolute, with a line on the top band", () => {
    const raw = draw(ShareArea, { points: days, series: [G, B], label: "Clicks by engine", absolute: true });
    sound(raw);
    assert.doesNotMatch(text(raw), /100%/);
    assert.match(text(raw), / 500 /);
    assert.equal(count(raw, /<path d="M[^"]*" fill="var\(--s1\)"/), 1, "a total of 0 is a real 0 when absolute, so no gap");
    assert.ok(count(raw, /stroke="var\(--s2\)"/) >= 1);
    assert.match(summaryOf(raw), /Total 3,500\./);
  });
  it("draws a single day, and says No data when there is nothing to share", () => {
    const one = draw(ShareArea, { points: [days[0]], series: [G, B], label: "One day" });
    sound(one);
    assert.equal(count(one, /<rect /), 2);
    assert.match(summaryOf(one), /Google 900 \(90%\), Bing 100 \(10%\)/);
    for (const points of [[], [days[2]], [{ date: "2026-11-09" }]]) {
      const none = draw(ShareArea, { points, series: [G, B], label: "Share of clicks" });
      assert.match(none, /data-chart="share-area"/);
      assert.match(text(none), /Share of clicks: No data/);
    }
  });
  it("keeps each series' colour whatever else is shown", () => {
    const alone = draw(ShareArea, { points: days, series: [B], label: "Bing only", absolute: true });
    assert.match(alone, /fill="var\(--s2\)"/);
    assert.doesNotMatch(alone, /var\(--s1\)/);
    assert.doesNotMatch(alone, /data-legend/, "one series needs no legend");
  });
});

describe("Lanes", () => {
  // What made the stacked chart unreadable: Bing a few % of Google, and missing the last two days.
  const days = [
    { date: "2026-11-01", google: 900, bing: 20 },
    { date: "2026-11-02", google: 850, bing: 30 },
    { date: "2026-11-03", google: 700, bing: 10 },
    { date: "2026-11-04", google: 800 },
    { date: "2026-11-05", google: 750 },
  ];
  const lanes = draw(Lanes, { points: days, series: [G, B], label: "Clicks per day, Google and Bing", unit: "clicks" });

  it("gives each series its own lane, named with its total and share, on its own scale", () => {
    sound(lanes);
    assert.match(lanes, /data-chart="engine-lanes"/);
    assert.match(lanes, /role="img" aria-label="Clicks per day, Google and Bing"/);
    assert.ok(lanes.indexOf('data-lane="google"') < lanes.indexOf('data-lane="bing"'), "top lane first");
    assert.match(text(lanes), /Google 4,000 clicks \(98\.5%\)/);
    assert.match(text(lanes), /Bing 60 clicks \(1\.5%\)/);
    // Google's scale runs to 1,000, Bing's to 40: Bing's line is drawn across its lane, not on Google's.
    const google = /data-lane="google"[^]*?data-lane="bing"/.exec(lanes)?.[0] ?? "";
    const bing = lanes.slice(lanes.indexOf('data-lane="bing"'));
    assert.match(text(google), / 1\.0k /);
    assert.doesNotMatch(text(bing), / 1\.0k /);
    assert.match(text(bing), / 0 20 40 /);
    assert.equal(count(lanes, /stroke="var\(--s1\)" stroke-width="2"/), 1, "one unbroken Google line");
    assert.equal(count(lanes, /stroke="var\(--s2\)" stroke-width="2"/), 1, "Bing's three days, then a gap");
    const summary = summaryOf(lanes);
    assert.match(summary, /Nov 1, 2026 to Nov 5, 2026\. Each on its own scale\. Google 4,000 clicks \(98\.5%\), Bing 60 clicks \(1\.5%\)\. Total 4,060 clicks\./);
    assert.match(summary, /Bing has no data for 2 days, left as gaps\./);
  });
  it("leaves a missing day as a gap: Bing's line never drops to 0 for the days it isn't there", () => {
    const bingLine = /<path d="(M[^"]*)" fill="none" stroke="var\(--s2\)"/.exec(lanes)?.[1] ?? "";
    assert.equal(bingLine.split("L").length, 3, "three points: Nov 1 to 3");
    assert.doesNotMatch(bingLine, /^M 0\.00 [^L]*L 25\.00 [^L]*L 50\.00 [^L]*L 75/);
  });
  it("draws one series as one lane, and says No data when there's nothing", () => {
    const one = draw(Lanes, { points: days, series: [B], label: "Bing clicks" });
    sound(one);
    assert.equal(count(one, /data-lane=/), 1);
    assert.doesNotMatch(one, /var\(--s1\)/);
    const none = draw(Lanes, { points: [], series: [G, B], label: "Clicks" });
    assert.match(none, /data-chart="engine-lanes"/);
    assert.match(text(none), /Clicks: No data/);
    const absent = draw(Lanes, { points: days.map((d) => ({ date: d.date, google: d.google })), series: [G, B], label: "Clicks" });
    assert.match(text(absent), /No Bing data/, "an engine with no days says so in its lane");
  });

  describe("share", () => {
    const share = draw(Lanes, { points: days, series: [G, B], mode: "share", label: "Share of clicks by search engine", unit: "clicks" });
    it("follows the smaller engine's share of each day on a scale that fits it, with its overall share dashed", () => {
      sound(share);
      assert.match(share, /data-chart="share-line"/);
      assert.equal(count(share, /data-lane=/), 1);
      assert.match(share, /data-lane="bing"/);
      assert.match(text(share), /Bing's share of each day/);
      assert.match(text(share), /1\.5% overall/);
      assert.match(share, /stroke-dasharray="4 3"/);
      assert.doesNotMatch(text(share), /100%/, "no 0–100% band with a sliver at the top");
      assert.match(text(share), / 4% /, "Bing's days run 1.4% to 3.4%, so the scale stops at 4%");
      const legend = /data-legend[^]*?<\/div>/.exec(share)?.[0] ?? "";
      assert.match(legend, /Google[^]*98\.5%[^]*Bing[^]*1\.5%/);
      const summary = summaryOf(share);
      assert.match(summary, /Bing's share of each day's clicks runs from 1\.4% to 3\.4%\. Over the whole period: Google 4,000 clicks \(98\.5%\), Bing 60 clicks \(1\.5%\)\./);
    });
    it("leaves the days Bing is missing as a gap, never a 0% share", () => {
      const line = /<path d="(M[^"]*)" fill="none" stroke="var\(--s2\)"/.exec(share)?.[1] ?? "";
      assert.equal(line.split("L").length, 3);
    });
    it("says No data when no day can be split", () => {
      const none = draw(Lanes, { points: days.slice(3), series: [G, B], mode: "share", label: "Share of clicks" });
      assert.match(none, /data-chart="share-line"/);
      assert.match(text(none), /Share of clicks: No data/);
      assert.match(text(draw(Lanes, { points: days, series: [G], mode: "share", label: "Share" })), /Share: No data/, "a share needs two series");
    });
  });
});

describe("Dumbbell", () => {
  const rows = [
    { label: "tents", google: 3, bing: 6 },
    { label: "camping stoves", google: 12, bing: 2 },
    { label: "sleeping bags", google: 4 },
    { label: "hiking boots", google: 5, bing: 5 },
    { label: "a very long query that should be cut short in its column", google: 20, bing: 18 },
  ];
  const props = { rows, series: [G, B], label: "Positions on Google and Bing", lowerIsBetter: true, labelHeader: "Query", missing: (name: string) => `not in ${name}'s top queries` };
  const html = draw(Dumbbell, props);
  const order = (h: string) => [...h.matchAll(/<span class="sr-only">([^:<]+):/g)].map((m) => m[1]);

  it("has a name, a summary of who's ahead, and a legend", () => {
    sound(html);
    assert.match(html, /role="list" aria-label="Positions on Google and Bing"/);
    assert.equal(summaryOf(html), "5 rows, Google against Bing, where lower is better. Google better on 1, Bing better on 2, the same on 1. Only Google has 1. Sorted biggest gap first.");
    assert.match(html, /data-legend[^]*var\(--s1\)[^]*Google[^]*var\(--s2\)[^]*Bing/);
    assert.match(text(html), /← Better Worse →/);
  });
  it("says each row's values and the gap in words", () => {
    const said = text(html);
    assert.match(said, /tents: Google 3, Bing 6\. Google 3 places better\./);
    assert.match(said, /camping stoves: Google 12, Bing 2\. Bing 10 places better\./);
    assert.match(said, /hiking boots: Google 5, Bing 5\. The same on both\./);
  });
  it("shows a missing value as one dot and words", () => {
    assert.match(text(html), /sleeping bags: Google 4\. Not in Bing's top queries\./);
    const row = /sleeping bags: [^]*?<\/li>/.exec(html)?.[0] ?? "";
    assert.equal(count(row, /rounded-full border-2 border-panel/), 1);
    assert.match(row, /background-color:var\(--s1\)/);
    assert.match(text(row), /4 · not in Bing's top queries/);
  });
  it("sorts by gap, by either engine, or as given", () => {
    assert.deepEqual(order(html), ["camping stoves", "tents", "a very long query that should be cut short in its column", "hiking boots", "sleeping bags"]);
    assert.deepEqual(order(draw(Dumbbell, { ...props, sort: "a" })), ["tents", "sleeping bags", "hiking boots", "camping stoves", "a very long query that should be cut short in its column"]);
    assert.deepEqual(order(draw(Dumbbell, { ...props, sort: "b" })), ["camping stoves", "hiking boots", "tents", "a very long query that should be cut short in its column", "sleeping bags"]);
    assert.deepEqual(order(draw(Dumbbell, { ...props, sort: "none" })), rows.map((r) => r.label));
  });
  it("truncates a long label and keeps it whole in its title", () => {
    assert.match(html, /<span class="truncate" title="a very long query that should be cut short in its column">/);
  });
  it("is one Tab stop with rows of a fixed height, and rows become buttons when they can be picked", () => {
    assert.equal(count(html, /tabindex="0"/), 1);
    assert.equal(count(html, /data-mark=""/), 5);
    assert.equal(count(html, /height:28px/), 5);
    const pickable = draw(Dumbbell, { ...props, onPick: () => {}, picked: "tents", rowHeight: 32, maxHeight: 400 });
    assert.equal(count(pickable, /<button type="button" aria-pressed="(true|false)"/), 5);
    assert.match(pickable, /aria-pressed="true"[^>]*tabindex="0"[^>]*>[^]*?tents:/);
    assert.match(pickable, /overflow-y-auto" style="max-height:400px"/);
    assert.equal(count(pickable, /height:32px/), 5);
  });
  it("handles one row, 200 rows, and none", () => {
    sound(draw(Dumbbell, { ...props, rows: [rows[0]] }));
    const many = draw(Dumbbell, { ...props, rows: Array.from({ length: 200 }, (_, i) => ({ label: `q${i}`, google: 1 + (i % 40), bing: 1 + ((i * 7) % 50) })) });
    sound(many);
    assert.equal(count(many, /data-mark=""/), 200);
    assert.match(text(draw(Dumbbell, { ...props, rows: [] })), /Positions on Google and Bing: No data/);
  });
  it("writes higher-is-better gaps with a unit", () => {
    const clicks = draw(Dumbbell, { rows: [{ label: "tents", google: 120, bing: 20 }], series: [G, B], label: "Clicks", unit: ["click", "clicks"] });
    assert.match(text(clicks), /Google 100 clicks more/);
    assert.doesNotMatch(text(clicks), /Better/);
  });
});

describe("QuadrantScatter", () => {
  const points = [
    { label: "tents", x: 2, y: 3, size: 9000 },
    { label: "camping stoves", x: 25, y: 4, size: 4000 },
    { label: "sleeping bags", x: 3, y: 30, size: 2500 },
    { label: "hiking boots", x: 40, y: 45, size: 800 },
    { label: "on the line", x: 10, y: 10, size: 100 },
    { label: "tiny", x: 15, y: 12, size: 10 },
  ];
  const props = {
    points,
    label: "Position on Google against position on Bing",
    xLabel: "Google position",
    yLabel: "Bing position",
    sizeLabel: "Impressions",
    xSplit: 10,
    ySplit: 10,
    xReversed: true,
    yReversed: true,
    quadrants: { topRight: "Strong on both", topLeft: "Better on Bing", bottomRight: "Better on Google", bottomLeft: "Weak on both" },
    named: 3,
  };
  const html = draw(QuadrantScatter, props);

  it("has a name and a summary with every corner's count", () => {
    sound(html);
    assert.match(html, /role="group" aria-label="Position on Google against position on Bing"/);
    const summary = summaryOf(html);
    assert.match(summary, /^6 points, Google position across \(lower to the right\) and Bing position up \(lower at the top\), split at 10 and 10\./);
    assert.match(summary, /Strong on both: 2\. Better on Bing: 1\. Better on Google: 1\. Weak on both: 2\./);
    assert.match(summary, /Dot size shows impressions/);
  });
  it("names each corner where it's drawn, with its count, on a chip inside the plot", () => {
    assert.match(html, /data-corner="topRight"[^>]*style="top:6px;right:6px;height:20px;max-width:calc\(50% - 12px\)">Strong on both · 2</);
    assert.match(html, /data-corner="topLeft"[^>]*style="top:6px;left:6px;[^"]*">Better on Bing · 1</);
    assert.match(html, /data-corner="bottomRight"[^>]*style="bottom:6px;right:6px;[^"]*">Better on Google · 1</);
    assert.match(html, /data-corner="bottomLeft"[^>]*style="bottom:6px;left:6px;[^"]*">Weak on both · 2</);
    for (const chip of html.match(/<span data-corner[^>]*>/g) ?? []) assert.match(chip, /class="[^"]*border border-line bg-panel[^"]*text-ink2"/);
  });
  it("draws the corner names after every dot and point name, so nothing covers them", () => {
    const crowded = draw(QuadrantScatter, {
      ...props,
      named: 40,
      points: Array.from({ length: 120 }, (_, i) => ({ label: `q${i}`, x: 1 + (i % 6) * 0.5, y: 1 + Math.floor(i / 6) * 0.2, size: 1000 - i })),
    });
    const lastDot = crowded.lastIndexOf("data-mark=");
    const lastName = crowded.lastIndexOf("data-name=");
    const corners = [...crowded.matchAll(/data-corner=/g)].map((m) => m.index!);
    assert.equal(corners.length, 4);
    assert.ok(lastDot > 0 && corners.every((at) => at > lastDot && at > lastName));
    assert.match(crowded, /Strong on both · 120/);
  });
  it("names the biggest points, biggest first for the keyboard, with every point's values on its mark", () => {
    const names = [...html.matchAll(/data-name="true"[^>]*>([^<]+)</g)].map((m) => m[1]);
    assert.ok(names.length >= 2 && names.length <= 3);
    for (const name of names) assert.ok(["tents", "camping stoves", "sleeping bags"].includes(name));
    const marks = [...html.matchAll(/role="img" class="[^"]*" data-mark="" tabindex="(-?\d)" aria-label="([^"]+)"/g)];
    assert.equal(marks.length, 6);
    assert.equal(marks[0][1], "0");
    assert.equal(marks.filter((m) => m[1] === "0").length, 1);
    assert.equal(marks[0][2], "tents: Google position 2, Bing position 3, Impressions 9,000. Strong on both.");
    assert.match(html, /on the line: Google position 10, Bing position 10, Impressions 100\. Strong on both\./);
  });
  it("puts reversed axes' best values right and up", () => {
    const tents = /aria-label="tents:[^"]*" style="left:([\d.]+)%;top:([\d.]+)px/.exec(html);
    const boots = /aria-label="hiking boots:[^"]*" style="left:([\d.]+)%;top:([\d.]+)px/.exec(html);
    assert.ok(tents && boots);
    assert.ok(+tents[1] > +boots[1], "position 2 is right of position 40");
    assert.ok(+tents[2] < +boots[2], "position 3 is above position 45");
  });
  it("draws one point, and says No data with none", () => {
    sound(draw(QuadrantScatter, { ...props, points: [points[0]] }));
    assert.match(text(draw(QuadrantScatter, { ...props, points: [] })), /No data/);
    assert.match(text(draw(QuadrantScatter, { ...props, points: [{ label: "x", x: NaN, y: 1 }] })), /No data/);
  });
  it("draws dots in one colour, as buttons when they can be picked", () => {
    const pickable = draw(QuadrantScatter, { ...props, onPick: () => {}, picked: "tiny", sizeLabel: undefined });
    sound(pickable);
    assert.equal(count(pickable, /<button type="button" aria-pressed/), 6);
    assert.match(pickable, /aria-pressed="true"[^>]*tabindex="0"[^>]*aria-label="tiny:/);
    assert.equal(count(pickable, /background-color:var\(--s1\)/), 5);
    assert.doesNotMatch(pickable, /Dot size shows/);
  });
});

describe("Waffle", () => {
  const items = [
    { label: "Google", value: 1, color: "var(--s1)", icon: G.icon },
    { label: "Bing", value: 1, color: "var(--s2)", icon: B.icon },
    { label: "DuckDuckGo", value: 1 },
  ];
  const html = draw(Waffle, { items, label: "Share of clicks", unit: "clicks" });
  const cells = (h: string, color: string) => count(h, new RegExp(`data-cell="[^"]*" class="aspect-square rounded-\\[2px\\]" style="background-color:${color.replace(/[()]/g, "\\$&")}`));

  it("has a name, a text alternative and a legend with counts and percentages", () => {
    sound(html);
    assert.match(html, /role="img" aria-label="Share of clicks"/);
    assert.equal(summaryOf(html), "Share of clicks: Google 1 clicks (33.4%), Bing 1 clicks (33.3%), DuckDuckGo 1 clicks (33.3%). Total 3 clicks. Each square is 1%.");
    const legend = text(/<ul[^]*<\/ul>/.exec(html)?.[0] ?? "");
    assert.match(legend, /Google 1 clicks, 33\.4% Bing 1 clicks, 33\.3% DuckDuckGo 1 clicks, 33\.3%/);
  });
  it("fills all 100 squares for a three-way split, in each category's colour", () => {
    assert.equal(count(html, /data-cell=/), 100);
    assert.deepEqual([cells(html, "var(--s1)"), cells(html, "var(--s2)"), cells(html, "var(--s3)")], [34, 33, 33]);
  });
  it("fills the grid for 0.4% against 99.6%, and keeps the small one in the legend", () => {
    const tiny = draw(Waffle, { items: [{ label: "Bing", value: 0.4, color: "var(--s2)" }, { label: "Google", value: 99.6, color: "var(--s1)" }], label: "Share" });
    assert.equal(count(tiny, /data-cell=/), 100);
    assert.equal(cells(tiny, "var(--s1)"), 100);
    assert.match(text(tiny), /Bing[^%]*0\.4%/);
  });
  it("puts a sixth category and more under Other, in var(--ref), on any grid size", () => {
    const seven = draw(Waffle, { items: ["a", "b", "c", "d", "e", "f", "g"].map((label) => ({ label, value: 3 })), label: "Seven", rows: 7, cols: 3 });
    assert.equal(count(seven, /data-cell=/), 21);
    assert.match(text(seven), /Other \(2\)/);
    assert.ok(cells(seven, "var(--ref)") > 0);
    assert.match(seven, /grid-template-columns:repeat\(3, minmax\(0, 1fr\)\)/);
    assert.match(summaryOf(seven), /Each square is 4\.76%/);
  });
  it("is one Tab stop in the legend, and says No data with nothing to show", () => {
    assert.equal(count(html, /tabindex="0"/), 1);
    assert.equal(count(html, /data-mark=""/), 3);
    assert.match(text(draw(Waffle, { items: [], label: "Empty" })), /Empty: No data/);
    assert.match(text(draw(Waffle, { items: [{ label: "a", value: 0 }], label: "Zero" })), /Zero: No data/);
    const one = draw(Waffle, { items: [{ label: "Google", value: 5 }], label: "One" });
    assert.equal(cells(one, "var(--s1)"), 100);
  });
});
