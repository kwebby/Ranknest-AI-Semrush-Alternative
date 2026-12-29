// "Stop stops the wait, not the job". The run puts its Stop signal around every
// tool call as the AMBIENT signal (lib/ai/agent/signal: AsyncLocalStorage), and the DataForSEO client,
// the AI provider and the KB fetch read it — so a job a tool started inherited the call's Stop, and
// pressing Stop during a later job_wait (or the tool's own wait) aborted the job's paid calls mid-way.
// Every tool that starts a job now starts it through kit.startDetached. For each one: start it in a
// run, press Stop during the wait, and the job's stubbed paid call — which reads the ambient signal
// exactly as the DataForSEO client does (signalWith) — is NOT aborted and the job completes. Painting
// a carousel is the call's own work and still stops. A control proves the stub catches the old bug.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ctxFor, reporter, setToolServiceOverrides } from "./harness";
import type { RunChoice, RunConfirm } from "../../agent/protocol";
import type { ToolContext, ToolResult } from "../types";
import type { CarouselJobInput } from "../../../carousels/jobs";
import type { CarouselDoc } from "../../../carousels/types";
import type { LlmsDoc, LlmsJobInput } from "../../../llms/types";

const { runTool } = await import("../registry");
const { startDetached } = await import("../kit");
const { ambientSignal, signalWith, withAmbientSignal } = await import("../../agent/signal");
const { saveLlmsDoc } = await import("../../../llms/store");

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await delay(5);
  }
}

/* ───────────────────────────── a job with a paid call in it ───────────────────────────── */

interface PaidJob {
  id: string;
  state: { id: string; status: "running" | "done" | "error"; phase: string; done: number; total: number; startedAt: number; error?: string; [k: string]: unknown };
  /** The ambient signal where the job was started, and inside its paid call. */
  ambientAtStart: AbortSignal | undefined;
  ambientInCall: AbortSignal | undefined;
  callStarted: boolean;
  aborted: boolean;
  finished: boolean;
}

/**
 * What every start function does: register the job, kick its work off without awaiting it, return the
 * id. The work makes one "paid call" that takes `signalWith(timeout)` like lib/dataforseo/client.ts and
 * lib/ai/provider.ts, and lasts `ms` unless that signal aborts.
 */
function paidJob(id: string, extra: Record<string, unknown> = {}, ms = 150): PaidJob {
  const job: PaidJob = {
    id,
    state: { id, status: "running", phase: "Calling the paid API", done: 0, total: 2, startedAt: Date.now(), ...extra },
    ambientAtStart: ambientSignal(),
    ambientInCall: undefined,
    callStarted: false,
    aborted: false,
    finished: false,
  };
  void (async () => {
    await delay(1);
    const signal = signalWith(AbortSignal.timeout(10_000));
    job.ambientInCall = ambientSignal();
    job.callStarted = true;
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => (clearTimeout(t), reject(new DOMException("The operation was aborted.", "AbortError"))), { once: true });
      });
      job.finished = true;
      Object.assign(job.state, { status: "done", phase: "Complete", done: 2, finishedAt: Date.now() });
    } catch {
      job.aborted = true;
      Object.assign(job.state, { status: "error", error: "aborted", finishedAt: Date.now() });
    }
  })();
  return job;
}

/** The job finished its paid call in full: never aborted, no ambient Stop inside it. */
async function assertCompleted(job: PaidJob | undefined, label: string): Promise<void> {
  assert.ok(job, `${label}: a job was started`);
  await until(() => job!.finished || job!.aborted);
  assert.equal(job!.aborted, false, `${label}: the job's paid call was not aborted by Stop`);
  assert.equal(job!.finished, true, `${label}: the job completed`);
  assert.equal(job!.state.status, "done", `${label}: the job reads done`);
  assert.equal(job!.ambientAtStart, undefined, `${label}: started outside the call's Stop`);
  assert.equal(job!.ambientInCall, undefined, `${label}: its paid call saw no ambient Stop`);
}

const STOPPED = "Stopped.";

