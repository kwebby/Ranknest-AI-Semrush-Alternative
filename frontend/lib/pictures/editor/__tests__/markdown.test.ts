// What's written in an editor is still there after it's saved and opened again: addresses, links, picture
// names and toggles (../markdown.ts and ../addresses.ts). Markdown is read by BlockNote's own reader. Writing
// it needs a page, so `asBlockNote` writes the way it does, mistakes included, and the real editors are
// checked in the app.
// `node lib/pictures/editor/__tests__/run.mjs markdown`
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EditorPictures } from "../addresses";

const { markdownToHTML } = await import("@blocknote/core");
const { readSafely } = await import("../extension");
const { readMarkdown, togglesAsText, writeMarkdown } = await import("../markdown");
const { htmlDocument } = await import("@/lib/flow/export");
const { notePictures, cardText } = await import("@/components/planner/pictures");
const { flowPictures } = await import("@/components/flow/pictures");
const { articlePictures } = await import("@/components/internal-links/pictures");

const EDITORS: [string, EditorPictures][] = [["notes and the quick note", notePictures], ["AI Flow", flowPictures], ["Internal Links", articlePictures]];
const APP = "http://localhost:7171";
const A = "https://a.example/";

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#92;/g, "\\").replace(/&amp;/g, "&");
const all = (html: string, attribute: RegExp) => [...html.matchAll(attribute)].map((m) => unescape(m[1]));
const pictures = (html: string) => all(html, /<img src="([^"]*)"/g);
const links = (html: string) => all(html, /<a href="([^"]*)"/g);
const words = (html: string) => unescape(html.replace(/<[^>]*>/g, "|")).split("|").map((t) => t.trim()).filter(Boolean);

/* ────────────────────────────── an editor ────────────────────────────── */

interface Block { type: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] }
interface Inline { type: string; text?: string; href?: string; content?: Inline[]; styles?: Record<string, unknown> }
const text = (value: string, styles: Record<string, unknown> = {}): Inline => ({ type: "text", text: value, styles });
const link = (value: string, href: string): Inline => ({ type: "link", href, content: [text(value)] });
const block = (type: string, content: string | Inline[], children: Block[] = [], props: Record<string, unknown> = {}): Block => ({ type, props, content: typeof content === "string" ? [text(content)] : content, children });
const paragraph = (value: string | Inline[]) => block("paragraph", value);
const bullet = (value: string, ...children: Block[]) => block("bulletListItem", value, children);
const numbered = (value: string, ...children: Block[]) => block("numberedListItem", value, children);
const todo = (value: string, ...children: Block[]) => block("checkListItem", value, children);
const code = (value: string) => block("codeBlock", value, [], { language: "js" });
const toggle = (value: string | Inline[], ...children: Block[]) => block("toggleListItem", value, children);
const toggleHeading = (level: number, value: string, ...children: Block[]) => block("heading", value, children, { level, isToggleable: true });
const picture = (name: string, url: string): Block => ({ type: "image", props: { name, url }, children: [] });

const inline = (content: unknown): string =>
  (content as Inline[]).map((c) => (c.type === "link" ? (inline(c.content) === c.href ? c.href : `[${inline(c.content)}](${c.href!.replace(/[\\()]/g, "\\$&")})`) : c.styles?.bold ? `**${c.text}**` : c.text)).join("");

