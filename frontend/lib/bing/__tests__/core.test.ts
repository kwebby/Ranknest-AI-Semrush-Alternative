// Bing's dates, site matching, windows, crawl issue flags and the position scale (lib/bing/core).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { datasetWindowsAt } from "@/lib/gsc/service";
import {
  BING_POSITION_SCALE,
  bareHost,
  bingDay,
  bingWindowLabel,
  decodeIssues,
  formatBingDate,
  googleWindowLabel,
  bingSiteCovers,
  matchBingSite,
  oneDecimal,
  parseBingDate,
  pathCovers,
  siteHostPort,
  scalePosition,
  searchWindows,
  siteHost,
  weeksIn,
} from "../core";

describe("dates: /Date(ms±hhmm)/ uses the offset it carries", () => {
  it("Microsoft's own example is 16 Sep 2011 at -0700", () => {
    const d = parseBingDate("/Date(1316156400000-0700)/");
    assert.deepEqual(d, { ms: 1316156400000, offsetMinutes: -420, day: "2011-09-16" });
  });

  it("the same instant read in UTC would be the 16th at 07:00, never the 15th or 17th", () => {
    assert.equal(new Date(1316156400000).toISOString(), "2011-09-16T07:00:00.000Z");
    // Midnight Pacific in winter is 08:00 UTC: the day is still the calendar day Bing meant.
    assert.equal(bingDay("/Date(1764576000000-0800)/"), "2025-12-01");
    // An instant just before midnight UTC, at +0530, is already the next day.
    assert.equal(bingDay(`/Date(${Date.UTC(2026, 0, 1, 20, 0)}+0530)/`), "2026-01-02");
  });

  it("escaped slashes, spaces and no offset (UTC) all read", () => {
    assert.equal(bingDay("\\/Date(1316156400000-0700)\\/"), "2011-09-16");
    assert.equal(bingDay(" /Date(1316156400000-0700)/ "), "2011-09-16");
    assert.deepEqual(parseBingDate("/Date(1316156400000)/"), { ms: 1316156400000, offsetMinutes: null, day: "2011-09-16" });
  });

  it("MinValue, anything before 1900, junk and non-strings are no date", () => {
    for (const raw of ["/Date(-62135568000000-0800)/", "/Date(-62135596800000)/", "/Date(-2208988800001)/", "/Date(abc)/", "/Date()/", "/Date(12-07)/", "", null, 12, undefined, "2026-13-45"]) {
      assert.equal(parseBingDate(raw), null, String(raw));
    }
  });

  it("impossible offsets are no date: more than 14 hours, or 60 minutes or more", () => {
    for (const raw of ["/Date(1764547200000-2500)/", "/Date(1764547200000+1500)/", "/Date(1764547200000-0760)/", "/Date(1764547200000+0099)/"]) {
      assert.equal(parseBingDate(raw), null, raw);
    }
    assert.equal(bingDay("/Date(1764547200000+1400)/"), "2025-12-01", "+14:00 (Kiribati) is real");
    assert.equal(bingDay("/Date(1764547200000-1200)/"), "2025-11-30");
    assert.equal(bingDay("/Date(1764547200000-0000)/"), "2025-12-01");
  });

  it("spaces around the date inside its slashes are trimmed too", () => {
    assert.equal(bingDay("/Date(1316156400000-0700) /"), "2011-09-16");
    assert.equal(bingDay("/ Date(1316156400000-0700)/"), "2011-09-16");
    assert.equal(bingDay(" \\/Date(1316156400000-0700) \\/ "), "2011-09-16");
  });

  it("plain ISO days and times read as their own day", () => {
    assert.equal(bingDay("2026-11-30"), "2026-11-30");
    assert.equal(bingDay("2026-11-30T23:00:00-08:00"), "2026-11-30");
    assert.equal(bingDay("2026-11-30T23:00:00Z"), "2026-11-30");
  });

  it("formatBingDate writes what parseBingDate reads", () => {
    for (const [ms, offset] of [[1316156400000, -420], [1764576000000, -480], [1764576000000, 330], [1764576000000, null]] as const) {
      const text = formatBingDate(ms, offset);
      const back = parseBingDate(text)!;
      assert.equal(back.ms, ms);
      assert.equal(back.offsetMinutes, offset);
    }
    assert.equal(formatBingDate(1316156400000, -420), "/Date(1316156400000-0700)/");
    assert.equal(formatBingDate(1, 330), "/Date(1+0530)/");
  });
});

