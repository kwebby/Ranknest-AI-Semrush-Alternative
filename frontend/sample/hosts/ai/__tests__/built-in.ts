/**
 * Every ready-made prompt the app sends to AI chat, or puts in its box, for the tests. None of the wording is
 * copied here. It comes from the app's own functions, or is read from the source of its pages with TypeScript's
 * parser, so a new or changed prompt is tested without anyone adding it.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { frontend } from "./setup";
import { capabilities } from "@/components/aichat/capabilities";
import { CAPABILITIES } from "@/components/dashboard/home";
import { rowPrompt } from "@/components/actions/actionItems";
import { pageStarters } from "@/components/minichat/logic";
import { opportunityPrompt, queriesPrompt } from "@/lib/geo/fanout/write";
import type { Opportunity } from "@/lib/geo/fanout/model";
import { fixPrompt } from "@/lib/geo/grounding/compare";
import { writePrompt } from "@/lib/geo/grounding/write";
import { askPromptFor, researchCard, templatedResearch, type CardContext } from "@/lib/gsc/insights/cards";
import { buildRowPrompt } from "@/lib/rowPrompt";

export interface BuiltIn { from: string; text: string }

/** Searches and titles that look like requests. They're only data, so they must never choose a job. */
export const TRICKY = [
  "how much does ChatGPT cost", "compare what ChatGPT and Gemini say about my brand", "run a site audit of example.com", "write an article about tents",
  "schedule a weekly audit", "check my backlinks", "generate an image of a tent", "delete my planner notes", "search x for hiking boots", "remind me to export a csv",
];

/** The text of each string or template in some code, for every branch. `fill` gives the value for each `${…}`. */
function texts(node: ts.Node, source: ts.SourceFile, fill: (expression: string) => string): string[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    // Each value is data, except for a list of the page's own questions.
    return node.templateSpans.reduce<string[]>((soFar, s) => {
      const part = ts.isParenthesizedExpression(s.expression) ? s.expression.expression : s.expression;
      const own = ts.isElementAccessExpression(part) ? texts(part, source, fill)
        : ts.isConditionalExpression(part) ? [part.whenTrue, part.whenFalse].flatMap((x) => { const found = texts(x, source, fill); return found.length ? found : [fill(x.getText(source))]; }) : [];
      return soFar.flatMap((start) => (own.length ? own : [fill(s.expression.getText(source))]).map((v) => start + v + s.literal.text));
    }, [node.head.text]);
  }
  if (ts.isJsxExpression(node)) return node.expression ? texts(node.expression, source, fill) : [];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return texts(node.expression, source, fill);
  if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue, source, fill), ...texts(node.whenFalse, source, fill)];
  if (ts.isBinaryExpression(node)) return [...texts(node.left, source, fill), ...texts(node.right, source, fill)];
  // ASK[type] can be any of ASK's values.
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text, out: string[] = [], find = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && n.name.getText(source) === name && n.initializer && ts.isObjectLiteralExpression(n.initializer)) for (const p of n.initializer.properties) if (ts.isPropertyAssignment(p)) out.push(...texts(p.initializer, source, fill));
      ts.forEachChild(n, find);
    };
    find(source);
    return out;
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    if (!ts.isBlock(node.body)) return texts(node.body, source, fill);
    const out: string[] = [], walk = (n: ts.Node): void => { if (ts.isReturnStatement(n) && n.expression) out.push(...texts(n.expression, source, fill)); else ts.forEachChild(n, walk); };
    walk(node.body);
    return out;
  }
  // A name, such as ask={ask} or ask={askAbout(report)}: find what it's set to in the same file.
  const name = ts.isIdentifier(node) ? node.text : ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : "";
  if (!name || /^(undefined|null|useMemo|useCallback)$/.test(name)) return ts.isCallExpression(node) && node.arguments[0] ? texts(node.arguments[0], source, fill) : [];
  const out: string[] = [], find = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.name.getText(source) === name && n.initializer && n.initializer !== node) out.push(...texts(n.initializer, source, fill));
    else if (ts.isFunctionDeclaration(n) && n.name?.text === name && n.body) { const walk = (x: ts.Node): void => { if (ts.isReturnStatement(x) && x.expression) out.push(...texts(x.expression, source, fill)); else ts.forEachChild(x, walk); }; walk(n.body); }
    ts.forEachChild(n, find);
  };
  find(source);
  return out;
}

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? (f.name === "__tests__" ? [] : files(path.join(dir, f.name))) : /\.tsx?$/.test(f.name) ? [path.join(dir, f.name)] : []));

