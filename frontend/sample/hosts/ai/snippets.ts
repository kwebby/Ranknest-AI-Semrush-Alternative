/**
 * The custom JavaScript that sample AI writes for audits. The first twelve answer the example prompts in
 * components/audit/SnippetGenerator.tsx, and a test sends it each one. SAFETY: none of this code is ever run here. The
 * made-up crawler works out each result from the page itself, so every snippet needs one in ../crawler/checks.ts, by name.
 */
import { tidySubject } from "./topics";

export type Snippet = [asked: RegExp, name: string, columns: string, about: string, code: string];

/** Reads each block of structured data with `walk`. */
const JSON_LD = `for (const b of document.querySelectorAll('script[type="application/ld+json"]')) { try { walk(JSON.parse(b.textContent || '')); } catch (e) { continue; } }`;
/** Where the call-to-action snippet has the words to look for. They're the only part that changes. */
export const WANTED = "__WANTED__";

const FOR_EXAMPLES: Snippet[] = [
  [/\b(ga4|gtm|google tags?|google analytics|tag manager|measurement ids?)\b/i, "Google Tags", "GA4 IDs, GTM IDs", "The GA4 and Google Tag Manager IDs in the page's scripts, or none.", String.raw`const code = [...document.querySelectorAll('script')].map((s) => (s.getAttribute('src') || '') + ' ' + (s.textContent || '')).join(' ');
const find = (re) => [...new Set(code.match(re) || [])].slice(0, 10).join(' | ') || 'none';
return seofy.data([find(/\bG-[A-Z0-9]{6,12}\b/g), find(/\bGTM-[A-Z0-9]{4,10}\b/g)]);`],
  [/\b(author|written by|byline)\b/i, "Author", "Author", "The author's name. It's an error when the page doesn't give one.", String.raw`const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);
let name = '';
const walk = (v) => {
  if (name || !v || typeof v !== 'object') return;
  const author = [].concat(v.author || [])[0];
  name = clean(typeof author === 'string' ? author : author?.name);
  Object.values(v).forEach(walk);
};
${JSON_LD}
name = name || clean(document.querySelector('meta[name="author"]')?.getAttribute('content'));
name = name || clean(document.querySelector('a[rel~="author"]')?.textContent);
name = name || clean(((document.body.innerText || '').match(/(?:^|\n)\s*(?:written )?by ([A-Z][^\n.,|]{2,60})/i) || [])[1]);
return name ? seofy.data(name) : seofy.error('no author found');`],
  [/\bfaqs?(page)?\b/i, "FAQ Questions", "In Schema, On Page", "How many questions are in FAQPage schema, and how many the page shows. 0 means there are none.", String.raw`const is = (v, type) => [].concat(v?.['@type'] || []).includes(type);
const asks = (el) => /\?\s*$/.test(el.textContent || '');
let inSchema = 0;
const walk = (v) => {
  if (!v || typeof v !== 'object') return;
  if (is(v, 'FAQPage')) inSchema += [].concat(v.mainEntity || []).filter((q) => is(q, 'Question')).length;
  Object.values(v).forEach(walk);
};
${JSON_LD}
const shown = new Set(document.querySelectorAll('details > summary'));
for (const h of document.querySelectorAll('h2, h3')) {
  if (!/faq|frequently asked|questions people ask|common questions/i.test(h.textContent || '')) continue;
  for (const q of (h.closest('section') || h.parentElement).querySelectorAll('h3, h4, dt')) if (q !== h && asks(q)) shown.add(q);
}
return seofy.data([inSchema, shown.size]);`],
  [/\b(hreflang|x-default)\b/i, "Hreflang", "Alternates, x-default", "How many hreflang alternate links there are, and whether one is x-default.", String.raw`const links = [...document.querySelectorAll('link[rel~="alternate"][hreflang]')];
const found = links.some((l) => (l.getAttribute('hreflang') || '').trim().toLowerCase() === 'x-default');
return seofy.data([links.length, found ? 'yes' : 'no']);`],
  [/\b(missing|empty|without|no)\b.{0,30}\balt\b|\balt\b.{0,40}\b(missing|empty)\b/i, "Images Without Alt", "Without Alt, First 3 Images", "How many images have a missing or empty alt attribute, and the first 3. Tracking pixels are left out.", String.raw`const pixel = (i) => ['width', 'height'].every((side) => Number(i.getAttribute(side)) === 1) || (i.naturalWidth === 1 && i.naturalHeight === 1);
const images = [...document.querySelectorAll('img')].filter((i) => !pixel(i) && !(i.getAttribute('alt') || '').trim());
const urls = images.slice(0, 3).map((i) => { try { return new URL(i.getAttribute('src') || '', location.href).href.slice(0, 90); } catch (e) { return 'unknown'; } });
return seofy.data([images.length, urls.join(' | ') || 'none']);`],
  [/\bword ?count\b|\b(how many|number of|count)( the)? words\b|\blength of( the)?( main)? (content|article|page|text)\b/i, "Word Count", "Words", "How many words are in the main content, without menus, footers, sidebars or cookie banners.", String.raw`const main = document.querySelector('main, article, [role="main"]') || document.body;
const skip = 'nav, header, footer, aside, [class*="cookie" i], [id*="cookie" i]';
const count = (el) => (el.innerText || '').split(/\s+/).filter(Boolean).length;
const left = [...main.querySelectorAll(skip)].filter((el) => !el.parentElement?.closest(skip));
return seofy.data(Math.max(0, count(main) - left.reduce((n, el) => n + count(el), 0)));`],
  [/\b(last[- ]?(updated|modified)|date ?modified|modified_time|updated date)\b/i, "Last Updated", "Last Updated", "When the page was last updated, as YYYY-MM-DD. It's an error when it doesn't say.", String.raw`let raw = '';
const walk = (v) => {
  if (raw || !v || typeof v !== 'object') return;
  if (typeof v.dateModified === 'string') raw = v.dateModified;
  else Object.values(v).forEach(walk);
};
${JSON_LD}
raw = raw || document.querySelector('meta[property="article:modified_time"]')?.getAttribute('content') || '';
raw = raw || ((document.body.innerText || '').match(/(?:last )?updated(?: on)?:?\s+([^\n]{6,30})/i) || [])[1] || '';
const day = (raw.match(/\d{4}-\d{2}-\d{2}/) || [])[0];
const time = day ? NaN : Date.parse(raw.replace(/\.\s*$/, '') + ' UTC');
if (!day && Number.isNaN(time)) return seofy.error('no updated date found');
return seofy.data(day || new Date(time).toISOString().slice(0, 10));`],
  [/\b(above the fold|ctas?|calls?[- ]to[- ]action)\b/i, "CTA Above The Fold", "Visible, Button Text", "Whether one of these buttons or links shows before anyone scrolls, and what it says.", String.raw`const wanted = ${WANTED};
const says = (el) => (el.innerText || el.getAttribute('value') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
const seen = (el) => {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight && getComputedStyle(el).visibility !== 'hidden';
};
const buttons = [...document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="button"]')];
const hit = buttons.find((el) => wanted.some((w) => says(el).toLowerCase().includes(w)) && seen(el));
return seofy.data([hit ? 'yes' : 'no', hit ? says(hit).slice(0, 100) : 'none']);`],
  [/\b(nofollow|sponsored|ugc)\b/i, "Nofollow External Links", "External, Nofollow", "How many links go to other sites, and how many are nofollow, sponsored or ugc.", String.raw`const bare = (host) => host.replace(/^www\./, '');
const out = [...document.querySelectorAll('a[href]')].filter((a) => {
  try { const to = new URL(a.getAttribute('href'), location.href); return /^https?:$/.test(to.protocol) && bare(to.hostname) !== bare(location.hostname); } catch (e) { return false; }
});
const marked = out.filter((a) => /\b(nofollow|sponsored|ugc)\b/i.test(a.getAttribute('rel') || ''));
return seofy.data([out.length, marked.length]);`],
  [/\bbreadcrumbs?\b/i, "Breadcrumb Trail", "Breadcrumbs", "The breadcrumb trail, joined with >. It's an error when there isn't one.", String.raw`const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
let trail = [];
const walk = (v) => {
  if (trail.length || !v || typeof v !== 'object') return;
  if ([].concat(v['@type'] || []).includes('BreadcrumbList')) {
    const items = [].concat(v.itemListElement || []).sort((a, b) => Number(a?.position) - Number(b?.position));
    trail = items.map((i) => clean(i?.name || i?.item?.name)).filter(Boolean);
  } else Object.values(v).forEach(walk);
};
${JSON_LD}
if (!trail.length) {
  const nav = document.querySelector('nav[aria-label*="breadcrumb" i], [class*="breadcrumb" i]');
  const parts = nav ? [...nav.querySelectorAll('li')] : [];
  trail = (parts.length ? parts : [...(nav?.querySelectorAll('a, span') || [])]).map((el) => clean(el.textContent)).filter((s) => /[\p{L}\p{N}]/u.test(s));
}
return trail.length ? seofy.data(trail.slice(0, 10).join(' > ').slice(0, 280)) : seofy.error('no breadcrumbs found');`],
  [/\b(currency|availability|in stock|out of stock|stock (status|level))\b|\bproduct schema\b|\bprice\b.{0,20}\bstock\b/i, "Product Price And Stock", "Price, Currency, Availability", "The price, currency and availability in the page's product markup. It's an error when none of them are there.", String.raw`const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().replace(/^https?:\/\/schema\.org\//, '').slice(0, 60);
let offer = {};
const walk = (v) => {
  if (Object.keys(offer).length || !v || typeof v !== 'object') return;
  if ([].concat(v['@type'] || []).includes('Product') && v.offers) offer = [].concat(v.offers)[0] || {};
  else Object.values(v).forEach(walk);
};
${JSON_LD}
const prop = (name) => { const el = document.querySelector('[itemprop="' + name + '"]'); return el?.getAttribute('content') || el?.getAttribute('href') || el?.textContent; };
const price = clean(offer.price ?? offer.lowPrice ?? prop('price'));
const currency = clean(offer.priceCurrency ?? prop('priceCurrency'));
const stock = clean(offer.availability ?? prop('availability'));
if (!price && !currency && !stock) return seofy.error('no price or stock in the product markup');
return seofy.data([price || 'none', currency || 'none', stock || 'none']);`],
  [/\b(schema|structured data|json-?ld)\b/i, "Schema Types", "Types", "Each structured data type on the page, once. It says none when there isn't any.", String.raw`const types = new Set();
const walk = (v) => {
  if (!v || typeof v !== 'object') return;
  for (const t of [].concat(v['@type'] || [])) types.add(String(t));
  Object.values(v).forEach(walk);
};
${JSON_LD}
return seofy.data([...types].slice(0, 10).join(' | ').slice(0, 280) || 'none');`],
];

