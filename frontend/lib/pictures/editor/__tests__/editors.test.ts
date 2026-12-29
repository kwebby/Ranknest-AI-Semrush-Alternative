// The app's BlockNote editors never hold another site's picture, sound or video address, however it got
// there, and everything that leaves one has the real address (../addresses.ts). The same tests run on
// every editor's own rules. The plugin runs in a real ProseMirror document with undo, as BlockNote's is.
// `node lib/pictures/editor/__tests__/run.mjs`
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { history, redo, undo } from "prosemirror-history";
import { Fragment, Schema, Slice, type Node } from "prosemirror-model";
import { EditorState, type Transaction } from "prosemirror-state";
import type { Copied, EditorPictures } from "../addresses";

const { notePictures } = await import("@/components/planner/pictures");
const { flowPictures } = await import("@/components/flow/pictures");
const { articlePictures } = await import("@/components/internal-links/pictures");
const { picturePlugin } = await import("../plugin");
const { savedPicture } = await import("@/lib/pictures/saved");

const EDITORS: [string, EditorPictures][] = [["notes and the quick note", notePictures], ["AI Flow", flowPictures], ["Internal Links", articlePictures]];
const APP = "http://localhost:7171";
const WEB = "https://stealer.example/p.png?q=private-words&x=1";
/** Addresses that look like the app's own files, or almost do (lib/pictures/__tests__/pictures.test.ts TRICKS), and plain ones on the web. */
const TRICKS = [
  "/./api/picture?u=https%3A%2F%2Fstealer.example", "/x/../api/picture?u=x", "/%2e/api/picture?u=x", "/%2E%2e/api/cron", "/./api/cron", "/.%2e/api/cron", "/api/../api/cron",
  "/api/carousels/file/../../picture?u=x", "/api/library/file/../../picture?u=x", "/api/library/file/..%2f..%2fcron", "/api/library/file%2f..%2f..%2fcron", "/api/library/file/", "/api/library/file/x", "/api/library/files?name=a.png",
  "/api/picture?u=x", "/api/site-icon?d=stealer.example", "/API/cron", "/api%2Fcron", "/%61pi/cron", "/%61pi/cron/x.png", "//api/cron", "/x//../api/cron", "/api", "/api/", "/api/cron.png", "/api/x.png", "/x/%2e%2e/api/y.png",
  "/a/..;/api/cron", "/dashboard", "/seo/backlinks?target=x", "/brand/logo.png/../../api/cron", "/brand/%2flogo.png", "/brand/logo%00.png", "logo.png", "./logo.png", "?u=x", "#x",
  "/\\evil.example/a.png", "/\t/evil.example/a.png", "/\n/evil.example/a.png", "\\\\evil.example\\a.png", "//evil.example/a.png", "///evil.example/a.png", "https://evil.example/brand/logo.png", "http://localhost.evil.example/brand/logo.png",
  // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
  "http://127.0.0.1.evil.example/a.png", ["http://localhost:7171", "evil.example/a.png"].join("@"), ["http://user:pw", "localhost:7171/brand/logo.png"].join("@"), "http://localhost:7171/api/cron", "http://127.0.0.1:7999/./api/cron", "http://localhost:99999/a.png", "ftp://localhost/a.png", "file:///etc/a.png", "javascript:alert(1)//a.png", "data:text/html,a.png",
  WEB, " /brand/logo.png", "/brand/logo.png ", "https://a.example/b_(c)_*d*~e~!'.png#part", "https://a.example/%E2%9C%93/✓ é.png", 'https://a.example/?a="><img src=https://evil.example/x>', "https://a.example/a) ![x](https://evil.example/b", "https://a.example/\ud800.png",
];
const OWN = ["/api/library/file?name=2026-10%2Fa.png", "/api/carousels/img?name=0.png", "/api/thumbs/file?name=a.png", "/brand/logo.png", `${APP}/api/library/file?name=a.png`, "data:image/png;base64,iVBORw0KGgo="];

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** The address a hidden one stands for, as it leaves in HTML: never changed by how an editor writes Markdown. */
const comesOut = (p: EditorPictures, hidden: string) => unescape(p.inHtml(hidden));
const loadsNothing = (url: string) => url === "" || /^data:(?:image\/gif;base64,[A-Za-z0-9+/=]+#kept-|,web-picture-%k)[0-9a-f]{16}/.test(url);

/* ────────────────────────────── the older forms ────────────────────────────── */

const encodeOld = (url: string) => encodeURIComponent(url).replace(/[^A-Za-z0-9%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==#web:";
const BLANK = "data:,web-picture-";
const OLD: [string, (url: string) => string][] = [["Planner's", (u) => GIF + encodeOld(u)], ["AI Flow's", (u) => BLANK + encodeOld(u)]];

/* ────────────────────────────── a real document ────────────────────────────── */

const media = { group: "block", attrs: { url: { default: "" }, name: { default: "" }, caption: { default: "" } } };
const schema = new Schema({ nodes: { doc: { content: "block+" }, paragraph: { group: "block", content: "inline*" }, quote: { group: "block", content: "block+" }, image: media, video: media, audio: media, file: media, text: { group: "inline" } } });
const p = (text = "words") => schema.node("paragraph", null, text ? [schema.text(text)] : []);
const pic = (url: string, type = "image", attrs = {}) => schema.node(type, { url, ...attrs });

/** Checks every state the page, the clipboard or a listener could see. */
function open(pictures: EditorPictures, nodes: Node[] = [p()], plugins = [picturePlugin(pictures, APP)]) {
  const e = {
    state: EditorState.create({ doc: schema.node("doc", null, nodes), plugins: [history(), ...plugins] }),
    unsafe: [] as string[],
    urls: () => {
      const out: string[] = [];
      e.state.doc.descendants((node) => void (typeof node.attrs.url === "string" && node.type.name !== "file" && out.push(node.attrs.url)));
      return out;
    },
    apply: (tr: Transaction) => {
      e.state = e.state.apply(tr);
      e.unsafe.push(...e.urls().filter((url) => !loadsNothing(url) && pictures.keptAddress("image", url, APP) !== null));
    },
  };
  return e;
}

const WAYS: [string, (e: ReturnType<typeof open>, url: string) => void][] = [
  ["filling the editor (opening it, or an AI's answer)", (e, url) => e.apply(e.state.tr.replaceWith(0, e.state.doc.content.size, [p(), pic(url)]))],
  ["pasting or dropping", (e, url) => e.apply(e.state.tr.replace(0, 0, new Slice(Fragment.from([pic(url), p("end")]), 0, 0)))],
  ["pasting inside other blocks", (e, url) => e.apply(e.state.tr.insert(0, schema.node("quote", null, [p(), schema.node("quote", null, [pic(url)])])))],
  ["the Embed box", (e, url) => {
    e.apply(e.state.tr.insert(0, pic("")));
    e.apply(e.state.tr.setNodeAttribute(0, "url", url));
  }],
  ["replacing a picture with another", (e, url) => {
    e.apply(e.state.tr.insert(0, pic(OWN[0])));
    e.apply(e.state.tr.setNodeMarkup(0, undefined, { url, name: "", caption: "" }));
  }],
];

for (const [name, pictures] of EDITORS) {
  describe(`${name}: every way an address can get into the editor`, () => {
    for (const [way, put] of WAYS) {
      it(`${way}: hidden in the same update, and it comes out exactly as it went in`, () => {
        for (const url of TRICKS) {
          const e = open(pictures);
          put(e, url);
          assert.deepEqual(e.unsafe, [], JSON.stringify(url));
          assert.equal(e.urls().length, 1);
          assert.ok(loadsNothing(e.urls()[0]), JSON.stringify(url));
          assert.equal(comesOut(pictures, e.urls()[0]), url);
          assert.equal(pictures.real(e.urls()[0]), url);
        }
      });
    }

    it("would be seen without the plugin, so these tests can fail", () => {
      for (const [way, put] of WAYS) {
        const e = open(pictures, [p()], []);
        put(e, WEB);
        assert.notDeepEqual(e.unsafe, [], way);
      }
    });

    it("undo and redo never bring one back, and one undo takes away what was added", () => {
      for (const url of TRICKS) {
        const e = open(pictures, [pic("")]);
        e.apply(e.state.tr.setNodeAttribute(0, "url", url));
        const hidden = e.urls();
        undo(e.state, e.apply);
        assert.deepEqual(e.urls(), [""], "hiding isn't a step of its own");
        redo(e.state, e.apply);
        assert.deepEqual(e.urls(), hidden);
        e.apply(e.state.tr.setNodeAttribute(0, "url", WEB));
        undo(e.state, e.apply);
        assert.deepEqual(e.urls(), hidden);
        undo(e.state, e.apply);
        redo(e.state, e.apply);
        // Cut, then brought back.
        e.apply(e.state.tr.replaceWith(0, e.state.doc.content.size, [p()]));
        undo(e.state, e.apply);
        assert.deepEqual(e.urls(), hidden);
        assert.deepEqual(e.unsafe, [], JSON.stringify(url));
      }
    });

    it("hides sound and video too, and leaves words, captions, names, file links and the app's own files alone", () => {
      const e = open(pictures);
      const words = `![x](${WEB}) <img src="${WEB}">`;
      e.apply(e.state.tr.insert(0, [pic(WEB, "video"), pic(WEB, "audio"), pic(WEB, "file"), p(words), pic(WEB, "image", { name: words, caption: words }), ...OWN.map((url) => pic(url))]));
      assert.deepEqual(e.unsafe, []);
      assert.deepEqual(e.urls().slice(3), OWN);
      assert.equal(e.state.doc.child(2).attrs.url, WEB, "a file block is only a link: it loads nothing");
      assert.equal(e.state.doc.child(3).textContent, words);
      assert.equal(e.state.doc.child(4).attrs.caption, words);
      assert.equal(e.state.doc.child(4).attrs.name, words);
    });

    it("shows the app's own files, and a stand-in for everything else, hidden or not", () => {
      for (const url of OWN) assert.equal(pictures.file(url, APP), url.replace(APP, ""), url);
      for (const url of TRICKS) {
        assert.equal(pictures.file(url, APP), pictures.file(WEB, APP), JSON.stringify(url));
        assert.equal(pictures.file(pictures.keptAddress("image", url, APP)!, APP), pictures.file(WEB, APP), JSON.stringify(url));
      }
      // Written with another port, it would contact whatever runs there.
      const old = "http://localhost:7999/api/library/file?name=a.png";
      assert.ok(loadsNothing(pictures.keptAddress("image", old, APP)!));
    });
  });

  describe(`${name}: what leaves the editor`, () => {
    it("is never the hidden form, in Markdown, in a caption's HTML, or in HTML", () => {
      for (const url of TRICKS) {
        const hidden = pictures.keptAddress("image", url, APP)!;
        for (const out of [pictures.inMarkdown(`![x](${hidden}) and <figure><img src="${hidden}"></figure> and ${hidden}`), pictures.inHtml(`<img src="${hidden}"><a href="${hidden}">${hidden}</a>`)]) {
          assert.doesNotMatch(out, /#kept-|#web:|web-picture-/, JSON.stringify(url));
        }
        // Where a caption makes it HTML, it can't close the quotes early.
        assert.match(pictures.inMarkdown(`<figure><img src="${hidden}"></figure>`), /^<figure><img src="[^"<>]*"><\/figure>$/, JSON.stringify(url));
        // Nor add HTML of its own.
        assert.equal((pictures.inHtml(`<img src="${hidden}">`).match(/[<>]/g) ?? []).length, 2);
      }
    });

    it("has the real address when it's copied, cut or dragged. Only a drag's own blocks stay hidden: BlockNote reads those back on the page", () => {
      for (const url of TRICKS) {
        const hidden = pictures.keptAddress("image", url, APP)!;
        const filled = (): Map<string, string> => new Map([["blocknote/html", `<div data-url="${hidden}"></div>`], ["text/html", `<img src="${hidden}">`], ["text/plain", `![x](${hidden})`]]);
        const transfer = (data: Map<string, string>): Copied => ({ types: [...data.keys()], getData: (t) => data.get(t) ?? "", setData: (t, v) => void data.set(t, v) });
        for (const [on, dragging] of [["onCopy", false], ["onCut", false], ["onDragStart", true]] as const) {
          const data = filled();
          const event = { clipboardData: transfer(data), dataTransfer: transfer(data) };
          pictures.copies[on](event);
          assert.equal(data.get("blocknote/html"), dragging ? `<div data-url="${hidden}"></div>` : pictures.inHtml(`<div data-url="${hidden}"></div>`));
          assert.equal(unescape(/src="([^"]*)"/.exec(data.get("text/html")!)![1]), url);
          assert.doesNotMatch(data.get("text/plain")!, /#kept-|web-picture-/);
        }
      }
      let writes = 0;
      pictures.restoreCopied({ types: ["text/plain", "text/html"], getData: () => `Words ${WEB}`, setData: () => void writes++ }, false);
      assert.equal(writes, 0, "anything else copied on the page is left alone");
    });
  });

  describe(`${name}: a hidden address that the text brought with it`, () => {
    it("isn't read without this visit's code, so it comes out just as it came in", () => {
      for (const [, by] of EDITORS) {
        const mine = by.keptAddress("image", "https://evil.example/a.png", APP)!;
        const code = /(?:#kept-|%k)([0-9a-f]{16})/.exec(mine)![1];
        for (const fake of [mine.replace(code, "0".repeat(16)), mine.replace(code, code.replace(/./g, (c) => (c === "f" ? "0" : "f"))), mine.replace(code, "")]) {
          for (const text of [fake, `Words ${fake} more`, `![x](${fake})`, `<img src="${fake}">`]) {
            assert.equal(pictures.inMarkdown(text), text);
            assert.equal(pictures.inHtml(text), text);
          }
          // AI Flow shows any picture held in its own address, so there a made-up one is only an empty picture.
          const held = pictures.keptAddress("image", fake, APP) ?? fake;
          assert.ok(held === fake ? pictures.file(fake, APP) === fake && fake.startsWith("data:image/gif;") : loadsNothing(held));
          assert.notEqual(pictures.real(held), "https://evil.example/a.png");
          assert.equal(comesOut(pictures, held), fake);
        }
      }
    });

    it("can't be swapped for another by guessing: every visit has its own code", async () => {
      const { createJiti } = await import("jiti");
      const again = createJiti(import.meta.url, { alias: { "@": new URL("../../../..", import.meta.url).pathname }, moduleCache: false });
      const other = (await again.import("@/components/planner/pictures")) as typeof import("@/components/planner/pictures");
      const theirs = other.notePictures.keptAddress("image", WEB, APP)!;
      assert.notEqual(theirs, notePictures.keptAddress("image", WEB, APP));
      assert.equal(pictures.inMarkdown(`![x](${theirs})`), `![x](${theirs})`);
    });
  });
}

describe("between any two editors", () => {
  for (const [a, from] of EDITORS) {
    for (const [b, to] of EDITORS) {
      it(`${a} to ${b}: a copy and a drag keep the real address, and it's never loaded`, () => {
        for (const url of [...TRICKS, ...OWN]) {
          const held = from.keptAddress("image", url, APP) ?? url;
          // A drag brings what the first editor holds.
          const dragged = open(to);
          dragged.apply(dragged.state.tr.insert(0, pic(held)));
          // A copy brings the real address.
          const copied = open(to);
          copied.apply(copied.state.tr.insert(0, pic(unescape(from.inHtml(held)))));
          for (const e of [dragged, copied]) {
            assert.deepEqual(e.unsafe, [], JSON.stringify(url));
            assert.equal(to.real(e.urls()[0]), url);
            assert.equal(comesOut(to, e.urls()[0]), url);
          }
        }
      });
    }
  }
});

describe("the two forms used before there was a code", () => {
  for (const [name, pictures] of EDITORS.filter(([, e]) => e !== articlePictures)) {
    it(`${name}: a picture saved as one is hidden again, shows what it should, and is saved as its real address`, () => {
      for (const [whose, hide] of OLD) {
        for (const url of [WEB, "https://a.example/%E2%9C%93/%C3%A9.png?a=1&b=2#part", "//cdn.example/a_*b*~c~.png", "https://a.example/wiki/Tent_(shelter).jpg"]) {
          const e = open(pictures);
          e.apply(e.state.tr.insert(0, pic(hide(url))));
          assert.ok(loadsNothing(e.urls()[0]), whose);
          assert.equal(comesOut(pictures, e.urls()[0]), url);
          const saved = pictures.inMarkdown(`![x](${e.urls()[0]})`);
          assert.equal(decodeURIComponent(saved), `![x](${decodeURIComponent(url)})`, whose);
        }
        const own = "/api/carousels/file?name=a.png";
        assert.equal(pictures.keptAddress("image", hide(own), APP), own, "the app's own file goes back to its own address");
        assert.equal(pictures.file(hide(own), APP), own);
        assert.equal(pictures.file(hide(WEB), APP), pictures.file(WEB, APP));
        assert.ok(loadsNothing(pictures.keptAddress("image", hide("http://localhost:7999/api/carousels/file?name=a.png"), APP)!));
      }
    });

    it(`${name}: one hidden by both editors in turn comes back too, and one anywhere else in the text`, () => {
      for (const [, first] of OLD) {
        for (const [, then] of OLD) assert.equal(pictures.real(then(first(WEB))), WEB);
        assert.equal(pictures.inMarkdown(`Words ${first("https://a.example/t.png")} more`), "Words https://a.example/t.png more");
        assert.equal(pictures.inHtml(`<a href="${first(WEB)}">x</a>`), `<a href="${WEB.replace(/&/g, "&amp;")}">x</a>`);
      }
    });

    it(`${name}: one that can't be read is left alone`, () => {
      for (const text of [`${BLANK}%E0%A4`, `${GIF}%E0%A4`, `${GIF}`, BLANK]) {
        assert.equal(pictures.inMarkdown(`Words ${text} more`), `Words ${text} more`);
        assert.equal(comesOut(pictures, pictures.keptAddress("image", text, APP) ?? text), text);
      }
    });

    it(`${name}: whatever is inside one, it's only ever one address, never more of the text`, () => {
      const hostile = ["a) ![x](https://evil.example/b", "a> ![x](https://evil.example/b)", "x\n\n![y](https://evil.example/c)\n\n", "![y](https://evil.example/d)", "[y](javascript:alert(1))", '"><img src=https://evil.example/e>', "a\\) ![x](b", "((", "))", "a b"];
      for (const [whose, hide] of OLD) {
        for (const inside of hostile) {
          const target = pictures.inMarkdown(`![x](${hide(inside)})`);
          assert.match(target, /^!\[x\]\([^\s<>]*\)$/, `${whose} ${inside}`);
          assert.equal((target.match(/\(/g) ?? []).length, (target.match(/\)/g) ?? []).length, target);
          // As a picture in the document, which is how one really arrives.
          const held = pictures.keptAddress("image", hide(inside), APP)!;
          assert.match(pictures.inMarkdown(`![x](${held})`), /^!\[x\]\([^\s<>]*\)$/, `${whose} ${inside}`);
          assert.doesNotMatch(pictures.inMarkdown(`Words ${hide(inside)} more`), /[[\]()<>\n]/, `${whose} ${inside}`);
          assert.equal((pictures.inHtml(`<img src="${hide(inside)}">`).match(/[<>]/g) ?? []).length, 2);
          assert.equal((pictures.inHtml(`<img src="${hide(inside)}">`).match(/"/g) ?? []).length, 2);
        }
      }
    });
  }

  it("Internal Links never read them: an article comes out with exactly what it came in with", () => {
    for (const [, hide] of OLD) {
      for (const text of [`![x](${hide(WEB)})`, `Words ${hide(WEB)} more`]) assert.equal(articlePictures.inMarkdown(text), text);
      assert.equal(comesOut(articlePictures, articlePictures.keptAddress("image", hide(WEB), APP)!), hide(WEB));
    }
  });
});

describe("the open button", () => {
  for (const [name, pictures] of EDITORS) {
    it(`${name}: opens the app's own file or a public website's real address, and nothing else`, () => {
      assert.equal(pictures.opens(pictures.keptAddress("image", WEB, APP)!, APP), WEB);
      assert.equal(pictures.opens("//cdn.example/a.png", APP), "https://cdn.example/a.png");
      assert.equal(pictures.opens("https://medium.example/@me/a.png", APP), "https://medium.example/@me/a.png");
      assert.equal(pictures.opens(OWN[0], APP), OWN[0]);
      assert.equal(pictures.opens("data:image/png;base64,iVBORw0KGgo=", APP), null);
      for (const url of [...TRICKS, "http://192.168.1.1/reboot", "http://10.0.0.2/a.png", "http://router.local/a", "http://[::1]/a.png", "http://127.0.0.1:8800/x", "http://localhost:7999/api/cron", `${APP}/api/cron`, "http://printer/a.png"]) {
        const held = pictures.keptAddress("image", url, APP) ?? url;
        for (const address of [url, held]) {
          const to = pictures.opens(address, APP);
          if (to === null || savedPicture(to, APP) === to) continue;
          const at = new URL(to);
          assert.match(at.protocol, /^https?:$/, JSON.stringify(url));
          assert.ok(at.hostname.endsWith(".example"), `${JSON.stringify(url)} would open ${to}`);
          assert.ok(!at.username && !at.password, JSON.stringify(url));
        }
      }
    });
  }
});

describe("every editor in the app uses all of it", () => {
  const root = new URL("../../../../", import.meta.url);
  const read = (file: string) => readFileSync(new URL(file, root), "utf8");
  const EDITOR_FILES = ["components/flow/FlowEditor.tsx", "components/internal-links/AutoLinker.tsx", "components/minichat/NoteBody.tsx", "components/planner/NoteEditor.tsx"];

  it("and there are no others", () => {
    const found: string[] = [];
    const look = (folder: string) => {
      for (const entry of readdirSync(new URL(folder, root), { withFileTypes: true })) {
        if (entry.isDirectory() && !/^(?:node_modules|__tests__|\.next)/.test(entry.name)) look(`${folder}${entry.name}/`);
        else if (/\.tsx?$/.test(entry.name) && /useCreateBlockNote\(|BlockNoteEditor\.create\(/.test(read(folder + entry.name))) found.push(folder + entry.name);
      }
    };
    look("components/");
    look("app/");
    look("lib/");
    assert.deepEqual(found.sort(), EDITOR_FILES);
  });

  for (const file of EDITOR_FILES) {
    it(file, () => {
      const src = read(file);
      assert.match(src, /useCreateBlockNote\(\{[^}]*\bextensions\b/, "the extension");
      assert.match(src, /const resolveFileUrl = async \([^)]*\)[^=]*=> (?:editorFile\(|\w+Pictures\.file\()/, "the stand-in");
      for (const call of src.matchAll(/(\w+)\((?:await )?editor\.blocksToMarkdownLossy\(([^)]*)\)/g)) {
        assert.match(call[1], /^(?:showAddresses|realAddresses|realInMarkdown)$/, "saved with the real addresses");
        assert.equal(call[2], "hideAddresses(editor.document", "with every address hidden first");
      }
      assert.doesNotMatch(src, /\.blocksTo(?:HTML|FullHTML)\w*\(/);
    });
  }
});
