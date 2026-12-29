/**
 * The made-up DataForSEO (api.dataforseo.com): every endpoint the app uses, live and queued. This file reads
 * the request, makes the checks DataForSEO makes, and passes it on. The data comes from the files in
 * ./dataforseo.
 */
import { GOOGLE_AI_MODE_PRICE, GOOGLE_AI_OVERVIEW_CHECK_PRICE, GOOGLE_ORGANIC_PRICE, LLM_SCRAPER_PRICE, type DfsQueue } from "@/lib/dataforseo/prices";
import type { SampleRequest, SampleService } from "../types";
import { atDaysAgo } from "../asof";
import { SAMPLE_KEY } from "../world";
import { aiVolume, isProvider, llmResponse, mentions, models, scraped, scraperLanguages } from "./dataforseo/assistants";
import { backlinks } from "./dataforseo/backlinks";
import { bad, envelope, missing, nothingFound, num, ok, refused, sampleError, stamp, str, taskId, wantsError, type Payload, type Sent, type Task } from "./dataforseo/envelope";
import { account, contentAnalysis, lighthouse, trends } from "./dataforseo/extras";
import type { Market } from "./dataforseo/keywords";
import { labs } from "./dataforseo/labs";
import { isLocal, local, LOCAL_QUEUED, localPrice, localProblem, whereOf } from "./dataforseo/local";
import { chatGptPlaces, engineOf, localAiMode, localAnswer, localQuestion } from "./dataforseo/local-ai";
import { AI_LANGUAGES, LANGUAGES, knownLocation, locationName, locations } from "./dataforseo/places";
import * as queue from "./dataforseo/queue";
import { aiMode, amazon, news, organic, videoInfo, videoSubtitles, youtube } from "./dataforseo/serp";
import { isVideoId, services as videos } from "./dataforseo/videos";

/** DataForSEO decodes the keyword: %## becomes a character, and + becomes a space. */
const decoded = (v: unknown): string => {
  const text = str(v);
  try { return decodeURIComponent(text.replace(/\+/g, " ")).trim(); } catch { return text; }
};

/** The market asked for, or the error DataForSEO would give. */
function marketOf(data: Payload): Market | Task {
  const name = str(data.location_name) || (typeof data.location_code === "number" ? (locationName(data.location_code) ?? "?") : "United States");
  if (!knownLocation(name)) return missing(data.location_name ? "location_name" : "location_code");
  const language = str(data.language_code) || "en";
  return { location: name.split(",").pop()!, language };
}

const one = (result: Record<string, unknown> | null, cost: number): Task => (result ? ok([result], cost) : nothingFound(cost));

