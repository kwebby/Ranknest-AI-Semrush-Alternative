/**
 * The browser side of AI chat runs (lib/ai/agent/protocol.ts): start,
 * follow, stop and answer a run (its spend questions and its choice cards), and read a saved
 * conversation. No React here — the
 * ChatRunProvider drives it, and the tests drive it with a stub `fetch`.
 *
 * Following a run is a plain fetch of the SSE endpoint rather than an EventSource: a reconnect has
 * to ask for `?after=<the last seq it has>` (EventSource would replay from the URL it was opened
 * with and only offer Last-Event-ID, which the route does not promise to read), and a 404 must
 * stop it instead of retrying forever. A stream that ends before the terminal `run` event — the
 * server restarted, the connection dropped, the window slept — reconnects with backoff and picks
 * up after the last seq it applied, so nothing is shown twice and nothing is skipped.
 *
 * Every write sends `Content-Type: application/json`, which is what refuseCrossSite lets through.
 */

import {
  isTerminalRun,
  type ChoiceBody,
  type ConfirmBody,
  type RunEvent,
  type RunSummary,
  type StartRunBody,
  type StartRunResponse,
} from "@/lib/ai/agent/protocol";

type Fetch = typeof fetch;

/**
 * Options the chat sent before runs existed and still means: the user's own system prompt, the
 * knowledge base, reasoning, and the property's label. Additive on top of StartRunBody; a server
 * that does not read them falls back to its defaults.
 */
export interface LegacyRunOptions {
  systemPrompt?: string;
  useKb?: boolean;
  reasoning?: boolean;
  propertyLabel?: string | null;
}

export type StartRunRequest = StartRunBody & LegacyRunOptions;

/** A failed call, with words a user can read (`message`) and the server's code for logic. */
export class RunApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    /** The rest of the server's error body (409 run_active names the run already working). */
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RunApiError";
  }
}

const JSON_HEADERS = { "Content-Type": "application/json" } as const;

const unreachable = () =>
  new RunApiError("RanknestAI's local server didn't answer. Check that the app is still running, then try again.", "network", 0);

/** The server's error body ({error, message}) as a RunApiError, worded for the user. */
async function failure(res: Response, fallback: string): Promise<RunApiError> {
  let code = `http_${res.status}`;
  let message = "";
  let data: Record<string, unknown> = {};
  try {
    const json = (await res.json()) as { error?: string; message?: string };
    if (json && typeof json === "object") data = json as Record<string, unknown>;
    if (json.error) code = json.error;
    if (json.message) message = json.message;
  } catch {
    /* not JSON — the status says enough */
  }
  if (code === "cross_site") message = "The request was refused because it didn't come from the app.";
  else if (res.status === 409 && !message) message = "AI chat is already working on this conversation.";
  else if (!message || !/\s/.test(message)) message = fallback;
  return new RunApiError(message, code, res.status, data);
}

export async function startRun(body: StartRunRequest, f: Fetch = fetch): Promise<StartRunResponse> {
  let res: Response;
  try {
    res = await f("/api/ai/runs", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
  } catch {
    throw unreachable();
  }
  if (!res.ok) throw await failure(res, "AI chat couldn't start working on that.");
  const json = (await res.json()) as Partial<StartRunResponse>;
  if (!json.runId || !json.conversationId) throw new RunApiError("AI chat couldn't start working on that.", "bad_response", res.status);
  return { runId: json.runId, conversationId: json.conversationId };
}

/** Stop: aborts the model call and any tool in flight. The terminal `cancelled` event follows on the stream. */
export async function cancelRun(runId: string, f: Fetch = fetch): Promise<void> {
  let res: Response;
  try {
    res = await f(`/api/ai/runs/${encodeURIComponent(runId)}`, { method: "DELETE", headers: JSON_HEADERS, body: "{}" });
  } catch {
    throw unreachable();
  }
  // Already finished (or forgotten after a restart): nothing is left to stop.
  if (res.status === 404 || res.status === 409) return;
  if (!res.ok) throw await failure(res, "AI chat couldn't be stopped.");
}

export async function answerConfirm(runId: string, body: ConfirmBody, f: Fetch = fetch): Promise<void> {
  let res: Response;
  try {
    res = await f(`/api/ai/runs/${encodeURIComponent(runId)}/confirm`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
  } catch {
    throw unreachable();
  }
  if (!res.ok) throw await failure(res, "Your answer didn't reach AI chat.");
}

/**
 * The user's answer to a choice card: `{choiceId, values}`, or `{choiceId, values: {}, cancel:
 * true}` to close it without choosing. 400 (a value the card did not offer), 404 and 409 (already
 * answered, timed out, the run ended) come back as RunApiError with the server's words.
 */
export async function answerChoice(runId: string, body: ChoiceBody, f: Fetch = fetch): Promise<void> {
  let res: Response;
  try {
    res = await f(`/api/ai/runs/${encodeURIComponent(runId)}/choice`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(body.cancel ? { choiceId: body.choiceId, values: {}, cancel: true } : { choiceId: body.choiceId, values: body.values }),
    });
  } catch {
    throw unreachable();
  }
  if (!res.ok) throw await failure(res, "Your choice didn't reach AI chat.");
}

/** Runs still going (optionally for one conversation). An unreachable server reads as none. */
export async function activeRuns(conversationId?: string | null, f: Fetch = fetch): Promise<RunSummary[]> {
  try {
    const qs = new URLSearchParams({ active: "1" });
    if (conversationId) qs.set("conversationId", conversationId);
    const res = await f(`/api/ai/runs?${qs}`, { cache: "no-store" });
    if (!res.ok) return [];
    const json = (await res.json()) as RunSummary[] | { runs?: RunSummary[] };
    const list = Array.isArray(json) ? json : (json.runs ?? []);
    return list.filter((r) => r && typeof r.runId === "string" && !isTerminalRun(r.status));
  } catch {
    return [];
  }
}

/* ───────────────────────────── the event stream ───────────────────────────── */

/**
 * Splits an SSE byte stream into the `data:` payloads of complete events. Comments (`: ping`)
 * and fields other than data are skipped; a payload split across chunks waits for its blank line.
 */
export function createSseParser() {
  let buffer = "";
  return {
    push(chunk: string): string[] {
      buffer += chunk.replace(/\r\n?/g, "\n");
      const out: string[] = [];
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5))
          .join("\n");
        if (data.trim()) out.push(data);
      }
      return out;
    },
  };
}

