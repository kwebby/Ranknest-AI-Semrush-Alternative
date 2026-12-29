/**
 * Reads HTML tag by tag, the way a browser's tokenizer does, so a fact about a page never depends
 * on how its markup happens to be written.
 *
 * Why not a regex: `name=["']description["'][^>]+content=["']([\s\S]*?)["']` ended a value at the
 * first quote of EITHER kind ("Find the year's best boots" was read as "Find the year"), needed
 * `name` before `content`, read tags inside comments and scripts, and rescanned the page from
 * every "<meta": 64 KB of `<meta name="description" ` held Node's one thread (every route) for
 * 84 seconds, and a page may be 8 MB.
 *
 * This is one forward pass: each character is looked at a fixed number of times, whatever the
 * page holds. Anything left open (a comment, a script, a quote) runs to the end of the page, as
 * in a browser, and the scan stops there.
 *
 * It is a tokenizer, not a DOM: no tree, no implied end tags. Unlike a page in a browser with
 * scripts on, what is inside <noscript> is read as markup, as the Python crawler's parser does.
 *
 * Pure: no imports, safe on client and server.
 */

export interface HtmlOpenTag {
  type: "open";
  /** Lower case. */
  name: string;
  /** RAW values by lower-case name; the first wins, as in a browser. Read them with `attr()`. */
  attrs: ReadonlyMap<string, string>;
  /** Closed by its own slash, so no end tag follows: an <svg/>, or a tag inside one. <div/> is not. */
  empty: boolean;
  /** Offset of the "<" and just past the ">". */
  start: number;
  end: number;
}

export type HtmlToken =
  | HtmlOpenTag
  | { type: "close"; name: string; start: number; end: number }
  /** Text on the page, entities still encoded. A <title>'s or <textarea>'s content is one of these. */
  | { type: "text"; start: number; end: number }
  /** What is inside a <script>, <style>, <iframe>…: never markup, never text. */
  | { type: "raw"; name: string; start: number; end: number };

const NO_ATTRS: ReadonlyMap<string, string> = new Map();

/** Elements whose content is not markup: up to their own end tag, "<" means nothing. */
const RAW = new Set(["script", "style", "iframe", "noembed", "noframes"]);
/** The same, but the content is text a reader sees. */
const RAW_TEXT = new Set(["title", "textarea", "xmp"]);

