// A made-up image provider for the tests that count paid images (paint-once.test.ts and page.test.ts
// here, and AI chat's lib/ai/tools/__tests__/paint-once.test.ts). Not a test file: run.mjs only runs
// *.test.ts.
//
// Every paid image call is counted and stays open until the test answers it by hand, so two
// requests really overlap and nothing waits on a timer: a test waits for the nth paid call
// (`call(n)`), for something to end after exactly n of them (`only(n, …)`), or for a database
// answer it is holding back (`holdReads`). A paid call too many, or one that never comes, fails the
// test that expected otherwise instead of leaving it (and every test after it) waiting.
//
// Nothing may reach a real service, with any key. A key set here is also read by whatever else is
// running: saving an image makes the Brain ask for an embedding. So the made-up keys only exist
// while `fetch` is the guard below (`useProvider`), and a test that finds it is not fails before it
// starts. The guard lets only this machine through, never the app's ports or the crawler's. Nothing
// puts the real `fetch` back, even at the end: whatever read a key earlier can still send its request.
import assert from "node:assert/strict";
import { after, before } from "node:test";

export interface PaidCall {
  /** 1 for the first paid call. */
  n: number;
  url: string;
  prompt: string;
  /** The headline it was asked to draw: which slide it is. */
  headline: string;
  /** How many reference images came with it. */
  references: number;
  /** Answer with an image: PNG, unless it says which. */
  finish(image?: string): void;
  /** Answer with a link to the image, as some OpenRouter models do. */
  finishWithLink(link: string): void;
  /** Answer with the provider's own error. */
  refuse(status: number, message: string): void;
  /** No answer at all: the connection failed, or its time limit passed. */
  drop(error: Error): void;
}

type AppFetch = (path: string, init: RequestInit) => Promise<Response> | null;

const OPENAI = /^https:\/\/api\.openai\.com\/v1\/images\/(generations|edits)$/;
const OPENROUTER = /^https:\/\/openrouter\.ai\/api\/v1\/images$/;
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost):(?!7171\b|8800\b)\d+\//;

const PNG = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");

/** The calls being counted now; one per process, because `fetch` is. */
let current: { calls: PaidCall[]; arrived: Map<number, (() => void)[]>; app: AppFetch } | null = null;
/** `fetch` as it was when this file loaded, for this machine only. */
const unguarded: typeof fetch = globalThis.fetch;

const guard = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = input instanceof Request ? input.url : String(input);
  if (LOCAL.test(url)) return unguarded(input, init);
  if (current && url.startsWith("/")) {
    const answer = current.app(url, init);
    if (answer) return answer;
  }
  if (current && (OPENAI.test(url) || OPENROUTER.test(url))) return paidCall(current, url, init);
  const linked = current ? links?.(url) : null;
  if (linked) return linked;
  return new Response("no network in tests", { status: 503 });
}) as typeof fetch;

/** Answers the links that made-up images come as. They're free downloads, so they aren't counted as paid. */
let links: ((url: string) => Promise<Response> | null) | null = null;
export function answerLinks(answer: typeof links): void {
  links = answer;
}

function paidCall(state: NonNullable<typeof current>, url: string, init: RequestInit): Promise<Response> {
  const body = init.body;
  const json = typeof body === "string" ? (JSON.parse(body) as { prompt: string; input_references?: unknown[] }) : null;
  const prompt = json ? json.prompt : String((body as FormData).get("prompt"));
  const references = json ? (json.input_references?.length ?? 0) : (body as FormData).getAll("image[]").length;
  return new Promise<Response>((resolve, reject) => {
    const n = state.calls.length + 1;
    state.calls.push({
      n,
      url,
      prompt,
      headline: prompt.match(/HEADLINE: "([^"]*)"/)?.[1] ?? "",
      references,
      finish: (image = PNG) => resolve(Response.json({ data: [{ b64_json: image, media_type: "image/png" }] })),
      finishWithLink: (link) => resolve(Response.json({ data: [{ url: link, media_type: "image/png" }] })),
      refuse: (status, message) => resolve(Response.json({ error: { message } }, { status })),
      drop: reject,
    });
    for (const arrived of state.arrived.get(n) ?? []) arrived();
  });
}

