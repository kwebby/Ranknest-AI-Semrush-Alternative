// A business's own website (lib/local/website.ts): matching Maps results to a site (its domain beats a
// name), what makes a search local, THE rule for a visit from Google Maps or the business profile, weeks,
// contact pages, the hints for the Maps search, and each half's empty states. Pure: nothing is fetched.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const w = await import("../website");

const place = (name: string, domain: string | null, extra: Record<string, unknown> = {}) => ({ name, domain, url: domain ? `https://www.${domain}/` : null, ...extra });

describe("matching Maps results to a site", () => {
  it("puts a result whose website is the site first, ahead of an earlier result that only has the brand's name", () => {
    const places = [place("Example Outdoors", "exampleoutdoorsatx.example"), place("Trail Shop", null), place("Example Outdoors Austin", "example.com")];
    const out = w.matchPlaces(places, { host: "example.com", brands: ["Example Outdoors"] });
    assert.deepEqual(out.map((m) => [m.place.name, m.match]), [
      ["Example Outdoors Austin", "domain"],
      ["Example Outdoors", "name"],
      ["Trail Shop", null],
    ]);
  });

  it("counts the site's own subdomains and www, and reads the domain from the address when Google gives no domain", () => {
    assert.equal(w.matchPlaces([place("A", "shop.example.com")], { host: "example.com", brands: [] })[0].match, "domain");
    assert.equal(w.matchPlaces([place("A", "www.example.com")], { host: "example.com", brands: [] })[0].match, "domain");
    assert.equal(w.matchPlaces([{ name: "A", domain: null, url: "https://example.com/stores/austin" }], { host: "example.com", brands: [] })[0].match, "domain");
    // A look-alike isn't the site.
    assert.equal(w.matchPlaces([place("A", "notexample.com")], { host: "example.com", brands: [] })[0].match, null);
    assert.equal(w.matchPlaces([place("A", "example.com.evil.test")], { host: "example.com", brands: [] })[0].match, null);
  });

  it("matches a name when every word of a brand is in it, plural or not, and keeps Google's order otherwise", () => {
    assert.equal(w.nameMatches("Example Outdoors - Austin", ["Example Outdoor"]), true);
    assert.equal(w.nameMatches("Example Gear Co.", ["Example Outdoors"]), false);
    assert.equal(w.nameMatches("Bright Smile Dental", ["bright smile"]), true);
    const out = w.matchPlaces([place("B", null), place("A", null)], { host: "example.com", brands: [] });
    assert.deepEqual(out.map((m) => m.place.name), ["B", "A"]);
  });

  it("reads a property's host from either kind of Search Console site, and none from an app", () => {
    assert.equal(w.hostOfProperty("sc-domain:example.com"), "example.com");
    assert.equal(w.hostOfProperty("https://www.shop.example.com/"), "shop.example.com");
    assert.equal(w.hostOfProperty("android-app://com.example.app/"), null);
    assert.equal(w.sameSite("example.com", "blog.example.com"), "related");
    assert.equal(w.sameSite(null, "example.com"), null);
  });
});

describe("hints for the Maps search", () => {
  it("finds the brand in the home page's title and in the site's branded searches", () => {
    assert.equal(w.brandFromTitle("Example Outdoors: gear and guides for every trail", "example.com"), "Example Outdoors");
    assert.equal(w.brandFromTitle("Home | Bright Smile Dental", "brightsmiledental.example"), "Bright Smile Dental");
    const rows = [
      { query: "example.com", clicks: 1168 },
      { query: "example outdoor", clicks: 512 },
      { query: "example outdoor reviews", clicks: 164 },
      { query: "example store locator", clicks: 88 },
      { query: "best trail running shoes", clicks: 1284 },
    ];
    // "example outdoor reviews" counts for "example outdoor"; "example store locator" is the brand alone.
    assert.deepEqual(w.brandsFromQueries(rows, "example.com"), ["Example Outdoor", "Example"]);
    assert.ok(!w.brandsFromQueries(rows, "example.com").some((b) => /\.|trail/i.test(b)), "never the domain itself or an unbranded search");
  });

  it("reads towns only from full postal addresses, with their country", () => {
    const text = "Visit us at 4301 Guadalupe St Suite 120, Austin, TX 78751. We also ship to London and to 12 Queen St, Toronto, ON M5H 2N2. Sydney office: 1 George St, Surry Hills NSW 2010.";
    assert.deepEqual(w.townsFromText(text), [
      { town: "Austin", country: "United States" },
      { town: "Toronto", country: "Canada" },
      { town: "Surry Hills", country: "Australia" },
    ]);
    assert.deepEqual(w.townsFromText("Our team loves Austin and Texas."), []);
    assert.equal(w.startQuery([{ text: "Example Outdoors", from: "brand-voice" }], [{ text: "Austin", from: "knowledge-base" }], "example.com"), "Example Outdoors Austin");
    assert.equal(w.startQuery([], [], "kelmio-studio.co.uk"), "Kelmio Studio");
  });
});

