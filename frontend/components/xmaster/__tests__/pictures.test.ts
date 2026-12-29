// X Master's pictures. The page never loads one from another site. An account's photo, which X gave us,
// comes through the app. A picture on a post can be made or chosen by an AI that has read the user's
// data, so only the app's own saved files are ever shown or downloaded. Everything has a stand-in.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browser, elements, HANDLE, open, restore } from "./harness";
import { mount } from "@/components/dashboard/__tests__/hookRunner";

const { PostPicture, postPicture, postPictureFile, XAvatar } = await import("../pictures");
const { XPostPreview, XText } = await import("../XPostPreview");
const { ChatPage } = await import("../ChatPage");
const { MediaPage } = await import("../MediaPage");
const { Notice } = await import("../ui");
const { Markdown } = await import("@/components/ui/Markdown");

afterEach(restore);

const PHOTO = "https://pbs.example/photo.jpg";
const SAVED = "/api/thumbs/file?name=generated%2Fa.png";
/** Addresses an AI, a page or saved data could hold. None may reach a site, or run one of the app's routes. */
const BAD = [
  PHOTO, "//pbs.example/x.png", "http://pbs.example/x.png?d=secret", "/api/picture?u=https%3A%2F%2Fpbs.example%2Fsecret", "/api/cron",
  "/./api/cron", "/%2e%2e/api/cron", "/api/thumbs/file/../../cron", "/api/x/preview?topic=a", "/\\pbs.example/x.png", "javascript:alert(1)", "", null, undefined,
];
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

