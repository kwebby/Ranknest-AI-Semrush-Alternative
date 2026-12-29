import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectBrand } from "@/lib/brand-icons";
import { isSocialSource, sourceBrand, SOCIAL_SOURCE_PATTERN } from "../sources";

const RIGHT: [string, string | null][] = [
  ["reddit.com", "reddit"], ["old.reddit.com", "reddit"], ["out.reddit.com", "reddit"], ["pinterest.com", "pinterest"], ["pin.it", "pinterest"],
  ["t.co", "x"], ["t.co/abc", "x"], ["https://t.co/abc", "x"], ["x.com", "x"], ["mobile.x.com", "x"], ["twitter.com", "x"], ["com.twitter.android", "x"],
  ["t.me", "telegram"], ["org.telegram.messenger", "telegram"], ["web.telegram.org", "telegram"],
  ["microsoft.com", null], ["partner.microsoft.com", null], ["fact.com", null], ["about.me", null], ["netflix.com", null], ["box.com", null], ["x.company", null],
  ["l.facebook.com", "facebook"], ["lm.facebook.com", "facebook"], ["chatgpt.com", "chatgpt"], ["youtu.be", "youtube"], ["(direct)", null],
];

describe("which site a visit came from", () => {
  it("is right for names that contain another site's short name, in the reports and for the logos", () => {
    for (const [source, brand] of RIGHT) {
      assert.equal(sourceBrand(source), brand, `report: ${source}`);
      assert.equal(detectBrand(source), brand, `logo: ${source}`);
    }
  });
  it("doesn't count other sites as social", () => {
    for (const s of ["microsoft.com", "fact.com", "about.me"]) assert.equal(isSocialSource(s), false, s);
    for (const s of ["reddit.com", "pinterest.com", "t.co", "t.me"]) assert.equal(isSocialSource(s), true, s);
  });
  it("the social pages report asks Google for the same sites", () => {
    const re = new RegExp(SOCIAL_SOURCE_PATTERN);
    for (const s of ["reddit.com", "t.co", "l.facebook.com"]) assert.ok(re.test(s), s);
    for (const s of ["microsoft.com", "about.me"]) assert.ok(!re.test(s), s);
  });
});
