// Opens X Master's real pages with a pretend browser and a pretend server, and writes down every
// request they make. A page's own effects and handlers run (components/dashboard/__tests__/hookRunner);
// the components inside it come back as elements, so a test presses a button by calling its onClick,
// and reads a child's props. Nothing is sent anywhere.
import * as React from "react";
import { mount, type Mounted } from "@/components/dashboard/__tests__/hookRunner";
import { scoreBothLanes } from "@/lib/x/score/score";

(globalThis as { React?: typeof React }).React = React;

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");

const { threads, typedWords } = await import("../chatThreads");
const { works, offers } = await import("../composer/work");
const { docs } = await import("../composer/docBox");
const { forgetPaid } = await import("../paid");
const { forgetXData } = await import("@/lib/x/useXData");

/** Forgets everything kept outside the pages, as a reload does. The browser's own storage stays. */
export function reload(): void {
  forgetPaid();
  forgetXData();
  offers.forget();
  docs.forget();
  typedWords.forget();
  works.forget();
  threads.forget();
}

export const HANDLE = "example_outdoors";
export const PROPERTY = `x:@${HANDLE}`;

export const profileOf = (handle: string, over: object = {}) => ({
  id: `p-${handle}`, seq: 1, property: `x:@${handle}`, name: `Name of ${handle}`, handle, niche: "Hiking", onboardedAt: "2026-11-01T00:00:00Z",
  onboardingStep: 9, settings: {}, updatedAt: "2026-11-30T00:00:00Z", ...over,
});
export const idea = (id: string, over: object = {}) => ({
  id, seq: 1, property: PROPERTY, source: "trend", title: `Idea ${id}`, angle: "Why", body: "Body", shape: "post", evidence: [], status: "new", saved: false,
  createdAt: "2026-11-30T10:00:00Z", ...over,
});
export const draft = (id: string, over: object = {}) => ({
  id, seq: 1, property: PROPERTY, title: `Draft ${id}`, kind: "single", mediaKind: "text", tweets: [{ text: "Words" }], status: "draft",
  scheduledAt: null, postedAt: null, createdAt: "2026-11-30T10:00:00Z", updatedAt: "2026-11-30T10:00:00Z", ...over,
});
export const tracker = (id: string, over: object = {}) => ({
  id, seq: 1, property: PROPERTY, kind: "topic", target: `topic ${id}`, enabled: false, intervalMinutes: 1440, lastRunAt: null, createdAt: "2026-11-01T00:00:00Z", ...over,
});
const PICTURE = "/api/thumbs/file?name=a.png";
/** Live X data, on and off, as GET /api/x/provider answers. The pretend server has it on. */
export const X_ON = { on: true, label: "Test X data", site: "https://x-data.example", searchDays: null, prices: { profile: 0.00018, post: 0, author: 0, trends: 0.00045, request: 0.003 }, pages: { minPosts: 1, minSearch: 1, max: 20 }, needsUser: false };
export const X_OFF = { on: false, why: "Live X data is optional, and off in this copy. It needs an X API token of your own, which goes in Settings → API keys.", guide: "lib/x/providers/README.md" };
/** Answers for a copy without a provider. */
export const WITHOUT_X = { "GET /api/x/provider": () => X_OFF };

