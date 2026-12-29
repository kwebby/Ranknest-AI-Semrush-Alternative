// Opens X Master's real pages in a pretend browser. A page's own effects and handlers run
// (components/dashboard/__tests__/hookRunner). The components inside it come back as elements, so a
// test finds a control by its name or type and calls its handler.
//
// Requests to X Master go to the REAL routes, on a REAL PGlite in a scratch folder, so a test checks
// what ends up saved. Only the AI's parts are scripted: triage, the agent's reply (chats.test.ts
// writes its stream by hand) and generated pictures. Any other request is refused and noted in
// `blocked`, and `finish` fails the test if there was one.
//
// Its browser has what the pages use (an address, a random id, every key in storage), and each test
// starts with nothing kept outside the pages.
import * as React from "react";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe } from "node:test";
import { NextRequest } from "next/server";
import { mount, type Mounted } from "@/components/dashboard/__tests__/hookRunner";

(globalThis as { React?: typeof React }).React = React;

const KEY = Symbol.for("ranknest.xmaster.tests.scratch");
const g = globalThis as typeof globalThis & { [KEY]?: string };
if (!g[KEY]) {
  g[KEY] = mkdtempSync(path.join(tmpdir(), "ranknest-xmaster-"));
  process.env.SEOFY_DATA_DIR = g[KEY];
  for (const key of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "RANKNEST_X_PROVIDER", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];
  after(async () => {
    const { whenIngestIdle } = await import("@/lib/brain/ingest");
    await whenIngestIdle().catch(() => undefined);
    await (await (await import("@/lib/db/pg")).pg())?.end().catch(() => undefined);
    rmSync(g[KEY]!, { recursive: true, force: true });
  });
}

const { pg } = await import("@/lib/db/pg");
const { forgetPaid } = await import("../../paid");
const { forgetXData } = await import("@/lib/x/useXData");
const { offers, works } = await import("../../composer/work");
const { docs } = await import("../../composer/docBox");
const { threads, typedWords } = await import("../../chatThreads");
const { saveProfile } = await import("@/lib/x/profiles");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");

export const HANDLE = "example_outdoors";
export const PROPERTY = `x:@${HANDLE}`;

/** The test database. */
export async function db() {
  const handle = await pg();
  assert.ok(handle, "the test database didn't start");
  return handle;
}
// Started now, before there's a pretend `window`: PGlite takes one to mean it's in a browser.
await db();

/* ------------------------------------------------------------------ requests */

type Handler = (req: NextRequest) => Promise<Response> | Response;

/** The real routes a page may use. */
const ROUTES: Record<string, () => Promise<Record<string, unknown>>> = {
  "/api/x/chats": () => import("@/app/api/x/chats/route"),
  "/api/x/paid": () => import("@/app/api/x/paid/route"),
  // Off, as in every copy without an X data provider. A test of what needs one gives its own answer.
  "/api/x/provider": () => import("@/app/api/x/provider/route"),
  "/api/x/drafts": () => import("@/app/api/x/drafts/route"),
  "/api/x/trackers": () => import("@/app/api/x/trackers/route"),
  "/api/x/assets": () => import("@/app/api/x/assets/route"),
  "/api/x/ideas": () => import("@/app/api/x/ideas/route"),
  "/api/x/profiles": () => import("@/app/api/x/profiles/route"),
  "/api/x/accounts": () => import("@/app/api/x/accounts/route"),
  "/api/x/indexation": () => import("@/app/api/x/indexation/route"),
  "/api/x/sources": () => import("@/app/api/x/sources/route"),
  "/api/x/score": () => import("@/app/api/x/score/route"),
  "/api/x/publish": () => import("@/app/api/x/publish/route"),
  "/api/thumbs/upload": () => import("@/app/api/thumbs/upload/route"),
  "/api/thumbs/file": () => import("@/app/api/thumbs/file/route"),
  "/api/library/file": () => import("@/app/api/library/file/route"),
};

/** What's always scripted. None of it is what these tests are about. */
const CANNED: Record<string, () => unknown> = {
  "GET /api/x/templates": () => ({ templates: [] }),
  "GET /api/image-models": () => ({ groups: [] }),
  "GET /api/x/agent-context": () => ({
    systemPrompt: "You help.", stats: { indexedPosts: 0, chunks: 0, drafts: 0, upcoming: 0, population: "sub25k" }, promptIdeas: [],
  }),
  "POST /api/x/triage": () => ({ mode: "tools" }),
};

export interface Asked {
  /** "POST /api/x/chats" */
  line: string;
  body: unknown;
}

type Answer = (body: unknown, url: URL, init: RequestInit) => unknown;

/**
 * A test's own answers, by "METHOD /path", or "METHOD https://…" for another site (nothing is ever
 * sent there). One that gives undefined lets the real route answer.
 */