export interface Provider {
  /** Every paid call so far, in order. */
  readonly calls: PaidCall[];
  /** The nth paid call, once it is made. With `run`, the work that makes it: fails if that ends without it. */
  call(n: number, run?: Promise<unknown>): Promise<PaidCall>;
  /**
   * What `run` answers, when there have been exactly `n` paid calls by then. It is raced against
   * one more, so without the lock or the check a test fails on its count instead of waiting for an
   * answer that only comes once the extra call is finished.
   */
  only<T>(n: number, run: Promise<T>, message?: string): Promise<T>;
  /** What was painted, by headline, in order. */
  painted(): string[];
}

/** Start counting paid calls again from none. `app` answers the page's own requests ("/api/…"). */
export function imageProvider(app: AppFetch = () => null): Provider {
  assert.equal(globalThis.fetch, guard, "call useProvider() in this describe(): fetch is not guarded, so a paid call could be real");
  const state = { calls: [] as PaidCall[], arrived: new Map<number, (() => void)[]>(), app };
  current = state;
  const painted = () => state.calls.map((c) => c.headline);
  const arrival = (n: number): Promise<void> =>
    state.calls.length >= n
      ? Promise.resolve()
      : new Promise<void>((resolve) => state.arrived.set(n, [...(state.arrived.get(n) ?? []), resolve]));
  return {
    calls: state.calls,
    async call(n, run) {
      await Promise.race([arrival(n), ...(run ? [run] : [])]);
      assert.ok(state.calls.length >= n, `it ended before paid call ${n}; so far: ${painted().join(", ") || "none"}`);
      return state.calls[n - 1];
    },
    async only(n, run, message) {
      // A refusal is an answer too: it is the caller's to look at, after the count.
      await Promise.race([run.catch(() => undefined), arrival(n + 1)]);
      assert.equal(state.calls.length, n, `${message ? `${message}. ` : ""}Paid for: ${painted().join(", ") || "nothing"}`);
      return run;
    },
    painted,
  };
}

/**
 * The guard and the made-up keys, for one group of tests: call it first inside its describe().
 *
 * Never at the top of a file. The runners load every file into one process, where a top-level
 * before() runs ahead of all their tests. The keys would be set for tests that expect none.
 */
export function useProvider(): void {
  before(() => {
    globalThis.fetch = guard;
    process.env.OPENAI_API_KEY = "made-up-openai-key";
    process.env.OPENROUTER_API_KEY = "made-up-openrouter-key";
  });
  after(async () => {
    const { settleBeforeForget } = await import("../../brain/activity");
    await settleBeforeForget();
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    // Whatever read a key before that line still meets the guard, which stays.
    await new Promise((resolve) => setImmediate(resolve));
    current = null;
    links = null;
  });
}

export interface HeldReads {
  /** Resolves when this many reads are being held. */
  reached: Promise<void>;
  /** Let them all answer, with what they read when they ran. */
  release(): void;
}

/**
 * Hold back the answers to the next `count` reads of one carousel. Each has run (its answer is what
 * was saved then); whoever asked just does not get it until `release`. That is how a slow read is
 * overtaken by another request's save, on purpose and every time.
 */
export async function holdReads(count: number): Promise<HeldReads> {
  const { pg } = await import("../../db/pg");
  const db = await pg();
  assert.ok(db, "the scratch database opens");
  const query = db.query;
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const all = new Promise<void>((resolve) => (reached = resolve));
  let held = 0;
  db.query = (async (text: string, params?: unknown[]) => {
    const answer = await query(text, params);
    if (held < count && /^SELECT \* FROM carousels WHERE (id|seq) = \$1$/.test(text)) {
      if (++held === count) {
        db.query = query;
        reached();
      }
      await released;
    }
    return answer;
  }) as typeof db.query;
  return { reached: all, release };
}