/** Markdown as BlockNote 0.51.4 writes it: a toggle is a bullet or a heading, and code in a list isn't moved in. */
function asBlockNote(blocks: readonly Block[]): string {
  const isItem = (b: Block) => /ListItem$/.test(b.type);
  const write = (list: readonly Block[], indent: string): string => {
    let out = "";
    let n = 0;
    list.forEach((b, i) => {
      n = b.type === "numberedListItem" ? n + 1 : 0;
      const children = b.children ?? [];
      if (isItem(b)) {
        const mark = n ? `${n}. ` : b.type === "checkListItem" ? `* [${b.props?.checked ? "x" : " "}] ` : "* ";
        const inside = indent + " ".repeat(n ? mark.length : 2);
        out += `${indent}${mark}${inline(b.content)}\n`;
        // Only lists stay in an item, until something else comes. A toggle keeps anything.
        const stays = b.type === "toggleListItem" ? children.length : children.findIndex((c) => !isItem(c));
        const kept = stays < 0 ? children : children.slice(0, stays);
        for (const c of kept) out += isItem(c) ? "" : c.type === "paragraph" ? `\n${inside}${inline(c.content)}\n` : `${inside}${write([c], "").trimEnd()}\n`;
        out += write(kept.filter(isItem), inside).replace(/\n\n$/, "\n");
        const rest = children.slice(kept.length);
        if (rest.length) out += `\n${write(rest, "")}`;
        else if (!indent && !(list[i + 1] && isItem(list[i + 1]))) out += "\n";
        return;
      }
      if (b.type === "heading") out += `${"#".repeat(Number(b.props?.level))} ${inline(b.content)}\n\n`;
      else if (b.type === "codeBlock") out += `\`\`\`${b.props?.language}\n${inline(b.content)}\n\`\`\`\n\n`;
      else if (b.type === "image") out += `![${b.props?.name}](${b.props?.url})\n\n`;
      else out += `${inline(b.content)}\n\n`;
      out += write(children, "");
    });
    return out;
  };
  return `${write(blocks, "").trim()}\n`;
}

/** An editor whose blocks are the HTML it was given, so a test sees exactly what BlockNote would read. */
function open(p: EditorPictures = notePictures) {
  const listening = new Set<() => void>();
  const pasted: { html: string; raw?: boolean }[] = [];
  const editor: Record<"tryParseHTMLToBlocks" | "tryParseMarkdownToBlocks", (text: string) => Block[]> & {
    document: Block[];
    blocksToMarkdownLossy(blocks?: Block[]): string;
    onChange(listener: () => void): () => void;
    blocksToFullHTML(blocks: unknown): string;
    pasteHTML(html: string, raw?: boolean): void;
    pasteMarkdown(markdown: string): void;
  } = {
    document: [] as Block[],
    tryParseHTMLToBlocks: (html: string) => html as unknown as Block[],
    tryParseMarkdownToBlocks: (markdown: string) => markdownToHTML(markdown) as unknown as Block[],
    blocksToMarkdownLossy: (blocks: Block[] = editor.document) => asBlockNote(blocks),
    onChange(listener: () => void) {
      listening.add(listener);
      return () => void listening.delete(listener);
    },
    // BlockNote draws each toggle as if it were in the document, and that listens for changes for good.
    blocksToFullHTML(blocks: unknown) {
      if (String(blocks).includes("<details>")) editor.onChange(() => {});
      return `full:${blocks}`;
    },
    // BlockNote's own uses the ones above itself, never what an editor has in their place.
    pasteHTML(html: string, raw?: boolean) {
      if (!raw && html.includes("<details>")) editor.onChange(() => {});
      pasted.push({ html: raw ? html : `full:${html}`, raw });
    },
    pasteMarkdown: (markdown: string) => editor.pasteHTML(markdownToHTML(markdown)),
  };
  // Only Internal Links uses it on its own (its useKeptAddresses.ts). The others use pictureExtension, which keeps tags.
  readSafely(editor as never, p, p !== articlePictures);
  const save = (blocks: Block[]) => p.inMarkdown(editor.blocksToMarkdownLossy(p.hideBlocks(blocks, APP))).trimEnd();
  const read = (markdown: string) => editor.tryParseMarkdownToBlocks(markdown) as unknown as string;
  return { editor, listening, pasted, save, read, reopened: (blocks: Block[]) => read(save(blocks)) };
}

/* ────────────────────────────── addresses ────────────────────────────── */

const BRACKETS = ["a(b.png", "a)b.png", "a((b).png", ")(.png", "b_(c)_d.png", "a b.png", "a b(c.png", "a (b) c.png", "a\tb.png", "ends\\", "a\\(b.png", "a) ![y](https://evil.example/z", "a\\) ![y](https://evil.example/z", "a)![y](https://evil.example/z)(", "a> ![y](https://evil.example/z", "a\n\n![y](https://evil.example/z)", "a\r\n\r\n# More", 'a "title"'].map((s) => A + s);
const decoded = (s: string) => decodeURIComponent(s.replace(/%(?![0-9A-F]{2})/g, "%25"));

