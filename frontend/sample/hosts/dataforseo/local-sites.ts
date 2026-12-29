/**
 * The made-up local businesses' own websites (brightsmiledentalatx.com and the rest, ./local-world.ts): a home page
 * with the business's details, a page per service, reviews, contact and booking pages, robots.txt, a sitemap and an
 * SVG icon. So a website icon, a link or a page read for one of these businesses is answered here, on this computer,
 * instead of being blocked. Only made-up details; no picture or script loads anything.
 */
import type { SampleRequest, SampleService } from "../../types";
import { seeded } from "../../world";
import { byDomain, ratingOf, type Biz } from "./local-world";
import { workHours } from "./local";

const COLOURS = ["#0f7a43", "#2a6fcb", "#7a4bb5", "#b4501f", "#0c7489", "#a3324f", "#5c6b18"];
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());
const hostOf = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** A rounded square in the business's colour with its first letter. */
function icon(b: Biz): string {
  const colour = COLOURS[Math.floor(seeded(`site-colour|${b.cid}`) * COLOURS.length)], letter = esc(b.name.replace(/^(the|dr\.?)\s+/i, "").charAt(0).toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${colour}"/><text x="32" y="44" font-family="Helvetica, Arial, sans-serif" font-size="34" font-weight="600" fill="#ffffff" text-anchor="middle">${letter}</text></svg>`;
}

function page(b: Biz, title: string, body: string): string {
  const r = ratingOf(b), hours = workHours(b).timetable as Record<string, { open: { hour: number; minute: number }; close: { hour: number; minute: number } }[] | null>;
  const t = (x: { hour: number; minute: number }) => `${String(x.hour).padStart(2, "0")}:${String(x.minute).padStart(2, "0")}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="description" content="${esc(b.description)}">
<link rel="icon" type="image/svg+xml" sizes="64x64" href="/favicon.svg">
<link rel="canonical" href="${esc(b.url ?? "")}">
</head><body>
<header><a href="/">${esc(b.name)}</a> · <a href="/reviews">Reviews</a> · <a href="/contact">Contact</a>${b.services.length ? ` · <a href="/book">Book</a>` : ""}</header>
<main>${body}</main>
<footer><p>${esc(b.address)} · <a href="tel:${esc(b.phone.replace(/[\s-]/g, ""))}">${esc(b.phone)}</a></p>
<p>Rated ${r.value} from ${r.votes} Google reviews.</p>
<ul>${Object.entries(hours).map(([day, h]) => `<li>${cap(day)}: ${h ? `${t(h[0].open)}–${t(h[0].close)}` : "Closed"}</li>`).join("")}</ul></footer>
</body></html>
`;
}

function answer(b: Biz, path: string): Response {
  const html = (title: string, body: string, status = 200) => new Response(page(b, title, body), { status, headers: { "content-type": "text/html; charset=utf-8" } });
  const city = b.city.name;
  if (path === "/favicon.svg" || path === "/favicon.ico" || path === "/apple-touch-icon.png") return new Response(icon(b), { headers: { "content-type": "image/svg+xml" } });
  if (path === "/robots.txt") return new Response(`User-agent: *\nAllow: /\nSitemap: ${b.url}sitemap.xml\n`, { headers: { "content-type": "text/plain" } });
  const pages = ["/", "/about", "/reviews", "/contact", "/book", ...b.services.map((s) => `/services/${slug(s)}`)];
  if (path === "/sitemap.xml") return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((p) => `<url><loc>${b.url!.replace(/\/$/, "")}${p}</loc></url>`).join("")}</urlset>\n`, { headers: { "content-type": "application/xml" } });
  if (path === "/" || path === "/index.html") {
    return html(`${b.name} | ${b.primary} in ${city}`, `<h1>${esc(b.name)}</h1><p>${esc(b.description)}</p>${b.services.length ? `<h2>What we do</h2><ul>${b.services.map((s) => `<li><a href="/services/${slug(s)}">${esc(cap(s))}</a></li>`).join("")}</ul>` : ""}<p>Find us in ${esc(b.area.name)}, ${esc(city)}.</p>`);
  }
  const service = /^\/services\/([a-z0-9-]+)\/?$/.exec(path)?.[1], named = b.services.find((s) => slug(s) === service);
  if (named) return html(`${cap(named)} in ${city} | ${b.name}`, `<h1>${esc(cap(named))} in ${esc(city)}</h1><p>${esc(b.name)} offers ${esc(named)} in ${esc(b.area.name)}. Call ${esc(b.phone)} or book online.</p>`);
  if (path === "/about") return html(`About | ${b.name}`, `<h1>About ${esc(b.name)}</h1><p>${esc(b.description)}</p><p>Run by ${esc(b.owner)}.</p>`);
  if (path === "/reviews") { const r = ratingOf(b); return html(`Reviews | ${b.name}`, `<h1>Reviews</h1><p>${esc(b.name)} is rated ${r.value} from ${r.votes} Google reviews.</p>`); }
  if (path === "/contact") return html(`Contact | ${b.name}`, `<h1>Contact</h1><p>${esc(b.address)}</p><p>${esc(b.phone)}</p>`);
  if (path === "/book") return html(`Book | ${b.name}`, `<h1>Book a visit</h1><p>Call ${esc(b.phone)} to book.</p>`);
  return html(`Page not found | ${b.name}`, "<h1>Page not found</h1>", 404);
}

async function handle(req: SampleRequest): Promise<Response | undefined> {
  const b = byDomain(hostOf(req.url.hostname));
  if (!b) return undefined;
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  const res = answer(b, req.url.pathname.replace(/\/{2,}/g, "/"));
  return req.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
}

/** The local businesses' websites. sample/hosts/index.ts lists them before `web`. */
export const services: SampleService[] = [{ name: "Local businesses' websites", match: (host, url) => /^https?:$/.test(url.protocol) && !!byDomain(hostOf(host)), handle }];
