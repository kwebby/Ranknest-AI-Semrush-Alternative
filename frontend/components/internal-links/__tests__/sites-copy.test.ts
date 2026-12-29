// What AI Auto-Link says about a site it can't use, and the demo report.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEMO_NOTICE, reasonNotice, siteRefused } from "../autolinkCopy";

describe("AI Auto-Link: sites it can't use", () => {
  it("a site the account doesn't have says so, and that nothing was linked or spent", () => {
    // The routes answer it as no_property with a detail (lib/internal-links/readiness autolinkRefusal).
    const notice = reasonNotice("no_property", { site: "a.example", detail: "This Google account doesn't have that site." });
    assert.equal(notice.tone, "error");
    assert.equal(
      notice.text,
      "a.example isn't connected to this Google account any more, so nothing was linked or spent. Pick another property at the top left, or reconnect it under Properties.",
    );
    assert.equal(siteRefused("no_property", "This Google account doesn't have that site."), true);
  });

  it("no site picked still asks for one", () => {
    assert.match(reasonNotice("no_property").text, /^Pick a property at the top left first/);
    assert.equal(siteRefused("no_property", undefined), false);
    assert.equal(siteRefused("kb_error", "anything"), false);
  });

  it("sites that couldn't be checked say so, and that nothing was linked or spent", () => {
    const notice = reasonNotice("kb_error", { detail: "RanknestAI couldn't check which sites your Google account has" });
    assert.equal(notice.text, "RanknestAI couldn't check which sites your Google account has, so nothing was linked or spent. Try again, or reconnect Google under Properties.");
    assert.match(reasonNotice("kb_error", { detail: "the search failed" }).text, /couldn't be searched just now \(the search failed\)/);
  });

  it("the demo report is said to be sample data, never linked with a site's Knowledge Base", () => {
    assert.match(DEMO_NOTICE.text, /sample data, so AI Auto-Link doesn't use them/);
  });
});