export const answers = new Map<string, Answer>();
/** Every request since the test began. */
export const asked: Asked[] = [];
/** Requests nothing here answers: something tried to reach outside. */
export const blocked: string[] = [];
/** Requests still being answered, which `settle` waits for. */
let pending = 0;

/** Call a real route, as the browser would. */
export async function call(method: string, target: string, body?: unknown): Promise<Response> {
  const url = new URL(target, "http://localhost:7085");
  const handler = (await ROUTES[url.pathname]())[method] as Handler;
  const json = body !== undefined && !(body instanceof FormData);
  return handler(
    new NextRequest(url, {
      method,
      headers: json ? { "content-type": "application/json" } : {},
      body: json ? JSON.stringify(body) : (body as FormData | undefined),
    }),
  );
}

async function answerFor(url: URL, init: RequestInit): Promise<Response> {
  const method = init.method ?? "GET";
  const line = `${method} ${url.pathname}`;
  const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : (init.body ?? undefined);
  asked.push({ line, body });
  if (url.host === "localhost:7085") {
    const scripted = await answers.get(line)?.(body, url, init);
    if (scripted !== undefined) return scripted instanceof Response ? scripted : Response.json(scripted);
    if (CANNED[line]) return Response.json(CANNED[line]());
    if (ROUTES[url.pathname]) {
      try {
        return await call(method, `${url.pathname}${url.search}`, body);
      } catch (err) {
        // As Next does when a route throws: a 500 with no JSON in it.
        return new Response(`Internal Server Error (${(err as Error).message})`, { status: 500 });
      }
    }
  }
  const outside = answers.get(`${method} ${url.href}`);
  if (url.host !== "localhost:7085" && outside) return Response.json(await outside(body, url, init));
  blocked.push(`${method} ${url.href}`);
  throw new TypeError("fetch failed (blocked by the test)");
}

/** The only fetch there is while these tests run, so nothing can reach outside between tests either. */
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  pending += 1;
  try {
    return await answerFor(new URL(input instanceof Request ? input.url : String(input), "http://localhost:7085"), init);
  } finally {
    pending -= 1;
  }
}) as typeof fetch;

/** An answer the test gives when it's ready. `settle` doesn't wait for it. */
export function held<T = unknown>() {
  const waiting: { give: (v: T) => void; fail: (e: Error) => void }[] = [];
  return {
    /** Use as, or in, an entry of `answers`. */
    wait: (): Promise<T> => {
      pending -= 1;
      return new Promise<T>((resolve, reject) => {
        waiting.push({
          give: (v) => { pending += 1; resolve(v); },
          fail: (e) => { pending += 1; reject(e); },
        });
      });
    },
    waiting: () => waiting.length,
    give: (value: T) => waiting.shift()!.give(value),
    fail: (err: Error) => waiting.shift()!.fail(err),
  };
}

/* ------------------------------------------------------------------ each test */

interface Globals {
  window?: unknown; document?: unknown; localStorage?: unknown; requestAnimationFrame?: unknown;
}
const globals = globalThis as Globals;
/** What the pages keep in the browser. */
export const stored = new Map<string, string>();
const pages = new Set<() => void>();

/**
 * A group of tests, each starting fresh. The hooks belong to the group: at the top of a file, they
 * would also run around every other file's tests.
 */
export function group(name: string, tests: () => void, each: { before?: () => unknown; after?: () => unknown } = {}): void {
  describe(name, () => {
    beforeEach(async () => {
      await begin();
      await each.before?.();
    });
    afterEach(async () => {
      try {
        await each.after?.();
      } finally {
        await finish();
      }
    });
    tests();
  });
}

/** Forgets what's kept outside the pages, as a reload does. */
function forget(): void {
  forgetPaid();
  forgetXData();
  for (const kept of [works, offers, docs, threads, typedWords]) kept.forget();
}