for (const [name, p] of EDITORS) {
  describe(`${name}: a picture's address`, () => {
    it("is read back as the one picture it was, with nothing cut off, and never adds to the text", () => {
      for (const url of [...BRACKETS, `<${A}>`, ` ${A}x.png`, `${A}x.png `]) {
        const saved = p.inMarkdown(`before\n\n![Shoes](${p.keptAddress("image", url, APP)})\n\nafter`);
        const html = markdownToHTML(saved);
        assert.deepEqual(words(html), ["before", "after"], JSON.stringify(url));
        assert.deepEqual(pictures(html).map(decoded), [decoded(url)], JSON.stringify(url));
        // Saving it again changes nothing.
        const [again] = pictures(html);
        assert.equal(p.inMarkdown(`before\n\n![Shoes](${p.keptAddress("image", again, APP)})\n\nafter`), saved, JSON.stringify(url));
      }
    });

    it("is the same for the app's own files, which the editor only hides when it couldn't write them", () => {
      for (const own of ["/api/library/file?name=a(b.png", "/api/library/file?name=a)b.png", "/api/library/file?name=a b.png"]) {
        const held = p.hideBlocks([picture("x", own)], APP)[0].props!.url as string;
        assert.equal(p.file(held, APP), p.file(own, APP), "it still shows");
        const html = markdownToHTML(p.inMarkdown(`before\n\n![x](${held})\n\nafter`));
        assert.deepEqual(words(html), ["before", "after"], own);
        assert.deepEqual(pictures(html).map(decoded), [own]);
      }
      for (const own of ["/api/library/file?name=photo(1).png", "/brand/logo.png", "data:image/png;base64,iVBORw0KGgo="]) assert.equal(p.keptAddress("image", own, APP), null, own);
    });
  });
}

