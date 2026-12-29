// Shared set-up for the SERP tests (imported, not run on its own): a scratch data folder and config
// file so nothing reads the user's keys, made-up samples in DataForSEO's shape as fixtures, and a fetch stub
// that answers DataForSEO (and refuses everything else) while recording what was sent.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";

export const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-serp-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "CRAWL_SERVICE_URL"]) {
  delete process.env[key];
}
after(() => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));

/** A made-up sample (./fixtures/<name>.sample.json) — the response, without the note that marks it. */
export function madeUp<T = Record<string, unknown>>(name: string): T {
  const file = JSON.parse(readFileSync(path.join(here, "fixtures", `${name}.sample.json`), "utf8")) as { _fixture: string; response: T };
  if (!/^Made-up sample/.test(file._fixture)) throw new Error(`${name} is not marked as a made-up sample`);
  return structuredClone(file.response);
}

export function withLogin(): void {
  process.env.DATAFORSEO_USERNAME = "test-user";
  process.env.DATAFORSEO_PASSWORD = "test-pass";
}
export function withoutLogin(): void {
  delete process.env.DATAFORSEO_USERNAME;
  delete process.env.DATAFORSEO_PASSWORD;
}

export interface Sent {
  url: string;
  method: string;
  body: unknown;
}

/** DataForSEO answered by `answer` (path after /v3, parsed body); anything else refused. */
export function stubDfs(answer: (path: string, body: unknown) => unknown | Response) {
  const real = globalThis.fetch;
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.dataforseo.com/v3/")) throw new TypeError(`only DataForSEO is stubbed here: ${url}`);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ url, method: init?.method ?? "GET", body });
    const out = await answer(url.slice("https://api.dataforseo.com/v3".length), body);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { sent, restore: () => (globalThis.fetch = real) };
}

/** A DataForSEO envelope with one task. */
export const envelope = (task: Record<string, unknown>) => ({ status_code: 20000, status_message: "Ok.", tasks: [{ status_code: 20000, status_message: "Ok.", ...task }] });
