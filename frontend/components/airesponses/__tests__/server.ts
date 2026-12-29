// A made-up server for the page tests: it answers what the three pages ask for, and keeps every
// request. A request it doesn't know fails the test, so a new one has to be added here, and its cost
// decided.
import { requested } from "@/components/aivis/__tests__/pageRunner";
import { demoBrandPerfReport } from "@/lib/geo/brandperf-demo";
import { demoPromptResearch } from "@/lib/geo/prompts-demo";
import type { BrandPerfReport, PromptResearchReport } from "@/lib/geo/types";

export interface Call {
  method: string;
  path: string;
  params: Record<string, string>;
  body: Record<string, unknown>;
}

const ANSWERS = "/api/geo/ai-responses";
const PROMPTS = "/api/geo/prompt-research";
const JOB = "/api/geo/brand-performance/job";

/** The requests that cost money, or use the user's AI model. Everything that spends on these pages is here. */
export const spends = (c: Call): boolean => c.method === "POST" && [ANSWERS, `${ANSWERS}/analyze`, PROMPTS, JOB].includes(c.path);
export const onlyReads = (c: Call): boolean => c.method === "GET";

export interface World {
  /** DataForSEO is set up. Without it, the tools answer with samples, which are free. */
  login: boolean;
  /** Assistants that answer with a sample even with DataForSEO set up, as when the login goes missing partway. */
  samples: string[];
  /** Google AI Mode answers in the language asked for. */
  language: boolean;
  /** The free check before Search works. */
  check: boolean;
  /** Prompt Research and the assistants answer. */
  works: boolean;
  /** Brand Performance has a saved report for what's asked. */
  found: boolean;
  /** How a Brand Performance job ends. */
  job: "done" | "error" | "running" | "demo";
  /** A DELETE works. */
  deletes: boolean;
  /** The user's AI model wrote an analysis. */
  analysis: boolean;
  /** Saving paid answers or research in History works. When it doesn't, the server keeps them as "kept-1". */
  saving: boolean;
}
export const world: World = { login: true, samples: [], language: true, check: true, works: true, found: false, job: "done", deletes: true, analysis: true, saving: true };
export const calls: Call[] = [];
/** Requests nobody has decided the cost of. */
export const unknown: string[] = [];
/** While `wait` is set, the requests `holds` picks (the paid ones, usually) wait for it, so a test can catch a page in between. */
export const gate: { wait: Promise<void> | null; holds: (c: Call) => boolean } = { wait: null, holds: spends };

/** A site that only an AI's words, a question, a brand name or a topic names. Its icon must never be fetched (safe.test.ts). */
export const NAMED = "named-in-text.example";
/** A site the assistants cite. They only saw the question, so it may show its own icon. */
export const CITED = "cited.example";
/** A picture an answer tries to load from another site. */
export const PICTURE = "https://pictures.example/pixel.png";

export const DAY = "2026-11-24T09:00:00.000Z";
export const PROMPT = `What is ${NAMED}?`;

const answer = (provider: string, model: string, asked = "") => ({
  provider,
  model,
  answer: `Read **${NAMED}** first.\n\n![a picture](${PICTURE})\n\n## Then\n\n- Example is named here.${asked && `\n- You asked: ${asked}`}`,
  reasoning: provider === "claude" ? `I checked ${NAMED}.` : null,
  sources: [
    { title: "A guide", url: `https://${CITED}/guide?utm_source=openai` },
    ...(provider === "chat_gpt" ? [{ title: "Yours", url: "https://example.com/page" }] : []),
  ],
  inputTokens: 1200, outputTokens: 300, reasoningTokens: 0, webSearch: true, cost: provider === "ai_mode" ? 0.004 : 0.02, datetime: "2026-11-24 09:00:00 +00:00",
  fanOut: provider === "perplexity" ? [] : [`${NAMED} reviews`],
  ...(provider === "ai_mode" ? { market: "United States · en · desktop", checkUrl: "https://www.google.com/search?q=x&udm=50", followUps: [`Is ${NAMED} good?`], ads: [{ title: "Offers", url: `https://${CITED}/offers`, domain: CITED, websiteName: "Cited" }] } : {}),
});

