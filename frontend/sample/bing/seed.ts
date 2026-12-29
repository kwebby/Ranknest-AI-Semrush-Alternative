/**
 * Adds one imported AI Performance set (sample/bing/ai.ts) for example.com, so the demo shows Bing's
 * Copilot citations without anyone importing a file. Run once by setup.ts at startup: it writes the
 * three imports as the store's fallback files (lib/gsc/store bingImportPath, which a test keeps equal),
 * then a marker, so an import the user removes or replaces is never put back.
 */

import fs from "node:fs";
import path from "node:path";
import { parseAiCsv, toImport } from "@/lib/bing/aiPerformance";
import { fnv1a } from "@/lib/gsc/core";
import { AI_SAMPLE_DAYS, AI_SAMPLE_PROPERTY, aiSampleFiles } from "./ai";
import { bingClock } from "./data";

export const SEEDED_MARKER = ".sample-seeded";

/** Where an import's file is, inside the demo's data folder. */
export const sampleImportFile = (folder: string, siteUrl: string, kind: string) => path.join(folder, "seofy-data", "bing-ai", `${fnv1a(siteUrl).toString(36)}-${kind}.json`);

/** True when it added them; false when they were added before. */
export function seedBingAi(folder: string, now = new Date()): boolean {
  const dir = path.join(folder, "seofy-data", "bing-ai");
  const marker = path.join(dir, SEEDED_MARKER);
  if (fs.existsSync(marker)) return false;
  fs.mkdirSync(dir, { recursive: true });
  const end = bingClock(now, 0).last;
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - (AI_SAMPLE_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  const importedAt = new Date(now.getTime() - 26 * 3_600_000).toISOString();
  for (const file of aiSampleFiles(end)) {
    const target = sampleImportFile(folder, AI_SAMPLE_PROPERTY, file.kind);
    if (fs.existsSync(target)) continue;
    const parsed = parseAiCsv(file.text, file.name);
    if (!parsed.ok) throw new Error(`the sample ${file.kind} file didn't read: ${parsed.message}`);
    const imported = toImport(parsed, file.name, importedAt, parsed.kind === "overview" ? parsed.range : { startDate: start, endDate: end });
    fs.writeFileSync(target, JSON.stringify(imported, null, 2), "utf8");
  }
  fs.writeFileSync(marker, "The sample AI Performance imports were added once. Delete this file to add them again.\n", "utf8");
  return true;
}
