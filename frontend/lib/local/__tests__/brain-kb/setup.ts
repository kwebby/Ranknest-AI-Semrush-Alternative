// A scratch data folder with a REAL PGlite and no keys, shared by the tests here (one process). Imported, not run.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Place } from "@/lib/local/types";

export const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-brain-kb-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[key];
// Anything that still tries the network fails loudly instead of reaching a real service.
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`network is off in tests: ${String(url)}`);
}) as typeof fetch;

const { pg } = await import("@/lib/db/pg");
export const db = (await pg())!;
if (!db) throw new Error("PGlite should start in the scratch folder");

const ingest = await import("@/lib/brain/ingest");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Everything recording, indexing and deleting started has finished. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await sleep(15);
    await ingest.whenIngestIdle();
    while (ingest.ingestBacklog() > 0 || ingest.embedBacklog() > 0) await sleep(5);
  }
}

export const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query<T>(sql, params)).rows;

export function place(cid: string, name: string, extra: Partial<Place> = {}): Place {
  return {
    cid,
    placeId: null,
    name,
    category: "Dentist",
    categories: ["Dentist"],
    address: "1 Main St, Austin, TX 78701",
    city: "Austin",
    region: "Texas",
    countryCode: "US",
    lat: 30.3,
    lng: -97.73,
    rating: 4.5,
    reviews: 100,
    phone: null,
    url: null,
    domain: null,
    claimed: true,
    photos: 10,
    priceLevel: null,
    openNow: null,
    ...extra,
  };
}

// Not a node:test `after`: with several files in one process the root hook can fire between files.
process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));