const said = `${NAMED} is mentioned`;
export const analysis = {
  intent: "Compare options", intentSummary: said, consensus: [said], divergence: [said],
  brands: [{ name: NAMED, sentiment: "positive", mentionedBy: ["chat_gpt", "ai_mode"], note: said }, { name: "Camp Notes", sentiment: "negative", mentionedBy: ["claude"] }],
  facts: [said], brainstorm: [said], relatedTopics: [said],
};

const bundle = { prompt: PROMPT, createdAt: DAY, answers: ["chat_gpt", "claude", "perplexity", "ai_mode"].map((p) => answer(p, `${p}-cheap`)), analysis };

/** The sample's prompts, saved as if they were real, with one that only names a site and one with no volume. */
export const research = (): PromptResearchReport => {
  const report = { ...demoPromptResearch(NAMED, "Canada", "eo", DAY), demo: false, note: undefined };
  report.categories[0].cards[1].aiSearchVolume = null;
  return report;
};

/** A real report, whose brands, insight and lists name a site. */
export const brandReport = (brand = "Example Outdoors"): BrandPerfReport => {
  const report = demoBrandPerfReport("example.com", brand, "United States", "en", DAY);
  const rename = (name: string) => (name === "BrightSpecs" ? NAMED : name);
  return {
    ...report,
    demo: false, tier: "full", note: undefined,
    competitors: report.competitors.map((c) => ({ ...c, brand: rename(c.brand) })),
    heatmap: { brands: report.heatmap.brands.map(rename), rows: report.heatmap.rows.map((r) => ({ ...r, leader: rename(r.leader), values: r.values.map((v) => ({ ...v, brand: rename(v.brand) })) })) },
    drivers: report.drivers.map((d) => ({ ...d, note: said })),
    strengths: [said], weaknesses: [said], insight: said,
    opportunities: [...report.opportunities.map((o) => ({ ...o, title: said, detail: said }))],
    topDomains: [{ domain: CITED, count: 9 }, { domain: "example.com", count: 4 }],
  };
};

const saved = (id: string, tool: string, title: string, subtitle: string, query: string, createdAt = DAY, meta: unknown = null) => ({ id, tool, title, subtitle, query, createdAt, location: "United States", language: "en", engine: null, meta, scope: "example.com" });
const item = (id: string) => ITEMS.find((x) => x.id === id);
const BRAND_KEY = "example.com::example outdoors::united states::en";
const ITEMS = [
  saved("run-1", "airesponses", PROMPT, "4 models · ChatGPT, Claude, Perplexity, Google AI Mode", PROMPT),
  saved("run-chat", "airesponses", PROMPT, "4 models · AI chat", PROMPT, DAY, { via: "ai-chat" }),
  saved("research-1", "promptresearch", NAMED, "31 prompts", `${NAMED}::canada::eo`),
  saved("brand-2", "brandperf", "Example Outdoors — Brand Performance", "SoV 31% · sentiment 80 · 1.2k mentions", BRAND_KEY, "2026-11-28T09:00:00.000Z"),
  saved("brand-1", "brandperf", "Example Outdoors — Brand Performance", "SoV 29.4% · sentiment 78 · 940 mentions · AI chat", BRAND_KEY),
  saved("serp-1", "serp", "tents", "10 results", "tents"),
];
const DATA: Record<string, unknown> = { "run-1": { bundle }, "run-chat": { bundle }, "research-1": { research: research() }, "brand-1": { report: brandReport() }, "brand-2": { report: brandReport() }, "serp-1": { report: { rows: [] } } };
/** What this session saved, so a page can find it again. */
let added: typeof ITEMS = [];
let deleted = new Set<string>();
export function reset(): void {
  added = [];
  deleted = new Set();
  calls.length = 0;
  unknown.length = 0;
  gate.wait = null;
  gate.holds = spends;
}

