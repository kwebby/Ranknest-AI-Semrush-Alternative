// The Library file page (LibraryItemView) looks in the Library a link names before the header's:
// a chat's deliverable card opens /library/item/<#>?siteUrl=<the chat's property>, and with another
// property in the header that page used to say "This file is not in the otherbrand Library".
// Without ?siteUrl= (or with an empty one: General cannot be named) it follows the header, as the
// grid does. Run through hookRunner (its effects and next/navigation's hooks run for real) with a
// stubbed fetch that holds file #34 in kelmio.invalid's Library only, then rendered with
// react-dom/server.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { PropertyProvider } from "@/components/providers/PropertyProvider";
import { mount, peek } from "@/components/dashboard/__tests__/hookRunner";
import type { LibraryItem } from "@/lib/library/types";
import { LibraryItemView } from "../LibraryItemView";

const CHAT_SITE = "sc-domain:kelmio.invalid";
const HEADER_SITE = "sc-domain:otherbrand.invalid";

const FILE: LibraryItem = {
  key: "library:11111111-2222-4333-8444-555555555555",
  source: "library",
  id: "11111111-2222-4333-8444-555555555555",
  seq: 34,
  scope: "kelmio.invalid",
  property: CHAT_SITE,
  kind: "csv",
  title: "Audit issues for kelmio.invalid",
  origin: "chat",
  sourceKind: "chat",
  sourceId: "c1",
  fileName: `${"b".repeat(64)}.csv`,
  mime: "text/csv",
  bytes: 2048,
  url: `/api/library/file?name=2026-10%2F${"b".repeat(64)}.csv&id=11111111-2222-4333-8444-555555555555`,
  href: null,
  cover: null,
  preview: { headers: ["Issue", "Pages"], rows: [["Missing description", "3"]], rowCount: 1 },
  meta: {},
  status: "ready",
  pinned: false,
  createdAt: "2026-10-06T10:00:00.000Z",
  updatedAt: "2026-10-06T10:00:00.000Z",
} as LibraryItem;

// PropertyProvider does not export its context; the element it returns names it.
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: unknown }).type;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The item route as the stub knows it: #34 is in kelmio.invalid's Library and nowhere else. */
function stubLibrary(): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const site = new URL(url, "http://app.test").searchParams.get("siteUrl");
    return site === CHAT_SITE && url.startsWith("/api/library/34?")
      ? Response.json({ found: true, item: FILE })
      : Response.json({ found: false }, { status: 404 });
  }) as typeof fetch;
  return urls;
}

function open(query: string, header: { siteUrl: string | null; loading?: boolean }) {
  const replaced: string[] = [];
  const router = { replace: (href: string) => replaced.push(href), push() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const property = {
    properties: header.siteUrl ? [{ siteUrl: header.siteUrl }] : [],
    selected: header.siteUrl ? { siteUrl: header.siteUrl } : null,
    connected: true,
    loading: header.loading ?? false,
    select() {},
    refresh: async () => {},
  };
  const contexts = new Map<unknown, unknown>([
    [SearchParamsContext, new URLSearchParams(query)],
    [AppRouterContext, router],
    [PropertyContext, property],
  ]);
  return mount(({ id }: { id: string }) => LibraryItemView({ id }), { id: "34" }, contexts);
}

const html = (el: ReturnType<typeof LibraryItemView>) => renderToStaticMarkup(el);

describe("LibraryItemView: which Library", () => {
  it("opens a chat card's link in the chat's Library, whatever the header says", async () => {
    const urls = stubLibrary();
    const h = open(`siteUrl=${encodeURIComponent(CHAT_SITE)}`, { siteUrl: HEADER_SITE });
    await h.settle();
    assert.deepEqual(urls, [`/api/library/34?siteUrl=${encodeURIComponent(CHAT_SITE)}`]);
    const out = html(h.result);
    assert.ok(out.includes("Audit issues for kelmio.invalid"), out);
    assert.ok(out.includes("Missing description"), "the stored preview");
    assert.ok(!out.includes("is not in the"), out);
    h.unmount();
  });

  it("does not wait for the header's property list when the link names the Library", async () => {
    const urls = stubLibrary();
    const h = open(`siteUrl=${encodeURIComponent(CHAT_SITE)}`, { siteUrl: null, loading: true });
    await h.settle();
    assert.deepEqual(urls, [`/api/library/34?siteUrl=${encodeURIComponent(CHAT_SITE)}`]);
    assert.ok(html(h.result).includes("Audit issues for kelmio.invalid"));
    h.unmount();
  });

  it("follows the header without ?siteUrl=, or with an empty one", async () => {
    for (const query of ["", "siteUrl=", "siteUrl=%20"]) {
      const urls = stubLibrary();
      const h = open(query, { siteUrl: HEADER_SITE });
      await h.settle();
      assert.deepEqual(urls, [`/api/library/34?siteUrl=${encodeURIComponent(HEADER_SITE)}`], query);
      const out = html(h.result);
      assert.ok(out.includes("This file is not in the otherbrand.invalid Library"), out);
      assert.ok(out.includes("Switch property in the header to look there."), "the header is what to change");
      h.unmount();
    }
  });

  it("waits for the header's property list when nothing names the Library", async () => {
    const urls = stubLibrary();
    const h = open("", { siteUrl: null, loading: true });
    await h.settle();
    assert.deepEqual(urls, []);
    h.unmount();
  });

  it("names the linked Library when the file is gone, without sending the user to the header", async () => {
    const urls = stubLibrary();
    const gone = "sc-domain:gone.invalid";
    const h = open(`siteUrl=${encodeURIComponent(gone)}`, { siteUrl: HEADER_SITE });
    await h.settle();
    assert.deepEqual(urls, [`/api/library/34?siteUrl=${encodeURIComponent(gone)}`]);
    const out = html(h.result);
    assert.ok(out.includes("This file is not in the gone.invalid Library"), out);
    assert.ok(out.includes("It may have been deleted since the link was made."));
    assert.ok(!out.includes("Switch property in the header"));
    h.unmount();
  });
});
