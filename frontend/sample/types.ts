/** A request the app tried to send to an outside service. */
export interface SampleRequest {
  url: URL;
  method: string;
  headers: Headers;
  /** The body as text ("" when there is none), or as the FormData the app sent. */
  text(): Promise<string>;
  /** The body exactly as sent, for files. Empty for FormData. */
  bytes(): Promise<Uint8Array>;
  json<T = Record<string, unknown>>(): Promise<T>;
  form(): Promise<FormData | null>;
  signal?: AbortSignal | null;
}

/** A made-up outside service. Each file in sample/hosts exports one or more, and sample/index.ts lists them. */
export interface SampleService {
  name: string;
  /** Whether this service answers for a host, such as "api.dataforseo.com". */
  match(host: string, url: URL): boolean;
  /** Return undefined for anything it doesn't know: the request then fails and is written to the blocked log. */
  handle(req: SampleRequest): Promise<Response | undefined> | Response | undefined;
}
