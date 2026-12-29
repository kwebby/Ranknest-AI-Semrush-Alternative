/**
 * Server-sent events in both directions: reading a model's OpenAI-style stream (what
 * lib/ai/provider.ts streamChat returns, for API keys and plans alike), and writing the frames the
 * run routes send to the browser.
 *
 * Moved out of app/api/ai/chat/route.ts unchanged when the tool loop became a server-side run.
 *
 * Server-only (no runtime imports, but nothing on the client reads a model stream).
 */

export interface StreamChunk {
  choices?: {
    finish_reason?: string;
    delta?: {
      content?: string;
      reasoning?: string;
      /** Some OpenAI-compatible providers spell it this way instead. */
      reasoning_content?: string;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  usage?: { cost?: number; total_tokens?: number };
  /** A plan's stream ends this way when it fails after the first byte (lib/ai/plans/types.ts). */
  error?: { code?: string; message?: string };
}

/**
 * Parse an OpenAI-style `text/event-stream` into JSON chunks. Buffers across reads
 * because a single TCP read routinely splits a `data:` line in half.
 */
export async function* readSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<StreamChunk> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("data:")) continue;

        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") {
          if (payload === "[DONE]") return;
          continue;
        }
        try {
          yield JSON.parse(payload) as StreamChunk;
        } catch {
          // partial or non-JSON keepalive — skip it
        }
      }
    }
  } finally {
    // A loop that stops early (a plan's error chunk, Stop) must not leave the model's HTTP body
    // open: cancelling the reader is what closes the connection.
    reader.cancel().catch(() => undefined);
  }
}

/** Response headers for every event stream the app sends. */
export const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  // Stops nginx/proxies buffering the stream into one big chunk.
  "X-Accel-Buffering": "no",
};

/** One SSE frame: `id:` when the event has a seq (what a reconnect resumes after), then `data:`. */
export function sseFrame(data: unknown, id?: number): string {
  return `${id != null ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n\n`;
}

/** The keepalive comment the run stream sends every 15 s, so idle proxies and sleeping tabs hold on. */
export const SSE_PING = ": ping\n\n";
