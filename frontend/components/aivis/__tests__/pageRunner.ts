// Runs a whole page with no DOM and no test dependency (the repo has neither jsdom nor testing-library):
// every component for real, with its hooks, effects and refs, so a test can open a page, press its
// buttons and see every request it makes. It's components/dashboard/__tests__/hookRunner.ts made to run
// the child components too: React sends each hook call to one dispatcher, and this installs its own
// while it renders. Elements on the page are small objects (Node) with just enough of a real one.
//
// It renders the whole page again after a change, which is slow but simple. It isn't a browser: there's
// no layout, CSS or event bubbling, except that a click also reaches the handlers around it.
import { createRequire } from "node:module";
import type { ReactNode } from "react";

const react = createRequire(import.meta.url)("react") as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } };
const internals = react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

/* ── the address ── */

const ORIGIN = "http://localhost:7171";
let url = new URL(ORIGIN);
const addressListeners = new Set<() => void>();
export const address = (): URL => url;
export const onAddress = (tell: () => void) => {
  addressListeners.add(tell);
  return () => void addressListeners.delete(tell);
};
export function go(href: string): void {
  url = new URL(href, url);
  for (const tell of [...addressListeners]) tell();
}

/* ── just enough of a browser ── */

type Listener = (e: unknown) => void;
const windowListeners = new Map<string, Set<Listener>>();
const listen = (type: string, fn: Listener) => void (windowListeners.get(type) ?? windowListeners.set(type, new Set()).get(type)!).add(fn);
const unlisten = (type: string, fn: Listener) => void windowListeners.get(type)?.delete(fn);
const stored = new Map<string, string>();
const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };

/** An element on the page. */
export class Node {
  isConnected = true;
  clientWidth = 860;
  clientHeight = 520;
  offsetWidth = 860;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  props: Record<string, unknown> = {};
  constructor(public tagName: string) {}
  focus() {
    doc.activeElement = this;
  }
  blur() {}
  click() {
    followed.push(String((this as unknown as { href?: string }).href ?? ""));
  }
  remove() {}
  scrollTo() {}
  scrollIntoView() {}
  setPointerCapture() {}
  addEventListener() {}
  removeEventListener() {}
  contains() {
    return false;
  }
  matches() {
    return false;
  }
  closest() {
    return null;
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 860, bottom: 520, width: 860, height: 520, x: 0, y: 0 };
  }
}

/** Addresses the page opened by itself (a download), without a click on a link. */
export const followed: string[] = [];
const doc = {
  activeElement: null as unknown,
  // nodeType: what createPortal looks for.
  body: { nodeType: 1, appendChild: () => {}, removeChild: () => {} },
  documentElement: { classList: { contains: () => false } },
  addEventListener: listen,
  removeEventListener: unlisten,
  createElement: (tag: string) => new Node(tag),
  querySelector: () => null,
  querySelectorAll: () => [],
};

/** A wide window (the details panel is open from the start), or the smallest one. */
let wide = true;
export const setWide = (next: boolean) => {
  wide = next;
};

const win = {
  get location() {
    return { get href() { return url.href; }, get pathname() { return url.pathname; }, get search() { return url.search; }, get hash() { return url.hash; }, origin: ORIGIN };
  },
  history: { replaceState: (_s: unknown, _t: string, href: string) => go(href), pushState: (_s: unknown, _t: string, href: string) => go(href) },
  innerWidth: 1440,
  innerHeight: 900,
  localStorage: storage,
  sessionStorage: storage,
  matchMedia: (query: string) => ({ matches: query.includes("min-width") ? wide : query.includes("max-width") ? !wide : false, addEventListener: () => {}, removeEventListener: () => {} }),
  addEventListener: listen,
  removeEventListener: unlisten,
  dispatchEvent: (e: { type: string }) => {
    for (const fn of [...(windowListeners.get(e.type) ?? [])]) fn(e);
    return true;
  },
  open: (href: string) => void followed.push(href),
};
// Only what's missing: Node has its own timers, URL, CustomEvent and so on.
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = new Proxy(win, { get: (target, name) => (name in target ? Reflect.get(target, name) : globals[name as string]) });
globals.document = doc;
globals.HTMLElement = Node;
globals.localStorage ??= storage;
globals.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
globals.requestAnimationFrame = (fn: (t: number) => void) => setTimeout(() => fn(0), 0);

