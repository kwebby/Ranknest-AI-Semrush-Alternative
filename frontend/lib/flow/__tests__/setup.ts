// Shared set-up for the flow tests (imported, not run on its own): a scratch data folder and config
// file so nothing reads the user's keys, no AI or DataForSEO key, local HTTP servers that stand in
// for the crawler sidecar and for "public" sites, and DNS hooks that send every public-looking name to
// those servers (intranet.example is a public-looking name for a private address).
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-flow-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "CRAWL_SERVICE_URL"]) {
  delete process.env[key];
}

const { setPublicUrlTestHooks } = await import("../../http/publicUrl");

const servers: Server[] = [];
after(() => {
  setPublicUrlTestHooks(null);
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(scratch, { recursive: true, force: true });
});

export type Route = (req: IncomingMessage, res: ServerResponse, body: string) => unknown;

/** A local HTTP server on 127.0.0.1; closed when the file's tests end. */
export async function serve(route: Route): Promise<{ port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      hits.push(`${req.method} ${req.headers.host?.split(":")[0]}${req.url}`);
      Promise.resolve(route(req, res, body)).catch(() => {
        res.writeHead(500);
        res.end();
      });
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // The hook above can run between two files, when the first one's tests end before the second is loaded: what the second
  // starts must not keep the process open.
  server.unref();
  return { port: (server.address() as AddressInfo).port, hits };
}

/** A port nothing listens on (bound, then released). */
export async function deadPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Every public-looking name lands on the local servers, and this run treats 127.0.0.1 as public. */
export function publicDns(): void {
  setPublicUrlTestHooks({
    resolve: async (host) => (host === "intranet.example" ? [{ address: "10.1.2.3", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]),
    allow: (ip) => ip === "127.0.0.1",
  });
}

export const sendJson = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

export const sendHtml = (res: ServerResponse, html: string, status = 200) => {
  res.writeHead(status, { "content-type": "text/html" });
  res.end(html);
};

/** An article page whose main text is in its HTML: a direct read finds it. */
export const articleHtml = (title: string, headings: string[]) =>
  `<html><head><title>${title}</title></head><body><nav>Menu Home Shop</nav><main><h1>${title}</h1>${headings
    .map((h) => `<h2>${h}</h2><p>${`Plain words about ${h.toLowerCase()} read directly. `.repeat(12)}</p>`)
    .join("")}</main><footer>Footer links</footer></body></html>`;

/** What the sidecar's /extract (and each /extract_many item) says about a page. */
export const extracted = (url: string, title: string, over: Record<string, unknown> = {}) => ({
  url,
  ok: true,
  statusCode: 200,
  title,
  markdown: `# ${title}\n\n## Rendered section\n\n${"Main content crawl4ai rendered for this page. ".repeat(10)}`,
  wordCount: 72,
  etag: null,
  lastModified: null,
  hasNoindex: false,
  renderer: "crawl4ai",
  error: null,
  ...over,
});

/** Record every fetch (and refuse any to DataForSEO unless `dfs` answers it), passing the rest through. */
export function recordFetch(dfs?: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const real = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    seen.push(url);
    if (url.startsWith("https://api.dataforseo.com/")) {
      if (!dfs) throw new TypeError(`DataForSEO must not be called here: ${url}`);
      return dfs(url, init);
    }
    return real(input, init);
  }) as typeof fetch;
  return { seen, restore: () => (globalThis.fetch = real) };
}
