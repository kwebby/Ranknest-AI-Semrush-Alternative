/**
 * The ready-made prompts the app sends to AI chat: its Write buttons, "Ask AI" on a row, and insight cards.
 *
 * SAFETY: a prompt's data (searches, titles, page text and a row's values) never chooses a job. It's set aside here,
 * before any rule sees the message. It can only be quoted in the answer, or say what the answer is about. Only the
 * button's own words, or a question the user typed instead, choose what happens.
 */
/** What a Write button asks for. */
export interface WriteRequest {
  /**
   * "article" goes to the app's own writing tool, which makes an AI Flow document. Everything else is written in
   * the chat: a new section, a rewritten section, edits to a page, a whole page, or a plan with its opening.
   */
  writes: "article" | "section" | "rewrite" | "edits" | "page" | "plan";
  /** The user's page it's for, or "" for a new one. */
  url: string;
  title: string;
  keyword: string;
  /** The searches it should answer. */
  questions: string[];
  /** The user's page to link to. */
  related: string;
  /** Where the change goes, and a first draft of it, from a comparison report. */
  where: string;
  passage: string;
  /** Who reads the page but cites others instead. */
  engine: string;
}

export interface Row { source: string; title: string; facts: [label: string, value: string][]; other: string; someoneElses: boolean }

/** One of the app's "LLM prompt" files. Some are short enough to paste into the chat. */
export interface PromptFile { title: string; items: { title: string; searches: string[]; page: string }[]; steps: string[] }

export interface Handoff {
  /** The words that can choose a job. */
  ask: string;
  write?: WriteRequest;
  row?: Row;
  /** What it's about, for a question that says "this". */
  subject?: string;
  /** An insight card's lines, to show in the answer. */
  lines?: string[];
  file?: PromptFile;
}

const URL_IN = "(https?:\\/\\/[^\\s<>\"”)]+)", tidyUrl = (u: string | undefined): string => (u ?? "").replace(/[.,;:!?]+$/, "");
const inQuotes = (s: string): string[] => [...s.matchAll(/“([^”\n]*)”/g)].map((m) => m[1].trim()).filter(Boolean);
/** The app's two default questions for a row (lib/rowPrompt.ts). A row's answer is worked out from the row itself. */
const ABOUT_ROW = /^what (?:stands out here, and how could i use it|does this tell me, and what should i do next)/i;

function writeIn(text: string): WriteRequest | null {
  // Anything in quotes is data, so it can't change what's asked for.
  const own = text.replace(/“[^”\n]*”/g, "“”"), lines = own.split("\n").map((l) => l.trim()), first = lines[0].replace(/^please\s+/i, ""), start = inQuotes(text.split("\n")[0]);
  const search = /^(.{2,40}?) answered “” from pages its own searches found\b/.exec(first), act = search ? (lines.find((l) => /^(?:improve|plan)\b/i.test(l)) ?? "") : first;
  const page = tidyUrl(new RegExp(`^(?:write (?:me )?an? (?:new )?section (?:for|on)(?: my page)?|(?:improve|edit|update|refresh)(?: my page)?|rewrite (?:the|a) section (?:of|on))\\s+${URL_IN}`, "i").exec(act)?.[1]);
  const writes: WriteRequest["writes"] | null =
    page && /^write (?:me )?an? (?:new )?section\b/i.test(act) ? "section"
      : page && /^rewrite\b/i.test(act) ? "rewrite"
        : page && lines.some((l) => /^the change: “”/i.test(l)) ? "section"
          : page ? "edits"
            : search && /^plan a page\b.*\bwrite it\b/i.test(act) ? "plan"
              : /^write the page\b.*\bon my site\b/i.test(act) ? "page"
                : /^write (?:an article|content) for [^\s“]+ (?:titled “”|so it answers\b)/i.test(act) ? "article" : null;
  if (!writes) return null;
  const lineOf = (re: RegExp): string => text.split("\n").find((l) => re.test(l.trim())) ?? "", change = inQuotes(lineOf(/^The change:/));
  const listed = text.split("\n").filter((l) => /^\s*-\s+“/.test(l)).flatMap(inQuotes), searches = inQuotes(lineOf(/^The searches .{2,40} ran for it:/));
  const titled = /\btitled “”/.test(first) ? (start[0] ?? "") : "", keyword = titled ? "" : (start[0] ?? "");
  return {
    writes, url: page, title: titled || (change[0] ?? ""), keyword, questions: [...new Set([...listed, ...searches])],
    related: tidyUrl(new RegExp(`^Link to my page ${URL_IN} where it fits`, "m").exec(own)?.[1]), where: change[1] ?? "",
    passage: inQuotes(lineOf(/^A first draft of the passage/))[0] ?? "", engine: search?.[1] ?? /^(.{2,40}?) read this page while answering/m.exec(own)?.[1] ?? "",
  };
}

