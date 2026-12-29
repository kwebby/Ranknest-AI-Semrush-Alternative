// What the llms.txt views read from a file: its sections, and the lines each page takes up. They're
// checked against the file itself, which must be exactly what Copy and Download have always given.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildLlmsFullTxt, buildLlmsTxt } from "@/lib/llms/text";
import { demoResult } from "../llms-txt";
import { FILE_NAME, buildFile, headingLine, linesOf, outlineOf, shelves } from "../outline";

const doc = demoResult("example.com");
const linesIn = (kind: "txt" | "full", d = doc) => buildFile(d, kind).replace(/\n$/, "").split("\n");

describe("the files", () => {
  it("are the ones the app has always built, under the same names", () => {
    assert.equal(buildFile(doc, "txt"), buildLlmsTxt(doc));
    assert.equal(buildFile(doc, "full"), buildLlmsFullTxt(doc));
    assert.deepEqual(FILE_NAME, { txt: "llms.txt", full: "llms-full.txt" });
  });
});

describe("the sections", () => {
  it("match the file's own headings, order and links", () => {
    const changed = { ...doc, pages: doc.pages.map((p, i) => (i === 2 ? { ...p, include: false } : i === 3 ? { ...p, optional: true } : i === 4 ? { ...p, section: "Not in the order" } : p)) };
    for (const d of [doc, changed]) {
      const fromFile: { name: string; urls: string[] }[] = [];
      for (const line of linesIn("txt", d)) {
        if (line.startsWith("## ")) fromFile.push({ name: line.slice(3), urls: [] });
        else if (line.startsWith("- [")) fromFile[fromFile.length - 1].urls.push(/\]\((\S+?)\)/.exec(line)![1]);
      }
      assert.deepEqual(shelves(d).map((s) => ({ name: s.name, urls: s.pages.map((p) => p.url) })), fromFile);
      assert.deepEqual(outlineOf(d).sections.map((s) => [s.name, s.count]), fromFile.map((s) => [s.name, s.urls.length]));
      for (const s of shelves(d)) assert.equal(linesIn("txt", d)[headingLine(linesIn("txt", d), s.name)], `## ${s.name}`);
    }
  });
});

describe("a page's lines", () => {
  it("are its link in llms.txt, and its whole block in llms-full.txt", () => {
    const txt = linesIn("txt");
    const full = linesIn("full");
    for (const p of doc.pages) {
      const [first, last] = linesOf(txt, "txt", p.url)!;
      assert.equal(first, last);
      assert.ok(txt[first].startsWith(`- [${p.title}](${p.url})`));
      const [start, end] = linesOf(full, "full", p.url)!;
      const block = full.slice(start, end + 1);
      assert.deepEqual(block.slice(0, 5), ["---", "", `# ${p.title}`, `Source: ${p.url}`, ""]);
      assert.equal(block.at(-1), p.excerpt.trim());
    }
  });

  it("don't end at a line of dashes in the page's own text, or run into the next page", () => {
    const d = { ...doc, pages: doc.pages.slice(0, 2).map((p, i) => (i ? p : { ...p, excerpt: "Before\n\n---\n\nAfter" })) };
    const full = linesIn("full", d);
    const [, end] = linesOf(full, "full", d.pages[0].url)!;
    assert.equal(full[end], "After");
    assert.equal(linesOf(full, "full", d.pages[1].url)![0], end + 2);
  });

  it("tell two addresses apart when one starts with the other", () => {
    const base = doc.pages[0].url.replace(/\/$/, "");
    const d = { ...doc, pages: [`${base}/a/b`, `${base}/a`].map((url, i) => ({ ...doc.pages[0], url, title: `Page ${i}` })) };
    for (const kind of ["txt", "full"] as const) {
      const lines = linesIn(kind, d);
      const [first, last] = linesOf(lines, kind, `${base}/a`)!;
      assert.ok(lines.slice(first, last + 1).join("\n").includes("Page 1"), kind);
    }
  });

  it("are none when the page is left out", () => {
    const d = { ...doc, pages: doc.pages.map((p, i) => (i ? p : { ...p, include: false })) };
    for (const kind of ["txt", "full"] as const) assert.equal(linesOf(linesIn(kind, d), kind, d.pages[0].url), null);
  });
});
