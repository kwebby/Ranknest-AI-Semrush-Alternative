// Shared set-up for AI Visibility tracking's tests (imported, not run on its own): a scratch data
// folder with a REAL PGlite and no keys, made-up samples in DataForSEO's shape as fixtures, and a simulated
// DataForSEO queue (task_post / tasks_ready / task_get) that answers from those samples.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-aivis-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "CRAWL_SERVICE_URL"]) {
  delete process.env[key];
}
// Anything that still tries the network fails loudly instead of reaching a real service.
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`network is off in tests: ${String(url)}`);
}) as typeof fetch;

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");

/** A made-up sample in DataForSEO's shape: ./fixtures/<name>.sample.json, or lib/serp's (AI Mode) with `serp:` in front. */
export function madeUp<T = Record<string, unknown>>(name: string): T {
  const file = name.startsWith("serp:")
    ? path.join(frontend, "lib/serp/__tests__/fixtures", `${name.slice(5)}.sample.json`)
    : path.join(here, "fixtures", `${name}.sample.json`);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { _fixture: string; response: T };
  if (!/^Made-up sample/.test(parsed._fixture)) throw new Error(`${name} is not marked as a made-up sample`);
  return structuredClone(parsed.response);
}

const { pg } = await import("../../../db/pg");
export const db = (await pg())!;
if (!db) throw new Error("PGlite should start in the scratch folder");

// Not a node:test `after`: with several files in one process the root hook can fire between two
// files' imports and close the database under the next file. The scratch folder goes at exit.
process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));

const connected: { siteUrl: string }[] = [];
/**
 * Give the pretend Google account these sites (added to any it has): a route refuses a property the
 * account doesn't have. It is the site list's own cache, so nothing asks Google. Pinned for the
 * process, where nothing signs in: files' tests overlap, and a "not connected" answer that one
 * started before another connected its sites would replace them.
 */
export function connectSites(...sites: string[]): void {
  for (const siteUrl of sites) if (!connected.some((p) => p.siteUrl === siteUrl)) connected.push({ siteUrl });
  Object.defineProperty(globalThis, "__rnGscPropertyList", {
    configurable: true,
    get: () => ({ at: Date.now(), result: { properties: connected, connected: true } }),
    set: () => undefined,
  });
}