// Waits (the price's 300 ms, the search's 150 ms) are cut to 1 ms, and settle() waits for them and for
// requests. Repeating timers keep their time, and nothing waits for them.
const realTimeout = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;
const waits = new Set<unknown>();
let requests = 0;
globals.setTimeout = ((fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
  const id = realTimeout(() => {
    waits.delete(id);
    fn(...args);
  }, Math.min(ms, 1));
  waits.add(id);
  return id;
}) as unknown as typeof setTimeout;
globals.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
  waits.delete(id);
  realClear(id);
}) as typeof clearTimeout;
/** The made-up server says when a request starts and ends. */
export const requested = (by: 1 | -1) => {
  requests += by;
};

/* ── rendering ── */

const tag = (name: string) => Symbol.for(`react.${name}`);
const ELEMENT = tag("transitional.element");
const FRAGMENTS = new Set([tag("fragment"), tag("strict_mode"), tag("suspense"), tag("profiler")]);

interface Element {
  $$typeof: symbol;
  type: unknown;
  key: string | null;
  props: Record<string, unknown>;
}
interface Slot {
  ready?: boolean;
  value?: unknown;
  deps?: readonly unknown[];
  run?: () => void | (() => void);
  cleanup?: void | (() => void);
  due?: boolean;
}
export interface Fiber {
  id: string;
  type: unknown;
  props: Record<string, unknown>;
  parent: Fiber | null;
  slots: Slot[];
  children: Fiber[];
  /** Only for elements: the element, its text, and what its ref was given. */
  node?: Node;
  text?: string;
  ref?: unknown;
  refCleanup?: unknown;
  gone?: boolean;
}

const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));
const isContext = (type: unknown): type is { $$typeof: symbol; _currentValue: unknown } => !!type && (type as { $$typeof?: symbol }).$$typeof === tag("context");

export class Page {
  private root: Fiber;
  private current: Fiber | null = null;
  private at = 0;
  private dirty = false;
  private queued = false;
  private closed = false;
  private renders = 0;

  constructor(element: ReactNode) {
    this.root = { id: "", type: "root", props: { children: element }, parent: null, slots: [], children: [] };
    this.render();
  }

