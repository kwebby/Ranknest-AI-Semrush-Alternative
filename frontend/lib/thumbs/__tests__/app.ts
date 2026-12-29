// What Thumb AI's tests share: projects on the harness's PGlite, its real routes, and ways to make the
// database or the disk go wrong. Not a test file.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe } from "node:test";
import { NextRequest } from "next/server";
import { db } from "../../ai/tools/__tests__/harness";
import { answerLinks, useProvider } from "../../carousels/__tests__/provider";
import type { ThumbProject, ThumbSpec } from "../types";
import { header } from "./cookies";

const { forgetPaidMemory, paidImagesDir } = await import("../../ai/paid-images");
const { getProject, saveProject } = await import("../projects-store");
const { emptySpec } = await import("../types");
const generateRoute = await import("../../../app/api/thumbs/generate/route");
const variantRoute = await import("../../../app/api/thumbs/variant/route");
const keptRoute = await import("../../../app/api/thumbs/kept/route");

export const SITE = "sc-domain:kelmio.example";
const HOST = "127.0.0.1:7085";
export const data = process.env.SEOFY_DATA_DIR!;

let titles = 0;
export const spec = (over: Partial<ThumbSpec> = {}): ThumbSpec => ({ ...emptySpec(), title: `Headline ${++titles}`, persons: [], ...over });

/** A saved project, as the builder's autosave makes one. */
export async function project(over: Partial<ThumbSpec> = {}): Promise<ThumbProject> {
  const saved = await saveProject({ spec: spec(over) });
  assert.ok(saved, "the project is saved");
  return saved;
}
export const read = async (id: string): Promise<ThumbProject> => {
  const found = await getProject(id);
  assert.ok(found, "the project is still there");
  return found;
};
export const projectCount = async (title: string): Promise<number> =>
  Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM thumb_projects WHERE title = $1", [title])).rows[0].n);

export interface Answer {
  status: number;
  json: {
    project?: ThumbProject;
    projectId?: string;
    partial?: string[];
    problem?: { code: string; message: string; token?: string; started: boolean };
    joined?: boolean;
    error?: string;
    message?: string;
    errors?: string[];
    token?: string;
  };
}
async function post(route: { POST: (req: NextRequest) => Promise<Response> }, body: object): Promise<Answer> {
  const req = new NextRequest(`http://${HOST}/api/thumbs/x`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify(body) });
  const res = await route.POST(req);
  return { status: res.status, json: (await res.json()) as Answer["json"] };
}
/** As the page sends it, after a yes to the price question for exactly this job, unless `approved` says otherwise. */
export const generate = (body: { id?: string | null; spec: ThumbSpec; count?: number; tryAgain?: unknown; approved?: unknown }): Promise<Answer> =>
  post(generateRoute, { approved: { images: Math.min(Math.max(Math.round(Number(body.count ?? 3)) || 1, 1), 6), model: body.spec.modelId }, ...body });
export const regenerate = (body: { spec?: ThumbSpec } & Record<string, unknown>): Promise<Answer> =>
  post(variantRoute, { approved: { images: 1, model: body.spec?.modelId }, ...body });
export const kept = (projectId: string, token: string, action: "save" | "delete"): Promise<Answer> => post(keptRoute, { projectId, token, action });

export interface Waiting {
  token: string;
  state: "kept" | "unsure" | "lost";
  message: string;
}
export async function status(id: string): Promise<{ making: boolean; waiting: Waiting[] | null }> {
  return (await generateRoute.GET(new NextRequest(`http://${HOST}/api/thumbs/generate?id=${id}`))).json();
}
export const waiting = async (id: string): Promise<Waiting[]> => {
  const { waiting: list } = await status(id);
  assert.ok(list, "it could be read");
  return list;
};

export function filesIn(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? filesIn(path.join(dir, f.name)) : [path.join(dir, f.name)]));
}
export const keptFiles = (id: string): string[] => filesIn(path.join(paidImagesDir(), `thumb-${id}`));
export const savedFiles = (token: string): string[] => filesIn(path.join(data, "thumb-files")).filter((f) => f.includes(token));

/** Forgets what's only in memory, as closing the app does, and whatever was running. */
export function restart(): void {
  forgetPaidMemory();
  (globalThis as { __ranknestThumbRuns?: { running: Set<unknown> } }).__ranknestThumbRuns?.running.clear();
}

const undo: (() => void)[] = [];
export const putBack = (): void => {
  for (const fix of undo.splice(0).reverse()) fix();
};
/** Registers how to put something back at the end of the test, or at putBack. */
export const later = (fix: () => void): void => void undo.push(fix);

/** Runs in place of each matching query. Call `run` to make the real one. */
export function onQuery(match: RegExp, instead: (run: () => Promise<unknown>) => Promise<unknown>): void {
  const target = db as unknown as { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  const real = target.query;
  target.query = (sql, params) => (match.test(sql) ? instead(() => real(sql, params)) : real(sql, params));
  later(() => {
    target.query = real;
  });
}
export const VARIANT_SAVE = /^\s*(INSERT INTO|UPDATE) thumb_variants/;
export const savesFail = (): void => onQuery(VARIANT_SAVE, () => Promise.reject(new Error("the database is busy")));

/** A group of tests with the made-up provider, for one site, that leaves nothing behind. */
export function suite(name: string, tests: () => void): void {
  describe(name, () => {
    useProvider();
    afterEach(() => {
      putBack();
      restart();
      answerLinks(null);
      header.selected = null;
      fs.rmSync(path.join(data, "paid-images"), { recursive: true, force: true });
    });
    tests();
  });
}