/** For anything else people ask for. */
const OTHERS: Snippet[] = [
  [/\b(date|published|updated|modified)\b/i, "Page Date", "Published, Updated", "The published and updated dates, or blank when the page doesn't give them.", `const read = (q) => { const el = document.querySelector(q); return (el?.getAttribute('content') || el?.getAttribute('datetime') || '').trim().slice(0, 40); };
return seofy.data([read('meta[property="article:published_time"], time[datetime]'), read('meta[property="article:modified_time"]')]);`],
  [/\b(alt|images?|pictures?)\b/i, "Image Alt Text", "Images, Missing Alt", "How many images the page has, and how many have no alt attribute.", `const images = [...document.querySelectorAll('img')];
return seofy.data([images.length, images.filter((i) => !i.hasAttribute('alt')).length]);`],
  [/\b(price|prices|cost)\b/i, "Price", "Price", "The first price on the page. It's an error when there isn't one.", `const el = document.querySelector('[itemprop="price"], meta[property="product:price:amount"]');
const found = el?.getAttribute('content') || el?.textContent || (document.body.innerText.match(/[$€£]\\s?\\d+(?:[.,]\\d+)*/) || [''])[0];
const price = String(found || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
if (!price) return seofy.error('no price found');
return seofy.data(price);`],
  [/\b(links?|external|outbound|internal)\b/i, "Link Counts", "Internal, External", "How many links go to this site and to other sites.", `const here = location.hostname.replace(/^www\\./, '');
let inside = 0;
let outside = 0;
for (const a of document.querySelectorAll('a[href]')) {
  try { const host = new URL(a.getAttribute('href'), location.href).hostname.replace(/^www\\./, ''); if (host === here) inside++; else if (host) outside++; } catch (e) { continue; }
}
return seofy.data([inside, outside]);`],
  [/\b(h1|h2|h3|headings?)\b/i, "Headings", "H1, H2, H3", "How many H1, H2 and H3 headings the page has.", `const count = (q) => document.querySelectorAll(q).length;
return seofy.data([count('h1'), count('h2'), count('h3')]);`],
  [/\b(video|videos|iframe|embed)\b/i, "Videos", "Videos", "How many videos the page has, including embedded ones.", `return seofy.data(document.querySelectorAll('video, iframe[src*="youtube"], iframe[src*="vimeo"]').length);`],
  [/\b(faq|questions?)\b/i, "Question Headings", "Questions", "How many headings end with a question mark.", `const heads = [...document.querySelectorAll('h2, h3, h4, summary')];
return seofy.data(heads.filter((h) => /\\?\\s*$/.test(h.textContent || '')).length);`],
  [/\b(title|meta|description)\b/i, "Title And Meta", "Title Length, Description Length", "How many characters the title and meta description have.", `const meta = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
return seofy.data([document.title.trim().length, meta.trim().length]);`],
];
export const SNIPPETS: Snippet[] = [...FOR_EXAMPLES, ...OTHERS];

