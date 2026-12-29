/**
 * GET /api/ai/runs/<runId>/events?after=<seq> — a run's events as server-sent events.
 *
 * Replays every event after `after` (0 = from the start; a reconnecting EventSource's
 * Last-Event-ID is read when `after` is absent), then follows the run live, and ends after the
 * terminal `run` event. Frames are `id: <seq>\ndata: <RunEvent JSON>\n\n`; a `: ping` comment every
 * 15 s keeps idle connections and sleeping tabs attached. Any number of surfaces can follow one
 * run at once — the chat page, the Dock and the dashboard each just follow.
 *
 * A run that has left memory (finished more than a few minutes ago, or ended in an earlier app
 * session) is replayed from its stored copy, which keeps steps, progress, artifacts and confirms
 * but not the streamed text: that is in the saved conversation. 204 when the caller already has
 * everything up to the end (an EventSource stops reconnecting on 204); 404 for an unknown run.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { follow, openRun, RUN_ID_RE } from "@/lib/ai/agent/runs";
import { isTerminalRun, type RunEvent } from "@/lib/ai/agent/protocol";
import { SSE_HEADERS, SSE_PING, sseFrame } from "@/lib/ai/agent/sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PING_MS = 15_000;

const isEnd = (e: RunEvent) => e.type === "run" && isTerminalRun(e.status);

export async function GET(req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!RUN_ID_RE.test(runId)) return NextResponse.json({ error: "bad_id" }, { status: 400 });
  const raw = req.nextUrl.searchParams.get("after") ?? req.headers.get("last-event-id") ?? "0";
  const after = Math.max(0, Math.floor(Number(raw)) || 0);

  const source = await openRun(runId);
  if (!source) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const encoder = new TextEncoder();

  if (source.kind === "stored") {
    const replay = source.events.filter((e) => e.seq > after);
    if (!replay.length && isTerminalRun(source.status)) return new Response(null, { status: 204 });
    const body = replay.map((e) => sseFrame(e, e.seq)).join("");
    return new Response(encoder.encode(body), { headers: SSE_HEADERS });
  }

  const run = source.run;
  if (run.closed && !run.events.some((e) => e.seq > after)) return new Response(null, { status: 204 });
  let stop: () => void = () => undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        stop();
        if (ping) clearInterval(ping);
        req.signal.removeEventListener("abort", close);
        try {
          controller.close();
        } catch {
          /* already closed by the client */
        }
      };
      const send = (e: RunEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(sseFrame(e, e.seq)));
        } catch {
          close();
          return;
        }
        if (isEnd(e)) close();
      };

      // Replay and subscribe in one tick: nothing can be emitted in between.
      const sub = follow(run, after, send);
      stop = sub.stop;
      for (const e of sub.replay) send(e);
      if (closed) return;
      if (run.closed) {
        // Ended, and the caller already had the end: nothing more will come.
        close();
        return;
      }
      ping = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(SSE_PING));
        } catch {
          close();
        }
      }, PING_MS);
      ping.unref?.();
      req.signal.addEventListener("abort", close, { once: true });
    },
    cancel() {
      closed = true;
      stop();
      if (ping) clearInterval(ping);
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
