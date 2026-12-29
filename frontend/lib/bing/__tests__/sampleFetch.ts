// A fetch that answers from made-up services (sample/hosts) in this process, and refuses everything
// else, so tests of Bing (and Search Console) code never reach the network. It notes each address asked
// for, so a test can check what was sent.
import type { SampleRequest, SampleService } from "@/sample/types";

export interface Asked {
  url: URL;
  method: string;
  body: string;
  headers: Headers;
}

export function sampleFetch(services: SampleService[], asked: Asked[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const from = input instanceof Request ? input : null;
    const url = new URL(from ? from.url : String(input));
    const headers = new Headers(init?.headers ?? from?.headers);
    const method = (init?.method ?? from?.method ?? "GET").toUpperCase();
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw ? await new Response(raw as BodyInit).text() : from ? await from.clone().text() : "";
    asked.push({ url, method, body, headers });
    const req: SampleRequest = {
      url,
      method,
      headers,
      text: async () => body,
      bytes: async () => new TextEncoder().encode(body),
      json: async <T,>() => JSON.parse(body || "{}") as T,
      form: async () => null,
      signal: init?.signal ?? null,
    };
    const service = services.find((s) => s.match(url.hostname.toLowerCase(), url));
    const res = service ? await service.handle(req) : undefined;
    if (!res) throw new TypeError("fetch failed", { cause: new Error(`no made-up answer for ${url.hostname}${url.pathname}`) });
    return res;
  }) as typeof fetch;
}

/** The made-up key Settings would save in sample mode. */
export const SAMPLE_BING_KEY = "SAMPLE-not-a-real-key-bing";