describe("sites: a Search Console property matches its Bing site by host", () => {
  const sites = [
    { url: "https://example.com/", verified: true },
    { url: "https://shop.example.com/", verified: true },
  ];

  it("sc-domain:example.com matches https://example.com/, never shop.example.com", () => {
    const m = matchBingSite("sc-domain:example.com", sites);
    assert.equal(m.site, "https://example.com/");
    assert.equal(m.reason, "matched");
    assert.equal(m.message, "example.com matches the property you picked");
  });

  it("www and no www are the same site, both ways", () => {
    assert.equal(matchBingSite("sc-domain:example.com", [{ url: "https://www.example.com/", verified: true }]).site, "https://www.example.com/");
    assert.equal(matchBingSite("https://www.example.com/", sites).site, "https://example.com/");
    assert.equal(matchBingSite("sc-domain:www.example.com", sites).site, "https://example.com/");
  });

  it("shop is its own site, and blog isn't in Bing", () => {
    assert.equal(matchBingSite("https://shop.example.com/", sites).site, "https://shop.example.com/");
    const blog = matchBingSite("https://blog.example.com/", sites);
    assert.equal(blog.site, null);
    assert.equal(blog.reason, "not_in_bing");
    assert.match(blog.message, /blog\.example\.com isn't one of the sites in your Bing Webmaster Tools account/);
  });

  it("a property's own URL wins, then https, then the bare host, then the shortest", () => {
    const many = [
      { url: "http://example.com/", verified: true },
      { url: "https://www.example.com/", verified: true },
      { url: "https://example.com/blog/", verified: true },
      { url: "https://example.com/", verified: true },
    ];
    assert.equal(matchBingSite("sc-domain:example.com", many).site, "https://example.com/");
    assert.equal(matchBingSite("https://example.com/blog/", many).site, "https://example.com/blog/");
    assert.equal(matchBingSite("http://example.com/", many).site, "http://example.com/");
  });

  it("a folder site never stands in for the whole site when a root site exists", () => {
    // Before: https won, so https://example.com/blog/ was picked over the root http://example.com/.
    const sites = [
      { url: "http://example.com/", verified: true },
      { url: "https://example.com/blog/", verified: true },
    ];
    const m = matchBingSite("sc-domain:example.com", sites);
    assert.equal(m.site, "http://example.com/");
    assert.equal(m.partial, undefined);
    assert.equal(matchBingSite("https://example.com/", sites).site, "http://example.com/");
    // The folder itself, or a page under it, still gets the folder.
    assert.equal(matchBingSite("https://example.com/blog/", sites).site, "https://example.com/blog/");
    assert.equal(matchBingSite("https://example.com/blog/posts/", sites).site, "https://example.com/blog/");
  });

  it("a folder site alone matches the whole site as partial, and says Bing has only that folder", () => {
    const m = matchBingSite("sc-domain:example.com", [{ url: "http://example.com/blog/", verified: true }, { url: "https://shop.example.com/", verified: true }]);
    assert.equal(m.site, "http://example.com/blog/");
    assert.equal(m.partial, true);
    assert.match(m.message, /Bing has only \/blog\/ of this site/);
    const exact = matchBingSite("http://example.com/blog/", [{ url: "http://example.com/blog/", verified: true }]);
    assert.equal(exact.partial, undefined, "the property is that folder: not partial");
    assert.equal(bingSiteCovers("http://example.com/blog/", "https://example.com/blogger/"), false, "a segment boundary");
    assert.equal(pathCovers("/blog/", "/blog/x"), true);
    assert.equal(pathCovers("/blog", "/blogger"), false);
  });

  it("ports aren't ignored: example.com:8080 is another site", () => {
    const sites = [
      { url: "https://www.example.com/", verified: true },
      { url: "https://example.com:8080/", verified: true },
    ];
    assert.equal(matchBingSite("https://example.com:8080/", sites).site, "https://example.com:8080/");
    assert.equal(matchBingSite("sc-domain:example.com", sites).site, "https://www.example.com/");
    assert.equal(matchBingSite("https://example.com:9090/", sites).reason, "not_in_bing");
    assert.equal(matchBingSite("https://example.com:443/", sites).site, "https://www.example.com/", "443 is https's own port");
    assert.equal(siteHostPort("https://Example.com:8080/a"), "example.com:8080");
    assert.equal(siteHostPort("http://www.example.com:80/"), "example.com");
  });

  it("only unverified matches → not_verified; a verified one beats an unverified one", () => {
    assert.equal(matchBingSite("sc-domain:example.com", [{ url: "https://example.com/", verified: false }]).reason, "not_verified");
    assert.equal(
      matchBingSite("sc-domain:example.com", [
        { url: "https://example.com/", verified: false },
        { url: "https://www.example.com/", verified: true },
      ]).site,
      "https://www.example.com/",
    );
  });

  it("no property, an app property, or an odd one: no site, with a reason", () => {
    assert.equal(matchBingSite(null, sites).reason, "no_property");
    assert.equal(matchBingSite("android-app://com.example.app", sites).reason, "not_a_website");
    assert.equal(matchBingSite("sc-domain:", sites).reason, "not_a_website");
  });

  it("hosts: case, a trailing dot and www are ignored", () => {
    assert.equal(bareHost("WWW.Example.COM."), "example.com");
    assert.equal(siteHost("sc-domain:Example.com"), "example.com");
    assert.equal(siteHost("https://www.example.com:8443/a"), "example.com");
    assert.equal(siteHost("example.com"), "example.com");
    assert.equal(siteHost("ftp://example.com/"), null);
  });
});

describe("windows: the same 28 days as Search Console", () => {
  it("searchWindows equals lib/gsc/service's dataset windows, on any day", () => {
    for (const at of ["2026-12-05T10:00:00Z", "2026-03-01T00:00:00Z", "2024-02-29T23:59:59Z", "2026-01-02T05:00:00Z", "2026-11-01T12:00:00Z"]) {
      assert.deepEqual(searchWindows(new Date(at)), datasetWindowsAt(new Date(at)), at);
    }
    assert.deepEqual(searchWindows(new Date("2026-12-05T10:00:00Z")), {
      cur: { startDate: "2026-11-05", endDate: "2026-12-02" },
      prev: { startDate: "2026-10-08", endDate: "2026-11-04" },
    });
  });

  it("a window takes the weekly buckets whose date falls inside it, once each", () => {
    const w = { startDate: "2026-11-05", endDate: "2026-12-02" };
    const weeks = ["2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27", "2026-11-27", "2026-12-04"];
    assert.deepEqual(weeksIn(weeks, w), ["2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27"]);
    assert.deepEqual(weeksIn(["2026-11-05", "2026-12-02"], w), ["2026-11-05", "2026-12-02"], "both ends count");
  });

  it("labels say how many weeks and to when", () => {
    assert.equal(bingWindowLabel(["2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]), "Bing: 4 weeks to 29 Nov");
    assert.equal(bingWindowLabel(["2026-11-29"]), "Bing: 1 week to 29 Nov");
    assert.equal(bingWindowLabel([]), "Bing: no weekly data in this period");
    assert.equal(googleWindowLabel({ startDate: "2026-11-05", endDate: "2026-12-02" }), "Google: 28 days to 2 Dec");
  });
});

describe("crawl issue flags in words", () => {
  it("each flag, several at once, and none", () => {
    assert.deepEqual(decodeIssues(0), []);
    assert.deepEqual(decodeIssues(1), ["Moved permanently (301)"]);
    assert.deepEqual(decodeIssues(4 | 16), ["Not found or refused (4xx)", "Blocked by robots.txt"]);
    assert.deepEqual(decodeIssues(8 | 64 | 128 | 256), ["Server error (5xx)", "Important page blocked by robots.txt", "DNS errors", "Timed out"]);
    assert.deepEqual(decodeIssues(2 | 32), ["Moved temporarily (302)", "Contains malware"]);
  });
  it("a bit Bing adds later still shows", () => {
    assert.deepEqual(decodeIssues(4 | 1024), ["Not found or refused (4xx)", "Other issue (1024)"]);
  });
});

describe("the position scale", () => {
  it("is one constant, 1 until checked on a real account", () => {
    assert.equal(BING_POSITION_SCALE, 1);
    assert.equal(scalePosition(17), 17);
    assert.equal(scalePosition(17, 0.1), 1.7000000000000002);
  });
  it("0, -1 and missing positions are none", () => {
    for (const v of [0, -1, null, undefined, NaN]) assert.equal(scalePosition(v as number), null);
  });
  it("Bing positions show with at most one decimal", () => {
    assert.equal(oneDecimal(4.26), 4.3);
    assert.equal(oneDecimal(7), 7);
    assert.equal(oneDecimal(null), null);
  });
});
