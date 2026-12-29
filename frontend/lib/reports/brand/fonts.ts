/**
 * Fonts for client reports, embedded in the document as data: URIs.
 *
 * A report is printed by a browser window that may load nothing from the network
 * (lib/pdf/print.ts), and the render route's CSP lets fonts come only from data: URIs or this
 * server — and a font from this server would not load either, the document having an opaque
 * origin (app/api/reports/render/[docId]/route.ts). So a brand font has to travel inside the HTML.
 *
 * The first report that needs a family fetches it from Google Fonts (the css2 API, asking for
 * woff2 the way a current Chrome does), keeps the Latin and Latin Extended files in
 *   <data>/reports-brand/fonts/<family>_<weights>/faces.json + <sha256>.woff2
 * and every later report reads them from there, offline included. When the fetch fails (offline,
 * a family Google does not have) the report uses the system font: embedFont returns null and the
 * template's stack carries on without it, and the caller names it (missingFonts) so the user is
 * told. A failure is remembered for a minute so a batch of reports made offline does not wait on
 * the network for each one.
 *
 * One download per family serves every caller that asks while it runs, and it runs on its own
 * timeout only. A caller's signal (a superseded Settings preview, a Stopped report) ends that
 * caller's wait and nothing else: the download carries on for the others, and a cancel is never
 * remembered as a failure.
 *
 * The remote stylesheet is parsed, never passed through: the @font-face rules in the report are
 * written here from checked values (a family name of letters and spaces, numeric weights, a
 * unicode-range of hex ranges), so nothing Google — or anything between — sends can add CSS.
 *
 * Server-only. Under SEOFY_DATA_DIR, never public/ or process.cwd().
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";

/** A family name as Google Fonts spells them: letters, digits, spaces. */
const FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 ]{0,58}[A-Za-z0-9]$/;
const UNICODE_RANGE_RE = /^[Uu]\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?(?:,\s*[Uu]\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?)*$/;
const GSTATIC_RE = /^https:\/\/fonts\.gstatic\.com\/[A-Za-z0-9/_.-]+\.woff2$/;
/** The subsets a report needs: Latin plus accented Latin (French, German, Polish, Vietnamese-less). */
const SUBSETS = new Set(["latin", "latin-ext"]);
const FONT_MAX_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;
/** How long a real failure (offline, no such family, a timeout) is remembered. Short: the network comes back. */
const NEGATIVE_TTL_MS = 60_000;
/** A current Chrome: Google serves woff2 (and unicode-range subsets) by user agent. */
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";

interface Face {
  subset: string;
  style: "normal" | "italic";
  weightMin: number;
  weightMax: number;
  unicodeRange: string;
  /** "<sha256>.woff2" next to faces.json. */
  file: string;
}

export interface EmbeddedFont {
  family: string;
  /** @font-face rules with data: URIs, ready for a <style>. */
  faceCss: string;
  bytes: number;
}

export function reportFontsDir(): string {
  return path.join(dataDir(), "reports-brand", "fonts");
}

export const isFontFamilyName = (v: unknown): v is string => typeof v === "string" && FAMILY_RE.test(v.trim());

function cacheKey(family: string, weights: number[]): string {
  const slug = family.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `${slug}_${[...weights].sort((a, b) => a - b).join("-")}`;
}

const g = globalThis as typeof globalThis & {
  __rnReportFontCss?: Map<string, EmbeddedFont>;
  __rnReportFontMiss?: Map<string, number>;
  __rnReportFontLoading?: Map<string, Promise<EmbeddedFont | null>>;
};
const builtCss = (g.__rnReportFontCss ??= new Map());
const misses = (g.__rnReportFontMiss ??= new Map());
const loading = (g.__rnReportFontLoading ??= new Map());