  private change() {
    if (this.closed) return;
    this.dirty = true;
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.dirty && !this.closed) this.render();
    });
  }

  private slot(): Slot {
    return (this.current!.slots[this.at++] ??= {});
  }
  private read(ctx: unknown): unknown {
    for (let f = this.current; f; f = f.parent) if (f.type === ctx) return f.props.value;
    return (ctx as { _currentValue: unknown })._currentValue;
  }
  private effect(run: () => void | (() => void), deps?: readonly unknown[]) {
    const s = this.slot();
    if (s.ready && !changed(s.deps, deps)) return;
    Object.assign(s, { run, deps, ready: true, due: true });
  }
  private memo(make: () => unknown, deps?: readonly unknown[]) {
    const s = this.slot();
    if (!s.ready || changed(s.deps, deps)) Object.assign(s, { value: make(), deps, ready: true });
    return s.value;
  }

  private dispatcher = new Proxy(
    {
      useState: (init: unknown) => {
        const s = this.slot() as Slot & { set?: (next: unknown) => void };
        const owner = this.current!;
        if (!s.set) {
          s.value = typeof init === "function" ? (init as () => unknown)() : init;
          s.set = (next) => {
            const value = typeof next === "function" ? (next as (v: unknown) => unknown)(s.value) : next;
            if (Object.is(value, s.value) || owner.gone) return;
            s.value = value;
            this.change();
          };
        }
        return [s.value, s.set];
      },
      useReducer: (reduce: (state: unknown, action: unknown) => unknown, arg: unknown, init?: (arg: unknown) => unknown) => {
        const s = this.slot() as Slot & { send?: (action: unknown) => void };
        if (!s.send) {
          s.value = init ? init(arg) : arg;
          s.send = (action) => {
            s.value = reduce(s.value, action);
            this.change();
          };
        }
        return [s.value, s.send];
      },
      useRef: (init: unknown) => this.memo(() => ({ current: init }), []),
      useMemo: (make: () => unknown, deps?: readonly unknown[]) => this.memo(make, deps),
      useCallback: (fn: unknown, deps?: readonly unknown[]) => this.memo(() => fn, deps),
      useEffect: (run: () => void, deps?: readonly unknown[]) => this.effect(run, deps),
      useLayoutEffect: (run: () => void, deps?: readonly unknown[]) => this.effect(run, deps),
      useInsertionEffect: (run: () => void, deps?: readonly unknown[]) => this.effect(run, deps),
      useImperativeHandle: () => void this.slot(),
      useContext: (ctx: unknown) => this.read(ctx),
      use: (ctx: unknown) => this.read(ctx),
      useId: () => this.memo(() => `:${this.current!.id}:${this.at}:`, []),
      useTransition: () => [false, (run: () => void) => run()],
      useDeferredValue: (value: unknown) => value,
      useDebugValue: () => {},
      useSyncExternalStore: (subscribe: (tell: () => void) => () => void, get: () => unknown) => {
        const s = this.slot() as Slot & { get?: () => unknown };
        s.get = get;
        s.value = get();
        if (!s.ready || changed(s.deps, [subscribe]))
          Object.assign(s, { ready: true, due: true, deps: [subscribe], run: () => subscribe(() => !Object.is(s.get!(), s.value) && this.change()) });
        return s.value;
      },
    } as Record<string, unknown>,
    {
      get: (hooks, name) => {
        if (name in hooks) return hooks[name as string];
        throw new Error(`pageRunner: ${String(name)} is not supported`);
      },
    },
  );

  private call(fiber: Fiber, component: (props: Record<string, unknown>, ref?: unknown) => unknown): unknown {
    const before = internals.H;
    internals.H = this.dispatcher;
    this.current = fiber;
    this.at = 0;
    try {
      return component(fiber.props, fiber.props.ref);
    } finally {
      internals.H = before;
      this.current = null;
    }
  }

  private place(fiber: Fiber, output: unknown) {
    const old = new Map(fiber.children.map((c) => [c.id, c]));
    const next: Fiber[] = [];
    const add = (child: unknown, id: string) => {
      if (child === null || child === undefined || typeof child === "boolean") return;
      if (Array.isArray(child) || (typeof child === "object" && Symbol.iterator in (child as object))) {
        [...(child as Iterable<unknown>)].forEach((c, i) => add(c, `${id}.${(c as Element | null)?.key ?? i}`));
        return;
      }
      const isText = typeof child === "string" || typeof child === "number" || typeof child === "bigint";
      if (!isText && (child as Element).$$typeof === tag("portal")) return add((child as unknown as { children: unknown }).children, id);
      const el = child as Element;
      if (!isText && el.$$typeof !== ELEMENT) throw new Error(`pageRunner: can't show ${JSON.stringify(child)?.slice(0, 80)}`);
      const type = isText ? "#text" : el.type;
      const name = isText ? id : el.key !== null ? `${id}$${el.key}` : id;
      const kept = old.get(name);
      const same = kept && kept.type === type ? kept : null;
      const now: Fiber = same ?? { id: name, type, props: {}, parent: fiber, slots: [], children: [] };
      if (same) old.delete(name);
      if (isText) now.text = String(child);
      else now.props = el.props;
      next.push(now);
      this.build(now);
    };
    add(output, "0");
    fiber.children = next;
    for (const left of old.values()) this.drop(left);
  }

  private build(fiber: Fiber) {
    const { type, props } = fiber;
    if (type === "#text") return;
    if (typeof type === "string" || isContext(type) || (typeof type === "symbol" && FRAGMENTS.has(type))) {
      if (typeof type === "string" && type !== "root") {
        fiber.node ??= new Node(type.toUpperCase());
        fiber.node.props = props;
        for (const [name, value] of Object.entries(props)) if (name.startsWith("data-")) fiber.node.dataset[name.slice(5)] = String(value);
      }
      return this.place(fiber, props.children);
    }
    if (typeof type === "function") return this.place(fiber, this.call(fiber, type as () => unknown));
    const kind = (type as { $$typeof?: symbol }).$$typeof;
    if (kind === tag("memo")) return this.place(fiber, { $$typeof: ELEMENT, type: (type as { type: unknown }).type, key: null, props });
    if (kind === tag("forward_ref")) return this.place(fiber, this.call(fiber, (type as { render: () => unknown }).render));
    throw new Error(`pageRunner: can't render ${String(kind ?? type)}`);
  }

  private drop(fiber: Fiber) {
    fiber.gone = true;
    for (const child of fiber.children) this.drop(child);
    for (const s of fiber.slots) if (typeof s.cleanup === "function") s.cleanup();
    if (fiber.node) fiber.node.isConnected = false;
    if (fiber.ref) this.giveRef(fiber, null);
  }

  private giveRef(fiber: Fiber, node: Node | null) {
    if (typeof fiber.refCleanup === "function" && !node) (fiber.refCleanup as () => void)();
    else if (typeof fiber.ref === "function") fiber.refCleanup = (fiber.ref as (n: Node | null) => unknown)(node);
    else if (fiber.ref && typeof fiber.ref === "object") (fiber.ref as { current: unknown }).current = node;
    if (!node) fiber.refCleanup = undefined;
  }

  private finish(fiber: Fiber) {
    for (const child of fiber.children) this.finish(child);
    if (fiber.node && fiber.props.ref !== fiber.ref) {
      if (fiber.ref) this.giveRef(fiber, null);
      fiber.ref = fiber.props.ref;
      if (fiber.ref) this.giveRef(fiber, fiber.node);
    }
    for (const s of fiber.slots) {
      if (!s.due || !s.run) continue;
      s.due = false;
      if (typeof s.cleanup === "function") s.cleanup();
      s.cleanup = s.run();
    }
  }

  private render() {
    // Every change renders once. Far more than the presses in any test means a page that never settles.
    if (++this.renders > 20_000) throw new Error("pageRunner: the page keeps rendering");
    this.dirty = false;
    this.build(this.root);
    this.place(this.root, this.root.props.children);
    this.finish(this.root);
    if (this.dirty && !this.closed) this.change();
  }

  /** Lets requests, waits and the renders they cause finish. */
  async settle(): Promise<void> {
    for (let quiet = 0, i = 0; quiet < 3; i += 1) {
      // A page settles in a few dozen steps. One that keeps starting something never does.
      if (i > 400) throw new Error("pageRunner: the page never settles");
      await new Promise((done) => (waits.size ? realTimeout(done, 1) : setImmediate(done)));
      quiet = waits.size || requests || this.dirty || this.queued ? 0 : quiet + 1;
    }
  }

  close() {
    this.closed = true;
    this.drop(this.root);
  }

  /** Every element on the page, in order. */
  all(from: Fiber = this.root): Fiber[] {
    return [...(from.node ? [from] : []), ...from.children.flatMap((c) => this.all(c))];
  }

  /** What's read out: an icon's letter, hidden from screen readers, isn't part of it. */
  text(from: Fiber = this.root): string {
    if (from.node && (from.props["aria-hidden"] === true || from.props["aria-hidden"] === "true")) return "";
    return from.text ?? from.children.map((c) => this.text(c)).join("");
  }

  /** What a screen reader calls it: its label, or its text. */
  name(f: Fiber): string {
    return String(f.props["aria-label"] ?? this.text(f)).replace(/\s+/g, " ").trim();
  }

  /** The open price question or confirmation, if there is one. */
  dialog(): Fiber | null {
    return this.all().find((f) => f.props.role === "alertdialog") ?? null;
  }

  /** Buttons that can be pressed, in order. */
  buttons(from?: Fiber): Fiber[] {
    return this.all(from).filter((f) => f.type === "button" && !f.props.disabled);
  }

  button(name: string | RegExp, from?: Fiber): Fiber {
    const found = this.buttons(from).find((f) => (typeof name === "string" ? this.name(f) === name : name.test(this.name(f))));
    if (!found) throw new Error(`no button ${name} among: ${this.buttons(from).map((f) => this.name(f)).join(" | ")}`);
    return found;
  }

  private event(f: Fiber, over: Record<string, unknown> = {}) {
    const event = {
      target: f.node, currentTarget: f.node, button: 0, clientX: 100, clientY: 100, defaultPrevented: false,
      stopped: false, stopPropagation() { event.stopped = true; }, preventDefault() { event.defaultPrevented = true; }, ...over,
    };
    return event;
  }

  /** Presses it. The press also reaches what's around it, and a button can send its form, as in a browser. */
  async press(f: Fiber) {
    const event = this.event(f);
    for (let at: Fiber | null = f; at && !event.stopped; at = at.parent) {
      if (!at.node) continue;
      event.currentTarget = at.node;
      (at.props.onClick as ((e: unknown) => void) | undefined)?.(event);
    }
    if (f.type === "button" && f.props.type === "submit" && !event.defaultPrevented) {
      let form = f.parent;
      while (form && form.type !== "form") form = form.parent;
      (form?.props.onSubmit as ((e: unknown) => void) | undefined)?.(this.event(form!));
    }
    await this.settle();
  }

  async key(f: Fiber, key: string) {
    (f.props.onKeyDown as ((e: unknown) => void) | undefined)?.(this.event(f, { key }));
    await this.settle();
  }

  async type(f: Fiber, value: string) {
    (f.props.onChange as (e: unknown) => void)(this.event(f, { target: { value, checked: value === "on" } }));
    await this.settle();
  }
}
