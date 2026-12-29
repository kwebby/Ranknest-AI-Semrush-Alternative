/**
 * The Bing Webmaster Tools API client (JSON over HTTPS):
 *
 *   GET  https://ssl.bing.com/webmaster/api.svc/json/{Method}?apikey=…&siteUrl=…
 *   POST the same address with a JSON body; the key stays in the query string
 *
 * Success is `{"d": …}`: unwrapped here, with every `__type` removed. A fault is
 * `{"ErrorCode":3,"Message":"InvalidApiKey"}`, sent with HTTP 400, and sometimes with HTTP 200
 * (SubmitUrlBatch); both become a BingError. Throttling (ThrottleUser, ThrottleHost) stops every call
 * for an hour, as the research advises, and calls go one at a time about a second apart.
 *
 * The key is never logged, never put in an error and never returned: errors carry Bing's code and
 * this file's own words only.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import type { BingProblemKind } from "./types";

export const BING_KEY_ENV = "BING_WEBMASTER_API_KEY";
export const BING_API_BASE = "https://ssl.bing.com/webmaster/api.svc/json/";

/** ApiFault.ErrorCode values. */
export const BING_FAULT: Record<number, string> = {
  0: "None",
  1: "InternalError",
  2: "UnknownError",
  3: "InvalidApiKey",
  4: "ThrottleUser",
  5: "ThrottleHost",
  6: "UserBlocked",
  7: "InvalidUrl",
  8: "InvalidParameter",
  9: "TooManySites",
  10: "UserNotFound",
  11: "NotFound",
  12: "AlreadyExists",
  13: "NotAllowed",
  14: "NotAuthorized",
  15: "UnexpectedState",
  16: "Deprecated",
};

export type BingErrorKind = BingProblemKind | "not_connected";

/** What each kind of failure tells the user. Never Bing's raw text, never the key. */
export const BING_MESSAGES: Record<BingErrorKind, string> = {
  not_connected: "Bing isn't connected. Add your Bing Webmaster Tools API key in Settings → API keys.",
  bad_key: "Bing didn't accept the API key. Check it in Settings → API keys, or generate a new one in Bing Webmaster Tools (Settings → API Access).",
  no_permission: "Bing says this key can't read that site. Check that the site is verified in Bing Webmaster Tools under the same account as the key.",
  throttled: "Bing is limiting requests from this key. Try again in an hour.",
  failed: "Bing couldn't be reached, or didn't answer as expected. Try again later.",
};

export class BingError extends Error {
  readonly kind: BingErrorKind;
  /** Bing's ErrorCode, when it sent one. */
  readonly code: number | null;
  /** The HTTP status, when there was an answer. */
  readonly status: number | null;
  constructor(kind: BingErrorKind, opts: { code?: number | null; status?: number | null; message?: string } = {}) {
    super(opts.message ?? BING_MESSAGES[kind]);
    this.name = "BingError";
    this.kind = kind;
    this.code = opts.code ?? null;
    this.status = opts.status ?? null;
  }
}

/** The saved key (the environment wins, then Settings' .env.local), or null. */
export async function bingKey(): Promise<string | null> {
  const key = (await envValue(BING_KEY_ENV))?.trim();
  return key ? key : null;
}

/* ── pacing and the throttle back-off ────────────────────────────────────── */

/** Shared by every route module (each can have its own copy of this file). */
interface Pace {
  gapMs: number;
  lastStart: number;
  queue: Promise<unknown>;
  throttledUntil: number;
}
const PACE_KEY = "__rnBingPace";
const pace = (): Pace => ((globalThis as Record<string, unknown>)[PACE_KEY] ??= { gapMs: 1000, lastStart: 0, queue: Promise.resolve(), throttledUntil: 0 }) as Pace;

/** How long Bing is left alone after it says it's throttling. */
export const THROTTLE_BACKOFF_MS = 60 * 60 * 1000;

/** Tests only: the gap between calls (1 s normally), and forgetting a throttle. */
export function setBingPaceForTests(gapMs: number, resetThrottle = true): void {
  pace().gapMs = gapMs;
  if (resetThrottle) pace().throttledUntil = 0;
}

/** Until when calls are held back after a throttle fault (0 when they aren't). */
export const bingThrottledUntil = (): number => pace().throttledUntil;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `work` after every earlier call has finished and at least `gapMs` after the last one started. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const p = pace();
  const run = p.queue.then(async () => {
    const wait = p.lastStart + p.gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    p.lastStart = Date.now();
    return work();
  });
  p.queue = run.catch(() => undefined);
  return run;
}

