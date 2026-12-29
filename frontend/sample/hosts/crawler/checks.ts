/**
 * Results for an audit's custom JavaScript checks. SAFETY: no custom code is ever run. Node has no safe way to run it,
 * and it could read this app's data. Only checks this code already knows get a result, worked out from the page:
 * the ones sample AI writes (../ai/snippets.ts) and the app's own examples. Any other check says it didn't run.
 */
import { SNIPPETS, WANTED } from "../ai/snippets";
import { all, metaOf, rawText, rendered, parse, resolve, textOf, words, type El, type Fetched } from "./html";

type Values = (string | number)[];

export interface Check { id?: string; name?: string; code?: string; enabled?: boolean }
export type CheckResult = { ok: true; values: Values } | { ok: false; error: string };

const NOT_RUN = "Demo mode doesn't run custom JavaScript. Only its own checks have results.";
/** A check's code on one line. The app puts a comment above each check the AI writes, so comments at the top are left out. */
const squash = (code: string): string => code.replace(/^(?:\s*\/\/[^\n]*(?:\n|$))+/, "").replace(/\s+/g, " ").trim();
const body = (root: El): El => all(root, "body")[0] ?? root;

const clean = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim() : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);
const isA = (v: unknown, type: string): v is Record<string, unknown> => !!v && typeof v === "object" && list((v as Record<string, unknown>)["@type"]).includes(type);

/** Every object in the page's structured data, outer ones first. Blocks that aren't valid are left out. */
function structured(root: El): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    if (!Array.isArray(v)) out.push(v as Record<string, unknown>);
    Object.values(v).forEach(walk);
  };
  for (const b of all(root, (e) => e.tag === "script" && e.attrs.type === "application/ld+json")) { try { walk(JSON.parse(rawText(b))); } catch { continue; } }
  return out;
}
const closest = (el: El | null, match: (e: El) => boolean): El | null => { let up = el; while (up && !match(up)) up = up.parent; return up; };
const rel = (el: El): string[] => (el.attrs.rel ?? "").toLowerCase().split(/\s+/);
const BLOCK = /^(p|li|div|section|article|main|header|footer|aside|address|dd|td|blockquote|h[1-6])$/;
/** Each line of text someone would see: every block with no other blocks inside it. */
const linesOf = (root: El): string[] => all(root, (e) => BLOCK.test(e.tag) && !all(e, (x) => BLOCK.test(x.tag)).length).map(textOf).filter(Boolean);
const linkTo = (a: El, page: Fetched): URL | null => { try { return new URL(a.attrs.href, page.final); } catch { return null; } };
const bare = (host: string): string => host.replace(/^www\./, "");

/**
 * Whether one of these buttons or links is near the top. There's no browser here to measure it, so it counts when
 * there are under 120 words before it, which is about one 1080 by 600 screen.
 */
function callToAction(root: El, wanted: string[]): Values {
  const says = (e: El) => (textOf(e) || e.attrs.value || e.attrs["aria-label"] || "").replace(/\s+/g, " ").trim();
  let before = 0, hit = "";
  const walk = (el: El): void => {
    for (const c of el.children) {
      if (hit || before >= 120) return;
      if (typeof c === "string") { before += words(c); continue; }
      if (c.tag === "script" || c.tag === "style" || c.tag === "template" || "hidden" in c.attrs) continue;
      const button = c.tag === "a" || c.tag === "button" || c.attrs.role === "button" || (c.tag === "input" && /^(submit|button)$/.test(c.attrs.type ?? ""));
      if (button && wanted.some((w) => says(c).toLowerCase().includes(w))) { hit = says(c); return; }
      walk(c);
    }
  };
  walk(body(root));
  return [hit ? "yes" : "no", hit.slice(0, 100) || "none"];
}