/** Runs one request. `how` is how it was asked for, which sets its price. Undefined: an endpoint nobody uses. */
async function run(path: string[], data: Payload, how: DfsQueue): Promise<Task | undefined> {
  if (wantsError(data)) return sampleError();
  // Google Maps, Business Listings, Business Info and Reviews: the made-up local world (./dataforseo/local.ts).
  if (isLocal(path)) return local(path, data, how);
  const [area, a, b] = path;
  if (area === "backlinks") return backlinks(a, data);
  if (area === "content_analysis") return contentAnalysis(a, data);
  if (area === "on_page" && a === "lighthouse") return lighthouse(data);
  if (area === "keywords_data" && a === "google_trends") return trends(data);

  const market = marketOf(data);
  if ("code" in market) return market;
  if (area === "dataforseo_labs") return labs(path.slice(1), data, market);
  if (area === "ai_optimization") {
    if (a === "ai_keyword_data") return aiVolume(data, market);
    if (a === "llm_mentions") return mentions(b, data, market);
    // A local question ("best dentist in austin") is answered from the local world; any other from the usual answers.
    if (isProvider(a) && b === "llm_responses") {
      const ask = localQuestion(str(data.user_prompt), data);
      return llmResponse(a, data, ask ? localAnswer(ask, engineOf(a)) : null);
    }
    if ((a === "chat_gpt" || a === "gemini") && b === "llm_scraper") {
      const ask = localQuestion(decoded(data.keyword), data), answer = ask ? localAnswer(ask, engineOf(a)) : null;
      return scraped(a, data, market, LLM_SCRAPER_PRICE[how], answer ? { answer, places: a === "chat_gpt" ? chatGptPlaces(answer) : null } : null);
    }
  }

  const keyword = decoded(data.keyword), depth = num(data.depth, 10);
  if (area === "merchant" && a === "amazon") {
    if (!keyword) return missing("keyword");
    if (!/^[a-z]{2}_[A-Z]{2}$/.test(str(data.language_code))) return missing("language_code");
    return one(await amazon(keyword, { ...market, language: "en" }, depth), 0.003 * Math.ceil(depth / 100));
  }
  if (area !== "serp") return undefined;
  if (a === "youtube" && (b === "video_info" || b === "video_subtitles")) {
    const id = str(data.video_id);
    if (!isVideoId(id)) return missing("video_id");
    return one(b === "video_info" ? videoInfo(id) : videoSubtitles(id), 0.002);
  }
  if (!keyword || keyword.length > 700) return missing("keyword");
  if (a === "youtube") return one(await youtube(keyword, market, num(data.block_depth, 20)), 0.002);
  if (a === "google" && b === "news") return one(news(keyword, market, data), GOOGLE_ORGANIC_PRICE[how] * Math.ceil(Math.max(10, depth) / 10));
  if (a === "google" && b === "ai_mode") {
    if (!AI_LANGUAGES.some(([, code]) => code === market.language)) return missing("language_code");
    if (str(data.location_coordinate)) { const where = whereOf(data, "ai_mode"); if ("code" in where) return where; }
    return one(localAiMode(keyword, data, market) ?? aiMode(keyword, market), GOOGLE_AI_MODE_PRICE[how]);
  }
  if (b === "organic" && ["google", "bing", "yahoo", "baidu"].includes(a)) {
    if (a === "baidu" && !/^zh/.test(market.language)) return missing("language_code");
    if (depth < 1 || depth > 200) return missing("depth");
    const pages = Math.ceil(depth / 10), price = data.load_async_ai_overview === true ? GOOGLE_AI_OVERVIEW_CHECK_PRICE[how] + GOOGLE_ORGANIC_PRICE[how] * (pages - 1) : GOOGLE_ORGANIC_PRICE[how] * pages;
    return one(organic(a, keyword, market, depth), price);
  }
  return undefined;
}

const QUEUED = new Set(["serp/google/organic", "serp/google/ai_mode", "ai_optimization/chat_gpt/llm_scraper", "ai_optimization/gemini/llm_scraper", ...LOCAL_QUEUED]);
const priceOf = (base: string, data: Payload): number => {
  const how: DfsQueue = data.priority === 2 ? "priority" : "standard";
  if (LOCAL_QUEUED.includes(base)) return localPrice(base, data);
  if (base === "serp/google/ai_mode") return GOOGLE_AI_MODE_PRICE[how];
  if (base === "serp/google/organic") return data.load_async_ai_overview === true ? GOOGLE_AI_OVERVIEW_CHECK_PRICE[how] : GOOGLE_ORGANIC_PRICE[how] * Math.ceil(num(data.depth, 10) / 10);
  return LLM_SCRAPER_PRICE[how];
};

function lists(path: string[]): Task | undefined {
  const at = path.join("/"), languages = (list: [string, string][]) => ok(list.map(([language_name, language_code]) => ({ language_name, language_code })), 0);
  if (at === "appendix/user_data") return account();
  if (at === "dataforseo_labs/locations_and_languages") return ok(locations(), 0);
  if (at === "keywords_data/google_ads/languages" || at === "serp/google/languages") return languages(LANGUAGES);
  if (at === "serp/google/locations" || at === "keywords_data/google_ads/locations") return ok(locations().map(({ available_languages: _l, ...l }) => l), 0);
  if (at === "serp/google/ai_mode/languages") return languages(AI_LANGUAGES);
  if (path[0] === "ai_optimization" && path[2] === "llm_scraper" && path[3] === "languages") return ok(scraperLanguages(), 0);
  if (path[0] === "ai_optimization" && path[2] === "llm_responses" && path[3] === "models" && isProvider(path[1])) return ok(models(path[1]), 0);
  return undefined;
}

