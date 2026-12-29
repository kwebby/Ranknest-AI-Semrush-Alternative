// A hook runner for tests that need a hook's or a component's effects to run, with no DOM and no
// test dependency (the repo has neither jsdom nor testing-library). React 19 sends every hook call
// through one dispatcher (ReactSharedInternals.H); this installs its own for the length of one
// render, calls the function, then runs the effects whose dependencies changed, as React commits.
// Because it is the dispatcher, hooks reached through other modules (next/navigation's
// useSearchParams and useRouter, a provider's useContext) land here too. A state change renders
// again on the next microtask, and so does a store change a useSyncExternalStore subscribed to (a
// change made inside an effect renders again before anything else, as in React). Contexts are answered from the map given to mount(), else their
// default. It is not a renderer: child components come back as elements and are never called, so
// render the result with react-dom/server to read it.
import { createRequire } from "node:module";

const react = createRequire(import.meta.url)("react") as {
  __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
};
const internals = react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

type Deps = readonly unknown[] | undefined;
type Cleanup = void | (() => void);
type Context = { _currentValue?: unknown };

interface Slot {
  state?: unknown;
  set?: (next: unknown) => void;
  memo?: unknown;
  deps?: Deps;
  ready?: boolean;
  effect?: () => Cleanup;
  cleanup?: Cleanup;
  due?: boolean;
}

const changed = (a: Deps, b: Deps): boolean =>
  !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));

export interface Mounted<P, R> {
  /** What the last render returned. */
  readonly result: R;
  /** Render again with new props (a parent re-rendering it). */
  rerender(props: P): void;
  /** Let pending fetches, promise chains and the renders they cause finish. */
  settle(): Promise<void>;
  /** Run every effect's cleanup, as React does on unmount. */
  unmount(): void;
}

export function mount<P, R>(fn: (props: P) => R, initial: P, contexts: Map<unknown, unknown> = new Map()): Mounted<P, R> {
  return start(fn, initial, contexts, true);
}

/**
 * One render with no effect run, to read what a component returns: a provider's element names its
 * context (React 19's <Context> is its own Provider), which is how a test reaches a context the
 * module does not export.
 */
export function peek<P, R>(fn: (props: P) => R, props: P): R {
  return start(fn, props, new Map(), false).result;
}

function start<P, R>(fn: (props: P) => R, initial: P, contexts: Map<unknown, unknown>, effects: boolean): Mounted<P, R> {
  const slots: Slot[] = [];
  let props = initial;
  let at = 0;
  let result: R;
  let dirty = false;
  let queued = false;
  let gone = false;

  const slot = (): Slot => (slots[at++] ??= {});
  const read = (ctx: Context): unknown => (contexts.has(ctx) ? contexts.get(ctx) : ctx._currentValue);
  const memo = (make: () => unknown, deps: Deps): unknown => {
    const s = slot();
    if (!s.ready || changed(s.deps, deps)) {
      s.memo = make();
      s.deps = deps;
      s.ready = true;
    }
    return s.memo;
  };
  const effect = (run: () => Cleanup, deps: Deps): void => {
    const s = slot();
    if (!s.ready || changed(s.deps, deps)) {
      s.effect = run;
      s.deps = deps;
      s.ready = true;
      s.due = true;
    }
  };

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

  const dispatcher: Record<string, unknown> = {
    useState(init: unknown) {
      const s = slot();
      if (!s.set) {
        s.state = typeof init === "function" ? (init as () => unknown)() : init;
        s.set = (next) => {
          const value = typeof next === "function" ? (next as (v: unknown) => unknown)(s.state) : next;
          if (Object.is(value, s.state)) return;
          s.state = value;
          schedule();
        };
      }
      return [s.state, s.set];
    },
    useRef(init: unknown) {
      const s = slot();
      if (!s.ready) {
        s.memo = { current: init };
        s.ready = true;
      }
      return s.memo;
    },
    useMemo: memo,
    useCallback: (cb: unknown, deps: Deps) => memo(() => cb, deps),
    useEffect: effect,
    useLayoutEffect: effect,
    useInsertionEffect: effect,
    useContext: read,
    use(usable: unknown) {
      if (usable && typeof usable === "object" && "_currentValue" in usable) return read(usable as Context);
      throw new Error("hookRunner: use() of a promise is not supported");
    },
    useId() {
      const s = slot();
      if (!s.ready) {
        s.memo = `:t${at}:`;
        s.ready = true;
      }
      return s.memo;
    },
    // As React does: read the snapshot every render, subscribe after the commit (again when the
    // subscribe function changes), and render again when a change event brings a different
    // snapshot (Object.is). Unmounting unsubscribes.
    useSyncExternalStore(subscribe: (onChange: () => void) => () => void, get: () => unknown) {
      const s = slot();
      s.memo = get;
      s.state = get();
      if (!s.ready || changed(s.deps, [subscribe])) {
        s.deps = [subscribe];
        s.ready = true;
        s.due = true;
        s.effect = () =>
          subscribe(() => {
            if (!Object.is((s.memo as () => unknown)(), s.state)) schedule();
          });
      }
      return s.state;
    },
    useDebugValue: () => {},
  };
  const guarded = new Proxy(dispatcher, {
    get(target, name) {
      if (name in target) return target[name as string];
      throw new Error(`hookRunner: ${String(name)} is not supported`);
    },
  });

  function render() {
    dirty = false;
    at = 0;
    const before = internals.H;
    internals.H = guarded;
    try {
      result = fn(props);
    } finally {
      internals.H = before;
    }
    if (!effects) return;
    for (const s of slots) {
      if (!s.due || !s.effect) continue;
      s.due = false;
      if (typeof s.cleanup === "function") s.cleanup();
      s.cleanup = s.effect();
    }
    // A state set inside an effect renders again before anything else runs, as in React.
    if (dirty && !gone) render();
  }

  render();
  return {
    get result() {
      return result;
    },
    rerender(next: P) {
      props = next;
      render();
    },
    async settle() {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    },
    unmount() {
      gone = true;
      for (const s of slots) if (typeof s.cleanup === "function") s.cleanup();
    },
  };
}
