// What the tests for Carousels, Thumb AI and llms.txt share: a window, a record of every request (the
// test answers each one, so nothing reaches a server), and ways to find a control in what a component
// returned. Components run in components/dashboard/__tests__/hookRunner.ts, which runs their effects
// but doesn't draw their children: a child comes back as an element, to look at or mount by itself.
import * as React from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { peek } from "@/components/dashboard/__tests__/hookRunner";

(globalThis as { React?: typeof React }).React = React;

const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: unknown }).type;

type Any = Record<string, unknown>;
const g = globalThis as unknown as Any;

/** The address bar, as `window.location` shows it. */
export const address = { pathname: "/", search: "" };

const listeners = { addEventListener() {}, removeEventListener() {} };

/** Puts back everything the tests replaced. */
const real = { fetch: g.fetch, window: g.window, document: g.document, observer: g.ResizeObserver };
export function restore(): void {
  Object.assign(g, { fetch: real.fetch });
  for (const [name, value] of [["window", real.window], ["document", real.document], ["ResizeObserver", real.observer]] as const) {
    if (value === undefined) delete g[name];
    else g[name] = value;
  }
}

/**
 * Starts a page at `path`, and returns the list of requests as they're made ("POST /api/…"). `answer`
 * gives the JSON for each one. A promise there keeps that request waiting until the test settles it.
 */
export function page(path: string, answer: (request: string) => unknown): string[] {
  const [pathname, query] = path.split("?");
  Object.assign(address, { pathname, search: query ? `?${query}` : "" });
  const asked: string[] = [];
  g.fetch = (async (input: unknown, init?: { method?: string }) => {
    const request = `${init?.method ?? "GET"} ${String(input)}`;
    asked.push(request);
    return Response.json(((await answer(request)) ?? {}) as object);
  }) as typeof fetch;
  g.document = { activeElement: null, body: { style: {} }, cookie: "", hidden: false, querySelector: () => null, ...listeners };
  g.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  g.window = {
    ...listeners,
    document: g.document,
    // Real web pictures get this browser's random key (lib/pictures/key).
    crypto: globalThis.crypto,
    location: {
      get pathname() {
        return address.pathname;
      },
      get search() {
        return address.search;
      },
      get href() {
        return `http://localhost:7171${address.pathname}${address.search}`;
      },
      origin: "http://localhost:7171",
      host: "localhost:7171",
      port: "7171",
    },
    history: {
      replaceState(_state: unknown, _title: string, url: string) {
        const next = new URL(url, "http://localhost:7171");
        Object.assign(address, { pathname: next.pathname, search: next.search });
      },
    },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: false, ...listeners }),
  };
  return asked;
}

/** The contexts a page reads: its address, and one connected property. */
export function contexts(): Map<unknown, unknown> {
  const selected = { siteUrl: "sc-domain:example.com", displayName: "example.com" };
  return new Map<unknown, unknown>([
    [PropertyContext, { properties: [selected], selected, connected: true, loading: false, select() {}, refresh: async () => {}, whenLoaded: async () => selected }],
    [PathnameContext, address.pathname],
    [SearchParamsContext, new URLSearchParams(address.search)],
    [AppRouterContext, { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} }],
  ]);
}

export interface El {
  type?: unknown;
  key?: unknown;
  props: Any;
}

/** Every element a component returned that passes the test, in order, wherever it is (props too). */
export function all(node: unknown, test: (el: El) => boolean, found: El[] = []): El[] {
  if (Array.isArray(node)) for (const child of node) all(child, test, found);
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as El;
    if (el.props && test(el)) found.push(el);
    for (const value of Object.values(el.props ?? {})) if (value && typeof value === "object") all(value, test, found);
  }
  return found;
}

/** The text in an element that isn't inside a component. */
export function text(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return node && typeof node === "object" && "props" in node ? text((node as El).props.children) : "";
}

/** The first button that says this. */
export function button(node: unknown, says: string | RegExp): El {
  const match = (s: string) => (typeof says === "string" ? s.trim() === says : says.test(s.trim()));
  const [el] = all(node, (e) => e.type === "button" && (match(text(e.props.children)) || match(String(e.props["aria-label"] ?? ""))));
  if (!el) throw new Error(`no button says ${String(says)}`);
  return el;
}

/** The first element drawn by this component. */
export function part(node: unknown, component: unknown): El {
  const [el] = all(node, (e) => e.type === component);
  if (!el) throw new Error(`it doesn't draw ${(component as { name?: string }).name ?? "that"}`);
  return el;
}

export const press = (el: El, ...args: unknown[]): unknown => (el.props.onClick as (...a: unknown[]) => unknown)(...args);

/** A request that spends money, or starts a run that can. Reading anything saved is free. */
export const PAID =
  /^(POST \/api\/(carousels\/(job|image|sync|templates)|thumbs\/(generate|variant)|llms\/(generate|saved))|\w+ \/api\/thumbs\/discover)\b/;
export const paid = (asked: string[]): string[] => asked.filter((a) => PAID.test(a));

/** Addresses that must never reach a picture, a link or an export. */
export const BAD = [
  "/api/thumbs/discover?q=tents",
  "/./api/thumbs/discover?q=tents",
  "/%2e%2e/api/cron",
  "/api/carousels/img/../../thumbs/discover?q=tents",
  "//evil.example/a.png",
  "/\\evil.example/a.png",
  "https://evil.example/a.png",
  "javascript:alert(1)",
];
/** Every address some HTML loads or links to, as the browser reads it. */
export const addresses = (html: string): string[] => [...html.matchAll(/(?:src|srcset|href)="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