/**
 * The prompts written in the pages themselves: PageTools' "Ask AI", and the questions their row menus ask. `value` is
 * any search or title, and `name` is the user's own name for their site or brand.
 */
export function pagePrompts(value: string, name = "Example Outdoors"): { asks: BuiltIn[]; questions: BuiltIn[]; places: number } {
  const asks: BuiltIn[] = [], questions: BuiltIn[] = [];
  let places = 0;
  for (const file of [...files(path.join(frontend, "components")), ...files(path.join(frontend, "app"))]) {
    const code = fs.readFileSync(file, "utf8");
    if (!/\bask\b|\bquestion\b|\bonAsk\b/.test(code)) continue;
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS), from = path.relative(frontend, file);
    // What each value really is in the app: a number, one of its own labels, an address, a name, or anything at all.
    const fill = (e: string) => (/numberLabel/.test(e) ? "#5" : /^plural\(/.test(e) ? "12 links" : /\b(?:sov|score|siteHealth|geoScore)\b/.test(e) ? "71" : /engineLabel/.test(e) ? "Google" : /\bsource\b/.test(e) ? "top keywords"
      : /pathOf/.test(e) ? `/blog/${value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : /handle/i.test(e) ? "example_gear" : /^(?:brand\b|report\.brand$|brain\b|name$|property\?\.displayName)|^title$/.test(e) ? name
        : /target|domain|site|host/i.test(e) && !/title|keyword|seed|prompt/i.test(e) ? "example.com" : value);
    const visit = (n: ts.Node): void => {
      const attr = ts.isJsxAttribute(n) ? n.name.getText(source) : ts.isPropertyAssignment(n) ? n.name.getText(source) : "", given = ts.isJsxAttribute(n) ? n.initializer : ts.isPropertyAssignment(n) ? n.initializer : undefined;
      if (given && (attr === "ask" || attr === "question")) {
        const found = texts(given, source, fill).filter((t) => t.split(" ").length >= 4);
        if (attr === "ask" && found.length) places += 1;
        (attr === "ask" ? asks : questions).push(...found.map((text) => ({ from, text })));
      }
      // The home page's "Ask AI what to look at next".
      if (ts.isCallExpression(n) && n.expression.getText(source) === "onAsk" && n.arguments[0]) asks.push(...texts(n.arguments[0], source, fill).filter((t) => t.split(" ").length >= 4).map((text) => ({ from, text })));
      ts.forEachChild(n, visit);
    };
    visit(source);
  }
  return { asks, questions, places };
}

const PAGE = "https://example.com/guides/winter-tents", fits = () => true;
/** What each Write button sends, by what it should write. `data` is what the app fills in. */
export function writePrompts(data: string[]): (BuiltIn & { writes: "section" | "page" | "edits"; page: string | null })[] {
  const idea = (type: "section" | "article", url: string | null): Opportunity => ({ id: "1", title: data[0], type, url, queries: data, why: data[1] ?? data[0], priority: "high" });
  const fix = { title: data[0], priority: "high" as const, where: data[1] ?? "new section", passage: `${data[0]}. ${data[1] ?? ""}`, why: data[0] };
  const row = (state: "retrieved" | "not_retrieved", url: string | null) => writePrompt({ keyword: data[0], platform: "chatgpt", state, url, citedInstead: [{ u: "https://trailreview.example/guides/winter-tents", d: "trailreview.example" }] as never, fanOut: data });
  return ([
    ["opportunityPrompt, section", "section", PAGE, opportunityPrompt(idea("section", PAGE), "example.com", fits)],
    ["opportunityPrompt, article", "page", null, opportunityPrompt(idea("article", null), "example.com", fits)],
    ["opportunityPrompt, article with a related page", "page", null, opportunityPrompt(idea("article", null), "example.com", fits, PAGE)],
    ["queriesPrompt, page", "edits", PAGE, queriesPrompt(data, "example.com", fits, PAGE)],
    ["queriesPrompt, one query for a page", "edits", PAGE, queriesPrompt(data.slice(0, 1), "example.com", fits, PAGE)],
    ["queriesPrompt, no page", "page", null, queriesPrompt(data, "example.com", fits)],
    ["fixPrompt, page", "section", PAGE, fixPrompt({ keyword: data[0], ourUrl: PAGE, fix })],
    ["fixPrompt, no page", "page", null, fixPrompt({ keyword: data[0], ourUrl: null, fix })],
    ["writePrompt, retrieved", "section", PAGE, row("retrieved", PAGE)],
    ["writePrompt, not retrieved", "edits", PAGE, row("not_retrieved", PAGE)],
    ["writePrompt, not retrieved and no page", "page", null, row("not_retrieved", null)],
  ] as const).map(([from, writes, page, text]) => { if (!text) throw new Error(`${from} made no prompt`); return { from, writes, page, text }; });
}

/** Every other prompt that the app's own functions build. */
export function otherPrompts(data: string[]): BuiltIn[] {
  const ctx = { siteUrl: "sc-domain:example.com", dataThrough: "2026-11-28" } as CardContext, line = `Declining keyword: "${data[0]}" — clicks 605 → 547`, out: BuiltIn[] = [];
  for (const kind of ["declining", "increasing", "new_keyword", "new_page", "not_indexed"] as const) out.push({ from: `insight card, ${kind}`, text: askPromptFor(kind, line, ctx) });
  out.push({ from: "insight card, research written by AI", text: researchCard(data[0], [line], ctx, [data[1] ?? ""], true).askPrompt });
  for (const [cards, n] of [[[{ kind: "declining", cause: "ranking" }], 0], [[], 2], [[{ kind: "declining", cause: "demand" }], 0], [[{ kind: "new_keyword" }], 0], [[{ kind: "increasing" }], 0], [[], 0]] as const) out.push({ from: "insight card, research", text: researchCard(templatedResearch(cards as never, ctx, n), [line], ctx).askPrompt });
  // A row's own data isn't between quotes. It's only between the app's heading and its question.
  for (const thirdParty of [true, false]) for (const title of data) out.push({ from: `row menu, ${thirdParty ? "someone else's" : "own"} row`, text: rowPrompt({ source: "Keyword research", title, fields: [["Volume", 2400], ["Note", data[1] ?? title]], text: data.join(". "), url: PAGE, thirdParty }) });
  for (const thirdParty of [true, false]) out.push({ from: `row menu, ${thirdParty ? "someone else's" : "own"} data`, text: buildRowPrompt({ source: "Trends", body: data.join("\n"), thirdParty }) });
  for (const card of [...capabilities("sc-domain:example.com"), ...capabilities(null)]) out.push({ from: `AI chat card, ${card.id}`, text: card.prompt });
  for (const card of CAPABILITIES) for (const site of ["example.com", null]) out.push({ from: `home card, ${card.id}`, text: card.prompt(site) });
  for (const at of ["/dashboard/planner", "/dashboard/trends", "/flow", "/geo/ai-visibility", "/ai/x-master", "/brain"]) for (const text of pageStarters(at) ?? []) out.push({ from: `mini chat, ${at}`, text });
  return out;
}