/** One payload as a RunEvent, or null when it is not one (a partial or foreign frame). */
export function parseRunEvent(payload: string): RunEvent | null {
  try {
    const ev = JSON.parse(payload) as Partial<RunEvent>;
    return ev && typeof ev.type === "string" && typeof ev.seq === "number" && Number.isFinite(ev.seq)
      ? (ev as RunEvent)
      : null;
  } catch {
    return null;
  }
}

export type FollowOutcome =
  /** The terminal `run` event arrived. */
  | { kind: "ended"; lastSeq: number }
  /** The server does not know this run (404) — read the saved conversation instead. */
  | { kind: "gone"; lastSeq: number }
  | { kind: "aborted"; lastSeq: number };

const RETRY_MS = [500, 1000, 2000, 4000, 5000];
/**
 * Reconnects in a row that brought no event before the run counts as gone (about five minutes
 * at the longest wait). The saved conversation then says how it ended.
 */
const MAX_SILENT_RECONNECTS = 60;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Follow a run from `after` to its end, calling `onEvent` once per seq, in order. Reconnects on
 * any drop until the run ends, the server says it is gone, or `signal` aborts.
 * `onConnection` reports whether a stream is open, for a quiet "reconnecting" hint.
 */
export async function followRun(
  runId: string,
  opts: {
    after?: number;
    signal: AbortSignal;
    onEvent: (ev: RunEvent) => void;
    onConnection?: (open: boolean) => void;
    fetch?: Fetch;
    retryMs?: readonly number[];
    maxReconnects?: number;
  },
): Promise<FollowOutcome> {
  const f = opts.fetch ?? fetch;
  const retry = opts.retryMs ?? RETRY_MS;
  let last = Math.max(0, opts.after ?? 0);
  let failures = 0;
  const decoder = new TextDecoder();

  while (!opts.signal.aborted) {
    let ended = false;
    try {
      const res = await f(`/api/ai/runs/${encodeURIComponent(runId)}/events?after=${last}`, {
        signal: opts.signal,
        cache: "no-store",
        headers: { Accept: "text/event-stream" },
      });
      if (res.status === 404) return { kind: "gone", lastSeq: last };
      // 204: the server says this follower already has the run's last event — it is over, not a
      // dropped connection to retry.
      if (res.status === 204) return { kind: "ended", lastSeq: last };
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      opts.onConnection?.(true);
      const reader = res.body.getReader();
      const parser = createSseParser();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const payload of parser.push(decoder.decode(value, { stream: true }))) {
          const ev = parseRunEvent(payload);
          // Replays overlap what we have when a reconnect races a late frame: seq decides.
          if (!ev || ev.seq <= last) continue;
          last = ev.seq;
          failures = 0;
          opts.onEvent(ev);
          if (ev.type === "run" && isTerminalRun(ev.status)) ended = true;
        }
        if (ended) {
          void reader.cancel().catch(() => undefined);
          break;
        }
      }
    } catch {
      if (opts.signal.aborted) break;
    }
    opts.onConnection?.(false);
    if (ended) return { kind: "ended", lastSeq: last };
    if (opts.signal.aborted) break;
    if (failures >= (opts.maxReconnects ?? MAX_SILENT_RECONNECTS)) return { kind: "gone", lastSeq: last };
    await sleep(retry[Math.min(failures, retry.length - 1)], opts.signal);
    failures++;
  }
  return { kind: "aborted", lastSeq: last };
}

/* ───────────────────────────── saved conversations ───────────────────────────── */

/** A conversation by its stable id as the server saved it; null when it never was (404). */
export async function fetchConversation<T extends { id: string; messages: unknown[] }>(
  id: string,
  f: Fetch = fetch,
): Promise<T | null> {
  const res = await f(`/api/ai/chat/conversation?id=${encodeURIComponent(id)}`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { conversation?: T };
  return json.conversation?.id && Array.isArray(json.conversation.messages) ? json.conversation : null;
}