/** Their end tags. Fixed-length patterns: a search is one pass however many near misses it meets. */
const END_TAG = new Map([...RAW, ...RAW_TEXT].map((name) => [name, new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi")]));
const SCRIPT_MARK = /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi;
const COMMENT_END = /--!?>/g;

const isLetter = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
const isSpace = (c: number): boolean => c === 32 || c === 10 || c === 9 || c === 13 || c === 12;

/**
 * Where a script's end tag starts; -1 when there is none. A `<script>` written inside `<!-- -->`
 * within a script takes the next `</script>` for itself (the standard's "double escaped" state).
 */
function scriptEnd(html: string, from: number): number {
  let state: "plain" | "escaped" | "double" = "plain";
  SCRIPT_MARK.lastIndex = from;
  for (let m = SCRIPT_MARK.exec(html); m; m = SCRIPT_MARK.exec(html)) {
    const mark = m[0].toLowerCase();
    if (mark === "<!--") {
      if (state === "plain") state = "escaped";
      SCRIPT_MARK.lastIndex = m.index + 2; // "<!-->" opens and closes
    } else if (mark === "-->") state = "plain";
    else if (mark === "<script") {
      if (state === "escaped") state = "double";
    } else if (state === "double") state = "escaped";
    else return m.index;
  }
  return -1;
}

function rawEnd(html: string, from: number, name: string): number {
  if (name === "script") return scriptEnd(html, from);
  const re = END_TAG.get(name)!;
  re.lastIndex = from;
  return re.exec(html)?.index ?? -1;
}

/**
 * The tag whose name starts at `i`: its name, attributes and where it ends. Null when the page ends
 * first. Quotes pair with their own kind, so the other kind and ">" are ordinary inside a value.
 */
function readTag(html: string, i: number): { name: string; attrs: ReadonlyMap<string, string>; end: number; selfClosing: boolean } | null {
  const n = html.length;
  let j = i;
  for (; j < n; j++) {
    const c = html.charCodeAt(j);
    if (isSpace(c) || c === 47 || c === 62) break;
  }
  const name = html.slice(i, j).toLowerCase();
  let attrs: Map<string, string> | null = null;

  while (j < n) {
    const c = html.charCodeAt(j);
    if (c === 62 /* > */) return { name, attrs: attrs ?? NO_ATTRS, end: j + 1, selfClosing: html.charCodeAt(j - 1) === 47 && j - 1 >= i };
    if (isSpace(c) || c === 47 /* / */) {
      j++;
      continue;
    }

    // A name runs to a space, "/", ">" or "=" (an "=" that comes first belongs to the name).
    const from = j++;
    for (; j < n; j++) {
      const d = html.charCodeAt(j);
      if (isSpace(d) || d === 47 || d === 62 || d === 61) break;
    }
    const key = html.slice(from, j).toLowerCase();
    while (j < n && isSpace(html.charCodeAt(j))) j++;

    let value = "";
    if (html.charCodeAt(j) === 61 /* = */) {
      j++;
      while (j < n && isSpace(html.charCodeAt(j))) j++;
      const q = html.charCodeAt(j);
      if (q === 34 || q === 39) {
        const close = html.indexOf(q === 34 ? '"' : "'", j + 1);
        if (close < 0) return null;
        value = html.slice(j + 1, close);
        j = close + 1;
      } else if (q !== 62) {
        const start = j;
        while (j < n && !isSpace(html.charCodeAt(j)) && html.charCodeAt(j) !== 62) j++;
        value = html.slice(start, j);
        // The value's own last "/" is not the tag's: <a href=/x/>.
        if (html.charCodeAt(j) === 62) {
          attrs ??= new Map();
          if (!attrs.has(key)) attrs.set(key, value);
          return { name, attrs, end: j + 1, selfClosing: false };
        }
      }
    }
    attrs ??= new Map();
    if (!attrs.has(key)) attrs.set(key, value);
  }
  return null;
}

/** The page's tags and text, in order. Comments, doctypes and other declarations are skipped. */
export function* scanHtml(html: string): Generator<HtmlToken, void, undefined> {
  const n = html.length;
  /** How deep in <svg> or <math>, the only places where <title/> or <style/> is closed by its slash. */
  let foreign = 0;
  let textFrom = 0;
  let i = 0;

  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    const c = html.charCodeAt(lt + 1);
    const closing = c === 47; // "/"
    const isTag = isLetter(closing ? html.charCodeAt(lt + 2) : c);
    // "a < b" is text.
    if (!isTag && !closing && c !== 33 /* ! */ && c !== 63 /* ? */) {
      i = lt + 1;
      continue;
    }
    if (lt > textFrom) yield { type: "text", start: textFrom, end: lt };

    if (!isTag) {
      let end: number;
      if (html.startsWith("<!--", lt)) {
        if (html.startsWith(">", lt + 4)) end = lt + 5;
        else if (html.startsWith("->", lt + 4)) end = lt + 6;
        else {
          COMMENT_END.lastIndex = lt + 4;
          end = COMMENT_END.exec(html) ? COMMENT_END.lastIndex : n;
        }
      } else {
        const gt = html.indexOf(">", lt + 2);
        end = gt < 0 ? n : gt + 1;
      }
      i = textFrom = end;
      continue;
    }

    const tag = readTag(html, lt + (closing ? 2 : 1));
    if (!tag) return; // the page ended inside a tag
    const { name, attrs, end } = tag;
    i = textFrom = end;

    if (closing) {
      if (foreign && (name === "svg" || name === "math")) foreign--;
      yield { type: "close", name, start: lt, end };
      continue;
    }
    const foreignRoot = name === "svg" || name === "math";
    const empty = tag.selfClosing && (foreignRoot || foreign > 0);
    yield { type: "open", name, attrs, empty, start: lt, end };
    if (empty) continue;
    if (foreignRoot) foreign++;

    const raw = RAW.has(name);
    if (raw || RAW_TEXT.has(name)) {
      const at = rawEnd(html, end, name);
      const stop = at < 0 ? n : at;
      if (stop > end) yield raw ? { type: "raw", name, start: end, end: stop } : { type: "text", start: end, end: stop };
      i = textFrom = stop;
    }
  }
  if (n > textFrom) yield { type: "text", start: textFrom, end: n };
}

/**
 * An attribute's value as a browser has it: entities decoded, line breaks as "\n", spaces kept.
 * "" for an empty one or one with no value (`<img alt>`); null when the tag doesn't have it.
 */
export function attr(tag: HtmlOpenTag, name: string): string | null {
  const raw = tag.attrs.get(name);
  if (raw === undefined) return null;
  return decodeEntities(raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw);
}

/** Does a space-separated attribute (`rel`) hold this word, in any case? `word` in lower case. */
export function hasWord(value: string | null, word: string): boolean {
  return !!value && value.toLowerCase().split(/[\t\n\f\r ]+/).includes(word);
}

/* ── entities ────────────────────────────────────────────────────────────── */

/** U+00A0 to U+00FF in order. Browsers read these (and the four below) without the ";" too. */
const LATIN1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(
    " ",
  );
const NO_SEMICOLON = new Map<string, string>([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ...LATIN1.map((name, i): [string, string] => [name, String.fromCharCode(160 + i)])]);

/** The rest of HTML 4's names and the HTML 5 punctuation sites use, as `name:code point` (hex). */
const NAMED = new Map<string, string>(
  (
    "apos:27 OElig:152 oelig:153 Scaron:160 scaron:161 Yuml:178 fnof:192 circ:2c6 tilde:2dc Alpha:391 Beta:392 Gamma:393 Delta:394 Epsilon:395 Zeta:396 Eta:397 Theta:398 Iota:399 Kappa:39a Lambda:39b Mu:39c Nu:39d Xi:39e Omicron:39f Pi:3a0 Rho:3a1 Sigma:3a3 Tau:3a4 Upsilon:3a5 Phi:3a6 Chi:3a7 Psi:3a8 Omega:3a9 " +
    "alpha:3b1 beta:3b2 gamma:3b3 delta:3b4 epsilon:3b5 zeta:3b6 eta:3b7 theta:3b8 iota:3b9 kappa:3ba lambda:3bb mu:3bc nu:3bd xi:3be omicron:3bf pi:3c0 rho:3c1 sigmaf:3c2 sigma:3c3 tau:3c4 upsilon:3c5 phi:3c6 chi:3c7 psi:3c8 omega:3c9 thetasym:3d1 upsih:3d2 piv:3d6 " +
    "ensp:2002 emsp:2003 thinsp:2009 zwnj:200c zwj:200d lrm:200e rlm:200f ndash:2013 mdash:2014 lsquo:2018 rsquo:2019 sbquo:201a ldquo:201c rdquo:201d bdquo:201e dagger:2020 Dagger:2021 bull:2022 hellip:2026 permil:2030 prime:2032 Prime:2033 lsaquo:2039 rsaquo:203a oline:203e frasl:2044 euro:20ac image:2111 weierp:2118 real:211c trade:2122 alefsym:2135 " +
    "larr:2190 uarr:2191 rarr:2192 darr:2193 harr:2194 crarr:21b5 lArr:21d0 uArr:21d1 rArr:21d2 dArr:21d3 hArr:21d4 forall:2200 part:2202 exist:2203 empty:2205 nabla:2207 isin:2208 notin:2209 ni:220b prod:220f sum:2211 minus:2212 lowast:2217 radic:221a prop:221d infin:221e ang:2220 and:2227 or:2228 cap:2229 cup:222a int:222b there4:2234 sim:223c cong:2245 asymp:2248 ne:2260 equiv:2261 le:2264 ge:2265 " +
    "sub:2282 sup:2283 nsub:2284 sube:2286 supe:2287 oplus:2295 otimes:2297 perp:22a5 sdot:22c5 lceil:2308 rceil:2309 lfloor:230a rfloor:230b lang:27e8 rang:27e9 loz:25ca spades:2660 clubs:2663 hearts:2665 diams:2666 " +
    "Tab:9 NewLine:a excl:21 num:23 dollar:24 percnt:25 lpar:28 rpar:29 ast:2a plus:2b comma:2c period:2e sol:2f colon:3a semi:3b equals:3d quest:3f commat:40 lsqb:5b lbrack:5b bsol:5c rsqb:5d rbrack:5d Hat:5e lowbar:5f grave:60 lcub:7b lbrace:7b verbar:7c vert:7c rcub:7d rbrace:7d hyphen:2010 dash:2010 check:2713 star:2606 starf:2605 AMP:26 LT:3c GT:3e QUOT:22 COPY:a9 REG:ae"
  )
    .split(" ")
    .map((pair): [string, string] => {
      const [name, hex] = pair.split(":");
      return [name, String.fromCharCode(parseInt(hex, 16))];
    }),
);

/** `&#128;` to `&#159;` mean these Windows-1252 characters (`&#146;` is ’); "" keeps the code point. */
const WIN1252 = ["€", "", "‚", "ƒ", "„", "…", "†", "‡", "ˆ", "‰", "Š", "‹", "Œ", "", "Ž", "", "", "‘", "’", "“", "”", "•", "–", "—", "˜", "™", "š", "›", "œ", "", "ž", "Ÿ"];

function fromCodePoint(code: number): string {
  if (code >= 0x80 && code <= 0x9f) return WIN1252[code - 0x80] || String.fromCharCode(code);
  if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) return "�";
  return String.fromCodePoint(code);
}

/**
 * Character references decoded once, in one pass: `&amp;quot;` is the text `&quot;`, not a quote.
 * A name this doesn't know stays as written. Without its ";" a name counts only where a browser
 * would take it in a URL's query too: never in `?a=1&copy=2` or `&notify`.
 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z][a-zA-Z0-9]*))(;?)/g, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined, semi: string, at: number) => {
    if (hex) return fromCodePoint(parseInt(hex, 16));
    if (dec) return fromCodePoint(parseInt(dec, 10));
    if (semi) return NO_SEMICOLON.get(name!) ?? NAMED.get(name!) ?? whole;
    return text[at + whole.length] === "=" ? whole : (NO_SEMICOLON.get(name!) ?? whole);
  });
}
