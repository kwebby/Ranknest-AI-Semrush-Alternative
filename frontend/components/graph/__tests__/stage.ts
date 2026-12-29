/**
 * A stand-in browser for the graph engine: a canvas that records what's drawn, and a clock and
 * animation frames that the test moves by hand. The engine itself runs unchanged.
 */
import { createEngine, type Engine } from "../engine";
import { createReadings, type GraphMotion, type Readings } from "../motion";
import type { ForceGraphProps, GraphLink, GraphNode } from "../types";

export interface Line {
  from: [number, number];
  to: [number, number];
  alpha: number;
  width: number;
}
interface Frame {
  /** Every straight line in the last frame, in the units of the transform it was drawn under. */
  lines: Line[];
  /** The centre of every node shape filled in the last frame. */
  fills: [number, number][];
  texts: string[];
  /** Every call that made the last frame, images and transforms included, with the opacity and colours it used. */
  calls: string[];
}

type Listener = (e: unknown) => void;

export interface Stage {
  engine: Engine;
  props: { current: ForceGraphProps };
  motion: { current: GraphMotion };
  readings: Readings;
  /** Runs this many animation frames, one every `ms` milliseconds (60 a second if left out). */
  frames(n: number, ms?: number): void;
  /** Whether the engine has asked for another frame. */
  awake(): boolean;
  /** Draws one more frame and returns what was on it. */
  draw(): Frame;
  /** How many times the canvas has been cleared: once for every frame drawn. */
  drawn(): number;
  setMotion(patch: Partial<GraphMotion>): void;
  setHidden(hidden: boolean): void;
  setOnScreen(on: boolean): void;
  setReduced(on: boolean): void;
  key(key: string): void;
  done(): void;
}

const MOTION: GraphMotion = { play: true, speed: 1, signals: false, lean: false, labels: true, cloud: true };

