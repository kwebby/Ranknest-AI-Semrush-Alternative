/**
 * POST /api/ai/chat — a thin wrapper over a server-side run, for callers that read one plain event stream.
 *
 * A chat turn runs on the server (lib/ai/agent: POST /api/ai/runs); the tool loop is
 * lib/ai/agent/loop.ts. X Master's chat (components/xmaster/ChatPage.tsx) uses this route, which
 * answers with:
 *
 *   meta → memory → reasoning / content … → tool_call_start → tool_result … → done | error
 *
 * Underneath it starts a run that is not saved and not listed — the caller keeps saving its own
 * thread (X Master: x_chats) — and maps the run's events to those names. Disconnecting stops the
 * run.
 *
 * Every spend asks the user first. A caller that shows confirm cards sends `interactive: true`
 * (X Master's chat): the stream then carries `confirm` / `confirmed` with the run's id, the run
 * waits for POST /api/ai/runs/<runId>/confirm (and `choice` / `chosen` for a tool that asks the
 * user to choose, answered on …/choice), and a `: ping` comment every 15 s keeps the stream
 * open while it waits. Any other caller cannot answer a card, so a spend is refused at once as
 * "could not ask".
 *
 * Server-only.
 */

import type { NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { abortRun, startLegacyRun } from "@/lib/ai/agent/runs";
import { limits } from "@/lib/ai/agent/loop";
import { SSE_HEADERS, SSE_PING } from "@/lib/ai/agent/sse";
import { legacyEventsFor, type LegacyStreamState } from "@/lib/ai/agent/legacy";
import { isTerminalRun, type RunEvent } from "@/lib/ai/agent/protocol";
import type { RunTap } from "@/lib/ai/agent/types";
import type { ChatRequestBody, ChatStreamEvent } from "@/lib/ai/chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  // A page on another site must not be able to start AI runs (which may spend the user's own
  // plan): lib/http/sameOrigin. Every in-app caller sends JSON from the same origin.
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: ChatRequestBody;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400 });
  }

  const messages = Array.isArray(body?.messages) ? body.messages : [];
  if (!messages.length) return new Response(JSON.stringify({ error: "empty" }), { status: 400 });

  const encoder = new TextEncoder();
  const state: LegacyStreamState = { metaSent: false, model: body.model || "", interactive: body.interactive === true };
  let runId: string | null = null;
  let ping: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        if (ping) clearInterval(ping);
        try {
          controller.close();
        } catch {
          /* the client went away first */
        }
      };
      const send = (events: ChatStreamEvent[]) => {
        for (const event of events) {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            close();
          }
        }
      };
      const onEvent = (event: RunEvent) => {
        send(legacyEventsFor({ event }, state));
        if (event.type === "run" && isTerminalRun(event.status)) close();
      };
      const onTap = (tap: RunTap) => send(legacyEventsFor({ tap }, state));
      // Known before the run's first event, so `meta` and every card can name it.
      const onStart = (id: string) => {
        runId = id;
        state.runId = id;
      };
      // A run can go quiet for minutes — a card waiting for the user, a long job — and the
      // stream must still be there when it speaks again (every 15 s, as the run events route).
      // An SSE comment isn't an event, so it changes nothing for the reader.
      ping = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(SSE_PING));
        } catch {
          close();
        }
      }, limits().keepAliveMs);
      ping.unref?.();
      // Disconnecting is Stop, as it was when the loop lived in this request.
      req.signal.addEventListener(
        "abort",
        () => {
          if (runId) abortRun(runId);
          close();
        },
        { once: true },
      );
      try {
        const run = await startLegacyRun(body, { onEvent, onTap, onStart });
        runId = run.id;
        if (req.signal.aborted) abortRun(run.id);
      } catch (err) {
        // The stream never errors out: a failure is an `error` event, then the end.
        send([{ type: "error", message: String((err as Error)?.message ?? err).slice(0, 200) }]);
        close();
      }
    },
    cancel() {
      if (ping) clearInterval(ping);
      if (runId) abortRun(runId);
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