function reply(c: Call): unknown {
  const { method, path, params, body } = c;
  if (method === "GET") {
    if (path === `${ANSWERS}/models`) {
      const name = params.provider;
      return { provider: name, models: [{ name: `${name}-dear`, webSearch: true, reasoning: true }, { name: `${name}-cheap`, webSearch: true }], default: `${name}-cheap`, ...(world.login ? {} : { demo: true }) };
    }
    if (path === "/api/serp/ai-mode") {
      if (!world.check) return { error: "failed", status: 500 };
      return { configured: world.login, price: 0.004, saved: null, language: world.language ? { ok: true, code: params.language, name: params.language === "en" ? "English" : "Esperanto" } : { ok: false, message: "Google AI Mode doesn't answer in Esperanto yet." } };
    }
    if (path === "/api/history") return { items: [...added, ...ITEMS].filter((x) => x.tool === params.tool && !deleted.has(x.id)), counts: {} };
    if (path.startsWith("/api/history/")) {
      const id = decodeURIComponent(path.slice("/api/history/".length));
      return item(id) && !deleted.has(id) ? { ...item(id), data: DATA[id] } : { error: "not_found", status: 404 };
    }
    if (path === JOB) return world.found ? { found: true, id: "brand-2", savedAt: DAY, report: brandReport(params.brand) } : { found: false };
    // The analyses running for a property. It only reads them (see brandperf/__tests__/leaving.test.ts for when there are some).
    if (path === "/api/geo/brand-performance/running") return { jobs: [], unsaved: [] };
    // Paid answers and research that couldn't be saved: a free read.
    if (path === `${ANSWERS}/unsaved`) return { unsaved: [] };
    if (path === "/api/geo/brand-performance/status") {
      if (world.job === "running") return { status: "running", phase: "Analyzing sentiment", done: 2, total: 5 };
      if (world.job === "error") return { status: "error", error: "brandperf_failed" };
      if (world.job === "demo") return { status: "done", report: demoBrandPerfReport("example.com", "example", "United States", "en", DAY) };
      return { status: "done", report: brandReport(), reportId: "brand-2" };
    }
  }
  if (method === "DELETE" && path.startsWith("/api/history/")) {
    if (!world.deletes) return { error: "failed", status: 500 };
    deleted.add(decodeURIComponent(path.slice("/api/history/".length)));
    return { ok: true };
  }
  if (method === "POST") {
    // "Add to notes" with no quick note window, as here, saves to today's planner page. Free.
    if (path === "/api/planner/note") return { ok: true };
    if (path === ANSWERS) return world.works ? { answer: answer(String(body.provider), String(body.model), String(body.prompt)), ...(world.login && !world.samples.includes(String(body.provider)) ? {} : { demo: true }) } : { error: "fetch_failed", status: 502 };
    if (path === `${ANSWERS}/analyze`) return { analysis: world.analysis ? analysis : null };
    if (path === `${ANSWERS}/save`) return world.saving ? { id: "run-new" } : { error: "save_failed", unsaved: { id: "kept-1", onDisk: true } };
    // Saving a kept result again: free.
    if (path === `${ANSWERS}/unsaved`) return { id: "saved-again" };
    if (path === PROMPTS) {
      if (!world.works) return { error: "fetch_failed", status: 502 };
      if (!world.login) return demoPromptResearch(String(body.seed), String(body.locationName), String(body.languageCode), DAY);
      if (!world.saving) return { ...research(), seed: String(body.seed), saveFailed: true, unsaved: { id: "kept-1", onDisk: true } };
      added = [saved("research-new", "promptresearch", String(body.seed), "", [body.seed, body.locationName, body.languageCode].map((x) => String(x).trim().toLowerCase()).join("::"))];
      return { ...research(), seed: String(body.seed) };
    }
    if (path === JOB) return { jobId: "job-1" };
  }
  throw new Error(`the made-up server doesn't know ${method} ${path}?${new URLSearchParams(params)}. Add it to server.ts, and to spends() if it can cost money.`);
}

(globalThis as unknown as { fetch: unknown }).fetch = async (input: string, init: { method?: string; body?: string } = {}) => {
  const url = new URL(String(input), "http://localhost:7171");
  const call: Call = { method: init.method ?? "GET", path: url.pathname, params: Object.fromEntries(url.searchParams), body: init.body ? JSON.parse(init.body) : {} };
  calls.push(call);
  if (gate.wait && gate.holds(call)) await gate.wait;
  let json: unknown;
  try {
    if (url.origin !== "http://localhost:7171") throw new Error(`a request to another site: ${url.href}`);
    json = reply(call);
  } catch (err) {
    unknown.push((err as Error).message);
    throw err;
  }
  const status = (json as { status?: unknown }).status;
  const code = typeof status === "number" ? status : 200;
  // It answers a moment later, as a real one does, so a page can be caught in between.
  requested(1);
  await new Promise((done) => setImmediate(done));
  requested(-1);
  return { ok: code < 400, status: code, json: async () => structuredClone(json) };
};
