// lib/audit/snippet-lint: reading an AI reply into a snippet, and the checks every snippet (AI or
// hand-written) gets before it can reach a crawl. The Library presets in the editor must all pass,
// and words inside comments, strings and regexes must never trip a rule.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  columnsWarning,
  lintSnippet,
  maskCommentsAndStrings,
  parseColumns,
  parseSnippetReply,
  uniqueSnippetName,
  type SnippetIssueCode,
} from "../snippet-lint";
import { normalizeAuditConfig, SNIPPET_LIMITS } from "../config";

const here = path.dirname(fileURLToPath(import.meta.url));

const codes = (code: string) => lintSnippet(code).errors.map((e) => e.code);
const warns = (code: string) => lintSnippet(code).warnings.map((w) => w.code);

function assertOnly(code: string, expected: SnippetIssueCode) {
  const got = codes(code);
  assert.ok(got.includes(expected), `${expected} expected for ${JSON.stringify(code)}, got ${got.join(", ") || "none"}`);
}

function assertClean(code: string) {
  const { errors } = lintSnippet(code);
  assert.deepEqual(errors, [], `expected no errors for ${JSON.stringify(code)}`);
}

/** The editor's Library presets, read from its source so this test can't drift from them. */
function libraryPresets(): string[] {
  const src = readFileSync(path.join(here, "../../../components/audit/CustomJsEditor.tsx"), "utf8");
  const block = src.slice(src.indexOf("const LIBRARY"), src.indexOf("];", src.indexOf("const LIBRARY")));
  return [...block.matchAll(/code:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]) as string);
}

const HREFLANG = `const links = [...document.querySelectorAll('link[rel="alternate"][hreflang]')];
const hasDefault = links.some((l) => (l.getAttribute('hreflang') || '').toLowerCase() === 'x-default');
return seofy.data([links.length, hasDefault ? 'yes' : 'no']);`;

const GA4 = `// GA4 measurement ids and GTM containers, or 'none'.
const html = document.documentElement.innerHTML;
const ids = new Set();
for (const m of html.matchAll(/\\b(G-[A-Z0-9]{6,}|GTM-[A-Z0-9]{4,})\\b/g)) ids.add(m[1]);
for (const s of document.querySelectorAll('script[src]')) {
  const id = new URL(s.src, location.href).searchParams.get('id');
  if (id && /^(G|GTM)-/.test(id)) ids.add(id);
}
return seofy.data(ids.size ? [...ids].slice(0, 10).join(' | ') : 'none');`;

describe("lintSnippet: clean code passes", () => {
  it("every Library preset in the editor", () => {
    const presets = libraryPresets();
    assert.equal(presets.length, 6, "found the six presets");
    for (const code of presets) assertClean(code);
  });

  it("the system prompt's hreflang example and a GA4/GTM reader", () => {
    assertClean(HREFLANG);
    assertClean(GA4);
  });

  it("reads, comparisons and words in comments, strings, templates and regexes are not flagged", () => {
    assertClean(`const a = document.querySelector('a'); const b = a;
// don't fetch() anything, don't .remove() or .click() nodes, never set innerHTML = ''
/* localStorage, eval(), while (true) */
const same = a?.id === b?.id && a?.textContent !== 'x';
const src = document.querySelector('img')?.src;
const label = \`\${a?.textContent} fetch( .remove( \${src}\`;
const hit = /fetch\\(|\\.remove\\(/.test(label) ? "setTimeout(" : 'location.href = 1';
return seofy.data([same ? 'yes' : 'no', hit]);`);
  });

  it("a value kept in a variable and returned later", () => {
    assertClean("const out = seofy.data(document.title);\nreturn out;");
  });

  it("an allowed library over https only warns that waiting costs time", () => {
    const code = "await seofy.loadScript('https://cdn.jsdelivr.net/npm/x@1/x.min.js');\nreturn seofy.data(1);";
    assertClean(code);
    assert.deepEqual(warns(code), ["W_WAIT"]);
  });
});

