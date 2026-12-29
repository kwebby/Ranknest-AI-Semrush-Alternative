// Stand-ins for what the route calls: the diagnosis (a crawl and one AI call), the AI model set up,
// the account's sites and the Brain. Each counts what it was asked to do.
import { NextResponse } from "next/server";

export const MINE = "sc-domain:mine.example";
export const OTHER = "sc-domain:other.example";

type Ai = { provider: string; model: string; kind: "api" | "plan" } | null;
export const fake = {
  /** The AI model set up, or "throws" when it can't be read. */
  ai: { provider: "openai", model: "gpt-4o", kind: "api" } as Ai | "throws",
  /** Each diagnosis started: the crawl and, with an AI model, the paid call. */
  diagnoses: [] as string[],
  recorded: 0,
  /** While true, a diagnosis waits for release(). */
  hold: false,
  waiting: [] as (() => void)[],
  reset() {
    this.ai = { provider: "openai", model: "gpt-4o", kind: "api" };
    this.diagnoses = [];
    this.recorded = 0;
    this.hold = false;
    this.waiting = [];
  },
  release() {
    for (const go of this.waiting.splice(0)) go();
  },
};

export async function activeConfig(): Promise<Ai> {
  if (fake.ai === "throws") throw new Error("the settings couldn't be read");
  return fake.ai;
}
export const isReasoningModel = () => false;

export async function siteToChange(property: unknown) {
  return property === MINE
    ? { property: MINE, refused: null }
    : { property: null, refused: NextResponse.json({ error: "unknown_property", message: "This account doesn't have that site." }, { status: 403 }) };
}

export async function recommendUrl(site: string, url: string) {
  fake.diagnoses.push(`${site} ${url}`);
  if (fake.hold) await new Promise<void>((go) => fake.waiting.push(go));
  const page = { url, status: "not_indexed", ai: { whyNotIndexed: "Thin content.", recommendations: ["Add more."], priority: "high", generatedAt: "2026-12-02T10:00:00Z", model: "openai:gpt-4o" } };
  return { report: { pages: [page] }, page };
}

export function recordRecommendation() {
  fake.recorded++;
}
