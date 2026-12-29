/**
 * The live graph engine behind <ForceGraph>: d3-force physics + a Canvas 2D renderer +
 * pointer interaction, all driven from one requestAnimationFrame clock.
 *
 * WHY a plain factory and not hooks: the frame loop runs 60 times a second and reads the
 * latest props every frame. Written as React state/closures it would either re-render the
 * component per frame or read props captured three renders ago. Here the component hands
 * over `{ current }` boxes (its props, and the person's animation choices) that it refreshes
 * on every render, and the engine reads through them, so there is exactly one place that can
 * go stale, and it can't.
 *
 * WHY we tick d3 ourselves: forceSimulation starts its own d3-timer. That timer and our rAF
 * would be two clocks, so a frame could render half-way between ticks or twice on one. We
 * stop d3's timer immediately and call `simulation.tick()` from the frame, at a fixed 60 Hz
 * step (a 120 Hz display must not run the physics twice as fast). Nodes are drawn between
 * their last two positions, so half speed and fast displays stay smooth.
 *
 * Two clocks:
 *   - `vt` is the animation's own. It follows the chosen speed and stops when paused, and
 *     everything that moves by itself (growth, signals, breathing, flashes) is timed by it;
 *   - real time is for what answers the person: the camera, and nodes turning solid.
 *
 * When nothing may move (paused, or the computer asks for reduced motion) the layout is
 * worked out off-screen, a slice at a time, and only its result is drawn.
 *
 * Performance shape (~2,000 nodes / 5,000 links):
 *  - links are bucketed by colour × alpha × width and each bucket is ONE path / ONE stroke;
 *  - nodes are bucketed by colour × alpha and filled as one path per bucket;
 *  - glows and puffs are sprite blits (see sprites.ts), never shadowBlur;
 *  - labels are drawn in screen space, skipped when illegible, capped at 250 per frame;
 *  - nothing is redrawn while the scene is still (paused, reduced motion, no pointer);
 *  - the loop stops entirely when the tab is hidden or the canvas is scrolled out of view.
 *
 * Coordinates: the simulation works in "world" units centred on (0, 0). The camera maps
 * world → CSS pixels as `screen = world * k + t`; the backing store adds devicePixelRatio.
 */

import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { buildGrowth, countAtDay, countAtProgress, dayAtProgress, type Growth } from "./growth";
import type { GraphMotion, Readings } from "./motion";
import type { ForceGraphProps, GraphHover, GraphLink, GraphNeighbor, GraphNode } from "./types";
import { PUFF_VARIANTS, cloudSprite, glowSprite } from "./sprites";

export interface SimNode extends SimulationNodeDatum {
  id: string;
  data: GraphNode;
  r: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Where it was before the last physics step, for drawing in between. */
  ox: number;
  oy: number;
  deg: number;
  text: string;
  square: boolean;
  /** Which of the puff patterns it has. */
  puff: number;
  /** false: in the layout but not shown (the timeline, while nothing may move). */
  on: boolean;
  /** Animation time when the grow-in started; 0 = no animation. */
  born: number;
  /** Animation time of the last signal's arrival. */
  fire: number;
  /** Animation time when a search or a jump found it; 0 = none. */
  scan: number;
  /** Smoothed pointer-sensor intensity, 0..1. */
  glow: number;
  /** Cloud mode: how condensed this node is, 0 = puff, 1 = solid disc. Smoothed. */
  solid: number;
  phx: number;
  phy: number;
  wx: number;
  wy: number;
  /* per-frame scratch, written by the node pass and read by the link/label passes */
  px: number;
  py: number;
  color: string;
  vs: number;
  va: number;
  /** Not drawn at all: hidden by the timeline, or still finding its place off-screen. */
  out: boolean;
  /** Drawn, and in view. */
  vis: boolean;
  /** Measured label width in px at the normal weight; 0 = not measured yet. */
  tw: number;
}

export interface SimLink extends SimulationLinkDatum<SimNode> {
  source: SimNode;
  target: SimNode;
  key: string;
  data: GraphLink;
  w: number;
  born: number;
  /**
   * While it grows: start from the target end (the target was already there and the source is the
   * newcomer). It must be switched off once the link has grown (see `grown`).
   */
  fromTarget: boolean;
  alive: boolean;
}

interface Pulse {
  link: SimLink;
  reverse: boolean;
  t0: number;
  dur: number;
}

interface Ripple {
  node: SimNode;
  t0: number;
}

interface Bucket {
  color: string;
  a: number;
  w: number;
  pts: number[];
  n: number;
}

type Gesture =
  | { kind: "node"; node: SimNode; ox: number; oy: number; sx0: number; sy0: number; moved: boolean }
  | { kind: "pan"; tx0: number; ty0: number; sx0: number; sy0: number; moved: boolean }
  | { kind: "pinch"; d0: number; k0: number; wx: number; wy: number };

/** The design's colours as a canvas needs them: real values, read again when the theme changes. */
interface Theme {
  dark: boolean;
  bg: string;
  panel: string;
  line: string;
  ink: string;
  ink2: string;
  ink3: string;
  acc: string;
  found: string;
  mono: string;
}

const K_MIN = 0.08;
const K_MAX = 6;
const SENSOR_R = 120;
const MAX_PULSES = 48;
const MAX_LABELS = 250;
const GROW_MS = 700;
const RIPPLE_MS = 950;
const FIRE_MS = 380;
const SCAN_MS = 1100;
const REPLAY_MS = 16000;
/** During a replay, new nodes join at most this often. */
const REPLAY_STEP_MS = 90;
const BORN_WINDOW_MS = 3000;
const STEP_MS = 1000 / 60;
const LIFE_TARGET = 0.015;
const DRAG_TARGET = 0.25;
const PULL = 0.045;
const FALLBACK_COLOR = "var(--ink3)";
const TAU = Math.PI * 2;
/* cloud mode */
/** Drawn puff radius as a multiple of the node radius. */
const PUFF = 2.3;
/** Collision radius multiple: a little under the puff, so neighbouring puffs overlap into one haze. */
const PUFF_COLLIDE = 1.75;
/** How visible an idle puff is. */
const PUFF_ALPHA_LIGHT = 0.62;
const PUFF_ALPHA_DARK = 0.55;
const SOLID_MS = 180;
/** Connections listed in the tooltip. */
const MAX_NEIGHBORS = 8;
/** Below this, an off-screen layout counts as settled. */
const SETTLED = 0.01;
/** Narrower or shorter than this, the grid has no rulers. */
const RULERS_W = 620;
const RULERS_H = 300;
/** With less room than this between the legend and the panel, the readings are left out. */
const ROOMY = 530;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);
const radiusOf = (size?: number) => 3.5 + 5.5 * Math.sqrt(Math.max(0, Number.isFinite(size) ? (size as number) : 1));
const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const u = t - 1;
  return 1 + (c1 + 1) * u * u * u + c1 * u * u;
};
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/**
 * A link has finished growing. From now on it runs source → target like any other.
 *
 * `fromTarget` used to stay set. A highlighted directed link stops its line short of the arrowhead
 * at the TARGET end, so one still drawn from that end went from the target to the target: the line
 * vanished and only the arrowhead was left.
 */
const grown = (l: SimLink) => {
  l.born = 0;
  l.fromTarget = false;
};

export interface EngineOptions {
  canvas: HTMLCanvasElement;
  tooltip: HTMLDivElement | null;
  props: { current: ForceGraphProps };
  /** The person's animation choices. */
  motion: { current: GraphMotion };
  /** What the controls show. The engine writes it up to four times a second. */
  readings: Readings;
  /** The control bar, which the graph stays clear of. */
  bar: () => HTMLElement | null;
  /** The timeline's playhead, moved on every frame of a replay. */
  head: () => HTMLElement | null;
  onHoverChange: (hover: GraphHover | null) => void;
}

export interface Engine {
  sync(nodes: GraphNode[], links: GraphLink[]): void;
  reforce(): void;
  invalidate(): void;
  /** The person changed an animation choice. */
  motionChanged(): void;
  zoomToFit(durationMs?: number): void;
  fitWhenSettled(): void;
  zoomBy(factor: number): void;
  focusNode(id: string, zoom?: number): void;
  toPNG(): string | null;
  reheat(alpha?: number): void;
  /** Grow the graph again from the first node, in date order. */
  replay(): void;
  /** Show the graph as it was on a day (1 is the first). null, or the last day, is now. */
  setDay(day: number | null): void;
  destroy(): void;
}