/* ── answers ─────────────────────────────────────────────────────────────── */

/** Removes `__type` from every object, deeply. */
export function stripTypes<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripTypes) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (k !== "__type") out[k] = stripTypes(v);
    return out as T;
  }
  return value;
}

/** A fault body (`{ErrorCode, Message}`, no `d`), whatever the HTTP status. */
function faultOf(json: unknown): { code: number; message: string } | null {
  if (!json || typeof json !== "object" || Array.isArray(json) || "d" in json) return null;
  const { ErrorCode, Message } = json as { ErrorCode?: unknown; Message?: unknown };
  const code = typeof ErrorCode === "number" ? ErrorCode : typeof ErrorCode === "string" && /^\d+$/.test(ErrorCode) ? Number(ErrorCode) : null;
  if (code === null && typeof Message !== "string") return null;
  return { code: code ?? 2, message: typeof Message === "string" ? Message : "" };
}

/** Bing's fault code → what kind of failure it is. */
export function faultKind(code: number, message = ""): BingProblemKind {
  if (code === 4 || code === 5 || /throttle/i.test(message)) return "throttled";
  if (code === 3 || code === 6 || code === 10) return "bad_key";
  if (code === 13 || code === 14) return "no_permission";
  return "failed";
}

function httpKind(status: number): BingProblemKind {
  if (status === 401) return "bad_key";
  if (status === 403) return "no_permission";
  if (status === 429) return "throttled";
  return "failed";
}

export interface BingCall {
  key: string;
  params?: Record<string, string | number | undefined>;
  /** A POST's JSON body. Without one the call is a GET. */
  body?: unknown;
  signal?: AbortSignal;
}

/**
 * One API call, in turn with every other. Answers `d` without its `__type`s; throws a BingError for a
 * fault, an HTTP error, no answer, or an answer that isn't Bing's.
 */
export async function bingCall<T>(method: string, call: BingCall): Promise<T> {
  if (!/^[A-Za-z]+$/.test(method)) throw new BingError("failed", { message: "Unknown Bing method." });
  if (Date.now() < pace().throttledUntil) throw new BingError("throttled");
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(call.params ?? {})) if (value !== undefined) query.set(name, String(value));
  query.set("apikey", call.key);
  const url = `${BING_API_BASE}${method}?${query}`;
  const post = call.body !== undefined;

  return inTurn(async () => {
    if (Date.now() < pace().throttledUntil) throw new BingError("throttled");
    let res: Response;
    try {
      res = await fetch(url, {
        method: post ? "POST" : "GET",
        headers: post ? { "Content-Type": "application/json; charset=utf-8", Accept: "application/json" } : { Accept: "application/json" },
        body: post ? JSON.stringify(call.body) : undefined,
        signal: call.signal ?? AbortSignal.timeout(30_000),
        cache: "no-store",
      });
    } catch {
      // Never the error's own text: it could name the address, and the address holds the key.
      console.error(`[bing] ${method}: Bing couldn't be reached`);
      throw new BingError("failed", { message: "Bing couldn't be reached. Check the internet connection and try again." });
    }
    const text = await res.text().catch(() => "");
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const fault = faultOf(json);
    if (fault) {
      console.error(`[bing] ${method}: HTTP ${res.status}, ErrorCode ${fault.code} ${BING_FAULT[fault.code] ?? ""}`.trim());
      // A used-up submission quota isn't a missing permission, whatever code it comes with.
      if (/quota/i.test(fault.message)) throw new BingError("failed", { code: fault.code, status: res.status, message: "Bing says this site has no URL submissions left today." });
      if (fault.code === 7) throw new BingError("failed", { code: 7, status: res.status, message: "Bing says one of the URLs isn't valid for this site." });
      const kind = faultKind(fault.code, fault.message);
      if (kind === "throttled") pace().throttledUntil = Date.now() + THROTTLE_BACKOFF_MS;
      throw new BingError(kind, { code: fault.code, status: res.status });
    }
    if (!res.ok) {
      const kind = httpKind(res.status);
      if (kind === "throttled") pace().throttledUntil = Date.now() + THROTTLE_BACKOFF_MS;
      console.error(`[bing] ${method}: HTTP ${res.status}`);
      throw new BingError(kind, { status: res.status });
    }
    if (!json || typeof json !== "object" || !("d" in json)) {
      console.error(`[bing] ${method}: an answer without "d"`);
      throw new BingError("failed", { status: res.status, message: "Bing answered in a way RanknestAI doesn't recognise. Try again later." });
    }
    return stripTypes((json as { d: T }).d);
  });
}
