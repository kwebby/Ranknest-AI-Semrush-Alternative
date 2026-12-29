// Attachments and "Include this page" on the chat surfaces: what the composer admits and
// says, what a send carries (StartRunBody), Try again keeping the files, the page-context registry
// and the hand-off mark, and the parts drawn to HTML (the tray's chips and states, the page chip,
// a sent message's chips after a reload). `node components/aichat/__tests__/run.mjs attachments`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: typeof React }).React = React;

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const att = await import("../attachments");
const tray = await import("../AttachmentTray");
const registry = await import("../pageContext");
const provider = await import("../ChatRunProvider");
const handoff = await import("../handoff");
const { MessageList } = await import("../Messages");
const s = await import("../runState");
const pc = await import("@/lib/ai/attachments/pageContext");
const { DEFAULT_SYSTEM_PROMPT } = await import("@/lib/ai/chat");
type SendOptions = import("../types").SendOptions;
type ChatMessage = import("../types").ChatMessage;
type AttachmentsApi = import("../attachments").AttachmentsApi;
type PendingAttachment = import("../attachments").PendingAttachment;

const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const withRouter = (el: React.ReactElement) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, el));

const CSV = { id: "a".repeat(64), name: "keywords.csv", mime: "text/csv", bytes: 12_400 };
const PNG = { id: "b".repeat(64), name: "chart.png", mime: "image/png", bytes: 48_000 };
const PAGE: import("@/lib/ai/attachments/pageContext").PageContext = {
  href: "/reports/strikers",
  title: "Strikers report · kelmio.example",
  facts: [["Property", "kelmio.example"]],
  summary: "Five keywords sit at #2-5.",
  table: { columns: ["Keyword", "Position"], rows: [["seo tools", 2.4], ["crawl budget", 4.1]], total: 30 },
};

const opts = (over: Partial<SendOptions> = {}): SendOptions => ({
  surface: "dock",
  provider: "chatgpt",
  model: "default",
  property: "sc-domain:kelmio.example",
  propertyLabel: "kelmio.example",
  references: [],
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  useMemory: true,
  webSearch: false,
  useKb: false,
  reasoning: false,
  ...over,
});

describe("what the composer admits", () => {
  const f = (name: string, size: number, type = "") => ({ name, size, type });

  it("takes up to five files, refusing the rest and anything chat can't read, in one line each", () => {
    const { accepted, refusals } = att.admitFiles(3, [f("a.csv", 10), f("b.exe", 10), f("c.png", 10, "image/png"), f("d.md", 10), f("e.pdf", 20_000_000)]);
    assert.deepEqual(accepted, [0, 2]);
    assert.deepEqual(refusals, [
      "b.exe isn't a type of file AI chat can read. Attach images (PNG, JPG, WebP, GIF), CSV, TXT, MD, JSON, PDF or Word (.docx).",
      "e.pdf is 20 MB. Files can be up to 10 MB.",
      "A message can carry up to 5 files, so one was left out.",
    ]);
    // A picture's own cap, and an empty file.
    assert.match(att.admitFiles(0, [f("big.jpg", 6_000_000, "image/jpeg")]).refusals[0], /Pictures can be up to 5\.0 MB: AI models refuse bigger ones\./);
    assert.match(att.admitFiles(0, [f("empty.txt", 0)]).refusals[0], /empty\.txt is empty\./);
  });

  it("holds Send while files upload, and while a failed one is still in the tray", () => {
    assert.deepEqual(att.trayStatus([{ state: "uploading" }, { state: "done" }]), { busy: true, failed: 0, text: "Uploading 1 file…" });
    assert.deepEqual(att.trayStatus([{ state: "error" }, { state: "done" }]), {
      busy: false,
      failed: 1,
      text: "A file couldn't be attached. Try again, or remove it to send.",
    });
    assert.deepEqual(att.trayStatus([{ state: "error", retryable: false }]), {
      busy: false,
      failed: 1,
      text: "A file couldn't be attached. Remove it to send.",
    });
    assert.deepEqual(att.trayStatus([{ state: "done" }]), { busy: false, failed: 0, text: null });
    assert.equal(tray.sendHeldReason({ busy: true, failed: 0 }), "Wait for the files to finish uploading");
    assert.equal(tray.sendHeldReason({ busy: false, failed: 2 }), "Remove the files that couldn't be attached, or try them again");
    assert.equal(tray.sendHeldReason({ busy: false, failed: 0 }), null);
  });

  it("reads files out of a paste and knows a drag of files from a drag of text", () => {
    const file = { name: "shot.png" } as File;
    assert.deepEqual(att.filesFromClipboard({ files: [file], items: [] } as unknown as DataTransfer), [file]);
    assert.deepEqual(
      att.filesFromClipboard({ files: [], items: [{ kind: "file", getAsFile: () => file }, { kind: "string", getAsFile: () => null }] } as unknown as DataTransfer),
      [file],
    );
    assert.deepEqual(att.filesFromClipboard(null), []);
    assert.equal(att.dragHasFiles({ types: ["Files"] } as unknown as DataTransfer), true);
    assert.equal(att.dragHasFiles({ types: ["text/plain"] } as unknown as DataTransfer), false);
  });
});