describe("lintSnippet: each hard error", () => {
  it("E_EMPTY and E_SIZE (rejected, never truncated)", () => {
    assert.deepEqual(codes("   \n "), ["E_EMPTY"]);
    const long = "return seofy.data(1);\n" + "// x\n".repeat(SNIPPET_LIMITS.maxCodeLength / 4);
    assert.ok(long.length > SNIPPET_LIMITS.maxCodeLength);
    const r = lintSnippet(long);
    assert.ok(r.errors.some((e) => e.code === "E_SIZE"));
    assert.match(r.errors.find((e) => e.code === "E_SIZE")!.message, /8,000/);
  });

  it("E_SYNTAX: compiled as the crawler's async function body, never run", () => {
    assertOnly("return seofy.data(document.title;", "E_SYNTAX");
    assertOnly("/* never closed\nreturn seofy.data(1);", "E_SYNTAX");
    // Closing the wrapper early must not compile.
    assertOnly("return seofy.data(1);\n})(seofy); evil(); (async function (seofy) {", "E_SYNTAX");
    // Top-level await and return are legal in the wrapper.
    assertClean("const x = await Promise.resolve(2);\nreturn seofy.data(x);");
    // Compiling must not execute.
    const g = globalThis as { __snippetLintRan?: boolean };
    delete g.__snippetLintRan;
    assertClean("globalThis.__snippetLintRan = true;\nreturn seofy.data(1);");
    assert.equal(g.__snippetLintRan, undefined, "the code was compiled, not called");
  });

  it("E_WRAPPED: a self-calling function returns nothing", () => {
    assertOnly("(async () => {\n  return seofy.data(1);\n})();", "E_WRAPPED");
    assertOnly("(function () { return seofy.data(1); })()", "E_WRAPPED");
    // Returning the call is fine: the promise is awaited.
    assertClean("return (async () => seofy.data(1))();");
  });

  it("E_NO_RETURN and E_NO_DATA", () => {
    assertOnly("seofy.data(1);", "E_NO_RETURN");
    assertOnly("return seofy.error('x');", "E_NO_DATA");
  });

  it("E_HELPER: unknown seofy members and Screaming Frog's seoSpider", () => {
    assertOnly("seofy.saveText('x');\nreturn seofy.data(1);", "E_HELPER");
    assertOnly("seoSpider.saveUrls([]);\nreturn seofy.data(1);", "E_HELPER");
  });

  it("E_SHAPE: objects, booleans and null", () => {
    assertOnly("return seofy.data({ a: 1 });", "E_SHAPE");
    assertOnly("return seofy.data(true);", "E_SHAPE");
    assertOnly("return seofy.data(null);", "E_SHAPE");
  });

  it("E_NETWORK", () => {
    assertOnly("await fetch('/x');\nreturn seofy.data(1);", "E_NETWORK");
    assertOnly("const i = new Image();\nreturn seofy.data(1);", "E_NETWORK");
    assertOnly("document.querySelector('img').src = 'x';\nreturn seofy.data(1);", "E_NETWORK");
    assertOnly("navigator.sendBeacon('/x');\nreturn seofy.data(1);", "E_NETWORK");
  });

  it("E_STORAGE", () => {
    assertOnly("localStorage.getItem('a');\nreturn seofy.data(1);", "E_STORAGE");
    assertOnly("return seofy.data(document.cookie);", "E_STORAGE");
  });

  it("E_DYNAMIC", () => {
    assertOnly("setTimeout(() => {}, 10);\nreturn seofy.data(1);", "E_DYNAMIC");
    assertOnly("return seofy.data(eval('1'));", "E_DYNAMIC");
    assertOnly("new MutationObserver(() => {});\nreturn seofy.data(1);", "E_DYNAMIC");
  });

  it("E_SIDE_EFFECT", () => {
    assertOnly("document.querySelector('button').click();\nreturn seofy.data(1);", "E_SIDE_EFFECT");
    assertOnly("location.href = '/x';\nreturn seofy.data(1);", "E_SIDE_EFFECT");
    assertOnly("window.open('/x');\nreturn seofy.data(1);", "E_SIDE_EFFECT");
    assertOnly("window.alert('x');\nreturn seofy.data(1);", "E_SIDE_EFFECT");
  });

  it("E_DOM_MUTATION: the audit reads the same page afterwards", () => {
    for (const line of [
      "document.querySelector('#cookie').remove();",
      "document.querySelector('h1').textContent = 'x';",
      "document.body.classList.add('x');",
      "document.body.style.color = 'red';",
      "document.body.setAttribute('data-x', '1');",
      "document.body.innerHTML += '<p>';",
      "document.title = 'x';",
    ]) {
      assertOnly(`${line}\nreturn seofy.data(1);`, "E_DOM_MUTATION");
    }
  });

  it("E_CHANNEL and E_LOOP", () => {
    assertOnly("return seofy.data(document.documentElement.getAttribute('data-seofy-snippets'));", "E_CHANNEL");
    assertOnly("while (true) {}\nreturn seofy.data(1);", "E_LOOP");
    assertOnly("for (;;) {}\nreturn seofy.data(1);", "E_LOOP");
  });

  it("E_SCRIPT_HOST: a fixed https address on an allowed host", () => {
    assertOnly("await seofy.loadScript('https://evil.example/x.js');\nreturn seofy.data(1);", "E_SCRIPT_HOST");
    assertOnly("await seofy.loadScript('http://cdn.jsdelivr.net/x.js');\nreturn seofy.data(1);", "E_SCRIPT_HOST");
    assertOnly("const u = 'https://unpkg.com/x';\nawait seofy.loadScript(u);\nreturn seofy.data(1);", "E_SCRIPT_HOST");
    assertOnly("await seofy.loadScript(`https://unpkg.com/${'x'}`);\nreturn seofy.data(1);", "E_SCRIPT_HOST");
  });

  it("names what it found, so the user can find it", () => {
    const e = lintSnippet("document.querySelector('#x').remove();\nreturn seofy.data(1);").errors[0];
    assert.match(e.message, /found “\.remove\(”/);
  });
});

describe("lintSnippet: warnings never block", () => {
  it("slow selectors, console, long code, waits", () => {
    assert.deepEqual(warns("return seofy.data(document.querySelectorAll('*').length);"), ["W_SLOW"]);
    assert.deepEqual(warns("console.log(1);\nreturn seofy.data(1);"), ["W_CONSOLE"]);
    assert.ok(warns("return seofy.data(1);\n" + "// filler\n".repeat(400)).includes("W_LONG"));
    assert.deepEqual(warns("await seofy.wait(500);\nreturn seofy.data(1);"), ["W_WAIT"]);
  });

  it("columns the code can't fill", () => {
    assert.equal(columnsWarning(["A", "B"], "return seofy.data(1);")?.code, "W_COLUMNS");
    assert.equal(columnsWarning(["A", "B"], "return seofy.data([1, 2]);"), null);
    assert.equal(columnsWarning(["A"], "return seofy.data(1);"), null);
  });
});

describe("maskCommentsAndStrings", () => {
  it("keeps length and line breaks so indexes line up", () => {
    const code = "const a = 'x // y'; // fetch(\nconst b = `t ${a + '}'} u`; /* .remove( */ const r = /a\\/b/g;";
    const masked = maskCommentsAndStrings(code);
    assert.equal(masked.length, code.length);
    assert.equal(masked.split("\n").length, code.split("\n").length);
    assert.ok(!/fetch|remove|x \/\/ y/.test(masked));
    assert.ok(masked.includes("${a + ' '}"), "template expressions stay visible");
  });
});

describe("parseSnippetReply", () => {
  const reply = `// name: Hreflang
// columns: Alternates, x-default
// about: Number of hreflang alternate links, and yes/no for an x-default entry.
${HREFLANG}`;

  it("reads the plain format and puts the description on the first line", () => {
    const p = parseSnippetReply(reply);
    assert.equal(p.kind, "snippet");
    if (p.kind !== "snippet") return;
    assert.equal(p.name, "Hreflang");
    assert.deepEqual(p.columns, ["Alternates", "x-default"]);
    assert.equal(p.about, "Number of hreflang alternate links, and yes/no for an x-default entry.");
    assert.ok(p.code.startsWith("// Number of hreflang alternate links"));
    assert.ok(!/\/\/\s*(?:name|columns|about)\s*:/.test(p.code), "header lines removed");
    assert.deepEqual(p.warnings, []);
    assertClean(p.code);
  });

  it("copes with a fence, prose before it, and the header outside it", () => {
    for (const raw of [
      "```js\n" + reply + "\n```",
      "Here is your snippet:\n\n```javascript\n" + reply + "\n```\nHope it helps!",
      "// name: Hreflang\n// columns: Alternates, x-default\n// about: Count.\n```js\n" + HREFLANG + "\n```",
      "Sure! Below is the code.\n" + reply,
      "<think>let me think about hreflang</think>\n" + reply,
    ]) {
      const p = parseSnippetReply(raw);
      assert.equal(p.kind, "snippet", raw);
      if (p.kind !== "snippet") continue;
      assert.equal(p.name, "Hreflang");
      assertClean(p.code);
      assert.ok(!/Here is|Hope it helps|Sure!|think/.test(p.code), "prose dropped");
    }
  });

  it("an unsupported request, fenced or not", () => {
    assert.deepEqual(parseSnippetReply("// unsupported: Status codes aren't visible to page JavaScript."), {
      kind: "unsupported",
      reason: "Status codes aren't visible to page JavaScript.",
    });
    assert.equal(parseSnippetReply("```\n// unsupported: needs other pages\n```").kind, "unsupported");
  });

  it("rewrites Screaming Frog's seoSpider.data/error to seofy", () => {
    const p = parseSnippetReply("// name: Title\n// columns: Title\n// about: The title.\nreturn seoSpider.data(document.title);");
    assert.equal(p.kind, "snippet");
    if (p.kind !== "snippet") return;
    assert.match(p.code, /return seofy\.data\(document\.title\);/);
    assertClean(p.code);
  });

  it("names from the request when the model gave none, never twice the same", () => {
    const p = parseSnippetReply("return seofy.data(1);", { prompt: "count faq questions, please", existingNames: [] });
    assert.equal(p.kind === "snippet" && p.name, "Count Faq Questions Please");
    const q = parseSnippetReply(reply, { existingNames: ["hreflang", "Hreflang 2"] });
    assert.equal(q.kind === "snippet" && q.name, "Hreflang 3");
  });

  it("columns: at most 6 of 32 characters, else the name; warns when the code can't fill them", () => {
    const p = parseSnippetReply(`// name: Many\n// columns: a, b, c, d, e, f, g, ${"x".repeat(50)}\n// about: x\nreturn seofy.data([1,2,3,4,5,6]);`);
    assert.equal(p.kind === "snippet" && p.columns.length, 6);
    const q = parseSnippetReply("// name: Solo\n// about: x\nreturn seofy.data(1);");
    assert.deepEqual(q.kind === "snippet" && q.columns, ["Solo"]);
    const r = parseSnippetReply("// name: Two\n// columns: A, B\n// about: x\nreturn seofy.data(1);");
    assert.equal(r.kind === "snippet" && r.warnings[0]?.code, "W_COLUMNS");
  });
});

describe("names, columns and the stored config", () => {
  it("uniqueSnippetName stays within 40 characters", () => {
    const long = "N".repeat(40);
    const name = uniqueSnippetName(long, [long]);
    assert.equal(name.length, 40);
    assert.ok(name.endsWith(" 2"));
  });

  it("parseColumns trims, drops empties, applies the limits", () => {
    assert.deepEqual(parseColumns(" A , ,B,"), ["A", "B"]);
    assert.equal(parseColumns("1,2,3,4,5,6,7,8").length, SNIPPET_LIMITS.maxColumns);
  });

  it("normalizeAuditConfig keeps columns (strings only, within limits) and adds no key when there are none", () => {
    const c = normalizeAuditConfig({
      crawl: {
        snippets: [
          { id: "a", name: "A", code: "return seofy.data(1);", enabled: true, columns: ["One", 2 as unknown as string, " ", "x".repeat(40), "3", "4", "5", "6", "7"] },
          { id: "b", name: "B", code: "return seofy.data(1);", enabled: true },
          { id: "c", name: "C", code: "return seofy.data(1);", enabled: true, columns: "nope" as unknown as string[] },
        ],
      },
    });
    const [a, b, cc] = c.crawl.snippets;
    assert.deepEqual(a.columns, ["One", "x".repeat(32), "3", "4", "5", "6"]);
    assert.ok(!("columns" in b));
    assert.ok(!("columns" in cc));
  });
});
