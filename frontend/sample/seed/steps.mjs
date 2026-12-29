// What the filler adds. Each part is a list of steps, done in order; the parts run side by side (fill.mjs).
//
// A step looks before it adds, so running the filler again only adds what's missing. Work from earlier days is asked for
// with `ago`, so the made-up services answer as they would have then, and is then given its date.
import { ApiError, dayAt, localDay, q, sleep } from "./api.mjs";
import { BLOG, BRAND_KIT, CAROUSELS, CHATS, DAY_NOTES, FLOWS, MAIN, QUESTIONS, SCHEDULES, SHOP, TABLES, THUMBNAILS, X_DRAFTS, X_PROFILE, X_SAMPLES, canvas } from "./content.mjs";

const WHERE = { locationName: "United States", languageCode: "en" };
const NAMES = { [MAIN]: "example.com", [SHOP]: "shop.example.com", [BLOG]: "blog.example.com" };
const same = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/* ------------------------------------------------------------------ Search Console: everything else reads it */

export function sites(app, add) {
  return Object.entries(NAMES).map(([property, name]) => add(`Search Console data for ${name}`, async () => {
    const opts = { property }, p = q(property);
    if (!(await app.get(`/api/gsc/reports?property=${p}`, opts)).generatedAt) await app.post("/api/gsc/sync", { property }, opts);
    const { pages } = await app.get(`/api/gsc/indexation?property=${p}`, opts);
    // Some pages are left unchecked, as they are on most real sites.
    const urls = pages.filter((x) => !x.inspectedAt && !x.impressions && !x.url.endsWith("-care")).map((x) => x.url).slice(0, 200);
    if (urls.length) await app.post("/api/gsc/indexation/inspect", { property, urls, max: urls.length }, opts);
  }));
}

/** Two pages that take a while the first time they open, so they're ready when someone does. */
export async function overview(app, add) {
  await add("AI Insights on the Overview", async () => {
    let now = await app.get(`/api/insights?property=${q(MAIN)}`);
    for (const until = Date.now() + 120_000; now.status === "computing" || now.status === "stale"; now = await app.get(`/api/insights/status?property=${q(MAIN)}`)) {
      if (Date.now() > until) throw new Error("they took more than 2 minutes");
      await sleep(500);
    }
    if (now.status !== "ready") throw new Error(now.message ?? `it answered ${now.status}`);
  });
  await add("Bing's numbers", async () => { await app.get(`/api/bing/metrics?property=${q(MAIN)}`); });
}

/* ------------------------------------------------------------------ site audits */

export async function audits(app, add) {
  const plan = [
    ["example.com", MAIN, [38, 24, 10, 2], 100], ["shop.example.com", SHOP, [4], 50],
    // This site has pages outside its sitemap, up to 5 clicks deep.
    ["trailreview.example", null, [11], 40, { crawl: { maxDepth: 5 } }],
  ];
  for (const [domain, siteUrl, days, maxPages, config] of plan) {
    const list = async () => (await app.get(`/api/audit/runs?limit=100&domain=${q(domain)}${siteUrl ? `&siteUrl=${q(siteUrl)}` : ""}`)).runs;
    // They're made oldest first, so the ones already there are the first ones.
    for (const ago of days.slice((await list()).length)) {
      await add(`Audit of ${domain}, ${ago} days ago`, async () => {
        const opts = { property: siteUrl ?? MAIN, ago };
        const { jobId } = await app.post("/api/audit/job", { target: domain, siteUrl, maxPages, ...(config ? { config } : {}) }, opts);
        const { savedId } = await app.finish(() => app.get(`/api/audit/status?id=${q(jobId)}`, opts));
        await app.date("history", savedId, dayAt(ago));
      });
    }
  }
  await add("What to fix first, by AI", async () => {
    const [newest] = (await app.get("/api/audit/runs?limit=100&domain=example.com")).runs;
    if ((await app.get(`/api/audit/runs/${q(newest.id)}`)).analysis) return;
    await app.post("/api/audit/analyze", { report: (await app.get(`/api/history/${q(newest.id)}`)).data.report });
  });
}

/* ------------------------------------------------------------------ keywords, search results, backlinks, domains */

