// Shared set-up for the Grounding tests (imported, not run on its own): a scratch data folder with
// no keys, the network off, and made-up samples in DataForSEO's shape as fixtures. The database is opened
// only by the tests that import `openDb`.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-grounding-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "CRAWL_SERVICE_URL", "CRAWL_SERVICE_TOKEN"]) {
  delete process.env[key];
}
// Anything that still tries the network fails loudly instead of reaching a real service — except a
// stub a test stands up on this machine (the crawler sidecar, "public" pages), which it opts into.
const realFetch = globalThis.fetch;
const local = new Set<string>();
/** Let fetch reach a stub server this test started on 127.0.0.1 (its origin, e.g. "http://127.0.0.1:5123"). */
export const allowLocal = (origin: string) => local.add(origin);
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  const href = String(url instanceof Request ? url.url : url);
  if ([...local].some((o) => href.startsWith(`${o}/`))) return realFetch(url as RequestInfo, init);
  throw new Error(`network is off in tests: ${href}`);
}) as typeof fetch;

const here = path.dirname(fileURLToPath(import.meta.url));
const visibilityFixtures = path.resolve(here, "../../visibility/__tests__/fixtures");

/** A made-up sample in DataForSEO's shape: ./fixtures/<name>.sample.json, or AI Visibility's with `vis:` in front. */
export function madeUp<T = Record<string, unknown>>(name: string): T {
  const file = name.startsWith("vis:") ? path.join(visibilityFixtures, `${name.slice(4)}.sample.json`) : path.join(here, "fixtures", `${name}.sample.json`);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { _fixture: string; response: T };
  if (!/^Made-up sample/.test(parsed._fixture)) throw new Error(`${name} is not marked as a made-up sample`);
  return structuredClone(parsed.response);
}

/** tasks[0].result[0] of a sample. */
export const resultOf = <T = Record<string, unknown>>(sample: unknown): T => (sample as { tasks: { result: T[] }[] }).tasks[0].result[0];

let opened: unknown = null;
export async function openDb() {
  if (opened) return opened as NonNullable<Awaited<ReturnType<typeof import("../../../db/pg").pg>>>;
  const { pg } = await import("../../../db/pg");
  const db = await pg();
  if (!db) throw new Error("PGlite should start in the scratch folder");
  opened = db;
  return db;
}

// The scratch folder goes at exit (not a node:test `after`: with several files in one process the
// root hook can fire between two files' imports).
process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));