const dentist = { city: "Austin", region: "Texas", address: "4301 Guadalupe St Suite 120, Austin, TX 78751", category: "Dentist", categories: ["Dentist", "Cosmetic dentist", "Emergency dental service", "Teeth whitening service"] };

describe("local searches", () => {
  const terms = w.localTermsOf(dentist);

  it("takes the business's town, region, postcode and categories as people search them", () => {
    assert.deepEqual(terms.places, ["Austin", "Texas", "78751"]);
    assert.deepEqual(terms.categories, ["dentist", "cosmetic dentist", "emergency dental", "teeth whitening"]);
  });

  it("says why a search is local", () => {
    assert.deepEqual(w.localReasons("dentist near me", terms), ["near", "category"]);
    assert.deepEqual(w.localReasons("best dentists in austin tx", terms), ["place", "category"]);
    assert.deepEqual(w.localReasons("emergency dental 78751", terms), ["place", "category"]);
    assert.deepEqual(w.localReasons("example store locator", terms), ["visit"]);
    assert.deepEqual(w.localReasons("bright smile dental opening hours", terms), ["visit"]);
    assert.deepEqual(w.localReasons("example outdoors hours", terms), ["visit"]);
    assert.deepEqual(w.localReasons("how many hours to hike half dome", terms), []);
    assert.deepEqual(w.localReasons("teeth whitening open now", terms), ["near", "category"]);
    assert.deepEqual(w.localReasons("Cosmetic Dentist", terms), ["category"]);
  });

  it("doesn't count a search that isn't local, or a category in a question, a job or a lesson", () => {
    for (const q of ["best trail running shoes", "how to waterproof a tent", "how to do teeth whitening at home", "dentist salary", "dentist jobs", "what does a cosmetic dentist do", "austinite", "dentistry history"]) {
      assert.deepEqual(w.localReasons(q, terms), [], q);
    }
    // A question that also names the town is still local.
    assert.deepEqual(w.localReasons("how much is a dentist in austin", terms), ["place", "category"]);
  });

  it("adds each search up over its pages, compares it with the 28 days before, and marks the ones already followed", () => {
    const now = [
      { query: "dentist austin", page: "/", clicks: 30, impressions: 300, position: 4 },
      { query: "dentist austin", page: "/contact", clicks: 50, impressions: 100, position: 2 },
      { query: "best trail running shoes", page: "/guides", clicks: 900, impressions: 9000, position: 3 },
      { query: "dentist near me", page: "/", clicks: 5, impressions: 400, position: 9 },
    ];
    const before = [{ query: "dentist austin", page: "/", clicks: 60, impressions: 380, position: 3.5 }];
    const rows = w.localQueries(now, before, terms, ["Dentist Austin"]);
    assert.deepEqual(rows.map((r) => r.query), ["dentist austin", "dentist near me"]);
    const [a, b] = rows;
    assert.equal(a.clicks, 80);
    assert.equal(a.impressions, 400);
    assert.equal(a.position, 3.5);
    assert.equal(a.page, "/contact", "the page with the most clicks");
    assert.deepEqual(a.before, { clicks: 60, impressions: 380, position: 3.5 });
    assert.deepEqual(a.places, ["Austin"]);
    assert.equal(a.tracked, true);
    assert.equal(b.before, null);
    assert.equal(b.tracked, false);
  });
});

