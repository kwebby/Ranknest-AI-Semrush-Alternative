/**
 * Draws sample images on this computer with sharp: flat shapes, the request's own headline and colours, and a
 * simple drawing that suits the subject. It never draws logos or people. A reference image only sets the
 * colours, unless the prompt says it's a photo, screenshot or logo to include: then that image is placed in it.
 */
import { seeded } from "../../world";

interface Image { resize(w: number, h: number, o?: object): Image; composite(list: object[]): Image; png(o?: object): Image; metadata(): Promise<{ width?: number; height?: number }>; removeAlpha(): Image; raw(): Image; toBuffer(): Promise<Buffer>; toBuffer(o: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number; channels: number } }> }
type Sharp = (input: Buffer, options?: object) => Image;

let loading: Promise<Sharp> | null = null;
async function sharp(): Promise<Sharp> {
  loading ??= (async () => {
    // Read from a variable, so the bundler doesn't try to pack sharp's native files.
    const name = "sharp";
    const mod = (await import(/* webpackIgnore: true */ name)) as { default?: Sharp };
    return (mod.default ?? mod) as Sharp;
  })();
  return loading;
}

/** What a prompt asks for, read from the app's own wording. */
export interface Brief {
  headline: string;
  support: string;
  page: string;
  credit: string;
  colours: string[];
  theme: "light" | "dark" | null;
  region: "left" | "right" | "top" | "bottom" | "center" | null;
  /** How many of the reference images are for style, people, screenshots and the logo, in that order. */
  style: number;
  people: number;
  screens: number;
  logo: boolean;
  subject: string;
}