/** The parsed @font-face blocks of a css2 answer, Latin subsets only, merged by file. */
export function parseGoogleCss(css: string, family: string): { subset: string; style: "normal" | "italic"; weight: number; unicodeRange: string; url: string }[] {
  const out: { subset: string; style: "normal" | "italic"; weight: number; unicodeRange: string; url: string }[] = [];
  const block = /\/\*\s*([a-z-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = block.exec(css))) {
    const subset = m[1];
    if (!SUBSETS.has(subset)) continue;
    const body = m[2];
    const fam = /font-family:\s*['"]?([^;'"]+)['"]?\s*;/.exec(body)?.[1]?.trim();
    if (!fam || fam.toLowerCase() !== family.toLowerCase()) continue;
    const style = /font-style:\s*(italic|normal)\s*;/.exec(body)?.[1] === "italic" ? "italic" : "normal";
    const weight = Number(/font-weight:\s*(\d{3})\s*;/.exec(body)?.[1]);
    const url = /src:\s*url\(([^)\s]+)\)\s*format\(['"]woff2['"]\)/.exec(body)?.[1] ?? "";
    const unicodeRange = /unicode-range:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? "";
    if (!Number.isFinite(weight) || weight < 100 || weight > 900) continue;
    if (!GSTATIC_RE.test(url) || !UNICODE_RANGE_RE.test(unicodeRange)) continue;
    out.push({ subset, style, weight, unicodeRange, url });
  }
  return out;
}

const isWoff2 = (buf: Buffer) => buf.length > 4 && buf.subarray(0, 4).toString("latin1") === "wOF2";

/** The download itself, on its own timeout: no caller's signal reaches it (see embedFont). */
async function fetchFaces(family: string, weights: number[], dir: string, fetchImpl: typeof fetch): Promise<Face[] | null> {
  const query = `${family.trim().replace(/ /g, "+")}:wght@${[...weights].sort((a, b) => a - b).join(";")}`;
  const sig = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await fetchImpl(`https://fonts.googleapis.com/css2?family=${query}&display=swap`, {
    headers: { "user-agent": UA, accept: "text/css,*/*;q=0.1" },
    signal: sig,
    cache: "no-store",
  });
  if (!res.ok) return null;
  const parsed = parseGoogleCss(await res.text(), family.trim());
  if (!parsed.length) return null;

  // One file per (url, style): a variable font answers every weight from the same file.
  const byFile = new Map<string, Face & { url: string }>();
  for (const p of parsed) {
    const key = `${p.url}|${p.style}`;
    const seen = byFile.get(key);
    if (seen) {
      seen.weightMin = Math.min(seen.weightMin, p.weight);
      seen.weightMax = Math.max(seen.weightMax, p.weight);
    } else {
      byFile.set(key, { subset: p.subset, style: p.style, weightMin: p.weight, weightMax: p.weight, unicodeRange: p.unicodeRange, file: "", url: p.url });
    }
  }
  await mkdir(dir, { recursive: true });
  const faces: Face[] = [];
  const files = new Map<string, string>(); // url → stored name
  for (const face of byFile.values()) {
    let name = files.get(face.url);
    if (!name) {
      const r = await fetchImpl(face.url, { signal: sig, cache: "no-store" });
      if (!r.ok) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!isWoff2(buf) || buf.length > FONT_MAX_BYTES) return null;
      name = `${createHash("sha256").update(buf).digest("hex")}.woff2`;
      const tmp = path.join(dir, `${name}.tmp-${process.pid}-${Date.now()}`);
      await writeFile(tmp, buf);
      await rename(tmp, path.join(dir, name));
      files.set(face.url, name);
    }
    faces.push({ subset: face.subset, style: face.style, weightMin: face.weightMin, weightMax: face.weightMax, unicodeRange: face.unicodeRange, file: name });
  }
  // faces.json last: a folder without it is a download that died half-way, and is fetched again.
  const tmp = path.join(dir, `faces.json.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmp, JSON.stringify({ family: family.trim(), weights, faces, fetchedAt: new Date().toISOString() }));
  await rename(tmp, path.join(dir, "faces.json"));
  return faces;
}

async function readCached(dir: string): Promise<Face[] | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(dir, "faces.json"), "utf8")) as { faces?: Face[] };
    const faces = Array.isArray(raw.faces) ? raw.faces : [];
    return faces.length &&
      faces.every(
        (f) =>
          /^[a-f0-9]{64}\.woff2$/.test(f.file) &&
          UNICODE_RANGE_RE.test(f.unicodeRange) &&
          Number.isFinite(f.weightMin) &&
          Number.isFinite(f.weightMax),
      )
      ? faces
      : null;
  } catch {
    return null;
  }
}

async function buildCss(family: string, faces: Face[], dir: string): Promise<EmbeddedFont | null> {
  const rules: string[] = [];
  let bytes = 0;
  const uris = new Map<string, string>();
  for (const f of faces) {
    let uri = uris.get(f.file);
    if (!uri) {
      const buf = await readFile(path.join(dir, f.file));
      if (!isWoff2(buf)) return null;
      bytes += buf.length;
      uri = `data:font/woff2;base64,${buf.toString("base64")}`;
      uris.set(f.file, uri);
    }
    const weight = f.weightMin === f.weightMax ? String(f.weightMin) : `${f.weightMin} ${f.weightMax}`;
    rules.push(
      `@font-face{font-family:"${family}";font-style:${f.style === "italic" ? "italic" : "normal"};font-weight:${weight};font-display:block;src:url(${uri}) format("woff2");unicode-range:${f.unicodeRange};}`,
    );
  }
  return rules.length ? { family, faceCss: rules.join("\n"), bytes } : null;
}

/** A cancel, as opposed to a failure. The download's own timeout is a TimeoutError: a failure. */
const isAbort = (err: unknown) => (err as { name?: string } | null)?.name === "AbortError";

/** The shared download for one family and weights: cache, network, or a remembered failure. Never throws. */
async function loadFont(key: string, family: string, weights: number[], fetchImpl: typeof fetch, now: number): Promise<EmbeddedFont | null> {
  const dir = path.join(reportFontsDir(), key);
  try {
    let faces = await readCached(dir);
    if (!faces) {
      const missAt = misses.get(key);
      if (missAt !== undefined && now - missAt < NEGATIVE_TTL_MS) return null;
      faces = await fetchFaces(family, weights, dir, fetchImpl);
      if (!faces) {
        misses.set(key, now);
        return null;
      }
    }
    const css = await buildCss(family, faces, dir);
    if (css) {
      builtCss.set(key, css);
      misses.delete(key);
    }
    return css;
  } catch (err) {
    // Only a real failure is remembered. Nothing here hands the download a caller's signal, but a
    // cancel that reaches it all the same must not keep the font from the next report.
    if (!isAbort(err)) misses.set(key, now);
    return null;
  } finally {
    loading.delete(key);
  }
}

/** The shared download as one caller sees it: null as soon as that caller's own signal aborts. */
function forCaller(job: Promise<EmbeddedFont | null>, signal: AbortSignal | undefined): Promise<EmbeddedFont | null> {
  if (!signal) return job;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const stop = () => resolve(null);
    signal.addEventListener("abort", stop, { once: true });
    void job.then((font) => {
      signal.removeEventListener("abort", stop);
      resolve(font);
    });
  });
}

/**
 * The @font-face CSS for one family at these weights, from the cache or fetched once. Null when it
 * cannot be had (offline, unknown family, a malformed answer) or when this caller's `signal`
 * aborts first: use the system stack instead. Never throws.
 *
 * Callers asking for the same family at once share one download, and an abort only ends the
 * aborting caller's wait (the others still get the font, and nothing is remembered as missing).
 */
export async function embedFont(
  family: string,
  weights: number[],
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<EmbeddedFont | null> {
  if (!isFontFamilyName(family)) return null;
  const name = family.trim();
  const ws = [...new Set(weights.filter((w) => Number.isInteger(w) && w >= 100 && w <= 900))].sort((a, b) => a - b);
  if (!ws.length) return null;
  const key = cacheKey(name, ws);
  const hit = builtCss.get(key);
  if (hit) return hit;
  if (opts.signal?.aborted) return null;

  let job = loading.get(key);
  if (!job) {
    job = loadFont(key, name, ws, opts.fetchImpl ?? fetch, opts.now ?? Date.now());
    loading.set(key, job);
  }
  return forCaller(job, opts.signal);
}

/** Test hook: forget what this process remembers (the files on disk stay). */
export function resetFontMemory(): void {
  builtCss.clear();
  misses.clear();
  loading.clear();
}