/** What each check that sample AI writes finds on a page, by its name. Text means it gives that error. */
const KNOWN: Record<string, (root: El, page: Fetched) => Values | string> = {
  "Google Tags": (r) => {
    const code = all(r, "script").map((s) => `${s.attrs.src ?? ""} ${rawText(s)}`).join(" "), find = (re: RegExp) => [...new Set(code.match(re) ?? [])].slice(0, 10).join(" | ") || "none";
    return [find(/\bG-[A-Z0-9]{6,12}\b/g), find(/\bGTM-[A-Z0-9]{4,10}\b/g)];
  },
  "Author": (r) => {
    const inData = structured(r).map((o) => list(o.author)[0]).map((a) => clean(a && typeof a === "object" ? (a as Record<string, unknown>).name : a)).find(Boolean);
    const name = inData || metaOf(r, "author") || textOf(all(r, (e) => e.tag === "a" && rel(e).includes("author"))[0]) || linesOf(body(r)).map((l) => /^(?:written )?by ([A-Z][^\n.,|]{2,60})/i.exec(l)?.[1].trim()).find(Boolean);
    return name ? [name.slice(0, 200)] : "no author found";
  },
  "FAQ Questions": (r) => {
    const inData = structured(r).filter((o) => isA(o, "FAQPage")).reduce((n, o) => n + list(o.mainEntity).filter((q) => isA(q, "Question")).length, 0);
    const shown = new Set(all(r, (e) => e.tag === "summary" && e.parent?.tag === "details"));
    for (const h of all(r, (e) => /^h[23]$/.test(e.tag) && /faq|frequently asked|questions people ask|common questions/i.test(textOf(e)))) {
      for (const q of all(closest(h, (e) => e.tag === "section") ?? h.parent ?? r, (e) => /^(h3|h4|dt)$/.test(e.tag))) if (q !== h && /\?\s*$/.test(textOf(q))) shown.add(q);
    }
    return [inData, shown.size];
  },
  "Hreflang": (r) => {
    const links = all(r, (e) => e.tag === "link" && rel(e).includes("alternate") && "hreflang" in e.attrs);
    return [links.length, links.some((l) => l.attrs.hreflang.trim().toLowerCase() === "x-default") ? "yes" : "no"];
  },
  "Images Without Alt": (r, page) => {
    const images = all(r, (e) => e.tag === "img" && !(Number(e.attrs.width) === 1 && Number(e.attrs.height) === 1) && !(e.attrs.alt ?? "").trim());
    return [images.length, images.slice(0, 3).map((i) => { try { return new URL(i.attrs.src ?? "", page.final).href.slice(0, 90); } catch { return "unknown"; } }).join(" | ") || "none"];
  },
  "Word Count": (r) => {
    const main = all(r, (e) => e.tag === "main" || e.tag === "article" || e.attrs.role === "main")[0] ?? body(r);
    const skip = (e: El) => /^(nav|header|footer|aside)$/.test(e.tag) || /cookie/i.test(`${e.attrs.class ?? ""} ${e.attrs.id ?? ""}`);
    return [Math.max(0, words(textOf(main)) - all(main, (e) => skip(e) && !closest(e.parent, skip)).reduce((n, e) => n + words(textOf(e)), 0))];
  },
  "Last Updated": (r) => {
    const raw = structured(r).map((o) => (typeof o.dateModified === "string" ? o.dateModified : "")).find(Boolean) || metaOf(r, "article:modified_time", "property")
      || linesOf(body(r)).map((l) => /(?:last )?updated(?: on)?:?\s+([^\n]{6,30})/i.exec(l)?.[1]).find(Boolean) || "";
    const day = /\d{4}-\d{2}-\d{2}/.exec(raw)?.[0], time = day ? NaN : Date.parse(`${raw.replace(/\.\s*$/, "")} UTC`);
    return day ? [day] : Number.isNaN(time) ? "no updated date found" : [new Date(time).toISOString().slice(0, 10)];
  },
  // Its words come from the request, so `result` reads them from the code.
  "CTA Above The Fold": (r) => callToAction(r, []),
  "Nofollow External Links": (r, page) => {
    const here = bare(new URL(page.final).hostname), out = all(r, (e) => e.tag === "a" && "href" in e.attrs).filter((a) => { const to = linkTo(a, page); return !!to && /^https?:$/.test(to.protocol) && bare(to.hostname) !== here; });
    return [out.length, out.filter((a) => /\b(nofollow|sponsored|ugc)\b/i.test(a.attrs.rel ?? "")).length];
  },
  "Breadcrumb Trail": (r) => {
    const items = list(structured(r).find((o) => isA(o, "BreadcrumbList"))?.itemListElement).filter((i): i is Record<string, unknown> => !!i && typeof i === "object");
    let trail = items.sort((a, b) => Number(a.position) - Number(b.position)).map((i) => clean(i.name) || clean((i.item as Record<string, unknown> | undefined)?.name)).filter(Boolean);
    if (!trail.length) {
      const nav = all(r, (e) => (e.tag === "nav" && /breadcrumb/i.test(e.attrs["aria-label"] ?? "")) || /breadcrumb/i.test(e.attrs.class ?? ""))[0], parts = nav ? all(nav, "li") : [];
      trail = (parts.length ? parts : nav ? all(nav, (e) => e.tag === "a" || e.tag === "span") : []).map(textOf).filter((s) => /[\p{L}\p{N}]/u.test(s));
    }
    return trail.length ? [trail.slice(0, 10).join(" > ").slice(0, 280)] : "no breadcrumbs found";
  },
  "Product Price And Stock": (r) => {
    const offer = (list(structured(r).find((o) => isA(o, "Product") && o.offers)?.offers)[0] ?? {}) as Record<string, unknown>;
    const prop = (name: string) => { const el = all(r, (e) => e.attrs.itemprop === name)[0]; return el && (el.attrs.content || el.attrs.href || textOf(el)); };
    const tidy = (v: unknown) => clean(v).replace(/^https?:\/\/schema\.org\//, "").slice(0, 60);
    const found = [tidy(offer.price ?? offer.lowPrice ?? prop("price")), tidy(offer.priceCurrency ?? prop("priceCurrency")), tidy(offer.availability ?? prop("availability"))];
    return found.some(Boolean) ? found.map((v) => v || "none") : "no price or stock in the product markup";
  },
  "Schema Types": (r) => [[...new Set(structured(r).flatMap((o) => list(o["@type"]).map(String)))].slice(0, 10).join(" | ").slice(0, 280) || "none"],
  "Page Date": (r) => { const at = (name: string) => metaOf(r, name, "property"); return [(at("article:published_time") || (all(r, (e) => e.tag === "time" && "datetime" in e.attrs)[0]?.attrs.datetime ?? "")).slice(0, 40), at("article:modified_time").slice(0, 40)]; },
  "Image Alt Text": (r) => { const i = all(r, "img"); return [i.length, i.filter((x) => !("alt" in x.attrs)).length]; },
  "Price": (r) => { const p = /[$€£]\s?\d+(?:[.,]\d+)*/.exec(textOf(body(r)))?.[0]; return p ? [p.slice(0, 40)] : "no price found"; },
  "Link Counts": (r, page) => {
    const here = bare(new URL(page.final).hostname);
    const hosts = all(r, (e) => e.tag === "a" && "href" in e.attrs).map((a) => { const to = resolve(a.attrs.href, page.final); return to ? bare(new URL(to).hostname) : ""; }).filter(Boolean);
    return [hosts.filter((h) => h === here).length, hosts.filter((h) => h !== here).length];
  },
  "Headings": (r) => ["h1", "h2", "h3"].map((t) => all(r, t).length),
  "Videos": (r) => [all(r, (e) => e.tag === "video" || (e.tag === "iframe" && /youtube|vimeo/.test(e.attrs.src ?? ""))).length],
  "Question Headings": (r) => [all(r, (e) => ["h2", "h3", "h4", "summary"].includes(e.tag) && /\?$/.test(textOf(e))).length],
  "Title And Meta": (r) => [textOf(all(r, "title")[0]).length, metaOf(r, "description").length],
};

/**
 * The examples the app offers (components/audit/CustomJsEditor.tsx) and its starting code, by that code. Text means
 * the check gives that error. A test checks that none is missing.
 */
export const EXAMPLES: [code: string, find: (root: El) => Values | string][] = [
  [String.raw`return seofy.data(document.title);`, (r) => [textOf(all(r, "title")[0])]],
  [String.raw`return seofy.data(document.body.innerText.trim().split(/\s+/).length);`, (r) => [words(textOf(body(r)))]],
  [String.raw`const el = document.querySelector('[itemprop="price"], .price'); return el ? seofy.data(el.textContent.trim()) : seofy.error('no price element');`,
    (r) => { const el = all(r, (e) => e.attrs.itemprop === "price" || (e.attrs.class ?? "").split(/\s+/).includes("price"))[0]; return el ? [textOf(el)] : "no price element"; }],
  [String.raw`return seofy.data([ document.querySelectorAll('img').length, document.querySelectorAll('a').length, ]);`, (r) => [all(r, "img").length, all(r, "a").length]],
  [String.raw`const n = document.querySelectorAll('script[type="application/ld+json"]').length; return n ? seofy.data(n) : seofy.error('no JSON-LD');`,
    (r) => { const n = all(r, (e) => e.tag === "script" && e.attrs.type === "application/ld+json").length; return n ? [n] : "no JSON-LD"; }],
  [String.raw`const hit = [...document.querySelectorAll('div,section,aside')].some( (el) => /cookie|consent|gdpr/i.test(el.className || '') ); return seofy.data(hit ? 'yes' : 'no');`,
    (r) => [all(r, (e) => ["div", "section", "aside"].includes(e.tag) && /cookie|consent|gdpr/i.test(e.attrs.class ?? "")).length ? "yes" : "no"]],
  [String.raw`const h = document.querySelector('h1'); return h ? seofy.data(h.innerText.trim()) : seofy.error('no h1');`, (r) => { const h = all(r, "h1")[0]; return h ? [textOf(h)] : "no h1"; }],
];

function result(code: string, root: El, page: Fetched): CheckResult {
  const wrote = squash(code), known = SNIPPETS.find(([, , , , c]) => squash(c) === wrote), example = EXAMPLES.find(([c]) => c === wrote)?.[1];
  // The check for a word or phrase. Only that text changes, so it's compared with the rest of the code as it was written.
  const phrase = /^const text = \(document\.body\?\.innerText \|\| ''\)\.toLowerCase\(\); const wanted = ("(?:[^"\\]|\\.)*"); const count = text\.split\(wanted\)\.length - 1; return seofy\.data\(\[count > 0 \? 'yes' : 'no', count\]\);$/.exec(wrote)?.[1];
  if (phrase) {
    let wanted = "";
    try { wanted = String(JSON.parse(phrase)); } catch { return { ok: false, error: NOT_RUN }; }
    const count = wanted ? textOf(body(root)).toLowerCase().split(wanted).length - 1 : 0;
    return { ok: true, values: [count > 0 ? "yes" : "no", count] };
  }
  // The call-to-action check. Only its list of words changes, and it's read as JSON.
  const [start, end] = squash(SNIPPETS.find(([, , , , c]) => c.includes(WANTED))![4]).split(WANTED);
  if (!known && wrote.startsWith(`${start}[`) && wrote.endsWith(`]${end}`)) {
    let wanted: unknown;
    try { wanted = JSON.parse(wrote.slice(start.length, wrote.length - end.length)); } catch { return { ok: false, error: NOT_RUN }; }
    if (!Array.isArray(wanted) || !wanted.length || wanted.some((w) => typeof w !== "string" || !w)) return { ok: false, error: NOT_RUN };
    return { ok: true, values: callToAction(root, wanted as string[]) };
  }
  const values = known ? KNOWN[known[1]]?.(root, page) : example?.(root);
  if (values === undefined) return { ok: false, error: NOT_RUN };
  return typeof values === "string" ? { ok: false, error: values } : { ok: true, values: values.map((v) => (typeof v === "string" ? v.slice(0, 500) : v)) };
}

/** A result for every check that's switched on and has code, by id. */
export function runChecks(checks: Check[], page: Fetched | null): Record<string, CheckResult> | null {
  const on = checks.filter((c) => c && c.enabled !== false && c.code);
  if (!on.length) return null;
  const root = page ? parse(rendered(page.html)) : null;
  return Object.fromEntries(on.map((c, i) => [String(c.id || `snippet_${i}`), root && page ? result(String(c.code), root, page) : { ok: false, error: "didn't run: the page couldn't be opened in the browser" }]));
}

/** For the tests: the names every check sample AI writes must have a result for. */
export const KNOWN_CHECKS = Object.keys(KNOWN);
