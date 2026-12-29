// Pictures in AI Auto-Link's article (components/internal-links/pictures). An article can be anyone's
// text, so no address in one may make the page, or this app, contact anything. It must still come out
// with exactly the addresses it came in with.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { history, redo, undo } from "prosemirror-history";
import { Fragment, Schema, Slice, type Node } from "prosemirror-model";
import { EditorState, type Plugin, type Transaction } from "prosemirror-state";
import { STAND_IN } from "@/components/planner/pictures";
import {
  articlePicture,
  editorFile,
  hideAddresses,
  hideInDocument,
  keptAddress,
  keptAddressesPlugin,
  realInHtml,
  realInMarkdown,
  restoreCopied,
  type Copied,
  type DocumentChange,
} from "../pictures";

const APP = "http://localhost:7171";
/** The tricks from lib/pictures/__tests__/pictures.test.ts: none is one of the app's own pictures. */
const TRICKS = [
  "/./api/picture?u=https%3A%2F%2Fstealer.example", "/x/../api/picture?u=x", "/%2e/api/picture?u=x", "/%2E%2e/api/cron", "/./api/cron", "/.%2e/api/cron", "/api/../api/cron",
  "/api/carousels/file/../../picture?u=x", "/api/library/file/../../picture?u=x", "/api/library/file/..%2f..%2fcron", "/api/library/file%2f..%2f..%2fcron", "/api/library/file/", "/api/library/file/x", "/api/library/files?name=a.png",
  "/api/picture?u=x", "/api/site-icon?d=stealer.example", "/API/cron", "/api%2Fcron", "/%61pi/cron", "/%61pi/cron/x.png", "//api/cron", "/x//../api/cron", "/api", "/api/", "/api/cron.png", "/api/x.png", "/API/x.png?y", "/x/%2e%2e/api/y.png",
  "/a/..;/api/cron", "/dashboard", "/seo/backlinks?target=x", "/brand/logo.png/../../api/cron", "/brand/%2flogo.png", "/brand/logo%00.png", "logo.png", "./logo.png", "?u=x", "#x",
  "/\\evil.example/a.png", "/\t/evil.example/a.png", "/\n/evil.example/a.png", "\\\\evil.example\\a.png", "/a\u0000.png", "//evil.example/a.png", "///evil.example/a.png", "https://evil.example/brand/logo.png", "http://localhost.evil.example/brand/logo.png",
  // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
  "http://127.0.0.1.evil.example/a.png", ["http://localhost:7171", "evil.example/a.png"].join("@"), ["http://user:pw", "localhost:7171/brand/logo.png"].join("@"), "http://localhost:7171/api/cron", "http://127.0.0.1:7999/./api/cron", "http://localhost:99999/a.png", "ftp://localhost/a.png", "file:///etc/a.png", "javascript:alert(1)//a.png", "data:text/html,a.png",
];
/** More that could get past a check, or out of the place they're written back to. */
const HOSTILE = [
  ...TRICKS,
  " https://evil.example/a.png", " /brand/logo.png", "/brand/logo.png ", "HTTPS://EVIL.example/A.png", "http:/evil.example/a.png", "https:evil.example/a.png",
  "https://evil.example/a) ![x](https://evil.example/b", "https://evil.example/(a", "https://evil.example/a b.png", "https://evil.example/a\\b.png", "https://evil.example/<b>.png",
  'https://evil.example/"onerror="alert(1)', "https://evil.example/?a=1&b=2&amp;c=3", "https://evil.example/\ud800x.png", "https://evil.example/ünï.png", "data:image/svg+xml,<svg/>", "data:,x",
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==#web:https%3A%2F%2Fevil.example", "data:,web-picture-https%3A%2F%2Fevil.example",
];
const image = (url: string, more: object = {}) => ({ type: "image", props: { url, name: "A picture" }, ...more });
const urlOf = (block: { props: { url: string } }) => block.props.url;