describe("a post's own picture", () => {
  it("is shown and downloaded only when it's one of the app's saved files", () => {
    browser();
    assert.equal(postPicture(SAVED), SAVED);
    assert.equal(postPictureFile(SAVED), SAVED);
    assert.equal(postPicture(`http://localhost:7171${SAVED}`), SAVED, "an old upload, saved with the app's full address");
    for (const url of BAD) {
      assert.equal(postPicture(url), null, String(url));
      assert.equal(postPictureFile(url), null, String(url));
    }
  });

  it("has a stand-in, and never puts a bad address on the page", () => {
    browser();
    assert.match(draw(createElement(PostPicture, { url: SAVED, alt: "A" })), /<img src="\/api\/thumbs\/file\?name=generated%2Fa\.png"/);
    for (const url of BAD) {
      const html = draw(createElement(XPostPreview, { author: { name: "A", handle: "a" }, text: "Hi", images: [{ url: String(url ?? "") }] }));
      assert.match(html, /Picture not available/, String(url));
      assert.doesNotMatch(html, /pbs\.example|\/api\/cron|\/api\/picture|\/api\/x\/|javascript:/, String(url));
    }
  });

  it("shows the stand-in when the file can't be loaded, and tries again for a new one", async () => {
    browser();
    const h = mount((props: { url: string }) => PostPicture({ ...props, alt: "A" }), { url: SAVED });
    const img = () => elements(h.result).find((el) => el.type === "img");
    (img()!.props!.onError as () => void)();
    await h.settle();
    assert.equal(img(), undefined);
    h.rerender({ url: "/api/thumbs/file?name=b.png" });
    assert.ok(img());
    h.unmount();
  });

  it("is never cropped alone, and two to four are cropped into one grid, as on X", () => {
    browser();
    const post = (n: number) => draw(createElement(XPostPreview, { author: { name: "A", handle: "a" }, text: "Hi", images: Array.from({ length: n }, () => ({ url: SAVED })) }));
    assert.match(post(1), /max-height:510px/);
    assert.doesNotMatch(post(1), /object-cover[^"]*"[^>]*max-height/);
    assert.equal((post(5).match(/<img src="\/api\/thumbs/g) ?? []).length, 4);
    assert.match(post(3), /aspect-video/);
  });
});

describe("an account's photo", () => {
  it("comes through the app, never straight from its site", () => {
    browser();
    const html = draw(createElement(XAvatar, { src: PHOTO, name: "Example Outdoors" }));
    assert.match(html, /<img src="\/api\/picture\?u=https%3A%2F%2Fpbs\.example%2Fphoto\.jpg&amp;k=[0-9a-f]{32}"/);
    assert.doesNotMatch(html, /src="https?:/);
  });
  it("shows the account's letters when it can't be loaded, and the X logo when there isn't one", async () => {
    browser();
    const h = mount((props: { src: string | null }) => XAvatar({ ...props, name: "Example Outdoors" }), { src: PHOTO as string | null });
    (elements(h.result).find((el) => el.type === "img")!.props!.onError as () => void)();
    await h.settle();
    assert.equal(elements(h.result).some((el) => el.type === "img"), false);
    h.unmount();
    assert.match(draw(createElement(XAvatar, { src: "/api/cron", name: "Example Outdoors" })), />EO</, "an address that isn't a picture");
    assert.match(draw(createElement(XAvatar, { src: null, name: "Example Outdoors" })), /<svg/);
  });
});

describe("the words of a post", () => {
  it("never make the app contact a site they name", () => {
    browser();
    const text = "Read https://secret.attacker.example/a?b=c and ask @example_peakgear";
    for (const html of [draw(createElement(XText, null, text)), draw(createElement(XPostPreview, { author: { name: "A", handle: "a" }, text })), draw(createElement(Notice, null, `Written from ${text}`))]) {
      assert.match(html, /data-site-icon="saved"/);
      assert.doesNotMatch(html, /data-site-icon="any"/);
      assert.doesNotMatch(html, /href="https?:/, "and a link in a post isn't one to click");
    }
    assert.ok(draw(createElement(XText, null, "https://www.example.com/a/very/long/address/indeed")).includes("</span>example.com/a/very/long/addres…<"), "cut at 30 characters, as on X");
  });
});

describe("the pages", () => {
  it("Media lists only pictures the app can really show", async () => {
    const asset = (id: string, sourceUrl: string | null, kind = "image") => ({ id, seq: 1, kind, label: id, sourceUrl, status: "ready", createdAt: "2026-11-30T10:00:00Z" });
    const p = await open(MediaPage, { handle: HANDLE }, {
      answers: { "GET /api/x/assets": () => ({ assets: [asset("good", SAVED), asset("pdf", SAVED, "pdf"), ...BAD.map((url, i) => asset(`bad${i}`, url ?? null))] }) },
    });
    const pictures = elements(p.result()).filter((el) => el.type === PostPicture);
    assert.ok(pictures.length > 0);
    for (const el of pictures) assert.equal(el.props!.url, SAVED);
    p.close();
  });

  it("the chat shows a picture it made at a readable size, and never loads one from another site", async () => {
    const says = (content: string) => ({ role: "assistant", content });
    const messages = [says(`![generated image](${SAVED})`), says(`![generated image](${PHOTO})`), says(`![chart](${PHOTO}) and words`)];
    const p = await open(ChatPage, { handle: HANDLE }, {
      answers: { "GET /api/x/chats": () => ({ chats: [{ id: "c1", seq: 1, title: "A chat", messages, indexedAt: null, updatedAt: "2026-11-30T10:00:00Z" }] }) },
    });
    await p.press(/^#1 A chat/);
    const shown = elements(p.result()).filter((el) => el.type === PostPicture || el.type === Markdown);
    assert.deepEqual(shown.map((el) => (el.type === PostPicture ? el.props!.url : el.props!.images)), [SAVED, PHOTO, "local"]);
    const html = shown.map((el) => draw(createElement(el.type as never, el.props as never)));
    assert.match(html[0], /<img[^>]+src="\/api\/thumbs\/file/);
    for (const other of html.slice(1)) assert.doesNotMatch(other, /<img/);
    p.close();
  });

  it("draw pictures in one place only, so a new one can't skip these rules", () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files = [...readdirSync(dir), ...readdirSync(path.join(dir, "composer")).map((f) => `composer/${f}`)].filter((f) => /\.tsx$/.test(f));
    assert.ok(files.length > 15);
    for (const file of files) {
      const src = readFileSync(path.join(dir, file), "utf8");
      if (file !== "pictures.tsx") assert.doesNotMatch(src, /<img\b|background-?[iI]mage|next\/image/, file);
      assert.doesNotMatch(src, /<iframe|<object|<embed|dangerouslySetInnerHTML|s2\/favicons/, file);
      // A download goes to an address worked out by postPictureFile, never one held in the data.
      for (const [, href] of src.matchAll(/<a\s+href=\{([^}]+)\}\s+download/g)) assert.match(href, /^(?:file|download)$/, `${file}: ${href}`);
    }
  });
});
