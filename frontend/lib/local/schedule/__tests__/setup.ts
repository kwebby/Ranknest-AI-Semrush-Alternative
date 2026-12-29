// A scratch data folder with a REAL PGlite and no keys, for the tests that write schedules, runs and the
// ledger. Imported, not run.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-schedule-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];
// Anything that still tries the network fails loudly instead of reaching a real service.
export const noNetwork = (async (url: unknown) => {
  throw new Error(`network is off in tests: ${String(url)}`);
}) as typeof fetch;
globalThis.fetch = noNetwork;

const { pg } = await import("../../../db/pg");
export const db = (await pg())!;
if (!db) throw new Error("PGlite should start in the scratch folder");

// Not a node:test `after`: with several files in one process the root hook can fire between files.
process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));
