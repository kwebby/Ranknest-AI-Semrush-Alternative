/**
 * Markdown in the app's BlockNote editors. BlockNote can't read back some of what it writes, so just
 * opening and saving a document could lose or change its text:
 *  - A toggle was saved as a bullet or a plain heading, and code inside one came out of it.
 *  - A link with a bracket in its address got more backslashes with every save, and one with a space
 *    was cut short there.
 *  - A picture turned into text when its name or address had a bracket with no partner. Addresses are
 *    ./addresses.ts's `write`.
 *  - A tag someone typed ("<title>") was read back as HTML, so it and what was in it could disappear, and
 *    a line starting with ">" became a quote.
 *
 * Pure: it's given BlockNote's own reader and writer, so cards can use it without loading an editor.
 */

import { balanced, escapeHtml, markdownTarget, percent } from "./addresses";

/** The parts of a block used here. */
interface Block {
  type?: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: Block[];
}

const unescapeHtml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#92;/g, "\\").replace(/&amp;/g, "&");

/**
 * What keeps a typed "<" or ">" as text, because BlockNote can't escape a "<". With the first after it, a
 * "<" can't start a tag. With the second before it, a ">" can't start a quote. They're joiners, which
 * can't be seen and mean nothing in these orders, so real text doesn't have them. Reading takes out only
 * these, so anything saved without them opens as it always did. Unlike other invisible characters, AI
 * chat's document tools (lib/ai/tools/docs.ts) don't remove them.
 */
const AFTER_LESS = "\u200d\u200c";
const BEFORE_MORE = "\u200c\u200d";

/** Text that's never read as Markdown: if someone typed one of those themselves, reading takes out only this extra one. */
const literal = (text: string) => text.replaceAll(`<${AFTER_LESS}`, `<${AFTER_LESS}${AFTER_LESS}`).replaceAll(`${BEFORE_MORE}>`, `${BEFORE_MORE}${BEFORE_MORE}>`);

/** Typed text, kept as text. A "<" at its end counts, as the next part of the line could finish the tag. */
const typedText = (text: string, lineStart: boolean) =>
  text
    .replaceAll(`${BEFORE_MORE}>`, `${BEFORE_MORE}${BEFORE_MORE}>`)
    .replace(new RegExp(`<(?=[A-Za-z/!?]|$|${AFTER_LESS})`, "g"), `<${AFTER_LESS}`)
    .replace(lineStart ? /(^|\n)([^\S\n]*)>/g : /(\n)([^\S\n]*)>/g, `$1$2${BEFORE_MORE}>`);