/** A run (one Stop for all its calls) whose reporter approves every card and shows choice cards with their defaults. */
function run(over: Partial<ToolContext> = {}) {
  const controller = new AbortController();
  const r = reporter(true);
  const choices: Omit<RunChoice, "id" | "tool">[] = [];
  const report = {
    ...r.report,
    async choose(c: Omit<RunChoice, "id" | "tool">) {
      choices.push(c);
      return { ...Object.fromEntries(c.fields.map((f) => [f.key, f.default])), ...(c.preview ? { decision: "approve" } : {}) };
    },
  };
  const ctx = (more: Partial<ToolContext> = {}) => ctxFor({ report, signal: controller.signal, ...over, ...more });
  return { controller, ctx, confirms: r.log.confirms as Omit<RunConfirm, "id" | "tool">[], choices, stop: () => controller.abort() };
}

/** A tool that returns its jobId at once: Stop is pressed during the job_wait that follows. */
async function stopDuringJobWait(tool: string, args: Record<string, unknown>, kind: string, over: Partial<ToolContext>, jobs: PaidJob[]): Promise<void> {
  const r = run(over);
  const res = await runTool(tool, args, r.ctx());
  const jobId = (res.raw as { jobId?: string } | undefined)?.jobId;
  assert.ok(jobId, `${tool}: started a job (${res.summary.headline})`);
  const wait = runTool("job_wait", { job_id: jobId, kind }, r.ctx());
  await until(() => !!jobs[0]?.callStarted);
  await delay(20);
  r.stop();
  const waited = await wait;
  assert.equal(waited.summary.headline, STOPPED, `${tool}: Stop ended the job_wait`);
  await assertCompleted(jobs[0], tool);
}

/** A tool that waits on its own job inside the call: Stop is pressed during that wait. */
async function stopDuringOwnWait(tool: string, args: Record<string, unknown>, over: Partial<ToolContext>, jobs: PaidJob[]): Promise<ToolResult> {
  const r = run(over);
  const call = runTool(tool, args, r.ctx());
  await until(() => !!jobs[0]?.callStarted);
  await delay(20);
  r.stop();
  const res = await call;
  assert.equal(res.summary.headline, STOPPED, `${tool}: Stop ended the call's wait`);
  await assertCompleted(jobs[0], tool);
  return res;
}

/* ───────────────────────────── the control ───────────────────────────── */

describe("the stub catches the old bug", () => {
  it("a job started inside the call's ambient Stop is aborted by Stop; started through startDetached it is not", async () => {
    const stop = new AbortController();
    const inherited = withAmbientSignal(stop.signal, () => paidJob("control-inherited"));
    const detached = withAmbientSignal(stop.signal, () => startDetached(() => paidJob("control-detached")));
    await until(() => inherited.callStarted && detached.callStarted);
    stop.abort();
    await until(() => (inherited.finished || inherited.aborted) && (detached.finished || detached.aborted));
    assert.equal(inherited.aborted, true, "without startDetached, Stop aborts the job's paid call (the bug)");
    assert.equal(inherited.ambientInCall, stop.signal);
    await assertCompleted(detached, "startDetached");
  });
});

/* ───────────────────────────── per tool ───────────────────────────── */

