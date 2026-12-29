// Stands in for lib/llms/crawl: one page, and a count of how often a site is read.
export const reads = { count: 0 };

export async function collectPages({ domain }: { domain: string }) {
  reads.count += 1;
  const url = `https://${domain}/`;
  return { metas: [{ url, status: 200, title: `Home of ${domain}`, description: "What we do.", excerpt: "What we do, and how.", wordCount: 300 }], totalUrls: 1 };
}
