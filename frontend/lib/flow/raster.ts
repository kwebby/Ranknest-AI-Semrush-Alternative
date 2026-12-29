/**
 * Cropping, padding and resizing a generated image to the exact pixel size a platform wants.
 *
 * WHY TWO ENGINES
 * sharp comes with Next (for image optimisation), but its binary is an optional package that isn't
 * there on every system. So sharp is used when it loads (any input format,
 * smaller files, JPEG when a platform's size cap needs it) and a pure-JS path covers everything
 * else: a PNG decoder/encoder over fflate (already a dependency; every PNG layout, interlaced too)
 * and a separable resampler. Both providers are asked for PNG; a JPEG or WebP that still comes back
 * with no sharp is kept as made, labelled by its real bytes, and the caller says so ("native").
 *
 * The geometry (lib/flow/socialImages fitGeometry) is the same on both paths: the image is decoded
 * to RGBA, cropped or padded here, then encoded — so the tests check one piece of maths.
 *
 * NOT BLOCKING THE SERVER
 * The pure-JS work is written as generators that yield after each row or column. Tests and small
 * callers run them straight through (decodePng, encodePng, resample, fitRaster); fitImage runs them
 * in slices of about 12 ms with setImmediate between, so a 1080x1920 fit (~1 s of JS) never holds
 * the event loop long enough to stall the app's other requests.
 *
 * Server-only (Buffer, setImmediate, a dynamic import of sharp).
 */

import { unzlibSync, zlibSync } from "fflate";
import { fitGeometry, fitModeFor, type FitMode } from "./socialImages";

export interface Raster {
  width: number;
  height: number;
  /** RGBA, 8 bits a channel, row-major. */
  data: Uint8Array;
}

/* ───────────────────────────── running the work ───────────────────────────── */

/** Work that yields between rows; its return value is the result. */
type Work<T> = Generator<void, T, void>;

function runSync<T>(work: Work<T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** Run `work` in slices of `sliceMs`, letting the event loop in between. */
async function runAsync<T>(work: Work<T>, sliceMs = 12): Promise<T> {
  let started = Date.now();
  let step = work.next();
  while (!step.done) {
    if (Date.now() - started >= sliceMs) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      started = Date.now();
    }
    step = work.next();
  }
  return step.value;
}

/* ───────────────────────────── what the bytes are ───────────────────────────── */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export const isPng = (buf: Uint8Array): boolean => buf.length > 8 && SIGNATURE.every((b, i) => buf[i] === b);

export type ImageType = "png" | "jpeg" | "webp";
export const MIME_OF: Record<ImageType, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
export const EXT_OF: Record<ImageType, string> = { png: "png", jpeg: "jpg", webp: "webp" };

/** The pixel size and type PNG / JPEG / WebP bytes declare, without decoding. Null for anything else. */
export function imageSize(buf: Uint8Array): { width: number; height: number; type: ImageType } | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (isPng(buf) && buf.length >= 24) return { width: view.getUint32(16), height: view.getUint32(20), type: "png" };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      const len = view.getUint16(i + 2);
      // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.getUint16(i + 5), width: view.getUint16(i + 7), type: "jpeg" };
      }
      i += 2 + len;
    }
    return null;
  }
  if (buf.length > 30 && String.fromCharCode(...buf.slice(0, 4)) === "RIFF" && String.fromCharCode(...buf.slice(8, 12)) === "WEBP") {
    const chunk = String.fromCharCode(...buf.slice(12, 16));
    if (chunk === "VP8X") return { width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)), type: "webp" };
    if (chunk === "VP8 ") return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff, type: "webp" };
    if (chunk === "VP8L") {
      const b = view.getUint32(21, true);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, type: "webp" };
    }
  }
  return null;
}

/* ───────────────────────────── PNG ───────────────────────────── */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** The largest image decoded here: 64 megapixels (a model never returns more; a hostile file might). */
const MAX_PIXELS = 64_000_000;

