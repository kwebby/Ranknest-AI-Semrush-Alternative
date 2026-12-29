// Renders a whole page with no DOM and no test dependency, so a test can press its real buttons. The
// dashboard's hookRunner runs one component. This runs every component in the page, with effects,
// contexts and refs, and keeps or drops each one's state as React does: it's kept while the component
// stays in the same place, and lost when it leaves. Several of the spending rules depend on that.
//
// Presses bubble up through the page's own handlers and stop at stopPropagation, so a press on a button
// inside a clickable row behaves as it does in a browser. It is not a layout engine: every element says
// it is 800 px wide, so charts draw their marks.
//
// React sends each hook call through one dispatcher (ReactSharedInternals.H), and this installs its own
// while it calls a component, as hookRunner does.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const react = require("react") as Record<string, unknown> & {
  __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
};
const internals = react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const CONTEXT = Symbol.for("react.context");
const CONSUMER = Symbol.for("react.consumer");
const MEMO = Symbol.for("react.memo");
const FORWARD_REF = Symbol.for("react.forward_ref");
const PORTAL = Symbol.for("react.portal");
const PASS_THROUGH = new Set<unknown>(["react.fragment", "react.suspense", "react.strict_mode", "react.profiler"].map((s) => Symbol.for(s)));

type Props = Record<string, unknown>;
type Cleanup = void | (() => void);
type Contexts = Map<unknown, unknown>;

/** One HTML element on the page. It has the few DOM users the pages use. */
export class El {
  props: Props = {};
  children: (El | string)[] = [];
  scrollTop = 0;
  offsetTop = 0;
  readonly clientWidth = 800;
  readonly isConnected = true;
  readonly style = { setProperty() {}, removeProperty() {} };
  constructor(
    readonly tag: string,
    public parent: El | null,
  ) {}

  /** The words in it, as they read on the page. */
  get text(): string {
    return this.children
      .map((c) => (typeof c === "string" ? c : c.text))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  }
  /** Its name for a screen reader: its label, or else its words. */
  get name(): string {
    return String(this.props["aria-label"] ?? this.text);
  }
  get all(): El[] {
    return this.children.flatMap((c) => (typeof c === "string" ? [] : [c, ...c.all]));
  }
  /** Hidden by itself or by something around it. */
  get hidden(): boolean {
    return !!this.props.hidden || !!this.parent?.hidden;
  }
  /** Handles lists of plain tag names and [attribute] selectors, which is all the pages use. */
  closest(selector: string): El | null {
    const tests = selector.split(",").map((s) => s.trim());
    for (let at: El | null = this; at; at = at.parent) {
      const el: El = at;
      if (tests.some((t) => (t.startsWith("[") ? t.slice(1, -1).split("=")[0] in el.props : t === el.tag))) return el;
    }
    return null;
  }
  contains(other: unknown): boolean {
    for (let at = other as El | null; at; at = at.parent) if (at === this) return true;
    return false;
  }
  focus() {
    (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement = this;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 800, bottom: 300, width: 800, height: 300, x: 0, y: 0 };
  }
  getClientRects() {
    return [this.getBoundingClientRect()];
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  addEventListener() {}
  removeEventListener() {}
  scrollIntoView() {}
  scrollTo() {}
}

interface Slot {
  state?: unknown;
  set?: (next: unknown) => void;
  memo?: unknown;
  deps?: readonly unknown[];
  ready?: boolean;
  effect?: () => Cleanup;
  cleanup?: Cleanup;
}

interface Fiber {
  type: unknown;
  slots: Slot[];
  kids: Map<string, Fiber>;
  seen: number;
  el?: El;
  ref?: unknown;
  dropRef?: Cleanup;
}

interface Node {
  $$typeof?: symbol;
  type?: unknown;
  key?: string | null;
  props?: Props;
  children?: unknown;
}

const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean =>
  !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));

export interface Tree {
  readonly root: El;
  /** Renders again with a new page element, as its parent would. */
  rerender(next: unknown): void;
  /** Lets pending requests, promises and the renders they cause finish. */
  settle(): Promise<void>;
  unmount(): void;
}