export async function searches(app, add) {
  /** One search, unless it's already saved. `body` and `also` are what its page sends. */
  const search = (label, tool, words, engine, ago, run) => add(label, async () => {
    if ((await app.history(tool)).some((r) => (same(r.query, words) || same(r.title, words)) && (!engine || same(r.engine, engine)))) return;
    await run({ ago });
    if (ago) await app.date("history", await app.newest(tool, words), dayAt(ago, "11:20"));
  });
  for (const [seed, source, ago] of [["hiking boots", "google", 20], ["down jacket", "bing", 13], ["camping stove", "ai", 6], ["trail running shoes", "google", 0]]) {
    await search(`Keywords for "${seed}"`, "keyword", seed, source, ago, async (opts) => {
      const ask = { seed, source, limit: 100, ...WHERE }, { quote } = await app.post("/api/keywords/research", { ...ask, quote: true }, opts);
      await app.post("/api/keywords/research", { ...ask, card: quote.card }, opts);
    });
  }
  for (const [keyword, engine, ago] of [["down vs synthetic jacket", "ai_mode", 15], ["how to waterproof a tent", "youtube", 8], ["best hiking boots", "google", 3], ["best trail running shoes", "google", 0]]) {
    await search(`Search results for "${keyword}"`, "serp", keyword, engine, ago, async (opts) => {
      const report = await app.post("/api/serp", { keyword, engine, ...WHERE }, opts);
      await app.post("/api/serp/analyze", { report }, opts);
    });
  }
  for (const [target, ago] of [["peakgear.example", 11], ["trailreview.example", 5], ["example.com", 0]]) {
    await search(`Backlinks of ${target}`, "backlinks", target, "", ago, (opts) => app.post("/api/backlinks", { target, mode: "domain" }, opts));
    await search(`Rankings of ${target}`, "domain", target, "", ago, (opts) => app.post("/api/domain", { target, ...WHERE }, opts));
  }
  for (const [seed, ago] of [["waterproof tent", 12], ["trail running shoes", 0]]) {
    await search(`Questions people ask AI about "${seed}"`, "promptresearch", seed, "", ago, (opts) => app.post("/api/geo/prompt-research", { seed, ...WHERE }, opts));
  }
}

/* ------------------------------------------------------------------ AI search */

export async function brand(app, add) {
  const reports = [28, 12];
  for (const ago of reports.slice((await app.history("brandperf")).length)) {
    await add(`Brand Performance, ${ago} days ago`, async () => {
      const opts = { ago };
      const { jobId } = await app.post("/api/geo/brand-performance/job", { domain: "example.com", brand: "Example Outdoors", competitors: ["trailreview.example", "peakgear.example"], approved: true, ...WHERE }, opts);
      const { reportId } = await app.finish(() => app.get(`/api/geo/brand-performance/status?id=${q(jobId)}`, opts));
      await app.date("history", reportId, dayAt(ago, "15:40"));
    });
  }
  for (const [prompt, ago] of [[QUESTIONS[0], 9], [QUESTIONS[1], 0]]) {
    await add(`AI answers to "${prompt}"`, async () => {
      if ((await app.history("airesponses")).some((r) => r.query === prompt)) return;
      const opts = { ago };
      const answers = await Promise.all(["chat_gpt", "gemini", "claude", "perplexity", "ai_mode"].map(async (provider) => {
        if (provider === "ai_mode") return (await app.post("/api/geo/ai-responses", { provider, prompt, location: WHERE.locationName, language: WHERE.languageCode }, opts)).answer;
        const { default: model, models } = await app.get(`/api/geo/ai-responses/models?provider=${provider}`, opts);
        return (await app.post("/api/geo/ai-responses", { provider, model: model || models[0].name, prompt, webSearch: true }, opts)).answer;
      }));
      const { analysis } = await app.post("/api/geo/ai-responses/analyze", { prompt, responses: answers.map(({ provider, answer }) => ({ provider, answer })) }, opts);
      const { id } = await app.post("/api/geo/ai-responses/save", { bundle: { prompt, createdAt: new Date().toISOString(), answers, analysis } }, opts);
      if (ago) await app.date("history", id, dayAt(ago, "14:05"));
    });
  }
}