describe("Stop during the wait never stops the job a tool started", () => {
  it("audit_start (DataForSEO checks) → job_wait → Stop: the crawl's paid calls finish", async () => {
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      hasDataForSeoCredentials: async () => true,
      findRunningAuditJob: () => null,
      pollMs: 5,
      startAuditJob: () => {
        const id = `aaaaaaaa-dddd-4000-8000-00000000000${jobs.length + 1}`;
        jobs.push(paidJob(id, { domain: "kelmio.example", target: "kelmio.example", scope: "kelmio.example" }));
        return id;
      },
      getAuditJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringJobWait("audit_start", {}, "audit", {}, jobs);
  });

  it("llms_txt_generate (AI summaries) → its own wait → Stop: the build's AI calls finish", async () => {
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      aiConfigured: async () => true,
      pollMs: 5,
      startLlmsJob: () => {
        const id = `11111111-dddd-4000-8000-00000000000${jobs.length + 1}`;
        jobs.push(paidJob(id));
        return id;
      },
      getLlmsJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    const r = await stopDuringOwnWait("llms_txt_generate", {}, {}, jobs);
    assert.ok(r);
  });

  it("llms_refresh (saved settings with AI) → its own wait → Stop: the re-sync finishes", async () => {
    const SITE = "sc-domain:detachtest.example";
    const input: LlmsJobInput = { source: "sitemap", domain: "detachtest.example", siteUrl: SITE, sitemapUrl: "https://detachtest.example/sitemap.xml", maxPages: 20, useAi: true, trustTarget: true };
    const doc: LlmsDoc = {
      domain: "detachtest.example",
      source: "sitemap",
      generatedAt: "2026-10-05T09:00:00.000Z",
      totalUrls: 3,
      fetched: 2,
      aiEnhanced: true,
      siteName: "Detach Test",
      summary: "A test site.",
      intro: "",
      sectionOrder: ["Docs"],
      pages: [0, 1].map((i) => ({ url: `https://detachtest.example/p${i}`, title: `P${i}`, description: "", section: "Docs", include: true, optional: false, excerpt: "", wordCount: 100 })),
    };
    await saveLlmsDoc(doc, input, undefined, { scope: "detachtest.example" });
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      llmsEnsureScheduler: () => undefined,
      aiConfigured: async () => true,
      pollMs: 5,
      startLlmsJob: () => {
        const id = `22222222-dddd-4000-8000-00000000000${jobs.length + 1}`;
        jobs.push(paidJob(id));
        return id;
      },
      getLlmsJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringOwnWait("llms_refresh", {}, { siteUrl: SITE, property: "detachtest.example", scope: "detachtest.example" }, jobs);
  });

  it("kb_sync (embeddings) → job_wait → Stop: the sync's embedding calls finish", async () => {
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      kbPropertyFor: async (p: string) => p,
      kbDbReady: async () => true,
      embeddingsConfigured: async () => true,
      kbStats: async () => ({ pages: 12, chunks: 90, tokens: 40_000, lastSync: null }),
      kbLatestSync: () => null,
      pollMs: 5,
      kbStartSync: (property: string) => {
        const id = `kb-detach-${jobs.length + 1}-0000`;
        jobs.push(paidJob(id, { property }));
        return id;
      },
      getKbSyncJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringJobWait("kb_sync", {}, "kb", {}, jobs);
  });

  it("internal_links_start → job_wait → Stop: the analysis finishes", async () => {
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      kbStats: async () => ({ pages: 50, chunks: 1, tokens: 1, lastSync: null }),
      ilFindRunning: () => null,
      pollMs: 5,
      ilStartAnalysis: (property: string, source = "gsc") => {
        const id = `il-detach-${jobs.length + 1}-0000`;
        jobs.push(paidJob(id, { property, source }));
        return id;
      },
      getInternalLinksJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringJobWait("internal_links_start", {}, "internal_links", {}, jobs);
  });

  it("brand_voice_build (AI) → its own wait → Stop: the build's AI call finishes", async () => {
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      aiConfigured: async () => true,
      getBrain: async () => null,
      findRunningBrandJob: () => null,
      pollMs: 5,
      startBrandBuild: (property: string) => {
        const id = `brand-detach-${jobs.length + 1}-0000`;
        jobs.push(paidJob(id, { property }));
        return id;
      },
      getBrandJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringOwnWait("brand_voice_build", {}, {}, jobs);
  });

  it("brand_performance_start (DataForSEO + AI) → job_wait → Stop: the analysis finishes", async () => {
    const HOME = "detach-home.example";
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      hasDataForSeoCredentials: async () => true,
      aiConfigured: async () => true,
      listLocations: async () => ({ countries: [{ name: "United States", code: "2840" }], languages: [{ name: "English", code: "en" }] }),
      pollMs: 5,
      startBrandPerfJob: (o: { domain: string; brand: string }) => {
        const id = `bp-detach-${jobs.length + 1}-0000`;
        jobs.push(paidJob(id, { domain: o.domain, brand: o.brand }));
        return id;
      },
      getBrandPerfJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringJobWait("brand_performance_start", {}, "brandperf", { siteUrl: `sc-domain:${HOME}`, property: HOME, scope: HOME }, jobs);
  });

  it("create_carousel: Stop while the script job writes ends the wait; the script it paid for is still written", async () => {
    const jobs: PaidJob[] = [];
    setToolServiceOverrides({
      aiConfigured: async () => true,
      imageConfigured: async () => false,
      pollMs: 5,
      startCarouselJob: () => {
        const id = `c0ffee00-dddd-4000-8000-00000000000${jobs.length + 1}`;
        jobs.push(paidJob(id, { phase: "Writing slide scripts" }));
        return id;
      },
      getCarouselJob: (id: string) => (jobs.find((j) => j.id === id)?.state ?? null) as never,
    } as never);
    await stopDuringOwnWait("create_carousel", { topic: "site audits" }, {}, jobs);
  });
});

