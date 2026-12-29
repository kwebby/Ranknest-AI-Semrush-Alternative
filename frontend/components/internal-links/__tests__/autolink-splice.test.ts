// AI Auto-Link's editor side: splicing verified links into a BlockNote paragraph without losing its
// formatting (rebuilding it as plain text would), a lone pasted link read as "import this",
// and the line the tab shows when a scan ends — always saying why nothing was added.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existingLinksOf, inlineText, linkifyNodes, loneUrl, type LinkNode, type TextNode } from "../autolinkSplice";
import { KEYWORD_ONLY, emptyScan, keywordNotice, reasonNotice, scanNotice } from "../autolinkCopy";

const t = (text: string, styles: Record<string, unknown> = {}): TextNode => ({ type: "text", text, styles });

describe("linkifyNodes", () => {
  it("splices links into styled text, keeping every style, inside the link and around it", () => {
    const nodes = [t("Internal links "), t("enhance crawlability", { bold: true }), t(" and boost topical authority.")];
    const out = linkifyNodes(nodes, [
      { anchor: "crawlability", url: "https://ex.com/crawl/" },
      { anchor: "Topical Authority", url: "https://ex.com/ta/" },
    ]);
    assert.deepEqual(out, [
      t("Internal links "),
      t("enhance ", { bold: true }),
      { type: "link", href: "https://ex.com/crawl/", content: [t("crawlability", { bold: true })] },
      t(" and boost "),
      { type: "link", href: "https://ex.com/ta/", content: [t("topical authority")] },
      t("."),
    ]);
    assert.equal(inlineText(out!), inlineText(nodes), "the words are unchanged");
  });

  it("a link across a style boundary keeps both pieces; overlapping and missing anchors are skipped", () => {
    const out = linkifyNodes([t("email "), t("segmentation", { italic: true }), t(" works")], [
      { anchor: "email segmentation", url: "https://ex.com/seg/" },
      { anchor: "segmentation works", url: "https://ex.com/overlap/" },
      { anchor: "not here", url: "https://ex.com/x/" },
    ]);
    assert.deepEqual(out, [{ type: "link", href: "https://ex.com/seg/", content: [t("email "), t("segmentation", { italic: true })] }, t(" works")]);
  });

  it("splices the whole-word occurrence, as the server matched it", () => {
    const out = linkifyNodes([t("Crawlability depends on crawl budget.")], [{ anchor: "crawl", url: "https://ex.com/c/" }]);
    assert.deepEqual(out, [t("Crawlability depends on "), { type: "link", href: "https://ex.com/c/", content: [t("crawl")] }, t(" budget.")]);
  });

  it("a paragraph that already has a link: the link is kept as it is, nothing is spliced over it", () => {
    const old: LinkNode = { type: "link", href: "https://ex.com/guide/", content: [t("our guide", { bold: true })] };
    const nodes = [t("See "), old, t(" on email deliverability and warm-up.")];
    assert.deepEqual(existingLinksOf(nodes), [{ start: 4, end: 13, url: "https://ex.com/guide/" }]);
    // The server's own position wins over an earlier occurrence inside the old link.
    const out = linkifyNodes(nodes, [{ anchor: "email deliverability", url: "https://ex.com/deliv/", start: 17 }]);
    assert.deepEqual(out, [
      t("See "),
      old,
      t(" on "),
      { type: "link", href: "https://ex.com/deliv/", content: [t("email deliverability")] },
      t(" and warm-up."),
    ]);
    assert.equal(linkifyNodes(nodes, [{ anchor: "our guide", url: "https://ex.com/x/" }]), null, "never over the old link's words");
  });

  it("positions are the paragraph's own: a Turkish İ before the anchor does not shift the link", () => {
    const text = "İstanbul teams track crawl budget closely.";
    const out = linkifyNodes([t(text)], [{ anchor: "crawl budget", url: "https://ex.com/cb/" }]);
    assert.deepEqual(out, [t("İstanbul teams track "), { type: "link", href: "https://ex.com/cb/", content: [t("crawl budget")] }, t(" closely.")]);
    // A server position that no longer reads the anchor is not trusted; the match is found again.
    const moved = linkifyNodes([t(text)], [{ anchor: "crawl budget", url: "https://ex.com/cb/", start: 3 }]);
    assert.deepEqual(moved, out);
  });

  it("leaves a paragraph alone when nothing matches", () => {
    assert.equal(linkifyNodes([t("plain words")], [{ anchor: "absent", url: "u" }]), null);
  });

  it("loneUrl: a document that is one pasted address", () => {
    assert.equal(loneUrl(["", "  https://kelmio.example/blog/post/ ", ""]), "https://kelmio.example/blog/post/");
    assert.equal(loneUrl(["https://a.com", "and more"]), null);
    assert.equal(loneUrl(["see https://a.com"]), null);
  });
});

