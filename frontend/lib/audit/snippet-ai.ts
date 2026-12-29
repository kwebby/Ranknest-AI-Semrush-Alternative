/**
 * "Write with AI" for custom JavaScript snippets: the user describes what to extract or check
 * on every page, and the model writes a snippet in this app's contract.
 *
 * One code path for every AI source (OpenRouter, OpenAI, the ChatGPT plan, the Claude plan): the
 * snippet needs no tools, so complete() is all it takes. The reply is read and checked by
 * lib/audit/snippet-lint; a reply that fails gets exactly ONE repair call with the problems listed,
 * then an honest "it didn't pass". A failing snippet is never handed back as addable, and nothing
 * is saved here — the snippet reaches the audit config only when the user clicks Add.
 *
 * Generated code is never run in this server: the lint compiles it and stops there.
 *
 * Server-only.
 */

import { activeConfig, aiConfigured, complete, type AiProvider, type ChatMessage } from "@/lib/ai/provider";
import { isPlanError, planErrorBody, planErrorStatus } from "@/lib/ai/plans";
import { SNIPPET_LIMITS } from "./config";
import { lintSnippet, parseSnippetReply, type SnippetIssue } from "./snippet-lint";

/** Room for a reasoning model to think and still write the code (x/triage learnt this at 2000). */
const MAX_TOKENS = 4000;

const SECONDS = SNIPPET_LIMITS.timeoutMs / 1000;

/**
 * The contract, the limits, and the output format. Kept in step with crawler/crawler.py
 * (_build_snippet_js) and snippet-lint's rules: anything this forbids, the lint rejects.
 */
export const SNIPPET_SYSTEM_PROMPT = `You write ONE JavaScript snippet for the RanknestAI site-audit crawler. An SEO describes, in plain words, what to extract or check on every page; you return code that does exactly that and nothing else.

HOW THE SNIPPET RUNS
- It runs in headless Chromium on every crawled page, after the page reached network idle and settled for about a second. The viewport is 1080x600, so "above the fold" means el.getBoundingClientRect().top < window.innerHeight.
- Your code is pasted unchanged as the BODY of: async function (seofy) { <your code> }. A top-level \`return\` is therefore required. Write the body only: never wrap it in a function or an IIFE.
- It runs once per page, inside that website's own page, with no access to other pages and no second pass. A snippet still running after ${SECONDS} seconds is skipped.

THE CONTRACT (mandatory)
- Every code path ends with \`return seofy.data(value)\` or \`return seofy.error("short reason")\`.
- value is a string or a number, or an array of strings/numbers. Each array item becomes its own column, so the array must have the SAME length and order on every page. At most ${SNIPPET_LIMITS.maxColumns} items.
- Never return objects, nested arrays, booleans, null or undefined. Use "yes"/"no" for checks and 0 for counts. Join lists with " | " and keep at most 10 items. Keep every value under 300 characters.
- Use seofy.error only when the single thing the user asked to EXTRACT is absent (e.g. "no author found") or the page cannot be evaluated. A count of 0 or a "no" is data, not an error.
- seofy has exactly four members: data, error, wait, loadScript. Never use seofy.loadScript. Use \`await seofy.wait(ms)\` only if the request explicitly says to wait for something that appears late, and keep it at or under 2000. Never use seoSpider or any other helper object.

WHAT YOU MAY USE
document.querySelector / querySelectorAll, getAttribute, textContent, innerText, getComputedStyle, getBoundingClientRect, location, URL, URLSearchParams, JSON.parse, Array, String, Number, Math, Date, RegExp, Set, Map, and READING globals such as window.dataLayer or window.google_tag_manager.

WHAT YOU MUST NEVER DO
- No network: fetch, XMLHttpRequest, navigator.sendBeacon, WebSocket, EventSource, new Image(), import(), or assigning any .src, .href or .action.
- No storage: localStorage, sessionStorage, indexedDB, document.cookie, caches, service workers.
- No dynamic or deferred code: eval, Function, setTimeout, setInterval, requestAnimationFrame, requestIdleCallback, MutationObserver, IntersectionObserver.
- No interaction or navigation: click(), submit(), focus(), dispatchEvent, assigning location, history.*, window.open, alert, confirm, prompt, document.write.
- No DOM changes of any kind: no assigning innerHTML, outerHTML, textContent, value, id, className or style; no appendChild, append, remove, setAttribute, classList changes. The audit reads this same page after your code runs. Never assign to properties of page elements, even temporary ones.
- No console output, no unbounded loops, no TypeScript, no imports, no libraries.

BE ROBUST
- Wrap every JSON.parse of script[type="application/ld+json"] in try/catch. A block can be an object, an array, or contain an @graph array, and @type can be a string or an array. Walk nested objects to find what you need.
- Don't assume a CMS or a class name. Prefer semantic sources first (schema.org JSON-LD, itemprop, meta tags, rel attributes, ARIA roles, <main>/<article>, <time datetime>), then fall back to visible text patterns.
- Normalise text with .replace(/\\s+/g, " ").trim(). Decide internal vs external with new URL(href, location.href).hostname, treating a leading "www." as the same host. Use optional chaining wherever a node may be missing.
- Keep the code under 1,500 characters; the hard limit is ${SNIPPET_LIMITS.maxCodeLength.toLocaleString("en-US")}.

IF IT CANNOT BE DONE FROM ONE RENDERED PAGE
Rankings, traffic, backlinks, HTTP status codes, response headers, redirect chains, other pages, Core Web Vitals, and anything that needs a network request are out of reach. In that case output exactly one line and nothing else:
// unsupported: <one sentence, in plain words, saying why>

OUTPUT FORMAT (exactly this; nothing before or after; no markdown fences; no explanations)
// name: <2-5 word column title in Title Case, max 40 characters>
// columns: <one label per returned value, comma-separated, max 32 characters each>
// about: <one sentence: what it returns and what an empty result means>
<the code>

EXAMPLE
Request: count hreflang alternates and check for x-default
// name: Hreflang
// columns: Alternates, x-default
// about: Number of hreflang alternate links, and yes/no for an x-default entry.
const links = [...document.querySelectorAll('link[rel="alternate"][hreflang]')];
const hasDefault = links.some((l) => (l.getAttribute('hreflang') || '').toLowerCase() === 'x-default');
return seofy.data([links.length, hasDefault ? 'yes' : 'no']);`;