export function readPrompt(prompt: string, references = 0): Brief {
  const find = (re: RegExp) => re.exec(prompt)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  const noWords = /Text: no words|Do not place any text|no text,? no logos|No text\b/i.test(prompt);
  let headline = noWords ? "" : find(/HEADLINE:\s*"([^"]{1,160})"/) || find(/spelled exactly(?: as written)?[^"]{0,90}:\s*"([^"]{1,160})"/i) || find(/Set the headline "([^"]{1,160})"/i);
  if (/Set it in ALL CAPS/.test(prompt)) headline = headline.toUpperCase();
  const support = noWords ? "" : find(/SUPPORTING TEXT:\s*"([^"]{1,400})"/) || find(/secondary line "([^"]{1,160})"/i);
  // Colours only count where the prompt sets them. A template's description names its own, which the brand replaces.
  const palette = find(/ONLY this exact palette:\s*([^.]+)/i) || find(/palette (?:from these exact colours|and little else):\s*([^.]+)/i) || find(/Use (#[0-9a-f]{6}) as the dominant accent/i) || find(/brand colou?rs? ([^.]*#[0-9a-f]{6}[^.]*)/i);
  const logo = references > 0 && /brand logo|brand's logo/i.test(prompt);
  const style = /FIRST reference image is a style reference/i.test(prompt) ? 1 : 0;
  const people = (prompt.match(/supplied person photo is/gi)?.length ?? 0) + (/provided reference photo/i.test(prompt) ? 1 : 0);
  const screens = Number(/(\d+) additional supplied images/i.exec(prompt)?.[1] ?? (/An additional supplied image/i.test(prompt) ? 1 : 0));
  const where = /Set the headline[^.]*occupying ([^,.]+(?:, vertically centred)?)/i.exec(prompt)?.[1] ?? "";
  const body = find(/The post, for its idea only[^\n]*\n"""\n([\s\S]{1,500}?)\n"""/) || find(/Illustrate its idea[^\n]*\n"""([\s\S]{1,500}?)"""/);
  return {
    headline, support,
    page: find(/reading "(\d{1,2}\/\d{1,2})"/), credit: find(/credit line at the bottom:\s*([^\n]+?)\.?(?:\n|$)/),
    colours: [...new Set((palette.match(/#[0-9a-f]{6}/gi) ?? []).map((c) => c.toLowerCase()))].slice(0, 6),
    theme: /Use a LIGHT background/i.test(prompt) ? "light" : /Use a DARK background/i.test(prompt) ? "dark" : null,
    region: /left/.test(where) ? "left" : /right/.test(where) ? "right" : /upper|top/.test(where) ? "top" : /lower|bottom/.test(where) ? "bottom" : /centre/.test(where) ? "center" : null,
    style, people: Math.min(people, references), screens: Math.min(screens, references), logo,
    subject: [find(/Visual direction:\s*([^\n]+)/), find(/Background:\s*([^.]+)/), headline, support, body].filter(Boolean).join(" ") || prompt.slice(0, 500),
  };
}

/* ───────────────────────────── colours ───────────────────────────── */

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb): string => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
const mix = (a: string, b: string, t: number): string => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t) as Rgb);
const light = (c: string): number => { const [r, g, b] = rgb(c).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string): number => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const vivid = (c: string): number => { const v = rgb(c); return Math.max(...v) - Math.min(...v); };

interface Colours { back: string; far: string; near: string; accent: string; ink: string }
const SETS: [back: string, far: string, near: string, accent: string][] = [
  ["#173b2d", "#25543f", "#3a7357", "#f2b84b"], ["#e2ecf3", "#bcd2e1", "#7fa6c0", "#d9552b"], ["#f4ead7", "#e2d0ad", "#b99a68", "#2f6b4f"], ["#14213d", "#24365c", "#3d5488", "#fca311"],
  ["#fbe9e1", "#f0c3ad", "#d98b6a", "#264653"], ["#ecf1e5", "#c9d8ba", "#8faa74", "#b5442e"], ["#0b3c49", "#14606f", "#2a8c8c", "#ffd166"], ["#eceff1", "#cfd8dc", "#90a4ae", "#00695c"],
];

function coloursFrom(list: string[], theme: Brief["theme"], seed: string): Colours {
  let set: [string, string, string, string];
  if (list.length) {
    const byLight = [...list].sort((a, b) => light(a) - light(b)), accent = [...list].sort((a, b) => vivid(b) - vivid(a))[0];
    const others = byLight.filter((c) => c !== accent);
    const wantLight = theme ? theme === "light" : others.length ? light(others[others.length - 1]) > 0.6 : light(accent) < 0.35;
    const back = wantLight ? (others.length && light(others[others.length - 1]) > 0.55 ? others[others.length - 1] : mix(accent, "#ffffff", 0.9)) : others.length && light(others[0]) < 0.2 ? others[0] : mix(accent, "#0c1210", 0.82);
    set = [back, mix(back, accent, 0.2), mix(back, accent, 0.45), accent];
  } else {
    const options = SETS.filter((s) => !theme || light(s[0]) > 0.5 === (theme === "light"));
    set = options[Math.floor(seeded(`colours|${seed}`) * options.length)];
  }
  const [back, far, near, accent] = set;
  return { back, far, near, accent, ink: contrast(back, "#ffffff") > contrast(back, "#14201a") ? "#ffffff" : "#14201a" };
}

/** The main colours of an image, for work that has to match it. */
export async function coloursOf(image: Buffer): Promise<string[]> {
  try {
    const { data, info } = await (await sharp())(image).resize(4, 4, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const out: string[] = [];
    for (let i = 0; i + 2 < data.length; i += info.channels) out.push(hex([data[i], data[i + 1], data[i + 2]]));
    const sortedByLight = out.sort((a, b) => light(a) - light(b)), bright = [...out].sort((a, b) => vivid(b) - vivid(a))[0];
    return [...new Set([sortedByLight[0], bright, sortedByLight[sortedByLight.length - 1]])];
  } catch { return []; }
}

/** Draws an SVG as a PNG, with any pictures placed on top. */
export async function drawSvg(svg: string, layers: { input: Buffer; left: number; top: number }[] = []): Promise<Buffer> {
  return (await sharp())(Buffer.from(svg)).composite(layers).png({ compressionLevel: 9 }).toBuffer();
}
export async function pictureSize(image: Buffer): Promise<{ width: number; height: number } | null> {
  try { const m = await (await sharp())(image).metadata(); return m.width && m.height ? { width: m.width, height: m.height } : null; } catch { return null; }
}

/* ───────────────────────────── drawings, each on a 100 × 100 grid ───────────────────────────── */

type Draw = (c: Colours) => string;
const DRAWINGS: [RegExp, Draw][] = [
  [/tent|camp(?!ing stove)|waterproof|flysheet/i, (c) => `<path d="M6 84 50 16 94 84Z" fill="${c.accent}"/><path d="M50 16 33 84H67Z" fill="${mix(c.accent, "#000000", 0.35)}"/><path d="M50 16 45 84H55Z" fill="${mix(c.accent, "#000000", 0.6)}"/><path d="M50 16V7M6 84 0 92M94 84l6 8" stroke="${c.ink}" stroke-width="2" stroke-linecap="round"/>`],
  [/boot|shoe|runner|running|sneaker|footwear/i, (c) => `<path d="M14 30c7 6 17 5 24-3l17 23c6 8 16 10 26 12 10 3 14 8 14 16H10c-3-16-2-34 4-48Z" fill="${c.accent}"/><path d="M10 78h85v6c0 3-2 5-5 5H15c-3 0-5-2-5-5Z" fill="${c.ink}"/><path d="m45 42 9-6m-3 14 9-6m-3 14 9-6" stroke="${c.ink}" stroke-width="3" stroke-linecap="round"/><path d="M18 89v5m14-5v5m14-5v5m14-5v5m14-5v5m14-5v5" stroke="${c.ink}" stroke-width="5"/>`],
  [/backpack|rucksack|pack\b|packing|day hike|checklist for|daypack/i, (c) => `<path d="M38 18c0-16 24-16 24 0" fill="none" stroke="${c.ink}" stroke-width="5"/><rect x="22" y="18" width="56" height="72" rx="18" fill="${c.accent}"/><rect x="30" y="54" width="40" height="28" rx="7" fill="${mix(c.accent, "#000000", 0.3)}"/><path d="M22 40h56" stroke="${mix(c.accent, "#000000", 0.45)}" stroke-width="4"/><rect x="14" y="50" width="10" height="28" rx="5" fill="${c.near}"/><rect x="76" y="50" width="10" height="28" rx="5" fill="${c.near}"/>`],
  [/stove|cook|fire|fuel|flame/i, (c) => `<rect x="24" y="24" width="52" height="32" rx="5" fill="${c.near}"/><rect x="18" y="20" width="64" height="7" rx="3" fill="${c.ink}"/><path d="M50 60c10 9 12 14 8 21H42c-4-7-2-12 8-21Z" fill="${c.accent}"/><path d="M28 82h44M36 82l-9 13M64 82l9 13" stroke="${c.ink}" stroke-width="5" stroke-linecap="round"/>`],
  [/jacket|down\b|synthetic|merino|layer|clothing|wear/i, (c) => `<path d="M36 12h28l8 8 20 58-14 6-11-31v37H33V53L22 84 8 78l20-58Z" fill="${c.accent}"/><path d="M50 14v76" stroke="${c.ink}" stroke-width="2.5"/><path d="M34 34h32M33 50h34M33 66h34" stroke="${mix(c.accent, "#000000", 0.35)}" stroke-width="3"/><path d="M38 12q12 14 24 0" fill="none" stroke="${c.ink}" stroke-width="3"/>`],
  [/sleeping bag|sleep/i, (c) => `<path d="M32 16c9-11 27-11 36 0l10 58c2 14-9 20-28 20S20 88 22 74Z" fill="${c.accent}"/><ellipse cx="50" cy="26" rx="14" ry="11" fill="${mix(c.accent, "#000000", 0.55)}"/><path d="M27 46h46M25 60h50M23 74h54" stroke="${mix(c.accent, "#000000", 0.3)}" stroke-width="3"/>`],
  [/hik|trail|mountain|outdoor|map|route|walk/i, (c) => `<path d="M0 88 34 26l17 29 14-18 35 51Z" fill="${c.accent}"/><path d="m34 26 12 20-9-2-7 5-6-5Z" fill="${c.ink}"/><circle cx="80" cy="20" r="10" fill="${c.near}"/><path d="M8 96c24-13 40 4 84-10" fill="none" stroke="${c.ink}" stroke-width="3" stroke-dasharray="6 6"/>`],
  [/seo|keyword|rank|traffic|search|growth|analytic|data|chart|report|market|sales|business|result/i, (c) => `<rect x="10" y="58" width="15" height="32" rx="3" fill="${c.near}"/><rect x="32" y="44" width="15" height="46" rx="3" fill="${c.near}"/><rect x="54" y="30" width="15" height="60" rx="3" fill="${c.near}"/><rect x="76" y="14" width="15" height="76" rx="3" fill="${c.accent}"/><path d="m12 46 24-15 22 5 28-26" fill="none" stroke="${c.ink}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`],
  [/list|steps|how to|guide|plan|tips|mistake|checklist|write|content|article|blog/i, (c) => `<rect x="20" y="8" width="60" height="84" rx="7" fill="${c.near}"/><g stroke="${c.accent}" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="m30 28 5 5 9-10M30 50l5 5 9-10M30 72l5 5 9-10"/></g><path d="M52 29h19M52 51h19M52 73h19" stroke="${c.ink}" stroke-width="4" stroke-linecap="round"/>`],
];
const SHAPES: Draw = (c) => `<circle cx="42" cy="46" r="34" fill="${c.near}"/><circle cx="60" cy="58" r="26" fill="${c.accent}"/><path d="M10 92 34 52l24 40Z" fill="${c.ink}"/>`;

const escape = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Roughly how wide text is, as a share of its size. Letters such as 中 are twice as wide as a. */
const wide = (s: string): number => [...s].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 1 : /[A-ZMW@%&]/.test(ch) ? 0.71 : /[il.,:;'!| ]/.test(ch) ? 0.3 : 0.56), 0);

/** Text broken into lines that fit, at the biggest size that works. */
function fit(text: string, width: number, height: number, biggest: number, smallest: number): { lines: string[]; size: number } {
  const words = /\s/.test(text.trim()) ? text.trim().split(/\s+/) : [...(text.match(/.{1,14}/gu) ?? [])];
  for (let size = biggest; ; size -= Math.max(1, size * 0.06)) {
    const lines: string[] = [];
    let current = "";
    for (const w of words) {
      const next = current ? `${current} ${w}` : w;
      if (current && wide(next) * size > width) { lines.push(current); current = w; } else current = next;
    }
    if (current) lines.push(current);
    const fits = lines.length * size * 1.16 <= height && lines.every((l) => wide(l) * size <= width);
    if (fits || size <= smallest) return { lines: lines.slice(0, Math.max(1, Math.floor(height / (size * 1.16)))), size };
  }
}

const FONT = "Avenir Next, Helvetica Neue, Arial, sans-serif";
const textBlock = (lines: string[], x: number, y: number, size: number, fill: string, weight: number, anchor = "start"): string =>
  lines.map((l, i) => `<text x="${x}" y="${Math.round(y + size * 0.82 + i * size * 1.16)}" font-family="${FONT}" font-weight="${weight}" font-size="${Math.round(size)}" fill="${fill}" text-anchor="${anchor}">${escape(l)}</text>`).join("");

export interface PictureRequest { prompt: string; width: number; height: number; headline?: string; seed?: string; references?: Buffer[] }

/** A PNG of exactly the size asked for. The same request always gives the same picture. */
export async function picture(q: PictureRequest): Promise<Buffer> {
  const w = Math.max(64, Math.min(4096, Math.round(q.width))), h = Math.max(64, Math.min(4096, Math.round(q.height)));
  const refs = q.references ?? [], brief = readPrompt(q.prompt, refs.length), seed = q.seed ?? `${q.prompt.slice(0, 400)}|${w}x${h}`;
  const headline = q.headline ?? brief.headline, end = q.prompt.slice(-260);

  // Colours come from the prompt, then from a reference to match, then from the subject.
  const matchTo = !brief.colours.length && refs.length && !(brief.logo && refs.length === 1) ? await coloursOf(refs[brief.style ? 0 : refs.length - (brief.logo ? 2 : 1)] ?? refs[0]) : [];
  let c = coloursFrom(brief.colours.length ? brief.colours : matchTo, brief.theme, brief.subject.slice(0, 60) + (q.seed ?? ""));
  const shift = /\bdarker\b/i.test(end) ? "#000000" : /\b(brighter|lighter)\b/i.test(end) ? "#ffffff" : /\bwarmer\b/i.test(end) ? "#f08a24" : /\bcooler\b/i.test(end) ? "#2478d0" : "";
  if (shift) { const back = mix(c.back, shift, 0.28); c = { ...c, back, far: mix(c.far, shift, 0.22), ink: contrast(back, "#ffffff") > contrast(back, "#14201a") ? "#ffffff" : "#14201a" }; }
  if (contrast(c.accent, c.back) < 1.8) c = { ...c, accent: light(c.back) > 0.4 ? mix(c.accent, "#000000", 0.5) : mix(c.accent, "#ffffff", 0.5) };

  const draw = DRAWINGS.find(([re]) => re.test(brief.subject))?.[1] ?? DRAWINGS.find(([re]) => re.test(q.prompt.slice(0, 1200).replace(/"[^"]*"/g, "")) && !q.headline)?.[1] ?? SHAPES;
  const r = (name: string) => seeded(`${name}|${seed}`), m = Math.round(Math.min(w, h) * 0.08), small = w < 420;
  const hill = (y: number, rise: number, fill: string, name: string) => `<path d="M0 ${Math.round(h * y)} C ${Math.round(w * 0.25)} ${Math.round(h * (y - rise * (0.6 + r(name))))}, ${Math.round(w * 0.55)} ${Math.round(h * (y + rise * 0.7))}, ${w} ${Math.round(h * (y - rise * 0.5))} V ${h} H 0 Z" fill="${fill}"/>`;
  // The sun stays clear of the words: lower down on tall pictures, and behind the drawing on wide ones.
  const sun = !headline ? { x: 0.15 + r("sun") * 0.7, y: 0.2 } : h > w * 1.12 ? { x: 0.2, y: 0.6 } : { x: brief.region === "right" ? 0.14 : 0.86, y: 0.2 };
  const parts = [`<rect width="${w}" height="${h}" fill="${c.back}"/>`, `<circle cx="${Math.round(w * sun.x)}" cy="${Math.round(h * sun.y)}" r="${Math.round(Math.min(w, h) * 0.13)}" fill="${c.far}"/>`, hill(0.74, 0.14, c.far, "far"), hill(0.88, 0.1, mix(c.far, c.near, 0.55), "near")];

  const pictures = [...refs.slice(brief.style, brief.style + brief.people), ...refs.slice(brief.style + brief.people, brief.style + brief.people + brief.screens)];
  const tall = h > w * 1.12, words = !!headline, side = brief.region === "right" ? "right" : "left";
  const footer = brief.page || brief.credit ? Math.round(h * 0.07) : 0;
  // Where the words go, and where the drawing or supplied picture goes.
  const textBox = tall ? { x: m, y: m * 1.3, w: w - 2 * m, h: h * (brief.support ? 0.34 : 0.4) } : { x: side === "left" ? m : w * 0.46, y: m, w: w * 0.54 - m * 1.2, h: h * (brief.support ? 0.52 : 0.8) };
  const artSize = Math.min(tall ? w * 0.62 : w * 0.36, tall ? h * 0.38 : h * 0.62) * (words ? 1 : 1.25);
  const art = !words ? { x: (w - artSize) / 2, y: (h - artSize) / 2 } : tall ? { x: w - m - artSize, y: h - m - footer - artSize } : { x: side === "left" ? w - m - artSize : m, y: (h - artSize) / 2 };
  if (!pictures.length) parts.push(`<svg x="${Math.round(art.x)}" y="${Math.round(art.y)}" width="${Math.round(artSize)}" height="${Math.round(artSize)}" viewBox="0 0 100 100">${draw(c)}</svg>`);

  if (words) {
    const bigger = /\b(bigger|larger) (text|headline)/i.test(end) ? 1.2 : /\bsmaller (text|headline)/i.test(end) ? 0.8 : 1;
    const { lines, size } = fit(headline, textBox.w, textBox.h, Math.min(w, h) * (small ? 0.16 : 0.15) * bigger, small ? 14 : 22);
    const top = tall ? textBox.y : Math.max(m, (h - lines.length * size * 1.16 - (brief.support ? h * 0.2 : 0)) / 2);
    parts.push(`<rect x="${Math.round(textBox.x)}" y="${Math.round(top - size * 0.28)}" width="${Math.round(size * 1.2)}" height="${Math.max(3, Math.round(size * 0.1))}" fill="${c.accent}"/>`, textBlock(lines, Math.round(textBox.x), top, size, c.ink, 700));
    if (brief.support) {
      const y = top + lines.length * size * 1.16 + size * 0.3, sub = fit(brief.support.replace(/\s*\/\s*/g, " · "), textBox.w, (tall ? h * 0.2 : h * 0.3), Math.min(w, h) * 0.05, 16);
      parts.push(textBlock(sub.lines, Math.round(textBox.x), y, sub.size, c.ink, 500));
    }
  }
  const tiny = Math.max(12, Math.round(Math.min(w, h) * 0.026));
  if (brief.credit) parts.push(textBlock([brief.credit.replace(/\s{2,}/g, " ").slice(0, 60)], m, h - m - tiny * 0.2, tiny, c.ink, 500));
  if (brief.page) parts.push(textBlock([brief.page], w - m, m * 0.45, tiny, c.ink, 600, "end"));

  const lib = await sharp(), layers: object[] = [];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join("")}</svg>`;
  const place = async (image: Buffer, x: number, y: number, pw: number, ph: number, cover: boolean) => {
    try {
      const box = [Math.max(8, Math.round(pw)), Math.max(8, Math.round(ph))];
      let input = await lib(image).resize(box[0], box[1], { fit: cover ? "cover" : "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
      if (cover) input = await lib(input).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${box[0]}" height="${box[1]}"><rect width="${box[0]}" height="${box[1]}" rx="${Math.round(Math.min(...box) * 0.06)}"/></svg>`), blend: "dest-in" }]).png().toBuffer();
      layers.push({ input, left: Math.max(0, Math.min(w - box[0], Math.round(x))), top: Math.max(0, Math.min(h - box[1], Math.round(y))) });
    } catch { /* a picture that can't be read is left out */ }
  };
  const each = artSize / Math.max(1, Math.ceil(Math.sqrt(pictures.length)));
  for (const [i, p] of pictures.slice(0, 4).entries()) await place(p, art.x + (i % 2) * each, art.y + Math.floor(i / 2) * each, each * 0.97, each * 0.97, true);
  if (brief.logo && refs.length) { const size = Math.min(w, h) * 0.13; await place(refs[refs.length - 1], tall ? m : w - m - size, tall ? h - m - footer - size : h - m - size, size, size, false); }

  let image = lib(Buffer.from(svg));
  if (layers.length) image = image.composite(layers);
  return image.png({ compressionLevel: 8, palette: !layers.length }).toBuffer();
}

/** The size to draw for "1024x1536" or "auto", or for an aspect ratio. */
export function sizeFor(size: string, ratio = ""): { width: number; height: number } | null {
  const exact = /^(\d{2,4})x(\d{2,4})$/.exec(size);
  if (exact) return { width: Number(exact[1]), height: Number(exact[2]) };
  const shape = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(ratio);
  if (!shape) return size && size !== "auto" ? null : { width: 1024, height: 1024 };
  const a = Number(shape[1]), b = Number(shape[2]), scale = Math.sqrt((1024 * 1024) / (a * b)), even = (n: number) => Math.max(256, Math.round((n * scale) / 16) * 16);
  return a > 0 && b > 0 && a / b <= 8 && b / a <= 8 ? { width: even(a), height: even(b) } : null;
}
