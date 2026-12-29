// A subdomain site's option to also count its main domain (off by default). Saved per site in SEOFY_DATA_DIR,
// and read by the same check every tool uses.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { scratch } from "./setup";
import { parseLlmAnswer, whoOf } from "../parse";
import { findCitation } from "../../../serp/aimode";
import { isOwn } from "../../../../components/serp/places";

const owns = await import("../../owns");
const { setCountsMain } = await import("../../siteOption");
const cited = (site: string, host: string) => parseLlmAnswer({ answer: "An answer.", sources: [{ url: `https://${host}/x` }] }, whoOf(site, "blog")).c;

describe("the option to count a main domain too", () => {
  after(async () => {
    await setCountsMain("blog.example.com", false).catch(() => undefined);
    await setCountsMain("client.wordpress.com", false).catch(() => undefined);
  });

  it("is off by default", () => {
    assert.equal(owns.countsMain("blog.example.com"), false);
    assert.equal(cited("blog.example.com", "example.com"), false);
  });

  it("when it's on, a subdomain site counts its main domain and its www, in every tool", async () => {
    await setCountsMain("blog.example.com", true);
    const file = path.join(scratch, "site-options.json");
    assert.ok(existsSync(file), "kept in SEOFY_DATA_DIR");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { "blog.example.com": { countMain: true } });
    assert.equal(cited("blog.example.com", "example.com"), true);
    assert.equal(cited("blog.example.com", "www.example.com"), true);
    assert.equal(isOwn("example.com", "blog.example.com"), true);
    assert.ok(findCitation([{ domain: "example.com", url: "https://example.com/", title: "x", position: 1 }] as never, "blog.example.com"));
    assert.equal(cited("blog.example.com", "shop.example.com"), false, "never the main domain's other subdomains");
    assert.equal(cited("client.wordpress.com", "wordpress.com"), false, "it's only for the site it was turned on for");
  });

  it("turns off again", async () => {
    await setCountsMain("blog.example.com", false);
    assert.equal(cited("blog.example.com", "example.com"), false);
  });

  it("only subdomain sites have it, and a co.uk main domain is found", async () => {
    await assert.rejects(setCountsMain("example.com", true), /not_a_subdomain/);
    assert.equal(owns.isSubdomainSite("example.co.uk"), false);
    assert.equal(owns.mainDomainOf("blog.example.co.uk"), "example.co.uk");
    assert.equal(owns.mainDomainOf("sc-domain:shop.example.com"), "example.com");
    assert.equal(owns.ownsHost("example.com", "example.com.evil.net"), false);
  });

  it("a file that can't be read counts as off, and isn't overwritten", async () => {
    const { writeFileSync } = await import("node:fs");
    const file = path.join(scratch, "site-options.json");
    writeFileSync(file, "{ not json");
    owns.forgetSiteOptions();
    assert.equal(owns.countsMain("blog.example.com"), false);
    await assert.rejects(setCountsMain("blog.example.com", true), /options_unreadable/);
    assert.equal(readFileSync(file, "utf8"), "{ not json");
    writeFileSync(file, "{}");
    owns.forgetSiteOptions();
  });
});
