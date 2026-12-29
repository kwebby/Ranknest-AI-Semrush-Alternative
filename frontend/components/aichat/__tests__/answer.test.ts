// An answer's text before it's drawn (../answerText), what the side panel may read (../beside), where
// the view goes (../threadScroll), the date headings (../chatList) and the @ menu (../Composer).
// `node components/aichat/__tests__/run.mjs answer`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const t = await import("../answerText");
const list = await import("../chatList");
const { besideSource, textFileUrl } = await import("../beside");
const { threadChange, lastQuestion } = await import("../threadScroll");
const { mentionsFor } = await import("../Composer");
const { Markdown } = await import("@/components/ui/Markdown");
const { ChatAnswer } = await import("../ChatAnswer");
const { MessageList } = await import("../Messages");
const s = await import("../runState");

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, el));

const ANSWER = [
  "Intro with **bold** and `code`.",
  "Second line of it.",
  "",
  "## Heading",
  "1. One",
  "2. Two [link](https://a.example/x)",
  "",
  "| Query | Clicks |",
  "|---|---|",
  "| backpack | 748 |",
  "",
  "> A quote",
  "> on two lines",
  "",
  "```ts",
  "const a = 1;",
  "",
  "const b = [x](https://not-a-source.example);",
  "```",
  "",
  "- [ ] To do",
  "- [x] Done",
].join("\n");

