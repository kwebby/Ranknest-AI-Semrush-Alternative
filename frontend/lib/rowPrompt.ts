/**
 * The "Ask AI" question a row action puts in the chat — shared by the button that writes it
 * (components/actions/actionItems.ts) and the Brain's chat extractor that reads it back
 * (lib/brain/extract.ts).
 *
 * When the row is somebody else's content (a news story, an X post, a video, a search result,
 * an AI answer), the question quotes it between fences. The chat itself needs the words to
 * answer; the Brain must not keep them (it never stores other people's words). So the
 * extractor recognises the fenced block and swaps it for "[X post item https://…]" before it
 * takes the "Asked:" line or any topics from the user's message.
 *
 * Pure; safe on client and server.
 */

export const QUOTE_FENCE = '"""';

/** Longest question the mini chat composer takes (it caps at 4000), with room to spare. */
export const ROW_PROMPT_MAX = 3600;

const HEAD_THIRD_PARTY = (source: string) => `About this ${source} item (someone else's content):`;
const HEAD_OWN = (source: string) => `About this ${source} result from RanknestAI:`;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…` : s);

/** Build the question. `body` is the row as plain text; it is clipped so the question always fits. */
export function buildRowPrompt(opts: { source: string; body: string; thirdParty?: boolean; question?: string }): string {
  const source = opts.source.trim() || "RanknestAI";
  const question =
    opts.question?.trim() ||
    (opts.thirdParty
      ? "What stands out here, and how could I use it for my site?"
      : "What does this tell me, and what should I do next?");
  const head = opts.thirdParty ? HEAD_THIRD_PARTY(source) : HEAD_OWN(source);
  const frame = opts.thirdParty ? head.length + question.length + 2 * QUOTE_FENCE.length + 8 : head.length + question.length + 4;
  const body = clip(opts.body.trim(), Math.max(200, ROW_PROMPT_MAX - frame));
  return opts.thirdParty
    ? [head, QUOTE_FENCE, body, QUOTE_FENCE, "", question].join("\n")
    : [head, "", body, "", question].join("\n");
}

const QUOTED = /About this (.{1,80}?) item \(someone else's content\):\s*\n"""\n([\s\S]*?)\n"""/g;

/**
 * A message with any quoted row replaced by "[<source> item <first link>]", and whether it had
 * one. The user's own words around it (their question, edits) are kept.
 */
export function stripQuotedRows(text: string): { text: string; quoted: boolean } {
  let quoted = false;
  const out = text.replace(QUOTED, (_m, source: string, body: string) => {
    quoted = true;
    const url = /https?:\/\/[^\s"'<>)\]]+/.exec(body)?.[0];
    return `[${source} item${url ? ` ${url}` : ""}]`;
  });
  return { text: out, quoted };
}