/** Adam7: each pass's first column/row and its step. A non-interlaced image is one pass of every pixel. */
const ADAM7: [number, number, number, number][] = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function* decodeWork(buf: Uint8Array): Work<Raster> {
  if (!isPng(buf)) throw new Error("not_png");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (pos + 8 <= buf.length) {
    const len = view.getUint32(pos);
    const name = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (name === "IHDR") {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      depth = buf[pos + 16];
      type = buf[pos + 17];
      interlace = buf[pos + 20];
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") trns = body;
    else if (name === "IDAT") idat.push(body);
    else if (name === "IEND") break;
    pos += 12 + len;
  }
  if (!width || !height || width * height > MAX_PIXELS) throw new Error("png_size");
  const channels = type === 0 ? 1 : type === 2 ? 3 : type === 3 ? 1 : type === 4 ? 2 : type === 6 ? 4 : 0;
  if (!channels || ![1, 2, 4, 8, 16].includes(depth) || interlace > 1) throw new Error("png_format");

  let total = 0;
  for (const c of idat) total += c.length;
  const joined = new Uint8Array(total);
  let off = 0;
  for (const c of idat) {
    joined.set(c, off);
    off += c.length;
  }
  const raw = unzlibSync(joined);
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const trnsGray = trns && type === 0 && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
  const data = new Uint8Array(width * height * 4);

  let at = 0;
  for (const [xs, ys, dx, dy] of interlace ? ADAM7 : [[0, 0, 1, 1] as [number, number, number, number]]) {
    const pw = Math.ceil((width - xs) / dx);
    const ph = Math.ceil((height - ys) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * bitsPerPixel) / 8);
    if (raw.length < at + (stride + 1) * ph) throw new Error("png_truncated");
    // Undo this pass's per-row filters into `rows` (no filter bytes).
    const rows = new Uint8Array(stride * ph);
    for (let y = 0; y < ph; y++) {
      const filter = raw[at + y * (stride + 1)];
      const src = at + y * (stride + 1) + 1;
      const dst = y * stride;
      const up = dst - stride;
      for (let x = 0; x < stride; x++) {
        const v = raw[src + x];
        const a = x >= bpp ? rows[dst + x - bpp] : 0;
        const b = y > 0 ? rows[up + x] : 0;
        const c = y > 0 && x >= bpp ? rows[up + x - bpp] : 0;
        let out = v;
        if (filter === 1) out = v + a;
        else if (filter === 2) out = v + b;
        else if (filter === 3) out = v + ((a + b) >> 1);
        else if (filter === 4) out = v + paeth(a, b, c);
        rows[dst + x] = out & 0xff;
      }
      yield;
    }
    at += (stride + 1) * ph;

    const sample = (row: number, index: number): number => {
      // One channel sample, scaled to 8 bits.
      if (depth === 8) return rows[row + index];
      if (depth === 16) return rows[row + index * 2];
      const bitPos = index * depth;
      const byte = rows[row + (bitPos >> 3)];
      const shift = 8 - depth - (bitPos & 7);
      const v = (byte >> shift) & ((1 << depth) - 1);
      return type === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
    };
    for (let py = 0; py < ph; py++) {
      const row = py * stride;
      for (let px = 0; px < pw; px++) {
        const o = ((ys + py * dy) * width + (xs + px * dx)) * 4;
        if (type === 3) {
          const i = sample(row, px);
          data[o] = palette?.[i * 3] ?? 0;
          data[o + 1] = palette?.[i * 3 + 1] ?? 0;
          data[o + 2] = palette?.[i * 3 + 2] ?? 0;
          data[o + 3] = trns && i < trns.length ? trns[i] : 255;
        } else if (type === 0 || type === 4) {
          const g = sample(row, px * channels);
          data[o] = data[o + 1] = data[o + 2] = g;
          data[o + 3] = type === 4 ? sample(row, px * channels + 1) : trnsGray >= 0 && depth === 8 && g === trnsGray ? 0 : 255;
        } else {
          data[o] = sample(row, px * channels);
          data[o + 1] = sample(row, px * channels + 1);
          data[o + 2] = sample(row, px * channels + 2);
          data[o + 3] = type === 6 ? sample(row, px * channels + 3) : 255;
        }
      }
      yield;
    }
  }
  return { width, height, data };
}

/** Decode a PNG to RGBA: every colour type, bit depths 1–16, palette transparency, interlaced (Adam7) too. */
export const decodePng = (buf: Uint8Array): Raster => runSync(decodeWork(buf));

function chunk(name: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out, 4, 8 + body.length));
  return out;
}

