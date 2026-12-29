import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

(globalThis as { React?: unknown }).React = React;
const { Markdown, numberColumn } = await import("@/components/ui/Markdown");
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const html = (text: string) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, createElement(Markdown, { text, images: "local" })));
const plain = (out: string) => out.replace(/<span aria-hidden[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("Markdown: icons beside the websites in plain text", () => {
  it("are only ever ones the app already has, and the words don't change", () => {
    const out = html("Your page on example.com ranks below shop.example.org/a, and **trail.example** too.");
    assert.equal(plain(out), "Your page on example.com ranks below shop.example.org/a, and trail.example too.");
    const icons = out.match(/data-site-icon="[^"]*"/g) ?? [];
    assert.equal(icons.length, 3);
    for (const icon of icons) assert.equal(icon, 'data-site-icon="saved"');
  });
  it("one for each link, and none for files, code or ordinary words", () => {
    assert.equal((html("See [example.com](https://example.com/a).").match(/data-site-icon/g) ?? []).length, 1);
    assert.equal((html("See https://example.com/a now").match(/data-site-icon/g) ?? []).length, 1);
    assert.doesNotMatch(html("Open report.pdf, `example.com`, Node.js, e.g. v1.2.3, /logo.svg and me@example.com."), /data-site-icon/);
  });
});

describe("Markdown: numbered lists", () => {
  it("empty lines between items are still one list", () => {
    const out = html("1. One\n\n2. Two\n\n\n3. Three\n\nAfter");
    assert.equal((out.match(/<ol/g) ?? []).length, 1);
    assert.equal((out.match(/<li/g) ?? []).length, 3);
    assert.match(out, /After/);
  });
  it("a list that something splits keeps counting", () => {
    const out = html("1. One\n\nA paragraph\n\n2. Two\n3. Three");
    assert.equal((out.match(/<ol/g) ?? []).length, 2);
    assert.match(out, /<ol start="2"/);
    assert.doesNotMatch(html("1. One\n2. Two"), /start=/);
  });
});

describe("Markdown: tables", () => {
  it("lines up columns of numbers on the right, and nothing else", () => {
    for (const ok of [["1,204", "88", "—"], ["$4.50", "€3"], ["+12%", "−3.5 %", ""], ["~3.2k", "1.1M"], ["4.5 s", "120 ms"], ["**12**", "[7](https://example.com)"]]) assert.equal(numberColumn(ok), true, ok.join(" "));
    for (const no of [["12", "twelve"], ["2026-11-28"], ["10.0.0.1 server"], ["", "—"], ["3 of 8"], ["#4"], ["1".repeat(40)]]) assert.equal(numberColumn(no), false, no.join(" "));
    const out = html("| Page | Clicks |\n|---|---|\n| /boots | 1,204 |\n| /tents | 88 |");
    assert.equal((out.match(/<td class="[^"]*text-right/g) ?? []).length, 2);
    assert.match(out, /<th[^>]*text-right[^>]*>/);
  });
  it("is quick on hostile cells", () => {
    const t = Date.now();
    for (const c of ["1 ".repeat(20_000), "1".repeat(50_000) + "!", "$ ".repeat(20_000)]) numberColumn([c]);
    assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
  });
});
