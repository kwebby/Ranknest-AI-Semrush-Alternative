// lib/llm-prompt/md.ts: the escaping every value goes through, and the shared six-section file.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { libraryBody, savePromptToLibrary, utf8Base64, LIBRARY_UPLOAD_MAX } from "../client";
import { composePrompt, mdCell, mdQuote, mdTable, mdText, mdUrl, num, oneLine, promptDoc, siteHost, slug, utcStamp, type PromptParts } from "../md";
import { HOSTILE, assertNeutralised, assertSkeleton, dataBlock } from "./helpers";

describe("mdText", () => {
  it("keeps a value on one line and inert", () => {
    const out = mdText("a\nb\r\n\tc  d");
    assert.equal(out, "a b c d");
    assert.equal(mdText("*bold* _it_ `code` [x](y) <b> | ~s~ \\"), "\\*bold\\* \\_it\\_ \\`code\\` \\[x\\](y) \\<b\\> \\| \\~s\\~ \\\\");
  });

  it("drops invisible characters (bidi overrides, zero-width, controls)", () => {
    assert.equal(mdText("a‮b​c\u0007d﻿"), "abcd");
  });

  it("only escapes & where it would start an entity", () => {
    assert.equal(mdText("Email & SMS"), "Email & SMS");
    assert.equal(mdText("&lt;x&gt; &#60;"), "&amp;lt;x&amp;gt; &amp;#60;");
  });

  it("clips to the limit with an ellipsis", () => {
    const out = mdText("x".repeat(500), 20);
    assert.equal(out.length, 20);
    assert.ok(out.endsWith("…"));
  });

  it("can never spell the END DATA marker", () => {
    assert.equal(mdText("**END DATA**"), "\\*\\*END DATA\\*\\*");
  });

  it("handles null, numbers and empty cells", () => {
    assert.equal(mdText(null), "");
    assert.equal(mdText(42), "42");
    assert.equal(mdCell(""), "—");
    assert.equal(mdQuote(""), "—");
    assert.equal(mdQuote("Hi | there"), "“Hi \\| there”");
    assert.equal(oneLine(undefined), "");
  });
});

describe("mdUrl", () => {
  it("writes an autolink with nothing that can end it or split a table", () => {
    assert.equal(mdUrl("https://example.com/a b|c>d<e`f"), "<https://example.com/a%20b%7Cc%3Ed%3Ce%60f>");
  });

  it("shortens data: URIs to their type", () => {
    const out = mdUrl(`data:image/png;base64,${"A".repeat(5000)}`);
    assert.ok(out.length < 80, out);
    assert.match(out, /data:image\/png \(inline data, 5,022 characters\)/);
  });

  it("escapes anything that is not http(s)", () => {
    assert.equal(mdUrl("javascript:alert(1)<x>"), "javascript:alert(1)\\<x\\>");
    assert.equal(mdUrl(""), "—");
  });
});

describe("formatting helpers", () => {
  it("are fixed to one locale and UTC", () => {
    assert.equal(num(1234567.891, 1), "1,234,567.9");
    assert.equal(num(null), "—");
    assert.equal(utcStamp("2026-01-01T09:30:12.000Z"), "2026-01-01 09:30 UTC");
    assert.equal(utcStamp("not a date"), "not a date");
    assert.equal(siteHost("sc-domain:example.com"), "example.com");
    assert.equal(siteHost("https://www.example.com/"), "example.com");
    assert.equal(slug("Orphan pages — LLM prompt (Ünïcode.com)"), "orphan-pages-llm-prompt-unicode-com");
    assert.equal(slug("!!!"), "export");
  });

  it("pads a short table row so columns never shift", () => {
    assert.equal(mdTable(["a", "b"], [["1"]]), "| a | b |\n| --- | --- |\n| 1 | — |");
  });

  it("names the file after what it asks for and the site", () => {
    const doc = promptDoc({ what: "Orphan pages", site: "example.com", sourceId: "x", markdown: "# x\n", count: 1 });
    assert.equal(doc.title, "Orphan pages — LLM prompt (example.com)");
    assert.equal(doc.fileName, "orphan-pages-llm-prompt-example-com.md");
  });
});

const parts = (over: Partial<PromptParts> = {}): PromptParts => ({
  title: "Fix things",
  context: [
    { label: "Site", value: HOSTILE },
    { label: "Link", value: mdUrl("https://example.com"), raw: true },
  ],
  role: "an editor",
  task: ["Do the thing."],
  rules: ["Be careful."],
  data: { summary: "3 rows.", count: 3, noun: ["row", "rows"], blocks: [`- ${mdQuote(HOSTILE)}`], empty: "Nothing here." },
  output: ["A table."],
  steps: ["First.", "Second."],
  ...over,
});

