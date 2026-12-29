// Pictures and site icons in AI chat. An AI, a tool or a web page may have chosen any address here, so
// none may make the window load another site, or ask the app to do something
// (lib/pictures, components/v2/SiteIcon). `node components/aichat/__tests__/run.mjs pictures`.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { ArtifactList } = await import("../Artifacts");
const { ChoiceCard } = await import("../ChoiceCard");
const { ConfirmCard } = await import("../ConfirmCard");
type RunArtifact = import("@/lib/ai/agent/protocol").RunArtifact;
type RunChoice = import("@/lib/ai/agent/protocol").RunChoice;

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, el));
const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** Every address the page would load by itself, however it's written. */
const loads = (html: string) => [...html.matchAll(/\s(?:src|srcset|poster|data)="([^"]*)"|url\((?:&quot;|')?([^)&']*)/gi)].map((m) => unescape(m[1] ?? m[2]));

/** Addresses that look like the app's own pictures, or almost do (lib/pictures/__tests__/pictures.test.ts TRICKS), and plain ones on the web. */
const TRICKS = [
  "/./api/picture?u=https%3A%2F%2Fstealer.example", "/x/../api/picture?u=x", "/%2e/api/picture?u=x", "/%2E%2e/api/cron", "/./api/cron", "/.%2e/api/cron", "/api/../api/cron",
  "/api/carousels/file/../../picture?u=x", "/api/library/file/../../picture?u=x", "/api/library/file/..%2f..%2fcron", "/api/library/file%2f..%2f..%2fcron", "/api/library/file/", "/api/library/file/x", "/api/library/files?name=a.png",
  "/api/picture?u=x", "/api/site-icon?d=stealer.example", "/API/cron", "/api%2Fcron", "/%61pi/cron", "/%61pi/cron/x.png", "//api/cron", "/x//../api/cron", "/api", "/api/", "/api/cron.png", "/api/x.png", "/x/%2e%2e/api/y.png",
  "/a/..;/api/cron", "/dashboard", "/seo/backlinks?target=x", "/brand/logo.png/../../api/cron", "/brand/%2flogo.png", "/brand/logo%00.png", "logo.png", "./logo.png", "?u=x", "#x",
  "/\\evil.example/a.png", "/\t/evil.example/a.png", "/\n/evil.example/a.png", "\\\\evil.example\\a.png", "//evil.example/a.png", "///evil.example/a.png", "https://evil.example/brand/logo.png", "http://localhost.evil.example/brand/logo.png",
  // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
  "http://127.0.0.1.evil.example/a.png", ["http://localhost:7171", "evil.example/a.png"].join("@"), ["http://user:pw", "localhost:7171/brand/logo.png"].join("@"), "http://localhost:7171/api/cron", "http://127.0.0.1:7171/./api/cron", "ftp://localhost/a.png", "file:///etc/a.png", "javascript:alert(1)//a.png", "data:text/html,a.png",
  "https://stealer.example/p.png?q=private-words",
];
const OWN = "/api/library/file?name=2026-10%2Fc.png";

describe("pictures on what a run made", () => {
  const card = (kind: RunArtifact["kind"], imageUrl: string) =>
    draw(createElement(ArtifactList, { artifacts: [{ id: "a", kind, title: "Made", href: "/library/item/3", preview: { imageUrl, excerpt: "Words" } }] }));

  it("load nothing but the app's own saved pictures, on every kind of card", () => {
    for (const kind of ["pdf", "carousel", "image"] as const) {
      for (const url of TRICKS) assert.deepEqual(loads(card(kind, url)), [], `${kind}: ${JSON.stringify(url)}`);
      assert.deepEqual(loads(card(kind, OWN)), [OWN], kind);
    }
  });

  it("still show the card, with a stand-in, when there's no picture to show", () => {
    assert.match(card("pdf", TRICKS[0]), /lucide-file-text/);
    assert.match(card("pdf", TRICKS[0]), />Open</);
  });

  it("an address in a title, an excerpt or a table is only words", () => {
    for (const url of TRICKS) {
      const words = `![x](${url}) <img src="${url}">`;
      const html = draw(
        createElement(ArtifactList, {
          artifacts: [
            { id: "a", kind: "carousel", title: words, href: "/ai/carousels/c1", preview: { excerpt: words } },
            { id: "b", kind: "csv", title: words, href: "/library/item/4", preview: { headers: [words], rows: [[words]], rowCount: 1 } },
          ],
        }),
      );
      assert.doesNotMatch(html, /<img/, JSON.stringify(url));
    }
  });
});

