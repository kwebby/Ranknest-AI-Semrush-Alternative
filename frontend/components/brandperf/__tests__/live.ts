// The real page in front of the real routes and job code, for jobs, leaving and chat.test.ts. What's
// paid for is counted (paidStarts), and each analysis ends when a test ends it. No other request is
// allowed. The page's 1.5 s wait between checks only ends on tick(), so a test can catch a run halfway.
// Both only apply inside live(), because the other tests here have a server and timers of their own.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe } from "node:test";
import { createElement } from "react";
import { NextRequest } from "next/server";
import { Page, go, requested, setWide, type Fiber } from "@/components/aivis/__tests__/pageRunner";
// The other tests' server sets fetch when it loads, which must not happen in the middle of these tests:
// Node starts running the first tests while later files are still loading.
import "@/components/airesponses/__tests__/server";
import { paidStarts } from "@/components/airesponses/__tests__/stubs/analysis";
import { cookie } from "@/components/airesponses/__tests__/stubs/headers";
import { history } from "@/components/airesponses/__tests__/stubs/history";
import { pickProperty } from "@/components/airesponses/__tests__/stubs/property";
import { sites } from "@/components/airesponses/__tests__/stubs/sites";

(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle ??= () => ({ fontFamily: "sans-serif", getPropertyValue: () => "" });

const job = await import("@/app/api/geo/brand-performance/job/route");
const status = await import("@/app/api/geo/brand-performance/status/route");
const running = await import("@/app/api/geo/brand-performance/running/route");
const save = await import("@/app/api/geo/brand-performance/save/route");
const { listHistory } = await import("@/components/airesponses/__tests__/stubs/history");
const { BrandPerfView } = await import("@/components/brandperf/BrandPerfView");

export { paidStarts, history, cookie, sites };

const API = "/api/geo/brand-performance";
export interface Asked {
  method: string;
  path: string;
  params: Record<string, string>;
  body: Record<string, unknown> | null;
}
/** Every request, from the page or a test. */
export const asked: Asked[] = [];
export const posts = () => asked.filter((a) => a.method !== "GET");
/** While it's set, the requests it picks wait for it (an answer that's slow to come back). */
export const slow: { wait: Promise<void> | null; picks: (a: Asked) => boolean } = { wait: null, picks: () => false };

/** Asks the real route. `property` undefined leaves it out, as an older page does. */
export async function ask(method: "GET" | "POST", path: string, values: Record<string, unknown> = {}): Promise<{ code: number; json: Record<string, any> }> {
  const url = new URL(`http://localhost:7171${path}`);
  if (method === "GET") for (const [k, v] of Object.entries(values)) if (v !== undefined) url.searchParams.set(k, String(v));
  const call: Asked = { method, path: url.pathname, params: Object.fromEntries(url.searchParams), body: method === "POST" ? (JSON.parse(JSON.stringify(values)) as Record<string, unknown>) : null };
  asked.push(call);
  if (call.path === "/api/history" && method === "GET") return { code: 200, json: { items: await listHistory(call.params.tool, 200) } };
  const handler = method === "POST" ? (call.path === `${API}/job` ? job.POST : call.path === `${API}/save` ? save.POST : null) : call.path === `${API}/job` ? job.GET : call.path === `${API}/status` ? status.GET : call.path === `${API}/running` ? running.GET : null;
  if (!handler) throw new Error(`no test has decided what ${method} ${call.path} costs`);
  const res = await handler(new NextRequest(url, method === "POST" ? { method, body: JSON.stringify(call.body), headers: { "content-type": "application/json" } } : {}));
  return { code: res.status, json: (await res.json()) as Record<string, any> };
}

const liveFetch = async (input: string, init: { method?: string; body?: string } = {}) => {
  const url = new URL(String(input), "http://localhost:7171");
  if (url.origin !== "http://localhost:7171") throw new Error(`a request to another site: ${url.href}`);
  const method = (init.method ?? "GET") as "GET" | "POST";
  const values = method === "POST" ? (JSON.parse(init.body ?? "{}") as Record<string, unknown>) : Object.fromEntries(url.searchParams);
  requested(1);
  let { code, json } = { code: 0, json: {} as Record<string, unknown> };
  try {
    ({ code, json } = await ask(method, url.pathname, values));
  } finally {
    requested(-1);
  }
  // The server has answered, but the page hasn't heard yet.
  if (slow.wait && slow.picks(asked[asked.length - 1])) await slow.wait;
  requested(1);
  await new Promise((done) => setImmediate(done));
  requested(-1);
  return { ok: code < 400, status: code, json: async () => structuredClone(json) };
};

/* ── the wait between checks ── */

const globals = globalThis as unknown as { fetch: unknown; setTimeout: (...a: unknown[]) => unknown };
let checks: (() => void)[] = [];
/** The server's time limits on saving (20 s for a job's own save, 15 s for a later one). */
let limits: (() => void)[] = [];

/** A group of tests that uses all this, and puts everything back afterwards. */
export function live(name: string, tests: () => void): void {
  describe(name, () => {
    let { fetch, setTimeout } = globals;
    before(() => {
      ({ fetch, setTimeout } = globals);
      globals.fetch = liveFetch;
      globals.setTimeout = (fn, ms, ...rest) => {
        const queue = ms === 1500 ? checks : ms === 20_000 || ms === 15_000 ? limits : null;
        if (!queue) return setTimeout(fn, ms, ...rest);
        queue.push(fn as () => void);
        return 0;
      };
    });
    beforeEach(reset);
    after(() => {
      reset();
      Object.assign(globals, { fetch, setTimeout });
    });
    tests();
  });
}

/** The next check of every page that's waiting for one, `times` times. */
export async function tick(pages: Page[], times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    const due = checks;
    checks = [];
    for (const check of due) check();
    for (const page of pages) await page.settle();
  }
}
/** Every time limit on saving passes. */
export async function limitsPass(): Promise<void> {
  const due = limits;
  limits = [];
  for (const limit of due) limit();
  await soon();
}
/** Lets whatever was just finished or failed reach the job. */
export const soon = () => new Promise<void>((done) => setImmediate(() => setImmediate(done)));

