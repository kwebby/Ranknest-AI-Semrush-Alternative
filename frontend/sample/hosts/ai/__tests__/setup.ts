/**
 * Shared by the tests here and in the DataForSEO and crawler folders. It turns on demo mode just as the app does, with its guard, its made-up keys and every
 * made-up service, and notes each outside request. A request that no service answers is listed in `missed`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { startSampleMode } from "../../../index";
import { services as hosts } from "../../index";
import { services as ai } from "../../ai";
import { PACE as AI_PACE } from "../wire";
import { CRAWLER_URL, PACE, services as crawler } from "../../crawler";
import { services as dataforseo } from "../../dataforseo";
import { SAMPLE_AI, SAMPLE_KEY } from "../../../world";

// Tests don't wait between pages or words, except the tests of those waits.
PACE.wait = 0;
AI_PACE.ai = 0;
export const scratch = process.env.SEOFY_DATA_DIR!;
if (!scratch?.includes("ranknest-sample-")) throw new Error("Run these tests with run.mjs, so they use a temporary data folder.");
startSampleMode();

export interface Call { url: string; method: string; body: unknown; status: number }
/** Every request the AI, DataForSEO and crawler services answered. It's noted inside the services, so demo mode's fetch stays as it is. */
export const calls: Call[] = [];
for (const service of [...ai, ...dataforseo, ...crawler]) {
  const handle = service.handle.bind(service);
  service.handle = async (req) => {
    const text = await req.text(), call: Call = { url: req.url.toString(), method: req.method, body: /^\s*[[{]/.test(text) ? JSON.parse(text) : text || (await req.form()), status: 0 };
    calls.push(call);
    const res = await handle(req);
    call.status = res?.status ?? 0;
    // Streamed replies are left alone, so a test can still cancel one. Pictures have no sentences.
    if (res?.ok && /json/.test(res.headers.get("content-type") ?? "") && !/\/images?\b/.test(req.url.pathname)) {
      const where = `${req.url.hostname}${req.url.pathname}`;
      checking.push(res.clone().json().then((body) => { for (const m of [...numberMistakes(body), ...codeMistakes(body)]) mistakes.add(`${where}: ${m}`); }).catch(() => undefined));
    }
    return res;
  };
}

const UNITS = "clicks?|impressions?|views?|visits?|searches|pages?|errors?|warnings?|notices?|links?|backlinks?|domains?|words?|keywords?|prompts?|queries|questions?|results?|mentions?|citations?|sources?|points?|positions?|days?|hours?|minutes?|months?|%";
/**
 * Mistakes with numbers in anything a reply says, such as "605 to 547, clicks" or "$123.00,". A reply can be
 * JSON inside a string, so that's checked as well. A list like "clicks 547, impressions 1,200" is fine.
 */
export function numberMistakes(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(numberMistakes);
  if (value && typeof value === "object") return Object.values(value).flatMap(numberMistakes);
  if (typeof value !== "string" || !/\d/.test(value)) return [];
  if (/^\s*(?:```json\s*)?[[{]/.test(value)) { try { return numberMistakes(JSON.parse(value.replace(/^\s*```json\s*|\s*```\s*$/g, ""))); } catch { /* It isn't JSON. */ } }
  const wrong = [
    new RegExp(`(?<!\\b(?:19|20)\\d\\d)(?<=\\d), ?(?:${UNITS})(?![\\w-])(?! (?:\\d|from|up|down|[a-z]+ \\d))`, "i"), // "547, clicks"
    /\d,[.;:!?)]/, /\d,,/, /\d\.,/, /[$€£]\d[\d,.]*,$/, /^[\d,.]*\d,$/, // "547,." and "$123.00,"
  ];
  return wrong.flatMap((re) => { const m = re.exec(value); return m ? [`…${value.slice(Math.max(0, m.index - 40), m.index + 30).replace(/\s+/g, " ")}…`] : []; });
}
/** Sentences with one of a prompt's own codes for a page or an idea, such as "Your page P10 mentions…". A field that only holds a code is fine. */
export function codeMistakes(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(codeMistakes);
  if (value && typeof value === "object") return Object.values(value).flatMap(codeMistakes);
  if (typeof value !== "string") return [];
  if (/^\s*(?:```json\s*)?[[{]/.test(value)) { try { return codeMistakes(JSON.parse(value.replace(/^\s*```json\s*|\s*```\s*$/g, ""))); } catch { /* It isn't JSON. */ } }
  const m = /(?:^|[\s(“"])[PC]\d{1,3}(?=[\s.,;:!?)”"]|$)/.exec(value);
  return m && value.trim().includes(" ") ? [`…${value.slice(Math.max(0, m.index - 40), m.index + 30).replace(/\s+/g, " ")}…`] : [];
}
const mistakes = new Set<string>(), checking: Promise<void>[] = [];

/** What demo mode blocked or had no answer for, from its own log. One entry is expected: the check for a newer version of Next. */
export const missed = (): string[] => {
  try { return fs.readFileSync(path.join(scratch, "sample-blocked.log"), "utf8").split("\n").filter((l) => l && !/registry\.npmjs\.org/.test(l)); } catch { return []; }
};

/** Checks that ../../index.ts and ../../../setup.ts turn the made-up crawler on, with its service before the websites. */
export function crawlerOn(): void {
  const at = hosts.indexOf(crawler[0]), site = hosts.findIndex((s) => s.match(new URL(CRAWLER_URL).hostname, new URL(CRAWLER_URL)));
  if (at < 0 || at !== site) throw new Error("The crawler must be in hosts/index.ts, before web.");
  if (!new RegExp(`^CRAWL_SERVICE_URL=${CRAWLER_URL}$`, "m").test(fs.readFileSync(path.join(scratch, ".env.local"), "utf8"))) throw new Error("CRAWL_SERVICE_URL must be in KEYS in sample/setup.ts.");
}

/** The headers the app sends with its made-up key. */
export const KEY = { authorization: `Bearer ${SAMPLE_KEY}-test`, "content-type": "application/json" };
/** Sends a request the way the app does. */
export const post = (url: string, body: unknown, init: RequestInit = {}) => fetch(url, { method: "POST", headers: KEY, body: JSON.stringify(body), ...init });
export const OPENAI = "https://api.openai.com/v1", OPENROUTER = "https://openrouter.ai/api/v1", MODEL = SAMPLE_AI.model;

after(async () => {
  await Promise.all(checking);
  assert.deepEqual([...mistakes].slice(0, 12), [], "these replies have a mistake with a number");
});

export const frontend = path.resolve(import.meta.dirname ?? __dirname, "../../../..");