/** Changes each line that isn't part of a code block. */
function outsideCode(markdown: string, change: (line: string) => string | readonly string[]): string {
  let fence = "";
  return markdown
    .split("\n")
    .flatMap((line) => {
      const [, mark = "", rest = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
      if (!fence) {
        fence = mark;
        return mark ? line : change(line);
      }
      if (mark.startsWith(fence) && !rest.trim()) fence = "";
      return line;
    })
    .join("\n");
}

/* ────────────────────────────── reading ────────────────────────────── */

/** How many "(" BlockNote would still be looking to close after this address, or -1 when a ")" in it ends it early. */
function unclosed(address: string): number {
  const counted = address.replace(/\\[^]/g, "");
  // A last backslash would hide the ")" after it.
  let open = counted.endsWith("\\") ? 1 : 0;
  for (const c of counted) {
    if (c === "(") open += 1;
    else if (c === ")" && --open < 0) return -1;
  }
  return open;
}

/**
 * A picture saved before its address was written safely: BlockNote would cut it at a space, or show it as
 * text because a bracket is never closed. It's only put right where the address can't have ended any
 * sooner, with no title or size after it, and where the picture is the whole line. That's how the
 * editors save one.
 */
function repairPicture(line: string): string {
  const [, before, address, after] = /^(\s*!\[[^\]]*\]\()([^<\s].*)(\)\s*)$/.exec(line) ?? [];
  if (address === undefined || address.includes("](")) return line;
  const space = address.search(/\s/);
  const rest = space < 0 ? "" : address.slice(space).trim();
  if (/["']|(?:^|\s)=|^\(/.test(rest)) return line;
  const open = unclosed(address);
  return open > 0 || (open === 0 && rest) ? before + markdownTarget(address) + after : line;
}

/**
 * The HTML BlockNote makes from Markdown, with what it leaves escaped put right: brackets in links'
 * addresses and pictures' names. A web address never has a backslash before a bracket, so any that
 * earlier saves added are taken out too. (`<` is escaped in code, so nothing there matches.) What kept
 * typed tags as text comes out last. They're already escaped by then, so they can't become HTML.
 */
export function readMarkdown(markdown: string, toHtml: (markdown: string) => string): string {
  return toHtml(outsideCode(markdown, repairPicture))
    .replace(/<a href="[^"]*"/g, (link) => {
      if (!link.includes("\\")) return link;
      const address = link.replace(/\\([\\()])/g, "$1");
      return /^<a href="https?:/i.test(address) ? address.replace(/\\+([()])/g, "$1") : address;
    })
    .replace(/(<(?:img|video) src="[^"]*" (?:alt|data-name)=")([^"]*)/g, (_, start: string, name: string) => start + name.replace(/\\([\\[\]])/g, "$1"))
    .replaceAll(`&lt;${AFTER_LESS}`, "&lt;")
    .replaceAll(`${BEFORE_MORE}&gt;`, "&gt;");
}

/* ────────────────────────────── writing ────────────────────────────── */

const isToggle = (block: Block) => block.type === "toggleListItem" || (block.type === "heading" && block.props?.isToggleable === true);

const STYLES = [["code", "code"], ["bold", "strong"], ["italic", "em"], ["underline", "u"], ["strike", "s"]] as const;

/** Text as HTML on one line: BlockNote doesn't read Markdown in a <summary>. */
function inlineHtml(content: unknown): string {
  if (typeof content === "string") return escapeHtml(literal(content)).replace(/\\/g, "&#92;").replace(/\r\n?|\n/g, "<br>");
  if (!Array.isArray(content)) return "";
  return (content as { type?: string; text?: string; href?: string; content?: unknown; styles?: Record<string, unknown> }[])
    .map((part) => {
      if (part.type === "link") return `<a href="${inlineHtml(part.href ?? "")}">${inlineHtml(part.content)}</a>`;
      return STYLES.reduce((html, [style, tag]) => (part.styles?.[style] ? `<${tag}>${html}</${tag}>` : html), inlineHtml(part.text ?? part.content));
    })
    .join("");
}

/** A link's address with nothing in it that would end it early. BlockNote escapes its brackets. */
const linkAddress = (address: string) => address.replace(/[\s<>\u0000-\u001f\u007f]/g, percent); // eslint-disable-line no-control-regex

interface How {
  /** Keep typed tags as text. */
  tags: boolean;
  code: boolean;
  /** Nothing is on this line yet, so a ">" here would start a quote. */
  lineStart: boolean;
}

/** The same content, safe to write, in a table's cells too: every link's address and, with `tags`, what was typed. */
function safeContent<T>(content: T, how: How): T {
  const words = (text: string, code = false) => (!how.tags ? text : how.code || code ? literal(text) : typedText(text, how.lineStart));
  if (typeof content === "string") return words(content) as T;
  if (Array.isArray(content)) {
    let { lineStart } = how;
    return content.map((part: unknown) => {
      const now = safeContent(part, { ...how, lineStart });
      const text = typeof part === "string" ? part : (part as { type?: string; text?: unknown } | null)?.type === "text" ? (part as { text?: unknown }).text : null;
      lineStart = typeof text === "string" && (/\n\s*$/.test(text) || (lineStart && !text.trim()));
      return now;
    }) as T;
  }
  if (!content || typeof content !== "object") return content;
  const was = content as Record<string, unknown>;
  if (was.type === "text" && typeof was.text === "string") return { ...was, text: words(was.text, !!(was.styles as Record<string, unknown> | undefined)?.code) } as T;
  const now: Record<string, unknown> = Object.fromEntries(
    Object.entries(was).map(([key, value]) => [key, typeof value === "object" || key === "content" ? safeContent(value, { ...how, lineStart: false }) : value]),
  );
  if (now.type === "link" && typeof now.href === "string") now.href = linkAddress(now.href);
  return now as T;
}

/** A picture's name as it goes in Markdown. With a caption, BlockNote writes HTML and escapes the name itself. */
function safeName(props: Record<string, unknown>): Record<string, unknown> {
  if (typeof props.name !== "string" || props.caption) return props;
  const name = props.name.replace(/\s*[\r\n]\s*/g, " ");
  return { ...props, name: name.includes("\\") || !balanced(name, "[", "]") ? name.replace(/[\\[\]]/g, "\\$&") : name };
}

/**
 * BlockNote reads what's in a to-do from after its checkbox, 4 further in than where it writes it. What's
 * in an item there is 1 further in again.
 */
function furtherIn(lines: readonly string[], line: number, at: number): number {
  let more = 0;
  let inAnother = false;
  for (let i = line - 1; i >= 0 && at > 0; i--) {
    const item = /^( *)(?:\*|\d+\.) (\[[ xX]\] )?/.exec(lines[i]);
    if (!item || item[1].length >= at) continue;
    if (item[2]) more += inAnother ? 5 : 4;
    inAnother = true;
    at = item[1].length;
  }
  return more;
}

/**
 * Markdown for these blocks. Each toggle is a <details> with ordinary Markdown inside, which BlockNote
 * reads as the same toggle, and so do other apps. While BlockNote writes the rest, a bullet with a
 * made-up word holds each toggle's place, because only lists stay inside a list item. `keepTags` is for
 * an editor that reads its own Markdown back, so typed tags must still be text.
 */
export function writeMarkdown<B>(blocks: readonly B[], write: (blocks: B[]) => string, keepTags = false): string {
  const word = `toggle${crypto.getRandomValues(new Uint32Array(2)).join("x")}n`;
  const toggles: Block[] = [];
  const prepare = (list: readonly Block[]): Block[] =>
    list.map((block) => {
      if (isToggle(block)) return { type: "bulletListItem", content: [{ type: "text", text: `${word}${toggles.push(block) - 1}`, styles: {} }] };
      return {
        ...block,
        ...(block.content ? { content: safeContent(block.content, { tags: keepTags, code: block.type === "codeBlock", lineStart: block.type === "paragraph" || block.type === "quote" }) } : {}),
        ...((block.type === "image" || block.type === "video") && block.props ? { props: safeName(block.props) } : {}),
        ...(block.children?.length ? { children: prepare(block.children) } : {}),
      };
    });
  const markdown = write(prepare(blocks as readonly Block[]) as B[]);
  if (!toggles.length) return markdown;

  const toggleLines = (block: Block): string[] => {
    const title = inlineHtml(block.content);
    const level = block.type === "heading" ? Number(block.props?.level) || 1 : 0;
    const inside = block.children?.length ? writeMarkdown(block.children as B[], write, keepTags).trimEnd() : "";
    return [
      "<details>",
      ...(level ? [`<summary><h${level}>${title}</h${level}></summary>`] : title ? [`<summary>${title}</summary>`] : []),
      ...(inside ? ["", ...inside.split("\n"), ""] : []),
      "</details>",
    ];
  };

  // HTML runs on to the next empty line, so a toggle has one on each side.
  const place = new RegExp(`^( *)\\* ${word}(\\d+)$`);
  const lines = markdown.split("\n");
  const out: string[] = [];
  let ended = false;
  lines.forEach((line, i) => {
    const [, spaces, n] = place.exec(line) ?? [];
    if ((ended || n !== undefined) && line.trim() && out.at(-1)?.trim()) out.push("");
    ended = n !== undefined;
    if (n === undefined) return void out.push(line);
    const indent = " ".repeat(spaces.length + furtherIn(lines, i, spaces.length));
    out.push(...toggleLines(toggles[Number(n)]).map((text) => (text ? indent + text : text)));
  });
  return out.join("\n");
}

/* ────────────────────────────── showing ────────────────────────────── */

/**
 * The same text, with each saved toggle as its title in bold (or its heading), then what's in it. For
 * places that would show its tags as they're written, or a part of one. Any other HTML, and code, stays
 * as it is. Typed tags lose what kept them as text, so this is only for places that never read HTML.
 * Check the result for pictures afterwards, as `cardText` does: a title can have anything in it.
 */
export function togglesAsText(markdown: string): string {
  return (/<\/?(?:details|summary)>/.test(markdown) ? outsideCode(markdown, toggleLine) : markdown).replaceAll(`<${AFTER_LESS}`, "<");
}

function toggleLine(line: string): string | readonly string[] {
  const it = line.trim();
  if (it === "<details>" || it === "</details>") return [""];
  const [, html] = /^<summary>(.*)<\/summary>$/.exec(it) ?? [];
  if (html === undefined) return line;
  const level = Number(/^<h([1-6])>/.exec(html)?.[1] ?? 0);
  const words = html.replace(/<\/?(?:h[1-6]|strong|em|s|u|code)>|<a href="[^"]*">|<\/a>/g, "").replace(/<br>/g, " ");
  if (/[<>]/.test(words)) return line;
  const title = unescapeHtml(words).trim();
  return ["", title && (level ? `${"#".repeat(level)} ${title}` : `**${title}**`), ""];
}