/** What the pretend server says. Keys are "METHOD /path". */
export const ANSWERS: Record<string, (url: URL, body: unknown) => unknown> = {
  // The app's own scorer, as the real route uses.
  "POST /api/x/score": (_, body) => scoreBothLanes(body as Parameters<typeof scoreBothLanes>[0], { followers: 12480 }),
  "GET /api/x/profiles": (u) => (u.searchParams.get("property") ? { profile: profileOf(u.searchParams.get("property")!.replace("x:@", "")) } : { profiles: [profileOf(HANDLE), profileOf("example_other")] }),
  "GET /api/x/accounts": () => ({ accounts: [{ role: "owner", handle: HANDLE, displayName: "Example Outdoors", avatarUrl: null, followers: 12480, isVerified: true, postCount: 3 }] }),
  "GET /api/x/indexation": () => ({
    items: [{ kind: "account", id: "a1", seq: 1, label: `@${HANDLE}`, detail: "Your account", indexed: true, count: 3 }],
    summary: { total: 1, indexed: 1, pending: 0 }, stats: { pages: 1, chunks: 3, tokens: 300 },
  }),
  "GET /api/x/drafts": (u) => {
    const drafts = [draft("d1"), draft("d2", { scheduledAt: "2026-12-02T12:00:00Z", status: "scheduled" })];
    return u.searchParams.has("id") ? { draft: drafts.find((d) => d.id === u.searchParams.get("id")) ?? null } : { drafts };
  },
  // What the app answers when it really has made the change.
  ...Object.fromEntries(["profiles", "drafts", "chats", "trackers", "assets"].map((x) => [`DELETE /api/x/${x}`, () => ({ ok: true })])),
  "PATCH /api/x/ideas": () => ({ ok: true }),
  "GET /api/x/provider": () => X_ON,
  // Nothing is being made, and no result is waiting.
  "GET /api/x/paid": () => ({ jobs: [] }),
  "GET /api/x/posts": () => ({ posts: [{ id: "1", handle: HANDLE, text: "A post", url: "", createdAt: "2026-11-28T10:00:00Z", likeCount: 5, retweetCount: 1, replyCount: 1, viewCount: 90, mediaKind: "text" }] }),
  "GET /api/x/ideas": () => ({ ideas: [idea("i1"), idea("i2", { saved: true }), idea("i3", { shape: "thread" })] }),
  "GET /api/x/model": () => ({ hourCurveUtc: [{ hour: 17, medianLikes: 1108, liftPct: 70.5, n: 362 }] }),
  "GET /api/x/assets": () => ({ assets: [{ id: "f1", seq: 1, kind: "image", label: "A picture", sourceUrl: PICTURE, status: "ready", error: null, bytes: 1, createdAt: "2026-11-30T10:00:00Z" }] }),
  "GET /api/x/sources": () => ({ rows: [], total: 0, kinds: [{ kind: "tweet", n: 3 }, { kind: "text", n: 1 }] }),
  "GET /api/x/templates": () => ({ templates: [{ id: "t1", seq: 1, slug: "a", name: "One-liner", shape: "other", description: "", skeleton: "{Thing} {did this}.", significant: true, reachLift: 10, savesLift: -5, sampleN: 9 }] }),
  "GET /api/x/trackers": () => ({ trackers: [tracker("k1"), tracker("k2", { kind: "profile", target: "example_peakgear" })] }),
  "GET /api/x/chats": () => ({ chats: [{ id: "c1", seq: 1, title: "A chat", messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }], indexedAt: null, updatedAt: "2026-11-30T10:00:00Z" }] }),
  "GET /api/x/agent-context": () => ({ systemPrompt: "You help.", stats: { indexedPosts: 1, chunks: 3, drafts: 1, upcoming: 0, population: "sub25k" }, promptIdeas: ["What should I post today?"] }),
  "GET /api/image-models": () => ({ groups: [] }),
};

/**
 * What opening a page, or looking around in it, may ask for: this Mac's own saved data, the list of
 * image models, and the score, which is a sum. Anything else fails a test, including the two reads that
 * cost money: /api/x/preview (reads X) and /api/x/provider-status (looks up an account). Finding out what's
 * being made, and whether live X data is on, is free too.
 */
export const FREE: readonly RegExp[] = [
  /^GET \/api\/x\/(?:paid|provider|profiles|accounts|indexation|drafts|posts|ideas|model|assets|sources|templates|trackers|chats|agent-context)(?:\?|$)/,
  /^GET \/api\/image-models$/,
  /^POST \/api\/x\/score$/,
];
export const notFree = (asked: readonly string[]): string[] => asked.filter((a) => !FREE.some((re) => re.test(a)));

export interface Asked {
  line: string;
  body: unknown;
}

interface Element {
  type?: unknown;
  props?: Record<string, unknown>;
}

/** Every element in what a page returned, wherever it was passed: children, actions, the details panel … */
export function elements(node: unknown, seen = new Set<unknown>()): Element[] {
  if (Array.isArray(node)) return node.flatMap((child) => elements(child, seen));
  if (!node || typeof node !== "object" || seen.has(node)) return [];
  const el = node as Element;
  if (!el.props || typeof el.props !== "object") return [];
  seen.add(node);
  return [el, ...Object.values(el.props).flatMap((value) => (value && typeof value === "object" ? elements(value, seen) : []))];
}

