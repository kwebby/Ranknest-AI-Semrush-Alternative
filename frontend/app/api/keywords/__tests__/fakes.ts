// Stand-ins for what the route calls. Each counts what it was asked to do.
import { NextResponse } from "next/server";

export const MINE = "sc-domain:mine.example";
export const OTHER = "sc-domain:other.example";

type Ai = { provider: string; model: string; kind: "api" | "plan" } | null;
interface Row {
  query: string;
  engine: string;
  location: string;
  language: string;
  scope: string;
  createdAt: string;
  meta: Record<string, unknown> | null;
  data: unknown;
}
const AI: Ai = { provider: "openai", model: "gpt-4o", kind: "api" };
export const fake = {
  dfs: true as boolean | "throws",
  ai: AI as Ai,
  /** false: the saved runs can't be read. */
  history: true,
  saved: [] as Row[],
  /** Each paid lookup started. */
  lookups: [] as string[],
  hold: false,
  waiting: [] as (() => void)[],
  reset() {
    Object.assign(this, { dfs: true, ai: AI, history: true, saved: [], lookups: [], hold: false, waiting: [] });
  },
  release() {
    for (const go of this.waiting.splice(0)) go();
  },
};

export const report = (seed: string, source = "google", demo = false) => ({
  seed,
  source,
  locationName: "United States",
  languageCode: "en",
  generatedAt: "2026-12-02T10:00:00Z",
  rows: [{ keyword: `${seed} sale` }],
  totals: { count: 1 },
  demo,
});

export async function researchKeywords(o: { seed: string; source: string; locationName: string; languageCode: string; brandSite?: string | null }) {
  if (!fake.dfs) return report(o.seed, o.source, true);
  fake.lookups.push(`${o.brandSite} ${o.seed} ${o.source} ${o.locationName} ${o.languageCode}`);
  if (fake.hold) await new Promise<void>((go) => fake.waiting.push(go));
  return report(o.seed, o.source);
}

export async function hasDataForSeoCredentials() {
  if (fake.dfs === "throws") throw new Error("the settings couldn't be read");
  return fake.dfs;
}
export async function activeConfig(): Promise<Ai> {
  return fake.ai;
}
export const isReasoningModel = () => false;

const refuse = () => ({ property: null, refused: NextResponse.json({ error: "unknown_property", message: "This account doesn't have that site." }, { status: 403 }) });
export async function siteOrNone(property: unknown) {
  if (property == null || property === "") return { property: null, refused: null };
  return property === MINE || property === OTHER ? { property, refused: null } : refuse();
}
export async function siteToChange(property: unknown) {
  return property === MINE ? { property: MINE, refused: null } : refuse();
}

export async function historyDb() {
  return fake.history ? {} : null;
}
export async function findHistoryRun(tool: string, query: string, match: { scope?: string; engine?: string | null; location?: string | null; language?: string | null }) {
  if (!fake.history || tool !== "keyword") return null;
  const row = fake.saved
    .filter((r) => r.query === query && r.engine === match.engine && r.location === match.location && r.language === match.language && (match.scope === undefined || r.scope === match.scope))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return row ? { ...row, id: "h1", tool } : null;
}
export async function saveHistory(input: { query: string; engine: string; location: string; language: string; scope?: string; meta?: Record<string, unknown>; data: unknown }) {
  fake.saved.push({ query: input.query, engine: input.engine, location: input.location, language: input.language, scope: input.scope ?? "", createdAt: new Date().toISOString(), meta: input.meta ?? null, data: input.data });
  return "h-new";
}