/** Before each test: a new pretend browser, and nothing saved but the profile. */
async function begin(): Promise<void> {
  answers.clear();
  asked.length = 0;
  blocked.length = 0;
  stored.clear();
  forget();
  const localStorage = {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
    key: (i: number) => [...stored.keys()][i] ?? null,
    get length() { return stored.size; },
  };
  globals.localStorage = localStorage;
  globals.window = {
    location: { search: "", pathname: `/ai/x-master/${HANDLE}`, origin: "http://localhost:7085", href: `http://localhost:7085/ai/x-master/${HANDLE}`, host: "localhost:7085", protocol: "http:" },
    history: { replaceState() {} },
    crypto: globalThis.crypto,
    localStorage,
    // Less motion, and never a narrow window (which hides the chat's History).
    matchMedia: (query: string) => ({ matches: query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    open() {},
  };
  globals.document = { activeElement: null, cookie: "", getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  globals.requestAnimationFrame = () => 0;

  const d = await db();
  for (const t of ["x_chats", "x_drafts", "x_trackers", "x_assets", "x_ideas", "x_profiles", "kb_chunks", "kb_pages"]) await d.query(`DELETE FROM ${t}`);
  await saveProfile(PROPERTY, { name: "Example Outdoors", handle: HANDLE, onboardedAt: "2026-11-01T00:00:00.000Z" });
}

/** After each test: leaves every page, and fails the test if anything tried to reach outside. */
export async function finish(): Promise<void> {
  for (const close of [...pages]) close();
  await quiet();
  assert.deepEqual(blocked, [], "something tried to reach outside the test");
}

/** Wait until every request has been answered and nothing new is asked for. PGlite answers over many turns. */
async function quiet(shown: () => unknown = () => null): Promise<void> {
  let still = 0;
  for (let i = 0; i < 600 && still < 10; i += 1) {
    const before = [asked.length, shown()];
    await new Promise((resolve) => setTimeout(resolve, 4));
    still = pending === 0 && before[0] === asked.length && before[1] === shown() ? still + 1 : 0;
  }
  assert.ok(still >= 10, "the page never settled");
}

/* ------------------------------------------------------------------ pages */

export interface El {
  type?: unknown;
  props: Record<string, unknown> & { children?: unknown };
}

/** Every element in what a page returned, wherever it was passed, in order. */
export function elements(node: unknown, seen = new Set<unknown>()): El[] {
  if (Array.isArray(node)) return node.flatMap((child) => elements(child, seen));
  if (!node || typeof node !== "object" || seen.has(node)) return [];
  const el = node as El;
  if (!el.props || typeof el.props !== "object") return [];
  seen.add(node);
  return [el, ...Object.values(el.props).flatMap((v) => (v && typeof v === "object" ? elements(v, seen) : []))];
}

/** The words in an element and everything inside it. */
export function words(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(words).join("");
  return node && typeof node === "object" ? words((node as El).props?.children) : "";
}

const namesOf = (el: El): unknown[] => [el.props["aria-label"], el.props.label, el.props.title, words(el).replace(/\s+/g, " ").trim()];

export interface Opened {
  /** Elements that pass a test, in order. */
  find(test: (el: El) => boolean): El[];
  /** The props of the first element that passes a test. */
  first(test: (el: El) => boolean): El["props"];
  /** Everything the page says, including in its dialogs and Markdown. */
  text(): string;
  /** The props of the control with exactly this label, title or text. */
  control(name: string): El["props"];
  has(name: string): boolean;
  press(name: string): Promise<void>;
  settle(): Promise<void>;
  /** Another address on the same page, without leaving it. */
  go(search: string): Promise<void>;
  /** The same page for another profile, without leaving it. */
  become(handle: string): Promise<void>;
  /** Leave the page. */
  close(): void;
}

/** Open a page at an address, and wait for what it loads. */
export async function open<P extends object>(component: (props: P) => unknown, first: P, search = ""): Promise<Opened> {
  let props = first;
  const contexts = new Map<unknown, unknown>([
    [AppRouterContext, { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }],
    [PathnameContext, `/ai/x-master/${HANDLE}`],
    [SearchParamsContext, new URLSearchParams(search)],
  ]);
  (globals.window as { location: { search: string } }).location.search = search ? `?${search}` : "";
  const page: Mounted<P, unknown> = mount(component, props, contexts);
  const close = () => { if (pages.delete(close)) page.unmount(); };
  pages.add(close);
  const settle = () => quiet(() => page.result);
  await settle();

  const find = (test: (el: El) => boolean) => elements(page.result).filter(test);
  const controls = () => find((el) => typeof el.props.onClick === "function");
  const control = (name: string) => {
    const el = controls().find((x) => namesOf(x).includes(name));
    assert.ok(el, `no control called "${name}". There are: ${controls().map((x) => namesOf(x).find(Boolean)).join(" | ")}`);
    return el.props;
  };
  return {
    find,
    first(test) {
      const el = find(test)[0];
      assert.ok(el, "that isn't on the page");
      return el.props;
    },
    text: () =>
      [words(page.result), ...find(() => true).flatMap((el) => [el.props.title, el.props.detail, el.props.text]).filter((v) => typeof v === "string")].join("\n"),
    control,
    has: (name) => controls().some((x) => namesOf(x).includes(name)),
    async press(name) {
      const props = control(name);
      assert.ok(!props.disabled, `"${name}" is switched off`);
      (props.onClick as (e: object) => void)({ stopPropagation() {}, preventDefault() {} });
      await settle();
    },
    settle,
    async go(next) {
      contexts.set(SearchParamsContext, new URLSearchParams(next));
      page.rerender(props);
      await settle();
    },
    async become(handle) {
      props = { ...props, handle };
      page.rerender(props);
      await settle();
    },
    close,
  };
}
