// The internal-links crawl's link extraction (lib/internal-links/crawl.ts extractLinks): where on the
// page each link sat (the landmark it was inside), alongside the existing same-host, dedupe and
// nofollow rules the map's counts rest on. Pure — no fetch.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractLinks } from "@/lib/internal-links/crawl";

const PAGE = "https://site.test/blog/post";

const at = (html: string) => Object.fromEntries(extractLinks(PAGE, html).map((l) => [`${new URL(l.target).pathname}|${l.anchor}`, l.position]));

describe("link positions", () => {
  it("names the landmark each link sits in, innermost first", () => {
    const html = `<html><body>
      <header><a href="/">Logo</a><nav><a href="/pricing">Pricing</a></nav></header>
      <main><article><p>Read <a href="/guide">the guide</a>.</p>
        <aside><a href="/related">Related</a></aside></article></main>
      <footer><a href="/privacy">Privacy</a><NAV class="x"><a href="/terms">Terms</a></NAV><a href="/about">About</a></footer>
      <a href="/after">After the footer</a>
    </body></html>`;
    assert.deepEqual(at(html), {
      "/|Logo": "header",
      "/pricing|Pricing": "nav",
      "/guide|the guide": "content",
      "/related|Related": "aside",
      "/privacy|Privacy": "footer",
      "/terms|Terms": "nav",
      "/about|About": "footer",
      "/after|After the footer": "content",
    });
  });

  it("is not fooled by look-alike tags or a stray closing tag", () => {
    const html = `<header-bar><a href="/a">A</a></header-bar><navigation><a href="/b">B</a></navigation></nav><a href="/c">C</a><nav><a href="/d">D</a>`;
    assert.deepEqual(at(html), { "/a|A": "content", "/b|B": "content", "/c|C": "content", "/d|D": "nav" });
  });

  it("keeps the first position when the same link and words repeat", () => {
    const links = extractLinks(PAGE, `<nav><a href="/x">X</a></nav><p><a href="/x">X</a> and <a href="/x">another X</a></p>`);
    assert.deepEqual(
      links.map((l) => [l.anchor, l.position]),
      [
        ["X", "nav"],
        ["another X", "content"],
      ],
    );
  });

  it("does not count a link inside a script's string, a style or a comment", () => {
    const html = `<nav><!-- <a href="/old-menu">Old</a> --></nav><script>menu.innerHTML = '<a href="/pricing">Pricing</a>';</script>
      <style>a[href="/x"]{}</style><p><a href="/real">Real</a></p>`;
    assert.deepEqual(at(html), { "/real|Real": "content" });
  });

  it("still keeps only same-host links, drops self-links, and reads nofollow", () => {
    const links = extractLinks(
      PAGE,
      `<a href="https://elsewhere.test/x">Out</a><a href="/blog/post#top">Self</a><a href="mailto:a@b.c">Mail</a><a rel="nofollow" href="/n">N</a>`,
    );
    assert.deepEqual(
      links.map((l) => [new URL(l.target).pathname, l.nofollow, l.position]),
      [["/n", true, "content"]],
    );
  });
});