describe("visits from Google Maps (the rule)", () => {
  it("counts Google Maps itself and the business profile's tags, in source or medium", () => {
    for (const [s, m] of [["maps.google.com", "referral"], ["maps.google.co.uk", "referral"], ["google.com/maps", "referral"], ["gbp", "organic"], ["GMB", "organic"], ["google_business_profile", "organic"], ["google", "gbp"], ["google", "Google-My-Business"], ["business.google.com", "referral"]]) {
      assert.equal(w.isMapsVisit(s, m), true, `${s} / ${m}`);
    }
  });

  it("doesn't count other Google traffic or look-alikes", () => {
    for (const [s, m] of [["google", "organic"], ["(direct)", "(none)"], ["google", "cpc"], ["businessinsider.com", "referral"], ["gbpartners.example", "referral"], ["mapquest.com", "referral"], ["chatgpt.com", "ai-assistant"]]) {
      assert.equal(w.isMapsVisit(s, m), false, `${s} / ${m}`);
    }
  });

  it("asks Analytics for a superset of the rule", () => {
    const [source, medium] = w.GA4_MAPS_FILTER.orGroup.expressions.map((e) => new RegExp(e.filter.stringFilter.value, "i"));
    for (const s of ["maps.google.com", "google.com/maps", "gbp", "gmb", "google_business_profile", "business.google.com"]) assert.ok(source.test(s), s);
    for (const m of ["gbp", "gmb", "google_my_business"]) assert.ok(medium.test(m), m);
  });

  it("adds days up into full weeks that end on the window's last day, oldest first", () => {
    const weeks = w.weeksOf([{ date: "20261203", sessions: 5, keyEvents: 1 }, { date: "20261127", sessions: 2, keyEvents: 0 }, { date: "20261126", sessions: 7, keyEvents: 2 }, { date: "20260901", sessions: 99, keyEvents: 9 }], "2026-12-03");
    assert.equal(weeks.length, 12);
    assert.deepEqual(weeks.at(-1), { start: "2026-11-27", end: "2026-12-03", visits: 7, keyEvents: 1 });
    assert.deepEqual(weeks.at(-2), { start: "2026-11-20", end: "2026-11-26", visits: 7, keyEvents: 2 });
    assert.equal(weeks[0].start, "2026-09-11");
    assert.equal(weeks.reduce((s, x) => s + x.visits, 0), 14, "a day before the first week is left out");
  });

  it("knows contact, booking and find-us pages", () => {
    assert.equal(w.contactKindOf("/contact-us"), "contact");
    assert.equal(w.contactKindOf("/book-online?ref=gbp"), "booking");
    assert.equal(w.contactKindOf("/appointments/new"), "booking");
    assert.equal(w.contactKindOf("/stores"), "visit");
    assert.equal(w.contactKindOf("/locations/austin"), "visit");
    assert.equal(w.contactKindOf("/contact.html"), "contact");
    assert.equal(w.contactKindOf("/blog/booking-tips-for-campsites"), null);
    assert.equal(w.contactKindOf("/storefront-ideas"), null);
    assert.equal(w.contactKindOf("/gear/backpacks"), null);
  });

  it("builds the Analytics half from the rows Analytics sends, leaving out what the rule doesn't count", () => {
    const part = w.gaPartOf({
      gaProperty: { id: "properties/1", displayName: "Example (GA4)" },
      maps: [
        { date: "20261203", source: "maps.google.com", medium: "referral", sessions: 10, keyEvents: 1 },
        { date: "20261120", source: "gbp", medium: "organic", sessions: 20, keyEvents: 3 },
        { date: "20261101", source: "gbp", medium: "organic", sessions: 4, keyEvents: 0 },
        { date: "20261203", source: "businessinsider.com", medium: "referral", sessions: 500, keyEvents: 9 },
      ],
      allVisits28: 300,
      pagesNow: [{ page: "/stores", sessions: 40, keyEvents: 2 }, { page: "/gear", sessions: 900, keyEvents: 9 }],
      pagesBefore: [{ page: "/stores", sessions: 30 }, { page: "/contact", sessions: 3 }],
      end: "2026-12-03",
      generatedAt: "2026-12-06T00:00:00Z",
    });
    assert.ok(part.ok);
    if (!part.ok) return;
    assert.equal(part.weeks.reduce((s, x) => s + x.visits, 0), 34);
    assert.deepEqual(part.sources.map((s) => [s.source, s.visits]), [["gbp", 24], ["maps.google.com", 10]]);
    assert.deepEqual(part.recent, { visits: 30, before: 4, keyEvents: 4 });
    assert.equal(part.share, 0.1);
    assert.equal(part.keyEventsSeen, true);
    assert.deepEqual(part.pages.map((p) => [p.page, p.kind, p.visits, p.before]), [["/stores", "visit", 40, 30], ["/contact", "contact", 0, 3]]);
  });
});

describe("empty states", () => {
  it("says why each half has nothing, in words, with no data", () => {
    for (const reason of ["not_connected", "no_access", "no_site", "error"] as const) {
      const part = w.gscFailure(reason);
      assert.equal(part.ok, false);
      assert.ok(!part.ok && part.message.length > 20, reason);
    }
    for (const reason of ["not_connected", "no_scope", "api_disabled", "no_property", "no_access", "no_site", "error"] as const) {
      const part = w.gaFailure(reason);
      assert.ok(!part.ok && part.reason === reason && part.message.length > 20, reason);
    }
    assert.match((w.gaFailure("no_property") as { message: string }).message, /Analytics 4 property/);
    assert.equal((w.gaFailure("error", "Analytics couldn't be read: 500") as { message: string }).message, "Analytics couldn't be read: 500");
  });

  it("is an empty list, not a failure, when the site has searches but none are local", () => {
    const part = w.gscPartOf({
      business: { ...dentist, keywords: [] },
      current: [{ query: "best trail running shoes", page: "/", clicks: 10, impressions: 100, position: 3 }],
      previous: [],
      siteClicks: 18420,
      window: { start: "2026-11-06", end: "2026-12-03" },
      previousWindow: { start: "2026-10-09", end: "2026-11-05" },
      generatedAt: "2026-12-06T00:00:00Z",
    });
    assert.ok(part.ok && part.rows.length === 0 && part.totals.clicks === 0 && part.siteClicks === 18420);
  });

  it("is twelve empty weeks, with no share, when Analytics has no Maps visits and no visits at all", () => {
    const part = w.gaPartOf({ gaProperty: { id: "p", displayName: "P" }, maps: [], allVisits28: 0, pagesNow: [], pagesBefore: [], end: "2026-12-03", generatedAt: "x" });
    assert.ok(part.ok && part.weeks.length === 12 && part.weeks.every((x) => x.visits === 0) && part.share === null && !part.keyEventsSeen && part.pages.length === 0);
  });
});
