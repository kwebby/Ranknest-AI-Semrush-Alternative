/**
 * Checks a custom JavaScript snippet against this app's contract before it can reach a crawl,
 * and reads a snippet back out of an AI reply.
 *
 * Pure and isomorphic: the generate route runs it on the model's answer (and asks for one repair
 * when it fails), and the audit settings editor runs the same checks live on hand-written code.
 *
 * The syntax check compiles the code exactly the way the crawler wraps it — as the body of
 * `async function (seofy) { … }` — and NEVER calls the result. Everything else is pattern
 * matching over the code with its comments and string contents blanked out, so a word inside a
 * comment or a string can't trip a rule. That is a guard against model mistakes, not a sandbox:
 * the user can still edit the code, and it runs in the crawled site's page, never in this server.
 */

import { SNIPPET_LIMITS, SNIPPET_SCRIPT_ALLOWLIST } from "./config";

export type SnippetIssueCode =
  | "E_EMPTY"
  | "E_SIZE"
  | "E_SYNTAX"
  | "E_WRAPPED"
  | "E_NO_RETURN"
  | "E_NO_DATA"
  | "E_HELPER"
  | "E_SHAPE"
  | "E_NETWORK"
  | "E_STORAGE"
  | "E_DYNAMIC"
  | "E_SIDE_EFFECT"
  | "E_DOM_MUTATION"
  | "E_CHANNEL"
  | "E_LOOP"
  | "E_SCRIPT_HOST"
  | "W_WAIT"
  | "W_SLOW"
  | "W_LONG"
  | "W_CONSOLE"
  | "W_COLUMNS";

export interface SnippetIssue {
  code: SnippetIssueCode;
  /** Plain words, shown to the user as is and fed back to the model on a repair. */
  message: string;
}

export interface SnippetLint {
  /** Each one would break the snippet or the audit: the generator refuses to add it. */
  errors: SnippetIssue[];
  /** Worth knowing, never blocking. */
  warnings: SnippetIssue[];
}

/** Length limits for the user's plain-words description in "Write with AI". */
export const SNIPPET_PROMPT_MIN = 3;
export const SNIPPET_PROMPT_MAX = 600;

/** Longest name the generator offers; the name is the column title in the results. */
export const SNIPPET_NAME_MAX = 40;
/** The one-line description the generator puts at the top of the code. */
export const SNIPPET_ABOUT_MAX = 160;

/* ───────────────────────────── masking ───────────────────────────── */

/** After these words a `/` starts a regular expression, not a division. */
const REGEX_AFTER_WORD = new Set([
  "return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw",
  "instanceof", "yield", "await",
]);
const REGEX_AFTER_CHAR = "(,=:[!&|?{};+-*%<>~^";

/**
 * The code with every comment and every string, template and regex body replaced by spaces.
 * Same length, same line breaks, quotes kept, so an index into the mask is an index into the
 * code. Template `${…}` expressions stay visible: they are code.
 */
export function maskCommentsAndStrings(code: string): string {
  const out = code.split("");
  const n = code.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < Math.min(to, n); k++) if (out[k] !== "\n") out[k] = " ";
  };
  // Brace depth at each `${` still open, so its closing `}` returns to the template.
  const templates: number[] = [];
  let depth = 0;
  let lastChar = "";
  let lastWord = "";
  let i = 0;

  /** Scans template text from `i` to the closing backtick or the next `${`. */
  const templateText = () => {
    const start = i;
    while (i < n) {
      if (code[i] === "\\") {
        i += 2;
        continue;
      }
      if (code[i] === "`") break;
      if (code[i] === "$" && code[i + 1] === "{") break;
      i++;
    }
    blank(start, i);
    if (i >= n) return;
    if (code[i] === "`") {
      i++;
      lastChar = "`";
      lastWord = "";
    } else {
      templates.push(depth);
      depth++;
      i += 2;
      lastChar = "{";
      lastWord = "";
    }
  };

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n && code[j] !== ch && code[j] !== "\n") j += code[j] === "\\" ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
      lastChar = ch;
      lastWord = "";
      continue;
    }
    if (ch === "`") {
      i++;
      templateText();
      continue;
    }
    if (ch === "/") {
      const regexHere =
        lastChar === "" ||
        REGEX_AFTER_CHAR.includes(lastChar) ||
        (lastChar === "a" && REGEX_AFTER_WORD.has(lastWord));
      if (regexHere) {
        let j = i + 1;
        let inClass = false;
        while (j < n && code[j] !== "\n") {
          if (code[j] === "\\") {
            j += 2;
            continue;
          }
          if (code[j] === "[") inClass = true;
          else if (code[j] === "]") inClass = false;
          else if (code[j] === "/" && !inClass) break;
          j++;
        }
        blank(i + 1, j);
        i = j + 1;
        lastChar = "/";
        lastWord = "";
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(code[j])) j++;
      lastWord = code.slice(i, j);
      lastChar = "a";
      i = j;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (templates.length && depth === templates[templates.length - 1]) {
        templates.pop();
        i++;
        templateText();
        continue;
      }
    }
    lastChar = /[0-9]/.test(ch) ? "0" : ch;
    lastWord = "";
    i++;
  }
  return out.join("");
}

