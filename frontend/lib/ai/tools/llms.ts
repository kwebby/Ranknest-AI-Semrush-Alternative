/**
 * llms_txt_generate — build a site's llms.txt from AI chat through the llms.txt page's own job
 * (startLlmsJob), filed under the chat's Brain, then wait for it like job_wait does. A build that
 * outlasts the wait keeps going; the model is told to call job_wait to pick it up, and the card
 * appears when it finishes.
 *
 * Reading the site is free; only `use_ai` (the summaries) spends, on the user's AI model. Being
 * free, a build with use_ai false starts with no confirm card, so a site or sitemap on a local or
 * private address is refused outright (kit offLimits) unless it is the chat's own property.
 *
 * Server-only.
 */

import { normalizeDomain } from "@/lib/audit/domain";
import { checkPublicUrl } from "@/lib/http/publicUrl";
import { llmsScope } from "@/lib/llms/store";
import type { LlmsSource } from "@/lib/llms/types";
import { notPublicSite } from "./audit";
import { askToSpend, bool, clean, define, hint, isOwnProperty, num, offLimits, pickEnum, rememberJob, scopeOf, startDetached, status, str } from "./kit";
import { MAX_WAIT_MS, waitForJob } from "./jobs";
import { services } from "./services";
import type { ToolParameterSchema } from "./types";

const SOURCES: readonly LlmsSource[] = ["gsc", "sitemap", "crawl"];

const params: ToolParameterSchema = {
  type: "object",
  properties: {
    domain: { type: "string", description: "The site. Defaults to the selected property." },
    source: {
      type: "string",
      enum: SOURCES,
      description: "Where the page list comes from: gsc (Search Console; the selected property only), sitemap (needs sitemap_url) or crawl. Default: gsc for the selected property, else crawl.",
    },
    sitemap_url: { type: "string", description: "The sitemap to read, for source sitemap." },
    max_pages: { type: "number", description: "Pages to read (default 120, at most 2000)." },
    use_ai: { type: "boolean", description: "Write the summaries with the user's AI model (default true; asks first)." },
  },
};

export const llmsTxtTool = define("llms_txt_generate", params, async (args, ctx) => {
  const s = services();
  const sitemapUrl = str(args.sitemap_url, args.sitemapUrl);
  if (sitemapUrl && !/^https?:\/\/[^\s]+$/i.test(sitemapUrl)) return hint("The sitemap needs a full URL starting with http(s)://.");
  const sitemapHost = (() => {
    try {
      return sitemapUrl ? new URL(sitemapUrl).hostname : "";
    } catch {
      return "";
    }
  })();
  // A sitemap names its own site; otherwise the chat's property.
  const domain = normalizeDomain(str(args.domain, args.site) || sitemapHost || ctx.siteUrl || ctx.property || "");
  if (!domain) return hint('Which site? e.g. "llms.txt for kelmio.example".', "/ai/llms-txt");
  const local = offLimits(domain, ctx, "/ai/llms-txt") ?? (sitemapUrl ? offLimits(sitemapUrl, ctx, "/ai/llms-txt") : null);
  if (local) return local;
  // Where the names point is checked too (a public-looking name for a private address), unless it
  // is the chat's own property: the user's choice, which may be their dev box.
  const own = isOwnProperty(domain, ctx);
  if (!own && !(await checkPublicUrl(`https://${domain}/`))) return notPublicSite(domain, "/ai/llms-txt");
  if (sitemapUrl && !isOwnProperty(sitemapUrl, ctx) && !(await checkPublicUrl(sitemapUrl))) return notPublicSite(sitemapHost || sitemapUrl, "/ai/llms-txt");
  // Search Console reads only the chat's own property: another site has no connection here.
  const siteUrl = ctx.siteUrl && normalizeDomain(ctx.siteUrl) === domain ? ctx.siteUrl : null;
  const source = pickEnum(args.source, SOURCES, siteUrl ? "gsc" : sitemapUrl ? "sitemap" : "crawl");
  if (source === "gsc" && !siteUrl) {
    return hint(`Search Console can list pages only for the selected property, not ${domain}. Use source crawl, or sitemap with its URL.`);
  }
  if (source === "sitemap" && !sitemapUrl) return hint("Which sitemap? Pass sitemap_url.");
  const maxPages = num(args.max_pages ?? args.maxPages, 120, 1, 2000);
  const useAi = bool(args.use_ai ?? args.useAi, true) && (await s.aiConfigured().catch(() => false));

  const refused = await askToSpend(
    ctx,
    [
      useAi && {
        title: `Write the llms.txt summaries for ${clean(domain, 80)}`,
        detail: `Reads up to ${maxPages} pages (free), then your AI model summarises the site and its sections (a few completions).`,
        spend: "ai",
      },
    ],
    { alternative: "With use_ai false it is built from the pages' own titles and descriptions and spends nothing." },
  );
  if (refused) return refused;

  const scope = scopeOf(ctx);
  // Outside this call's Stop: Stop ends the wait below, never the build or its AI calls (kit startDetached).
  const jobId = startDetached(() =>
    s.startLlmsJob(
      // siteUrl is only ever the chat's own site, so its summary is in that site's Brand Voice.
      { source, domain, siteUrl, brandSite: siteUrl, ...(sitemapUrl ? { sitemapUrl } : {}), maxPages, useAi, trustTarget: own },
      // The Brain the doc is filed in: the property it was built for, else the chat's.
      llmsScope({ siteUrl }, scope),
    ),
  );
  rememberJob(jobId, { kind: "llms", scope, label: domain });
  status(ctx, `Building llms.txt for ${clean(domain, 80)}`);
  return waitForJob("llms", jobId, ctx, MAX_WAIT_MS);
});