describe("what the editor may load", () => {
  it("is never a hostile address: it shows a stand-in, and the document holds one that loads nothing", () => {
    for (const address of HOSTILE) {
      assert.equal(articlePicture(address, APP) === null || address !== address.trim(), true, JSON.stringify(address));
      for (const type of ["image", "video", "audio"]) {
        const kept = keptAddress(type, address, APP);
        assert.ok(kept, JSON.stringify(address));
        // What the browser would load: the empty picture. The "#" part is never sent anywhere.
        assert.equal(new URL(kept).protocol, "data:");
        assert.match(kept, /^data:image\/gif;base64,[A-Za-z0-9+/=]+#kept-[0-9a-f]{16}-[0-9a-f]+$/);
        assert.equal(editorFile(kept, APP), STAND_IN);
      }
    }
    for (const address of TRICKS) assert.equal(editorFile(address, APP), STAND_IN, JSON.stringify(address));
  });

  it("is the app's own saved files and a picture held in its address, which stay as they are", () => {
    for (const address of ["/api/library/file?name=a%20b.png", "/api/carousels/img?name=1.png", "/brand/logo.png", `${APP}/api/thumbs/file?name=a.png`, "data:image/png;base64,iVBORw0KGgo="]) {
      assert.equal(keptAddress("image", address, APP), null, address);
      assert.equal(editorFile(address, APP), address.replace(APP, ""), address);
    }
  });

  it("shows an upload saved on another port from its path, but never holds that port's address", () => {
    const old = "http://localhost:7999/api/library/file?name=a.png";
    assert.equal(editorFile(old, APP), "/api/library/file?name=a.png");
    const kept = keptAddress("image", old, APP);
    assert.ok(kept?.startsWith("data:image/gif"));
    assert.equal(realInMarkdown(`![](${kept})`), `![](${old})`);
  });

  it("leaves everything that isn't a picture, sound or video alone", () => {
    assert.equal(keptAddress("file", "https://example.com/a.pdf", APP), null);
    assert.equal(keptAddress("image", "", APP), null);
    assert.equal(keptAddress("image", undefined, APP), null);
  });
});

describe("hiding addresses before blocks go in", () => {
  it("reaches pictures inside other blocks, changes nothing else, and doesn't hide one twice", () => {
    const blocks = [
      { type: "paragraph", content: "https://evil.example/a.png", children: [image("https://evil.example/a.png", { children: [{ type: "video", props: { url: "https://evil.example/v.mp4" } }] })] },
      image("/brand/logo.png"),
    ];
    const before = JSON.stringify(blocks);
    const once = hideAddresses(blocks, APP);
    assert.equal(JSON.stringify(blocks), before, "the blocks given to it don't change");
    const all = JSON.stringify(once);
    assert.doesNotMatch(all.replace(/"content":"[^"]*"/, ""), /evil\.example/);
    assert.match(all, /"content":"https:\/\/evil\.example\/a\.png"/);
    assert.match(all, /"url":"\/brand\/logo\.png"/);
    assert.equal(JSON.stringify(hideAddresses(once, APP)), all);
  });
});

describe("hiding addresses already in the document", () => {
  /** A stand-in for a ProseMirror transaction. */
  const change = (nodes: { type: string; url?: string }[]) => {
    const meta: Record<string, unknown> = {};
    const set: [number, string, unknown][] = [];
    const tr: DocumentChange = {
      doc: { descendants: (visit) => nodes.forEach((n, i) => void visit({ type: { name: n.type }, attrs: { url: n.url } }, i * 10)) },
      setNodeAttribute: (pos, name, value) => set.push([pos, name, value]),
      setMeta: (name, value) => (meta[name] = value),
    };
    return { tr, set, meta };
  };

  it("keeps each one where it is, without adding a step to undo", () => {
    const { tr, set, meta } = change([{ type: "paragraph" }, { type: "image", url: "https://evil.example/a.png" }, { type: "audio", url: "/api/cron" }, { type: "image", url: "/brand/logo.png" }]);
    hideInDocument(tr, APP);
    assert.deepEqual(set.map(([pos, name]) => [pos, name]), [[10, "url"], [20, "url"]]);
    assert.deepEqual(set.map(([, , url]) => realInMarkdown(`![](${String(url)})`)), ["![](https://evil.example/a.png)", "![](/api/cron)"]);
    assert.deepEqual(meta, { addToHistory: false });
  });

  it("changes nothing when there's nothing to hide, so it can run after every change", () => {
    const kept = keptAddress("image", "https://evil.example/a.png", APP) ?? "";
    const { tr, set, meta } = change([{ type: "image", url: kept }, { type: "image", url: "/brand/logo.png" }, { type: "image", url: "" }]);
    hideInDocument(tr, APP);
    assert.deepEqual([set, meta], [[], {}]);
  });
});

describe("every way an address can get into the open document", () => {
  // BlockNote's document is a ProseMirror one, so this is the real thing where it matters, with undo.
  const media = { group: "block", attrs: { url: { default: "" } } };
  const schema = new Schema({
    nodes: { doc: { content: "block+" }, paragraph: { group: "block", content: "inline*" }, quote: { group: "block", content: "block+" }, image: media, video: media, audio: media, file: media, text: { group: "inline" } },
  });
  const p = (text = "words") => schema.node("paragraph", null, [schema.text(text)]);
  const pic = (url: string, type = "image") => schema.node(type, { url });
  const addresses = (state: EditorState) => {
    const out: string[] = [];
    state.doc.descendants((node) => void (["image", "video", "audio"].includes(node.type.name) && out.push(String(node.attrs.url))));
    return out;
  };

  /** Remembers every state the page, the clipboard or a listener could see. */
  function open(nodes: Node[] = [p()], plugins: Plugin[] = [keptAddressesPlugin(APP)]) {
    const e = {
      state: EditorState.create({ doc: schema.node("doc", null, nodes), plugins: [history(), ...plugins] }),
      seen: [] as string[],
      apply: (tr: Transaction) => {
        e.state = e.state.apply(tr);
        e.seen.push(...addresses(e.state));
      },
      now: () => addresses(e.state),
    };
    return e;
  }
  const safe = (url: string) => url === "" || keptAddress("image", url, APP) === null;

  const ways: [string, (e: ReturnType<typeof open>, url: string) => void][] = [
    ["importing an article", (e, url) => e.apply(e.state.tr.replaceWith(0, e.state.doc.content.size, [p(), pic(url)]))],
    ["pasting or dropping", (e, url) => e.apply(e.state.tr.replace(0, 0, new Slice(Fragment.from([pic(url), p("end")]), 0, 0)))],
    ["pasting inside other blocks", (e, url) => e.apply(e.state.tr.insert(0, schema.node("quote", null, [p(), schema.node("quote", null, [pic(url)])])))],
    ["typing an address into a picture", (e, url) => {
      e.apply(e.state.tr.insert(0, pic("")));
      e.apply(e.state.tr.setNodeAttribute(0, "url", url));
    }],
    ["swapping one picture for another", (e, url) => {
      e.apply(e.state.tr.insert(0, pic("/brand/logo.png")));
      e.apply(e.state.tr.setNodeMarkup(0, undefined, { url }));
    }],
  ];
  for (const [name, put] of ways) {
    it(`${name}: hidden in the same update, and it comes out unchanged`, () => {
      for (const address of HOSTILE) {
        const e = open();
        put(e, address);
        assert.ok(e.seen.length && e.seen.every(safe), `${name}: ${JSON.stringify(address)} was seen`);
        assert.equal(e.now().length, 1);
        assert.equal(realInHtml(e.now()[0]).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&"), address);
      }
    });
  }

  it("would be seen without the plugin, so these tests can fail", () => {
    for (const [name, put] of ways) {
      const e = open([p()], []);
      put(e, "https://evil.example/a.png?private=words");
      assert.ok(e.seen.some((url) => !safe(url)), name);
    }
  });

  it("undo and redo never bring one back, and one undo takes away what was added", () => {
    for (const address of HOSTILE) {
      const pasted = open();
      pasted.apply(pasted.state.tr.insert(0, pic(address)));
      const hidden = pasted.now();
      undo(pasted.state, pasted.apply);
      assert.deepEqual(pasted.now(), []);
      redo(pasted.state, pasted.apply);
      assert.deepEqual(pasted.now(), hidden);

      const typed = open([pic("")]);
      typed.apply(typed.state.tr.setNodeAttribute(0, "url", address));
      undo(typed.state, typed.apply);
      assert.deepEqual(typed.now(), [""]);
      redo(typed.state, typed.apply);
      assert.deepEqual(typed.now(), hidden);

      // Deleted, then brought back.
      const cut = open([p(), pic("")]);
      cut.apply(cut.state.tr.setNodeAttribute(cut.state.doc.child(0).nodeSize, "url", address));
      cut.apply(cut.state.tr.delete(cut.state.doc.child(0).nodeSize, cut.state.doc.content.size));
      undo(cut.state, cut.apply);
      for (const e of [pasted, typed, cut]) assert.ok(e.seen.every(safe), JSON.stringify(address));
    }
  });

  it("hides sound and video too, and leaves the app's own pictures, file links and words alone", () => {
    const web = "https://evil.example/a";
    const e = open();
    e.apply(e.state.tr.insert(0, [pic(web, "video"), pic(web, "audio"), pic("/brand/logo.png"), pic(web, "file"), p(`![a](${web})`)]));
    assert.ok(e.seen.every(safe));
    assert.equal(e.now()[2], "/brand/logo.png");
    assert.equal(e.state.doc.child(3).attrs.url, web, "a file block is only a link: it loads nothing");
    assert.equal(e.state.doc.child(4).textContent, `![a](${web})`);
  });

  it("the editor is made with the plugin, and the page still puts the real addresses back", () => {
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(read("../useKeptAddresses.ts"), /prosemirrorPlugins: \[keptAddressesPlugin\(\)\]/);
    const page = read("../AutoLinker.tsx");
    assert.match(page, /useCreateBlockNote\(\{ resolveFileUrl, extensions: \[keptAddresses\] \}\)/);
    assert.match(page, /useKeptAddresses\(editor\)/);
    assert.match(page, /realInMarkdown\(await editor\.blocksToMarkdownLossy\(hideAddresses\(editor\.document\)\)\)/);
    assert.equal((page.match(/tryParseMarkdownToBlocks\(/g) ?? []).length, (page.match(/hideAddresses\(await editor\.tryParseMarkdownToBlocks\(/g) ?? []).length);
  });
});

describe("what leaves the editor", () => {
  const kept = (address: string) => urlOf(hideAddresses([image(address)], APP)[0]);

  it("has every ordinary address exactly as it was", () => {
    for (const address of [
      "https://example.com/a.png", "https://example.com/a.png?w=1200&h=630&fit=crop#top", "https://example.com/wiki/Tent_(shelter).jpg", "https://example.com/a%20b_c*d~e.png",
      "//cdn.example.com/a.png", "https://example.com/ünï.png", "../images/a.png", "HTTPS://Example.com/A.PNG",
    ]) {
      assert.equal(realInMarkdown(`Before ![A picture](${kept(address)}) after`), `Before ![A picture](${address}) after`);
      assert.equal(realInHtml(`<img src="${kept(address)}" alt="x">`), `<img src="${address.replace(/&/g, "&amp;")}" alt="x">`);
    }
  });

  it("decodes to exactly what went in, whatever it was", () => {
    const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    for (const address of HOSTILE) assert.equal(unescape(/src="([^"]*)"/.exec(realInHtml(`<img src="${kept(address)}">`))?.[1] ?? "?"), address, JSON.stringify(address));
  });

  it("never lets an address become more of the article", () => {
    for (const address of HOSTILE) {
      const md = realInMarkdown(`![x](${kept(address)})`);
      // One picture, with nothing after it: a plain target, or one in <…>.
      assert.match(md, /^!\[x\]\((?:<[^<>\n]*>|[^\s<>]*)\)$/, JSON.stringify(address));
      const target = md.slice(5, -1);
      if (!target.startsWith("<")) {
        let open = 0;
        for (const c of target) {
          if (c === "(") open += 1;
          if (c === ")") open -= 1;
          assert.ok(open >= 0, JSON.stringify(address));
        }
        assert.equal(open, 0, JSON.stringify(address));
      }
      // A picture with a caption is written as HTML: its quote can't be closed early.
      assert.match(realInMarkdown(`<figure><img src="${kept(address)}"></figure>`), /^<figure><img src="[^"<>]*"><\/figure>$/, JSON.stringify(address));
      assert.match(realInHtml(`<a href="${kept(address)}">${kept(address)}</a>`), /^<a href="[^"<>]*">[^<>]*<\/a>$/, JSON.stringify(address));
    }
  });

  it("only decodes marks made in this visit, so an article can't bring its own", () => {
    const token = /#kept-([0-9a-f]{16})-/.exec(kept("https://example.com/"))?.[1] ?? "";
    const fake = kept("https://evil.example/a.png").replace(token, "0".repeat(16));
    for (const text of [fake, `![](${fake})`, "data:image/gif;base64,R0lG#web:https%3A%2F%2Fevil.example"]) assert.equal(realInMarkdown(text), text);
    // As a picture's address it's hidden like any other, and comes out as it came in.
    assert.equal(realInMarkdown(`![](${kept(fake)})`), `![](${fake})`);
  });

  it("is quick on long text", () => {
    const start = Date.now();
    realInMarkdown("data:image/gif;base64,".repeat(50_000));
    realInMarkdown(`![](${kept(`https://example.com/${"(".repeat(50_000)}`)})`);
    realInMarkdown(`![](${kept("a".repeat(200_000))})`);
    assert.ok(Date.now() - start < 1_500, `${Date.now() - start} ms`);
  });
});

describe("copying and dragging", () => {
  const address = "https://example.com/a.png?x=1&y=2";
  const url = keptAddress("image", address, APP) ?? "";
  const copied = () => {
    const data = new Map([
      ["blocknote/html", `<div data-url="${url}"></div>`],
      ["text/html", `<img src="${url}">`],
      ["text/plain", `![](${url})`],
    ]);
    const transfer: Copied = { types: [...data.keys()], getData: (t) => data.get(t) ?? "", setData: (t, text) => void data.set(t, text) };
    return { data, transfer };
  };

  it("a copy has the real addresses in all three kinds of text", () => {
    const { data, transfer } = copied();
    restoreCopied(transfer, false);
    assert.deepEqual([...data.values()], [
      '<div data-url="https://example.com/a.png?x=1&amp;y=2"></div>',
      '<img src="https://example.com/a.png?x=1&amp;y=2">',
      `![](${address})`,
    ]);
  });

  it("a drag keeps them out of the blocks BlockNote reads back on the page", () => {
    const { data, transfer } = copied();
    restoreCopied(transfer, true);
    assert.equal(data.get("blocknote/html"), `<div data-url="${url}"></div>`);
    assert.equal(data.get("text/plain"), `![](${address})`);
  });

  it("leaves anything else that's copied on the page alone", () => {
    const set: string[] = [];
    restoreCopied({ types: ["text/plain"], getData: () => "Some text", setData: (t) => void set.push(t) }, false);
    assert.deepEqual(set, []);
  });
});