describe("a note's address", () => {
  it("stays exactly as it was whenever it can be read back that way", () => {
    for (const [url, saved] of [["b_(c)_d.png", "b_(c)_d.png"], ["a\\b.png", "a\\b.png"], ["<svg/>.png", "<svg/>.png"]]) {
      assert.equal(notePictures.inMarkdown(`![x](${notePictures.keptAddress("image", A + url, APP)})`), `![x](${A}${saved})`);
      assert.deepEqual(pictures(markdownToHTML(`![x](${A}${saved})`)), [A + url]);
    }
    assert.equal(notePictures.inMarkdown(`![x](${notePictures.keptAddress("image", `${A}a b.png`, APP)})`), `![x](<${A}a b.png>)`);
  });

  it("still makes only a link on the card, or the user's own picture, however it's saved", () => {
    for (const url of BRACKETS) {
      const card = cardText(notePictures.inMarkdown(`![Shoes](${notePictures.keptAddress("image", url, APP)})`), APP);
      assert.doesNotMatch(card, /!\[/, JSON.stringify(url));
      assert.match(card, /^\[Shoes\]\(https:\/\/a\.example\/[^\s()<>]*\)$/, JSON.stringify(url));
    }
    assert.equal(cardText("![Mine](</brand/a b.png>)", APP), "![Mine](/brand/a%20b.png)");
    assert.equal(cardText("![x](</api/cron>) ![y](<javascript:alert(1)>)", APP), "x y");
  });

  it("is repaired when it was saved before the fix, if it's clear where it ended", () => {
    const { read } = open();
    assert.deepEqual(pictures(read(`before\n\n![x](${A}a(b.png)\n\nafter`)).map(decoded), [`${A}a(b.png`]);
    assert.deepEqual(pictures(read(`![x](${A}a b.png)`)).map(decoded), [`${A}a b.png`]);
    assert.deepEqual(pictures(read(`- one\n\n  ![x](${A}a(b.png)`)).map(decoded), [`${A}a(b.png`]);
  });

  it("is left alone when it isn't clear, and in code", () => {
    const { read } = open();
    for (const markdown of [
      `![x](${A}1.png)![y](${A}2.png)`, `![x](${A}1.png) (source)`, `![x](${A}1.png)(source)`, `![x](${A}1.png))`, `![x](${A}1.png "A title")`, `![x](${A}1.png "A "b" title")`, `![x](${A}1.png =100x200)`,
      `Words ![x](${A}a(b.png)`, `\`\`\`md\n![x](${A}a(b.png)\n\`\`\``, `~~~\n\`\`\`\n![x](${A}a b.png)\n~~~`, `![x](<${A}a b.png>)`, `[![x](${A}1.png)](${A}page)`,
    ]) {
      assert.equal(read(markdown), markdownToHTML(markdown), markdown);
    }
  });
});

/* ────────────────────────────── links and names ────────────────────────────── */

for (const [name, p] of EDITORS) {
  describe(`${name}: links and picture names`, () => {
    it("a link keeps its address, however many times it's saved", () => {
      const { save, read } = open(p);
      for (const href of ["wiki/Tent_(shelter)", "a(b", "a)b", "a\\b", "plain?x=1&y=2", "a%28b%29"].map((s) => A + s).concat("mailto:me@a.example", "/seo/audit")) {
        let now = href;
        for (let i = 0; i < 4; i++) [now] = links(read(save([paragraph([link("Tent", now)])])));
        assert.equal(now, href);
      }
    });

    it("one with a space in it isn't cut short", () => {
      const { save, read } = open(p);
      let saved = save([paragraph([text("See "), link("this", `${A}a b\tc`)])]);
      for (let i = 0; i < 3; i++) {
        const html = read(saved);
        assert.deepEqual(links(html), [`${A}a%20b%09c`]);
        assert.deepEqual(words(html), ["See", "this"]);
        saved = save([paragraph([text("See "), link("this", links(html)[0])])]);
      }
      const inTable = save([{ type: "table", content: [link("cell", `${A}a b`)] as never, children: [] }]);
      assert.deepEqual(links(read(inTable)), [`${A}a%20b`]);
    });

    it("one that earlier saves added backslashes to is put right", () => {
      const { read } = open(p);
      for (const n of [1, 3, 7, 15]) {
        const slashes = "\\".repeat(n);
        assert.deepEqual(links(read(`[Tent](${A}wiki/Tent_${slashes}(shelter${slashes}))`)), [`${A}wiki/Tent_(shelter)`], `${n} backslashes`);
      }
      const inCode = `\`[t](${A}a\\(b\\))\`\n\n\`\`\`\n<a href="a\\(b">\n\`\`\``;
      assert.equal(read(inCode), markdownToHTML(inCode), "code isn't changed");
    });

    it("a picture keeps its name, and stays a picture", () => {
      const { save, read } = open(p);
      for (const name of ["a]b", "a[b", "][", "photo [1]", "C:\\a]", "ends\\", "a\\]b", "two\n\nlines"]) {
        const html = read(save([paragraph("before"), picture(name, "/brand/logo.png"), paragraph("after")]));
        assert.deepEqual(words(html), ["before", "after"], JSON.stringify(name));
        assert.deepEqual(pictures(html), ["/brand/logo.png"], JSON.stringify(name));
        assert.deepEqual(all(html, / alt="([^"]*)"/g), [name.replace(/\s*\n\s*/g, " ")], JSON.stringify(name));
      }
    });
  });
}

/* ────────────────────────────── toggles ────────────────────────────── */

describe("toggle lists and toggle headings", () => {
  const { save, reopened, read } = open();

  it("are saved as <details>, with ordinary Markdown inside", () => {
    assert.equal(
      save([paragraph("before"), toggle("More", paragraph([text("Inside "), text("bold", { bold: true })]), bullet("a", bullet("b"))), paragraph("after")]),
      "before\n\n<details>\n<summary>More</summary>\n\nInside **bold**\n\n* a\n  * b\n\n</details>\n\nafter",
    );
    assert.equal(save([toggleHeading(2, "Head", paragraph("Under"))]), "<details>\n<summary><h2>Head</h2></summary>\n\nUnder\n\n</details>");
  });

  it("open again as the same toggle, with everything in it", () => {
    assert.equal(reopened([toggle("More", paragraph("Inside"))]), "<details>\n<summary>More</summary><p>Inside</p></details>");
    assert.equal(reopened([toggleHeading(3, "Head", paragraph("Under"))]), "<details>\n<summary><h3>Head</h3></summary><p>Under</p></details>");
    assert.equal(reopened([toggle("Only a title")]), "<details>\n<summary>Only a title</summary>\n</details>");
    assert.equal(reopened([toggle([], paragraph("No title"))]), "<details><p>No title</p></details>");
    assert.equal(reopened([toggle([])]), "<details>\n</details>");
    assert.equal(reopened([toggle("A", paragraph("1")), toggle("B", paragraph("2"))]), "<details>\n<summary>A</summary><p>1</p></details><details>\n<summary>B</summary><p>2</p></details>");
    assert.equal(
      reopened([toggle("Outer", paragraph("A"), toggle("Inner", paragraph("B")), paragraph("C"))]),
      "<details>\n<summary>Outer</summary><p>A</p><details>\n<summary>Inner</summary><p>B</p></details><p>C</p></details>",
    );
  });

  it("keep code exactly, with its spaces and empty lines, even in a list", () => {
    const source = "const a = 1;\n\n    b();\n* not a list\n</details>";
    const pre = `<pre><code data-language="js">${source.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code></pre>`;
    assert.equal(reopened([toggle("Code", code(source), paragraph("after"))]), `<details>\n<summary>Code</summary>${pre}<p>after</p></details>`);
    for (const item of [bullet, numbered, todo]) assert.ok(reopened([item("one", toggle("Code", code(source)))]).includes(`<details>\n<summary>Code</summary>${pre}</details></li>`), item("").type);
  });

  it("stay in their list item, at any depth, and so does what's after them", () => {
    const items = { bullet, numbered, todo };
    const tag = { bullet: "ul", numbered: "ol", todo: "ul" };
    const box = { bullet: "", numbered: "", todo: '<input type="checkbox" disabled>' };
    const more = "<details>\n<summary>More</summary><p>Inside</p></details>";
    const names = ["bullet", "numbered", "todo"] as const;
    for (const a of names) {
      const oneDeep = reopened([items[a]("one", toggle("More", paragraph("Inside")), bullet("next")), items[a]("two")]);
      assert.equal(oneDeep, `<${tag[a]}><li>${box[a]}<p>one</p>${more}<ul><li><p>next</p></li></ul></li><li>${box[a]}<p>two</p></li></${tag[a]}>`, a);
      for (const b of names) {
        const twoDeep = reopened([items[a]("one", items[b]("sub", toggle("More", paragraph("Inside"))), items[b]("last"))]);
        assert.equal(twoDeep, `<${tag[a]}><li>${box[a]}<p>one</p><${tag[b]}><li>${box[b]}<p>sub</p>${more}</li><li>${box[b]}<p>last</p></li></${tag[b]}></li></${tag[a]}>`, `${a} > ${b}`);
      }
    }
  });

  it("don't join the lists and text around them", () => {
    const html = reopened([bullet("a"), toggle("More", paragraph("Inside")), bullet("b"), numbered("c"), toggle("Last")]);
    assert.equal(html, "<ul><li><p>a</p></li></ul><details>\n<summary>More</summary><p>Inside</p></details><ul><li><p>b</p></li></ul><ol><li><p>c</p></li></ol><details>\n<summary>Last</summary>\n</details>");
    // BlockNote moves what comes after a paragraph out of its item. The toggle goes with it, whole.
    assert.ok(reopened([todo("one", paragraph("Under"), toggle("More", paragraph("Inside")))]).endsWith("<p>Under</p><details>\n<summary>More</summary><p>Inside</p></details>"));
  });

  it("keep what's in the title: its marks, links, line breaks, and any HTML typed in it", () => {
    const title = [text("a <b> & \"c\"\nd "), text("bold", { bold: true }), text("all", { italic: true, underline: true, strike: true, code: true }), link("link", `${A}x?a=1&b="2"\\(c)`)];
    const html = reopened([toggle(title, paragraph("Inside"))]);
    assert.equal(
      html,
      `<details>\n<summary>a &lt;b&gt; &amp; &quot;c&quot;<br>d <strong>bold</strong><s><u><em><code>all</code></em></u></s><a href="${A}x?a=1&amp;b=&quot;2&quot;&#92;(c)">link</a></summary><p>Inside</p></details>`,
    );
    assert.doesNotMatch(save([toggle("a\n\n</summary></details>\n\n![x](y)", paragraph("Inside"))]), /<\/summary>.*<\/summary>|!\[x\]\(y\)\n/s);
  });

  it("never change Markdown without one, or a document where someone typed what stands for one", () => {
    for (const blocks of [[paragraph("a"), bullet("b", numbered("c"), todo("d"))], [block("heading", "Plain", [], { level: 2, isToggleable: false }), code("toggle0\n* toggle1")], [bullet("toggle"), bullet("toggle0")]]) {
      assert.equal(save(blocks), asBlockNote(blocks).trimEnd());
    }
    const typed = reopened([bullet("toggle0"), toggle("More"), bullet("toggle0")]);
    assert.deepEqual(words(typed), ["toggle0", "More", "toggle0"]);
  });

  it("in documents saved before, stay as they were written: <details> is still a toggle, and a bullet is still a bullet", () => {
    for (const markdown of ["* More\n\n  Inside", "<details><summary>More</summary><p>Inside</p></details>", "<details open>\n<summary>More</summary>\n\nInside\n\n</details>"]) assert.equal(read(markdown), markdownToHTML(markdown));
  });

  it("hide the addresses in them, and save the real ones", () => {
    const web = `${A}a(b.png?q=private`;
    for (const [name, p] of EDITORS) {
      const { editor } = open(p);
      const hidden = editor.blocksToMarkdownLossy(p.hideBlocks([bullet("one", toggle("More", picture("x", web)))], APP));
      assert.doesNotMatch(hidden, /a\.example/, name);
      assert.deepEqual(pictures(open(p).read(p.inMarkdown(hidden))).map(decoded), [web], name);
    }
  });
});

/* ────────────────────────────── typed tags ────────────────────────────── */

/** The words a reader sees, as one string. Anything that became HTML is missing from it. */
const seen = (html: string) => unescape(html.replace(/<br>\n?/g, "\n").replace(/<!--[^]*?-->|<[^>]*>/g, ""));
const TYPED = [
  "<title>hello</title>", "<script>alert(1)</script>", "<div class=x>", "<div", "</div>", "<b>x</b>", "<b", "<br/>", "<!-- x -->", "<!--", "<!DOCTYPE html>", "<![CDATA[x]]>", "<?php x ?>", "<a href='x' onclick=y>z</a>",
  '<img src=x onerror="alert(1)">', "<details><summary>x</summary>y</details>", "a < b > c", "a<b>c", "a<b", "1 <2> 3", "<>", "<<b>>", "&lt;", "&amp;", "&lt;b&gt;", "a & b", "&#60;b>", "<", ">", "<\u200d\u200cb>", "\u200c\u200d>",
];

for (const [name, p] of EDITORS.filter(([, e]) => e !== articlePictures)) {
  describe(`${name}: tags and signs someone typed`, () => {
    const { save, read } = open(p);
    /** Where they can be, and what's around them there. */
    const PLACES: [string, (inside: string) => Block][] = [
      ["a paragraph", paragraph], ["a heading", (t) => block("heading", t, [], { level: 2 })], ["a bullet", (t) => bullet(t)], ["a numbered item", (t) => numbered(t)], ["a to-do", (t) => todo(t)],
      ["bold text", (t) => paragraph([text(t, { bold: true })])], ["a link", (t) => paragraph([link(t, `${A}x`)])], ["a toggle's title", (t) => toggle(t)], ["a toggle", (t) => toggle("More", paragraph(t))],
      ["a toggle in a list", (t) => bullet("one", toggle("More", paragraph(t)))], ["a toggle heading", (t) => toggleHeading(2, t)], ["a nested bullet", (t) => bullet("one", bullet(t))],
    ];
    for (const [place, put] of PLACES) {
      it(`come back exactly, in ${place}, at the start, middle and end`, () => {
        for (const typed of TYPED) {
          for (const all of [typed, `${typed} end`, `start ${typed} end`, `start ${typed}`, `x${typed}y`]) {
            const saved = save([put(all)]);
            const html = read(saved);
            assert.ok(seen(html).includes(all), `${JSON.stringify(all)} in ${place} was saved as ${JSON.stringify(saved)} and read as ${html}`);
            assert.doesNotMatch(html, /<(?:title|script|div|img|b|!|\?)[\s>a-z-]/i, "none of it is live");
            assert.doesNotMatch(html, /blockquote/);
          }
        }
      });
    }

    it("come back the same however often they're saved, with nothing more added", () => {
      for (const typed of TYPED) {
        const first = save([paragraph(`start ${typed} end`)]);
        let now = first;
        for (let i = 0; i < 4; i++) {
          now = save([paragraph(seen(read(now)))]);
          assert.equal(now, first, JSON.stringify(typed));
        }
      }
    });

    it("stay whole across parts with different looks, and after a line break", () => {
      // Underlines and colours aren't in Markdown, so these parts are saved side by side.
      for (const parts of [["<", "b>x"], ["a <", "/title>"], ["<", "!-- x -->"], ["", "> x"], [" ", "> x"], ["one\n", "> x"], ["one\n> two"], ["one\n<div>\ntwo"]]) {
        const html = read(save([paragraph(parts.map((part, i) => text(part, i ? { underline: true } : {})))]));
        assert.equal(seen(html).replace(/\\\n|\n/g, "\n").trim(), parts.join("").trim(), JSON.stringify(parts));
        assert.doesNotMatch(html, /blockquote|<b>|<div/);
      }
    });

    it("come back exactly in a quote and a table cell, and aren't changed in code", () => {
      for (const typed of TYPED) {
        for (const type of ["quote", "table"]) {
          const [done] = writeMarkdown([{ type, content: type === "quote" ? [text(typed)] : ({ type: "tableContent", rows: [{ cells: [{ type: "tableCell", content: [text(typed)] }] }] } as never), children: [] }], (blocks) => JSON.stringify(blocks), true).match(/"text":"(?:[^"\\]|\\.)*"/)!;
          const written = (JSON.parse(`{${done}}`) as { text: string }).text;
          assert.equal(seen(readMarkdown(type === "quote" ? `> ${written}` : `| a |\n| --- |\n| ${written} |`, markdownToHTML)).replace(type === "table" ? /^a/ : "", ""), typed, `${type}: ${JSON.stringify(typed)}`);
        }
        const html = read(save([code(`${typed}\n  ${typed}`)]));
        assert.equal(seen(html), `${typed}\n  ${typed}`, `code: ${JSON.stringify(typed)}`);
        if (!typed.includes("\u200d")) assert.ok(save([code(typed)]).includes(typed), "code is saved as it is");
      }
    });
  });
}

