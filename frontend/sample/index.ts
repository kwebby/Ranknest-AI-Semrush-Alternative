/**
 * Demo mode: the whole app working end to end with no accounts, keys, internet or costs. See README.md.
 *
 * It's on only when RANKNEST_SAMPLE is 1 (instrumentation.ts), and nothing in this folder is loaded otherwise. Each
 * request to an outside service goes to a made-up one in sample/hosts, and guard.ts stops anything else from leaving. A
 * request nobody answers fails as if that service were down, and is written to sample-blocked.log in the data folder.
 */
import { isThisComputer, logBlocked, refuse, startGuard } from "./guard";
import { keepFetch } from "./keepFetch";
import { openDemoFolder } from "./folder";
import { setUpSample } from "./setup";
import type { SampleRequest, SampleService } from "./types";
import { services } from "./hosts";

function toSampleRequest(input: RequestInfo | URL, init: RequestInit | undefined, url: URL): SampleRequest {
  const from = input instanceof Request ? input : null;
  const body = init?.body ?? null;
  const headers = new Headers(init?.headers ?? from?.headers);
  let cached: Promise<string> | null = null;
  const text = () => (cached ??= (async () => {
    if (body === null || body === undefined) return from ? from.clone().text() : "";
    if (typeof body === "string") return body;
    if (body instanceof FormData) return "";
    return new Response(body as BodyInit).text();
  })());
  const bytes = async (): Promise<Uint8Array> => {
    if (body === null || body === undefined) return from ? new Uint8Array(await from.clone().arrayBuffer()) : new Uint8Array();
    if (body instanceof FormData) return new Uint8Array();
    return typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
  };
  return {
    url, headers, text, bytes,
    method: (init?.method ?? from?.method ?? "GET").toUpperCase(),
    json: async <T,>() => JSON.parse((await text()) || "{}") as T,
    form: async () => (body instanceof FormData ? body : null),
    signal: init?.signal ?? from?.signal,
  };
}

/** Answers one outside request, or undefined when no service knows it. */
export async function answerSample(req: SampleRequest): Promise<Response | undefined> {
  const host = req.url.hostname.toLowerCase();
  const service: SampleService | undefined = services.find((s) => s.match(host, req.url));
  return service ? await service.handle(req) : undefined;
}

/** Turns demo mode on for this process. Throws, with nothing changed, when it may not use the data folder (folder.ts). */
export function startSampleMode() {
  const g = globalThis as { __rnSampleFetch?: boolean };
  if (g.__rnSampleFetch) return;
  const folder = openDemoFolder(); // before anything is written, so a folder that isn't the demo's stays as it is
  startGuard(folder);
  g.__rnSampleFetch = true;

  const realFetch = globalThis.fetch;
  const sampleFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = input instanceof Request ? input.url : String(input);
    let url: URL;
    try { url = new URL(raw); } catch { return realFetch(input, init); }
    if (url.protocol !== "http:" && url.protocol !== "https:") return realFetch(input, init); // data: and blob:
    if (isThisComputer(url.hostname)) {
      const why = refuse(url.hostname, Number(url.port || (url.protocol === "https:" ? 443 : 80)));
      if (!why) return realFetch(input, init);
      logBlocked(why);
      throw new TypeError("fetch failed", { cause: new Error(`Demo mode blocked this: ${why}`) });
    }
    const req = toSampleRequest(input, init, url);
    req.signal?.throwIfAborted();
    const res = await answerSample(req);
    if (res) return res;
    logBlocked(`no answer for: ${req.method} ${url.hostname}${url.pathname}`);
    throw new TypeError("fetch failed", { cause: new Error(`Demo mode has no answer for ${url.hostname}`) });
  };
  keepFetch(sampleFetch as typeof fetch);

  setUpSample(folder);
  console.log("[demo mode] on: this server is offline and uses made-up services only");
}