export interface GenerateSnippetInput {
  prompt: string;
  existingNames: string[];
  /** Run on a specific source/model instead of the Settings choice (same shape as the x routes). */
  override: { provider: AiProvider; model: string } | null;
  signal?: AbortSignal;
}

export interface GeneratedSnippet {
  name: string;
  columns: string[];
  about: string;
  code: string;
}

/** What the route answers: an HTTP status and its JSON body. */
export type GenerateSnippetOutcome =
  | { status: 200; body: { snippet: GeneratedSnippet; warnings: string[]; repaired: boolean; model: string } }
  | { status: number; body: Record<string, unknown> };

const NO_AI =
  "No AI source is set up. Add an OpenRouter or OpenAI key, or use your ChatGPT or Claude plan, in Settings → API keys & models.";
const OVERRIDE_NOT_READY = "That AI source isn't set up. Pick another in Settings → API keys & models.";

/** A key provider's HTTP failure ("chat 401: …") in plain words. The upstream body is never echoed. */
function aiFailure(err: unknown): { status: number; body: Record<string, unknown> } {
  const name = (err as { name?: string } | null)?.name;
  if (name === "TimeoutError") {
    return {
      status: 504,
      body: { error: "timeout", message: "The AI took too long to answer. Try again, or ask for something smaller." },
    };
  }
  if (name === "AbortError") {
    return { status: 499, body: { error: "canceled", message: "Stopped." } };
  }
  const m = /^chat (\d{3})/.exec(err instanceof Error ? err.message : "");
  const upstream = m ? Number(m[1]) : null;
  let message = "Couldn't reach the AI provider. Check your connection and try again.";
  if (upstream === 401 || upstream === 403) message = "The AI key was rejected. Check it in Settings → API keys & models.";
  else if (upstream === 402) message = "The AI account is out of credits. Top it up, or pick another AI source in Settings → API keys & models.";
  else if (upstream === 404) message = "The model chosen in Settings isn't available any more. Pick another in Settings → API keys & models.";
  else if (upstream === 429) message = "The AI provider is limiting requests right now. Try again in a minute.";
  else if (upstream && upstream >= 500) message = "The AI provider had a problem. Try again in a minute.";
  else if (upstream) message = "The AI provider refused the request. Try again, or pick another model in Settings → API keys & models.";
  return { status: 502, body: { error: "ai_failed", ...(upstream ? { status: upstream } : {}), message } };
}

type Attempt =
  | { kind: "ok"; snippet: GeneratedSnippet; warnings: SnippetIssue[] }
  | { kind: "unsupported"; reason: string }
  | { kind: "bad"; issues: string[]; code: string };