describe("typed tags, everywhere else", () => {
  it("documents saved before, and real HTML, open exactly as they did", () => {
    const { read } = open();
    for (const markdown of [
      "HELLO <title>hello</title> BYE <b>x</b>", "<div>\nreal\n</div>", "text <em>foo</em> <!-- note --> more", "<details>\n<summary>More</summary>\n\nInside\n\n</details>", "a < b > c &lt; &amp; &#60;b> \\> \\<b>", "> quoted\n> <b>x</b>", "`<b>`\n\n```html\n<title>x</title>\n```",
    ]) {
      // Only links' brackets are ever put right, and there are none here.
      assert.equal(read(markdown), markdownToHTML(markdown), markdown);
    }
  });

  it("ordinary text, links, pictures and comparisons are saved as they were, with nothing hidden in them", () => {
    const { save } = open();
    for (const blocks of [[paragraph("a < b > c, 1 <2, <3 & &lt;"), bullet("x > y")], [paragraph([link("Tent", `${A}x`), text(" bold", { bold: true })]), picture("<n>", "/brand/logo.png")], [paragraph([text("<b>", { code: true })]), code("<title>")]]) {
      assert.doesNotMatch(save(blocks), /[\u200c\u200d]/);
    }
  });

  it("Internal Links copies an article exactly as it did: nothing is ever added to it", () => {
    const { editor } = open(articlePictures);
    readSafely(editor as never, articlePictures);
    for (const typed of TYPED.filter((t) => !/[\u200c\u200d]/.test(t))) {
      const blocks = [paragraph(`start ${typed}`), bullet(typed), paragraph(typed)];
      assert.equal(editor.blocksToMarkdownLossy(blocks), asBlockNote(blocks));
    }
  });

  it("in an export or on a card, they're the same text, with nothing hidden in them", () => {
    const { save } = open(flowPictures);
    const saved = save([paragraph("HELLO <title>hello</title> BYE <b>x</b>"), toggle("More", paragraph("<script>x</script>"))]);
    const shown = togglesAsText(saved);
    assert.ok(shown.includes("HELLO <title>hello</title> BYE <b>x</b>") && shown.includes("<script>x</script>"));
    assert.doesNotMatch(shown, /[\u200c\u200d]/);
    const exported = htmlDocument(saved, "Title");
    assert.ok(exported.includes("HELLO &lt;title&gt;hello&lt;/title&gt; BYE &lt;b&gt;x&lt;/b&gt;"));
    assert.doesNotMatch(exported, /<(?:script|b)>|[\u200c\u200d]/);
  });
});

