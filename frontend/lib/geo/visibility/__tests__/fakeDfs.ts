// A simulated DataForSEO queue for the runner tests: task_post / tasks_ready / task_get over the
// four queued platforms, answering with made-up sample responses (./fixtures, lib/serp's for AI
// Mode) whose sources are swapped for a scripted scenario per keyword — so a test knows which
// keyword cites the user, which only names them, which cites a competitor, which has no answer.
import { madeUp } from "./setup";
import type { DfsTaskEnvelope, DfsQueueTransport, DfsReadyTask } from "../../../dataforseo/tasks";

export type Platform = "ai_mode" | "ai_overview" | "chatgpt" | "gemini";

export interface Scenario {
  /** Cited domains in order (the user's included where it is cited). */
  cite: string[];
  /** The answer's text (the user is "mentioned" when it names the brand). */
  text: string;
  /** No AI answer at all (AI Mode 40102; no AI Overview item; an empty ChatGPT/Gemini answer). */
  none?: boolean;
  fanOut?: string[];
  /** The user's organic rank (AI Overviews check). */
  rank?: number;
}

const platformOf = (path: string): Platform =>
  path.includes("/ai_mode/") ? "ai_mode" : path.includes("/organic/") ? "ai_overview" : path.includes("/chat_gpt/") ? "chatgpt" : "gemini";

const PRICE: Record<Platform, number> = { ai_mode: 0.0012, ai_overview: 0.0012, chatgpt: 0.0012, gemini: 0.0012 };

const src = (domain: string, i: number) => ({ domain, url: `https://${domain}/page-${i + 1}`, title: `${domain} page`, source: domain });

/** The platform's documented task_get result, with the scenario's sources and text in place. */
function resultFor(platform: Platform, keyword: string, s: Scenario): unknown {
  if (platform === "ai_mode") {
    const r = (madeUp<{ tasks: { result: Record<string, unknown>[] }[] }>("serp:ai-mode-task-get-advanced").tasks[0].result[0]) as Record<string, unknown>;
    const item = (r.items as Record<string, unknown>[])[0];
    item.markdown = s.text;
    item.items = [];
    item.references = s.cite.map((d, i) => ({ type: "ai_overview_reference", ...src(d, i), text: "…" }));
    return { ...r, keyword };
  }
  if (platform === "ai_overview") {
    const r = madeUp<{ tasks: { result: Record<string, unknown>[] }[] }>("organic-task-get-advanced").tasks[0].result[0];
    const items = r.items as Record<string, unknown>[];
    const ao = items.find((i) => i.type === "ai_overview")!;
    const organic = items.find((i) => i.type === "organic")!;
    ao.markdown = s.text;
    ao.items = [];
    ao.references = s.cite.map((d, i) => ({ type: "ai_overview_reference", ...src(d, i) }));
    const organicItems = [1, 2, 3].map((rank) => ({ ...organic, rank_group: rank, domain: `rival${rank}.com`, url: `https://rival${rank}.com/` }));
    if (s.rank) organicItems[Math.min(2, s.rank - 1)] = { ...organic, rank_group: s.rank, domain: "www.kelmio.example", url: "https://www.kelmio.example/guide" };
    r.items = s.none ? organicItems : [ao, ...organicItems];
    return { ...r, keyword };
  }
  const name = platform === "chatgpt" ? "chatgpt-scraper-task-get-advanced" : "gemini-scraper-task-get-advanced";
  const r = madeUp<{ tasks: { result: Record<string, unknown>[] }[] }>(name).tasks[0].result[0];
  if (s.none) return { ...r, keyword, markdown: "", sources: [], items: [], fan_out_queries: [], brand_entities: [] };
  return {
    ...r,
    keyword,
    markdown: s.text,
    items: [],
    sources: s.cite.map((d, i) => ({ type: platform === "chatgpt" ? "chat_gpt_source" : "gemini_source", ...src(d, i) })),
    ...(platform === "chatgpt" ? { fan_out_queries: s.fanOut ?? [], brand_entities: [] } : {}),
  };
}

interface Task {
  id: string;
  platform: Platform;
  keyword: string;
  tag: string | null;
  postedAt: number;
  collected: boolean;
}