/** Only the made-up login works, so a real one can never look as if it did. */
function signedIn(req: SampleRequest): boolean {
  const login = Buffer.from(/^Basic (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "", "base64").toString("utf8");
  return login.slice(login.indexOf(":") + 1).startsWith(SAMPLE_KEY);
}

async function handle(req: SampleRequest): Promise<Response | undefined> {
  const path = req.url.pathname.replace(/^\/v3\//, "").split("/").filter(Boolean);
  if (!signedIn(req)) return refused(401, 40100, "You are not Authorized to Access this Resource.");
  const reply = (task: Task, data: Payload = {}): Response => envelope([{ id: taskId(`${path.join("/")}|${JSON.stringify(data)}`), path, data, task }]);

  if (req.method === "GET") {
    const get = path.indexOf("task_get"), isReady = path[path.length - 1] === "tasks_ready";
    if (isReady) {
      const base = path.slice(0, -1).join("/");
      // Business Data lists its finished tasks in one place for all its endpoints, each with the address to collect it from.
      if (base === "business_data" || base.startsWith("business_data/")) {
        const bases = base === "business_data" ? LOCAL_QUEUED.filter((x) => x.startsWith("business_data/")) : [base];
        if (!bases.every((x) => QUEUED.has(x))) return undefined;
        const done = bases.flatMap((x) => queue.ready(x).map((t) => ({ id: t.id, se: x.split("/")[1], se_type: "business_data", function: x.split("/")[2], date_posted: stamp(new Date(t.at)), tag: str(t.data.tag), endpoint: `/v3/${x}/task_get/${t.id}` })));
        return reply({ ...ok(done, 0), result: done.length ? done : null });
      }
      if (!QUEUED.has(base)) return undefined;
      const done = queue.ready(base).map((t) => ({ id: t.id, se: path[1], se_type: path[2], date_posted: stamp(new Date(t.at)), tag: str(t.data.tag), endpoint_regular: null, endpoint_advanced: `/v3/${base}/task_get/advanced/${t.id}`, endpoint_html: null }));
      return reply({ ...ok(done, 0), result: done.length ? done : null });
    }
    if (get > 0) {
      const base = path.slice(0, get).join("/"), id = decodeURIComponent(path[path.length - 1]), task = queue.collect(base, id);
      if (!QUEUED.has(base)) return undefined;
      if (task === null) return envelope([{ id, path, data: {}, task: bad(40400, "Not Found.") }]);
      if (task === "waiting") return envelope([{ id, path, data: {}, task: bad(40602, "Task In Queue.") }]);
      const result = await atDaysAgo(task.ago ?? 0, () => run(base.split("/"), task.data, task.data.priority === 2 ? "priority" : "standard"));
      // Tasks are paid for when they're posted, so collecting one is free.
      return result && envelope([{ id, path, data: task.data, task: { ...result, cost: 0 } }]);
    }
    const list = lists(path);
    return list && reply(list);
  }

  if (req.method !== "POST") return refused(405, 40500, "Method Not Allowed.");
  let body: unknown;
  try { body = JSON.parse(await req.text()); } catch { return refused(200, 40000, "You can set only one task at a time."); }
  const tasks = (Array.isArray(body) ? body : body && typeof body === "object" ? Object.values(body) : []).filter((t): t is Payload => !!t && typeof t === "object" && !Array.isArray(t));
  if (!tasks.length) return refused(200, 40501, "Invalid Field: 'POST Data'.");

  if (path[path.length - 1] === "task_post") {
    const base = path.slice(0, -1).join("/");
    if (!QUEUED.has(base)) return undefined;
    if (tasks.length > 100) return refused(200, 40006, "You can set no more than 100 tasks per POST call.");
    const check = (data: Payload): Task | null => {
      if (wantsError(data)) return sampleError();
      if (LOCAL_QUEUED.includes(base)) return localProblem(base, data);
      if (!decoded(data.keyword)) return missing("keyword");
      const market = marketOf(data);
      return "code" in market ? market : null;
    };
    const problems = tasks.map(check), good = tasks.filter((_, i) => !problems[i]), ids = queue.post(base, good);
    const sent = tasks.map((data, i): Sent => {
      const problem = problems[i];
      return problem ? { id: taskId(`${base}|${JSON.stringify(data)}`), path, data, task: problem } : { id: ids[good.indexOf(data)], path, data, task: { code: 20100, message: "Task Created.", cost: priceOf(base, data), result: null } };
    });
    return envelope(sent);
  }

  // A live call takes one task, and its path ends with /live, sometimes followed by a format.
  const live = path.indexOf("live");
  if (live < 1) return undefined;
  if (tasks.length > 1) return refused(200, 40000, "You can set only one task at a time.");
  const task = await run(path.slice(0, live), tasks[0], "live");
  req.signal?.throwIfAborted();
  return task && reply(task, tasks[0]);
}

/** DataForSEO, and the watch pages and thumbnails of the videos in its results. These come before ../feeds.ts in index.ts, which has the other videos. */
export const services: SampleService[] = [{ name: "DataForSEO", match: (host) => host === "api.dataforseo.com" || host === "sandbox.dataforseo.com", handle }, ...videos];