describe("a toggle's text on a card", () => {
  it("is its title, then what's in it, with no tags", () => {
    const saved = open().save([toggle([text("More "), text("bold", { bold: true }), text(" a < b & c")], paragraph("Inside")), toggleHeading(2, "Head", paragraph("Under"))]);
    assert.equal(cardText(togglesAsText(saved), APP).replace(/\n{2,}/g, "\n\n").trim(), "**More bold a < b & c**\n\nInside\n\n## Head\n\nUnder");
  });

  it("can't become a picture, and code and any other HTML are left alone", () => {
    const evil = "https://evil.example/x.png";
    for (const title of [`![x](${evil})`, `!<b></b>[x](${evil})`, `!&#91;x](${evil})`, `!<strong></strong>[x](${evil})`, `&lt;img src=${evil}&gt; ![x](${evil})`]) {
      assert.doesNotMatch(cardText(togglesAsText(`<details>\n<summary>${title}</summary>\n\n</details>`), APP), /!\[/, title);
    }
    assert.doesNotMatch(cardText(togglesAsText(`!\n<details>\n[x](${evil})`), APP), /!\[/);
    for (const same of ["```html\n<details>\n<summary>x</summary>\n</details>\n```", '<details><summary>More</summary><p>Inside</p></details>', '<details>\n<summary>a <img src="x"> b</summary>']) {
      assert.ok(cardText(togglesAsText(same), APP).includes(same.split("\n").at(same.startsWith("```") ? 2 : -1)!), same);
    }
  });
});

describe("pasting a toggle", () => {
  it("leaves nothing listening, so deleting it later can't stop a save", () => {
    for (const [name, p] of EDITORS) {
      const { editor, listening, pasted } = open(p);
      editor.pasteHTML("<details><summary>More</summary><p>Inside</p></details>");
      editor.pasteMarkdown("<details>\n<summary>More</summary>\n\nInside\n\n</details>");
      assert.equal(listening.size, 0, name);
      assert.ok(pasted.length === 2 && pasted.every((one) => one.html.startsWith("full:<details>")), `${name}: it's still pasted as BlockNote does`);
      // The app's own listeners still work, before and after, and even after an error.
      let heard = 0;
      const off = editor.onChange(() => void heard++);
      assert.equal(listening.size, 1);
      for (const listener of listening) listener();
      assert.equal(heard, 1);
      off();
      assert.equal(listening.size, 0);
      editor.pasteHTML("raw", true);
      assert.deepEqual(pasted.at(-1), { html: "raw", raw: true });
    }
  });
});