function* encodeWork(r: Raster): Work<Uint8Array> {
  const { width, height, data } = r;
  let opaque = true;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const ch = opaque ? 3 : 4;
  const stride = width * ch;
  const raw = new Uint8Array((stride + 1) * height);
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const trial = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = x * ch;
      cur[d] = data[s];
      cur[d + 1] = data[s + 1];
      cur[d + 2] = data[s + 2];
      if (ch === 4) cur[d + 3] = data[s + 3];
    }
    let best = 0;
    let bestSum = Number.POSITIVE_INFINITY;
    for (let f = 0; f < 5; f++) {
      const t = trial[f];
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? cur[x - ch] : 0;
        const b = y > 0 ? prev[x] : 0;
        const c = y > 0 && x >= ch ? prev[x - ch] : 0;
        const v = cur[x];
        const out = (f === 0 ? v : f === 1 ? v - a : f === 2 ? v - b : f === 3 ? v - ((a + b) >> 1) : v - paeth(a, b, c)) & 0xff;
        t[x] = out;
        sum += out < 128 ? out : 256 - out;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = f;
      }
    }
    raw[y * (stride + 1)] = best;
    raw.set(trial[best], y * (stride + 1) + 1);
    prev.set(cur);
    yield;
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  const parts = [new Uint8Array(SIGNATURE), chunk("IHDR", ihdr), chunk("IDAT", zlibSync(raw, { level: 6 })), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Encode RGBA as a PNG: RGB when every pixel is opaque (a quarter smaller), each row with the filter
 * that leaves the smallest sum (the usual heuristic), deflated by fflate.
 */
export const encodePng = (r: Raster): Uint8Array => runSync(encodeWork(r));

/* ───────────────────────────── pixels ───────────────────────────── */

/**
 * One separable pass: `srcLen` samples along an axis become `dstLen`, for each of `lines` lines,
 * with a triangle filter whose width grows with the reduction (a downscale averages every source
 * pixel, an upscale is bilinear). Yields after each output position.
 */
function* passWork(
  get: (i: number, c: number, line: number) => number,
  srcLen: number,
  srcOff: number,
  dstLen: number,
  lines: number,
  put: (i: number, c: number, line: number, v: number) => void,
): Work<void> {
  const scale = srcLen / dstLen;
  const support = Math.max(1, scale);
  for (let i = 0; i < dstLen; i++) {
    const center = (i + 0.5) * scale - 0.5;
    const lo = Math.max(0, Math.floor(center - support));
    const hi = Math.min(srcLen - 1, Math.ceil(center + support));
    const weights: number[] = [];
    let total = 0;
    for (let j = lo; j <= hi; j++) {
      const w = Math.max(0, 1 - Math.abs(j - center) / support);
      weights.push(w);
      total += w;
    }
    if (total === 0) {
      weights.fill(0);
      weights[Math.min(weights.length - 1, Math.max(0, Math.round(center) - lo))] = 1;
      total = 1;
    }
    for (let line = 0; line < lines; line++) {
      for (let c = 0; c < 4; c++) {
        let v = 0;
        for (let k = 0; k < weights.length; k++) if (weights[k]) v += weights[k] * get(srcOff + lo + k, c, line);
        put(i, c, line, v / total);
      }
    }
    yield;
  }
}

function* resampleWork(img: Raster, src: { x: number; y: number; w: number; h: number }, dw: number, dh: number): Work<Raster> {
  // Horizontal: src.w → dw, for each of src.h rows.
  const mid = new Float32Array(dw * src.h * 4);
  yield* passWork(
    (x, c, row) => img.data[((src.y + row) * img.width + x) * 4 + c],
    src.w,
    src.x,
    dw,
    src.h,
    (x, c, row, v) => {
      mid[(row * dw + x) * 4 + c] = v;
    },
  );
  // Vertical: src.h → dh, for each of dw columns.
  const out = new Uint8Array(dw * dh * 4);
  yield* passWork(
    (y, c, col) => mid[(y * dw + col) * 4 + c],
    src.h,
    0,
    dh,
    dw,
    (y, c, col, v) => {
      out[(y * dw + col) * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
    },
  );
  return { width: dw, height: dh, data: out };
}

/** Resample the `src` rectangle of `img` to `dw`x`dh` (see passWork). */
export const resample = (img: Raster, src: { x: number; y: number; w: number; h: number }, dw: number, dh: number): Raster => runSync(resampleWork(img, src, dw, dh));

/** Three box blurs of radius `r` along one line of RGB triples: close to a Gaussian, linear in time. */
function blurLine(line: Float32Array, n: number, r: number): Float32Array {
  let a = line;
  for (let pass = 0; pass < 3; pass++) {
    const b = new Float32Array(n * 3);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += a[Math.min(n - 1, Math.max(0, k)) * 3 + c];
      for (let i = 0; i < n; i++) {
        b[i * 3 + c] = sum / (2 * r + 1);
        sum += a[Math.min(n - 1, i + r + 1) * 3 + c] - a[Math.max(0, i - r) * 3 + c];
      }
    }
    a = b;
  }
  return a;
}

/**
 * Fill a padded frame's bands so they read as part of the picture: each band continues the image's
 * own edge (its first/last row, or first/last column), blurred along the edge and eased toward that
 * side's average colour the further it gets from the picture. A gradient carries on across the
 * seam instead of meeting one flat colour (the old fill: the mean of the whole edge ring).
 */
function* padWork(scaled: Raster, w: number, h: number, dst: { x: number; y: number; w: number; h: number }): Work<Raster> {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < dst.h; y++) {
    out.set(scaled.data.subarray(y * dst.w * 4, (y + 1) * dst.w * 4), ((dst.y + y) * w + dst.x) * 4);
  }
  const edge = (horizontal: boolean, first: boolean): { line: Float32Array; mean: [number, number, number] } => {
    const n = horizontal ? dst.w : dst.h;
    const line = new Float32Array(n * 3);
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < n; i++) {
      const sx = horizontal ? i : first ? 0 : dst.w - 1;
      const sy = horizontal ? (first ? 0 : dst.h - 1) : i;
      const o = (sy * dst.w + sx) * 4;
      line[i * 3] = scaled.data[o];
      line[i * 3 + 1] = scaled.data[o + 1];
      line[i * 3 + 2] = scaled.data[o + 2];
      r += scaled.data[o];
      g += scaled.data[o + 1];
      b += scaled.data[o + 2];
    }
    return { line: blurLine(line, n, Math.max(3, Math.round(n / 28))), mean: [r / n, g / n, b / n] };
  };
  const paint = (x: number, y: number, line: Float32Array, i: number, mean: [number, number, number], t: number) => {
    const o = (y * w + x) * 4;
    const k = 0.75 * t;
    out[o] = Math.round(line[i * 3] * (1 - k) + mean[0] * k);
    out[o + 1] = Math.round(line[i * 3 + 1] * (1 - k) + mean[1] * k);
    out[o + 2] = Math.round(line[i * 3 + 2] * (1 - k) + mean[2] * k);
    out[o + 3] = 255;
  };
  if (dst.y > 0 || dst.y + dst.h < h) {
    // Bands above and below: rows of the edge, x following the picture.
    const top = edge(true, true);
    const bottom = edge(true, false);
    for (let y = 0; y < h; y++) {
      if (y >= dst.y && y < dst.y + dst.h) continue;
      const above = y < dst.y;
      const band = above ? dst.y : h - dst.y - dst.h;
      const t = band ? (above ? dst.y - y : y - (dst.y + dst.h) + 1) / band : 0;
      for (let x = 0; x < w; x++) {
        const i = Math.min(dst.w - 1, Math.max(0, x - dst.x));
        paint(x, y, above ? top.line : bottom.line, i, above ? top.mean : bottom.mean, t);
      }
      yield;
    }
  }
  if (dst.x > 0 || dst.x + dst.w < w) {
    // Bands left and right: columns of the edge, y following the picture.
    const left = edge(false, true);
    const right = edge(false, false);
    for (let y = dst.y; y < dst.y + dst.h; y++) {
      const i = y - dst.y;
      for (let x = 0; x < w; x++) {
        if (x >= dst.x && x < dst.x + dst.w) continue;
        const onLeft = x < dst.x;
        const band = onLeft ? dst.x : w - dst.x - dst.w;
        const t = band ? (onLeft ? dst.x - x : x - (dst.x + dst.w) + 1) / band : 0;
        paint(x, y, onLeft ? left.line : right.line, i, onLeft ? left.mean : right.mean, t);
      }
      yield;
    }
  }
  return { width: w, height: h, data: out };
}