/* ── the page ── */

const opened: Page[] = [];
/** Opens the page on a property. Others stay open, as in more tabs. */
export async function openPage(host: string | null = "example.com"): Promise<Page> {
  pickProperty(host);
  setWide(true);
  go(API.replace("/api", ""));
  const page = new Page(createElement(BrandPerfView));
  opened.push(page);
  await page.settle();
  return page;
}

const memory = globalThis as unknown as { __seofyBrandPerfJobs?: unknown; __rnBrandPerfKept?: unknown };
/** The app restarts: what's only in memory is gone, and what's saved or on disk is left. */
export const restartApp = () => {
  delete memory.__seofyBrandPerfJobs;
  delete memory.__rnBrandPerfKept;
};
// These tests delete the folder below, so they only run with a data folder of their own.
assert.ok(path.resolve(String(process.env.SEOFY_DATA_DIR)).startsWith(path.resolve(os.tmpdir()) + path.sep), "the data folder is this run's own temporary one");
/** Where paid reports wait to be saved. */
export const keptFolder = () => path.join(String(process.env.SEOFY_DATA_DIR), "brandperf-unsaved");
export const keptFiles = () => (fs.existsSync(keptFolder()) ? fs.readdirSync(keptFolder()).sort() : []);
/** Another browser, or one whose storage was cleared: it remembers no runs. */
export const forgetRuns = (...hosts: string[]) => {
  for (const host of ["", "example.com", "other.example", ...hosts]) window.localStorage.removeItem(`rn.brandperf.run:${host}`);
};

export function reset(): void {
  for (const page of opened.splice(0)) page.close();
  restartApp();
  if (fs.existsSync(keptFolder())) fs.chmodSync(keptFolder(), 0o700);
  fs.rmSync(keptFolder(), { recursive: true, force: true });
  forgetRuns();
  sites.down = false;
  Object.assign(history, { rows: [], saving: null, looking: null, broken: false, unreadable: null, looks: [], saves: 0 });
  Object.assign(slow, { wait: null, picks: () => false });
  cookie.value = null;
  paidStarts.length = 0;
  asked.length = 0;
  checks = [];
  limits = [];
}

/** A promise that a test finishes by hand. */
export function later(): { wait: Promise<void>; go: () => void } {
  let goOn = () => {};
  const wait = new Promise<void>((done) => (goOn = done));
  return { wait, go: goOn };
}

export const fieldOf = (page: Page, start: string): Fiber => {
  const found = page.all().find((f) => f.type === "input" && String(f.props.placeholder ?? "").startsWith(start));
  assert.ok(found, `the field "${start}" is on the page`);
  return found;
};
export const domainOf = (page: Page) => String(fieldOf(page, "example.com").props.value);
export const brandOf = (page: Page) => String(fieldOf(page, "example brand").props.value);
export const rivalsOf = (page: Page): string[] =>
  page.buttons().map((b) => page.name(b)).filter((name) => name.startsWith("Remove ")).map((name) => name.slice("Remove ".length));
/** The plain price question (not the one about another property's report) is open. */
export const priceAsked = (page: Page): boolean => /Run a new analysis\?.*(There’s no saved report of this yet\.|Re-run doesn’t reuse a saved report\.)/.test(page.text());

/**
 * Presses Analyze (or Re-run), and says yes to the price question if it's asked: every new analysis is
 * only paid for after it. It never answers the one about another property's report. Tests that check
 * the question itself press the buttons on their own.
 */
export async function analyze(page: Page, button: string | RegExp = "Analyze"): Promise<void> {
  await page.press(page.button(button));
  if (priceAsked(page)) await page.press(page.button("Run it"));
}

export async function addRivals(page: Page, names: string[]): Promise<void> {
  for (const name of names) {
    await page.type(fieldOf(page, "add competitor brand"), name);
    await page.key(fieldOf(page, "add competitor brand"), "Enter");
  }
}
export const isRunning = (page: Page): boolean => page.all().some((f) => f.props["aria-label"] === "Analysis in progress");
