// The Brain's details panel while its item changes. The saved result it came from can be deleted
// while it's open, and what was deleted must not stay on screen. This runs the real panel with its
// effects, and a made-up server.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrainPanel } from "@/components/brain/BrainPanel";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import type { BrainNode, BrainNodeDetail } from "@/lib/brain/types";

const ID = "airesponses:which boots last longest?";
const LONG = " and more besides".repeat(20);

const item = (more: Partial<BrainNode> = {}): BrainNode => ({
  id: ID, scope: "example.com", kind: "airesponses", label: "Which boots last longest?", summary: `NEWEST${LONG}`, href: null, property: null,
  weight: 1, hits: 2, degree: 1, createdAt: "2026-11-01T10:00:00.000Z", lastSeenAt: "2026-11-20T10:00:00.000Z", ...more,
});
const answer = (more: Partial<BrainNode> = {}, page = "newest.example/boots"): BrainNodeDetail => ({
  ...item(more), meta: {},
  neighbors: [{ ...item({ id: `page:https://${page}`, kind: "page", label: page, summary: null }), edgeKind: "mentions", direction: "out", edgeWeight: 1 }],
});
const NEWEST = answer();
const OLDER = answer({ summary: `OLDER${LONG}`, hits: 1, lastSeenAt: "2026-11-01T10:00:00.000Z" }, "older.example/boots");

/* ── a made-up server: each request waits until the test answers it ── */

interface Request {
  url: string;
  method: string;
  aborted: () => boolean;
  reply: (status: number, body: unknown) => void;
}
let requests: Request[] = [];
const real = globalThis.fetch;

beforeEach(() => {
  requests = [];
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        aborted: () => !!signal?.aborted,
        reply: (status, body) => resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })),
      });
    })) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = real;
});

/* ── the panel, as a user sees it ── */

type Props = Parameters<typeof BrainPanel>[0];