function* fitWork(img: Raster, w: number, h: number, mode: "crop" | "pad"): Work<Raster> {
  const { src, dst } = fitGeometry(img.width, img.height, w, h, mode);
  if (mode === "crop") return yield* resampleWork(img, src, w, h);
  const scaled = yield* resampleWork(img, src, dst.w, dst.h);
  return yield* padWork(scaled, w, h, dst);
}

/** `img` made exactly `w`x`h`: cropped (centred) or padded (edge-extended bands), then resampled. */
export const fitRaster = (img: Raster, w: number, h: number, mode: "crop" | "pad"): Raster => runSync(fitWork(img, w, h, mode));

/* ───────────────────────────── the fit, with whichever engine loads ───────────────────────────── */

type SharpFn = (input?: Buffer | Uint8Array, opts?: Record<string, unknown>) => {
  ensureAlpha(): ReturnType<SharpFn>;
  raw(): ReturnType<SharpFn>;
  png(opts?: Record<string, unknown>): ReturnType<SharpFn>;
  jpeg(opts?: Record<string, unknown>): ReturnType<SharpFn>;
  flatten(opts?: Record<string, unknown>): ReturnType<SharpFn>;
  toBuffer(opts: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number; channels: number } }>;
  toBuffer(): Promise<Buffer>;
};

