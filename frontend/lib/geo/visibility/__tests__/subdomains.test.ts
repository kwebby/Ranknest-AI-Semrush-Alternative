// Which hosts count as a site's own, through the tools' own code:
// a site gets credit for its own host and subdomains, never its parent domain's. client.wordpress.com is
// never cited when wordpress.com is; example.com still is when blog.example.com or www is. These call the
// tools' real parsers and checks, so they also run on the code before the change (SWAPS, see run.mjs),
// where the parent's credit fails them. The option to count a main domain too: subdomain-option.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./setup";
import { parseChatGpt, parseLlmAnswer, whoOf } from "../parse";
import { summarize } from "../report";
import { recordOf } from "../../mentions/parse";
import { findCitation } from "../../../serp/aimode";
import { isOwn } from "../../../../components/serp/places";

const answer = (...hosts: string[]) => ({ answer: "An answer.", sources: hosts.map((h, i) => ({ url: `https://${h}/page-${i}`, title: h })) });
const cited = (site: string, ...hosts: string[]) => parseLlmAnswer(answer(...hosts), whoOf(site, "client")).c;
const mention = (site: string, host: string) =>
  recordOf({ question: "Which blog host?", answer: "An answer.", sources: [{ url: `https://${host}/x`, domain: host, title: host }] }, "chat_gpt", whoOf(site, "client"))!.sources[0].you;
const ours = (site: string, ...hosts: string[]) =>
  summarize({
    runId: "r", at: "2026-12-02T00:00:00.000Z", target: site, platforms: ["claude"], keywordCount: 1,
    facts: [{ platform: "claude", key: "k", facts: parseLlmAnswer(answer(...hosts), whoOf(site, "client")) }],
    statuses: [{ platform: "claude", key: "k", status: "done" }] as never,
    counts: { total: 1, done: 1, failed: 0, skipped: 0, cost: 0 },
  }).topDomains.filter((d) => d.isYou).map((d) => d.domain);

describe("a subdomain site never gets its parent domain's credit", () => {
  it("AI Visibility's checks: client.wordpress.com isn't cited when wordpress.com is", () => {
    assert.equal(cited("client.wordpress.com", "wordpress.com"), false);
    assert.equal(cited("client.wordpress.com", "www.wordpress.com"), false);
    assert.equal(cited("client.wordpress.com", "other.wordpress.com"), false, "nor another subdomain of it");
    assert.equal(cited("client.wordpress.com", "client.wordpress.com"), true);
    assert.equal(cited("client.wordpress.com", "shop.client.wordpress.com"), true, "its own subdomains are its own");
  });

  it("ChatGPT's answers too", () => {
    const raw = { markdown: "An answer.", items: [], sources: [{ type: "chat_gpt_source", url: "https://wordpress.com/a", domain: "wordpress.com", title: "x" }] };
    assert.equal(parseChatGpt(raw, whoOf("client.wordpress.com", "client")).c, false);
  });

  it("the report's 'you' rows", () => {
    assert.deepEqual(ours("client.wordpress.com", "wordpress.com", "rival.com"), []);
  });

  it("Mentions' sources", () => {
    assert.equal(mention("client.wordpress.com", "wordpress.com"), false);
  });

  it("AI Mode's citation, in the SERP Analyzer and AI Responses", () => {
    const citations = [{ domain: "wordpress.com", url: "https://wordpress.com/", title: "WordPress", position: 1 }] as never;
    assert.equal(findCitation(citations, "client.wordpress.com"), null);
  });

  it("the SERP Analyzer's 'your site'", () => {
    assert.equal(isOwn("wordpress.com", "client.wordpress.com"), false);
    assert.equal(isOwn("www.wordpress.com", "client.wordpress.com"), false);
  });
});

describe("a site still counts its own subdomains", () => {
  it("example.com is cited when blog.example.com or www.example.com is", () => {
    assert.equal(cited("example.com", "blog.example.com"), true);
    assert.equal(cited("example.com", "www.example.com"), true);
    assert.equal(cited("example.com", "example.org"), false);
    assert.equal(cited("example.com", "notexample.com"), false);
    assert.equal(mention("example.com", "blog.example.com"), true);
    assert.deepEqual(ours("example.com", "blog.example.com"), ["example.com"]);
    assert.equal(isOwn("blog.example.com", "example.com"), true);
    const citations = [{ domain: "blog.example.com", url: "https://blog.example.com/", title: "Blog", position: 1 }] as never;
    assert.ok(findCitation(citations, "example.com"));
  });

  it("blog.example.com isn't cited when only example.com is", () => {
    assert.equal(cited("blog.example.com", "example.com"), false);
    assert.equal(isOwn("example.com", "blog.example.com"), false);
  });
});
