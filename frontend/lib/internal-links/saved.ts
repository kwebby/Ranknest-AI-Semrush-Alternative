/** Where one saved crawl opens on the Internal Links page, or null when it isn't one. Pure. */
export const crawlHref = (runId: string | null | undefined): string | null =>
  runId ? `/seo/internal-links?${new URLSearchParams({ tab: "overview", run: runId })}` : null;
