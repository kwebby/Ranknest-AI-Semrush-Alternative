// The rules of a robots.txt: the same cases as crawler/test_robots.py, so the app and the crawler read a file alike.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OUR_AGENT } from "@/lib/http/agent";
import { Robots, type Reading } from "@/lib/http/robots";

const AT = "https://site.example";
const GOOGLE = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

function says(text: string, want: Record<string, boolean>, reading: Reading = {}): void {
  const robots = new Robots(text);
  for (const [path, ok] of Object.entries(want)) assert.equal(robots.refuses(AT + path, reading) === null, ok, `${path} under\n${text}`);
}

describe("the rules", () => {
  it("the longest rule decides, and Allow wins a tie", () => {
    says("User-agent: *\nDisallow: /shop\nAllow: /shop/open\n", { "/": true, "/shop": false, "/shopping": false, "/shop/open/1": true, "/shop/x": false });
    says("User-agent: *\nAllow: /shop/open\nDisallow: /shop\n", { "/shop/open": true, "/shop/x": false });
    says("User-agent: *\nDisallow: /a\nAllow: /a\n", { "/a": true });
    says("User-agent: *\nAllow: /a\nDisallow: /a\n", { "/a": true });
    says("User-agent: *\nDisallow: /\nAllow: /$\n", { "/": true, "/a": false });
  });

  it("stars and ends", () => {
    says("User-agent: *\nDisallow: /*.pdf$\n", { "/a/b.pdf": false, "/b.pdf?x=1": true, "/b.pdfs": true });
    says("User-agent: *\nDisallow: /*?sort=\n", { "/shop?sort=a": false, "/shop": true, "/shop?page=2&sort=a": true });
    says("User-agent: *\nDisallow: /a*b*c$\n", { "/abcbc": false, "/abcb": true, "/xabc": true });
    says("User-agent: *\nDisallow: /ab*ab$\n", { "/ab": true, "/abab": false, "/abxab": false });
    says("User-agent: *\nDisallow: *secret\n", { "/x/secret/1": false, "/x": true });
    says("User-agent: *\nDisallow: /a.b(c\n", { "/a.b(c": false, "/axb(c": true });
  });

  it("a group of its own replaces the one for everybody", () => {
    const text = "User-agent: *\nDisallow: /\n\nUser-agent: RanknestAI-SelfHosted\nDisallow: /private\n";
    says(text, { "/": true, "/private/1": false });
    says(text, { "/": false }, { agent: GOOGLE });
    says("User-agent: Googlebot\nUser-agent: ranknestaibot/1.0\nDisallow: /x\n", { "/x": false, "/y": true });
    says("User-agent: Googlebot\nDisallow: /x\n", { "/x": true });
    says("User-agent: Googlebot-Image\nDisallow: /\n", { "/x": true }, { agent: GOOGLE });
    says("User-agent: goo\nDisallow: /\n", { "/x": true }, { agent: GOOGLE });
    says("User-agent: RanknestAI-SelfHosted\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n\nUser-agent: ranknestai-selfhosted\nDisallow: /c\n", { "/a": false, "/b": true, "/c": false });
  });

  it("a site that names us is obeyed whatever the user switched", () => {
    const text = "User-agent: *\nDisallow: /all\n\nUser-agent: RanknestAIBot\nDisallow: /\n";
    says(text, { "/": false, "/all": false }, { respect: false });
    says(text, { "/": false }, { agent: GOOGLE, respect: false });
    says(text, { "/": false }, { agent: GOOGLE });
    says("User-agent: *\nDisallow: /\n", { "/": true }, { respect: false });
  });

  it("says which of the two it was", () => {
    const robots = new Robots("User-agent: *\nDisallow: /all\n\nUser-agent: RanknestAI-SelfHosted\nDisallow: /ours\n");
    assert.equal(robots.refuses(`${AT}/ours`), "named");
    assert.equal(robots.refuses(`${AT}/all`), null, "our own group stands in for the one for everybody");
    assert.equal(robots.refuses(`${AT}/all`, { agent: GOOGLE }), "closed");
    assert.equal(robots.refuses(`${AT}/ours`, { agent: GOOGLE }), "named");
  });

  it("files people really write", () => {
    says("\uFEFFuser-agent : *  # all\r\ndisallow : /a  # no\r\nDisallow:\r\nSitemap: https://x\r\n", { "/a": false, "/b": true, "/robots.txt": true });
    says("Disallow: /\n", { "/": true });
    says("User-agent: *\nDisallow: private\n", { "/private": false });
    says("User-agent: *\nDisallow: /\n", { "/robots.txt": true });
    says("User-agent: *\nDisallow: /caf%C3%A9\nDisallow: /%7ejoe\nDisallow: /a%2Fb\n", { "/café": false, "/caf%c3%a9": false, "/~joe": false, "/a/b": true, "/a%2fb": false });
    says("User-agent: *\nDisallow: /café\nDisallow: /two words\n", { "/caf%C3%A9": false, "/café": false, "/two%20words": false, "/two words": false });
    says("<!doctype html><title>Not found</title>", { "/": true });
    assert.equal(new Robots("User-agent: *\nDisallow: /\n").refuses("not an address"), null);
  });
});

