/**
 * Which site an llms.txt is for. Pure: client-safe.
 */

import type { LlmsJobInput } from "./types";

/** `sc-domain:https://www.foo.com/bar` → `foo.com`: accepts any property or URL form. */
export const llmsDomain = (value: string): string =>
  value
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./, "")
    .trim()
    .toLowerCase();

/**
 * The property whose Brand Voice the AI summary is written with, or null for none: `brandSite`, or
 * `siteUrl` for a file saved before there was one. Only when it's the file's own site.
 */
export function llmsBrandSite(input: Pick<LlmsJobInput, "domain" | "siteUrl" | "brandSite">): string | null {
  const site = input.brandSite === undefined ? input.siteUrl : input.brandSite;
  return site && llmsDomain(site) === llmsDomain(input.domain) ? site : null;
}
