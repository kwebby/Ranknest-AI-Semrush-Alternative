// Which pictures AI Flow may load (components/flow/pictures). A document can be written by an AI that read
// the user's data, so no address in one may make the page, or this app, contact another website.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { PICTURE_NOT_SHOWN, flowPicture, hideAddresses, picturesAsLinks, realAddresses } = await import("../pictures");
const HERE = "http://localhost:7171";
const shown = (src: string | null | undefined) => flowPicture(src, HERE);

describe("pictures in AI Flow", () => {
  it("shows the app's own saved files, with or without the app's full address", () => {
    const file = "/api/carousels/file?name=trail.png";
    assert.equal(shown(file), file);
    assert.equal(shown(HERE + file), file);
    assert.equal(shown("/api/thumbs/file?name=post.jpg"), "/api/thumbs/file?name=post.jpg");
    assert.equal(shown("/api/carousels/img?f=a.webp"), "/api/carousels/img?f=a.webp");
  });
  it("shows a picture held in its own address", () => {
    const dot = "data:image/png;base64,iVBORw0KGgo=";
    assert.equal(shown(dot), dot);
    assert.ok(shown(PICTURE_NOT_SHOWN));
  });
  it("never loads a picture from the web", () => {
    for (const src of ["https://attacker.example/x.png?d=secret", "http://attacker.example/x.png", "//attacker.example/x.png", "/\\attacker.example/x.png", "http://localhost:9999/api/carousels/file?name=a"]) {
      assert.equal(shown(src), null, src);
    }
  });
  it("never asks the app to contact a website, however the address is written", () => {
    for (const src of [
      "/api/picture?u=https%3A%2F%2Fattacker.example%2Fsecret",
      `${HERE}/api/picture?u=https://attacker.example/secret`,
      "/api/site-icon?d=secret.attacker.example",
      "/api/thumbs/../picture?u=https://attacker.example/secret",
      "/api/carousels/%2e%2e/picture?u=https://attacker.example/secret",
      "api/picture?u=https://attacker.example/secret",
    ]) {
      assert.equal(shown(src), null, src);
    }
  });
  it("refuses other pages, other kinds of address, and nothing at all", () => {
    for (const src of ["/api/flow?id=1", "/dashboard", "javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/hosts", "", null, undefined]) {
      assert.equal(shown(src), null, String(src));
    }
  });
});

describe("pictures in an AI's answer", () => {
  it("become links, unless they're the app's own files", () => {
    assert.equal(picturesAsLinks("a ![chart](https://attacker.example/x.png) b", HERE), "a [chart](https://attacker.example/x.png) b");
    assert.equal(picturesAsLinks("![](https://attacker.example/x.png)", HERE), "[Picture](https://attacker.example/x.png)");
    const mine = "![mine](/api/carousels/file?name=a.png)";
    assert.equal(picturesAsLinks(mine, HERE), mine);
  });
  it("however the browser would tidy the address", () => {
    for (const src of ["/./api/picture?u=https://attacker.example/s", "/api/carousels/file/../../picture?u=https://attacker.example/s", "/x/../api/site-icon?d=s.attacker.example"]) {
      assert.equal(picturesAsLinks(`![x](${src})`, HERE), `[x](${src})`);
    }
  });
});

describe("pictures inside a document", () => {
  const image = (url: string, children: unknown[] = []) => ({ type: "image", props: { url, caption: "c" }, children });
  const urlOf = (b: unknown) => (b as { props: { url: string } }).props.url;
  const bad = [
    "https://attacker.example/x.png?d=a&e=b#f",
    "/api/picture?u=https%3A%2F%2Fattacker.example%2Fsecret",
    "https://attacker.example/a (1)_b*c~d.png",
    "//attacker.example/é.png",
  ];

  it("gives the editor nothing it could load", () => {
    for (const url of bad) {
      const kept = urlOf(hideAddresses([image(url)], HERE)[0]);
      assert.match(kept, /^data:,web-picture-[A-Za-z0-9%]+$/, url);
    }
  });
  it("keeps the app's own files, and everything else about the block", () => {
    const mine = image("/api/carousels/file?name=trail.png");
    assert.equal(hideAddresses([mine], HERE)[0], mine);
    assert.equal((hideAddresses([image(bad[0])], HERE)[0].props as { caption: string }).caption, "c");
    // A link isn't loaded, so it stays as it is.
    const file = { type: "file", props: { url: bad[0] }, children: [] };
    assert.equal(hideAddresses([file], HERE)[0], file);
  });
  it("reaches pictures inside other blocks, sounds and videos", () => {
    const [list] = hideAddresses([{ type: "bulletListItem", props: {}, children: [image(bad[0]), { type: "video", props: { url: bad[1] } }] }], HERE);
    for (const child of list.children) assert.ok(urlOf(child).startsWith("data:,web-picture-"));
  });
  it("puts each address back when the text leaves the editor, and is safe to repeat", () => {
    for (const url of bad) {
      const once = hideAddresses([image(url)], HERE);
      assert.deepEqual(hideAddresses(once, HERE), once);
      const back = realAddresses(`![c](${urlOf(once[0])})`);
      const address = /^!\[c\]\(([^()\s]+)\)$/.exec(back)?.[1];
      assert.ok(address, back);
      assert.equal(decodeURIComponent(address), decodeURIComponent(url));
    }
  });
  it("puts back every one, and leaves ordinary text and anything broken alone", () => {
    const two = hideAddresses([image(bad[0]), image(bad[1])], HERE).map(urlOf).join(" and ");
    assert.equal(realAddresses(two), `${bad[0]} and ${bad[1]}`);
    for (const text of ["# Title\n\nWords, data: and all.", "data:,web-picture-%E0%A4"]) assert.equal(realAddresses(text), text);
  });
});
