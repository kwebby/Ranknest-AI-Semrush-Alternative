/**
 * Markdown → embeddable chunks.
 *
 * Splits on headings first so every chunk carries a breadcrumb ("Page title › H1 ›
 * H2 › H3") that gets prepended before embedding — retrieval quality depends far
 * more on that context line than on chunk size. Blocks are then packed to ~450
 * tokens, hard-capped at 512, with the previous block repeated as overlap when it
 * is small enough (<=120 tokens) so a fact split across a boundary is still found.
 *
 * Token counts are the usual chars/4 estimate: this only decides chunk boundaries,
 * so a real tokenizer would cost more than it's worth.
 *
 * Server-only.
 */

import type { KbChunk } from "./types";

/** Soft target — start a new chunk once we cross it. */
const TARGET_TOKENS = 450;
/** Hard cap — never emit a chunk bigger than this. */
const MAX_TOKENS = 512;
/** A trailing block smaller than this is glued onto the previous chunk instead. */
const MIN_TAIL_TOKENS = 80;
/** A block this small is repeated at the head of the next chunk as overlap. */
const MAX_OVERLAP_TOKENS = 120;

const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

/** Break a single oversized block on sentence boundaries. */
function splitLongBlock(text: string): string[] {
  if (estimateTokens(text) <= MAX_TOKENS) return [text];
  const sentences = text.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const sentence of sentences) {
    const cost = estimateTokens(sentence);
    if (tokens && tokens + cost > TARGET_TOKENS) {
      out.push(current.join(" "));
      current = [];
      tokens = 0;
    }
    current.push(sentence);
    tokens += cost;
  }
  if (current.length) out.push(current.join(" "));
  return out;
}

export function chunkMarkdown(markdown: string, title: string): KbChunk[] {
  const lines = (markdown || "").replace(/\r/g, "").split("\n");
  const headings: Record<number, string> = {};
  const blocks: { headingPath: string; text: string }[] = [];
  let paragraph: string[] = [];

  const headingPath = (): string => {
    const parts: string[] = [];
    if (title) parts.push(title.trim());
    for (const level of [1, 2, 3]) if (headings[level]) parts.push(headings[level]);
    return parts.join(" › ");
  };

  const flushParagraph = (): void => {
    const text = paragraph.join(" ").replace(/\s+/g, " ").trim();
    if (text) blocks.push({ headingPath: headingPath(), text });
    paragraph = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      const level = heading[1].length;
      headings[level] = heading[2].replace(/[#*`]/g, "").trim();
      // a new H2 invalidates the H3/H4 below it
      for (let deeper = level + 1; deeper <= 6; deeper++) delete headings[deeper];
      continue;
    }
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    paragraph.push(trimmed.replace(/^[-*+]\s+/, "• "));
  }
  flushParagraph();

  const pieces: { headingPath: string; text: string }[] = [];
  for (const block of blocks) {
    for (const text of splitLongBlock(block.text)) {
      pieces.push({ headingPath: block.headingPath, text });
    }
  }

  const chunks: KbChunk[] = [];
  let buffer: string[] = [];
  let bufferHeadingPath = "";
  let bufferTokens = 0;
  let chunkIndex = 0;

  const emit = (): void => {
    const content = buffer.join("\n\n").trim();
    if (!content) return;
    chunks.push({
      headingPath: bufferHeadingPath,
      content,
      tokenCount: estimateTokens(content),
      chunkIndex: chunkIndex++,
    });
  };

  for (const piece of pieces) {
    const cost = estimateTokens(piece.text);
    if (bufferTokens && bufferTokens + cost > MAX_TOKENS) {
      emit();
      const last = buffer[buffer.length - 1] ?? "";
      buffer = estimateTokens(last) <= MAX_OVERLAP_TOKENS ? [last] : [];
      bufferTokens = buffer.reduce((sum, text) => sum + estimateTokens(text), 0);
    }
    if (!buffer.length) bufferHeadingPath = piece.headingPath;
    buffer.push(piece.text);
    bufferTokens += cost;
    if (bufferTokens >= TARGET_TOKENS) {
      emit();
      buffer = [];
      bufferTokens = 0;
    }
  }

  if (buffer.length) {
    const tail = buffer.join("\n\n").trim();
    // a scrap of trailing text embeds badly on its own — append it to the last chunk
    if (estimateTokens(tail) < MIN_TAIL_TOKENS && chunks.length) {
      const last = chunks[chunks.length - 1];
      last.content += "\n\n" + tail;
      last.tokenCount = estimateTokens(last.content);
    } else {
      emit();
    }
  }

  return chunks;
}
