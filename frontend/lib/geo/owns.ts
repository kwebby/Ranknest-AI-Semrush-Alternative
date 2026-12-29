/**
 * Which hosts count as a site's own, in every GEO and SERP tool: its subdomains count.
 *
 *  - A site owns its own host and its subdomains: example.com counts www.example.com and blog.example.com,
 *    as Search Console's domain property does.
 *  - Never its parent domain's: client.wordpress.com never gets credit for wordpress.com.
 *  - A subdomain site can also count its main domain (example.com, and its www) when the user turns that on
 *    in Properties. It's off by default, and never counts the main domain's other subdomains.
 *
 * One direction only, so the site always goes first. Safe in the browser: the server reads the option
 * (SEOFY_DATA_DIR/site-options.json) with Node's own modules, which the browser bundle never sees. In the
 * browser it's off unless a page has read it (`rememberCountsMain`, from GET /api/geo/ai-visibility/site-option).
 */

/** Second-level labels under which a country's sites register (example.co.uk), as lib/ai/agent/urlGuard.ts. */
const SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "go", "gob", "gov", "ltd", "mil", "ne", "net", "nic", "nom", "or", "org", "plc", "sch"]);

/** `https://www.Example.com/x` or `sc-domain:example.com` → `example.com`, as normalizeDomain (lib/geo/aivis-demo.ts). */
export function plainHost(input: string): string {
  return String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/^sc-domain:/, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
}

const isIp = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(host) || host.includes(":");

/** The main domain a host is under, without a public suffix list: blog.example.co.uk → example.co.uk. */
export function mainDomainOf(site: string): string {
  const h = plainHost(site);
  if (!h || isIp(h)) return h;
  const labels = h.split(".");
  if (labels.length <= 2) return h;
  const [second, top] = labels.slice(-2);
  return labels.slice(top.length === 2 && SECOND_LEVEL.has(second) ? -3 : -2).join(".");
}

/** Whether a site is a subdomain (blog.example.com, client.wordpress.com): only those have the option. */
export function isSubdomainSite(site: string): boolean {
  const h = plainHost(site);
  return !!h && mainDomainOf(h) !== h;
}

interface Options {
  read: number;
  sites: Record<string, { countMain?: boolean }>;
}
type G = typeof globalThis & { __rnSiteOptions?: Options; __rnSiteOptionsSeen?: Record<string, boolean> };
const g = globalThis as G;

/** Where the option is kept, on the server. */
export function siteOptionsFile(): string | null {
  const node = typeof process !== "undefined" && typeof process.getBuiltinModule === "function" && typeof window === "undefined" ? process : null;
  if (!node) return null;
  const path = node.getBuiltinModule("node:path") as typeof import("node:path");
  const os = node.getBuiltinModule("node:os") as typeof import("node:os");
  return path.join(process.env.SEOFY_DATA_DIR || path.join(os.homedir(), ".ranknestai-dev"), "site-options.json");
}

/** Every site's option, read again at most once a second. A file that can't be read counts as "off". */
function savedOptions(): Options["sites"] {
  const file = siteOptionsFile();
  if (!file) return {};
  const now = Date.now();
  if (g.__rnSiteOptions && now - g.__rnSiteOptions.read < 1000) return g.__rnSiteOptions.sites;
  let sites: Options["sites"] = {};
  try {
    const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) sites = parsed as Options["sites"];
  } catch {
    // No file yet, or one that can't be read: off.
  }
  g.__rnSiteOptions = { read: now, sites };
  return sites;
}

/** Forget what was read, so the next look reads the file again (after saving it, and in tests). */
export function forgetSiteOptions(): void {
  g.__rnSiteOptions = undefined;
}

/** In the browser: what the server said about a site's option. */
export function rememberCountsMain(site: string, on: boolean): void {
  (g.__rnSiteOptionsSeen ??= {})[plainHost(site)] = on;
}

/** Whether a subdomain site also counts its main domain. Off for every other site. */
export function countsMain(site: string): boolean {
  const h = plainHost(site);
  if (!isSubdomainSite(h)) return false;
  if (typeof window !== "undefined") return g.__rnSiteOptionsSeen?.[h] === true;
  return savedOptions()[h]?.countMain === true;
}

/**
 * Whether `host` counts as `site`'s own. The site goes first. `countMain` is the site's option, read from
 * where it's kept unless it's given.
 */
export function ownsHost(site: string, host: string, countMain?: boolean): boolean {
  const s = plainHost(site);
  const h = plainHost(host);
  if (!s || !h) return false;
  if (h === s || h.endsWith(`.${s}`)) return true;
  const main = mainDomainOf(s);
  return main !== s && h === main && (countMain ?? countsMain(s));
}
