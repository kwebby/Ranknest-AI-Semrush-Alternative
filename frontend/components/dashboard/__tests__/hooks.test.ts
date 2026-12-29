// useInsights' reads, run through hookRunner with a stubbed fetch and Node's mock timers: the
// dashboard's "Try again" asks the engine to skip its ten-minute cool-down (&retry=1), on that one
// read only — the reads that follow it (when polling settles, the automatic check after a failure)
// and a property switch never do, so a recompute that keeps failing is not restarted by each of them.
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { InsightsResponse } from "@/lib/gsc/insights/types";
import { useInsights } from "../hooks";
import { errorRecheckDelay } from "../home";
import { mount } from "./hookRunner";

const SITE = "sc-domain:kelmio.example";
const OTHER = "sc-domain:other.example";
const read = (site: string) => `/api/insights?${new URLSearchParams({ property: site })}`;
const status = (site: string) => `/api/insights/status?${new URLSearchParams({ property: site })}`;

const body = (s: InsightsResponse["status"], property = SITE): InsightsResponse => ({
  status: s,
  property,
  dataThrough: "2026-10-03",
  computedAt: "2026-10-04T08:00:00.000Z",
  cards: [],
  ...(s === "error" ? { message: "Search Console could not be reached." } : {}),
});

const realFetch = globalThis.fetch;
const realDocument = (globalThis as { document?: unknown }).document;

afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { document?: unknown }).document = realDocument;
  mock.timers.reset();
});

/** A fetch that answers from `answer(url)` and records every URL asked for. */
function stubFetch(answer: (url: string) => InsightsResponse): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return Response.json(answer(url));
  }) as typeof fetch;
  // In view: the hook reads document.hidden and listens for visibilitychange.
  (globalThis as { document?: unknown }).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  return urls;
}

describe("useInsights: Try again", () => {
  it("sends &retry=1 on the read the button makes, and on no other", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    // The engine failed and is cooling down; a retry starts a recompute that fails again.
    const urls = stubFetch((url) => {
      if (url.includes("retry=1")) return body("stale");
      if (url.startsWith("/api/insights/status")) return body("error");
      return body("error", url.includes("other.example") ? OTHER : SITE);
    });
    const h = mount(({ site }: { site: string }) => useInsights(site), { site: SITE });
    await h.settle();
    assert.deepEqual(urls, [read(SITE)], "opening reads without retry");
    assert.equal(h.result.data?.status, "error");
    assert.ok(h.result.recheckAt, "and says when it checks again by itself");

    h.result.retry();
    await h.settle();
    assert.deepEqual(urls.slice(1), [`${read(SITE)}&retry=1`], "Try again skips the cool-down");
    assert.equal(h.result.data?.status, "stale");

    // The recompute it started is polled (read-only), and fails: the read after it waits again.
    mock.timers.tick(2000);
    await h.settle();
    assert.deepEqual(urls.slice(2), [status(SITE), read(SITE)]);
    assert.equal(h.result.data?.status, "error");

    // The check it makes by itself once the engine's wait is over does not skip anything either.
    mock.timers.tick(errorRecheckDelay(0)!);
    await h.settle();
    assert.deepEqual(urls.slice(4), [read(SITE)]);

    // A property switch after a Try again is an ordinary open.
    h.rerender({ site: OTHER });
    await h.settle();
    assert.deepEqual(urls.slice(5), [read(OTHER)]);
    assert.ok(urls.every((u, i) => (i === 1) === u.includes("retry=1")), urls.join("\n"));
    h.unmount();
  });

  it("asks again with &retry=1 for each press, not once per page", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const urls = stubFetch(() => body("error"));
    const h = mount(({ site }: { site: string }) => useInsights(site), { site: SITE });
    await h.settle();
    h.result.retry();
    await h.settle();
    h.result.retry();
    await h.settle();
    assert.deepEqual(urls, [read(SITE), `${read(SITE)}&retry=1`, `${read(SITE)}&retry=1`]);
    h.unmount();
  });
});
