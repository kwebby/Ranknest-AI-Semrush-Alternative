/** Small websites on this machine that write down who asked for what, reached under made-up names, and a stand-in for the crawler. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { forgetRobots } from "@/lib/http/robots";
import { setPublicUrlTestHooks } from "@/lib/http/publicUrl";

export interface Site {
  robots?: string;
  /** robots.txt's status and type, when they aren't 200 and plain text. */
  status?: number;
  type?: string;
  /** Path (with its query) → the addresses it links to, or where it sends on with a leading "→". */
  pages: Record<string, string[] | string>;
}

export interface Web {
  port: number;
  at: (host: string, path?: string) => string;
  /** What was asked of a host, robots.txt included. */
  asked: (host: string) => string[];
  /** The pages alone. */
  read: (host: string) => string[];
  agents: string[];
  sites: Record<string, Site>;
  clear: () => void;
  stop: () => void;
}

export const page = (path: string, links: string[] = []): string =>
  `<!doctype html><html><head><title>Page ${path}</title></head><body><main><h1>Page ${path}</h1><p>${"Some words about tents. ".repeat(40)}</p>${links.map((l) => `<a href="${l}">to ${l}</a>`).join(" ")}</main></body></html>`;

const FILES = ["/robots.txt", "/llms.txt", "/llms-full.txt", "/sitemap.xml", "/favicon.ico"];

export async function startWeb(sites: Record<string, Site>): Promise<Web> {
  const hits: { host: string; path: string }[] = [], agents: string[] = [];
  const web = { sites } as Web;
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host).split(":")[0], path = req.url ?? "/", site = web.sites[host];
    hits.push({ host, path });
    agents.push(String(req.headers["user-agent"]));
    const send = (status: number, type: string, body: string) => { res.writeHead(status, { "content-type": type }); res.end(body); };
    if (!site) return send(404, "text/html", "<title>no</title>");
    if (path === "/robots.txt") return site.robots === undefined ? send(404, "text/plain", "") : send(site.status ?? 200, site.type ?? "text/plain", site.robots);
    if (path === "/sitemap.xml") return send(200, "application/xml", `<urlset>${Object.keys(site.pages).map((p) => `<url><loc>http://${host}:${web.port}${p}</loc></url>`).join("")}</urlset>`);
    const found = site.pages[path];
    if (typeof found === "string") { res.writeHead(302, { location: found.replace("→", "") }); return void res.end(); }
    return found ? send(200, "text/html", page(path, found)) : send(404, "text/html", "<title>no</title>");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  web.port = (server.address() as AddressInfo).port;
  // Sitemaps are read with fetch, which would look these names up.
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!web.sites[url.hostname]) return real(input, init);
    return new Promise<Response>((done, fail) => {
      http.get({ host: "127.0.0.1", port: web.port, path: url.pathname + url.search, headers: { ...(init?.headers as Record<string, string>), host: url.host } }, async (res) => {
        const parts: Buffer[] = [];
        for await (const part of res) parts.push(part as Buffer);
        done(new Response(Buffer.concat(parts), { status: res.statusCode, headers: res.headers as Record<string, string> }));
      }).on("error", fail);
    });
  }) as typeof fetch;
  setPublicUrlTestHooks({ allow: (ip) => ip === "127.0.0.1", resolve: async () => [{ address: "127.0.0.1", family: 4 }] });
  forgetRobots();
  return Object.assign(web, {
    at: (host: string, path = "/") => `http://${host}:${web.port}${path}`,
    asked: (host: string) => hits.filter((h) => h.host === host).map((h) => h.path),
    read: (host: string) => hits.filter((h) => h.host === host && !FILES.includes(h.path)).map((h) => h.path).sort(),
    agents,
    clear: () => { hits.length = 0; agents.length = 0; forgetRobots(); },
    stop: () => { globalThis.fetch = real; setPublicUrlTestHooks(null); server.closeAllConnections(); server.close(); },
  });
}

export interface Crawler { asked: { path: string; body: Record<string, unknown> }[]; answer: (path: string, body: Record<string, unknown>) => unknown; stop: () => void }

/** Answers where the app expects its crawler, until stopped. `answer` returning undefined is a crawler that fails on the page. */
export async function startCrawler(answer: Crawler["answer"]): Promise<Crawler> {
  const crawler: Crawler = { asked: [], answer, stop: () => undefined };
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    const path = req.url ?? "/";
    if (path !== "/health") crawler.asked.push({ path, body });
    const out = path === "/health" ? { ok: true, features: ["crawl-html", "robots"] } : crawler.answer(path, body);
    res.writeHead(out === undefined ? 500 : 200, { "content-type": "application/json" });
    res.end(typeof out === "string" ? out : JSON.stringify(out ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  crawler.stop = () => { delete process.env.CRAWL_SERVICE_URL; server.closeAllConnections(); server.close(); };
  return crawler;
}