export async function visibility(app, add) {
  const TRACK = `property=${q(MAIN)}`, state = () => app.get(`/api/geo/ai-visibility/track?${TRACK}`);
  await add("AI Visibility's keywords", async () => {
    if (!(await state()).set) await app.post("/api/geo/ai-visibility/track/keywords", { property: MAIN, action: "gsc" });
  });
  for (const ago of [14, 7, 0].slice((await state()).runs.length)) {
    await add(`AI Visibility check, ${ago ? `${ago} days ago` : "today"}`, async () => {
      const opts = { ago }, ask = { property: MAIN, platforms: ["ai_mode", "ai_overview", "chatgpt", "gemini"], selection: { mode: "top", top: 40 }, kind: "all", recheck: true, ...WHERE };
      const { chosen } = await app.post("/api/geo/ai-visibility/track/estimate", ask, opts);
      const { runId } = await app.post("/api/geo/ai-visibility/track/runs", { ...ask, approvedTotal: chosen.estimate.total }, opts);
      await app.finish(async () => (await app.get(`/api/geo/ai-visibility/track/runs/${q(runId)}?${TRACK}`, opts)).run);
      if (ago) await app.date("visibility", runId, dayAt(ago, "08:40"));
    });
  }
  for (const ago of [14, 7, 0].slice((await app.history("aivis")).length)) {
    await add(`AI mentions report, ${ago ? `${ago} days ago` : "today"}`, async () => {
      await app.post("/api/geo/ai-visibility", { brand: "Example Outdoors", domain: "example.com", ...WHERE }, { ago });
      if (ago) await app.date("history", await app.newest("aivis"), dayAt(ago, "09:15"));
    });
  }
  await add("Mentions of the brand in AI answers", async () => {
    const url = "/api/geo/ai-visibility/mentions";
    if ((await app.get(`${url}?${TRACK}`)).last) return;
    const ask = { property: MAIN, brand: "Example Outdoors", rows: 100, platforms: ["chat_gpt", "google"], brands: true, history: true, ...WHERE };
    // With no price approved, it answers with the price.
    const price = await app.post(url, { ...ask, approved: -1 }).then(() => null, (err) => { if (err instanceof ApiError && err.body?.error === "price_changed") return err.body.total; throw err; });
    await app.post(url, { ...ask, approved: price });
  });

  const fan = "/api/geo/query-fan-out", engines = ["chatgpt", "gemini", "perplexity"];
  for (const [keyword, ago] of [["how to waterproof a tent", 10], ["best trail running shoes", 0]]) {
    await add(`Query fan-out for "${keyword}"`, async () => {
      if ((await app.get(`${fan}/history?${TRACK}&keyword=${q(keyword)}`)).rows.length) return;
      const opts = { ago };
      const { quote } = await app.get(`${fan}/answer?${TRACK}&engines=${engines.join(",")}&keyword=${q(keyword)}&locationName=${q(WHERE.locationName)}&languageCode=${WHERE.languageCode}`, opts);
      const { runId } = await app.post(`${fan}/answer`, { property: MAIN, keyword, engines, approvedHigh: quote.high, approvedAi: quote.aiCalls > 0, ...WHERE }, opts);
      if (ago) await app.date("fanout", runId, dayAt(ago, "16:30"));
    });
  }
  await add("The searches AI made", async () => {
    // It's copied from AI Visibility in small steps, as the page does.
    for (let i = 0; i < 400; i++) if ((await app.post(fan, { property: MAIN, action: "backfill" })).backfill.done) return;
    throw new Error("it wasn't finished after 400 steps");
  });
  await add("Content opportunities", async () => {
    const url = `${fan}/opportunities`, read = () => app.get(`${url}?${TRACK}`);
    if (!(await read()).coverage) await app.post(url, { property: MAIN, action: "coverage" });
    const { opportunities, plan } = await read();
    if (!opportunities && plan?.calls > 0) await app.post(url, { property: MAIN, action: "analyze", approvedCalls: plan.calls });
  });
  await add("Pages AI cites, compared with ours", async () => {
    const url = `${fan}/grounding/compare?${TRACK}`, { keywords } = await app.get(url);
    if (keywords.some((k) => k.compared)) return;
    for (const { keyword } of keywords) {
      const { plan } = await app.get(`${url}&keyword=${q(keyword)}`);
      if (plan.cited.length < 2 || !plan.ours) continue;
      const { job } = await app.post(url, { action: "read", keyword, urls: plan.cited.slice(0, 4).map((c) => c.url) });
      const { comparisonId } = await app.finish(async () => (await app.get(`${url}&job=${q(job.id)}`)).job);
      return void (await app.post(url, { action: "report", id: comparisonId, approved: true }));
    }
  });
}