/** Reads and checks one reply. */
function judge(raw: string, input: GenerateSnippetInput): Attempt {
  const parsed = parseSnippetReply(raw, { prompt: input.prompt, existingNames: input.existingNames });
  if (parsed.kind === "unsupported") return { kind: "unsupported", reason: parsed.reason };
  const lint = lintSnippet(parsed.code);
  if (lint.errors.length) return { kind: "bad", issues: lint.errors.map((e) => e.message), code: parsed.code };
  const { name, columns, about, code } = parsed;
  return { kind: "ok", snippet: { name, columns, about, code }, warnings: [...parsed.warnings, ...lint.warnings] };
}

function userTurn(input: GenerateSnippetInput): string {
  return [
    `Request: """${input.prompt}"""`,
    `Snippet names already in use (choose a different name): ${input.existingNames.join(", ") || "none"}`,
  ].join("\n");
}

/**
 * The repair, as ONE user turn rather than an assistant turn plus a user turn: the Claude plan
 * flattens history into a single prompt anyway, and this way every source sees the same thing.
 */
function repairTurn(input: GenerateSnippetInput, previous: string, issues: string[]): string {
  return [
    userTurn(input),
    "",
    "Your previous answer:",
    '"""',
    previous.trim() ? previous.slice(0, SNIPPET_LIMITS.maxCodeLength) : "(empty)",
    '"""',
    "",
    "It failed these checks:",
    ...issues.map((i) => `- ${i}`),
    "",
    "Return the corrected snippet in exactly the output format from your instructions (the three header comment lines, then the code) and nothing else.",
  ].join("\n");
}

/** `provider:model` for the reply, so the UI can say what wrote the snippet. */
async function modelLabel(input: GenerateSnippetInput): Promise<string> {
  if (input.override) return `${input.override.provider}:${input.override.model}`;
  const cfg = await activeConfig().catch(() => null);
  return cfg ? `${cfg.provider}:${cfg.model}` : "";
}

/**
 * Write a snippet: one call, one repair if it fails the checks. Errors come back as an HTTP
 * status and body, never thrown, except for an unexpected bug.
 */
export async function generateSnippet(input: GenerateSnippetInput): Promise<GenerateSnippetOutcome> {
  const call = async (content: string, temperature: number): Promise<string | null> =>
    complete(
      [
        { role: "system", content: SNIPPET_SYSTEM_PROMPT },
        { role: "user", content },
      ] satisfies ChatMessage[],
      { maxTokens: MAX_TOKENS, temperature, override: input.override, signal: input.signal },
    );

  let first: string | null;
  try {
    first = await call(userTurn(input), 0.2);
  } catch (err) {
    // A plan that cannot answer (signed out, at its limit, Claude Code missing) is the user's
    // to fix: its own words and a 4xx, never "add a key".
    if (isPlanError(err)) return { status: planErrorStatus(err), body: planErrorBody(err) };
    return aiFailure(err);
  }

  // complete() says null both when nothing is set up and when the model answered with nothing
  // (a reasoning model that spent its whole budget thinking). Only the first is "no AI".
  if (first === null) {
    if (input.override) return { status: 400, body: { error: "no_ai", message: OVERRIDE_NOT_READY } };
    if (!(await aiConfigured())) return { status: 400, body: { error: "no_ai", message: NO_AI } };
  }

  let attempt: Attempt = first
    ? judge(first, input)
    : { kind: "bad", issues: ["The answer was empty."], code: "" };
  let repaired = false;

  if (attempt.kind === "bad") {
    let second: string | null;
    try {
      second = await call(repairTurn(input, first ?? "", attempt.issues), 0);
    } catch (err) {
      if (isPlanError(err)) return { status: planErrorStatus(err), body: planErrorBody(err) };
      return aiFailure(err);
    }
    if (second) {
      attempt = judge(second, input);
      repaired = true;
    }
  }

  if (attempt.kind === "unsupported") {
    return { status: 422, body: { error: "unsupported", message: attempt.reason } };
  }
  if (attempt.kind === "bad") {
    return {
      status: 422,
      body: {
        error: "invalid_output",
        message: "The AI's snippet didn't pass the checks.",
        issues: attempt.issues.slice(0, 5),
        // For reading only: the client never offers this code for adding.
        code: attempt.code,
      },
    };
  }
  return {
    status: 200,
    body: {
      snippet: attempt.snippet,
      warnings: attempt.warnings.map((w) => w.message),
      repaired,
      model: await modelLabel(input),
    },
  };
}