describe("what a send carries", () => {
  it("puts files (by the server's record) and the page into the message, and nothing when there are none", () => {
    const body = provider.startBody("what's in these?", opts({ attachments: [CSV, PNG], pageContext: PAGE }), "draft-1");
    assert.deepEqual(JSON.parse(JSON.stringify(body.message)), { content: "what's in these?", attachments: [CSV, PNG], pageContext: PAGE });
    assert.equal(body.conversationId, "draft-1");
    const plain = provider.startBody("hi", opts({ attachments: [], pageContext: null }), null);
    assert.deepEqual(JSON.parse(JSON.stringify(plain.message)), { content: "hi" });
    assert.ok(!("conversationId" in plain));
  });

  it("Try again sends the question's files again, to the id they were uploaded to", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", content: "first", createdAt: "" },
      { id: "a1", role: "assistant", content: "ok", createdAt: "" },
      { id: "local:u2", role: "user", content: "look", attachments: [CSV], draftConversationId: "draft-9", createdAt: "" },
      { id: "local:a2", role: "assistant", content: "", localError: "network", createdAt: "" },
    ];
    assert.deepEqual(att.retryExtras(messages, "local:a2"), { attachments: [CSV], draftConversationId: "draft-9" });
    assert.deepEqual(att.retryExtras(messages, "a1"), {});
  });
});

describe("the page-context registry", () => {
  it("offers the newest provider's context, cleaned; a provider that throws or offers nothing counts as none", () => {
    registry.resetPageContextsForTests();
    assert.equal(registry.readPageContext(), null);
    const off1 = registry.registerPageContext(() => PAGE);
    assert.deepEqual(registry.readPageContext(), PAGE);
    const off2 = registry.registerPageContext(() => {
      throw new Error("boom");
    });
    assert.deepEqual(registry.readPageContext(), PAGE, "a failing provider falls through");
    const off3 = registry.registerPageContext(() => ({ ...PAGE, href: "https://evil.example/", title: "x" }));
    assert.deepEqual(registry.readPageContext(), PAGE, "an outside href is no page context");
    const off4 = registry.registerPageContext(() => ({ href: "/dashboard", title: "AI Insights · kelmio.example" }));
    assert.deepEqual(registry.readPageContext(), { href: "/dashboard", title: "AI Insights · kelmio.example" });
    off4();
    off3();
    off2();
    off1();
    assert.equal(registry.readPageContext(), null);
  });

  it("the preview is exactly what the run sends", () => {
    assert.equal(
      pc.pageContextText(PAGE),
      "Property: kelmio.example\n\nFive keywords sit at #2-5.\n\nThe first 2 of 30 rows:\nKeyword | Position\nseo tools | 2.4\ncrawl budget | 4.1",
    );
    assert.deepEqual(pc.pageContextSummary(PAGE), { href: "/reports/strikers", title: "Strikers report · kelmio.example", rows: 2 });
  });

  it("rides on the dashboard's hand-off mark only, and is cleaned when read back", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    handoff.markHandoff("What changed?", store, 1000, PAGE);
    assert.deepEqual(handoff.takeHandoffMark("What changed?", store, 1100), { context: PAGE });
    assert.equal(handoff.takeHandoffMark("What changed?", store, 1200), null, "one mark, one message");
    handoff.markHandoff("What changed?", store, 1000);
    assert.deepEqual(handoff.takeHandoffMark("What changed?", store, 1100), { context: null });
    // A mark someone wrote by hand with a page outside the app: the message goes, the page does not.
    store.setItem("seofy.chat.handoff", JSON.stringify({ nonce: "n", text: "x", at: 1000, context: { href: "https://evil.example", title: "t" } }));
    assert.deepEqual(handoff.takeHandoffMark("x", store, 1001), { context: null });
  });
});

