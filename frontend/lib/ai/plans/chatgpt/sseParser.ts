/**
 * Incremental server-sent-events parser (WHATWG event-stream rules) shared
 * `SseParser` (src/main/services/providers/sse.ts). Handles LF / CRLF / CR line endings split across
 * chunks, multi-line `data:` fields (joined with "\n"), comment lines, and a final event without a
 * trailing blank line (flushed by end()). Server-only.
 */

export interface SseEvent {
  event?: string;
  id?: string;
  data: string;
}

export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];
  private eventName: string | undefined;
  private lastId: string | undefined;
  private started = false;
  private readonly onEvent: (event: SseEvent) => void;
  private readonly onComment?: (comment: string) => void;

  constructor(onEvent: (event: SseEvent) => void, onComment?: (comment: string) => void) {
    this.onEvent = onEvent;
    this.onComment = onComment;
  }

  feed(chunk: string): void {
    if (!chunk) return;
    if (!this.started) {
      this.started = true;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    }
    this.buffer += chunk;
    this.drain(false);
  }

  end(): void {
    this.drain(true);
    if (this.buffer) {
      this.handleLine(this.buffer);
      this.buffer = "";
    }
    this.dispatch();
  }

  private drain(final: boolean): void {
    const buf = this.buffer;
    let lineStart = 0;
    let i = 0;
    while (i < buf.length) {
      const ch = buf.charCodeAt(i);
      if (ch === 10 || ch === 13) {
        // A trailing CR might be the first half of CRLF: wait for the next chunk.
        if (ch === 13 && i === buf.length - 1 && !final) break;
        this.handleLine(buf.slice(lineStart, i));
        i += ch === 13 && buf.charCodeAt(i + 1) === 10 ? 2 : 1;
        lineStart = i;
        continue;
      }
      i++;
    }
    this.buffer = buf.slice(lineStart);
  }

  private handleLine(line: string): void {
    if (line === "") {
      this.dispatch();
      return;
    }
    if (line.charCodeAt(0) === 58 /* : */) {
      this.onComment?.(line.slice(1).trim());
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.charCodeAt(0) === 32) value = value.slice(1);
    if (field === "data") this.dataLines.push(value);
    else if (field === "event") this.eventName = value;
    else if (field === "id" && !value.includes("\0")) this.lastId = value;
  }

  private dispatch(): void {
    if (this.dataLines.length === 0) {
      this.eventName = undefined;
      return;
    }
    const event: SseEvent = { data: this.dataLines.join("\n") };
    if (this.eventName) event.event = this.eventName;
    if (this.lastId !== undefined) event.id = this.lastId;
    this.dataLines = [];
    this.eventName = undefined;
    this.onEvent(event);
  }
}