/* ------------------------------------------------------------------ AI Flow, the Planner and the Library */

export async function flows(app, add) {
  const job = async (body, property) => {
    const { jobId } = await app.post("/api/flow/job", { property, ...body }, { property });
    return (await app.finish(() => app.get(`/api/flow/job?jobId=${q(jobId)}`, { property }))).result;
  };
  const known = new Set((await app.get("/api/flow")).flows.map((f) => f.name));
  // The first has everything made by the app itself. The rest are laid out from content.mjs, which is quicker.
  for (const [i, flow] of [...FLOWS.entries()].reverse()) {
    if (known.has(flow.name)) continue;
    await add(`Canvas "${flow.name}"`, async () => {
      const { name, property } = flow, opts = { property }, made = {};
      if (i === 0) {
        [made.digest, made.outline, made.post] = await Promise.all([
          job({ kind: "research", topic: flow.research.topic, depth: "deep", paid: true }, property),
          job({ kind: "outline", topic: flow.piece[2].split("\n")[0].replace(/^# /, "") }, property),
          job({ kind: "repurpose", source: flow.piece[2], formatId: flow.post }, property),
        ]);
      }
      const { flow: { id } } = await app.post("/api/flow", { property, name }, opts);
      await app.put("/api/flow", { id, name, property, ...canvas(flow, made) }, opts);
      await app.date("flow", id, new Date(Date.now() - flow.hours * 3_600_000).toISOString());
    });
  }

  await add("The Planner", async () => {
    const save = async (page, record) => {
      const { ok, rejected } = await app.put("/api/planner", { page, upserts: [record], deletes: [] });
      if (!ok || rejected?.length) throw new Error(rejected?.[0]?.error ?? "the Planner turned it down");
    };
    const month = localDay().slice(0, 7);
    // Notes keep their first day, so a second run on another day doesn't add them again.
    if ((await app.get(`/api/planner?page=${q(`month:${month}`)}`)).items.length) return;
    for (const [name, days, time, color, done, markdown] of DAY_NOTES) {
      const day = localDay(days), page = `day:${day}`, [h, m] = time.split(":").map(Number), id = `${page}:${name}`;
      await save(page, { id, kind: "note", day, data: { type: "note", position: { x: 420, y: 150 + (h + m / 60 - 6) * 56 }, data: { kind: "note", markdown, color, time, done, w: 340, h: 160 } } });
      if (days < 0) await app.date("planner", id, dayAt(1 - days, "08:30"));
    }
    for (const [key, days, kind, dx, dy, data] of MONTH_THINGS) {
      const day = localDay(days), page = `month:${day.slice(0, 7)}`, box = monthBox(day);
      await save(page, { id: `${page}:${key}`, kind, day, data: { type: kind, position: { x: box.x + dx, y: box.y + dy }, data: { kind, ...data } } });
    }
  });
  await add("Tables in the Library", async () => {
    const titles = new Set((await app.get("/api/library?source=library&limit=100")).items.map((x) => x.title));
    for (const [, days, title, headers, rows] of TABLES) {
      if (titles.has(title)) continue;
      const { id } = await app.post("/api/library", { title, siteUrl: MAIN, headers, rows });
      await app.date("library", id, dayAt(days, "14:20"));
    }
  });
}
/** The month page: [name, days from today, kind, its place in the day's box, what it is]. */
const MONTH_THINGS = [
  ["star", 0, "sticker", 212, 168, { emoji: "\u2B50", rotation: -8, w: 56, h: 56 }],
  ["approved", 3, "sticker", 60, 152, { stamp: { label: "APPROVED", color: "#15803d" }, rotation: -6, w: 170, h: 64 }],
  ["goal", 2, "note", 15, 76, { markdown: "**This month:** publish the winter guides", color: "green", w: 250, h: 110 }],
  ["done", -5, "sticker", 55, 110, { stamp: { label: "DONE", color: "#15803d" }, rotation: -5, w: 170, h: 64 }],
];
/** Where a day's box is on its month page (templateFor in lib/planner/types.ts). */
function monthBox(day) {
  const [y, m, d] = day.split("-").map(Number), i = ((new Date(y, m - 1, 1).getDay() + 6) % 7) + d - 1;
  return { x: (i % 7) * (1960 / 7), y: 194 + Math.floor(i / 7) * 230 };
}

/* ------------------------------------------------------------------ Brand Voice, Knowledge Base, llms.txt, links */

export async function knowledge(app, add) {
  await add("Report branding", async () => { if (!(await app.get("/api/reports/brand")).kitSet) await app.post("/api/reports/brand", { kit: BRAND_KIT }); });
  await add("Brand Voice", async () => {
    if ((await app.get(`/api/brand?property=${q(MAIN)}`)).brain) return;
    const { jobId } = await app.post("/api/brand/build", { property: MAIN });
    await app.finish(() => app.get(`/api/brand/build?jobId=${q(jobId)}`));
  });
  await add("Knowledge Base", async () => {
    if ((await app.get(`/api/kb?property=${q(MAIN)}`)).pages) return;
    const { pages } = await app.get(`/api/gsc/indexation?property=${q(MAIN)}`);
    const urls = [...pages].sort((a, b) => b.clicks - a.clicks).slice(0, 40).map((x) => x.url);
    const { jobId } = await app.post("/api/kb/sync", { property: MAIN, sourcesOnly: true, extraUrls: urls, max: urls.length });
    await app.finish(() => app.get(`/api/kb/sync?jobId=${q(jobId)}`));
  });
  for (const [domain, property, sitemapUrl] of [["shop.example.com", SHOP, "https://shop.example.com/sitemap.xml"], ["example.com", MAIN, "https://example.com/sitemap-pages.xml"]]) {
    await add(`llms.txt for ${domain}`, async () => {
      if ((await app.get("/api/llms/saved")).files.some((f) => f.domain === domain)) return;
      const { jobId } = await app.post("/api/llms/generate", { domain, source: "sitemap", siteUrl: property, sitemapUrl, maxPages: 60, useAi: false }, { property });
      await app.finish(() => app.get(`/api/llms/status?id=${q(jobId)}`, { property }));
    });
  }
  const runs = async () => (await app.get(`/api/internal-links/runs?property=${q(MAIN)}`)).runs;
  for (const ago of [16, 2].slice((await runs()).length)) {
    await add(`Internal links, ${ago} days ago`, async () => {
      const opts = { ago }, before = new Set((await runs()).map((r) => r.id));
      const { jobId } = await app.post("/api/internal-links/job", { property: MAIN, source: "gsc" }, opts);
      await app.finish(() => app.get(`/api/internal-links/status?id=${q(jobId)}`, opts));
      const made = (await runs()).find((r) => !before.has(r.id));
      if (made) await app.date("links", made.id, dayAt(ago, "08:15"));
    });
  }
}

/* ------------------------------------------------------------------ carousels and thumbnails */

export async function pictures(app, add) {
  for (const [title, slideCount, ratio, days, topic, colors, count] of CAROUSELS) {
    const write = async () => {
      const { jobId } = await app.post("/api/carousels/job", {
        property: MAIN, title, presetId: "", ratio, slideCount, quality: "medium", source: { kind: "topic", topic },
        brand: { source: "none", colors }, credit: { handle: "", website: "example.com", showOnAll: true },
        approved: { kind: "topic", research: false },
      });
      const job = await app.finish(() => app.get(`/api/carousels/status?id=${q(jobId)}`));
      return job.carouselId ?? job.doc.id;
    };
    await add(`Carousel "${title}"`, async () => {
      const made = (await app.get("/api/carousels/job")).carousels.find((c) => c.title === title);
      if (made?.cover) return;
      const id = made?.id ?? await write();
      for (let slideIndex = 0; slideIndex < count; slideIndex++) await app.post("/api/carousels/image", { id, slideIndex, approved: { model: "gpt-image-2", quality: "medium" } });
      await app.date("carousel", id, dayAt(days, "10:40"));
    });
  }
  for (const [title, days, words, background] of THUMBNAILS) {
    await add(`Thumbnail "${title}"`, async () => {
      const made = (await app.get("/api/thumbs/projects?perPage=100")).projects.find((p) => p.title === title);
      if (made?.variants.length) return;
      const spec = {
        title, templateId: null, persons: [], background: { prompt: background },
        textStyle: { font: "bold", colors: [], position: "center-left", effect: "outline", textCase: "upper", subtitle: words, subtitleFont: "condensed", subtitleEffect: "none", emphasis: [] },
        extras: { accessories: [], stylePreset: "photoreal", screenshots: [], screenshotPosition: "center" },
        variationCount: 2, modelId: "gpt-image-2", provider: "openai", aspectRatio: "16:9",
        matchTemplate: { headline: false, background: false, colors: false, layout: false, people: false }, quality: "medium", resolution: "",
      };
      const { id } = made ?? (await app.post("/api/thumbs/projects", { spec })).project;
      await app.post("/api/thumbs/generate", { id, spec, count: 2, approved: { images: 2, model: spec.modelId } });
      await app.date("thumbnail", id, dayAt(days, "16:10"));
    });
  }
}

/* ------------------------------------------------------------------ AI Chat and schedules */

/** Sends one message as AI Chat's page does, and follows the reply. A card is only approved when it's the one expected. */
async function ask(app, text, { conversationId, plain, approve } = {}) {
  const { runId, conversationId: id } = await app.post("/api/ai/runs", { ...(conversationId ? { conversationId } : {}), message: { content: text }, surface: "chat", property: MAIN, useMemory: false, ...(plain ? { tools: "plain" } : {}) });
  const run = `/api/ai/runs/${q(runId)}`;
  let seen = 0, status = null;
  for (const until = Date.now() + 120_000; !status; ) {
    if (Date.now() > until) throw new Error("the reply took more than 2 minutes");
    const res = await fetch(`${app.base}${run}/events?after=${seen}`, { headers: { cookie: `rn_property=${q(MAIN)}` }, signal: AbortSignal.timeout(until - Date.now()) });
    if (res.status === 204) break;
    if (!res.ok) throw new Error(`the reply answered ${res.status}`);
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of res.body) {
      rest += decoder.decode(chunk, { stream: true });
      for (let i; (i = rest.indexOf("\n\n")) >= 0; rest = rest.slice(i + 2)) {
        const data = rest.slice(0, i).split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue;
        const e = JSON.parse(data.slice(6));
        if (!(e.seq > seen)) continue;
        seen = e.seq;
        if (e.type === "error") throw new Error(e.message);
        if (e.type === "run" && ["done", "error", "cancelled", "interrupted"].includes(e.status)) status = e.status;
        if (e.type === "confirm") await app.post(`${run}/confirm`, { confirmId: e.confirm.id, approve: false });
        if (e.type === "choice") {
          const field = e.choice.fields?.find((f) => f.options?.some((o) => o.id === "approve"));
          const yes = approve && !e.choice.spend && field && e.choice.title === approve;
          await app.post(`${run}/choice`, yes ? { choiceId: e.choice.id, values: Object.fromEntries(e.choice.fields.map((f) => [f.key, f === field ? "approve" : (f.default ?? "")])) } : { choiceId: e.choice.id, cancel: true });
        }
      }
      if (status) break;
    }
  }
  status ??= (await app.get(run)).run?.status;
  if (status !== "done") throw new Error(`the reply ended as ${status}`);
  return id;
}

export async function chats(app, add) {
  /** The saved chat's ID. It's saved again a moment after the reply ends, with a new ID, so this waits until it settles. */
  const savedAs = async (conversationId) => {
    for (let last = null, i = 0; i < 20; i++, await sleep(800)) {
      const id = (await app.history("chat")).find((r) => r.query === conversationId)?.id ?? null;
      if (id && id === last) return id;
      last = id;
    }
    throw new Error("the chat wasn't saved");
  };
  const count = (await app.history("chat")).length;
  for (const [ago, time, messages] of CHATS.slice(count)) {
    await add(`Chat "${messages[0]}"`, async () => {
      let conversationId;
      for (const text of messages) conversationId = await ask(app, text, { conversationId, plain: ago > 0 });
      if (ago) await app.date("history", await savedAs(conversationId), dayAt(ago, time));
    });
  }
  await add("Schedules", async () => {
    if ((await app.get("/api/schedules")).schedules.length) return;
    let conversationId;
    for (const text of SCHEDULES) conversationId = await ask(app, text, { conversationId, approve: "Schedule this for example.com?" });
    if ((await app.get("/api/schedules")).schedules.length < SCHEDULES.length) throw new Error("they weren't all saved");
  });
}

/* ------------------------------------------------------------------ Local business */

export async function local(app, add) {
  const list = async () => (await app.get(`/api/local/businesses?property=${q(MAIN)}`)).businesses;
  // Its listing doesn't name tent rental, so it ranks lower for that.
  const keywords = ["outdoor store", "tent rental"];
  await add("The shop in Austin", async () => {
    if ((await list()).length) return;
    const { places } = await app.buy("/api/local/search", { query: "Example Outdoors Austin", location: "Austin,Texas,United States" });
    const place = places.find((p) => p.name === "Example Outdoors") ?? places[0];
    await app.post("/api/local/businesses", { property: MAIN, place, locationName: "Austin,Texas,United States", keywords });
  });
  const [shop] = await list();
  if (!shop) return;
  const business = shop.id;
  /** Whether a kind of check has been done for it: what the list page shows. */
  const has = async (kind) => !!(await app.get(`/api/local/businesses?property=${q(MAIN)}`)).summaries[business]?.latest[kind];
  const wait = (id) => app.finish(async () => (await app.get(`/api/local/runs/${q(id)}`)).run);

  const scans = [15, 8, 1].flatMap((ago) => keywords.map((keyword) => [ago, keyword]));
  const had = (await app.get(`/api/local/grid?business=${q(business)}`)).runs.length;
  for (const [ago, keyword] of scans.slice(had)) {
    await add(`Map scan for "${keyword}", ${ago === 1 ? "yesterday" : `${ago} days ago`}`, async () => {
      const { run } = await app.buy("/api/local/grid", { business, keyword, size: 7, radiusKm: 5, shape: "square", queue: "live" }, { ago });
      await wait(run.id);
      await app.date("local", run.id, dayAt(ago, "07:45"));
    });
  }
  await add("Google Business Profile", async () => { if (!(await has("info"))) await app.buy("/api/local/info", { business, cid: shop.cid, name: shop.name }); });
  await add("Businesses nearby", async () => { if (!(await has("neighbours"))) await app.buy("/api/local/neighbours", { business, radiusKm: 5 }); });
  await add("Reviews, with a drafted reply", async () => {
    if (await has("reviews")) return;
    const read = () => app.get(`/api/local/reviews?business=${q(business)}`);
    const rivals = (await read()).candidates.slice(0, 2).map((c) => ({ cid: c.cid, mode: "first", depth: 50 }));
    const { run } = await app.buy("/api/local/reviews", { business, own: { mode: "first", depth: 100 }, competitors: rivals, queue: "priority" });
    await wait(run.id);
    const waiting = (await read()).sets.find((x) => x.own)?.reviews.find((r) => r.text && !r.reply);
    if (waiting) await app.post("/api/local/reviews/draft", { business, cid: shop.cid, reviewId: waiting.id });
  });
  await add("What AI recommends nearby", async () => {
    if (await has("ai")) return;
    const { suggestions } = await app.get(`/api/local/ai?business=${q(business)}`);
    const { runId } = await app.buy("/api/local/ai", { business, prompts: suggestions.slice(0, 3), engines: ["chatgpt", "gemini", "perplexity"], mode: "live" });
    await wait(runId);
  });
  await add("Keywords nearby shops rank for", async () => {
    if (await has("gaps")) return;
    const { candidates } = await app.get(`/api/local/gaps?business=${q(business)}`);
    const { runId } = await app.buy("/api/local/gaps", { business, competitors: candidates.map((c) => c.domain).filter(Boolean).slice(0, 2) });
    await wait(runId);
  });
}

/* ------------------------------------------------------------------ X */

export async function x(app, add) {
  await add("X profile and drafts", async () => {
    const { property } = X_PROFILE, p = q(property);
    if ((await app.get(`/api/x/profiles?property=${p}`)).profile) return;
    await app.post("/api/x/profiles", { ...X_PROFILE, onboardingStep: 9, onboardedAt: new Date().toISOString() });
    await app.post("/api/x/samples", { property, texts: X_SAMPLES });
    for (const [days, title, kind, mediaKind, posts, plan] of X_DRAFTS) {
      const scheduledAt = plan && new Date(`${localDay(plan[0])}T${plan[1]}:00`).toISOString();
      const { draft } = await app.post("/api/x/drafts", { property, title, kind, mediaKind, tweets: posts.map((text) => ({ text })), ...(plan ? { status: "scheduled", scheduledAt } : { status: "draft" }) });
      await app.date("x-draft", draft.id, dayAt(days, "18:05"));
    }
  });
}