export class FakeDfs implements DfsQueueTransport {
  tasks = new Map<string, Task>();
  posts: { path: string; count: number }[] = [];
  gets = 0;
  tick = 0;
  /** tasks_ready shows a task this many rounds after it was posted. */
  delay = 1;
  /** Keywords whose task_post answer is a per-task error (not charged). */
  rejectPost = new Set<string>();
  /** Keywords whose task_get answers a task error (charged at post, failed). */
  failGet = new Set<string>();
  /** Throw (no answer) on the Nth POST after setting its tasks — a dropped connection. */
  dropPostAt = -1;
  /** tasks_ready returns nothing (DataForSEO busy, or listing other tasks). */
  readyBlocked = false;
  constructor(public scenario: (platform: Platform, keyword: string) => Scenario) {}

  private n = 0;
  async post(path: string, payloads: Record<string, unknown>[]): Promise<DfsTaskEnvelope[]> {
    const platform = platformOf(path);
    this.posts.push({ path, count: payloads.length });
    if (payloads.length > 100) throw new Error("dataforseo 40006: too many tasks");
    const out: DfsTaskEnvelope[] = payloads.map((p) => {
      const keyword = decodeURIComponent(String(p.keyword).replace(/%2B/g, "+"));
      const tag = typeof p.tag === "string" ? p.tag : null;
      if (this.rejectPost.has(keyword)) return { id: `rej-${++this.n}`, statusCode: 40501, statusMessage: "Invalid Field: 'keyword'.", cost: 0, tag, result: null };
      const id = `task-${platform}-${++this.n}`;
      this.tasks.set(id, { id, platform, keyword, tag, postedAt: this.tick, collected: false });
      return { id, statusCode: 20100, statusMessage: "Task Created.", cost: PRICE[platform], tag, result: null };
    });
    if (this.posts.length - 1 === this.dropPostAt) throw new Error("fetch failed: socket hang up");
    return out;
  }

  async ready(path: string): Promise<DfsReadyTask[]> {
    this.tick++;
    if (this.readyBlocked) return [];
    const platform = platformOf(path);
    return [...this.tasks.values()]
      .filter((t) => t.platform === platform && !t.collected && this.tick - t.postedAt >= this.delay)
      .slice(0, 1000)
      .map((t) => ({ id: t.id, tag: t.tag, datePosted: null }));
  }

  async get(path: string): Promise<DfsTaskEnvelope> {
    this.gets++;
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    const task = this.tasks.get(id);
    if (!task) return { id, statusCode: 40400, statusMessage: "Not Found.", cost: 0, tag: null, result: null };
    if (this.tick - task.postedAt < this.delay) return { id, statusCode: 40602, statusMessage: "Task In Queue.", cost: 0, tag: task.tag, result: null };
    task.collected = true;
    if (this.failGet.has(task.keyword)) return { id, statusCode: 40501, statusMessage: "Invalid Field.", cost: 0, tag: task.tag, result: null };
    const s = this.scenario(task.platform, task.keyword);
    if (s.none && task.platform === "ai_mode") return { id, statusCode: 40102, statusMessage: "No Search Results.", cost: 0, tag: task.tag, result: null };
    return { id, statusCode: 20000, statusMessage: "Ok.", cost: 0, tag: task.tag, result: [resultFor(task.platform, task.keyword, s)] };
  }
}

/**
 * The default scenario: keyword "kw <n>" — n % 4 == 0 cites kelmio.example at position (n % 3) + 1,
 * 1 names Kelmio without citing it, 2 cites competitors only, 3 has no answer. Competitors are
 * rival.com (always) and other.org (every other keyword).
 */
export function defaultScenario(_platform: Platform, keyword: string): Scenario {
  const n = Number(/(\d+)/.exec(keyword)?.[1] ?? 0);
  const rivals = ["rival.com", ...(n % 2 ? ["other.org"] : [])];
  switch (n % 4) {
    case 0: {
      const cite = [...rivals];
      cite.splice(Math.min(n % 3, cite.length), 0, "kelmio.example");
      return { cite, text: `An answer about ${keyword}.`, fanOut: [`${keyword} guide`, "seo basics"], rank: 2 };
    }
    case 1:
      return { cite: rivals, text: `Tools like Kelmio help with ${keyword}.`, fanOut: ["seo basics"], rank: 5 };
    case 2:
      return { cite: rivals, text: `Some answer about ${keyword}.`, rank: 3 };
    default:
      return { cite: [], text: "", none: true };
  }
}