describe("an answer's blocks", () => {
  it("draw exactly what the app's Markdown draws for the whole text, code aside", () => {
    const inner = (html: string) => html.replace(/^<div[^>]*>/, "").replace(/<\/div>$/, "");
    const parts = t.answerBlocks(ANSWER);
    const whole = inner(draw(createElement(Markdown, { text: ANSWER, images: "local" }))).replace(/<pre[\s\S]*?<\/pre>/, "");
    const split = parts.map((b) => (b.kind === "text" ? inner(draw(createElement(Markdown, { text: b.text, images: "local" }))) : "")).join("");
    // Ids are the only difference: React numbers them from the start of each drawing.
    const same = (h: string) => h.replace(/ (?:id|for|aria-[a-z]+)="[^"]*"/g, "");
    assert.equal(same(split), same(whole));
    assert.deepEqual(parts.filter((b) => b.kind === "code"), [{ kind: "code", lang: "ts", text: "const a = 1;\n\nconst b = [x](https://not-a-source.example);" }]);
  });

  it("a code block names its language and can be copied; one that's still arriving runs to the end", () => {
    const html = draw(createElement(ChatAnswer, { text: "Before\n\n```html\n<img src=x onerror=alert(1)>" }));
    assert.match(html, />html<\/span>/);
    assert.match(html, /Copy<\/button>/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(html, /<img/);
  });

  it("only the last part changes as text arrives", () => {
    for (let n = 1; n < ANSWER.length; n += 7) {
      const now = t.answerBlocks(ANSWER.slice(0, n));
      const next = t.answerBlocks(ANSWER.slice(0, n + 7));
      assert.deepEqual(next.slice(0, now.length - 1), now.slice(0, -1), `at ${n}`);
    }
  });
});

describe("an answer's sources", () => {
  it("are the pages it links to, once each, with the name the answer gave them", () => {
    const sources = t.answerSources(
      "See [the guide](https://www.trail.example/guide) and [[1]](https://peak.example/a?b=1), https://lab.example/tests. Again: [**Better name**](https://peak.example/a?b=1#part), [https://trail.example](https://trail.example).",
    );
    assert.deepEqual(
      sources.map((x) => [x.host, x.title]),
      [["trail.example", "the guide"], ["peak.example", "Better name"], ["lab.example", "lab.example"], ["trail.example", "trail.example"]],
    );
    assert.equal(sources[2].href, "https://lab.example/tests", "without the full stop");
  });

  it("never include the app's own pages, pictures, code, or anything that isn't a public web page", () => {
    const odd = [
      "/api/cron", "/./api/cron", "/%2e%2e/api/cron", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "JavaScript:alert(1)//a", "data:text/html,<script>", "file:///etc/passwd", "vbscript:x",
      // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
      "http://localhost:7171/api/cron", "http://127.0.0.1:7171/x", "http://[::1]/x", ["https://user:pw", "localhost/x"].join("@"), "http://router.local/x", "http://10.0.0.1/x", "ftp://a.example/x", "mailto:a@b.example", "https://", "https:///x",
    ];
    for (const href of odd) {
      for (const text of [`[a](${href})`, `[[1]](${href})`]) assert.deepEqual(t.answerSources(text), [], text);
    }
    assert.deepEqual(t.answerSources("![p](https://pic.example/x.png) `https://code.example` \n\n```\nhttps://block.example\n```"), []);
  });

  it("show beside the answer with saved icons only, and open outside like its links", () => {
    const answer = "Read [one](https://private-words.stealer.example/a) and [two](https://b.example/).";
    const html = draw(
      createElement(MessageList, {
        messages: [{ id: "q", role: "user", content: "Hi", createdAt: "" }, { id: "a", role: "assistant", runId: "r", content: answer, createdAt: "" }],
        avatar: "mascot", viewOf: () => ({ ...s.EMPTY_VIEW, status: "done" as const, answer }), activeRunId: null, onStop() {}, onConfirm() {}, onChoose() {}, onRetry() {},
      }),
    );
    assert.match(html, /aria-expanded="false" aria-controls="[^"]+"[^>]*>.*?2 sources<\/button>/);
    assert.ok((html.match(/data-site-icon="saved"/g) ?? []).length >= 2);
    assert.doesNotMatch(html, /data-site-icon="any"/);
  });
});

describe("text while it arrives", () => {
  it("shows whole words, whole links, and closed bold and code", () => {
    const text = "A **bold phrase** and `some code` with [a link](https://a.example/b) and more words";
    for (let n = 0; n <= text.length; n++) {
      const part = t.partOf(text, n);
      assert.ok(part.length <= text.length + 2);
      assert.doesNotMatch(part, /\[[^\]]*$|\]\([^)]*$|\]$/, `half a link at ${n}: ${part}`);
      assert.equal((part.match(/\*\*/g) ?? []).length % 2, 0, `open bold at ${n}: ${part}`);
      assert.equal((part.match(/`/g) ?? []).length % 2, 0, `open code at ${n}: ${part}`);
    }
    assert.equal(t.partOf(text, text.length), text);
    assert.equal(t.partOf(text, 9e15), text);
  });

  it("never shows an address the answer hasn't finished writing as a different one", () => {
    const text = "Go to [the page](https://example.com/private) now";
    for (let n = 0; n <= text.length; n++) for (const m of t.partOf(text, n).matchAll(/\]\(([^)]*)\)/g)) assert.equal(m[1], "https://example.com/private");
  });

  it("leaves code blocks as they are, and shows one very long word", () => {
    assert.equal(t.partOf("```\nconst a = `x\nmore", 18), "```\nconst a = `x", "a mark in code isn't closed");
    assert.ok(t.partOf("x".repeat(500), 200).length > 100);
  });

  it("keeps its pace, catches up when text comes faster, and always finishes", () => {
    for (const speed of t.TEXT_SPEEDS) {
      let shown = 0;
      let ms = 0;
      while (shown < 5000 && ms < 60_000) {
        const next = t.revealed(shown, 5000, 33, speed);
        assert.ok(next > shown && next <= 5000, speed);
        shown = next;
        ms += 33;
      }
      assert.equal(shown, 5000, speed);
    }
    assert.equal(t.revealed(0, 5000, 1, "instant"), 5000);
    assert.ok(t.revealed(0, 400, 100, "fast") > t.revealed(0, 400, 100, "normal") && t.revealed(0, 100, 100, "normal") > t.revealed(0, 100, 100, "calm"));
  });
});

describe("what the side panel reads", () => {
  const uuid = "0b8f5a1e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
  const of = (over: Partial<Parameters<typeof besideSource>[0]>) => besideSource({ kind: "doc", href: "", ...over });

  it("is a saved file, a carousel or an AI Flow document, at an address made from a checked id", () => {
    assert.deepEqual(of({ librarySeq: 12 }), { from: "library", url: "/api/library/12" });
    assert.deepEqual(besideSource({ kind: "csv", href: "/library/item/x", libraryId: uuid }, "a.example"), { from: "library", url: `/api/library/${uuid}?siteUrl=a.example` });
    assert.deepEqual(of({ kind: "carousel", href: `/ai/carousels/${uuid}` }), { from: "carousel", url: `/api/carousels/${uuid}` });
    assert.deepEqual(of({ kind: "flow", href: "/flow/13?node=n1" }), { from: "flow", url: "/api/flow?seq=13" });
  });

  it("is never an address a reply chose", () => {
    const tricks = [
      "/ai/carousels/../../api/cron", "/ai/carousels/%2e%2e%2fcron", "/ai/carousels/x/pdf", "/ai/carousels/x?y", "/ai/carousels/", "/flow/13/../../api/cron", "/flow/13%2f..", "/flow/abc", "/flow/-1", "/flow/", "/./flow/13", "//evil.example/flow/13",
      "https://evil.example/flow/13", "/api/cron", "/api/picture?u=x", "javascript:alert(1)", "/ai/carousels/a\\b", "/ai/carousels/a b", "",
    ];
    for (const href of tricks) for (const kind of ["flow", "carousel", "doc"] as const) assert.equal(of({ kind, href }), null, `${kind} ${href}`);
    for (const libraryId of ["../cron", "12/../../cron", "%2e%2e", "x", `${uuid}/x`, `${uuid}?download=1`]) assert.equal(of({ libraryId }), null, libraryId);
  });

  it("reads only the app's own text files as words", () => {
    const name = `2026-12%2F${"a".repeat(64)}`;
    assert.ok(textFileUrl(`/api/library/file?name=${name}.md&id=${uuid}`));
    assert.ok(textFileUrl(`/api/library/file?name=${name}.txt`));
    for (const url of [
      `/api/library/file?name=${name}.html`, `/api/library/file?name=${name}.svg`, `/api/library/file?name=${name}.md&x=1`, `/api/library/file?name=..%2F..%2Fx.md`, `https://evil.example/api/library/file?name=${name}.md`,
      `//evil.example/api/library/file?name=${name}.md`, `/./api/library/file?name=${name}.md`, `/api/library/file/../../cron?name=${name}.md`, "/api/cron", "", null, undefined,
    ]) assert.equal(textFileUrl(url), null, String(url));
  });
});

describe("where the view goes", () => {
  const at = (conversationId: string | null, question: string | null) => ({ conversationId, question });

  it("a question asked here goes to the top, once", () => {
    assert.equal(threadChange(at(null, null), at(null, "local:1")), "asked");
    assert.equal(threadChange(at(null, "local:1"), at("c1", "local:1")), null, "the new chat got its id");
    assert.equal(threadChange(at("c1", "local:1"), at("c1", "q1")), null, "the saved copy took over");
    assert.equal(threadChange(at("c1", "q1"), at("c1", "local:2")), "asked");
    assert.equal(threadChange(at("c1", "q1"), at(null, "local:3")), "asked", "handed over from the dashboard, in a new chat");
  });

  it("another chat opens at its last question; nothing else moves the view", () => {
    assert.equal(threadChange(at(null, null), at("c1", "q1")), "opened");
    assert.equal(threadChange(at("c1", "q1"), at("c2", "q9")), "opened");
    assert.equal(threadChange(at("c1", "q1"), at("c1", "q1")), null);
    assert.equal(threadChange(at("c1", "q1"), at(null, null)), null, "a new, empty chat");
    assert.equal(threadChange(at("c1", "q1"), at("c1", "q2")), null, "asked in another window");
  });

  it("the last question is the newest message from the user", () => {
    assert.equal(lastQuestion([{ id: "a", role: "user" }, { id: "b", role: "assistant" }, { id: "c", role: "user" }, { id: "d", role: "assistant" }]), "c");
    assert.equal(lastQuestion([{ id: "b", role: "assistant" }]), null);
  });

  it("room is kept under a question asked here, and the end of the text is marked once", () => {
    const messages = [1, 2].flatMap((i) => [
      { id: `q${i}`, role: "user" as const, content: `Q${i}`, createdAt: "" },
      { id: `a${i}`, role: "assistant" as const, runId: `r${i}`, content: "A", createdAt: "" },
    ]);
    const html = (fresh: boolean) =>
      draw(createElement(MessageList, { messages, fresh, avatar: "mascot", viewOf: () => ({ ...s.EMPTY_VIEW, status: "done" as const, answer: "A" }), activeRunId: null, onStop() {}, onConfirm() {}, onChoose() {}, onRetry() {} }));
    assert.equal((html(true).match(/min-height:calc\(var\(--chat-view/g) ?? []).length, 1);
    assert.ok(html(true).lastIndexOf("data-turn") < html(true).indexOf("min-height:calc"), "under the last one");
    assert.doesNotMatch(html(false), /min-height:calc/);
    assert.equal((html(false).match(/data-end/g) ?? []).length, 1);
    assert.equal((html(false).match(/data-turn/g) ?? []).length, 2);
  });
});

describe("the chat list's dates", () => {
  const now = new Date(2026, 11, 1, 9, 30);
  const ago = (days: number, hour = 12) => new Date(2026, 11, 1 - days, hour).toISOString();

  it("are Today, Yesterday, Previous 7 days, then months, by the user's calendar", () => {
    assert.equal(list.dateGroup(new Date(2026, 11, 1, 0, 1).toISOString(), now), "Today");
    assert.equal(list.dateGroup(new Date(2026, 11, 2, 1).toISOString(), now), "Today", "a clock a little ahead");
    assert.equal(list.dateGroup(new Date(2026, 10, 30, 23, 59).toISOString(), now), "Yesterday", "ten hours ago, but yesterday");
    assert.equal(list.dateGroup(ago(2), now), "Previous 7 days");
    assert.equal(list.dateGroup(ago(7, 0), now), "Previous 7 days");
    assert.equal(list.dateGroup(ago(8, 23), now), "November");
    assert.equal(list.dateGroup(new Date(2026, 0, 5).toISOString(), now), "January");
    assert.equal(list.dateGroup(new Date(2025, 10, 5).toISOString(), now), "November 2025", "not this year's November");
    assert.equal(list.dateGroup("not a date", now), "Earlier");
  });

  it("count days, not hours, so a clock change can't move a chat", () => {
    for (let m = 0; m < 12; m++) {
      for (let d = 1; d <= 28; d++) {
        assert.equal(list.dateGroup(new Date(2026, m, d, 0, 5).toISOString(), new Date(2026, m, d + 1, 23, 50)), "Yesterday", `${m + 1}/${d}`);
        assert.equal(list.dateGroup(new Date(2026, m, d, 23, 50).toISOString(), new Date(2026, m, d + 7, 0, 5)), "Previous 7 days", `${m + 1}/${d}`);
      }
    }
  });

  it("each heading appears once, newest first, whatever order the chats came in", () => {
    const rows = [ago(40), ago(0), ago(3), ago(1), ago(9), ago(0, 8), ago(2), "bad"].map((createdAt, i) => ({ id: String(i), createdAt }));
    const groups = list.groupByDate(rows, now);
    assert.deepEqual(groups.map((g) => g.label), ["Today", "Yesterday", "Previous 7 days", "November", "October", "Earlier"]);
    assert.deepEqual(groups.flatMap((g) => g.rows.map((r) => r.id)), ["1", "5", "3", "6", "2", "4", "0", "7"]);
    assert.equal(rows[0].id, "0", "the list passed in doesn't change");
  });

  it("ages are short", () => {
    const at = now.getTime();
    const min = 60_000;
    assert.deepEqual([0.5, 5, 125, 60 * 49, 60 * 24 * 35].map((m) => list.shortAge(new Date(at - m * min).toISOString(), at)), ["now", "5m", "2h", "2d", "5w"]);
    assert.equal(list.shortAge("bad", at), "");
  });
});

describe("the @ menu", () => {
  const chats = [{ id: "c1", title: "Backpack plan" }, ...Array.from({ length: 8 }, (_, i) => ({ id: `x${i}`, title: `Chat ${i}` }))];
  it("lists tools by group, then up to five past chats, in the order the arrow keys move", () => {
    const items = mentionsFor("", chats, true);
    const groups = items.map((i) => i.group);
    assert.deepEqual([...new Set(groups)], groups.filter((g, i) => g !== groups[i - 1]), "each group in one piece");
    assert.equal(items.filter((i) => i.kind === "chat").length, 5);
    assert.equal(items.at(-1)?.kind, "chat");
    assert.equal(new Set(items.map((i) => i.key)).size, items.length);
  });
  it("finds what's typed, and offers no tools where there are none", () => {
    assert.ok(mentionsFor("backpack", chats, true).some((i) => i.kind === "chat" && i.label === "Backpack plan"));
    assert.deepEqual(mentionsFor("zzzz", chats, true), []);
    assert.ok(mentionsFor("", chats, false).every((i) => i.kind === "chat"));
  });
});

describe("a failed reply", () => {
  const said = (message: string, code = "ai_error") => s.plainError({ code, message });
  it("shows the provider's own sentence, never its JSON", () => {
    const sentence = "Rate limit exceeded for this model. Please try again shortly.";
    assert.equal(said(`stream 429: {"error":{"message":"${sentence}","code":429}}`), sentence);
    assert.equal(said(`{"error":"${sentence}"}`), sentence);
    assert.equal(said(`HTTP 500 {"message":"${sentence}"}`), sentence);
    for (const odd of ['stream 429: {"error":{"message":"cut sh', 'stream 500: {"error":{"code":500}}', '{"error":{"message":{"x":1}}}', '{"detail":"a b c"}', '{"error":{"message":"TypeError: x at y.js:1:2"}}']) {
      assert.equal(said(odd), "Something went wrong and the reply stopped.", odd);
    }
  });
  it("keeps the messages that already read like sentences, and the known problems", () => {
    for (const text of ["The plan limit was reached.", "Open {Settings} to choose a model.", "Use {\"a\"} in the prompt, then try again."]) assert.equal(said(text), text);
    assert.equal(said("fetch failed"), "RanknestAI's local server didn't answer.");
    assert.equal(said('stream 504: {"error":{"message":"Upstream timed out"}}'), "It took too long and stopped.");
    assert.match(said("", "no_ai"), /Settings → API keys & models/);
  });
});

describe("text cut to fit", () => {
  const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

  it("never ends with half an emoji, which is saved as “�”, in a chat's name or a transcript line", () => {
    const notes = { key: "notes", label: "Notes", kind: "text", options: [] };
    const choice = { id: "ch", title: "Outline", tool: "t", fields: [notes] } as never;
    for (const emoji of ["😀".repeat(300), `a${"😀".repeat(300)}`]) {
      for (const [cut, max] of [[list.cleanChatTitle(emoji), 120], [s.choiceSummary(choice, { notes: emoji }), 7 + 80]] as const) {
        assert.doesNotMatch(cut, HALF);
        assert.ok(cut.length <= max && cut.length >= max - 1, cut);
      }
    }
    assert.equal(list.cleanChatTitle("My chat 😀"), "My chat 😀");
  });

  it("is cut the same way in both message boxes, and when another page sends a message here", () => {
    const boxes = ["../Composer.tsx", "../../minichat/MiniChatPanel.tsx", "../AiChatView.tsx"];
    for (const file of boxes) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      assert.doesNotMatch(src, /\.slice\(0, (?:MAX_CHARS|4000)\)/, file);
      assert.match(src, /cutText\(/, file);
    }
    const { cutText } = t as typeof t & { cutText: (text: string, max: number) => string };
    assert.equal(cutText(`${"a".repeat(9)}😀`, 10), "a".repeat(9));
    assert.equal(cutText(`${"a".repeat(8)}😀b`, 10), `${"a".repeat(8)}😀`);
    assert.equal(cutText("😀", 2), "😀");
  });
});