/* ───────────────────────────── the rules ───────────────────────────── */

/** `=`, `+=`, `??=` … but not `==`, `===` or `=>`. */
const ASSIGN = String.raw`\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?![=>])`;

interface Rule {
  code: SnippetIssueCode;
  patterns: RegExp[];
  message: string;
}

/** Checked against the masked code: comments and string contents can't trip them. */
const RULES: Rule[] = [
  {
    code: "E_NETWORK",
    patterns: [
      /\bfetch\s*\(/,
      /\bXMLHttpRequest\b/,
      /\bsendBeacon\b/,
      /\bnew\s+(?:WebSocket|EventSource|Image|Worker|SharedWorker)\b/,
      new RegExp(String.raw`\.\s*(?:src|href|action)` + ASSIGN),
      /\bimportScripts\b/,
      /\bimport\s*\(/,
    ],
    message: "It makes a network request. Snippets may only read the page they run on.",
  },
  {
    code: "E_STORAGE",
    patterns: [
      /\b(?:localStorage|sessionStorage|indexedDB)\b/,
      /\bdocument\s*\.\s*cookie\b/,
      /\bcaches\s*\./,
      /\bserviceWorker\b/,
    ],
    message: "It reads or writes the browser's storage (cookies, localStorage, IndexedDB). Snippets may only read the page.",
  },
  {
    code: "E_DYNAMIC",
    patterns: [
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
      /(?<![\w$.])Function\s*\(/,
      /\bset(?:Timeout|Interval)\s*\(/,
      /\brequest(?:AnimationFrame|IdleCallback)\s*\(/,
      /\bnew\s+(?:Mutation|Intersection|Resize|Performance)Observer\b/,
    ],
    message: "It schedules code for later or builds code from text. Read the page once and return; to wait, use await seofy.wait(ms).",
  },
  {
    code: "E_SIDE_EFFECT",
    patterns: [
      new RegExp(String.raw`\blocation\s*(?:\.\s*href\s*)?` + ASSIGN),
      /\blocation\s*\.\s*(?:assign|replace|reload)\s*\(/,
      /\bhistory\s*\.\s*(?:pushState|replaceState|back|forward|go)\s*\(/,
      /\bwindow\s*\.\s*open\s*\(/,
      /\.\s*(?:click|submit|requestSubmit|focus|blur|dispatchEvent)\s*\(/,
      /(?<![\w$])(?:alert|confirm|prompt)\s*\(/,
      /\bdocument\s*\.\s*(?:write|writeln|open)\s*\(/,
    ],
    message: "It clicks, navigates, opens a window or shows a dialog. Snippets may only read the page.",
  },
  {
    code: "E_DOM_MUTATION",
    patterns: [
      new RegExp(String.raw`\.\s*(?:innerHTML|outerHTML|innerText|outerText|textContent|value|className|id|hidden|checked)` + ASSIGN),
      /\.\s*(?:appendChild|insertBefore|replaceChild|removeChild|append|prepend|after|before|replaceWith|replaceChildren|remove|insertAdjacentHTML|insertAdjacentElement|insertAdjacentText|setAttribute|setAttributeNS|removeAttribute|toggleAttribute|attachShadow)\s*\(/,
      /\.\s*classList\s*\.\s*(?:add|remove|toggle|replace)\s*\(/,
      new RegExp(String.raw`\.\s*(?:style|dataset)\s*(?:\.\s*[\w$]+\s*)?` + ASSIGN),
      /\.\s*style\s*\.\s*(?:setProperty|removeProperty)\s*\(/,
      new RegExp(String.raw`\bdocument\s*\.\s*title` + ASSIGN),
    ],
    message: "It changes the page. The audit reads this same page afterwards, so snippets may only read it.",
  },
  {
    code: "E_LOOP",
    patterns: [/\bwhile\s*\(\s*(?:true|1)\s*\)/, /\bfor\s*\(\s*;\s*;\s*\)/],
    message: "It has a loop with no end, which would freeze the page.",
  },
  {
    code: "E_SHAPE",
    patterns: [/\bseofy\s*\.\s*data\s*\(\s*(?:\{|true\b|false\b|null\b|undefined\b)/],
    message: "seofy.data(…) takes a string, a number, or a list of them, not an object, true/false or null. Use \"yes\"/\"no\" for checks.",
  },
];

const ALLOWED_HELPERS = ["data", "error", "wait", "loadScript"];

type Compile = new (...args: string[]) => unknown;

/**
 * AsyncFunction: the same body rules as the crawler's wrapper, so top-level `await` and `return`
 * are fine, and code that tries to close the wrapper early (`})(seofy); …`) is refused. Null if
 * a build ever down-levelled async functions, which would hand us plain Function instead.
 */
const AsyncFunction: Compile | null = (() => {
  const ctor = Object.getPrototypeOf(async function () {}).constructor as Compile;
  return ctor && ctor !== Function && (ctor as { name?: string }).name === "AsyncFunction" ? ctor : null;
})();

/** Compiles the code the way the crawler wraps it. Never calls it. */
function syntaxError(code: string): string | null {
  try {
    if (AsyncFunction) new AsyncFunction("seofy", code);
    else new Function("seofy", `return async function () {\n${code}\n};`);
    return null;
  } catch (err) {
    // A page whose security policy forbids compiling text throws something other than a
    // SyntaxError: then the check simply can't run here, which is not the code's fault.
    if (err instanceof SyntaxError) return err.message || "invalid JavaScript";
    return null;
  }
}

/** The argument of each seofy.loadScript(…) call must be a fixed https address on an allowed host. */
function scriptHostProblem(code: string, masked: string): boolean {
  const call = /\bseofy\s*\.\s*loadScript\s*\(\s*/g;
  let m: RegExpExecArray | null;
  while ((m = call.exec(masked))) {
    const at = m.index + m[0].length;
    const quote = code[at];
    if (quote !== "'" && quote !== '"' && quote !== "`") return true;
    const end = masked.indexOf(quote, at + 1);
    if (end === -1) return true;
    const literal = code.slice(at + 1, end);
    if (literal.includes("${")) return true;
    try {
      const url = new URL(literal);
      if (url.protocol !== "https:" || !SNIPPET_SCRIPT_ALLOWLIST.includes(url.hostname)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** One issue per kind: the first pattern that matches says what it found. */
function found(match: string): string {
  const shown = match.replace(/\s+/g, " ").trim().slice(0, 40);
  return shown ? ` (found “${shown}”)` : "";
}

/** Checks one snippet's code. Every rule that fails reports once. */
export function lintSnippet(code: string): SnippetLint {
  const errors: SnippetIssue[] = [];
  const warnings: SnippetIssue[] = [];
  const text = typeof code === "string" ? code : "";

  if (!text.trim()) {
    errors.push({ code: "E_EMPTY", message: "There's no code yet." });
    return { errors, warnings };
  }
  if (text.length > SNIPPET_LIMITS.maxCodeLength) {
    errors.push({
      code: "E_SIZE",
      message: `It's ${fmt(text.length)} characters long; the limit is ${fmt(SNIPPET_LIMITS.maxCodeLength)}.`,
    });
  }

  const syntax = syntaxError(text);
  if (syntax) errors.push({ code: "E_SYNTAX", message: `This isn't valid JavaScript: ${syntax}.`.replace(/\.\.$/, ".") });

  const masked = maskCommentsAndStrings(text);
  const body = masked.trim();

  // `(async () => { … })();` runs, but its promise is thrown away, so nothing is returned.
  if (
    /^\(\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(body) &&
    /\)\s*\(\s*[^()]*\)\s*;?$/.test(body)
  ) {
    errors.push({
      code: "E_WRAPPED",
      message: "Write the code itself, not a function that calls itself. Start with your code and end with return seofy.data(…).",
    });
  }

  const returnsHelper = /\breturn\b[^;]*?\bseofy\s*\.\s*(?:data|error)\s*\(/.test(masked);
  // `const out = seofy.data(x); … return out;` is fine too.
  const returnsVariable = /=\s*seofy\s*\.\s*(?:data|error)\s*\(/.test(masked) && /\breturn\b/.test(masked);
  if (!returnsHelper && !returnsVariable) {
    errors.push({
      code: "E_NO_RETURN",
      message: "It has to return seofy.data(…) or seofy.error(…): put `return` in front of it.",
    });
  }
  if (!/\bseofy\s*\.\s*data\s*\(/.test(masked)) {
    errors.push({ code: "E_NO_DATA", message: "It never calls seofy.data(…), so it can't return a value." });
  }

  const spider = /\bseoSpider\b/.exec(masked);
  const helper = /\bseofy\s*\.\s*([A-Za-z_$][\w$]*)/g;
  let unknown: string | null = null;
  for (let m = helper.exec(masked); m; m = helper.exec(masked)) {
    if (!ALLOWED_HELPERS.includes(m[1])) {
      unknown = m[1];
      break;
    }
  }
  if (spider) {
    errors.push({ code: "E_HELPER", message: "seoSpider is Screaming Frog's helper. Here it's seofy: seofy.data(…) and seofy.error(…)." });
  } else if (unknown) {
    errors.push({
      code: "E_HELPER",
      message: `seofy.${unknown} doesn't exist. Only seofy.data, seofy.error, seofy.wait and seofy.loadScript do.`,
    });
  }

  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      const m = pattern.exec(masked);
      if (m) {
        errors.push({ code: rule.code, message: rule.message + found(text.slice(m.index, m.index + m[0].length)) });
        break;
      }
    }
  }

  // The result channel and the runner are the crawler's own: a snippet must not touch them.
  if (/data-seofy-snippets|__seofy_snippets|SeofyRunner|ALLOWED_HOSTS/.test(text)) {
    errors.push({ code: "E_CHANNEL", message: "It touches the crawler's own result channel." });
  }
  if (scriptHostProblem(text, masked)) {
    errors.push({
      code: "E_SCRIPT_HOST",
      message: `seofy.loadScript needs a fixed https:// address on ${SNIPPET_SCRIPT_ALLOWLIST.join(", ")}.`,
    });
  }

  if (/\bseofy\s*\.\s*(?:wait|loadScript)\s*\(/.test(masked)) {
    warnings.push({
      code: "W_WAIT",
      message: `Waiting adds time to every page, and a snippet still running after ${SNIPPET_LIMITS.timeoutMs / 1000} seconds is skipped.`,
    });
  }
  if (/querySelectorAll\s*\(\s*(['"`])\s*\*\s*\1\s*\)/.test(text)) {
    warnings.push({ code: "W_SLOW", message: "Selecting every element on the page is slow on big pages." });
  }
  if (text.length > 3000 && text.length <= SNIPPET_LIMITS.maxCodeLength) {
    warnings.push({ code: "W_LONG", message: "It's long for a snippet. Shorter code is easier to check." });
  }
  if (/\bconsole\s*\./.test(masked)) {
    warnings.push({ code: "W_CONSOLE", message: "Console output goes nowhere during a crawl." });
  }
  return { errors, warnings };
}

/** A declared column list that the code can't fill: one value returned, several columns named. */
export function columnsWarning(columns: string[], code: string): SnippetIssue | null {
  if (columns.length < 2) return null;
  if (/\bseofy\s*\.\s*data\s*\(\s*\[/.test(maskCommentsAndStrings(code))) return null;
  return {
    code: "W_COLUMNS",
    message: `It names ${columns.length} columns but doesn't return a list, so only the first will fill.`,
  };
}

/* ───────────────────────────── names and columns ───────────────────────────── */

/** "Hreflang , x-default,," → ["Hreflang", "x-default"], within the config's limits. */
export function parseColumns(text: string): string[] {
  return text
    .split(",")
    .map((c) => c.trim().slice(0, SNIPPET_LIMITS.maxColumnLength))
    .filter(Boolean)
    .slice(0, SNIPPET_LIMITS.maxColumns);
}

/** `name`, or `name 2`, `name 3`… so two snippets never share a column title. Case-insensitive. */
export function uniqueSnippetName(name: string, existing: string[]): string {
  const base = (name.trim() || "AI snippet").slice(0, SNIPPET_NAME_MAX);
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let k = 2; k < 100; k++) {
    const suffix = ` ${k}`;
    const candidate = base.slice(0, SNIPPET_NAME_MAX - suffix.length).trimEnd() + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

/** A name from the request when the model gave none: its first four words, capitalised. */
function nameFromPrompt(prompt: string): string {
  const words = prompt
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  const name = words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  return name.slice(0, SNIPPET_NAME_MAX) || "AI snippet";
}

/* ───────────────────────────── reading the AI's reply ───────────────────────────── */

export type ParsedSnippetReply =
  | { kind: "unsupported"; reason: string }
  | {
      kind: "snippet";
      name: string;
      columns: string[];
      about: string;
      code: string;
      /** Problems with the reply's shape rather than the code (a column list the code can't fill). */
      warnings: SnippetIssue[];
    };

const HEADER = /^\s*\/\/\s*(name|columns|about)\s*:\s*(.*?)\s*$/gim;
const UNSUPPORTED = /^\s*\/\/\s*unsupported\s*:\s*(.+?)\s*$/i;

/**
 * The reply in the system prompt's format (three `// name:`, `// columns:`, `// about:` lines,
 * then the code), or the model's one-line refusal. Copes with what models add anyway: a code
 * fence, prose before it, the header outside the fence, thinking tags, Screaming Frog's
 * `seoSpider.data(…)`.
 */
export function parseSnippetReply(
  raw: string,
  opts: { prompt?: string; existingNames?: string[] } = {},
): ParsedSnippetReply {
  const text = (raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();

  const firstLines = text
    .split("\n")
    .filter((l) => l.trim() && !/^\s*```/.test(l))
    .slice(0, 3);
  for (const line of firstLines) {
    const m = UNSUPPORTED.exec(line);
    if (m) return { kind: "unsupported", reason: m[1].slice(0, 300) };
  }

  // The header first, from anywhere: models sometimes put it outside the fence.
  const header: Record<string, string> = {};
  for (const m of text.matchAll(HEADER)) {
    const key = m[1].toLowerCase();
    if (!(key in header)) header[key] = m[2];
  }

  let code: string;
  const fence = /```[\w-]*[^\S\n]*\n([\s\S]*?)(?:```|$)/.exec(text);
  if (fence) {
    code = fence[1];
  } else {
    // No fence: drop any prose before the first header line.
    const lines = text.split("\n");
    const first = lines.findIndex((l) => /^\s*\/\/\s*(?:name|columns|about)\s*:/i.test(l));
    code = (first > 0 ? lines.slice(first) : lines).join("\n");
  }
  code = code
    .split("\n")
    .filter((l) => !/^\s*\/\/\s*(?:name|columns|about)\s*:/i.test(l))
    .join("\n")
    .replace(/\bseoSpider\s*\.\s*(data|error)\s*\(/g, "seofy.$1(")
    .trim();

  const about = (header.about ?? "").replace(/\s+/g, " ").trim().slice(0, SNIPPET_ABOUT_MAX);
  // The description rides along as the first line, so the code explains itself in the editor.
  if (about && code) code = `// ${about}\n${code}`;

  const rawName = (header.name ?? "").replace(/\s+/g, " ").trim();
  const name = uniqueSnippetName(
    rawName ? rawName.slice(0, SNIPPET_NAME_MAX) : nameFromPrompt(opts.prompt ?? ""),
    opts.existingNames ?? [],
  );
  const declared = parseColumns(header.columns ?? "");
  const columns = declared.length ? declared : [name];
  const warning = columnsWarning(columns, code);
  return { kind: "snippet", name, columns, about, code, warnings: warning ? [warning] : [] };
}