/** The words an element shows. */
export function words(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(words).join("");
  return node && typeof node === "object" ? words((node as Element).props?.children) : "";
}

const nameOf = (el: Element): string => String(el.props?.["aria-label"] ?? el.props?.label ?? "") || words(el).replace(/\s+/g, " ").trim();

export interface Opened {
  asked: Asked[];
  /** "GET /api/…", in order. */
  lines(): string[];
  result(): unknown;
  settle(ms?: number): Promise<void>;
  /** Presses the first enabled control with this name. */
  press(name: string | RegExp): Promise<void>;
  control(name: string | RegExp): Record<string, unknown>;
  has(name: string | RegExp): boolean;
  /** The props of the first element of this type, or that passes a test. */
  child(test: unknown): Record<string, (...args: never[]) => unknown>;
  /** Chooses a view in the toolbar. */
  view(value: string): Promise<void>;
  rerender(props: object): void;
  close(): void;
  /** Changes the address after the "?" while the page stays open, as another of the app's tabs can. */
  go(search: string): Promise<void>;
  /** An event in the browser's window, such as "pagehide". True if the page prevented what it does. */
  fire(event: string): boolean;
  search(): string;
}

/** The only fetch there is between tests, so something that arrives late can't reach anything either. */
const noFetch = (async (input: unknown) => {
  throw new TypeError(`no request can be made between tests: ${String(input)}`);
}) as typeof fetch;
globalThis.fetch = noFetch;

/** Every page that's open, so one that a failed test left open can't keep looking for news, and the run going. */
const pages = new Set<() => void>();

type Globals = { window?: unknown; document?: unknown; localStorage?: unknown; FormData?: unknown; requestAnimationFrame?: unknown };
const g = globalThis as Globals;
const before = { window: g.window, document: g.document, requestAnimationFrame: g.requestAnimationFrame };

/** Back to how Node was, with nothing kept from the last test. Call it after each test. */
export function restore(): void {
  for (const close of [...pages]) close();
  reload();
  globalThis.fetch = noFetch;
  g.window = before.window;
  g.document = before.document;
  g.requestAnimationFrame = before.requestAnimationFrame;
}

/** What each browser's storage holds. Give a page the last one's to open it again in the same browser. */
export type Storage = Map<string, string>;

/** A pretend browser, at an address. Also enough of one for pictures (lib/pictures/key). */
export function browser(
  path = `/ai/x-master/${HANDLE}`,
  search = "",
  onAddress: (href: string) => void = () => undefined,
  store: Storage = new Map(),
): { opened: string[]; href(): string; go(search: string): void; fire(event: string): boolean } {
  const listeners = new Map<string, Set<(e: object) => void>>();
  const opened: string[] = [];
  let href = `http://localhost:7171${path}${search ? `?${search}` : ""}`;
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; },
  };
  g.window = {
    get location() {
      return new URL(href);
    },
    history: {
      replaceState: (_: unknown, __: string, to: string) => {
        href = new URL(to, href).toString();
        onAddress(href);
      },
    },
    localStorage,
    crypto: globalThis.crypto,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (event: string, listener: (e: object) => void) => void listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
    removeEventListener: (event: string, listener: (e: object) => void) => void listeners.get(event)?.delete(listener),
    open: (to: string) => void opened.push(to),
  };
  // Only moves the focus, and nothing here has any.
  g.requestAnimationFrame = () => 0;
  g.document = { cookie: "", activeElement: null, getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  return {
    opened,
    href: () => href,
    go: (to) => (g.window as { history: { replaceState(a: null, b: string, c: string): void } }).history.replaceState(null, "", `${path}${to ? `?${to}` : ""}`),
    fire: (event) => {
      let prevented = false;
      for (const listener of [...(listeners.get(event) ?? [])]) listener({ preventDefault: () => void (prevented = true) });
      return prevented;
    },
  };
}

/** What a pretend server says. It can wait, and throwing means no answer ever comes back. */
export type Answers = Record<string, (url: URL, body: unknown, signal?: AbortSignal) => unknown>;