export function stage(options: { props?: Partial<ForceGraphProps>; motion?: Partial<GraphMotion>; reduced?: boolean } = {}): Stage {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  const put = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(g, name));
    Object.defineProperty(g, name, { value, configurable: true, writable: true });
  };

  let now = 1000;
  const realNow = performance.now.bind(performance);
  performance.now = () => now;
  let next: ((t: number) => void) | null = null;
  let ids = 0;
  put("requestAnimationFrame", (fn: (t: number) => void) => {
    next = fn;
    ids += 1;
    return ids;
  });
  put("cancelAnimationFrame", () => {
    next = null;
  });

  let frame: Frame = { lines: [], fills: [], texts: [], calls: [] };
  let clears = 0;
  let path: (["M" | "L", number, number] | ["A", number, number])[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1, lineWidth: 1 };
  const draw: Record<string, unknown> = {
    clearRect() {
      clears += 1;
      frame = { lines: [], fills: [], texts: [], calls: [] };
    },
    beginPath() {
      path = [];
    },
    moveTo: (x: number, y: number) => void path.push(["M", x, y]),
    lineTo: (x: number, y: number) => void path.push(["L", x, y]),
    arc: (x: number, y: number, r: number) => {
      if (!(r >= 0)) throw new Error(`arc() with radius ${r}`);
      path.push(["A", x, y]);
    },
    roundRect: (x: number, y: number, w: number, h: number) => void path.push(["A", x + w / 2, y + h / 2]),
    stroke() {
      for (let i = 1; i < path.length; i += 1) {
        const [a, b] = [path[i - 1], path[i]];
        if (a[0] === "M" && b[0] === "L") frame.lines.push({ from: [a[1], a[2]], to: [b[1], b[2]], alpha: state.globalAlpha as number, width: state.lineWidth as number });
      }
    },
    fill() {
      for (const step of path) if (step[0] === "A") frame.fills.push([step[1], step[2]]);
    },
    fillText: (text: string) => void frame.texts.push(text),
    measureText: (text: string) => ({ width: text.length * 6 }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  const ctx = new Proxy(draw, {
    get: (t, name: string) => {
      if (name in state) return state[name];
      const call = (name in t ? t[name] : () => undefined) as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        const out = call(...args);
        const given = args.map((a) => (typeof a === "number" || typeof a === "string" ? a : "*")).join(",");
        frame.calls.push(`${name}(${given}) ${String(state.globalAlpha)} ${String(state.fillStyle)} ${String(state.strokeStyle)} ${String(state.lineWidth)}`);
        return out;
      };
    },
    set: (_t, name: string, value) => {
      state[name] = value;
      return true;
    },
  });

  const listeners = new Map<string, Listener>();
  const element = () => ({
    style: {} as Record<string, string>,
    width: 0,
    height: 0,
    parentElement: null,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: (type: string, fn: Listener) => void listeners.set(type, fn),
    removeEventListener: (type: string) => void listeners.delete(type),
  });

  let onMedia: Listener | null = null;
  const media = {
    matches: options.reduced ?? false,
    addEventListener: (_type: string, fn: Listener) => {
      onMedia = fn;
    },
    removeEventListener() {},
  };
  put("window", { devicePixelRatio: 1, matchMedia: () => media, addEventListener() {}, removeEventListener() {} });
  let onVisibility: Listener | null = null;
  const doc = {
    hidden: false,
    documentElement: { classList: { contains: () => false } },
    createElement: element,
    addEventListener: (type: string, fn: Listener) => {
      if (type === "visibilitychange") onVisibility = fn;
    },
    removeEventListener() {},
  };
  put("document", doc);
  put("getComputedStyle", () => ({ fontFamily: "Inter", getPropertyValue: (name: string) => (name === "--ink" ? "#111111" : "") }));
  put(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  let onSeen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
  put(
    "IntersectionObserver",
    class {
      constructor(fn: (entries: { isIntersecting: boolean }[]) => void) {
        onSeen = fn;
      }
      observe() {}
      disconnect() {}
    },
  );
  put(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );

  const props = { current: { nodes: [], links: [], colors: {}, live: true, arrows: true, grid: false, selectedId: null, ...options.props } as ForceGraphProps };
  const motion = { current: { ...MOTION, ...options.motion } };
  const readings = createReadings();
  const engine = createEngine({
    canvas: element() as unknown as HTMLCanvasElement,
    tooltip: null,
    props,
    motion,
    readings,
    bar: () => null,
    head: () => null,
    onHoverChange() {},
  });

  let over = false;
  const frames = (n: number, ms = 1000 / 60) => {
    for (let i = 0; i < n; i += 1) {
      now += ms;
      const fn = next;
      next = null;
      fn?.(now);
    }
  };
  return {
    engine,
    props,
    motion,
    readings,
    frames,
    awake: () => next !== null,
    draw() {
      engine.invalidate();
      frames(1);
      return frame;
    },
    drawn: () => clears,
    setMotion(patch) {
      motion.current = { ...motion.current, ...patch };
      engine.motionChanged();
    },
    setHidden(hidden) {
      doc.hidden = hidden;
      onVisibility?.({});
    },
    setOnScreen(on) {
      onSeen?.([{ isIntersecting: on }]);
    },
    setReduced(on) {
      media.matches = on;
      onMedia?.({});
    },
    key(key) {
      listeners.get("keydown")?.({ key, preventDefault() {} });
    },
    done() {
      if (over) return;
      over = true;
      engine.destroy();
      performance.now = realNow;
      for (const [name, was] of saved) {
        if (was) Object.defineProperty(g, name, was as PropertyDescriptor);
        else delete g[name];
      }
    },
  };
}

export const node = (id: string, more: Partial<GraphNode> = {}): GraphNode => ({ id, label: id, group: "g", ...more });
export const link = (source: string, target: string, more: Partial<GraphLink> = {}): GraphLink => ({ source, target, kind: "about", ...more });
export const length = (line: Line): number => Math.hypot(line.to[0] - line.from[0], line.to[1] - line.from[1]);
