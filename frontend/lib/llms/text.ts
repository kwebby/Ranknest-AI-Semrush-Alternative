/**
 * The two files a saved llms.txt doc turns into: the links file (llms.txt) and the full-text file
 * (llms-full.txt). Moved here from components/llms/llms-txt.ts (which re-exports them) so the
 * server can build the same text the page downloads — AI chat's llms_read reads a saved doc with
 * them, and must never show the model a different file from the one the user gets.
 *
 * Pure: no imports but types, safe on client and server.
 */

import type { LlmsDoc, LlmsPage } from "./types";

/** What both builders read of a doc (the page's LlmsResult has the same shape). */
export type LlmsTextSource = Pick<LlmsDoc, "domain" | "siteName" | "summary" | "intro" | "sectionOrder" | "pages">;

const renderLink = (page: LlmsPage) =>
  `- [${page.title}](${page.url})${page.description ? `: ${page.description}` : ""}`;

/** The links file: H1, blockquote summary, optional intro, then `## Section` lists. */
export function buildLlmsTxt(result: LlmsTextSource): string {
  const lines = [`# ${result.siteName.trim() || result.domain}`, ""];
  if (result.summary.trim()) lines.push(`> ${result.summary.trim()}`, "");
  if (result.intro.trim()) lines.push(result.intro.trim(), "");

  const included = result.pages.filter((p) => p.include);
  const main = included.filter((p) => !p.optional);
  const optional = included.filter((p) => p.optional);

  for (const section of [
    ...result.sectionOrder,
    ...[...new Set(main.map((p) => p.section))].filter((s) => !result.sectionOrder.includes(s)),
  ]) {
    const inSection = main.filter((p) => p.section === section);
    if (inSection.length) lines.push(`## ${section}`, ...inSection.map(renderLink), "");
  }

  if (optional.length) lines.push("## Optional", ...optional.map(renderLink), "");

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/** The full-text file: every included page's body, separated by `---`. */
export function buildLlmsFullTxt(result: LlmsTextSource): string {
  const lines = [`# ${result.siteName.trim() || result.domain}`, ""];
  if (result.summary.trim()) lines.push(`> ${result.summary.trim()}`, "");
  lines.push("");

  for (const page of result.pages.filter((p) => p.include)) {
    lines.push("---", "", `# ${page.title}`, `Source: ${page.url}`, "");
    lines.push((page.excerpt || page.description || "").trim(), "");
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
