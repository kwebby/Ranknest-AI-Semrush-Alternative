// Pictures in notes (components/planner/pictures.ts): the user's own show, and no other site is
// contacted. No browser: `node components/planner/__tests__/run.mjs pictures`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

// The runner's JSX needs React as a global, as in the other folders' rendering tests.
(globalThis as { React?: typeof React }).React = React;

const { markdownToHTML } = await import("@blocknote/core");
const p = await import("../pictures");
const { NoteText, noteSegments } = (await import("../NoteNode")) as unknown as { NoteText: (props: { text: string }) => React.ReactNode; noteSegments: typeof import("../NoteNode").noteSegments };
const { wordCount, excerptLines } = await import("../DocNode");
const { Markdown } = await import("@/components/ui/Markdown");

const APP = "http://localhost:7171";
const PATH = "/api/carousels/file?name=abc.png";
const OWN = APP + PATH;
const WEB = "https://trailreview.example/shoes.png?q=private-words&x=1";
const VIA_APP = "/api/picture?u=https%3A%2F%2Fother.example%2Fa.png%3Fq%3Dprivate";

/** Addresses that look like this app's, or like a saved file, and aren't. The browser reads the first group as /api/picture. */
const NOT_OURS = [
  `/.${VIA_APP}`, `/x/..${VIA_APP}`, `/%2e${VIA_APP}`, "/api/carousels/file/../../picture?u=https%3A%2F%2Fother.example", `${APP}/.${VIA_APP}`, VIA_APP, "/api/site-icon?d=private.other.example",
  "/api/settings?x=1", "http://localhost//other.example/api/carousels/file?a", "http://localhost/\\other.example/a.png", "https://localhost.other.example/api/carousels/file?a",
  "http://localhost@other.example/api/carousels/file?a", "//trailreview.example/api/carousels/file?a", "javascript:alert(1)", "data:image/svg+xml,<svg/>", WEB,
];

describe("which pictures show", () => {
  it("are the app's saved files, as paths in this app, whatever port they were saved with", () => {
    assert.equal(p.savedFile(OWN, APP), PATH);
    assert.equal(p.savedFile(PATH, APP), PATH);
    assert.equal(p.savedFile("http://127.0.0.1:7999/api/carousels/img?f=1", APP), "/api/carousels/img?f=1");
    assert.equal(p.savedFile("/./api/carousels/file?name=abc.png", APP), PATH, "as the browser reads it");
    assert.equal(p.savedFile("data:image/png;base64,AAAA", APP), "data:image/png;base64,AAAA");
    assert.equal(p.editorFile(OWN, APP), PATH);
  });

  it("are nothing else, however the address is written", () => {
    for (const url of NOT_OURS) {
      assert.equal(p.savedFile(url, APP), null, url);
      assert.equal(p.editorFile(url, APP), p.STAND_IN, url);
    }
  });
});

describe("a note's card", () => {
  // Links to the app's own pages need a router to draw. Nothing here clicks one.
  const draw = (text: string) =>
    renderToStaticMarkup(
      React.createElement(AppRouterContext.Provider, { value: {} as never }, React.createElement(Markdown, { text, images: "local", compact: true })),
    );
  const pictures = (html: string) => [...html.matchAll(/<img\b[^>]*>/g)].map((m) => /\ssrc="([^"]*)"/.exec(m[0])?.[1] ?? "no source");
  const sources = (markdown: string) => pictures(draw(p.cardText(markdown, APP)));

  it("shows the user's picture, and a link for one on another site", () => {
    assert.equal(p.cardText(`![Mine](${OWN}) ![Web](${WEB}) [link](${OWN})`, APP), `![Mine](${PATH}) [Web](${WEB}) [link](${OWN})`);
    assert.equal(p.cardText(`![](${WEB}) ![Odd](${VIA_APP})`, APP), `[Picture from another site](${WEB}) Odd`);
    assert.deepEqual(sources(`Hi\n\n![Mine](${OWN})\n\n![Web](${WEB})`), [PATH]);
  });

  it("never draws another picture, even one the renderer would put together itself", () => {
    for (const url of NOT_OURS) {
      for (const text of [
        `![a](${url})`, `!!![a](${url})`, `**![a](${url})**`, `![![a](${url})](${PATH})`, `[![a](${url})](https://a.example)`, `![](x)![](${url})`, `![](x)[a](${url})`, `!![](x)[a](${url})`,
        `!Opens in a new tab.[a](${url})`, `! Go to product viewer dialog for this item.[a](${url})`, `![a]Opens in a new tab(${url})`, `![a](${url.slice(0, 4)} Opens in a new tab.${url.slice(4)})`,
        `| ![a](${url}) | b |\n|---|---|\n| ![c](${url}) | d |`, `- [ ] ![a](${url})`, `> ![a](${url})`, `# ![a](${url})`,
      ]) {
        for (const src of sources(text)) assert.equal(src, PATH, `${text} drew ${src}`);
      }
    }
  });

  it("keeps the note's other words, with the two phrases the renderer drops", () => {
    const text = "Wow! [a link](https://a.example) Opens in a new tab. 5 ! 6";
    assert.equal(p.cardText(text, APP).replace(/ /g, " "), text);
    assert.match(renderToStaticMarkup(React.createElement(Markdown, { text: p.cardText(text, APP), images: "local" })), /Opens in a new tab\. 5 ! 6/);
  });
});

