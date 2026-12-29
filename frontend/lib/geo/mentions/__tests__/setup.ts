// Shared set-up for the Mentions tests (imported, not run on its own): AI Visibility's scratch folder with
// a REAL PGlite and the network off, made-up samples of these endpoints, and a fetch stub that records
// every call the way DataForSEO would receive it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export { connectSites, db, scratch } from "../../visibility/__tests__/setup";

const here = path.dirname(fileURLToPath(import.meta.url));

export function sample<T = Record<string, unknown>>(name: string): T {
  const parsed = JSON.parse(readFileSync(path.join(here, "fixtures", `${name}.sample.json`), "utf8")) as { _fixture: string; response: T };
  if (!/^Made-up sample/.test(parsed._fixture)) throw new Error(`${name} is not marked as a made-up sample`);
  return structuredClone(parsed.response);
}

export interface SentCall {
  path: string;
  body: Record<string, unknown>;
}

export const ok = (result: unknown, cost: number) => ({ status_code: 20000, status_message: "Ok.", cost, tasks: [{ status_code: 20000, status_message: "Ok.", cost, result: [result] }] });

/** Turn DataForSEO on with a handler per call; every paid call is recorded in `sent`. Off again with the returned function. */
export function fakeDfs(answer: (path: string, body: Record<string, unknown>) => unknown, opts: { balance?: number } = {}) {
  const sent: SentCall[] = [];
  const realFetch = globalThis.fetch;
  process.env.DATAFORSEO_USERNAME = "t";
  process.env.DATAFORSEO_PASSWORD = "t";
  globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
    const u = String(url).replace("https://api.dataforseo.com/v3", "");
    if (u === "/appendix/user_data") return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance: opts.balance ?? 100 } }] }] }), { status: 200 });
    const body = (JSON.parse(String(init?.body ?? "[{}]")) as Record<string, unknown>[])[0];
    sent.push({ path: u, body });
    return new Response(JSON.stringify(answer(u, body)), { status: 200 });
  }) as typeof fetch;
  const off = () => {
    globalThis.fetch = realFetch;
    delete process.env.DATAFORSEO_USERNAME;
    delete process.env.DATAFORSEO_PASSWORD;
  };
  return { sent, off };
}