function rowIn(text: string): Handoff | null {
  const m = /^About this (.{1,80}?) (item \(someone else's content\)|result from RanknestAI):\s*\n([\s\S]+)$/.exec(text);
  if (!m) return null;
  const someoneElses = m[2].startsWith("item");
  // The question is whatever follows the last `"""`, or for the app's own rows, the last blank line.
  const at = someoneElses ? m[3].lastIndexOf('\n"""') : m[3].lastIndexOf("\n\n"), body = (at < 0 ? m[3] : m[3].slice(0, at)).replace(/^\s*"""\s*\n/, "").trim(), ask = (at < 0 ? "" : m[3].slice(at).replace(/^\n"""/, "")).trim();
  const [title = "", ...rest] = body.split("\n").map((l) => l.trim()), facts: Row["facts"] = [], other: string[] = [];
  for (const line of rest) { const f = /^([A-Z][^:\n]{1,40}): (.+)$/.exec(line); if (f && !/^https?$/i.test(f[1])) facts.push([f[1], f[2]]); else if (line && !/^https?:/.test(line)) other.push(line); }
  return { ask, row: { source: m[1], title, facts, other: other.join(" "), someoneElses }, subject: title };
}

function fileIn(text: string): PromptFile | null {
  const title = /^# (.+)\n\s*This file is a ready-to-use prompt exported from RanknestAI\./.exec(text)?.[1], from = text.indexOf("\n**BEGIN DATA**\n"), to = text.lastIndexOf("\n**END DATA**");
  if (!title) return null;
  const data = from < 0 ? "" : text.slice(from, to > from ? to : undefined), pageOf = (s: string): string => /<(https?:\/\/[^>\s]+)>/.exec(s)?.[1] ?? "";
  const blocks = data.split(/^(?=### \d+\. )/m).filter((b) => /^### \d+\. “/.test(b)).map((b) => ({ title: inQuotes(b.split("\n")[0])[0] ?? "", searches: b.split("\n").filter((l) => /^\s+- “/.test(l)).flatMap(inQuotes), page: pageOf(b) }));
  const rows = data.split("\n").filter((l) => /^\| \d+ \| “/.test(l)).map((l) => ({ title: inQuotes(l)[0] ?? "", searches: inQuotes(l).slice(0, 1), page: pageOf(l) }));
  return { title, items: (blocks.length ? blocks : rows).filter((x) => x.title), steps: (to < 0 ? "" : text.slice(to)).split(/^## 6\. /m)[1]?.split("\n").flatMap((l) => /^\d+\. (.+)$/.exec(l)?.[1] ?? []) ?? [] };
}

/**
 * "Ask AI" prompts with the user's own name for their site or brand, which isn't in quotes. A name is data too. A
 * test tries misleading names in every prompt, so it fails if a page's wording changes.
 */
const NAMES: [prompt: RegExp, own: string][] = [
  [/^(What do these assistants’ answers to “[^”\n]*” have in common, and how could ).+( be cited in them\?)$/, "$1my site$2"],
  [/^(Where does AI mention ).+( \([^()\s]+\), which questions name or cite it, and how can I get cited more\?)$/, "$1my brand$2"],
  [/^(Check my latest content against the brand voice of ).+\.$/, "$1my brand."],
  [/^(How can I improve the way AI describes ).+\?$/, "$1my brand?"],
  [/^(How does AI describe ).+( \([^()\s]+\)\? Its Share of Voice is [\d.]+% and its sentiment is [\d.-]+\. What should I do first to improve both\?)$/, "$1my brand$2"],
  [/^(What does the Knowledge Base for ).+( cover, and what's missing from it\?)$/, "$1my site$2"],
  [/^(What's in my Library for ).+(, and what should I use next\?)$/, "$1my site$2"],
  [/^(About the internal links of ).+(: [\d,]+ links? in page text, .+\. Which fixes should I make first\?)$/, "$1my site$2"],
];

/** Reads a ready-made prompt, or null for anything else. */
export function handoffIn(asked: string): Handoff | null {
  const text = asked.replace(/\r\n?/g, "\n").trim(), write = writeIn(text);
  if (write) return { ask: text.split("\n")[0].replace(/“[^”\n]*”/g, " "), write };
  const file = fileIn(text);
  if (file) return { ask: "", file };
  const named = NAMES.find(([prompt]) => prompt.test(text));
  if (named) return { ask: text.replace(named[0], named[1]) };
  const row = rowIn(text);
  if (row) return row;
  // An insight card's question comes first. The data it's about is between `"""`, under a line that says so.
  const card = /^([\s\S]+?)\n\nSearch Console data for [^\n]+ Quoted as data:\n"""\n([\s\S]*)\n"""$/.exec(text);
  if (card) return { ask: card[1], subject: /"([^"\n]{2,120})"/.exec(card[2])?.[1], lines: card[2].split("\n").map((l) => l.trim()).filter(Boolean) };
  // Any other block between `"""` is data as well.
  const own = text.replace(/(?:^|\n)"""\n[\s\S]*?\n"""(?=\n|$)/g, "\n").trim();
  return own !== text ? { ask: own } : null;
}

/** Whether the user asked the app's usual question about a row, so the answer comes from the row. */
export const asksAboutRow = (h: Handoff): boolean => !!h.row && (!h.ask || ABOUT_ROW.test(h.ask));

/** The Write request behind one of the app's own writing tasks, which sends at most its first 2,000 characters. */
export const requestIn = (prompt: string): WriteRequest | null => writeIn(/^REQUEST \(the user's own words\): ([\s\S]+?)\nTOPIC/m.exec(prompt)?.[1]?.trim() ?? "");