describe("a toggle on a card", () => {
  const draw = (text: string) => renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: {} as never }, React.createElement(NoteText, { text })));
  const words = (html: string) => html.replace(/<[^>]*>/g, "|").split("|").map((t) => t.replace(/&lt;/g, "<").replace(/&amp;/g, "&").trim()).filter(Boolean);

  it("shows its title and what's in it, never its tags, even with < and & in the title", () => {
    assert.deepEqual(words(draw("<details>\n<summary>If a &lt; b &amp; <strong>c</strong></summary>\n\nInside\n\n</details>\n\nafter")), ["If a < b & c", "Inside", "after"]);
    assert.deepEqual(words(draw("<details>\n<summary><h3>Head</h3></summary>\n\nInside\n\n</details>")), ["Head", "Inside"]);
  });

  it("is shown the same way around its checkboxes, which still tick the right line", () => {
    const note = "<details>\n<summary>Jobs</summary>\n\n* [ ] one\n* [x] two\n\n</details>\n\nafter";
    const parts = noteSegments(note);
    assert.deepEqual(parts.flatMap((part) => (part.kind === "task" ? [`${part.line} ${part.text}`] : words(draw(part.text)))), ["Jobs", "3 one", "4 two", "after"]);
    for (const part of parts) if (part.kind === "task") assert.ok(note.split("\n")[part.line].includes(part.text));
  });

  it("has its title struck through when the note is done, not its first tag", () => {
    const [title] = noteSegments("<details>\n<summary>Jobs</summary>\n\nInside\n\n</details>", { splitTitle: true }).filter((part) => part.title);
    assert.deepEqual(words(draw(title.text)), ["Jobs"]);
  });

  it("never draws another site's picture, whatever is in its title", () => {
    const evil = "https://evil.example/x.png";
    for (const title of [`![x](${evil})`, `!&#91;x](${evil})`, `!\\[x](${evil})`, `&amp;#33;[x](${evil})`, `!<strong></strong>[x](${evil})`, `!</h3>[x](${evil})`, `!<br>[x](${evil})`]) {
      for (const text of [`<details>\n<summary>${title}</summary>\n\n</details>`, `!\n<details>\n[x](${evil})`, `!<details>\n[x](${evil})`]) assert.doesNotMatch(draw(text), /<img/, text);
    }
  });

  it("isn't counted as words on a document's card, and its tags aren't in the preview", () => {
    const doc = "# Title\n\n<details>\n<summary>More words</summary>\n\nInside\n\n</details>";
    assert.equal(wordCount(doc), 4);
    assert.deepEqual(excerptLines(doc, "Title").map((line) => line.text), ["More words", "Inside"]);
    assert.deepEqual(excerptLines("<details>\n<summary>a &lt; b</summary>\n</details>", "Title").map((line) => line.text), ["a < b"]);
  });
});

describe("addresses in the editor", () => {
  const image = (url: string, children: unknown[] = []) => ({ id: "1", type: "image", props: { url, name: "Shoes" }, children });

  it("load nothing unless this app saved them, and come back exactly as they were", () => {
    for (const url of [...NOT_OURS, "https://a.example/b_(c)_*d*~e~!'.png#part", "https://a.example/%E2%9C%93/✓ é.png"]) {
      const [block] = p.hideAddresses([image(url)], APP);
      assert.ok(block.props.url.startsWith("data:image/gif"), url);
      assert.ok(!/example|private|api/.test(block.props.url.split("#")[0]), url);
      assert.equal(p.editorFile(block.props.url, APP), p.STAND_IN, url);
      // One with a space goes in <…>: without it, BlockNote reads the address only as far as the space.
      const saved = p.showAddresses(`Text\n\n![Shoes](${block.props.url})\n\nMore`);
      assert.equal(saved, `Text\n\n![Shoes](${/\s/.test(url) ? `<${url}>` : url})\n\nMore`);
      const [, read] = /^<p>Text<\/p><p><img src="([^"]*)" alt="Shoes"><\/p><p>More<\/p>$/.exec(markdownToHTML(saved)) ?? [];
      assert.equal(read?.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"), url, "opened again");
    }
  });

  it("are hidden for a file saved at another port too, and that file still shows", () => {
    const old = "http://localhost:7999/api/carousels/file?name=abc.png";
    const [block] = p.hideAddresses([image(old)], APP);
    assert.ok(block.props.url.startsWith("data:image/gif"));
    assert.equal(p.editorFile(block.props.url, APP), PATH);
    assert.equal(p.showAddresses(`![Shoes](${block.props.url})`), `![Shoes](${old})`);
  });

  it("are hidden at every depth, for sound and video too, and only once", () => {
    const blocks = [{ type: "paragraph", props: {}, children: [image(WEB), { type: "video", props: { url: WEB }, children: [] }, { type: "audio", props: { url: WEB }, children: [] }] }];
    const once = p.hideAddresses(blocks, APP);
    assert.ok(!JSON.stringify(once).includes("trailreview.example"));
    assert.deepEqual(p.hideAddresses(once, APP), once);
    assert.ok(JSON.stringify(blocks).includes("trailreview.example"), "the blocks passed in don't change");
  });

  it("stay as they are for this app's own pictures, empty ones and file links", () => {
    const blocks = [image(OWN), image(PATH), image(""), { type: "file", props: { url: WEB }, children: [] }];
    assert.deepEqual(p.hideAddresses(blocks, APP), blocks);
  });

  it("are escaped where a caption makes the editor write HTML", () => {
    const [block] = p.hideAddresses([image('https://a.example/?a=1&b="2"')], APP);
    assert.equal(
      p.showAddresses(`<figure><img src="${block.props.url}"><figcaption>Hi</figcaption></figure>`),
      '<figure><img src="https://a.example/?a=1&amp;b=&quot;2&quot;"><figcaption>Hi</figcaption></figure>',
    );
  });

  it("leave other text alone", () => {
    const text = `Plain ![a](${WEB}) and data:image/gif;base64,AAAA#web:zz`;
    assert.equal(p.showAddresses(text), text);
  });
});
