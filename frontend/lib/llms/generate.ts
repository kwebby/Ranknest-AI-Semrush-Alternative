/**
 * The llms.txt generation pipeline, independent of the job store.
 *
 * Extracted so the background scheduler can regenerate a saved doc without inventing a
 * fake job and polling itself. `startLlmsJob` is now a thin progress-reporting wrapper
 * around this.
 *
 * Server-only.
 */

import { enhanceLlmsDoc } from "./ai";
import { buildLlmsDoc } from "./build";
import { collectPages } from "./crawl";
import { llmsBrandSite } from "./site";
import type { LlmsDoc, LlmsJobInput, LlmsProgress } from "./types";

export async function generateLlmsDoc(
  input: LlmsJobInput,
  onProgress?: LlmsProgress,
): Promise<LlmsDoc> {
  const { metas, totalUrls } = await collectPages(
    {
      source: input.source,
      domain: input.domain,
      siteUrl: input.siteUrl,
      sitemapUrl: input.sitemapUrl,
      maxPages: input.maxPages,
      trustTarget: input.trustTarget,
    },
    onProgress,
  );

  let doc = buildLlmsDoc({ domain: input.domain, source: input.source, metas, totalUrls });

  if (input.useAi) {
    onProgress?.("Writing summary with AI", 0, 0);
    const enhanced = await enhanceLlmsDoc(
      doc,
      input.aiProvider && input.aiModel
        ? { provider: input.aiProvider, model: input.aiModel }
        : null,
      llmsBrandSite(input),
    ).catch(() => null);
    // Blank fields from the model must not wipe the deterministic ones.
    if (enhanced) {
      doc = {
        ...doc,
        summary: enhanced.summary || doc.summary,
        intro: enhanced.intro || doc.intro,
        aiEnhanced: true,
      };
    }
  }

  return doc;
}
