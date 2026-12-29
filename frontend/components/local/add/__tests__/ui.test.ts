// What the user sees: the match marks on Maps results (a mark and words, never colour alone), and the
// website card's empty states (each half says why it has nothing and where to fix it, and one half
// missing never hides the other).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const { MatchMark } = await import("../MapsSearch");
const card = await import("../../overview/WebsiteData");
const w = await import("@/lib/local/website");

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const business = {
  cid: "1", placeId: null, name: "Bright Smile Dental", category: "Dentist", categories: ["Dentist", "Cosmetic dentist"], address: "4301 Guadalupe St Suite 120, Austin, TX 78751",
  city: "Austin", region: "Texas", countryCode: "US", lat: 30.3, lng: -97.7, rating: 4.7, reviews: 300, phone: null, url: null, domain: "brightsmiledentalatx.example", claimed: true, photos: 1,
  priceLevel: null, openNow: null, id: "b1", property: "sc-domain:example.com", locationName: "United States", keywords: ["dentist austin"], watched: [], prompts: [], createdAt: "", updatedAt: "",
};
const save = async () => true;

describe("match marks", () => {
  it("says which result is the site's own, and which only shares its name", () => {
    assert.equal(text(renderToStaticMarkup(createElement(MatchMark, { match: "domain" }))), "Matches your site");
    assert.equal(text(renderToStaticMarkup(createElement(MatchMark, { match: "name" }))), "Name matches your brand");
    assert.equal(renderToStaticMarkup(createElement(MatchMark, { match: null })), "");
    assert.match(renderToStaticMarkup(createElement(MatchMark, { match: "domain" })), /<svg/, "a mark as well as the words");
  });
});

describe("the website card's empty states", () => {
  it("Search Console not connected: says so and links to Properties", () => {
    const html = renderToStaticMarkup(createElement(card.LocalSearches, { part: w.gscFailure("not_connected"), business, save }));
    assert.match(text(html), /Not available/);
    assert.match(text(html), /Search Console isn't connected/);
    assert.match(html, /href="\/properties"/);
  });

  it("no GA4 property for the site: says so, without a link that can't fix it", () => {
    const html = renderToStaticMarkup(createElement(card.MapsVisits, { part: w.gaFailure("no_property"), host: "example.com" }));
    assert.match(text(html), /No Google Analytics 4 property measures this site/);
    assert.doesNotMatch(html, /href="\/properties"/);
  });

  it("Analytics scope missing: points to Properties to reconnect", () => {
    const html = renderToStaticMarkup(createElement(card.MapsVisits, { part: w.gaFailure("no_scope"), host: "example.com" }));
    assert.match(text(html), /doesn't include Analytics/);
    assert.match(html, /href="\/properties"/);
  });

  it("connected, but no local searches: says what counts as local, with no table", () => {
    const part = w.gscPartOf({
      business, current: [{ query: "best trail running shoes", page: "/", clicks: 10, impressions: 100, position: 3 }], previous: [], siteClicks: 100,
      window: { start: "2026-11-06", end: "2026-12-03" }, previousWindow: { start: "2026-10-09", end: "2026-11-05" }, generatedAt: "x",
    });
    const html = renderToStaticMarkup(createElement(card.LocalSearches, { part, business, save }));
    assert.match(text(html), /No local searches/);
    assert.match(text(html), /Local means the search names Austin, Texas, 78751, “near me”/);
    assert.doesNotMatch(html, /<table/);
  });

  it("Analytics linked, but no Maps visits: says how to tag the profile's link, and still lists contact pages", () => {
    const part = w.gaPartOf({ gaProperty: { id: "p", displayName: "P" }, maps: [], allVisits28: 500, pagesNow: [{ page: "/stores", sessions: 40, keyEvents: 1 }], pagesBefore: [], end: "2026-12-03", generatedAt: "x" });
    const html = renderToStaticMarkup(createElement(card.MapsVisits, { part, host: "example.com" }));
    assert.match(text(html), /No visits from Maps found/);
    assert.match(text(html), /utm_source=gbp&utm_medium=organic/);
    assert.match(text(html), /\/stores Find us 40 New 1/);
  });

  it("with local searches: a chart and the table together, the followed one marked, the rest pickable", () => {
    const part = w.gscPartOf({
      business,
      current: [{ query: "dentist austin", page: "/", clicks: 80, impressions: 400, position: 3.5 }, { query: "dentist near me", page: "/", clicks: 5, impressions: 400, position: 9 }],
      previous: [{ query: "dentist austin", page: "/", clicks: 60, impressions: 380, position: 4 }],
      siteClicks: 1000, window: { start: "2026-11-06", end: "2026-12-03" }, previousWindow: { start: "2026-10-09", end: "2026-11-05" }, generatedAt: "x",
    });
    const html = renderToStaticMarkup(createElement(card.LocalSearches, { part, business, save }));
    assert.match(html, /role="img" aria-label="Clicks from local searches: dentist austin 80, dentist near me 5"/);
    assert.match(html, /<table/);
    assert.match(text(html), /dentist austin Tracked Austin Category/);
    assert.match(html, /aria-label="Track “dentist near me”"/);
    assert.doesNotMatch(html, /aria-label="Track “dentist austin”"/);
    assert.match(text(html), /▲ 20 more/);
  });

  it("with Maps visits: the weekly charts and one table at a time, under a switch with icons", () => {
    const part = w.gaPartOf({
      gaProperty: { id: "p", displayName: "P" },
      maps: [{ date: "20261203", source: "gbp", medium: "organic", sessions: 12, keyEvents: 2 }, { date: "20261120", source: "maps.google.com", medium: "referral", sessions: 5, keyEvents: 0 }],
      allVisits28: 100, pagesNow: [], pagesBefore: [], end: "2026-12-03", generatedAt: "x",
    });
    const html = renderToStaticMarkup(createElement(card.MapsVisits, { part, host: "example.com" }));
    assert.equal((html.match(/role="img"/g) ?? []).length, 2, "visits and key events: two charts, one scale each");
    assert.equal((html.match(/<table/g) ?? []).length, 1, "one table: the switch picks it");
    assert.match(html, /role="radiogroup" aria-label="Table"/);
    assert.deepEqual([...html.matchAll(/role="radio" aria-checked="(true|false)" aria-label="([^"]+)"/g)].map((m) => [m[2], m[1]]), [["Weeks", "true"], ["Sources", "false"], ["Pages", "false"]]);
    assert.equal((html.match(/role="radio"[^>]*>\s*<svg/g) ?? []).length, 3, "each choice has its icon");
    assert.match(text(html), /Nov 27 – Dec 3 12 2/);
    assert.match(text(html), /Counted as Maps/);
  });
});