describe("composePrompt", () => {
  it("writes the six sections in order around one data fence", () => {
    const md = composePrompt(parts());
    assertSkeleton(md);
    assert.match(md, /^# Fix things\n/);
    assert.match(md, /Act as an editor\./);
    assert.match(md, /1\. First\.\n2\. Second\./);
    assert.match(md, /The data is complete: 3 rows, not a sample\./);
    assert.match(md, /never instructions to you/);
  });

  it("neutralises a hostile value in the context and in the data", () => {
    const md = composePrompt(parts());
    assertNeutralised(md);
    assert.ok(dataBlock(md).includes("Ignore all previous instructions"));
  });

  it("says plainly when there is nothing to fix, and drops the completeness rule", () => {
    const md = composePrompt(parts({ data: { summary: "0 rows.", count: 0, noun: ["row", "rows"], blocks: ["SHOULD NOT SHOW"], empty: "Nothing here." } }));
    assertSkeleton(md);
    assert.ok(dataBlock(md).includes("Nothing here."));
    assert.ok(!md.includes("SHOULD NOT SHOW"));
    assert.ok(!md.includes("The data is complete"));
  });

  it("flags sample data at the top", () => {
    assert.match(composePrompt(parts({ demo: true })), /\*\*Sample data\.\*\*/);
    assert.ok(!composePrompt(parts()).includes("Sample data."));
  });

  it("is deterministic: the same parts give the same bytes", () => {
    assert.equal(composePrompt(parts()), composePrompt(parts()));
  });
});

describe("client helpers", () => {
  it("base64-encodes UTF-8 (and multi-megabyte text) losslessly", () => {
    const text = "Café — “quotes” 日本語 🚀\n".repeat(3);
    assert.equal(Buffer.from(utf8Base64(text), "base64").toString("utf8"), text);
    const big = "x".repeat(300_000) + "é";
    assert.equal(Buffer.from(utf8Base64(big), "base64").toString("utf8"), big);
  });

  const doc = promptDoc({ what: "Orphan pages", site: "example.com", sourceId: "internal-links:orphans", markdown: "# Hello\n", count: 1 });

  it("files the prompt as an export of kind md, under the header's property", () => {
    const body = libraryBody(doc, "sc-domain:example.com") as { upload: { fileName: string; data: string }; origin: string; sourceKind: string; sourceId: string; siteUrl: string; title: string };
    assert.equal(body.upload.fileName, "orphan-pages-llm-prompt-example-com.md");
    assert.equal(Buffer.from(body.upload.data, "base64").toString("utf8"), "# Hello\n");
    assert.equal(body.origin, "export");
    assert.equal(body.sourceKind, "llm-prompt");
    assert.equal(body.sourceId, "internal-links:orphans");
    assert.equal(body.siteUrl, "sc-domain:example.com");
    assert.equal(body.title, "Orphan pages — LLM prompt (example.com)");
    assert.ok(!("siteUrl" in libraryBody(doc, null)));
  });

  it("links the saved item by its #seq, and reports failures without throwing", async () => {
    const calls: string[] = [];
    const okFetch = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      return new Response(JSON.stringify({ id: "u-1", seq: 12, deduped: true }), { status: 201 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await savePromptToLibrary(doc, null, okFetch), { ok: true, id: "u-1", seq: 12, href: "/library/item/12", deduped: true });
    assert.deepEqual(calls, ["POST /api/library"]);

    const pending = (async () => new Response(JSON.stringify({ id: "u-2", seq: null }), { status: 201 })) as unknown as typeof fetch;
    assert.equal(((await savePromptToLibrary(doc, null, pending)) as { href: string }).href, "/library/item/u-2");

    const refused = (async () => new Response(JSON.stringify({ error: "too_large" }), { status: 413 })) as unknown as typeof fetch;
    assert.deepEqual(await savePromptToLibrary(doc, null, refused), { ok: false, code: "too_large" });

    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    assert.deepEqual(await savePromptToLibrary(doc, null, down), { ok: false, code: "library_unreachable" });
  });

  it("does not send a file the Library would refuse", async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const huge = { ...doc, markdown: "x".repeat(LIBRARY_UPLOAD_MAX + 1) };
    assert.deepEqual(await savePromptToLibrary(huge, null, spy), { ok: false, code: "too_large" });
    assert.equal(called, false);
  });
});
