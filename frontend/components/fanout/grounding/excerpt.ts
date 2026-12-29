import { runText } from "@/lib/geo/grounding/sentences";

/**
 * "From the answer", as plain text that ends (and starts) cleanly.
 *
 * Only about 240 UTF-16 units of an answer are kept, cut wherever that falls, with "…" where it was cut.
 * That can be inside a Markdown link, a word, an emoji or a Hindi letter. It's put right here, when it's
 * shown, because the ones already saved stay as they were cut. The result is only ever shown as text.
 */

/** Only text this long can have been cut at its end. A shorter one with "…" there was written that way. */
const CUT_END_FROM = 230;
/** A cut start comes at least 80 characters before the brand. */
const CUT_START_FROM = 80;
/** A cut drops a part of a word up to this long. A longer one is probably a language without spaces. */
const WORD_MAX = 24;

/** Half of a character that takes two units (an emoji, for example). */
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
/** What can only follow part of a character: accents, vowel signs, skin tones, joiners and what they join. */
const CONTINUES = /^(?:\p{M}|‌|[\u{1f3fb}-\u{1f3ff}]|‍\P{M}?)+/u;
/** Opening marks and separators that nothing follows any more. */
const LEFT_OPEN = /[\s([{<“‘"'（【,;:–—-]+$/u;
const CITATION = /^\[?\d*\]?$/;
const ADDRESS = /:\/\/|^\W*www\./i;

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
/** The characters as a person sees them: an emoji family, a flag or a Hindi conjunct is one. */
const characters = (s: string): string[] => (segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s));

/** Where the bracket at `at` closes, or -1. Brackets inside it and escaped ones don't close it. */
function closes(s: string, at: number, open: string, close: string): number {
  let depth = 0;
  for (let i = at; i < s.length; i += 1) {
    if (s[i] === "\\") i += 1;
    else if (s[i] === open) depth += 1;
    else if (s[i] === close && (depth -= 1) === 0) return i;
  }
  return -1;
}

/** Starts after the part of a word it was cut in. */
function wholeStart(s: string): string {
  const space = s.search(/\s/u);
  if (space >= 0 && space <= WORD_MAX) return s.slice(space).trimStart();
  return characters(s.replace(CONTINUES, "")).slice(1).join("");
}

/** Ends before the part of a word, or of an address, it was cut in. */
function wholeEnd(s: string): string {
  // It was cut between two words.
  if (/\s$/u.test(s)) return s;
  const space = s.search(/\s\S*$/u);
  const last = s.slice(space + 1);
  if (space > 0 && (last.length <= WORD_MAX || ADDRESS.test(last))) return s.slice(0, space);
  return characters(s).slice(0, -1).join("");
}

export function excerptText(saved: string): string {
  const all = String(saved ?? "");
  const cutStart = all.length > CUT_START_FROM && all.startsWith("…");
  const cutEnd = all.length >= CUT_END_FROM && all.endsWith("…");
  let body = all.slice(cutStart ? 1 : 0, cutEnd ? -1 : undefined).replace(HALF, "");
  if (cutStart) body = wholeStart(body.replace(/^�+/, ""));
  if (cutEnd) body = body.replace(/�+$/, "");

  // Code stays exactly as it's written, so it's put back after the Markdown is gone.
  const code: string[] = [];
  body = body.replace(/[]/g, "");
  /** It was cut inside a link, so it now ends before that link, or after its text. */
  let endsAtLink = false;

  const withoutLinks = (s: string, cut: boolean): string => {
    let out = "";
    for (let i = 0; i < s.length; ) {
      if (s[i] === "\\") {
        out += s.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (s[i] === "`") {
        const ticks = /^`+/.exec(s.slice(i))![0];
        // Code ends at the same number of ticks. If nothing ends it, they're only ticks.
        const rest = s.slice(i + ticks.length);
        const end = new RegExp(`(?<!\`)${ticks}(?!\`)`).exec(rest);
        if (end) {
          out += `${code.push(rest.slice(0, end.index).trim()) - 1}`;
          i += ticks.length + end.index + ticks.length;
        } else {
          out += ticks;
          i += ticks.length;
        }
        continue;
      }
      const image = s[i] === "!" && s[i + 1] === "[";
      if (s[i] !== "[" && !image) {
        out += s[i];
        i += 1;
        continue;
      }
      const open = image ? i + 1 : i;
      const close = closes(s, open, "[", "]");
      const label = close < 0 ? s.slice(open + 1) : s.slice(open + 1, close);
      const shownAs = () => (image || /^\[\d+\]$/.test(label) ? "" : withoutLinks(label, false));
      const target = close < 0 ? "" : s[close + 1];
      if (target === "(" || target === "[") {
        const end = closes(s, close + 1, target, target === "(" ? ")" : "]");
        if (end >= 0) {
          out += target === "(" ? shownAs() : s.slice(i, end + 1);
          i = end + 1;
          continue;
        }
      }
      const cutHere = cut && (close < 0 || close === s.length - 1 || target === "(" || target === "[");
      if (!cutHere) {
        // Only a bracket.
        out += s.slice(i, open + 1);
        i = open + 1;
        continue;
      }
      if (image || CITATION.test(label)) {
        endsAtLink = true;
        return out.replace(LEFT_OPEN, "");
      }
      // Its text is whole, and only its address is cut.
      if (close >= 0) {
        endsAtLink = true;
        return out + withoutLinks(label, false);
      }
      // Cut inside its text: end before it, unless that leaves less than half. Then it's shown as plain words.
      if (out.length >= s.length / 2) {
        endsAtLink = true;
        return out.replace(LEFT_OPEN, "");
      }
      i = open + 1;
    }
    return out;
  };

  let plain = runText(withoutLinks(body, cutEnd).replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, "$1"));
  // Emphasis that the cut left open.
  if (cutEnd) plain = plain.replace(/(^|[\s("'“‘])[*_](?=[^\s*_][^*_]*$)/u, "$1");
  plain = plain.replace(/(\d+)/g, (_, n: string) => code[Number(n)] ?? "");
  if (cutEnd && !endsAtLink) plain = wholeEnd(plain).replace(LEFT_OPEN, "");
  plain = plain.trim();
  return plain && `${cutStart ? "…" : ""}${plain}${cutEnd ? "…" : ""}`;
}