/** `asElement` is for components that stand for one HTML element, such as next/link's Link. */
export function mountTree(first: unknown, asElement: Map<unknown, string> = new Map()): Tree {
  let page = first;
  let root = new El("root", null);
  const top: Fiber = { type: "root", slots: [], kids: new Map(), seen: 0 };
  let pass = 0;
  let dirty = false;
  let queued = false;
  let gone = false;
  let layout: Slot[] = [];
  let passive: Slot[] = [];
  let refs: Fiber[] = [];
  // The component being called, its next slot, and the contexts around it.
  let now: Fiber = top;
  let at = 0;
  let around: Contexts = new Map();

  const schedule = () => {
    if (gone) return;
    dirty = true;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (dirty && !gone) render();
    });
  };

  const slot = (): Slot => {
    now.slots[at] ??= {};
    at += 1;
    return now.slots[at - 1];
  };
  const read = (ctx: { _currentValue?: unknown }): unknown => (around.has(ctx) ? around.get(ctx) : ctx._currentValue);
  const memo = (make: () => unknown, deps?: readonly unknown[]): unknown => {
    const s = slot();
    if (!s.ready || changed(s.deps, deps)) Object.assign(s, { memo: make(), deps, ready: true });
    return s.memo;
  };
  const effect = (list: () => Slot[]) => (run: () => Cleanup, deps?: readonly unknown[]) => {
    const s = slot();
    if (!s.ready || changed(s.deps, deps)) {
      Object.assign(s, { effect: run, deps, ready: true });
      list().push(s);
    }
  };
  const state = (init: unknown, reduce: (value: unknown, action: unknown) => unknown) => {
    const s = slot();
    if (!s.set) {
      s.state = typeof init === "function" ? (init as () => unknown)() : init;
      s.set = (action) => {
        const value = reduce(s.state, action);
        if (Object.is(value, s.state)) return;
        s.state = value;
        schedule();
      };
    }
    return [s.state, s.set];
  };

  const dispatcher: Record<string, unknown> = {
    useState: (init: unknown) => state(init, (value, next) => (typeof next === "function" ? (next as (v: unknown) => unknown)(value) : next)),
    useReducer: (reduce: (v: unknown, a: unknown) => unknown, init: unknown, make?: (v: unknown) => unknown) => state(() => (make ? make(init) : init), reduce),
    useRef: (init: unknown) => memo(() => ({ current: init }), []),
    useMemo: memo,
    useCallback: (fn: unknown, deps?: readonly unknown[]) => memo(() => fn, deps),
    useEffect: effect(() => passive),
    useLayoutEffect: effect(() => layout),
    useInsertionEffect: effect(() => layout),
    useContext: read,
    use: (usable: { _currentValue?: unknown }) => read(usable),
    useId: () => memo(() => `:t${Math.random().toString(36).slice(2)}:`, []),
    useTransition: () => [false, (run: () => void) => run()],
    useDeferredValue: (value: unknown) => value,
    useDebugValue() {},
    useSyncExternalStore(subscribe: (tell: () => void) => () => void, get: () => unknown) {
      const s = slot();
      s.memo = get;
      s.state = get();
      if (!s.ready || changed(s.deps, [subscribe])) {
        Object.assign(s, { deps: [subscribe], ready: true });
        s.effect = () => subscribe(() => !Object.is((s.memo as () => unknown)(), s.state) && schedule());
        passive.push(s);
      }
      return s.state;
    },
  };
  const guarded = new Proxy(dispatcher, {
    get(target, name) {
      if (name in target) return target[name as string];
      throw new Error(`tree: ${String(name)} is not supported`);
    },
  });

  const close = (fiber: Fiber) => {
    for (const kid of fiber.kids.values()) close(kid);
    for (const s of fiber.slots) if (typeof s.cleanup === "function") s.cleanup();
    setRef(fiber, null);
  };

  const setRef = (fiber: Fiber, next: unknown) => {
    if (fiber.ref === next) return;
    if (typeof fiber.dropRef === "function") fiber.dropRef();
    else if (typeof fiber.ref === "function") (fiber.ref as (el: null) => void)(null);
    else if (fiber.ref) (fiber.ref as { current: unknown }).current = null;
    fiber.dropRef = undefined;
    fiber.ref = next;
    if (typeof next === "function") fiber.dropRef = (next as (el: El | undefined) => Cleanup)(fiber.el);
    else if (next) (next as { current: unknown }).current = fiber.el;
  };

  /** The place a component or element holds, with the state it had there. A different type starts afresh. */
  const place = (parent: Fiber, id: string, type: unknown): Fiber => {
    let fiber = parent.kids.get(id);
    if (fiber && fiber.type !== type) {
      close(fiber);
      fiber = undefined;
    }
    if (!fiber) {
      fiber = { type, slots: [], kids: new Map(), seen: pass };
      parent.kids.set(id, fiber);
    }
    fiber.seen = pass;
    return fiber;
  };

  const walk = (item: unknown, parent: Fiber, id: string, ctx: Contexts, into: El): void => {
    if (item == null || typeof item === "boolean") return;
    if (typeof item === "string" || typeof item === "number") {
      into.children.push(String(item));
      return;
    }
    if (Array.isArray(item)) {
      item.forEach((child, i) => walk(child, parent, `${id}/${(child as Node | null)?.key ?? i}`, ctx, into));
      return;
    }
    const node = item as Node;
    const props = node.props ?? {};
    const here = `${id}#${node.key ?? ""}`;
    if (node.$$typeof === PORTAL) return walk(node.children, parent, `${here}/portal`, ctx, into);

    let { type } = node;
    if (PASS_THROUGH.has(type)) return walk(props.children, parent, `${here}/in`, ctx, into);
    while ((type as Node)?.$$typeof === MEMO) type = (type as Node).type;
    const kind = (type as Node)?.$$typeof;
    if (kind === CONTEXT) return walk(props.children, parent, `${here}/ctx`, new Map(ctx).set(type, props.value), into);
    if (kind === CONSUMER) {
      around = ctx;
      const value = read((type as { _context: object })._context);
      return walk((props.children as (v: unknown) => unknown)(value), parent, `${here}/use`, ctx, into);
    }

    const tag = typeof type === "string" ? type : asElement.get(type);
    const fiber = place(parent, here, type);
    if (tag) {
      fiber.el ??= new El(tag, into);
      Object.assign(fiber.el, { props, parent: into, children: [] });
      into.children.push(fiber.el);
      refs.push(fiber);
      return walk(props.children, fiber, "in", ctx, fiber.el);
    }

    const call = kind === FORWARD_REF ? (p: Props) => (type as unknown as { render: (p: Props, ref: unknown) => unknown }).render(p, p.ref ?? null) : (type as (p: Props) => unknown);
    if (typeof call !== "function") throw new Error(`tree: can't render ${String(kind ?? type)}`);
    const before = { now, at, around, H: internals.H };
    [now, at, around] = [fiber, 0, ctx];
    internals.H = guarded;
    let result: unknown;
    try {
      result = call(props);
    } finally {
      ({ now, at, around } = before);
      internals.H = before.H;
    }
    walk(result, fiber, "out", ctx, into);
  };

  const sweep = (fiber: Fiber) => {
    for (const [id, kid] of fiber.kids) {
      if (kid.seen === pass) sweep(kid);
      else {
        close(kid);
        fiber.kids.delete(id);
      }
    }
  };

  function render() {
    for (let again = 0; ; again += 1) {
      if (again > 50) throw new Error("tree: the page keeps changing its own state");
      dirty = false;
      pass += 1;
      [layout, passive, refs] = [[], [], []];
      root = new El("root", null);
      walk(page, top, "page", new Map(), root);
      sweep(top);
      for (const fiber of refs) setRef(fiber, fiber.el?.props.ref ?? null);
      // Layout effects first, and each list in the order it was called.
      for (const s of [...layout, ...passive]) {
        if (typeof s.cleanup === "function") s.cleanup();
        s.cleanup = s.effect?.();
      }
      if (!dirty || gone) return;
    }
  }

  render();
  return {
    get root() {
      return root;
    },
    rerender(next) {
      page = next;
      render();
    },
    async settle() {
      for (let i = 0; i < 25; i += 1) await new Promise((resolve) => setImmediate(resolve));
    },
    unmount() {
      gone = true;
      close(top);
    },
  };
}

/** Sends an event from an element up through its parents, as React does, until something stops it. */
export function fire(el: El, handler: string, init: Record<string, unknown> = {}): void {
  let stopped = false;
  const event = {
    target: el,
    currentTarget: el,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    ...init,
  };
  for (let node: El | null = el; node && !stopped; node = node.parent) {
    event.currentTarget = node;
    const run = node.props[handler];
    if (typeof run === "function") (run as (e: unknown) => void)(event);
  }
}