describe("work that belongs to the call still stops with it", () => {
  it("create_carousel painting reads the call's Stop: a Stop mid-painting aborts the slide being painted and paints no more", async () => {
    const DOC = "c0ffee00-dddd-4000-8000-0000000000ff";
    let doc: CarouselDoc | null = null;
    const painted: { index: number; ambient: AbortSignal | undefined }[] = [];
    const r = run();
    const docFor = (input: CarouselJobInput): CarouselDoc => ({
      id: DOC,
      seq: 9,
      property: input.property,
      title: "Site audits in slides",
      presetId: input.presetId,
      ratio: input.ratio,
      slideCount: input.slideCount,
      quality: input.quality,
      source: input.source,
      brand: input.brand,
      credit: input.credit,
      slides: Array.from({ length: input.slideCount }, (_, i) => ({
        id: `s${i}`,
        index: i,
        role: i === 0 ? "hook" : i === input.slideCount - 1 ? "cta" : "body",
        headline: `Slide ${i + 1} headline`,
        body: i === 0 ? "" : `Point ${i + 1}`,
        visual: "bold type",
        imagePrompt: "",
        imageUrl: null,
        status: "draft",
      })),
    });
    const state = { id: "job", status: "running" as "running" | "done", phase: "Writing slide scripts", done: 1, total: 3, startedAt: Date.now(), doc: undefined as CarouselDoc | undefined };
    setToolServiceOverrides({
      aiConfigured: async () => true,
      imageConfigured: async () => true,
      pollMs: 1,
      sleep: async () => void Object.assign(state, { status: "done", phase: "Ready", done: 3, doc }),
      startCarouselJob: (input: CarouselJobInput) => {
        doc = docFor(input);
        return DOC;
      },
      getCarouselJob: () => state as never,
      getCarousel: async () => doc,
      updateCarousel: async (_id: string, patch: Partial<CarouselDoc>) => (doc = { ...doc!, ...patch } as CarouselDoc),
      renderCarouselSlide: async (_id: string, i: number) => {
        const ambient = ambientSignal();
        painted.push({ index: i, ambient });
        if (i === 1) r.stop();
        // A real paint is an image-model call that takes the ambient signal (signalWith).
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 30);
          ambient?.addEventListener("abort", () => (clearTimeout(t), reject(new DOMException("aborted", "AbortError"))), { once: true });
        });
        const slides = doc!.slides.slice();
        slides[i] = { ...slides[i], imageUrl: `/api/carousels/img?name=${i}.png`, status: "ready" };
        doc = { ...doc!, slides };
        return { url: slides[i].imageUrl!, slide: slides[i], doc };
      },
      exportCarouselPdf: async () => assert.fail("no PDF after a Stop"),
    } as never);
    const res = await runTool("create_carousel", { topic: "site audits" }, r.ctx());
    assert.equal(res.summary.headline, STOPPED);
    await delay(60);
    assert.deepEqual(painted.map((p) => p.index), [0, 1], "no slide is painted after the Stop");
    assert.ok(painted[1].ambient, "painting runs inside the call's Stop");
    assert.equal(painted[1].ambient!.aborted, true, "and Stop aborts the paint in flight");
    setToolServiceOverrides(null);
  });
});