export function createEngine({ canvas, tooltip, props, motion, readings, bar, head, onHoverChange }: EngineOptions): Engine {
  const ctx = canvas.getContext("2d");
  const mql = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  let destroyed = false;
  let cssW = 0;
  let cssH = 0;
  let dpr = 1;
  let reduced = mql?.matches ?? false;
  let onScreen = true;
  let fontFamily = "ui-sans-serif, system-ui, -apple-system, sans-serif";

  const cam = { k: 1, tx: 0, ty: 0 };
  let camAnim: { fk: number; ftx: number; fty: number; tk: number; ttx: number; tty: number; t0: number; dur: number } | null = null;
  let everSized = false;
  let camTouchedAt = 0;

  /* What the page gave us, and what of it the timeline shows. */
  let allNodes: GraphNode[] = [];
  let allLinks: GraphLink[] = [];
  let growth: Growth | null = null;
  /** How many of the growth order's nodes are shown. null = all of them (now). */
  let cut: number | null = null;
  /** Where the timeline stands, in days. null = now. */
  let day: number | null = null;
  let growing = false;
  let progress = 0;
  let replaySync = 0;

  let nodeMap = new Map<string, SimNode>();
  let nodes: SimNode[] = [];
  let linkMap = new Map<string, SimLink>();
  let links: SimLink[] = [];
  let adj = new Map<string, SimLink[]>();
  let maxR = radiusOf(1);
  let pulseLinks: SimLink[] = [];
  const pulses: Pulse[] = [];
  const ripples: Ripple[] = [];
  /** Real times of the signals sent in the last ten seconds, and when counting began. */
  const sent: number[] = [];
  let sentFrom = 0;
  /** Where nodes were when the timeline took them away while nothing may move. */
  const past = new Map<string, [number, number]>();
  /** The last search, so only new matches get a ring. */
  let found: ReadonlySet<string> | null = null;

  const pointer = { sx: 0, sy: 0, wx: 0, wy: 0, inside: false, moved: false };
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: Gesture | null = null;
  let hoverId: string | null = null;

  let raf = 0;
  let last = 0;
  /** The animation's own clock, in ms. */
  let vt = 1000;
  let acc = 0;
  let stepMs = STEP_MS;
  let pulseAcc = 0;
  let frameMs = STEP_MS;
  let told = -1000;
  let tellTimer: ReturnType<typeof setTimeout> | null = null;
  let dirty = true;
  let animUntil = 0;
  let pendingFit = false;
  /** When the current auto-fit / follow was armed. Any camera input after it cancels both. */
  let fitArmedAt = 0;
  /** Simulation steps taken since the last wholesale sync. The fit fallback counts these, not
   *  wall time: a view that was hidden when its data arrived has simulated nothing yet. */
  let fitTicks = 0;
  /** While > 0, the camera keeps re-fitting the blooming layout until this tick count. */
  let followUntil = 0;
  let nextFollow = 0;
  let readyFired = false;
  /** Whether a graph has been drawn before: the first few nodes of an empty one grow in. */
  let opened = false;
  /** The layout being worked out off-screen because nothing may move. Nodes not in it are held still. */
  let settling: { free: Set<SimNode> | null; until: number } | null = null;
  /** Something was moved by hand while paused: let the layout settle when it plays again. */
  let nudged = false;
  /** Whether the cloud was on when the layout was last spaced. */
  let packed = false;
  /** A wide window gets a wider graph. */
  let stretch = 1;

  const linkBuckets = new Map<string, Bucket>();
  const arrowBuckets = new Map<string, Bucket>();
  const nodeBuckets = new Map<string, Bucket>();
  const outlineBuckets = new Map<string, Bucket>();
  const ringBuckets = new Map<string, Bucket>();
  const dashRingBuckets = new Map<string, Bucket>();
  const dotRingBuckets = new Map<string, Bucket>();
  const labelIdx: SimNode[] = [];
  const labelPrio: number[] = [];
  const labelAlpha: number[] = [];

  /** Whether anything may move by itself. */
  const moving = () => motion.current.play && !reduced;
  const lifeOn = () => !!props.current.live && moving();
  const pulsesOn = () => motion.current.signals && moving();
  const cloudOn = () => motion.current.cloud;
  const sensing = () => motion.current.lean && moving() && pointer.inside && !gesture && nodes.length > 0;
  const zoomScale = () => Math.sqrt(clamp(cam.k, 0.5, 1.6));
  const selectedId = () => {
    const sel = props.current.selectedId ?? null;
    return sel && nodeMap.get(sel)?.on ? sel : null;
  };
  const activeId = () => (hoverId && nodeMap.get(hoverId)?.on ? hoverId : selectedId());

  /* ------------------------------------------------------------------ theme */

  let theme: Theme;
  const resolved = new Map<string, string>();
  const readTheme = () => {
    const css = getComputedStyle(document.documentElement);
    const read = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
    theme = {
      dark: document.documentElement.classList.contains("dark"),
      bg: read("--bg", "#e9ebee"),
      panel: read("--panel", "#ffffff"),
      line: read("--line", "#dadde2"),
      ink: read("--ink", "#17191c"),
      ink2: read("--ink2", "#474d55"),
      ink3: read("--ink3", "#5c636d"),
      acc: read("--acc", "#0f7a43"),
      found: read("--s4", "#eda100"),
      mono: read("--font-mono", "ui-monospace, monospace"),
    };
    resolved.clear();
  };
  /** "var(--s2)" as its value in this theme. Any other colour is used as it is. */
  const value = (color: string): string => {
    const known = resolved.get(color);
    if (known !== undefined) return known;
    const name = /^var\((--[\w-]+)\)$/.exec(color.trim())?.[1];
    const out = (name && getComputedStyle(document.documentElement).getPropertyValue(name).trim()) || (name ? theme.ink3 : color);
    resolved.set(color, out);
    return out;
  };
  const colorOf = (n: SimNode) => value(n.data.color || props.current.colors[n.data.group] || FALLBACK_COLOR);
  readTheme();

  /* ------------------------------------------------------------------ simulation */

  const linkDistance = (l: SimLink) => {
    const d = props.current.linkDistance ?? 70;
    // Heavier links pull their ends closer; a muted link (weight ~0.35) rests a little longer.
    return d * (1.15 - 0.3 * Math.min(l.w, 1.5)) + l.source.r + l.target.r;
  };
  const linkStrength = (l: SimLink) =>
    (1 / Math.max(1, Math.min(l.source.deg, l.target.deg))) * (0.3 + 0.7 * Math.min(l.w, 1));

  const linkForce = forceLink<SimNode, SimLink>([]);
  const manyBody = forceManyBody<SimNode>().theta(0.9).distanceMax(600);
  const pullX = forceX<SimNode>(0).strength(PULL);
  const pullY = forceY<SimNode>(0).strength(PULL);
  const collideRadius = (n: SimNode) => (packed ? n.r * PUFF_COLLIDE + 1 : n.r + 2);
  const collide = forceCollide<SimNode>(collideRadius).iterations(1);

  /** Each node drifts along its own slow ellipse — the "breathing". Ignores alpha on purpose. */
  const lifeForce = () => {
    if (!lifeOn() || settling) return;
    const t = vt / 1000;
    const amp = 0.028;
    for (const n of nodes) {
      if (n.fx != null) continue;
      n.vx += amp * Math.cos(t * n.wx + n.phx);
      n.vy += amp * Math.sin(t * n.wy + n.phy);
    }
  };

  /** The pointer field: nodes near the cursor lean away. */
  const sensorForce = () => {
    if (!sensing() || settling) return;
    const R = SENSOR_R / cam.k;
    const R2 = R * R;
    const push = 0.85 / cam.k;
    const inner = 4 / cam.k;
    for (const n of nodes) {
      if (n.fx != null || n.id === hoverId) continue;
      const dx = n.x - pointer.wx;
      const dy = n.y - pointer.wy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= R2 || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      // Leave the node the cursor is actually on alone, or it would flee every click.
      if (d < n.r + inner) continue;
      const f = (1 - d / R) ** 2 * push;
      n.vx += (dx / d) * f;
      n.vy += (dy / d) * f;
    }
  };

  const sim = forceSimulation<SimNode>([])
    .stop()
    .velocityDecay(0.4)
    .force("link", linkForce)
    .force("charge", manyBody)
    .force("x", pullX)
    .force("y", pullY)
    .force("collide", collide)
    .force("life", lifeForce)
    .force("sensor", sensorForce);

  const applyForceParams = () => {
    packed = cloudOn();
    linkForce.links(links).distance(linkDistance).strength(linkStrength);
    manyBody.strength(props.current.charge ?? -140);
    collide.radius(collideRadius);
    pullX.strength(PULL / stretch);
    pullY.strength(PULL * stretch);
  };

  /** One physics step, remembering where everything was. */
  const tick = () => {
    for (const n of nodes) {
      n.ox = n.x;
      n.oy = n.y;
    }
    sim.tick();
  };

  /** Draw nodes where they are, not between two steps. */
  const snap = () => {
    for (const n of nodes) {
      n.ox = n.x;
      n.oy = n.y;
    }
    acc = 0;
  };

  /**
   * Works the layout out off-screen for up to `budget` ms, and returns whether it's done. With
   * `free`, only those nodes may move (newcomers finding a place around everything else).
   */
  const settleFor = (budget: number): boolean => {
    if (!settling) return true;
    const { free, until } = settling;
    const held: SimNode[] = [];
    if (free) {
      for (const n of nodes) {
        if (free.has(n) || n.fx != null) continue;
        n.fx = n.x;
        n.fy = n.y;
        held.push(n);
      }
    }
    sim.alphaTarget(0);
    const t0 = performance.now();
    do sim.tick();
    while (sim.alpha() > until && performance.now() - t0 < budget);
    for (const n of held) {
      n.fx = null;
      n.fy = null;
    }
    const done = sim.alpha() <= until;
    if (done) {
      settling = null;
      for (const n of nodes) {
        n.vx = 0;
        n.vy = 0;
      }
      sim.alpha(0);
      snap();
    }
    return done;
  };

  /* ------------------------------------------------------------------ camera */

  /** The part of the canvas that the page's own legend, panel and the control bar leave clear. */
  const room = () => {
    const insets = props.current.insets;
    const left = Math.min(Math.max(0, insets?.left ?? 0), cssW * 0.4);
    const right = Math.min(Math.max(0, insets?.right ?? 0), cssW * 0.5);
    const el = bar();
    const bottom = el ? Math.min(el.offsetHeight + 12, cssH * 0.4) : 0;
    // The readings and the zoom buttons.
    const top = props.current.controls === "off" ? 0 : el ? 50 : 0;
    return { left, top, w: Math.max(1, cssW - left - right), h: Math.max(1, cssH - top - bottom) };
  };

  const setCam = (k: number, tx: number, ty: number) => {
    cam.k = clamp(Number.isFinite(k) ? k : 1, K_MIN, K_MAX);
    cam.tx = Number.isFinite(tx) ? tx : cssW / 2;
    cam.ty = Number.isFinite(ty) ? ty : cssH / 2;
    dirty = true;
  };

  const animateCam = (k: number, tx: number, ty: number, dur: number) => {
    if (dur <= 0 || reduced || !running()) {
      camAnim = null;
      setCam(k, tx, ty);
      kick();
      tellSoon();
      return;
    }
    camAnim = { fk: cam.k, ftx: cam.tx, fty: cam.ty, tk: clamp(k, K_MIN, K_MAX), ttx: tx, tty: ty, t0: performance.now(), dur };
    kick();
  };

  const zoomAt = (sx: number, sy: number, k: number) => {
    const nk = clamp(k, K_MIN, K_MAX);
    const wx = (sx - cam.tx) / cam.k;
    const wy = (sy - cam.ty) / cam.k;
    camAnim = null;
    camTouchedAt = performance.now();
    setCam(nk, sx - wx * nk, sy - wy * nk);
    kick();
  };

  /** `slack` under 1 leaves room around the graph, for nodes that are still spreading out. */
  const zoomToFit = (durationMs = 600, slack = 1) => {
    if (!nodes.length || cssW < 2 || cssH < 2) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of nodes) {
      if (!n.on || !Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
      x0 = Math.min(x0, n.x - n.r);
      y0 = Math.min(y0, n.y - n.r);
      x1 = Math.max(x1, n.x + n.r);
      y1 = Math.max(y1, n.y + n.r);
    }
    if (!Number.isFinite(x0)) return;
    const { left, top, w, h } = room();
    const pad = Math.min(48, Math.min(w, h) * 0.12);
    const bw = Math.max(x1 - x0, 1);
    const bh = Math.max(y1 - y0, 1);
    // A single node or a tight cluster shouldn't blow up to 6×; 2.4 still reads as "close".
    const k = clamp(Math.min((w - pad * 2) / bw, (h - pad * 2 - 18) / bh) * slack, K_MIN, slack < 1 ? 1.3 : 2.4);
    const tx = left + w / 2 - ((x0 + x1) / 2) * k;
    const ty = top + (h - 18) / 2 - ((y0 + y1) / 2) * k;
    // A view that is already right stays where it is.
    if (durationMs > 0 && !camAnim && Math.abs(k / cam.k - 1) < 0.012 && Math.hypot(tx - cam.tx, ty - cam.ty) < 5) return;
    animateCam(k, tx, ty, durationMs);
  };

  const focusNode = (id: string, zoom?: number) => {
    // Asked for by name while the timeline shows an earlier day: go back to now first.
    if (cut !== null && !nodeMap.get(id)?.on && allNodes.some((n) => n.id === id)) setDay(null);
    const n = nodeMap.get(id);
    if (!n || !n.on || cssW < 2) return;
    if (settling) settleFor(Infinity);
    const { left, top, w, h } = room();
    const k = clamp(zoom ?? Math.max(cam.k, 1.8), K_MIN, K_MAX);
    if (moving()) n.scan = vt;
    camTouchedAt = performance.now();
    animateCam(k, left + w / 2 - n.x * k, top + h / 2 - n.y * k, 650);
  };

  /* ------------------------------------------------------------------ data sync */

  const makeNode = (g: GraphNode): SimNode => {
    const h = hash(g.id);
    const h2 = hash(g.id + "~");
    return {
      id: g.id,
      data: g,
      r: radiusOf(g.size),
      x: NaN,
      y: NaN,
      vx: 0,
      vy: 0,
      ox: NaN,
      oy: NaN,
      deg: 0,
      text: truncate(g.label || g.id, 32),
      square: g.shape === "square",
      puff: h % PUFF_VARIANTS,
      on: true,
      born: 0,
      fire: 0,
      scan: 0,
      glow: 0,
      solid: 0,
      phx: ((h & 0xffff) / 0xffff) * TAU,
      phy: ((h2 & 0xffff) / 0xffff) * TAU,
      // Periods between 6 and 14 seconds, different per axis so the path is an ellipse-ish drift.
      wx: TAU / (6 + (((h >>> 16) & 0xff) / 0xff) * 8),
      wy: TAU / (6 + (((h2 >>> 16) & 0xff) / 0xff) * 8),
      px: 0,
      py: 0,
      color: "",
      vs: 1,
      va: 1,
      out: false,
      vis: true,
      tw: 0,
    };
  };

  /** New data from the page. Everything that stays keeps its place. */
  const sync = (nodesIn: GraphNode[], linksIn: GraphLink[]) => {
    if (destroyed) return;
    allNodes = nodesIn;
    allLinks = linksIn;
    growth = buildGrowth(allNodes);
    if (!growth || (day !== null && !growing && day >= growth.span.days)) {
      growing = false;
      day = null;
      cut = null;
    } else if (growing) cut = countAtProgress(growth, progress);
    else if (day !== null) cut = countAtDay(growth, day);
    apply(false);
    tellSoon();
  };

  /**
   * Brings the drawn graph in line with the data and the timeline. `grow` is for the timeline: it
   * changes the graph in place, however much of it comes or goes.
   */
  const apply = (grow: boolean) => {
    const wall = Date.now();
    // While nothing may move, changes just appear: nothing grows in, and what's there stays put.
    const quiet = !moving();
    const there = cut !== null && growth ? new Set(growth.ids.slice(0, cut)) : null;
    // With reduced motion everything keeps its place, and the timeline only shows and hides.
    const nodesIn = there && !reduced ? allNodes.filter((n) => n && there.has(n.id)) : allNodes;
    const prevCount = nodes.length;
    const nextMap = new Map<string, SimNode>();
    const fresh: SimNode[] = [];
    let kept = 0;
    let radiusChanged = false;
    let weightChanged = false;
    for (const g of nodesIn) {
      if (!g || typeof g.id !== "string" || nextMap.has(g.id)) continue;
      let n = nodeMap.get(g.id);
      if (n) {
        kept++;
        if (n.data !== g) {
          const r = radiusOf(g.size);
          if (r !== n.r) radiusChanged = true;
          n.r = r;
          n.data = g;
          n.text = truncate(g.label || g.id, 32);
          n.square = g.shape === "square";
          n.tw = 0;
        }
      } else {
        n = makeNode(g);
        fresh.push(n);
      }
      n.on = !there || there.has(g.id);
      nextMap.set(g.id, n);
    }
    const removed = prevCount - kept;
    // "Wholesale" = most of what was on screen is gone: a new dataset, not a graph growing. The
    // first few nodes of a graph that opened empty grow in too.
    const wholesale = !grow && (prevCount === 0 ? !opened || nextMap.size > 40 : kept < prevCount * 0.35);
    opened = true;

    const nextLinkMap = new Map<string, SimLink>();
    const nextLinks: SimLink[] = [];
    const nextAdj = new Map<string, SimLink[]>();
    let addedLinks = 0;
    const freshSet = new Set(fresh);
    for (const l of allLinks) {
      if (!l) continue;
      const s = nextMap.get(l.source);
      const t = nextMap.get(l.target);
      // A link to a node we don't have would put NaN into the physics — drop it.
      if (!s || !t || s === t) continue;
      const key = `${l.source}\u0001${l.target}\u0001${l.kind ?? ""}`;
      if (nextLinkMap.has(key)) continue;
      const w = Number.isFinite(l.weight) ? Math.max(0, l.weight as number) : 1;
      let sl = linkMap.get(key);
      if (sl) {
        if (sl.w !== w) weightChanged = true;
        sl.data = l;
        sl.w = w;
        sl.source = s;
        sl.target = t;
      } else {
        addedLinks++;
        sl = { key, data: l, source: s, target: t, w, born: 0, fromTarget: false, alive: true };
        if (!wholesale && !quiet && (freshSet.has(s) || freshSet.has(t))) {
          sl.born = vt;
          sl.fromTarget = freshSet.has(s) && !freshSet.has(t);
        }
      }
      sl.alive = true;
      nextLinkMap.set(key, sl);
      nextLinks.push(sl);
      (nextAdj.get(s.id) ?? nextAdj.set(s.id, []).get(s.id)!).push(sl);
      (nextAdj.get(t.id) ?? nextAdj.set(t.id, []).get(t.id)!).push(sl);
    }
    let removedLinks = 0;
    for (const [key, sl] of linkMap) {
      if (!nextLinkMap.has(key)) {
        sl.alive = false;
        removedLinks++;
      }
    }
    // Until it plays again, a node the timeline takes away comes back to the same place.
    if (quiet) {
      for (const [id, n] of nodeMap) if (!nextMap.has(id) && Number.isFinite(n.x)) past.set(id, [n.x, n.y]);
    } else past.clear();

    const structural = fresh.length > 0 || removed > 0 || addedLinks > 0 || removedLinks > 0;
    nodeMap = nextMap;
    linkMap = nextLinkMap;
    adj = nextAdj;
    if (!structural && !radiusChanged) {
      // Same graph re-sent (the Brain polls): refresh data refs only, leave the physics alone.
      links = nextLinks;
      nodes = [...nextMap.values()];
      // forceLink caches distance/strength at initialisation, so a re-weighted link needs a
      // re-apply to be felt — but it is not a reason to reheat.
      if (weightChanged) applyForceParams();
      if (hoverId && !nodeMap.get(hoverId)?.on) setHover(null);
      else refreshHoverData();
      dirty = true;
      kick();
      return;
    }

    nodes = [...nextMap.values()];
    links = nextLinks;
    let mr = 0;
    for (const n of nodes) {
      n.deg = 0;
      mr = Math.max(mr, n.r);
    }
    maxR = mr || radiusOf(1);
    for (const l of links) {
      l.source.deg++;
      l.target.deg++;
    }
    pulseLinks = links.filter((l) => !l.data.muted);
    if (!pulseLinks.length) pulseLinks = links;

    /** Newcomers with no place of their own yet. */
    const unplaced = new Set(fresh);
    if (fresh.length && !wholesale) {
      let cx = 0;
      let cy = 0;
      let c = 0;
      for (const n of nodes) {
        if (Number.isFinite(n.x)) {
          cx += n.x;
          cy += n.y;
          c++;
        }
      }
      if (c) {
        cx /= c;
        cy /= c;
      }
      // In order, so a chain of newcomers sprouts outward from the first one placed.
      for (const n of fresh) {
        const was = quiet ? past.get(n.id) : undefined;
        if (was) {
          [n.x, n.y] = was;
          unplaced.delete(n);
          continue;
        }
        let anchor: SimNode | null = null;
        for (const l of adj.get(n.id) ?? []) {
          const o = l.source === n ? l.target : l.source;
          if (Number.isFinite(o.x)) {
            anchor = o;
            break;
          }
        }
        const a = Math.random() * TAU;
        const d = anchor ? anchor.r + 4 + Math.random() * 8 : c ? 10 + Math.random() * 30 : 0;
        n.x = (anchor ? anchor.x : cx) + Math.cos(a) * d;
        n.y = (anchor ? anchor.y : cy) + Math.sin(a) * d;
        c++;
      }
    }

    if (!quiet) {
      const ripple = fresh.length <= 40;
      let order = 0;
      for (const n of fresh) {
        const recentlyBorn = n.data.bornAt != null && wall - n.data.bornAt < BORN_WINDOW_MS;
        if (wholesale && !recentlyBorn) continue;
        // Several at once come out one after another.
        n.born = vt + Math.min(order, 14) * 45;
        order++;
        if (ripple) ripples.push({ node: n, t0: n.born });
      }
      for (const l of links) if (l.born) l.born = Math.max(l.born, l.source.born, l.target.born);
    }

    if (wholesale || !prevCount) {
      const { w, h } = room();
      stretch = h > 1 && w > 1 ? clamp(w / h, 0.6, 2.4) ** 1.1 : 1;
    }
    sim.nodes(nodes);
    applyForceParams();

    if (wholesale) {
      sim.alpha(1);
      pendingFit = true;
      followUntil = 0;
      fitTicks = 0;
      fitArmedAt = performance.now();
      if (quiet) {
        settling = { free: null, until: SETTLED };
        if (settleFor(120)) fitNow();
      } else {
        // Start part-way through spreading out, so the first frame is already a graph.
        settling = null;
        sim.alphaTarget(0);
        const t0 = performance.now();
        for (let i = 0; i < 70 && performance.now() - t0 < 40; i++) sim.tick();
        snap();
        zoomToFit(0);
      }
    } else if (quiet) {
      nudged = true;
      if (unplaced.size && !settling) {
        // Newcomers find their place off-screen, around everything else.
        sim.alpha(0.3);
        settling = { free: unplaced, until: 0.03 };
        settleFor(80);
      }
      snap();
    } else {
      const changed = fresh.length + removed + (addedLinks + removedLinks) * 0.3 + (radiusChanged ? 1 : 0);
      const a = clamp(0.22 + (1.2 * changed) / Math.max(1, nodes.length), 0.22, 0.9);
      sim.alpha(Math.max(sim.alpha(), a));
      for (const n of fresh) {
        n.ox = n.x;
        n.oy = n.y;
      }
      if (grow && !growing && camTouchedAt <= fitArmedAt) {
        followUntil = fitTicks + 300;
        nextFollow = fitTicks + 20;
      }
    }

    // Anything pointing at vanished state goes.
    for (let i = pulses.length - 1; i >= 0; i--) if (!pulses[i].link.alive) pulses.splice(i, 1);
    for (let i = ripples.length - 1; i >= 0; i--) if (!nodeMap.has(ripples[i].node.id)) ripples.splice(i, 1);
    if (hoverId && !nodeMap.get(hoverId)?.on) setHover(null);
    else refreshHoverData();
    if (gesture?.kind === "node" && !nodeMap.has(gesture.node.id)) gesture = null;

    dirty = true;
    kick();
  };

  /** The off-screen layout is done: frame it, unless someone already moved the view. */
  const fitNow = () => {
    if (!pendingFit || cssW < 2 || cssH < 2) return;
    pendingFit = false;
    if (camTouchedAt <= fitArmedAt) zoomToFit(0);
  };

  const reheat = (alpha = 0.6) => {
    if (destroyed) return;
    sim.alpha(clamp(Number.isFinite(alpha) ? alpha : 0.6, 0, 1));
    if (!moving()) nudged = true;
    kick();
  };

  const reforce = () => {
    if (destroyed) return;
    applyForceParams();
    reheat(Math.max(sim.alpha(), 0.3));
  };

  /* ------------------------------------------------------------------ growth timeline */

  function setDay(next: number | null) {
    if (destroyed || !growth) return;
    growing = false;
    if (next === null || !Number.isFinite(next) || next >= growth.span.days) {
      day = null;
      cut = null;
    } else {
      day = Math.max(1, next);
      cut = countAtDay(growth, day);
    }
    apply(true);
    tell();
    kick();
  }

  const replay = () => {
    if (destroyed || !growth || reduced) return;
    growing = true;
    progress = 0;
    replaySync = 0;
    day = 0;
    cut = 0;
    pulses.length = 0;
    ripples.length = 0;
    setHover(null);
    apply(true);
    past.clear();
    settling = null;
    // The camera follows the growth until someone moves it.
    camAnim = null;
    pendingFit = false;
    fitArmedAt = performance.now();
    followUntil = Infinity;
    nextFollow = fitTicks;
    tell();
    kick();
  };

  /** The replay moves on by `step` ms of animation time. */
  const growOn = (step: number, now: number) => {
    if (!growing || !growth) return;
    progress = Math.min(1, progress + step / REPLAY_MS);
    const done = progress >= 1;
    day = done ? null : dayAtProgress(growth, progress);
    const count = countAtProgress(growth, progress);
    if (done || (count !== cut && now - replaySync >= REPLAY_STEP_MS)) {
      replaySync = now;
      cut = done ? null : count;
      apply(true);
    }
    if (done) {
      growing = false;
      followUntil = fitTicks + 300;
      tellSoon();
    }
    const el = head();
    if (el) el.style.left = `${(((day ?? growth.span.days) / growth.span.days) * 100).toFixed(2)}%`;
  };

  /* ------------------------------------------------------------------ readings */

  const tell = () => {
    if (tellTimer) clearTimeout(tellTimer);
    tellTimer = null;
    if (destroyed) return;
    const now = performance.now();
    told = now;
    const live = raf !== 0 && moving();
    let shown = 0;
    for (const n of nodes) if (n.on) shown++;
    let joined = 0;
    for (const l of links) if (l.source.on && l.target.on) joined++;
    const over = clamp(now - sentFrom, 1000, 10000);
    readings.set({
      nodes: shown,
      links: joined,
      zoom: Math.round((camAnim ? camAnim.tk : cam.k) * 100),
      fps: live ? Math.round(1000 / frameMs) : 0,
      signals: live && sentFrom ? Math.round((sent.length * 60000) / over) : 0,
      span: growth?.span ?? null,
      day: day === null ? null : Math.round(day * 100) / 100,
      growing,
      still: reduced,
      wide: cssW - Math.max(props.current.insets?.left ?? 0, props.current.insets?.top ?? 0) - (props.current.insets?.right ?? 0) >= ROOMY,
    });
    if (!live) {
      sentFrom = 0;
      sent.length = 0;
    }
  };
  /** Shortly, and at most four times a second. */
  function tellSoon() {
    if (tellTimer || destroyed) return;
    tellTimer = setTimeout(tell, clamp(250 - (performance.now() - told), 20, 250));
  }

  /* ------------------------------------------------------------------ hover / hit test */

  /**
   * What the tooltip shows for a node: the node, and — when asked for — its connections,
   * one entry per neighbour (the strongest link between the pair names it), real links
   * before boilerplate, bigger nodes first.
   */
  const describe = (n: SimNode): GraphHover => {
    if (!props.current.hoverNeighbors) return { node: n.data, neighbors: [], total: 0 };
    const best = new Map<string, { l: SimLink; o: SimNode }>();
    for (const l of adj.get(n.id) ?? []) {
      const o = l.source === n ? l.target : l.source;
      if (!o.on) continue;
      const prev = best.get(o.id);
      const rank = (x: SimLink) => (x.data.muted ? 0 : 10) + x.w;
      if (!prev || rank(l) > rank(prev.l)) best.set(o.id, { l, o });
    }
    const all = [...best.values()].sort(
      (a, b) => Number(!!a.l.data.muted) - Number(!!b.l.data.muted) || b.o.r - a.o.r || b.l.w - a.l.w,
    );
    const neighbors: GraphNeighbor[] = all.slice(0, MAX_NEIGHBORS).map(({ l, o }) => ({
      node: o.data,
      kind: l.data.kind,
      direction: !l.data.directed ? "both" : l.source === n ? "out" : "in",
    }));
    return { node: n.data, neighbors, total: all.length };
  };

  let tipW = 0;
  let tipH = 0;
  const setHover = (id: string | null) => {
    if (id === hoverId) return;
    hoverId = id;
    dirty = true;
    const n = id ? nodeMap.get(id) : null;
    onHoverChange(n ? describe(n) : null);
    props.current.onHover?.(id);
    tipW = 0;
    if (tooltip && !id) tooltip.style.opacity = "0";
  };

  /** The tooltip holds node data in React state; hand it the fresh object after a sync. */
  const refreshHoverData = () => {
    const n = hoverId ? nodeMap.get(hoverId) : undefined;
    if (n) {
      onHoverChange(describe(n));
      tipW = 0;
    }
  };

  const hitTest = (sx: number, sy: number): SimNode | null => {
    // Nothing is drawn while a whole layout is being worked out off-screen.
    if (settling && !settling.free) return null;
    const wx = (sx - cam.tx) / cam.k;
    const wy = (sy - cam.ty) / cam.k;
    const minHit = 7 / cam.k;
    // A puff is bigger than the disc it condenses into; its dense middle is the target.
    const hr = cloudOn() ? PUFF * 0.8 : 1;
    const slack = 3 / cam.k;
    let best: SimNode | null = null;
    let near = Infinity;
    for (const n of nodes) {
      if (!n.on) continue;
      const dx = n.x - wx;
      const dy = n.y - wy;
      const reach = Math.max(n.r * n.vs * hr + slack, minHit);
      if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= reach && d < near) {
        near = d;
        best = n;
      }
    }
    return best;
  };

  const updateCursor = () => {
    const c = gesture ? "grabbing" : hoverId ? "pointer" : "grab";
    if (canvas.style.cursor !== c) canvas.style.cursor = c;
  };

  /* ------------------------------------------------------------------ signals */

  const spawnPulse = () => {
    if (!pulseLinks.length) return;
    const act = activeId();
    const near = act ? adj.get(act) : undefined;
    let link: SimLink | undefined;
    if (near && near.length && Math.random() < 0.7) {
      link = near[(Math.random() * near.length) | 0];
      // The neighbourhood may be all boilerplate; that's fine, it's what's lit.
    } else {
      link = pulseLinks[(Math.random() * pulseLinks.length) | 0];
    }
    if (!link) return;
    const reverse = !link.data.directed && Math.random() < 0.5;
    pulses.push({ link, reverse, t0: vt, dur: 700 + Math.random() * 500 });
  };

  const signals = (step: number, now: number) => {
    if (pulsesOn() && links.length) {
      if (!sentFrom) sentFrom = now;
      const rate = Math.min(20, 1.5 + links.length * 0.012);
      pulseAcc = Math.min(pulseAcc + (step / 1000) * rate, 3);
      while (pulseAcc >= 1 && pulses.length < MAX_PULSES) {
        pulseAcc -= 1;
        spawnPulse();
        sent.push(now);
      }
      if (pulses.length >= MAX_PULSES) pulseAcc = Math.min(pulseAcc, 1);
      while (sent.length && now - sent[0] > 10000) sent.shift();
    } else {
      pulses.length = 0;
      sent.length = 0;
      sentFrom = 0;
    }
    const physicsAwake = sim.alpha() >= sim.alphaMin() || sim.alphaTarget() > 0;
    for (let i = pulses.length - 1; i >= 0; i--) {
      const pu = pulses[i];
      if (vt - pu.t0 < pu.dur) continue;
      // It arrives: the node flashes and takes a small push.
      const to = pu.reverse ? pu.link.source : pu.link.target;
      const from = pu.reverse ? pu.link.target : pu.link.source;
      to.fire = vt;
      if (physicsAwake && to.fx == null) {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const d = Math.hypot(dx, dy) || 1;
        to.vx += (dx / d) * 0.35;
        to.vy += (dy / d) * 0.35;
      }
      pulses[i] = pulses[pulses.length - 1];
      pulses.pop();
    }
  };

  /* ------------------------------------------------------------------ rendering */

  const bucket = (map: Map<string, Bucket>, color: string, a: number, w: number): Bucket => {
    const aq = Math.round(a * 20);
    const wq = Math.round(w * 4);
    const key = `${color}|${aq}|${wq}`;
    let b = map.get(key);
    if (!b) {
      b = { color, a: aq / 20, w: wq / 4, pts: [], n: 0 };
      map.set(key, b);
    }
    return b;
  };
  const push2 = (b: Bucket, x: number, y: number, u: number, v: number) => {
    const p = b.pts;
    p[b.n] = x;
    p[b.n + 1] = y;
    p[b.n + 2] = u;
    p[b.n + 3] = v;
    b.n += 4;
  };
  // Pruning happens here, once per frame: a bucket that went unused last frame is dropped
  // only when the map has grown large, so ordinary frames reuse every array they built.
  const resetBuckets = (map: Map<string, Bucket>) => {
    const prune = map.size > 256;
    for (const [key, b] of map) {
      if (prune && b.n === 0) map.delete(key);
      else b.n = 0;
    }
  };

  const drawSprite = (color: string, x: number, y: number, R: number, alpha: number) => {
    if (!ctx || alpha <= 0.01 || R <= 0) return;
    const img = glowSprite(color);
    if (!img) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(img, x - R, y - R, R * 2, R * 2);
  };

  /** Adds a node's shape to the current path: a dot, or a square of about the same area. */
  const addShape = (x: number, y: number, r: number, square: boolean) => {
    if (!ctx) return;
    if (!square) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
      return;
    }
    const q = r * 0.87;
    if (typeof ctx.roundRect === "function") ctx.roundRect(x - q, y - q, q * 2, q * 2, q * 0.3);
    else ctx.rect(x - q, y - q, q * 2, q * 2);
  };

  const drawRing = (x: number, y: number, r: number, color: string, alpha: number, width: number) => {
    if (!ctx) return;
    ctx.globalAlpha = clamp01(alpha);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0, r), 0, TAU);
    ctx.stroke();
  };

  /**
   * The instrument grid: fine lines in layout units that move and scale with the view, a cross where
   * the main lines meet, a larger one at the centre the graph is drawn around, and rulers that count
   * from it along the top and left edges.
   */
  const drawGrid = () => {
    if (!ctx) return;
    const { k, tx, ty } = cam;
    const unit = 25 * 2 ** Math.ceil(Math.log2(26 / (25 * k)));
    const step = unit * k;
    const lines = (every: number, alpha: number) => {
      if (!ctx) return;
      const gap = step * every;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (let i = Math.ceil(-tx / gap); tx + i * gap <= cssW; i++) {
        const x = Math.round(tx + i * gap) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, cssH);
      }
      for (let i = Math.ceil(-ty / gap); ty + i * gap <= cssH; i++) {
        const y = Math.round(ty + i * gap) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(cssW, y);
      }
      ctx.stroke();
    };
    ctx.lineCap = "butt";
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.line;
    lines(1, theme.dark ? 0.2 : 0.38);
    lines(4, theme.dark ? 0.5 : 0.85);
    const wide = step * 4;
    const x0 = Math.ceil(-tx / wide);
    const y0 = Math.ceil(-ty / wide);
    ctx.globalAlpha = 0.75;
    ctx.strokeStyle = theme.ink3;
    ctx.beginPath();
    for (let i = x0; tx + i * wide <= cssW; i++) {
      for (let j = y0; ty + j * wide <= cssH; j++) {
        const x = Math.round(tx + i * wide) + 0.5;
        const y = Math.round(ty + j * wide) + 0.5;
        const arm = i === 0 && j === 0 ? 7 : 2.5;
        ctx.moveTo(x - arm, y);
        ctx.lineTo(x + arm, y);
        ctx.moveTo(x, y - arm);
        ctx.lineTo(x, y + arm);
      }
    }
    ctx.stroke();
    if (cssW < RULERS_W || cssH < RULERS_H) return;
    ctx.globalAlpha = 1;
    ctx.fillStyle = theme.ink3;
    ctx.font = `11px ${theme.mono}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (let i = x0; tx + i * wide <= cssW - 28; i++) ctx.fillText(String(Math.round(i * unit * 4)), Math.round(tx + i * wide) + 4, 2);
    ctx.textBaseline = "bottom";
    for (let j = y0; ty + j * wide <= cssH; j++) {
      if (ty + j * wide > 30) ctx.fillText(String(Math.round(j * unit * 4)), 3, Math.round(ty + j * wide) - 1);
    }
  };

  /**
   * Cloud mode's field of puffs, drawn under the solid discs. Three kinds of motion, all
   * cheap per node and all off for reduced motion:
   *   - breathing: each puff swells and shrinks a few percent on its own period;
   *   - a sensor wave: rings of brightness travel outward from the centre of the brain,
   *     like activity spreading across a scan;
   *   - a slow spin of the filaments, only where a puff is big enough on screen to see it.
   * Puffs near the pointer brighten (the node's `glow`), and a node receiving a signal
   * flares (its `fire`).
   */
  const drawPuffs = (k: number, s: number) => {
    if (!ctx) return;
    const base = theme.dark ? PUFF_ALPHA_DARK : PUFF_ALPHA_LIGHT;
    const t = vt / 1000;
    let visible = 0;
    for (const n of nodes) if (n.vis) visible++;
    const spin = !reduced && visible <= 1500;
    for (const n of nodes) {
      if (!n.vis) continue;
      const fade = 1 - n.solid * 0.8;
      if (fade <= 0.01 || n.va <= 0.01) continue;
      let breathe = 1;
      let wave = 0;
      if (!reduced) {
        breathe = 1 + 0.07 * Math.sin(t * (0.55 + n.wx) + n.phx);
        const w = Math.sin(t * 1.5 - Math.sqrt(n.px * n.px + n.py * n.py) * 0.035);
        wave = w > 0 ? w ** 8 * 0.6 : 0;
      }
      const flare = n.fire ? clamp01(1 - (vt - n.fire) / FIRE_MS) : 0;
      const a = clamp01(base * n.va * fade * (1 + wave + n.glow * 0.9 + flare * 0.8));
      if (a <= 0.01) continue;
      // Never smaller than a few pixels: zoomed out, a puff should still read as haze, not a dot.
      const R = Math.max(n.r * n.vs * PUFF, (6 * n.vs) / k) * breathe * (1 + n.glow * 0.12);
      const img = cloudSprite(n.color, n.puff);
      if (!img) continue;
      ctx.globalAlpha = a;
      if (spin && R * k >= 5) {
        const ang = n.phy + t * 0.08 * (n.phx > Math.PI ? 1 : -1);
        const c = Math.cos(ang) * s * k;
        const si = Math.sin(ang) * s * k;
        ctx.setTransform(c, si, -si, c, s * (n.px * k + cam.tx), s * (n.py * k + cam.ty));
        ctx.drawImage(img, -R, -R, R * 2, R * 2);
      } else {
        if (spin) ctx.setTransform(s * k, 0, 0, s * k, s * cam.tx, s * cam.ty);
        ctx.drawImage(img, n.px - R, n.py - R, R * 2, R * 2);
      }
    }
    ctx.setTransform(s * k, 0, 0, s * k, s * cam.tx, s * cam.ty);
    ctx.globalAlpha = 1;
  };

  const render = (opaque: boolean, dt = STEP_MS) => {
    if (!ctx || cssW < 1 || cssH < 1) return;
    const p = props.current;
    const k = cam.k;
    const zs = zoomScale();
    /** One screen pixel in layout units, a little bigger when zoomed in. */
    const px = zs / k;
    const s = dpr;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const ground = opaque ? value(p.background || "var(--bg)") : p.background ? value(p.background) : null;
    if (ground) {
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (p.grid !== false) drawGrid();
    ctx.globalAlpha = 1;
    if (!nodes.length || (settling && !settling.free)) return;

    const act = activeId();
    const sel = selectedId();
    const hl = p.highlight ?? null;
    const cloud = cloudOn();
    const live = moving();
    let nb: Set<string> | null = null;
    if (act) {
      nb = new Set([act]);
      for (const l of adj.get(act) ?? []) {
        nb.add(l.source.id);
        nb.add(l.target.id);
      }
    }

    // Visible world rectangle, padded so glows and labels at the edge don't pop.
    const pad = (maxR * (cloud ? PUFF + 3 : 3) + 40) / k;
    const vx0 = -cam.tx / k - pad;
    const vy0 = -cam.ty / k - pad;
    const vx1 = (cssW - cam.tx) / k + pad;
    const vy1 = (cssH - cam.ty) / k + pad;

    const sensed = !opaque && sensing();
    const R = SENSOR_R / k;
    const R2 = R * R;
    const smooth = clamp01(dt / 140);
    /** How far the frame is between the last two physics steps. */
    const between = live ? clamp01(acc / stepMs) : 1;
    const waiting = settling?.free ?? null;

    /* node pass: place, scale, alpha, visibility, sensor glow */
    let animating = false;
    for (const n of nodes) {
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) {
        n.x = (Math.random() - 0.5) * 40;
        n.y = (Math.random() - 0.5) * 40;
        n.vx = 0;
        n.vy = 0;
        n.ox = NaN;
      }
      if (!Number.isFinite(n.ox) || !Number.isFinite(n.oy)) {
        n.ox = n.x;
        n.oy = n.y;
      }
      n.px = n.ox + (n.x - n.ox) * between;
      n.py = n.oy + (n.y - n.oy) * between;
      n.color = colorOf(n);
      n.out = !n.on || (waiting !== null && waiting.has(n));
      // A still picture has no half-finished growth or flash in it.
      if (!live) n.fire = 0;
      let vs = 1;
      let va = 1;
      if (n.born) {
        const t = (vt - n.born) / GROW_MS;
        if (t >= 1 || !live) n.born = 0;
        else {
          vs = Math.max(0.01, easeOutBack(clamp01(t)));
          va = clamp01(t * 3);
          animating = true;
        }
      }
      // In a cloud the rest of the brain stays visible as haze behind what is lit.
      if (nb) va *= nb.has(n.id) ? 1 : cloud ? 0.42 : 0.12;
      if (hl) va *= hl.has(n.id) ? 1 : cloud ? 0.35 : 0.2;
      const want = !cloud || (nb && nb.has(n.id)) || (hl && hl.has(n.id)) || n.id === sel ? 1 : 0;
      if (n.solid !== want) {
        if (opaque || reduced) n.solid = want;
        else {
          const step = dt / SOLID_MS;
          n.solid = want > n.solid ? Math.min(want, n.solid + step) : Math.max(want, n.solid - step);
          animating = true;
        }
      }
      n.vs = vs;
      n.va = va;
      n.vis = !n.out && n.px >= vx0 && n.px <= vx1 && n.py >= vy0 && n.py <= vy1;
      let target = 0;
      if (sensed) {
        const dx = n.px - pointer.wx;
        const dy = n.py - pointer.wy;
        const d2 = dx * dx + dy * dy;
        if (d2 < R2) target = (1 - Math.sqrt(d2) / R) ** 2;
      }
      if (target > 0 || n.glow > 0.004) {
        n.glow = reduced ? 0 : n.glow + (target - n.glow) * smooth;
        if (n.glow < 0.004 && target === 0) n.glow = 0;
        else animating = true;
      }
    }

    /* cursor aura (screen space) */
    if (sensed) drawSprite(theme.acc, pointer.sx, pointer.sy, SENSOR_R, theme.dark ? 0.1 : 0.08);

    ctx.setTransform(s * k, 0, 0, s * k, s * cam.tx, s * cam.ty);

    /* links */
    resetBuckets(linkBuckets);
    resetBuckets(arrowBuckets);
    const arrows = !!p.arrows;
    const lc = p.linkColors;
    // Thousands of idle links at full strength would be a mat. The more there are, the fainter each one is.
    const thin = clamp(Math.sqrt(1200 / Math.max(1, links.length)), 0.35, 1);
    for (const l of links) {
      const a0 = l.source;
      const b0 = l.target;
      if (a0.out || b0.out) continue;
      let gp = 1;
      if (l.born) {
        const t = (vt - l.born) / GROW_MS;
        if (t >= 1 || !live) grown(l);
        else {
          gp = easeOutCubic(clamp01(t));
          animating = true;
        }
      }
      if (!a0.vis && !b0.vis) {
        if (Math.max(a0.px, b0.px) < vx0 || Math.min(a0.px, b0.px) > vx1) continue;
        if (Math.max(a0.py, b0.py) < vy0 || Math.min(a0.py, b0.py) > vy1) continue;
      }
      const muted = !!l.data.muted;
      const lit = act != null && (a0.id === act || b0.id === act);
      const w1 = Math.min(l.w, 1);
      let a = cloud ? (muted ? 0.08 : 0.17 + 0.08 * w1) * thin : muted ? 0.16 : 0.2 + 0.25 * w1;
      if (act) a = lit ? (muted ? 0.45 : 0.9) : a * (cloud ? 0.3 : 0.12);
      if (hl && !lit) a = hl.has(a0.id) && hl.has(b0.id) ? Math.max(a, 0.45) : a * 0.25;
      if (a < 0.025) continue;
      const color = muted ? theme.ink3 : value((l.data.kind && lc?.[l.data.kind]) || a0.color);
      const w = (muted ? 0.6 : 0.7 + 0.8 * Math.min(l.w, 1.5)) * (lit ? 1.5 : 1);
      let x1: number;
      let y1: number;
      let x2: number;
      let y2: number;
      if (l.fromTarget) {
        x1 = b0.px;
        y1 = b0.py;
        x2 = b0.px + (a0.px - b0.px) * gp;
        y2 = b0.py + (a0.py - b0.py) * gp;
      } else {
        x1 = a0.px;
        y1 = a0.py;
        x2 = a0.px + (b0.px - a0.px) * gp;
        y2 = a0.py + (b0.py - a0.py) * gp;
      }
      if (lit && arrows && l.data.directed && gp >= 1) {
        const dx = b0.px - a0.px;
        const dy = b0.py - a0.py;
        const d = Math.hypot(dx, dy);
        if (d > b0.r * b0.vs + 2) {
          const ux = dx / d;
          const uy = dy / d;
          const back = b0.r * b0.vs + 1.5 / k;
          const tipX = b0.px - ux * back;
          const tipY = b0.py - uy * back;
          x2 = tipX - ux * 5 * px;
          y2 = tipY - uy * 5 * px;
          push2(bucket(arrowBuckets, color, Math.min(1, a + 0.05), 1), tipX, tipY, ux, uy);
        }
      }
      push2(bucket(linkBuckets, color, a, w), x1, y1, x2, y2);
    }
    ctx.lineCap = "round";
    for (const b of linkBuckets.values()) {
      if (!b.n) continue;
      ctx.globalAlpha = b.a;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.w * px;
      ctx.beginPath();
      const pts = b.pts;
      for (let i = 0; i < b.n; i += 4) {
        ctx.moveTo(pts[i], pts[i + 1]);
        ctx.lineTo(pts[i + 2], pts[i + 3]);
      }
      ctx.stroke();
    }
    const ah = 7 * px;
    const aw = 3.6 * px;
    for (const b of arrowBuckets.values()) {
      if (!b.n) continue;
      ctx.globalAlpha = b.a;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      const pts = b.pts;
      for (let i = 0; i < b.n; i += 4) {
        const tx = pts[i];
        const ty = pts[i + 1];
        const ux = pts[i + 2];
        const uy = pts[i + 3];
        const bx = tx - ux * ah;
        const by = ty - uy * ah;
        ctx.moveTo(tx, ty);
        ctx.lineTo(bx - uy * aw, by + ux * aw);
        ctx.lineTo(bx + uy * aw, by - ux * aw);
        ctx.closePath();
      }
      ctx.fill();
    }

    /* signals: a short bright packet with a trail that fades behind it */
    ctx.lineCap = "butt";
    for (const pu of pulses) {
      const l = pu.link;
      const from = pu.reverse ? l.target : l.source;
      const to = pu.reverse ? l.source : l.target;
      if (from.out || to.out) continue;
      const t = easeInOutSine(clamp01((vt - pu.t0) / pu.dur));
      const dx = to.px - from.px;
      const dy = to.py - from.py;
      const d = Math.hypot(dx, dy) || 1;
      const x = from.px + dx * t;
      const y = from.py + dy * t;
      if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;
      const ux = dx / d;
      const uy = dy / d;
      const lit = act != null && (from.id === act || to.id === act);
      let a = act ? (lit ? 1 : 0.18) : 0.9;
      if (hl && !lit && !(hl.has(from.id) && hl.has(to.id))) a *= 0.3;
      // Fade in/out at the ends so packets don't pop into existence on top of a node.
      a *= Math.min(1, t * 6, (1 - t) * 6 + 0.35);
      const color = from.color;
      const trail = Math.min(38 * px, d * t);
      const tip = Math.min(6 * px, d * t);
      drawSprite(color, x, y, 7 * px, a * (theme.dark ? 0.8 : 0.6));
      ctx.strokeStyle = color;
      for (let i = 0; i < 4; i++) {
        const far = trail * (1 - i / 4);
        const close = trail * (1 - (i + 1) / 4);
        ctx.globalAlpha = a * (0.14 + i * 0.2);
        ctx.lineWidth = (1 + i * 0.3) * px;
        ctx.beginPath();
        ctx.moveTo(x - ux * far, y - uy * far);
        ctx.lineTo(x - ux * close, y - uy * close);
        ctx.stroke();
      }
      ctx.globalAlpha = a;
      ctx.strokeStyle = theme.dark ? theme.ink : color;
      ctx.lineWidth = 2.6 * px;
      ctx.beginPath();
      ctx.moveTo(x - ux * tip, y - uy * tip);
      ctx.lineTo(x, y);
      ctx.stroke();
    }

    /* glows under nodes */
    const glowBoost = (theme.dark ? 0.75 : 0.55) * (cloud ? 0.7 : 1);
    for (const n of nodes) {
      if (!n.vis) continue;
      let g = n.glow * 0.9;
      if (n.fire) {
        const f = 1 - (vt - n.fire) / FIRE_MS;
        if (f <= 0) n.fire = 0;
        else {
          g = Math.max(g, f);
          animating = true;
        }
      }
      if (n.id === act) g = Math.max(g, 0.9);
      else if (n.id === sel) g = Math.max(g, 0.7);
      else if (nb && nb.has(n.id)) g = Math.max(g, 0.3);
      if (n.born) g = Math.max(g, 1 - n.vs * 0.5);
      const rr = n.r * n.vs;
      if (hl && hl.has(n.id)) drawSprite(theme.found, n.px, n.py, rr * 3.4 + 4 / k, 0.5);
      if (g > 0.02) drawSprite(n.color, n.px, n.py, rr * (2.6 + g * 1.4), g * glowBoost * Math.max(n.va, 0.3));
    }

    /* node bodies. Inside a puff, a small exact mark shows where the node is and which shape it has. */
    resetBuckets(nodeBuckets);
    resetBuckets(outlineBuckets);
    resetBuckets(ringBuckets);
    resetBuckets(dashRingBuckets);
    resetBuckets(dotRingBuckets);
    const outline = k * maxR > 5;
    if (cloud) drawPuffs(k, s);
    const chosen = sel ? nodeMap.get(sel) : undefined;
    const dialled = chosen && chosen.vis ? chosen : undefined;
    // The selected node's links stop at its dial.
    if (dialled) drawRing(dialled.px, dialled.py, dialled.r * dialled.vs + 6 * px, p.background ? value(p.background) : theme.bg, 0.94, 12 * px);
    for (const n of nodes) {
      if (!n.vis) continue;
      const r = n.r * n.vs;
      const shape = n.square ? 1 : 0;
      // A ring is a node's second label after its colour, so a puff keeps it too, a little fainter.
      if (n.data.ring) {
        const rings = n.data.ringStyle === "dashed" ? dashRingBuckets : n.data.ringStyle === "dotted" ? dotRingBuckets : ringBuckets;
        const ringAlpha = n.va * (cloud ? Math.max(n.solid, 0.8) : 1);
        push2(bucket(rings, value(n.data.ring), ringAlpha, 0), n.px, n.py, r * (cloud ? 0.55 + 0.45 * n.solid : 1) + 1.6 * px, 0);
      }
      const core = Math.max(r * (0.3 + 0.7 * n.solid), Math.min(r, 1.6 / k));
      push2(bucket(nodeBuckets, n.color, n.va * 0.95, 0), n.px, n.py, core, shape);
      if (outline && n.solid > 0.5) push2(bucket(outlineBuckets, theme.bg, n.va * n.solid, 0), n.px, n.py, core, shape);
    }
    for (const b of nodeBuckets.values()) {
      if (!b.n) continue;
      ctx.globalAlpha = b.a;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      const pts = b.pts;
      for (let i = 0; i < b.n; i += 4) addShape(pts[i], pts[i + 1], pts[i + 2], pts[i + 3] === 1);
      ctx.fill();
    }
    const strokeShapes = (map: Map<string, Bucket>, lw: number, dash: number[] = []) => {
      if (!ctx) return;
      ctx.lineWidth = lw;
      ctx.setLineDash(dash);
      for (const b of map.values()) {
        if (!b.n) continue;
        ctx.globalAlpha = b.a;
        ctx.strokeStyle = b.color;
        ctx.beginPath();
        const pts = b.pts;
        for (let i = 0; i < b.n; i += 4) addShape(pts[i], pts[i + 1], pts[i + 2], pts[i + 3] === 1);
        ctx.stroke();
      }
    };
    if (outline) strokeShapes(outlineBuckets, 1.1 / k);
    strokeShapes(ringBuckets, 1.6 * px);
    strokeShapes(dashRingBuckets, 1.6 * px, [4 * px, 2.5 * px]);
    strokeShapes(dotRingBuckets, 2 * px, [1 * px, 2.4 * px]);
    ctx.setLineDash([]);

    /* flashes, hover, search and scan rings */
    for (const n of nodes) {
      if (!n.vis) continue;
      const r = n.r * n.vs;
      if (n.fire) {
        const f = clamp01(1 - (vt - n.fire) / FIRE_MS);
        ctx.globalAlpha = f * 0.6 * n.va;
        ctx.fillStyle = theme.dark ? theme.ink : theme.panel;
        ctx.beginPath();
        addShape(n.px, n.py, r * (0.3 + 0.7 * n.solid) * (1 + 0.12 * f), n.square);
        ctx.fill();
      }
      if (hl && hl.has(n.id)) drawRing(n.px, n.py, r + 5 * px, theme.found, 1, 1.4 * px);
      if (n.id === act && n.id !== sel) drawRing(n.px, n.py, r + 3.5 * px, theme.ink2, 0.9, 1 * px);
      if (n.scan) {
        // Found by a search or a jump: a thin ring closes in on the node, once.
        const t = (vt - n.scan) / SCAN_MS;
        if (t >= 1 || !live) n.scan = 0;
        else {
          animating = true;
          if (t >= 0) {
            const rr = r + 5 * px + 70 * px * (1 - easeOutCubic(t));
            drawRing(n.px, n.py, rr, theme.found, Math.min(1, t * 5) * (1 - 0.5 * t), 1 * px);
            ctx.beginPath();
            for (let i = 0; i < 4; i++) {
              const c = Math.cos((i * TAU) / 4);
              const si = Math.sin((i * TAU) / 4);
              ctx.moveTo(n.px + c * rr, n.py + si * rr);
              ctx.lineTo(n.px + c * (rr + 7 * px), n.py + si * (rr + 7 * px));
            }
            ctx.stroke();
          }
        }
      }
    }

    /* the dial round the selected node: one tick per neighbour, pointing at it and in its colour */
    if (dialled) {
      const r = dialled.r * dialled.vs;
      const outer = r + 12 * px;
      drawRing(dialled.px, dialled.py, r + 4 * px, theme.acc, 1, 1.6 * px);
      drawRing(dialled.px, dialled.py, outer, theme.ink3, 0.75, 1 / k);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2.4 * px;
      const seen = new Set<string>();
      for (const l of adj.get(dialled.id) ?? []) {
        const o = l.source === dialled ? l.target : l.source;
        const d = Math.hypot(o.px - dialled.px, o.py - dialled.py);
        if (o.out || seen.has(o.id) || !d) continue;
        seen.add(o.id);
        const ux = (o.px - dialled.px) / d;
        const uy = (o.py - dialled.py) / d;
        ctx.strokeStyle = o.color;
        ctx.beginPath();
        ctx.moveTo(dialled.px + ux * (outer - 5 * px), dialled.py + uy * (outer - 5 * px));
        ctx.lineTo(dialled.px + ux * outer, dialled.py + uy * outer);
        ctx.stroke();
      }
    }

    /* ripples, where something new grew */
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      const t = (vt - rp.t0) / RIPPLE_MS;
      if (t >= 1 || !live) {
        ripples.splice(i, 1);
        continue;
      }
      animating = true;
      const n = rp.node;
      // Its turn comes a moment later when several grow at once.
      if (t < 0 || !n.vis) continue;
      drawRing(n.px, n.py, n.r + (4 + 36 * easeOutCubic(t)) / k, n.color, (1 - t) * 0.55, (1.6 - t) * px);
    }

    drawLabels(act, sel, nb, hl, cloud);
    ctx.globalAlpha = 1;

    if (animating) animUntil = Math.max(animUntil, performance.now() + 32);
  };

  /** Names, in screen pixels. The most important go first, and one that would overlap another is left out. */
  const drawLabels = (act: string | null, sel: string | null, nb: Set<string> | null, hl: ReadonlySet<string> | null, cloud: boolean) => {
    if (!ctx) return;
    const p = props.current;
    const k = cam.k;
    const mode = p.labels ?? "auto";
    const named = motion.current.labels && mode !== "hover";
    labelIdx.length = 0;
    labelPrio.length = 0;
    labelAlpha.length = 0;
    // In "auto", the heaviest nodes are named at any zoom — Obsidian-style. A fitted view of a
    // few dozen nodes otherwise shows no words at all, and the map stops explaining itself.
    // The cut is the radius of the Kth-largest visible node, K scaling with how many are visible.
    let rankCut = Infinity;
    if (named && mode === "auto") {
      const radii: number[] = [];
      for (const n of nodes) if (n.vis) radii.push(n.r);
      if (radii.length) {
        const want = Math.max(6, Math.min(24, Math.round(radii.length * 0.14)));
        radii.sort((a, b) => b - a);
        rankCut = radii[Math.min(want, radii.length) - 1];
      }
    }
    for (const n of nodes) {
      if (!n.vis || n.vs < 0.4) continue;
      const main = n.id === act || n.id === sel;
      const isHl = !!hl && hl.has(n.id);
      const isNb = !!nb && nb.has(n.id);
      let la = 0;
      if (main || isHl || (isNb && named)) la = 1;
      else if (named && mode === "always") la = 1;
      // A cloud names only its landmarks until you are well inside it; a word on every puff
      // turns the haze into a word wall.
      else if (named) {
        const zoomed = cloud ? clamp01((n.r * k - 20) / 8) : clamp01((n.r * k - 7) / 3);
        la = Math.max(zoomed, n.r >= rankCut ? 1 : 0);
      }
      if (!main) la *= n.va;
      if (la < 0.06) continue;
      labelIdx.push(n);
      labelAlpha.push(la);
      labelPrio.push(n.id === act ? 1e6 : n.id === sel ? 9e5 : isHl ? 8e5 + n.r : isNb ? 7e5 + n.r : n.r * 10 + n.deg * 0.01);
    }
    if (!labelIdx.length) return;
    // Highest priority first, so when two labels collide the more important one is the one kept.
    const order: number[] = labelIdx.map((_, i) => i).sort((x, y) => labelPrio[y] - labelPrio[x]);
    if (order.length > MAX_LABELS) order.length = MAX_LABELS;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = p.background ? value(p.background) : theme.bg;
    const normal = `500 11px ${fontFamily}`;
    const bold = `600 11.5px ${fontFamily}`;
    let cur = "";
    const use = (f: string) => {
      if (f === cur || !ctx) return;
      ctx.font = f;
      cur = f;
    };
    // Greedy placement on a coarse grid: a label that would overlap one already drawn is
    // skipped, unless it is the hovered or selected node, which is always named.
    const cell = 48;
    const placed = new Map<number, number[]>();
    const boxes: number[] = [];
    const collides = (x0: number, y0: number, x1: number, y1: number): boolean => {
      for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++) {
        for (let gy = Math.floor(y0 / cell); gy <= Math.floor(y1 / cell); gy++) {
          const list = placed.get(gx * 100003 + gy);
          if (!list) continue;
          for (const b of list) {
            if (x0 < boxes[b + 2] && x1 > boxes[b] && y0 < boxes[b + 3] && y1 > boxes[b + 1]) return true;
          }
        }
      }
      return false;
    };
    const occupy = (x0: number, y0: number, x1: number, y1: number) => {
      const b = boxes.length;
      boxes.push(x0, y0, x1, y1);
      for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++) {
        for (let gy = Math.floor(y0 / cell); gy <= Math.floor(y1 / cell); gy++) {
          const key = gx * 100003 + gy;
          const list = placed.get(key);
          if (list) list.push(b);
          else placed.set(key, [b]);
        }
      }
    };
    const write = (text: string, x: number, y: number, alpha: number, color: string) => {
      if (!ctx) return;
      ctx.globalAlpha = alpha * 0.92;
      ctx.strokeText(text, x, y);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    };
    const dialRoom = 20 * zoomScale();
    for (const i of order) {
      const n = labelIdx[i];
      const main = n.id === act || n.id === sel;
      use(normal);
      if (!n.tw) n.tw = ctx.measureText(n.text).width;
      const half = n.tw / 2 + 4;
      const tall = main ? 28 : 14;
      const mid = n.px * k + cam.tx;
      const y = n.py * k + cam.ty + n.r * n.vs * k * (cloud ? 1 + 0.5 * (1 - n.solid) : 1) + 5 + (n.id === sel ? dialRoom : 0);
      // A name near the side edge moves in, so it isn't cut off.
      const x = mid < 0 || mid > cssW || half * 2 > cssW ? mid : clamp(mid, half, cssW - half);
      if (!main && collides(x - half, y, x + half, y + tall)) continue;
      occupy(x - half, y, x + half, y + tall);
      use(main ? bold : normal);
      write(n.text, x, y, labelAlpha[i], main ? theme.ink : theme.ink2);
      if (!main) continue;
      const around = new Set<string>();
      for (const l of adj.get(n.id) ?? []) {
        const o = l.source === n ? l.target : l.source;
        if (!o.out) around.add(o.id);
      }
      const kind = p.groupLabels?.[n.data.group];
      use(`11px ${theme.mono}`);
      write(`${kind ? `${kind}, ` : ""}${plural(around.size, "link")}`, x, y + 14, labelAlpha[i], theme.ink2);
    }
  };

  /* ------------------------------------------------------------------ frame loop */

  const running = () => !destroyed && onScreen && !document.hidden;

  function kick() {
    if (!raf && running()) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  }

  function frame(now: number) {
    raf = 0;
    if (!running()) return;
    raf = requestAnimationFrame(frame);
    const dt = last ? clamp(now - last, 0, 100) : STEP_MS;
    if (last) frameMs += (dt - frameMs) * 0.06;
    last = now;
    const p = props.current;
    const live = moving();
    /** How far the animation moves on in this frame. */
    const step = live ? dt * motion.current.speed : 0;
    vt += step;

    if (camAnim) {
      const t = clamp01((performance.now() - camAnim.t0) / camAnim.dur);
      const e = easeInOutCubic(t);
      // Interpolate zoom geometrically so zooming far in or out feels even.
      const k = camAnim.fk * Math.pow(camAnim.tk / camAnim.fk, e);
      setCam(k, camAnim.ftx + (camAnim.ttx - camAnim.ftx) * e, camAnim.fty + (camAnim.tty - camAnim.fty) * e);
      if (t >= 1) camAnim = null;
    }
    pointer.wx = (pointer.sx - cam.tx) / cam.k;
    pointer.wy = (pointer.sy - cam.ty) / cam.k;

    let ticked = false;
    if (live) {
      growOn(step, now);
      const target = gesture?.kind === "node" ? DRAG_TARGET : lifeOn() ? LIFE_TARGET : 0;
      if (sim.alphaTarget() !== target) sim.alphaTarget(target);
      if (nodes.length && (sim.alpha() >= sim.alphaMin() || target > 0)) {
        // A big graph that has settled into its idle breathing moves slowly enough that 30 Hz
        // physics is indistinguishable, and a 2,000-node tick costs several ms — take it back.
        stepMs = nodes.length > 800 && sim.alpha() < 0.05 && !gesture ? STEP_MS * 2 : STEP_MS;
        acc = clamp(acc + step, -stepMs, stepMs * 5);
        const t0 = performance.now();
        // A little tolerance so 60 Hz rAF jitter (16.5 ms frames) doesn't skip ticks. A slow
        // machine skips physics before it skips frames.
        while (acc >= stepMs - 2) {
          acc -= stepMs;
          tick();
          ticked = true;
          fitTicks++;
          if (acc >= stepMs - 2 && performance.now() - t0 > 8) {
            acc = 0;
            break;
          }
        }
        // Big graphs bloom slowly at one tick a frame; spend a few spare ms settling them.
        if (ticked && sim.alpha() > 0.3 && nodes.length > 300 && !growing) {
          let extra = 0;
          while (extra < 4 && performance.now() - t0 < 6) {
            sim.tick();
            extra++;
          }
        }
      }
      signals(step, now);
    } else if (settling && settleFor(12)) {
      fitNow();
      dirty = true;
      tellSoon();
    }

    if (pointer.inside && !gesture && (pointer.moved || ticked || camAnim)) {
      pointer.moved = false;
      const hit = hitTest(pointer.sx, pointer.sy);
      setHover(hit ? hit.id : null);
      updateCursor();
    }

    // Wait for a real size too: a fit computed against a 0×0 container is garbage.
    if (pendingFit && nodes.length && cssW >= 2 && cssH >= 2 && !settling && (sim.alpha() < 0.3 || fitTicks > 100 || !live)) {
      pendingFit = false;
      if (camTouchedAt <= fitArmedAt) {
        zoomToFit(live ? 650 : 0);
        // A force layout keeps expanding well after alpha 0.3, so one fit taken then is soon
        // too tight and the graph blooms past the edges. Keep following the bloom with a few
        // gentle re-fits until it settles — and stop the moment the user takes the camera.
        followUntil = fitTicks + 360;
        nextFollow = fitTicks + 45;
      }
    }
    if (followUntil && live && fitTicks >= nextFollow && !camAnim) {
      if (camTouchedAt > fitArmedAt || (fitTicks > followUntil && !growing) || gesture) {
        followUntil = 0;
      } else {
        // While nodes are still growing in, leave them room to spread.
        zoomToFit(700, growing ? 0.84 : 1);
        nextFollow = fitTicks + (growing ? 40 : 60);
      }
    }

    if (dirty || ticked || camAnim || now < animUntil || (live && pulses.length > 0)) {
      dirty = false;
      render(false, dt);
      if (!readyFired && nodes.length && cssW > 0) {
        readyFired = true;
        props.current.onReady?.();
      }
    }

    if (tooltip) placeTooltip(p);

    // Nothing moving, nothing pending: let the loop sleep. Every input, prop change, resize,
    // theme flip and visibility change calls kick(), so a still graph costs zero frames.
    const awake =
      dirty ||
      !!gesture ||
      !!camAnim ||
      !!settling ||
      now < animUntil ||
      (pendingFit && nodes.length > 0 && cssW >= 2 && cssH >= 2) ||
      (live &&
        (growing ||
          pulses.length > 0 ||
          ripples.length > 0 ||
          (pulsesOn() && links.length > 0) ||
          (nodes.length > 0 && (sim.alpha() >= sim.alphaMin() || sim.alphaTarget() > 0))));
    if (!awake && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      tellSoon();
    } else if (now - told >= 250) tell();
  }

  const placeTooltip = (p: ForceGraphProps) => {
    if (!tooltip) return;
    const n = hoverId && !gesture ? nodeMap.get(hoverId) : undefined;
    if (!n || !n.on) {
      if (tooltip.style.opacity !== "0") tooltip.style.opacity = "0";
      return;
    }
    if (!tipW) {
      tipW = tooltip.offsetWidth;
      tipH = tooltip.offsetHeight;
    }
    // A list of connections is too tall to hang above the node, so it sits beside it, on whichever
    // side has room, clear of the page's own panels.
    const { left, w } = room();
    const sx = n.px * cam.k + cam.tx;
    const sy = n.py * cam.k + cam.ty;
    const off = n.r * n.vs * cam.k * (cloudOn() ? 0.55 + 0.45 * n.solid : 1) + (n.id === p.selectedId ? 22 : 14);
    const lo = left + 8;
    const hi = left + w - tipW - 8;
    let x = sx + off;
    if (x > hi && sx - off - tipW >= lo) x = sx - off - tipW;
    const y = clamp(sy - tipH / 2, 8, Math.max(8, cssH - tipH - 8));
    tooltip.style.transform = `translate(${clamp(x, lo, Math.max(lo, hi)).toFixed(1)}px, ${y.toFixed(1)}px)`;
    tooltip.style.opacity = "1";
  };

  /* ------------------------------------------------------------------ input */

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const releaseNode = () => {
    if (gesture?.kind === "node") {
      gesture.node.fx = null;
      gesture.node.fy = null;
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const pt = local(e);
    pointers.set(e.pointerId, pt);
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* capture is best-effort (the pointer may already be gone) */
    }
    canvas.focus({ preventScroll: true });
    camAnim = null;
    camTouchedAt = performance.now();
    pointer.sx = pt.x;
    pointer.sy = pt.y;

    if (pointers.size === 2) {
      releaseNode();
      const [a, b] = [...pointers.values()];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      gesture = {
        kind: "pinch",
        d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)),
        k0: cam.k,
        wx: (mx - cam.tx) / cam.k,
        wy: (my - cam.ty) / cam.k,
      };
      setHover(null);
      updateCursor();
      kick();
      return;
    }
    if (pointers.size > 2) return;

    const hit = hitTest(pt.x, pt.y);
    if (hit) {
      const wx = (pt.x - cam.tx) / cam.k;
      const wy = (pt.y - cam.ty) / cam.k;
      hit.fx = hit.x;
      hit.fy = hit.y;
      gesture = { kind: "node", node: hit, ox: wx - hit.x, oy: wy - hit.y, sx0: pt.x, sy0: pt.y, moved: false };
      setHover(hit.id);
      sim.alpha(Math.max(sim.alpha(), 0.1));
    } else {
      gesture = { kind: "pan", tx0: cam.tx, ty0: cam.ty, sx0: pt.x, sy0: pt.y, moved: false };
    }
    updateCursor();
    kick();
  };

  const onPointerMove = (e: PointerEvent) => {
    const pt = local(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pt);
    pointer.sx = pt.x;
    pointer.sy = pt.y;
    pointer.inside = pt.x >= 0 && pt.y >= 0 && pt.x <= cssW && pt.y <= cssH;
    pointer.moved = true;
    const g = gesture;
    if (!g) {
      // Wake a sleeping (non-live) graph so the sensor field can act on it.
      if (sensing()) sim.alpha(Math.max(sim.alpha(), 0.04));
      dirty = true;
      kick();
      return;
    }
    if (g.kind === "pinch") {
      const [a, b] = [...pointers.values()];
      if (!a || !b) return;
      const d = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
      const k = clamp((g.k0 * d) / g.d0, K_MIN, K_MAX);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      setCam(k, mx - g.wx * k, my - g.wy * k);
    } else if (g.kind === "node") {
      if (!g.moved && Math.hypot(pt.x - g.sx0, pt.y - g.sy0) > 3) g.moved = true;
      if (g.moved) {
        const n = g.node;
        n.fx = (pt.x - cam.tx) / cam.k - g.ox;
        n.fy = (pt.y - cam.ty) / cam.k - g.oy;
        if (!moving()) {
          // Nothing else moves, so the node is simply put there.
          n.x = n.fx;
          n.y = n.fy;
          n.ox = n.x;
          n.oy = n.y;
          nudged = true;
          dirty = true;
        }
      }
    } else {
      if (!g.moved && Math.hypot(pt.x - g.sx0, pt.y - g.sy0) > 3) g.moved = true;
      if (g.moved) setCam(cam.k, g.tx0 + pt.x - g.sx0, g.ty0 + pt.y - g.sy0);
    }
    kick();
  };

  const endPointer = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    const g = gesture;
    if (g?.kind === "pinch") {
      // One finger left down: carry on as a pan from where it is, never as a click.
      const rest = [...pointers.values()][0];
      gesture = rest ? { kind: "pan", tx0: cam.tx, ty0: cam.ty, sx0: rest.x, sy0: rest.y, moved: true } : null;
      updateCursor();
      return;
    }
    if (pointers.size > 0) return;
    gesture = null;
    if (g?.kind === "node") {
      g.node.fx = null;
      g.node.fy = null;
      if (!cancelled && !g.moved) props.current.onSelect?.(g.node.id);
      if (g.moved) sim.alpha(Math.max(sim.alpha(), 0.15));
    } else if (g?.kind === "pan") {
      if (!cancelled && !g.moved) props.current.onSelect?.(null);
    }
    pointer.moved = true;
    updateCursor();
    dirty = true;
    kick();
  };
  const onPointerUp = (e: PointerEvent) => endPointer(e, false);
  const onPointerCancel = (e: PointerEvent) => endPointer(e, true);

  const onPointerLeave = () => {
    if (gesture) return;
    pointer.inside = false;
    setHover(null);
    updateCursor();
    dirty = true;
    kick();
  };
  const onPointerEnter = (e: PointerEvent) => {
    // Take the coordinates too — otherwise the aura flashes at the last known spot (or 0,0).
    const pt = local(e);
    pointer.sx = pt.x;
    pointer.sy = pt.y;
    pointer.inside = true;
    pointer.moved = true;
    kick();
  };

  const onWheel = (e: WheelEvent) => {
    if (!nodes.length) return;
    // Trackpad pinch arrives as ctrl+wheel, so "modifier" mode still zooms on a pinch.
    if (props.current.scrollZoom === "modifier" && !e.ctrlKey && !e.metaKey) {
      showScrollHint();
      return;
    }
    e.preventDefault();
    const pt = local(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? cssH : 1;
    // Trackpad pinch arrives as ctrl+wheel with small deltas; give it more gain.
    const gain = e.ctrlKey ? 0.01 : 0.0015;
    const delta = clamp(e.deltaY * unit, -400, 400);
    zoomAt(pt.x, pt.y, cam.k * Math.exp(-delta * gain));
  };

  /** "⌘ + scroll to zoom", shown briefly when a plain scroll passes through in modifier mode. */
  let hintEl: HTMLDivElement | null = null;
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  const showScrollHint = () => {
    const host = canvas.parentElement;
    if (!host) return;
    if (!hintEl) {
      hintEl = document.createElement("div");
      const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
      hintEl.textContent = `${mac ? "⌘" : "Ctrl"} + scroll to zoom`;
      hintEl.setAttribute("aria-hidden", "true");
      hintEl.className = "rn-tag";
      Object.assign(hintEl.style, {
        position: "absolute",
        left: "50%",
        top: "45%",
        transform: "translate(-50%,-50%)",
        padding: "6px 12px",
        fontSize: "12px",
        background: "var(--panel)",
        color: "var(--ink)",
        pointerEvents: "none",
        opacity: "0",
        transition: "opacity 160ms ease",
        zIndex: "5",
      } satisfies Partial<CSSStyleDeclaration>);
      if (getComputedStyle(host).position === "static") host.style.position = "relative";
      host.appendChild(hintEl);
    }
    hintEl.style.opacity = "1";
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      if (hintEl) hintEl.style.opacity = "0";
    }, 900);
  };

  const onDblClick = (e: MouseEvent) => {
    e.preventDefault();
    const pt = local(e);
    const hit = hitTest(pt.x, pt.y);
    if (hit) focusNode(hit.id, clamp(Math.max(cam.k * 1.8, 1.6), K_MIN, K_MAX));
  };

  const PAN: Record<string, readonly [number, number] | undefined> = {
    ArrowLeft: [60, 0],
    ArrowRight: [-60, 0],
    ArrowUp: [0, 60],
    ArrowDown: [0, -60],
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const pan = PAN[e.key];
    const { left, top, w, h } = room();
    if (e.key === "Escape") {
      if (!props.current.selectedId && !hoverId) return;
      // Handled here, so a panel that also listens for Escape doesn't act on it a second time.
      if (props.current.selectedId) e.preventDefault();
      props.current.onSelect?.(null);
      setHover(null);
      kick();
      return;
    }
    if (pan) {
      camAnim = null;
      camTouchedAt = performance.now();
      setCam(cam.k, cam.tx + pan[0], cam.ty + pan[1]);
      kick();
    } else if (e.key === "f" || e.key === "F") zoomToFit(500);
    else if (e.key === "+" || e.key === "=") zoomAt(left + w / 2, top + h / 2, cam.k * 1.3);
    else if (e.key === "-" || e.key === "_") zoomAt(left + w / 2, top + h / 2, cam.k / 1.3);
    else return;
    e.preventDefault();
  };

  const onContextMenu = (e: MouseEvent) => {
    if (gesture) e.preventDefault();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("pointerenter", onPointerEnter);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("dblclick", onDblClick);
  canvas.addEventListener("keydown", onKeyDown);
  canvas.addEventListener("contextmenu", onContextMenu);

  /* ------------------------------------------------------------------ environment watchers */

  const resize = () => {
    const parent = canvas.parentElement;
    const rect = (parent ?? canvas).getBoundingClientRect();
    const w = Math.max(0, Math.round(rect.width));
    const h = Math.max(0, Math.round(rect.height));
    const nextDpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    // No size: it's in a view that isn't showing. Keep everything as it was until it's back.
    if (w < 1 || h < 1) return;
    if (w === cssW && h === cssH && nextDpr === dpr) return;
    if (!everSized) {
      // Until the first fit, keep the world origin (where the layout starts) centred.
      cam.tx = w / 2;
      cam.ty = h / 2;
      everSized = true;
    } else {
      cam.tx += (w - cssW) / 2;
      cam.ty += (h - cssH) / 2;
    }
    cssW = w;
    cssH = h;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    try {
      const ff = getComputedStyle(canvas).fontFamily;
      if (ff) fontFamily = ff;
    } catch {
      /* keep the system stack */
    }
    fitNowIfSettled();
    dirty = true;
    tellSoon();
    kick();
    // Resizing clears a canvas, and a still graph's loop may be asleep: draw it straight away.
    if (!moving()) render(false, 0);
  };
  /** A still layout that was ready before the canvas had a size. */
  const fitNowIfSettled = () => {
    if (!moving() && !settling) fitNow();
  };

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(canvas.parentElement ?? canvas);
  else window.addEventListener("resize", resize);

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    tellSoon();
  };

  const io =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver((entries) => {
          const vis = entries[entries.length - 1]?.isIntersecting ?? true;
          if (vis === onScreen) return;
          onScreen = vis;
          if (vis) resume();
          else stop();
        })
      : null;
  io?.observe(canvas);

  const mo = new MutationObserver(() => {
    if (document.documentElement.classList.contains("dark") === theme.dark) return;
    readTheme();
    dirty = true;
    kick();
  });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  // Names are measured with whatever font is ready. Measure and draw again once the app's own has loaded.
  const onFonts = () => {
    for (const n of nodes) n.tw = 0;
    dirty = true;
    kick();
  };
  document.fonts?.addEventListener?.("loadingdone", onFonts);

  /** Playing started or stopped, by the person or by the computer's reduced-motion setting. */
  let wasMoving = moving();
  const onMoving = () => {
    const now = moving();
    if (now === wasMoving) return;
    wasMoving = now;
    if (now) {
      // A layout still being worked out off-screen carries on in view.
      if (settling || nudged) sim.alpha(Math.max(sim.alpha(), settling ? 0.5 : 0.06));
      settling = null;
      nudged = false;
      snap();
      // Anything the timeline only hid is now really taken out.
      if (cut !== null) apply(true);
      past.clear();
      last = 0;
    } else {
      snap();
      camAnim = null;
    }
  };

  const onMotionChange = () => {
    reduced = mql?.matches ?? false;
    if (reduced) {
      pulses.length = 0;
      ripples.length = 0;
      growing = false;
      followUntil = 0;
    }
    onMoving();
    if (reduced) {
      // Finish whatever was still spreading out, unseen.
      if (nodes.length && sim.alpha() > 0.05) {
        settling = { free: null, until: SETTLED };
        settleFor(120);
      }
      apply(true);
    }
    dirty = true;
    tell();
    kick();
  };
  mql?.addEventListener?.("change", onMotionChange);

  const motionChanged = () => {
    if (destroyed) return;
    onMoving();
    if (!motion.current.signals) pulses.length = 0;
    if (packed !== cloudOn()) {
      // A cloud needs more space between its nodes.
      applyForceParams();
      if (moving()) sim.alpha(Math.max(sim.alpha(), 0.3));
      else nudged = true;
    }
    dirty = true;
    tellSoon();
    kick();
  };

  function resume() {
    // Packets mid-flight when we paused would all "arrive" at once; start clean instead.
    pulses.length = 0;
    acc = 0;
    dirty = true;
    kick();
  }
  const onVisibility = () => {
    if (document.hidden) stop();
    else resume();
  };
  document.addEventListener("visibilitychange", onVisibility);

  resize();
  kick();

  return {
    sync,
    reforce,
    invalidate: () => {
      if (destroyed) return;
      // New search matches get a ring that closes in on each of them, once.
      const next = props.current.highlight ?? null;
      if (next !== found) {
        if (next && moving()) {
          let i = 0;
          for (const id of next) {
            if (i >= 12) break;
            const n = nodeMap.get(id);
            if (!n || found?.has(id)) continue;
            n.scan = vt + i * 60;
            i++;
          }
        }
        found = next;
      }
      dirty = true;
      kick();
      tellSoon();
    },
    motionChanged,
    zoomToFit: (d?: number) => {
      pendingFit = false;
      followUntil = 0;
      if (settling && !settling.free) settleFor(Infinity);
      zoomToFit(d ?? 600);
    },
    // Re-arm the settle-fit and bloom-follow instead of fitting to a layout that is still
    // expanding. Unlike zoomToFit, it yields the moment the user touches the camera.
    fitWhenSettled: () => {
      pendingFit = true;
      fitTicks = 0;
      followUntil = 0;
      fitArmedAt = performance.now();
      kick();
    },
    zoomBy: (factor: number) => {
      if (!Number.isFinite(factor) || factor <= 0 || cssW < 1) return;
      camTouchedAt = performance.now();
      // From where the view is heading, so quick presses add up.
      const from = camAnim ? { k: camAnim.tk, tx: camAnim.ttx, ty: camAnim.tty } : cam;
      const { left, top, w, h } = room();
      const k = clamp(from.k * factor, K_MIN, K_MAX);
      const cx = left + w / 2;
      const cy = top + h / 2;
      animateCam(k, cx - ((cx - from.tx) / from.k) * k, cy - ((cy - from.ty) / from.k) * k, 220);
    },
    focusNode,
    toPNG: () => {
      if (destroyed || !ctx || cssW < 1 || cssH < 1) return null;
      try {
        if (settling && !settling.free) settleFor(Infinity);
        render(true);
        return canvas.toDataURL("image/png");
      } catch {
        return null;
      } finally {
        dirty = true;
        kick();
      }
    },
    reheat,
    replay,
    setDay,
    destroy: () => {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (tellTimer) clearTimeout(tellTimer);
      tellTimer = null;
      sim.stop();
      sim.force("life", null).force("sensor", null);
      sim.nodes([]);
      linkForce.links([]);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("pointerenter", onPointerEnter);
      canvas.removeEventListener("wheel", onWheel);
      if (hintTimer) clearTimeout(hintTimer);
      hintEl?.remove();
      hintEl = null;
      canvas.removeEventListener("dblclick", onDblClick);
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("contextmenu", onContextMenu);
      ro?.disconnect();
      if (!ro) window.removeEventListener("resize", resize);
      io?.disconnect();
      mo.disconnect();
      mql?.removeEventListener?.("change", onMotionChange);
      document.removeEventListener("visibilitychange", onVisibility);
      document.fonts?.removeEventListener?.("loadingdone", onFonts);
      pulses.length = 0;
      ripples.length = 0;
      nodeMap = new Map();
      linkMap = new Map();
      adj = new Map();
      past.clear();
      allNodes = [];
      allLinks = [];
      nodes = [];
      links = [];
      pulseLinks = [];
      settling = null;
      gesture = null;
      pointers.clear();
    },
  };
}
