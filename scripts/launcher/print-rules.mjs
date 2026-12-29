// What a print job may contain, and how many pages a PDF has. Pure functions, used by print.mjs.

const TEMPLATE_MAX = 16 * 1024;

/**
 * Header and footer templates are rendered by Chromium in a frame of their own, with script on
 * (that is how it fills in pageNumber/totalPages) and no way to load anything. They come from our
 * own template code, but carry the user's text (agency name, contact line), so anything that could
 * run or fetch is refused outright rather than cleaned: a refusal shows up in testing, a silently
 * stripped footer does not. Inline styles and data: images are all a footer needs, plus links,
 * which nothing follows while printing.
 *
 * A refusal fails the whole PDF, so the checks read markup, not text: "phase one = audit" in a
 * contact line is text, and an agency's https:// or mailto: link is a link. Handlers and URLs
 * are judged per attribute (templateAttributes); these patterns cover the rest anywhere.
 */
const TEMPLATE_FORBIDDEN = [
  [/<\s*\/?\s*(?:script|iframe|frame|frameset|object|embed|applet|link|meta|base|form|input|button|textarea|select|video|audio|source|track|portal)\b/i, "an element that can run or load something"],
  [/@import|url\((?!\s*["']?\s*data:)/i, "a stylesheet that loads something"],
];
/** Attributes whose value is a URL to load or follow. */
const URL_ATTRIBUTES = new Set(["src", "href", "srcset", "action", "formaction", "poster", "background", "xlink:href"]);
/**
 * How much markup templateAttributes may read, re-reads included: eight passes over the largest
 * template. A real footer reads about one; "<a<a<a…" would read every tag to the end and hold up
 * the launcher for seconds.
 */
const TEMPLATE_READ_MAX = 8 * TEMPLATE_MAX;

/**
 * Every attribute of every start tag in `html`, read the way the HTML tokenizer reads one: "/"
 * separates attributes as whitespace does (<img/onerror=…>), a quoted value may hold ">", a
 * name may hold quotes, and a closing quote can be followed straight by the next name
 * (src="x"onerror=…). A tag is read from every "<" that starts one, including those that sit
 * inside another tag's value: inside <title> or <style> they are text to the browser, but
 * reading them anyway can only refuse more, never less. Null past TEMPLATE_READ_MAX.
 */
function templateAttributes(html) {
  const out = [];
  const name = /[^\t\n\f\r />]*/y;
  const attribute = /[\t\n\f\r /]*(?:>|$|([^][^\t\n\f\r />=]*)[\t\n\f\r ]*(?:=[\t\n\f\r ]*(?:"([^"]*)"?|'([^']*)'?|([^\t\n\f\r >]*)))?)/y;
  let read = 0;
  for (const start of html.matchAll(/<[A-Za-z]/g)) {
    name.lastIndex = start.index + 1;
    const tag = name.exec(html)[0].toLowerCase();
    attribute.lastIndex = name.lastIndex;
    for (let m = attribute.exec(html); m && m[1]; m = attribute.exec(html)) {
      out.push({ tag, name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? "" });
    }
    read += attribute.lastIndex - start.index;
    if (read > TEMPLATE_READ_MAX) return null;
  }
  return out;
}

/**
 * True for a URL attribute that loads nothing: data: and in-page #fragments anywhere, and an
 * <a href> to the web or an email address (followed only if someone clicks it in the PDF). Read
 * from the raw value: a character reference before the scheme (&#104;ttps:) is refused, never
 * decoded and guessed at.
 */
function harmlessUrl(tag, attribute, value) {
  const url = value.replace(/^[\t\n\f\r ]+/, "").toLowerCase();
  if (url.startsWith("data:") || url.startsWith("#")) return true;
  return tag === "a" && attribute === "href" && /^(?:https?:|mailto:)/.test(url);
}

export function templateProblem(html) {
  if (html === undefined) return null;
  if (typeof html !== "string") return "must be a string";
  if (html.length > TEMPLATE_MAX) return `is longer than ${TEMPLATE_MAX} characters`;
  for (const [re, what] of TEMPLATE_FORBIDDEN) if (re.test(html)) return `contains ${what}`;
  const attributes = templateAttributes(html);
  if (!attributes) return "has more markup than a header or footer can need";
  for (const { tag, name, value } of attributes) {
    if (name.startsWith("on")) return "contains an inline event handler";
    // The URL parser drops tabs and newlines anywhere, so "java\tscript:" is javascript: too.
    if (/(?:java|vb)script\s*:/i.test(value.replace(/[\t\n\r]/g, ""))) return "contains a script URL";
    if (URL_ATTRIBUTES.has(name) && !harmlessUrl(tag, name, value)) return "contains a link to an outside resource";
  }
  return null;
}

/**
 * A PDF's object syntax alone: every stream body, string and comment cut out. Report text reaches
 * the PDF as strings (the /Title from <title>, a link's /URI) and inside content streams, and any
 * of those can spell "/Type /Page"; counting in the raw bytes made a 1-page report with three such
 * links read as 5 pages. Strings nest balanced parentheses and escape with "\"; a stream runs from
 * the line after "stream" to "endstream".
 */
function pdfSyntax(text) {
  const parts = [];
  const next = /[(%]|\bstream\r?\n/g;
  let from = 0;
  for (let m = next.exec(text); m; m = next.exec(text)) {
    parts.push(text.slice(from, m.index));
    let end;
    if (m[0] === "(") {
      let depth = 0;
      for (end = m.index; end < text.length; end++) {
        const c = text.charCodeAt(end);
        if (c === 0x5c) end++; // "\": the next character is escaped
        else if (c === 0x28) depth++;
        else if (c === 0x29 && --depth === 0) break;
      }
      end = Math.min(end + 1, text.length);
      parts.push("()");
    } else if (m[0] === "%") {
      const eol = /[\r\n]/g;
      eol.lastIndex = m.index;
      end = eol.exec(text) ? eol.lastIndex : text.length;
      parts.push("\n");
    } else {
      const close = text.indexOf("endstream", next.lastIndex);
      end = close < 0 ? text.length : close + "endstream".length;
      parts.push("stream endstream");
    }
    from = end;
    next.lastIndex = end;
  }
  parts.push(text.slice(from));
  return parts.join("");
}

/** A PDF name ends at whitespace or a delimiter: "/Page" here, but not "/Pages" or "/PageLabels". */
const NAME_END = String.raw`(?=[\s()<>\[\]{}/%]|$)`;
const PAGE_OBJECT = new RegExp(String.raw`/Type\s*/Page${NAME_END}`, "g");
const PAGE_TREE_COUNT = new RegExp(String.raw`/Type\s*/Pages${NAME_END}[^>]*?/Count\s+(\d+)`, "g");

/**
 * Pages in a PDF: its /Type /Page objects (not /Pages), counted in the object syntax only.
 * Chromium writes them uncompressed. frontend/lib/pdf/pages.ts counts the same way.
 */
export function countPdfPages(pdf) {
  const text = pdfSyntax(pdf.toString("latin1"));
  const pages = (text.match(PAGE_OBJECT) || []).length;
  if (pages) return pages;
  let max = 0; // object streams would hide the page objects; the page tree's /Count still says
  for (const m of text.matchAll(PAGE_TREE_COUNT)) max = Math.max(max, Number(m[1]));
  return max;
}
