/**
 * A site's colours, fonts, logo and screenshot for Brand Voice, as crawler/brand.py returns them. They're read
 * from the page's own styles. SAFETY: every picture is sent as a data: address made from the site's own file,
 * because the app shows them, and a link would make it load a picture from another site.
 */
import { escapeXml } from "../../reply";
import { drawSvg, picture } from "../ai/images";
import { all, metaOf, parse, rawText, rendered, resolve, textOf, type El, type Fetched } from "./html";
import { open } from "./read";

type Rule = { selector: string; set: Record<string, string> };
const GENERIC = new Set("sans-serif serif monospace system-ui ui-sans-serif ui-serif ui-monospace ui-rounded inherit -apple-system blinkmacsystemfont cursive emoji math fangsong roboto helvetica arial".split(" ").concat("segoe ui", "helvetica neue", "apple color emoji", "noto sans"));
const families = (value: string): string[] => value.split(",").map((f) => f.trim().replace(/^['"]|['"]$/g, "").trim()).filter((f) => f && f.length < 40 && !f.startsWith("var(") && !GENERIC.has(f.toLowerCase()));

/** The rules in a page's styles, in order. Rules inside @media and other blocks are left out. */
function rulesOf(css: string): Rule[] {
  const out: Rule[] = [];
  for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@[a-z-]+[^{};]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const set = Object.fromEntries(body.split(";").map((d) => { const at = d.indexOf(":"); return [d.slice(0, at).trim().toLowerCase(), d.slice(at + 1).trim()] as const; }).filter(([name, value]) => name && value));
    for (const selector of selectors.split(",")) out.push({ selector: selector.trim().toLowerCase(), set });
  }
  return out;
}

const hex = (value: string): string | null => {
  const h = /#([0-9a-f]{3,8})\b/i.exec(value)?.[1].toLowerCase();
  if (h) return h.length === 3 || h.length === 4 ? `#${[...h.slice(0, 3)].map((c) => c + c).join("")}` : h.length >= 6 ? `#${h.slice(0, 6)}` : null;
  const rgb = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(value);
  return rgb && rgb.slice(1).every((n) => Number(n) < 256) ? `#${rgb.slice(1).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}` : null;
};
const rgb = (colour: string): string => `rgb(${[1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)).join(", ")})`;
const SIZES: Record<string, string> = { h1: "32px", h2: "24px", h3: "18.72px" };

/** A file on the site as a data: address, or null when it isn't a small picture. */
async function asData(url: string): Promise<string | null> {
  const r = await open(url), type = "page" in r ? (r.page.headers["content-type"] ?? "").split(";")[0] : "";
  // A made-up site's pictures are all SVG. Its text must not be able to load anything else.
  if (!("page" in r) || r.page.finalStatus !== 200 || type !== "image/svg+xml" || /<script|<foreignObject|<image|\bon\w+\s*=|(?:href|src)\s*=|url\(/i.test(r.page.html)) return null;
  const data = `data:${type};base64,${Buffer.from(r.page.html).toString("base64")}`;
  return data.length <= 4000 ? data : null;
}

/** A drawing of the top of the page, with its own colours and words. */
async function screenshot(name: string, menu: string[], title: string, lead: string, c: { brand: string; ink: string; back: string; soft: string }): Promise<string> {
  const wrap = (text: string, width: number, most: number) => {
    const lines: string[] = [""];
    for (const word of text.split(" ")) { const line = lines[lines.length - 1]; if (`${line} ${word}`.length > width && line) lines.push(word); else lines[lines.length - 1] = line ? `${line} ${word}` : word; }
    return lines.slice(0, most);
  };
  const rows = (lines: string[], y: number, step: number, style: string) => lines.map((l, i) => `<text x="280" y="${y + i * step}" ${style}>${escapeXml(l)}</text>`).join("");
  const heading = wrap(title, 34, 2), top = 190 + heading.length * 54, text = wrap(lead, 78, 3), at = top + text.length * 30 + 10;
  let x = 360;
  const links = menu.slice(0, 7).map((m) => { const here = x; x += m.length * 9 + 28; return here < 1180 ? `<text x="${here}" y="47" font-family="sans-serif" font-size="16" fill="${c.brand}">${escapeXml(m)}</text>` : ""; }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="${c.back}"/><rect width="1280" height="72" fill="${c.soft}"/><rect x="32" y="20" width="32" height="32" rx="7" fill="${c.brand}"/><text x="78" y="43" font-family="serif" font-weight="700" font-size="20" fill="${c.ink}">${escapeXml(name)}</text>${links}${rows(heading, 180, 54, `font-family="serif" font-weight="700" font-size="42" fill="${c.brand}"`)}${rows(text, top, 30, `font-family="sans-serif" font-size="19" fill="${c.ink}"`)}</svg>`;
  const height = Math.max(120, 800 - at);
  return (await drawSvg(svg, [{ input: await picture({ prompt: title, width: 720, height, seed: name }), left: 280, top: Math.min(at, 800 - height) }])).toString("base64");
}

export async function brand(asked: string, page: Fetched): Promise<object> {
  const root = parse(rendered(page.html)), css = all(root, "style").map(rawText).join("\n"), rules = rulesOf(css), body = all(root, "body")[0] ?? root;
  const variables = Object.fromEntries(rules.filter((r) => r.selector === ":root").flatMap((r) => Object.entries(r.set)).filter(([k]) => k.startsWith("--")));
  const value = (v: string | undefined): string => (v ?? "").replace(/var\((--[\w-]+)[^)]*\)/g, (_, n: string) => variables[n] ?? "");
  const own = (el: El, name: string): string => value(rules.filter((r) => r.set[name] && (r.selector === el.tag || (r.selector.startsWith(".") && (el.attrs.class ?? "").toLowerCase().split(/\s+/).includes(r.selector.slice(1))))).at(-1)?.set[name]);
  const inherited = (el: El | null, name: string): string => (el ? own(el, name) || inherited(el.parent, name) : "");
  const ink = hex(own(body, "color")) ?? "#000000", font = (el: El) => inherited(el, "font-family") || (/(?:\d+px(?:\/[\d.]+)?\s+)(.+)$/.exec(inherited(el, "font"))?.[1] ?? "serif");

  const colours = new Map<string, number>(), add = (c: string | null, n = 1) => { if (c) colours.set(c, (colours.get(c) ?? 0) + n); };
  for (const [c] of css.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)) add(hex(c));
  // Then what a browser would show: each part's text colour, and its background when it has one.
  for (const el of all(body, () => true)) { add(hex(inherited(el, "color")) ?? ink); add(hex(own(el, "background")) ?? hex(own(el, "background-color"))); }

  const fonts = new Map<string, number>();
  for (const r of rules) for (const f of families(r.set["font-family"] ?? /\d+px(?:\/[\d.]+)?\s+(.+)$/.exec(r.set.font ?? "")?.[1] ?? "")) fonts.set(f, (fonts.get(f) ?? 0) + 1);
  const computed: Record<string, object> = {};
  for (const selector of ["body", "h1", "h2", "h3", "p", "a", "button", "header", "nav", ".button", "input"]) {
    const el = selector === "body" ? body : all(body, (e) => (selector.startsWith(".") ? (e.attrs.class ?? "").split(/\s+/).includes(selector.slice(1)) : e.tag === selector))[0];
    if (!el) continue;
    const back = hex(own(el, "background")) ?? hex(own(el, "background-color"));
    computed[selector] = { color: rgb(hex(inherited(el, "color")) ?? ink), background: back ? rgb(back) : "rgba(0, 0, 0, 0)", font: font(el), weight: /^h[1-3]$/.test(selector) ? "700" : own(el, "font-weight") || "400", size: SIZES[selector] ?? "16px", radius: own(el, "border-radius") || "0px", shadow: own(el, "box-shadow") || "none", letterSpacing: "normal", lineHeight: "normal" };
    for (const f of families(font(el))) fonts.set(f, (fonts.get(f) ?? 0) + 3);
  }
  const most = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]), each = (name: string) => [...new Set(rules.map((r) => value(r.set[name])).filter((v) => v && v !== "none"))].slice(0, 12);
  const header = all(root, (e) => e.tag === "header" || e.tag === "nav")[0] ?? root, files = async (urls: (string | undefined)[]) => {
    const found = [...new Set(urls.filter((u): u is string => !!u).map((u) => resolve(u, page.final)).filter((u): u is string => !!u))].slice(0, 4);
    return (await Promise.all(found.map(asData))).filter((d): d is string => !!d);
  };
  const isLogo = (e: El) => /logo|brand/i.test(`${e.attrs.src ?? ""} ${e.attrs.alt ?? ""} ${e.attrs.class ?? ""}`);
  const [logos, icons, share] = await Promise.all([
    files(all(header, "img").filter(isLogo).map((i) => i.attrs.src)),
    files([all(root, (e) => e.tag === "link" && /icon/.test(e.attrs.rel ?? ""))[0]?.attrs.href]),
    files([metaOf(root, "og:image", "property")]),
  ]);
  const title = textOf(all(root, "title")[0]), name = metaOf(root, "og:site_name", "property") || title, h1 = textOf(all(root, "h1")[0]) || title, lead = textOf(all(all(root, "main")[0] ?? root, "p")[0]);
  const shot = page.finalStatus === 200 ? await screenshot(name, all(all(root, "nav")[0] ?? root, "a").map((a) => textOf(a)).filter(Boolean), h1, lead, { brand: hex(own({ tag: "h1", attrs: {}, children: [], parent: null }, "color")) ?? ink, ink, back: hex(own(body, "background")) ?? "#ffffff", soft: hex(own({ tag: "header", attrs: {}, children: [], parent: null }, "background")) ?? "#f4f4f4" }) : null;
  return {
    url: asked, finalUrl: page.final, statusCode: page.finalStatus, ok: page.finalStatus >= 200 && page.finalStatus < 300, title, description: metaOf(root, "description"), screenshot: shot, computed,
    colorCounts: most(colours).slice(0, 28).map(([h, count]) => ({ hex: h, count })), fontFamilies: most(fonts).slice(0, 8).map(([f]) => f), googleFonts: [], googleFontFamilies: [], fontFaces: [], cssVariables: variables,
    radii: each("border-radius"), shadows: each("box-shadow"), logoCandidates: logos, faviconHref: icons[0] ?? null, ogImage: share[0] ?? null, source: "sidecar",
  };
}