/** Records every request and answers it from ANSWERS, or from `answers`. Stopping one really stops it. */
export function server(answers: Answers = {}): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => {
    const { signal } = init ?? {};
    signal?.throwIfAborted();
    const url = new URL(String(input), "http://localhost:7171");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    asked.push({ line: `${method} ${url.pathname}${url.search}`, body });
    const answer = answers[`${method} ${url.pathname}`] ?? ANSWERS[`${method} ${url.pathname}`];
    const stopped = new Promise<never>((_, no) => signal?.addEventListener("abort", () => no(new DOMException("Stopped", "AbortError"))));
    stopped.catch(() => undefined);
    const value = answer ? await Promise.race([answer(url, body, signal), stopped]) : {};
    return value instanceof Response ? value : Response.json(value);
  }) as typeof fetch;
  return asked;
}

/** Opens a component as its page would, and waits for what it loads. */
export async function open<P extends object>(
  component: (props: P) => unknown,
  props: P,
  opts: { search?: string; path?: string; storage?: Storage; answers?: Answers } = {},
): Promise<Opened & { opened: string[]; pushed: string[] }> {
  const pushed: string[] = [];
  const contexts = new Map<unknown, unknown>();
  let h: Mounted<P, unknown> | null = null;
  let now = props;
  const b = browser(opts.path, opts.search, (href) => {
    // As Next does: useSearchParams follows replaceState.
    contexts.set(SearchParamsContext, new URL(href).searchParams);
    h?.rerender(now);
  }, opts.storage);
  contexts.set(AppRouterContext, { push: (to: string) => void pushed.push(to), replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} });
  contexts.set(PathnameContext, opts.path ?? `/ai/x-master/${HANDLE}`);
  contexts.set(SearchParamsContext, new URLSearchParams(opts.search ?? ""));
  const asked = server(opts.answers);
  h = mount(component, props, contexts);
  const close = () => {
    if (pages.delete(close)) h!.unmount();
  };
  pages.add(close);

  const settle = async (ms = 0) => {
    if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
    await h!.settle();
  };
  await settle();
  const find = (name: string | RegExp): Element | undefined =>
    elements(h!.result).find((el) => typeof el.props?.onClick === "function" && (typeof name === "string" ? nameOf(el) === name : name.test(nameOf(el))));
  const control = (name: string | RegExp) => {
    const el = find(name);
    if (!el) throw new Error(`no control called ${String(name)}. There are: ${elements(h!.result).filter((x) => x.props?.onClick).map(nameOf).join(" | ")}`);
    return el.props!;
  };
  return {
    asked,
    opened: b.opened,
    pushed,
    lines: () => asked.map((a) => a.line),
    result: () => h!.result,
    settle,
    control,
    has: (name) => !!find(name),
    async press(name) {
      const p = control(name);
      if (p.disabled) throw new Error(`${String(name)} is switched off`);
      (p.onClick as (e: object) => void)({ stopPropagation() {}, preventDefault() {} });
      await settle();
    },
    child(test) {
      const el = elements(h!.result).find((x) => x.type === test);
      if (!el) throw new Error("that child isn't on the page");
      return el.props as never;
    },
    async view(value) {
      const tools = elements(h!.result).find((x) => typeof x.props?.onView === "function");
      if (!tools) throw new Error("the page has no views");
      (tools.props!.onView as (v: string) => void)(value);
      await settle();
    },
    rerender(next) {
      now = next as P;
      h!.rerender(now);
    },
    close,
    async go(search) {
      b.go(search);
      await settle();
    },
    fire: b.fire,
    search: () => new URL(b.href()).search,
  };
}

/* ------------------------------------------------------------------ servers that remember */

/** Something a test finishes by hand. */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** How the next change is answered: call `apply` to really make it, and return its answer, or throw for none. */
export type How = (apply: () => Response) => Response | Promise<Response>;
/** It's made once the gate opens. */
export const after = (g: { promise: Promise<void> }): How => async (apply) => {
  await g.promise;
  return apply();
};
/** It's made, but its answer never gets back. */
export const lost: How = (apply) => {
  apply();
  throw new TypeError("Failed to fetch");
};
/** It isn't made, and nothing answers. */
export const down: How = () => {
  throw new TypeError("Failed to fetch");
};
/** It isn't made, and the app says why. */
export const refused = (message = "The disk is full."): How => () => Response.json({ error: "failed", message }, { status: 500 });