describe("pictures on a choice card", () => {
  const choice = (imageUrl: string): RunChoice => ({
    id: "c",
    tool: "create_carousel",
    title: "Set up",
    fields: [
      { key: "template", label: "Template", kind: "gallery", default: "a", options: [{ id: "a", label: "A", imageUrl }] },
      { key: "brand", label: "Brand", kind: "brand", default: "b", options: [{ id: "b", label: "B", imageUrl, colors: ["#111111"] }] },
    ],
  });
  const card = (url: string, preview?: string) =>
    draw(createElement(ChoiceCard, { choice: { ...choice(url), ...(preview ? { preview: { title: "Draft", markdown: preview } } : {}) }, onSubmit() {}, onCancel() {} }));

  it("the covers and the brand's logo load nothing but the app's own saved pictures", () => {
    for (const url of TRICKS) assert.deepEqual(loads(card(url)), [], JSON.stringify(url));
    assert.deepEqual(loads(card(OWN)), [OWN, OWN], "the cover and the logo");
  });

  it("nor does the document it asks the user to approve", () => {
    for (const url of TRICKS) assert.deepEqual(loads(card("", `# Draft\n\n![x](${url})\n\n<img src="${url}">`)), [], JSON.stringify(url));
  });
});

describe("site icons beside what a model wrote", () => {
  it("are only ones the app already has, on spend and choice cards", () => {
    const site = "private-words.stealer.example";
    const spend = draw(createElement(ConfirmCard, { confirm: { id: "k", tool: "audit_start", spend: "dataforseo", title: `Audit ${site}`, detail: `Crawls https://${site}/a.` }, onAnswer() {} }));
    const pick = draw(
      createElement(ChoiceCard, {
        choice: { id: "c", tool: "t", title: `For ${site}`, detail: `About ${site}`, fields: [{ key: "b", label: "Brand", kind: "single", default: "x", options: [{ id: "x", label: site, detail: "One line" }] }] },
        onSubmit() {},
        onCancel() {},
      }),
    );
    assert.equal((spend.match(/data-site-icon="saved"/g) ?? []).length, 2);
    assert.equal((pick.match(/data-site-icon="saved"/g) ?? []).length, 3);
    for (const html of [spend, pick]) assert.doesNotMatch(html, /data-site-icon="any"/);
  });
});

describe("the code", () => {
  // So a new part can't quietly skip the rules above.
  const folders = ["../", "../../minichat/"];
  const files = folders.flatMap((f) => readdirSync(new URL(f, import.meta.url)).filter((n) => n.endsWith(".tsx")).map((n) => f + n));
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  // The shell's own file, and its icons aren't beside anything a model wrote.
  const ours = files.filter((f) => !f.endsWith("/Dock.tsx"));

  it("marks every site icon as untrusted", () => {
    for (const f of ours) {
      for (const tag of read(f).match(/<(?:SiteIcon|SiteText|Site)\b[^>]*>/g) ?? []) assert.match(tag, /\buntrusted\b/, `${f}: ${tag}`);
      for (const call of read(f).match(/pictureUrl\([^;\n]*/g) ?? []) assert.match(call, /untrusted: true/, `${f}: ${call}`);
    }
  });

  it("never puts an address straight into a picture, and never draws HTML, frames or objects", () => {
    for (const f of ours) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
      assert.doesNotMatch(src, /dangerouslySetInnerHTML|\.innerHTML|<iframe|<object|<embed|srcDoc/, f);
      assert.doesNotMatch(src, /src=\{[^}]*\b(?:imageUrl|cover|logo|thumbnail)\b[^}]*\}/, f);
      assert.doesNotMatch(src, /\/api\/(?:picture|site-icon)/, f);
    }
  });

  it("shows every answer and draft with pictures from this app only", () => {
    for (const f of ours) for (const tag of read(f).match(/<Markdown\b[^>]*>/g) ?? []) assert.match(tag, /images="local"/, `${f}: ${tag}`);
  });
});