const at = (text: string, re: RegExp): string => re.exec(text)?.[1]?.trim() ?? "";
/** Every quoted phrase in a request, in either kind of quotes. An apostrophe inside a word isn't one. */
const quoted = (request: string): string[] => [...request.matchAll(/["“]([^"”]{2,60})["”]|(?<![\p{L}\p{N}])['‘]([^'’]{2,60})['’](?![\p{L}\p{N}])/gu)].map((m) => (m[1] ?? m[2]).trim().toLowerCase());

/**
 * Which snippet a request gets. Any mention of a tag or an attribute, such as meta name="author", is quoted too. So a
 * quoted phrase only means "look for these words" when the request asks for that, or nothing else fits.
 */
function choose(request: string): { hit?: Snippet; phrase?: string } {
  const words = /\b(?:contains?|mentions?|includes?|says?)\s+(?:the\s+)?(?:(?:exact\s+)?(?:words?|phrase|text)\s+)?/i.exec(request), after = words ? request.slice(words.index + words[0].length).trim() : "";
  const phrase = words && (/^["“]([^"”]{2,60})["”]/.exec(after)?.[1] ?? /^'([^']{2,60})'/.exec(after)?.[1] ?? /^([\w][\w -]{2,39})$/.exec(after)?.[1]);
  if (phrase) return { phrase };
  const hit = SNIPPETS.find(([asked]) => asked.test(request));
  return hit ? { hit } : { phrase: quoted(request)[0] };
}

export function snippet(user: string): string {
  const request = /Request: """([\s\S]*?)"""/.exec(user)?.[1]?.trim() ?? "", used = at(user, /already in use[^:]*: (.+)/).toLowerCase();
  if (/\b(rankings?|rank for|traffic|backlinks?|status codes?|response headers?|redirects?|core web vitals|lcp|page speed|search console|impressions)\b/i.test(request)) return "// unsupported: a snippet only sees one rendered page, and this needs data from outside it.";
  const { hit, phrase } = choose(request), safe = JSON.stringify((phrase || tidySubject(request).split(" ").pop() || "contact").toLowerCase());
  const [, name, columns, about, code] = hit ?? [/./, "Text Check", "Found, Count", `Whether the page has ${safe.replace(/"/g, "'")}, and how many times.`, `const text = (document.body?.innerText || '').toLowerCase();
const wanted = ${safe};
const count = text.split(wanted).length - 1;
return seofy.data([count > 0 ? 'yes' : 'no', count]);`];
  const buttons = quoted(request).slice(0, 8), taken = (n: string) => used.split(/,\s*/).includes(n.toLowerCase());
  return `// name: ${taken(name) ? `${name} Check` : name}\n// columns: ${columns}\n// about: ${about}\n${code.replace(WANTED, () => JSON.stringify(buttons.length ? buttons : ["get started", "book", "buy now", "sign up", "contact us"]))}`;
}