type Saved = { id: string; seq: number; property: string; updatedAt: string };
const copyOf = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/**
 * Keeps what's saved, by the same rules as the app's own routes (lib/x/__tests__/saving.test.ts checks
 * those): `create` never replaces, `expect` changes one version only, and nothing comes back once deleted.
 */
class SavedThings<T extends Saved> {
  readonly rows = new Map<string, T>();
  /** How the next saves and deletes are answered, in order. After that, they simply work. */
  readonly saves: How[] = [];
  readonly deletes: How[] = [];
  private time = Date.parse("2026-12-01T10:00:00.000Z");
  private seq = 100;

  constructor(private readonly route: "drafts" | "chats", private readonly one: "draft" | "chat", private readonly fields: readonly string[], rows: readonly T[]) {
    for (const row of rows) this.rows.set(row.id, copyOf(row));
  }
  private tick(): string {
    return new Date((this.time += 1000)).toISOString();
  }
  /** Everything that's saved, to compare before and after. */
  all(): Record<string, T> {
    return copyOf(Object.fromEntries(this.rows));
  }
  /** A change made somewhere else. */
  change(id: string, fields: Partial<T>): void {
    this.rows.set(id, { ...this.rows.get(id)!, ...copyOf(fields), updatedAt: this.tick() });
  }
  private save(b: Record<string, unknown>): Response {
    const have = typeof b.id === "string" ? this.rows.get(b.id) : undefined;
    if (have && (have.property !== b.property || b.create || (b.expect && b.expect !== have.updatedAt))) {
      return have.property === b.property
        ? Response.json({ error: "changed", message: "Changed.", [this.one]: copyOf(have) }, { status: 409 })
        : Response.json({ error: "gone", message: "Gone." }, { status: 404 });
    }
    if (!have && b.expect) return Response.json({ error: "gone", message: "Gone." }, { status: 404 });
    const fields = Object.fromEntries(this.fields.filter((f) => b[f] !== undefined).map((f) => [f, b[f]]));
    // As the chats route does: the first question is the title.
    const asked = (b.messages as { role: string; content: string }[] | undefined)?.find((m) => m.role === "user")?.content;
    const row = copyOf({ ...(asked && !have ? { title: asked.slice(0, 70) } : {}), ...(have ?? { seq: this.seq++, createdAt: this.tick(), status: "draft", postedAt: null }), ...fields, id: String(b.id), property: String(b.property), updatedAt: this.tick() }) as unknown as T;
    this.rows.set(row.id, row);
    return Response.json({ [this.one]: copyOf(row) });
  }
  get answers(): Answers {
    const mine = (u: URL) => [...this.rows.values()].filter((r) => r.property === u.searchParams.get("property"));
    return {
      [`GET /api/x/${this.route}`]: (u) =>
        u.searchParams.has("id") ? { [this.one]: copyOf(mine(u).find((r) => r.id === u.searchParams.get("id")) ?? null) } : { [this.route]: copyOf(mine(u)) },
      [`POST /api/x/${this.route}`]: (_, body) => {
        const how = this.saves.shift() ?? ((apply) => apply());
        return how(() => this.save(body as Record<string, unknown>));
      },
      [`DELETE /api/x/${this.route}`]: (u) => {
        const how = this.deletes.shift() ?? ((apply) => apply());
        return how(() => {
          this.rows.delete(u.searchParams.get("id")!);
          return Response.json({ ok: true });
        });
      },
    };
  }
}

export type SavedDraft = Saved & { title: string | null; kind: string; mediaKind: string; tweets: Record<string, unknown>[]; status: string; scheduledAt: string | null };
export type SavedChat = Saved & { title?: string | null; messages: { role: string; content: string }[] };

export const savedDrafts = (...rows: object[]): SavedThings<SavedDraft> =>
  new SavedThings("drafts", "draft", ["title", "kind", "mediaKind", "tweets", "status", "scheduledAt"], rows as SavedDraft[]);
export const savedChats = (...rows: object[]): SavedThings<SavedChat> => new SavedThings("chats", "chat", ["messages"], rows as SavedChat[]);
