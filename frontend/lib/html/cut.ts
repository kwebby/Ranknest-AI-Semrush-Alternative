/**
 * Takes tags and whole elements out of HTML, and finds Markdown links, with exactly the same results
 * as the regexes each function names, but in one pass.
 *
 * Why not those regexes: `/<[^>]+>/g` looks for a ">" from every "<", and
 * `/<nav\b[\s\S]*?<\/nav>/gi` for a "</nav>" from every "<nav". Where the page never closes them,
 * each of those searches runs to its end. With them, hostile.test.ts's 2 MB pages held Node's one
 * thread (every route) until the test was stopped at 100 seconds, and these readers take pages of up
 * to 4 MB. Here, a search that finds nothing is never made again, because it would find nothing from
 * any later tag either.
 *
 * Why exactly the same: the Knowledge Base decides whether a page has changed from this text. A
 * different result would make every page look changed, and embedding them all again can cost
 * money. __tests__/cut.test.ts compares each function with its regex.
 *
 * For facts about a page (its title, meta tags, links), use ./page or ./scan, which read it as a
 * browser does. These follow the regexes' simpler rules, mistakes included.
 *
 * Pure: no imports, safe on client and server.
 */

/** `html.replace(/<[^>]+>/g, by)` */
export function replaceTags(html: string, by: string): string {
  const parts: string[] = [];
  let from = 0;
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", at)) {
    const end = html.indexOf(">", at + 1);
    if (end < 0) break;
    // "<>" has nothing in it, so it isn't a tag.
    if (end === at + 1) {
      at = end;
      continue;
    }
    parts.push(html.slice(from, at), by);
    from = at = end + 1;
  }
  return from ? parts.join("") + html.slice(from) : html;
}

/**
 * `html.replace(/<(nav|footer)\b[\s\S]*?<\/\1>/gi, by)` for these names. With `wordEnd: false`, the
 * opening tag's name doesn't have to end there: `/<(script)[\s\S]*?<\/\1>/gi`.
 */
export function replaceBlocks(html: string, names: readonly string[], by: string, { wordEnd = true } = {}): string {
  const open = new RegExp(`<(${names.join("|")})${wordEnd ? "\\b" : ""}`, "gi");
  const ends = new Map(names.map((name) => [name.toLowerCase(), new RegExp(`</${name}>`, "gi")]));
  const parts: string[] = [];
  let from = 0;
  for (let m = open.exec(html); m && ends.size; m = open.exec(html)) {
    const name = m[1].toLowerCase();
    const end = ends.get(name);
    if (!end) continue;
    end.lastIndex = open.lastIndex;
    if (!end.exec(html)) {
      // No later tag of this name is closed either.
      ends.delete(name);
      continue;
    }
    parts.push(html.slice(from, m.index), by);
    from = open.lastIndex = end.lastIndex;
  }
  return from ? parts.join("") + html.slice(from) : html;
}

/** `html.match(/<(?:main|article)\b[\s\S]*?<\/(?:main|article)>/i)?.[0] ?? null` for these names. */
export function firstBlock(html: string, names: readonly string[]): string | null {
  const any = names.join("|");
  const open = new RegExp(`<(?:${any})\\b`, "gi");
  const start = open.exec(html);
  if (!start) return null;
  const end = new RegExp(`</(?:${any})>`, "gi");
  end.lastIndex = open.lastIndex;
  return end.exec(html) ? html.slice(start.index, end.lastIndex) : null;
}

/** Each `/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi` match in order: where it is, and what's inside. */
function* elements(html: string, names: readonly string[], wordEnd: boolean): Generator<{ start: number; end: number; inner: string }, void, undefined> {
  const open = new RegExp(`<(${names.join("|")})${wordEnd ? "\\b" : ""}`, "gi");
  const ends = new Map(names.map((name) => [name.toLowerCase(), new RegExp(`</${name}>`, "gi")]));
  for (let m = open.exec(html); m && ends.size; m = open.exec(html)) {
    const name = m[1].toLowerCase();
    const end = ends.get(name);
    if (!end) continue;
    const tagEnd = html.indexOf(">", open.lastIndex);
    if (tagEnd < 0) return;
    end.lastIndex = tagEnd + 1;
    const found = end.exec(html);
    if (!found) {
      // No later tag of this name is closed either.
      ends.delete(name);
      continue;
    }
    yield { start: m.index, end: end.lastIndex, inner: html.slice(tagEnd + 1, found.index) };
    open.lastIndex = end.lastIndex;
  }
}

/**
 * `html.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => by(inner))` for this name. For several
 * whose names have to end there, pass them all with `wordEnd: true`:
 * `/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi`.
 */
export function replaceElements(html: string, name: string | readonly string[], by: (inner: string) => string, { wordEnd = false } = {}): string {
  const parts: string[] = [];
  let from = 0;
  for (const { start, end, inner } of elements(html, typeof name === "string" ? [name] : name, wordEnd)) {
    parts.push(html.slice(from, start), by(inner));
    from = end;
  }
  return from ? parts.join("") + html.slice(from) : html;
}

/** `html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""` for this name. */
export function firstElement(html: string, name: string): string {
  for (const { inner } of elements(html, [name], false)) return inner;
  return "";
}

/**
 * Each Markdown link, in order: `text.matchAll(/\[([^\]]*)\]\(([^)]*)\)/g)`, or each image with
 * `open: "!["`. With `address: true`, what's in the parentheses can't be empty or start with a space:
 * `/\[([^\]]*)\]\(([^)\s]+[^)]*)\)/g`.
 *
 * Every "[" before the same "]" gets the same answer, so once one fails, the search goes on after
 * that "]".
 */
export function* markdownLinks(text: string, { open = "[", address = false }: { open?: "[" | "!["; address?: boolean } = {}): Generator<{ start: number; end: number; words: string; target: string }, void, undefined> {
  for (let start = text.indexOf(open); start >= 0; ) {
    const close = text.indexOf("]", start + open.length);
    if (close < 0) return;
    let next = close + 1;
    if (text[next] === "(" && !(address && /[\s)]/.test(text.charAt(next + 1)))) {
      const end = text.indexOf(")", next + 1);
      if (end < 0) return;
      yield { start, end: end + 1, words: text.slice(start + open.length, close), target: text.slice(next + 1, end) };
      next = end + 1;
    }
    start = text.indexOf(open, next);
  }
}

/** `text.replace(/\[([^\]]*)\]\([^)]*\)/g, (_, words) => by(words))`, or images. See markdownLinks. */
export function replaceMarkdownLinks(text: string, open: "[" | "![", by: (words: string) => string): string {
  const parts: string[] = [];
  let from = 0;
  for (const { start, end, words } of markdownLinks(text, { open })) {
    parts.push(text.slice(from, start), by(words));
    from = end;
  }
  return from ? parts.join("") + text.slice(from) : text;
}