let sharpLoad: Promise<SharpFn | null> | null = null;
/** Tests force the pure-JS path with this. */
let sharpDisabled = false;
export function setSharpDisabled(off: boolean): void {
  sharpDisabled = off;
}

/** sharp, when its native binary loads on this machine; null otherwise (never throws). */
export async function loadSharp(): Promise<SharpFn | null> {
  if (sharpDisabled) return null;
  sharpLoad ??= (async () => {
    try {
      // A variable specifier keeps the bundler from trying to pack the native module.
      const name = "sharp";
      const mod = (await import(/* webpackIgnore: true */ name)) as { default?: SharpFn } & SharpFn;
      const fn = (mod.default ?? mod) as SharpFn;
      // Load the binary now: a missing platform build throws here, not at the first image.
      await fn(Buffer.from(encodePng({ width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }))).png().toBuffer();
      return fn;
    } catch {
      return null;
    }
  })();
  return sharpLoad;
}

export interface FittedImage {
  buf: Buffer;
  /** By the bytes, never by a file name: "image/png", "image/jpeg", "image/webp" — "" when they are no image. */
  mime: string;
  width: number;
  height: number;
  /** "native": no engine here could decode it, so it is the made image, unchanged. */
  fit: FitMode | "native";
  engine: "sharp" | "js" | "none";
}

/**
 * `buf` (a made image) as exactly `w`x`h`. With `maxBytes`, a PNG over it is re-encoded as JPEG
 * (sharp only; the JS path writes PNG and the caller notes the size).
 */
export async function fitImage(buf: Buffer, w: number, h: number, opts: { maxBytes?: number } = {}): Promise<FittedImage> {
  const sharp = await loadSharp();
  let img: Raster | null = null;
  let engine: FittedImage["engine"] = "js";
  if (sharp) {
    try {
      const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      img = { width: info.width, height: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
      engine = "sharp";
    } catch {
      img = null;
    }
  }
  if (!img && isPng(buf)) {
    try {
      img = await runAsync(decodeWork(buf));
      engine = "js";
    } catch {
      img = null;
    }
  }
  if (!img) {
    const size = imageSize(buf);
    return { buf, mime: size ? MIME_OF[size.type] : "", width: size?.width ?? 0, height: size?.height ?? 0, fit: "native", engine: "none" };
  }

  const mode = fitModeFor(img.width, img.height, w, h);
  // "exact" still resizes (a model's 1024x1280 is a 1080x1350 post) and trims the 16 px rounding.
  const fitted = img.width === w && img.height === h ? img : await runAsync(fitWork(img, w, h, mode === "pad" ? "pad" : "crop"));

  if (engine === "sharp" && sharp) {
    const input = { raw: { width: fitted.width, height: fitted.height, channels: 4 } };
    const png = await sharp(Buffer.from(fitted.data.buffer, fitted.data.byteOffset, fitted.data.byteLength), input).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    if (opts.maxBytes && png.length > opts.maxBytes) {
      for (const quality of [90, 82, 74]) {
        const jpg = await sharp(Buffer.from(fitted.data.buffer, fitted.data.byteOffset, fitted.data.byteLength), input).flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true }).toBuffer();
        if (jpg.length <= opts.maxBytes || quality === 74) return { buf: jpg, mime: "image/jpeg", width: w, height: h, fit: mode, engine };
      }
    }
    return { buf: png, mime: "image/png", width: fitted.width, height: fitted.height, fit: mode, engine };
  }
  return { buf: Buffer.from(await runAsync(encodeWork(fitted))), mime: "image/png", width: fitted.width, height: fitted.height, fit: mode, engine };
}
