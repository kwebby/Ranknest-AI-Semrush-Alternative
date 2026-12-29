/**
 * The Flow writer's text/plain stream (POST /api/flow/write → components/flow/FlowEditor): raw
 * markdown that the editor appends as it lands. When an AI plan fails after the first byte (its
 * usage limit, a lost connection), the route ends the body with one last segment that says why.
 * That segment starts with two NUL characters, which model text never carries, so the editor can
 * split it off and show it instead of writing it into the document.
 *
 * Pure and client-safe: the route and the editor both import it.
 */

/** The start of the closing error segment. */
export const WRITE_ERROR_MARK = "\u0000\u0000error:";

/** The segment a route appends when the plan stopped with `message`. */
export function writeErrorSegment(message: string): string {
  return WRITE_ERROR_MARK + message.replace(/\u0000/g, "").trim();
}

/** Where the error segment starts in `text` (-1 when there is none yet). */
function writeErrorStart(text: string): number {
  return text.indexOf("\u0000");
}

/** The words of an error segment (everything from its first NUL on), or a plain fallback. */
function writeErrorMessage(segment: string): string {
  const words = segment.startsWith(WRITE_ERROR_MARK)
    ? segment.slice(WRITE_ERROR_MARK.length)
    : segment.replace(/\u0000/g, "");
  return words.trim() || "The AI stopped before finishing. Try again.";
}

/** A failure the Flow writer shows to the user as is (a plan's own words, or the route's). */
export class FlowWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlowWriteError";
  }
}

/**
 * Reads the route's answer the way the editor needs it: `onChunk` gets the markdown as it lands.
 * Throws FlowWriteError with the route's own words when it refused (an AI plan that is signed out
 * or at its limit, no model configured) or when a plan stopped part-way (the closing segment, which
 * never reaches `onChunk`). A refusal without words (400: nothing to work on) returns quietly.
 */
export async function readWriteStream(res: Response, onChunk: (chunk: string) => void): Promise<void> {
  if (!res.ok) {
    const words = (await res.text().catch(() => "")).trim();
    if (words) throw new FlowWriteError(words === "AI error" ? "The AI request failed. Try again." : words);
    return;
  }
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let errorTail: string | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    if (errorTail !== null) {
      errorTail += chunk;
      continue;
    }
    const at = writeErrorStart(chunk);
    if (at >= 0) {
      if (at > 0) onChunk(chunk.slice(0, at));
      errorTail = chunk.slice(at);
      continue;
    }
    if (chunk) onChunk(chunk);
  }
  if (errorTail !== null) throw new FlowWriteError(writeErrorMessage(errorTail));
}