describe("what the tab says", () => {
  it("every reason says what to do, with a link where there is somewhere to go", () => {
    assert.match(reasonNotice("no_kb_pages", { site: "example.com" }).text, /^Your Knowledge Base has no pages for example\.com yet — sync it first/);
    assert.deepEqual(reasonNotice("no_kb_pages").action, { href: "/kb", label: "Open Knowledge Base" });
    // No embeddings key is information, not a reason to stop.
    assert.deepEqual(keywordNotice(), { tone: "info", text: KEYWORD_ONLY, action: { href: "/settings/keys", label: "Open API keys & models" } });
    assert.equal(KEYWORD_ONLY, "Keyword search only — add an OpenAI or OpenRouter key for meaning-based search.");
    assert.match(reasonNotice("ai_failed", { detail: "the AI provider is out of credits or rate-limited (429)" }).text, /didn't answer: the AI provider is out of credits/);
    assert.match(reasonNotice("no_match", { read: 3, proposed: 2 }).text, /read 3 paragraphs but found no natural place for a link\. It suggested 2 links whose words weren't in the text/);
  });

  it("a scan that stopped on a fatal reason says that reason", () => {
    const n = scanNotice({ ...emptyScan(), eligible: 9, read: 1, fatal: { reason: "no_kb_pages" } }, "example.com");
    assert.equal(n.action?.href, "/kb");
  });

  it("links added: counted, what went into paragraphs that had a link, and what was skipped", () => {
    const n = scanNotice({ ...emptyScan(), eligible: 12, linkedEligible: 4, read: 12, added: 5, addedInLinked: 2, shortSkipped: 1 });
    assert.equal(n.tone, "ok");
    assert.equal(
      n.text,
      "Added 5 links — review them in the editor and the list, then copy the article. 2 of them went into paragraphs that already had a link, where your AI model judged one more clearly relevant — its reason is shown with each. 1 paragraph was too short.",
    );
    assert.match(scanNotice({ ...emptyScan(), eligible: 2, read: 2, added: 1, addedInLinked: 1 }).text, / It went into a paragraph that already had a link,/);
  });

  it("nothing added: the reason that explains it, never the empty state", () => {
    assert.match(scanNotice({ ...emptyScan(), eligible: 3, read: 3, reasons: { no_candidates: 3 } }).text, /No other page in your Knowledge Base matches/);
    assert.match(scanNotice({ ...emptyScan(), eligible: 3, read: 3, reasons: { no_match: 2, no_candidates: 1 }, dropped: 1 }).text, /read 2 paragraphs but found no natural place.*It suggested 1 link/);
    assert.match(scanNotice({ ...emptyScan(), eligible: 0, shortSkipped: 4 }).text, /^Nothing to link: no paragraph has 40 or more characters\. 4 paragraphs were too short\./);
    assert.match(scanNotice({ ...emptyScan(), eligible: 8, read: 2, stopped: true }).text, /^Stopped after 2 of 8 paragraphs\. No link was added\./);
  });
});