describe("the names a site can use", () => {
  it("RanknestAI-SelfHosted is this copy's own, RanknestAIBot means it too, and its own holds where a file has both", () => {
    for (const name of ["RanknestAI-SelfHosted", "ranknestai-selfhosted/1.0", "RanknestAIBot"]) {
      const robots = new Robots(`User-agent: ${name}\nDisallow: /ours\n`);
      assert.deepEqual([robots.refuses(`${AT}/ours`, { respect: false }), robots.refuses(`${AT}/x`)], ["named", null], name);
    }
    says("User-agent: RanknestAIBot\nDisallow: /\n\nUser-agent: RanknestAI-SelfHosted\nDisallow: /b\n", { "/a": true, "/b": false }, { respect: false });
    // Nor is a word of the address in our name a name.
    for (const word of ["RanknestAI", "crawler", "com"]) {
      says(`User-agent: ${word}\nDisallow: /\n`, { "/a": true });
      says(`User-agent: *\nDisallow: /\n\nUser-agent: ${word}\nDisallow: /b\n`, { "/a": false });
    }
    // What is open to RanknestAIBot alone isn't open to every copy.
    says("User-agent: *\nDisallow: /\n\nUser-agent: RanknestAIBot\nDisallow: /private\n", { "/a": false, "/private": false });
  });
  it("says its name and where it comes from", () => assert.match(OUR_AGENT, /^Mozilla\/5\.0 \(compatible; RanknestAI-SelfHosted\/1\.0; \+https:\/\/ranknestai\.com\/crawler\)$/));
});

describe("no file can make it slow", () => {
  const timed = (text: string, path: string, reading?: Reading): number => {
    const started = performance.now();
    new Robots(text.slice(0, 512 * 1024)).refuses(AT + path, reading);
    return performance.now() - started;
  };
  const many = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join("");

  it("thousands of rules full of stars", () => {
    assert.ok(timed(`User-agent: *\n${many(9000, (i) => `Disallow: /${"*a".repeat(200)}b${i}\n`)}`, `/${"a".repeat(9000)}`) < 1000);
  });
  it("rules that almost fit everywhere", () => {
    assert.ok(timed(`User-agent: *\n${many(6000, (i) => `Disallow: /*b${"a".repeat(60)}${i}\n`)}`, `/${"a".repeat(8000)}`) < 1000);
  });
  it("thousands of names over thousands of rules, in one group", () => {
    const names = many(9000, (i) => `User-agent: n${i}\n`);
    assert.ok(timed(`${names}User-agent: RanknestAIBot\n${many(30_000, (i) => `Disallow: /x${i}\n`)}`, "/y") < 1000);
  });
  it("a name in thousands of groups", () => {
    assert.ok(timed(many(15_000, (i) => `User-agent: *\nDisallow: /x${i}\n`), "/y", { agent: GOOGLE }) < 1000);
  });
});