function panel(first: Partial<Props> = {}) {
  let props: Props = {
    nodeId: ID, version: "1", fallback: item(), bottom: 10, docked: true, onClose: () => {}, onNavigate: () => {}, onForgotten: () => {}, ...first,
  };
  const mounted = mount(BrainPanel, props);
  // The drawer's content. Its frame needs a page around it.
  const content = () => (mounted.result as ReactElement<{ children: ReactNode }>).props.children;
  const buttons = (from: ReactNode): ReactElement<Record<string, unknown>>[] => {
    if (Array.isArray(from)) return from.flatMap(buttons);
    if (!isValidElement<Record<string, unknown>>(from)) return [];
    return [...(from.type === "button" ? [from] : []), ...buttons(from.props.children as ReactNode)];
  };
  const text = (of: ReactNode) => renderToStaticMarkup(createElement(Fragment, null, of)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return {
    text: () => text(content()),
    loading: () => renderToStaticMarkup(createElement(Fragment, null, content())).includes("animate-pulse"),
    async change(next: Partial<Props>) {
      props = { ...props, ...next };
      mounted.rerender(props);
      await mounted.settle();
    },
    async answer(request: Request, status: number, body: unknown) {
      request.reply(status, body);
      await mounted.settle();
    },
    async press(name: string) {
      const found = buttons(content()).find((b) => text(b.props.children as ReactNode) === name);
      assert.ok(found, `there's no "${name}" button`);
      void (found.props.onClick as () => unknown)();
      await mounted.settle();
    },
    close: () => mounted.unmount(),
  };
}

const open = async (first: Partial<Props> = {}) => {
  const p = panel(first);
  assert.equal(requests.length, 1);
  await p.answer(requests[0], 200, NEWEST);
  assert.match(p.text(), /NEWEST.*newest\.example/);
  return p;
};

describe("the details panel, while its item changes", () => {
  it("BUG: shows what's left once the newest result is deleted", async () => {
    const p = await open();
    await p.change({ version: "2", fallback: item(OLDER) });
    assert.equal(requests.length, 2, "it checks");
    assert.match(requests[1].url, /\/api\/brain\/node\/airesponses/);
    await p.answer(requests[1], 200, OLDER);
    assert.match(p.text(), /OLDER.*Seen 1×.*older\.example/);
    assert.doesNotMatch(p.text(), /NEWEST|newest\.example/);
    p.close();
  });

  it("BUG: shows none of it once the last result is deleted", async () => {
    const p = await open();
    await p.change({ version: "gone", fallback: null });
    assert.equal(requests.length, 2, "it checks");
    await p.answer(requests[1], 404, { error: "not_found" });
    assert.match(p.text(), /This memory is gone/);
    assert.doesNotMatch(p.text(), /NEWEST|boots|newest\.example|Forget/);
    p.close();
  });

  it("BUG: shows none of it when it can't check, and Try again can", async () => {
    const p = await open();
    await p.change({ version: "2" });
    assert.equal(requests.length, 2, "it checks");
    await p.answer(requests[1], 503, { error: "This memory can't be opened right now." });
    assert.equal(p.text(), "This memory can&#x27;t be opened right now. Try again");
    await p.press("Try again");
    assert.equal(p.loading(), true);
    await p.answer(requests[2], 200, OLDER);
    assert.match(p.text(), /OLDER/);
    assert.doesNotMatch(p.text(), /NEWEST/);
    p.close();
  });

  it("stays when the map no longer has it, but the Brain does", async () => {
    const p = await open();
    await p.change({ version: "not on the map", fallback: null });
    await p.answer(requests[1], 200, NEWEST);
    assert.match(p.text(), /NEWEST.*newest\.example/);
    p.close();
  });

  it("changes nothing until a check answers, and keeps the text expanded and an open question open", async () => {
    const p = await open();
    await p.press("Show more");
    await p.press("Forget this");
    await p.change({ version: "2" });
    assert.equal(requests.length, 2, "it checks");
    for (const when of ["before", "after"]) {
      assert.equal(p.loading(), false, when);
      assert.match(p.text(), /Show less.*Forget this for good\?.*Cancel/, when);
      if (when === "before") await p.answer(requests[1], 200, OLDER);
    }
    assert.match(p.text(), /OLDER/);
    p.close();
  });

  it("only uses the newest check's answer", async () => {
    const p = await open();
    await p.change({ version: "2" });
    await p.change({ version: "3" });
    assert.equal(requests.length, 3);
    assert.deepEqual(requests.slice(1).map((r) => r.aborted()), [true, false]);
    await p.answer(requests[2], 200, OLDER);
    await p.answer(requests[1], 200, NEWEST);
    assert.match(p.text(), /OLDER/);
    assert.doesNotMatch(p.text(), /NEWEST/);
    p.close();
  });

  it("a check that replaces the first load still finishes it, even if it fails", async () => {
    const p = panel({ fallback: null });
    await p.change({ version: "2" });
    assert.equal(requests.length, 2);
    assert.equal(p.loading(), true);
    await p.answer(requests[1], 500, {});
    assert.match(p.text(), /Request failed \(500\) Try again/);
    p.close();
  });

  it("only checks when something changed, and starts again for another item", async () => {
    const p = await open();
    await p.press("Show more");
    await p.press("Forget this");
    await p.change({ fallback: item({ weight: 5 }), bottom: 40 });
    assert.equal(requests.length, 1, "nothing about it changed");
    await p.change({ nodeId: "airesponses:another", fallback: null });
    assert.equal(p.loading(), true);
    await p.answer(requests[1], 200, answer({ id: "airesponses:another" }));
    assert.match(p.text(), /Show more/);
    assert.doesNotMatch(p.text(), /for good\?/);
    // Closing and opening the same item loads it again, too.
    await p.change({ nodeId: null });
    await p.change({ nodeId: "airesponses:another" });
    assert.equal(p.loading(), true);
    assert.equal(requests.length, 3);
    p.close();
  });
});

describe("Forget, when it fails", () => {
  it("says so, and keeps the item", async () => {
    const forgotten: string[] = [];
    const p = await open({ onForgotten: (id) => forgotten.push(id) });
    for (const status of [500, 503]) {
      await p.press("Forget this");
      await p.press("Forget");
      const asked = requests.at(-1)!;
      assert.equal(asked.method, "DELETE");
      await p.answer(asked, status, { error: "no" });
      assert.match(p.text(), /Couldn’t forget it\. Try again\./);
      assert.match(p.text(), /NEWEST/);
    }
    assert.deepEqual(forgotten, []);
    await p.press("Forget this");
    await p.press("Forget");
    await p.answer(requests.at(-1)!, 200, { ok: true });
    assert.deepEqual(forgotten, [ID]);
    p.close();
  });
});