/* ───────────────────────────── drawn ───────────────────────────── */

function api(items: PendingAttachment[], over: Partial<AttachmentsApi> = {}): AttachmentsApi {
  const status = att.trayStatus(items);
  return {
    items,
    add: () => {},
    remove: () => {},
    retry: () => {},
    clear: () => {},
    handOver: () => () => true,
    ready: items.filter((i) => i.attachment).map((i) => i.attachment!),
    busy: status.busy,
    failed: status.failed,
    notice: null,
    dismissNotice: () => {},
    targetId: "c1",
    draftId: null,
    ...over,
  };
}

describe("the tray", () => {
  const items: PendingAttachment[] = [
    { key: "1", name: "keywords.csv", size: 12_400, mime: "text/csv", state: "done", progress: 1, attachment: CSV },
    { key: "2", name: "chart.png", size: 48_000, mime: "image/png", state: "uploading", progress: 0.45, previewUrl: "blob:local/1" },
    { key: "3", name: "report.pdf", size: 900, mime: "application/pdf", state: "error", progress: 0, error: "report.pdf isn't really a PDF file — its contents don't match its name, so it wasn't attached.", file: {} as File },
  ];
  const html = renderToStaticMarkup(createElement(tray.AttachmentTray, { api: api(items) }));

  it("shows each file's state: ready with its type and size, uploading with progress, failed with the reason", () => {
    assert.match(html, /<ul aria-label="Attached files"/);
    assert.match(html, /keywords\.csv<\/span><span[^>]*>CSV · 12 KB<\/span>/);
    assert.match(html, /Uploading 45%/);
    assert.match(html, /style="width:45%"/);
    assert.match(html, /report\.pdf isn&#x27;t really a PDF file/);
    // The picture's own preview, from a local object URL.
    assert.match(html, /<img src="blob:local\/1" alt=""/);
  });

  it("names every control for a screen reader, with a live status line", () => {
    assert.match(html, /aria-label="Remove keywords\.csv"/);
    assert.match(html, /aria-label="Remove chart\.png"/);
    assert.match(html, /aria-label="Try report\.pdf again"/);
    assert.match(html, /<p role="status" aria-live="polite"[^>]*>Uploading 1 file…<\/p>/);
    // Spinners and the progress bar stand still under reduced motion.
    assert.match(html, /animate-spin text-primary motion-reduce:animate-none/);
    assert.match(html, /transition-\[width\] duration-200 motion-reduce:transition-none/);
  });

  it("says a picture is read with the user's AI model once uploads settle", () => {
    const done = renderToStaticMarkup(
      createElement(tray.AttachmentTray, { api: api([{ ...items[1], state: "done", progress: 1, attachment: PNG }]) }),
    );
    assert.ok(done.includes(tray.PICTURE_HINT.replace(/'/g, "&#x27;")));
    assert.match(tray.PICTURE_HINT, /your AI model/);
  });

  it("draws nothing at all when there is nothing to show", () => {
    assert.match(renderToStaticMarkup(createElement(tray.AttachmentTray, { api: api([]) })), /^<div class="hidden">/);
  });

  it("the paperclip says what it takes", () => {
    const clip = renderToStaticMarkup(createElement(tray.AttachButton, { onFiles: () => {} }));
    assert.match(clip, /aria-label="Attach files"/);
    assert.match(clip, /title="Attach up to 5 files: images \(PNG, JPG, WebP, GIF\), CSV, TXT, MD, JSON, PDF or Word \(\.docx\)\. Up to 10 MB each, pictures 5\.0 MB\."/);
    assert.match(clip, /type="file" multiple="" accept="\.png,\.jpg,/);
  });
});

describe("Include this page", () => {
  it("is offered off, and on it names the page, what goes, and how to take it back", () => {
    const off = renderToStaticMarkup(createElement(tray.PageContextChip, { context: PAGE, on: false, onChange: () => {} }));
    assert.match(off, /aria-pressed="false"/);
    assert.match(off, />Include this page</);
    const on = renderToStaticMarkup(createElement(tray.PageContextChip, { context: PAGE, on: true, onChange: () => {} }));
    assert.match(on, /This page: Strikers report · kelmio\.example · 2 rows/);
    assert.match(on, /aria-expanded="false"[^>]*>What&#x27;s sent/);
    assert.match(on, /aria-label="Don&#x27;t include this page"/);
  });

  it("sits in the Dock's tray even with no files", () => {
    const html = renderToStaticMarkup(createElement(tray.AttachmentTray, { api: api([]), compact: true, page: { context: PAGE, on: false, onChange: () => {} } }));
    assert.ok(!html.startsWith('<div class="hidden">'));
    assert.match(html, /Include this page/);
  });
});

describe("a sent message keeps its chips", () => {
  const view = { ...s.EMPTY_VIEW, status: "done" as const, answer: "Read them." };
  const draw = (q: ChatMessage, compact = false) =>
    withRouter(
      createElement(MessageList, {
        messages: [q, { id: "a", role: "assistant", content: "Read them.", runId: "r1", runStatus: "done", createdAt: "" }],
        avatar: "mascot",
        viewOf: () => view,
        activeRunId: null,
        onStop: () => {},
        onConfirm: () => {},
        onChoose: () => {},
        onRetry: () => {},
        compact,
      }),
    );

  it("shows each file's name and size and the page's chip, linked to the page", () => {
    const html = draw({
      id: "q",
      role: "user",
      content: "what do these say?",
      attachments: [CSV, PNG],
      pageContext: { href: "/reports/strikers", title: "Strikers report · kelmio.example", rows: 2 },
      createdAt: "",
    });
    assert.match(html, /<ul aria-label="Sent with this message"/);
    assert.match(html, /keywords\.csv<\/span><span[^>]*>12 KB<\/span>/);
    assert.match(html, /chart\.png<\/span><span[^>]*>48 KB<\/span>/);
    assert.match(html, /href="\/reports\/strikers"[^>]*>.*Strikers report · kelmio\.example · 2 rows/);
    assert.match(html, /data-bubble[^>]*>what do these say\?</);
  });

  it("a message of files alone shows the chips and no empty bubble; malformed saves show nothing", () => {
    const html = draw({ id: "q", role: "user", content: "", attachments: [CSV], createdAt: "" }, true);
    assert.match(html, /keywords\.csv/);
    assert.doesNotMatch(html, /data-bubble/);
    const odd = draw({ id: "q", role: "user", content: "hi", attachments: [{ nope: 1 }] as never, pageContext: { href: "https://evil.example", title: "x" }, createdAt: "" });
    assert.doesNotMatch(odd, /Sent with this message/);
  });
});
