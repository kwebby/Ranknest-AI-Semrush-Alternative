/**
 * Prerendered glow sprites for the graph engine.
 *
 * `ctx.shadowBlur` is the obvious way to make a node glow and the slowest thing Canvas 2D
 * can do: every blurred shape is rasterised through a Gaussian pass, so a few hundred
 * glowing nodes at 60 fps melts a laptop GPU. Instead each colour gets one small radial
 * gradient painted once into an offscreen canvas, and a glow becomes a `drawImage` — a
 * scaled texture blit, which is about as cheap as drawing gets.
 *
 * The gradient is painted as a white alpha mask and then tinted with `source-in`, so any
 * CSS colour string the caller hands us works (hex, rgb(), hsl(), named) without us having
 * to parse it into rgba stops.
 *
 * Client-only: `document` is touched lazily inside the function, never at module scope, so
 * importing this from a server-rendered client component is safe.
 */

const SPRITE_PX = 64;
/** Colours are few in practice; the cap only guards against a caller generating them. */
const CACHE_CAP = 96;

const cache = new Map<string, HTMLCanvasElement>();

export const glowSprite = (color: string): HTMLCanvasElement | null => {
  const hit = cache.get(color);
  if (hit) return hit;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_PX;
  canvas.height = SPRITE_PX;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const half = SPRITE_PX / 2;
  const grad = g.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.18, "rgba(255,255,255,0.62)");
  grad.addColorStop(0.45, "rgba(255,255,255,0.2)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  if (cache.size >= CACHE_CAP) cache.clear();
  cache.set(color, canvas);
  return canvas;
};

/* ------------------------------------------------------------------ cloud puffs */

const PUFF_PX = 96;
/** Distinct filament patterns per colour, so neighbouring puffs don't read as stamped copies. */
export const PUFF_VARIANTS = 3;
const puffCache = new Map<string, HTMLCanvasElement>();

/** Small deterministic PRNG (mulberry32): the same variant always paints the same puff. */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * A soft, dandelion-like puff for the graph's cloud mode: a hazy disc with a denser core and
 * fine radial filaments ending in tiny seeds. Painted once per colour × variant as a white
 * mask, then tinted like the glow sprite. The engine draws it at ~1.7× the node radius, so a
 * packed layout reads as one continuous nebula rather than a scatter of dots.
 */
export const cloudSprite = (color: string, variant: number): HTMLCanvasElement | null => {
  const v = ((variant % PUFF_VARIANTS) + PUFF_VARIANTS) % PUFF_VARIANTS;
  const key = `${color}|${v}`;
  const hit = puffCache.get(key);
  if (hit) return hit;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = PUFF_PX;
  canvas.height = PUFF_PX;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const c = PUFF_PX / 2;
  const R = c - 1;

  // Haze: a flat-topped falloff, so the puff has a body and not just a hot centre.
  const haze = g.createRadialGradient(c, c, 0, c, c, R);
  haze.addColorStop(0, "rgba(255,255,255,0.7)");
  haze.addColorStop(0.35, "rgba(255,255,255,0.45)");
  haze.addColorStop(0.75, "rgba(255,255,255,0.18)");
  haze.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = haze;
  g.fillRect(0, 0, PUFF_PX, PUFF_PX);

  // Filaments.
  const rand = rng(0x9e3779b9 + v * 7919);
  const count = 34 + v * 6;
  g.lineCap = "round";
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.35;
    const r0 = R * (0.06 + rand() * 0.08);
    const r1 = R * (0.5 + rand() * 0.38);
    const bend = (rand() - 0.5) * 0.18;
    const x0 = c + Math.cos(a) * r0;
    const y0 = c + Math.sin(a) * r0;
    const x1 = c + Math.cos(a + bend) * r1;
    const y1 = c + Math.sin(a + bend) * r1;
    g.strokeStyle = `rgba(255,255,255,${(0.14 + rand() * 0.22).toFixed(3)})`;
    g.lineWidth = 0.6 + rand() * 0.7;
    g.beginPath();
    g.moveTo(x0, y0);
    g.quadraticCurveTo(c + Math.cos(a) * (r1 * 0.55), c + Math.sin(a) * (r1 * 0.55), x1, y1);
    g.stroke();
    g.fillStyle = `rgba(255,255,255,${(0.2 + rand() * 0.25).toFixed(3)})`;
    g.beginPath();
    g.arc(x1, y1, 0.8 + rand() * 1.1, 0, Math.PI * 2);
    g.fill();
  }

  // Core.
  const core = g.createRadialGradient(c, c, 0, c, c, R * 0.13);
  core.addColorStop(0, "rgba(255,255,255,0.6)");
  core.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = core;
  g.beginPath();
  g.arc(c, c, R * 0.13, 0, Math.PI * 2);
  g.fill();

  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, PUFF_PX, PUFF_PX);
  if (puffCache.size >= CACHE_CAP) puffCache.clear();
  puffCache.set(key, canvas);
  return canvas;
};
