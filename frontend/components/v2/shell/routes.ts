import { Settings2, type LucideIcon } from "lucide-react";
import { isAppPath } from "@/lib/http/appPath";
import { NAV, SETTINGS_NAV, type NavChild, type NavGroup } from "@/lib/nav";

/**
 * Which tool a page belongs to, and which tab it opens in. lib/nav.ts is the only list of tools;
 * this adds what it doesn't hold: the pages inside a tool. A test (__tests__/routes.test.ts) fails
 * when a page is added under app/(app) without being listed here.
 *
 * Pure: no DOM, no storage.
 */

/** The sidebar's groups: the tools, then Settings. */
export const TREE: readonly NavGroup[] = [
  ...NAV,
  { key: "settings", label: "Settings", eyebrow: "App", icon: Settings2, children: SETTINGS_NAV },
];

/** Pages that share their tool's tab. */
const SUBPAGES: Record<string, readonly string[]> = {
  "/ai/carousels": ["recent"],
  "/ai/thumbnails": ["new", "history"],
  "/ai/llms-txt": ["new"],
  "/geo/ai-visibility": ["competitors", "discover", "ideas", "keywords", "mentions", "pages", "results"],
  "/geo/query-fan-out": ["grounding", "history", "opportunities", "keyword"],
};

/** Ids are UUIDs, numbers and X handles. */
const ID = "[A-Za-z0-9_.~-]{1,200}";

interface Inside {
  tool: string;
  path: RegExp;
  /** Its own name when the address holds one. usePageTitle's name wins. */
  name?: (id: string, params: URLSearchParams) => string;
  /** What makes it a separate tab (default: its whole path). */
  key?: (id: string, params: URLSearchParams) => string;
  /** Not one after all: use the tool's own tab. */
  skip?: (params: URLSearchParams) => boolean;
}

const at = (pattern: string): RegExp => new RegExp(`^${pattern}$`);
const word = (params: URLSearchParams, name: string): string => (params.get(name) ?? "").replace(/\s+/g, " ").trim();

/** Pages that open one thing (an audit, a document, a profile …). Each thing gets its own tab. */
const INSIDE: readonly Inside[] = [
  { tool: "/seo/audit", path: at(`/seo/audit/(${ID})`), name: (id) => (id === "sample" ? "Sample audit" : "") },
  { tool: "/flow", path: at(`/flow/(${ID})`) },
  {
    tool: "/ai/x-master",
    path: at(`/ai/x-master/(${ID})(?:/(?:chat|compose|ideas|index|media|saved|settings|templates|trackers))?`),
    name: (id) => `@${id}`,
    key: (id) => `/ai/x-master/${id.toLowerCase()}`,
  },
  { tool: "/ai/carousels", path: at(`/ai/carousels/(${ID})`) },
  { tool: "/ai/thumbnails", path: at(`/ai/thumbnails/(${ID})`) },
  { tool: "/ai/llms-txt", path: at(`/ai/llms-txt/(${ID})`) },
  { tool: "/geo/brand-performance", path: at(`/geo/brand-performance/(${ID})`) },
  {
    tool: "/geo/query-fan-out",
    path: at("/geo/query-fan-out/(keyword)"),
    name: (_id, params) => word(params, "q"),
    key: (_id, params) => `/geo/query-fan-out/keyword?q=${encodeURIComponent(word(params, "q").toLowerCase())}`,
    skip: (params) => !word(params, "q"),
  },
  {
    tool: "/geo/query-fan-out",
    path: at("/geo/query-fan-out/grounding/(compare)"),
    name: (_id, params) => (word(params, "keyword") ? `Compare: ${word(params, "keyword")}` : "Compare pages"),
  },
  { tool: "/library", path: at(`/library/item/(${ID})`) },
  // One tab per business, whichever of its sections is open. usePageTitle gives it the business's name.
  { tool: "/local", path: at(`/local/(${ID})(?:/(?:grid|competitors|keywords|ai|reviews))?`), key: (id) => `/local/${id}` },
];

/**
 * Pages whose tab remembers the page but never the part after "?".
 *
 * The first three fill in their form from it (?keyword=, ?target=): remembering it would put an old
 * search back on every click of the tab. The other two read theirs once and then remove it.
 */
const FORGET_PARAMS: ReadonlySet<string> = new Set(["/seo/serp-analyzer", "/seo/domain", "/seo/backlinks", "/ai/chat", "/properties"]);

/** The app's pages that fill the whole window: no toolbar, only the small corner buttons. */
const COVERS: readonly RegExp[] = [/^\/dashboard\/planner(\/|$)/, /^\/flow\/[^/]+\/?$/];
export const coversWindow = (pathname: string): boolean => COVERS.some((re) => re.test(pathname));

const trimSlash = (pathname: string): string => (pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname);

/**
 * The group and tool a path belongs to: the tool with the longest matching address, so
 * /dashboard/trends is Trends and not also Overview, and /seo/audit/<id> is Site Audits.
 */
export function activeFor(pathname: string): { group: NavGroup; child: NavChild } | null {
  let best: { group: NavGroup; child: NavChild } | null = null;
  for (const group of TREE) {
    for (const child of group.children) {
      const owns = pathname === child.href || pathname.startsWith(`${child.href}/`);
      if (owns && (!best || child.href.length > best.child.href.length)) best = { group, child };
    }
  }
  return best;
}

/** A page as a tab. Two addresses with the same `key` share one tab. */
export interface TabPage {
  key: string;
  /** The tool's address in lib/nav.ts. */
  tool: string;
  toolLabel: string;
  icon: LucideIcon;
  /** The page's name: the tool's, unless the address holds a better one. */
  label: string;
  /** One thing inside a tool, which can have its own name (usePageTitle). */
  inside: boolean;
}

/** The tab an address opens in, or null when it isn't one of the app's pages. */
export function pageFor(href: string): TabPage | null {
  if (!isAppPath(href) || href.length > 2048) return null;
  const url = new URL(href, "http://app.invalid");
  const pathname = trimSlash(url.pathname);
  const owner = activeFor(pathname);
  if (!owner) return null;
  const { group, child } = owner;

  // The Library's sections are one page with tabs of its own.
  const base: TabPage =
    group.key === "library"
      ? { key: "/library", tool: child.href, toolLabel: group.label, icon: group.icon, label: group.label, inside: false }
      : { key: child.href, tool: child.href, toolLabel: child.label, icon: child.icon, label: child.label, inside: false };
  if (pathname === child.href) return base;

  const rest = pathname.slice(child.href.length + 1);
  const isSubpage = !!SUBPAGES[child.href]?.includes(rest);
  for (const page of INSIDE) {
    if (page.tool !== child.href) continue;
    const id = page.path.exec(pathname)?.[1];
    // "recent", "new" and the like are the tool's own pages, not somebody's document.
    if (!id || page.skip?.(url.searchParams) || (isSubpage && !page.skip)) continue;
    return {
      ...base,
      key: page.key?.(id, url.searchParams) ?? pathname,
      label: page.name?.(id, url.searchParams) || base.label,
      inside: true,
    };
  }
  return isSubpage ? base : null;
}

/** The address a tab may hold: one of the app's pages, with no "#", and no "?" part where it isn't safe. Else null. */
export function cleanHref(href: unknown): string | null {
  if (typeof href !== "string" || !pageFor(href)) return null;
  const url = new URL(href, "http://app.invalid");
  const pathname = trimSlash(url.pathname);
  return FORGET_PARAMS.has(pathname) ? pathname : pathname + url.search;
}
