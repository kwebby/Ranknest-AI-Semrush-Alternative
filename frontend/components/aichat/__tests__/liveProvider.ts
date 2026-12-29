// Runs the real ChatRunProvider and useAttachments, with React's own state, effects and timing, and no
// browser: they draw nothing on the page, so React only needs a stand-in page to hold them. The server is
// made up too (madeUpServer), so nothing here reaches a network. Used by sending.test.ts.
//
// Deliberately without React's act(): it holds back every redraw until the end, and these tests are about
// what happens in between. Timers run 20 times faster, so the "every few seconds" ones don't slow the tests.
//
// Nothing outlives its test. Closing the app waits until every timer, request and reply stream it started
// has finished, and only then takes the stand-ins away; anything still going by then fails the test. The
// real `fetch` isn't back until the whole suite is over (`finish`). A request that turns up in between is
// refused, and fails the suite.
import * as React from "react";
import { createElement } from "react";
import type { RunEvent, RunEventBody } from "@/lib/ai/agent/protocol";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as any;
// The test runner turns JSX into React.createElement, as render.test.ts says.
g.React = React;

const SPEED = 20;
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, fetch: globalThis.fetch };
const pause = (ms: number) => new Promise<void>((resolve) => real.setTimeout(resolve, ms));

/* ────────────────────────────── what's still going ────────────────────────────── */

type Timer = ReturnType<typeof setTimeout>;
/** The app's timers. */
const timers = new Set<Timer>();
const after = (fn: (...a: unknown[]) => void, ms: number, ...rest: unknown[]): Timer => {
  const timer = real.setTimeout(() => {
    timers.delete(timer);
    fn(...rest);
  }, ms / SPEED);
  timers.add(timer);
  return timer;
};
const cancel = (timer: Timer | undefined) => {
  if (timer !== undefined) timers.delete(timer);
  real.clearTimeout(timer);
};

/** Requests made when no app was open. There should never be any. */
const late: string[] = [];
const refuse = async (input: unknown): Promise<Response> => {
  late.push(String(input));
  throw new Error(`a request after its test had ended: ${String(input)}`);
};

/** Waits until nothing is going, and stays that way while anything that just finished carries on. */
async function quiet(going: () => Record<string, number>, when: string): Promise<void> {
  const isQuiet = () => Object.values(going()).every((n) => n === 0);
  for (let calm = 0, i = 0; calm < 5; i++) {
    if (i > 600) throw new Error(`still going ${when}: ${JSON.stringify(going())}`);
    await pause(4);
    await new Promise((resolve) => setImmediate(resolve));
    calm = isQuiet() ? calm + 1 : 0;
  }
}

/**
 * When the whole suite is over: puts the real `fetch` back, and throws if anything was late. Call it from
 * a test of its own: an error in an `after` hook is printed, but doesn't make the run fail.
 */
export async function finish(): Promise<void> {
  await pause(150);
  g.fetch = real.fetch;
  if (late.length || timers.size) throw new Error(`work after its test had ended: ${timers.size} timers, requests: ${late.join(", ") || "none"}`);
}

/** Time for React to redraw and for anything already under way to finish. */
export async function settle(): Promise<void> {
  // React and promises take turns, not time, so a busy computer can't cut this short.
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
  await pause(15);
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Waits (up to 2 s) until something is true. Fails with `what` if it never is. */
export async function until(is: () => unknown, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (is()) return;
    await pause(10);
  }
  throw new Error(`never happened: ${what}`);
}

/* ────────────────────────────── the page ────────────────────────────── */

/** The few parts of a page React looks at when there's nothing to draw in it. */
function page() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const doc: any = { nodeType: 9, ...listeners, activeElement: null, visibilityState: "hidden" };
  const win: any = { document: doc, event: undefined, ...listeners, HTMLIFrameElement: class {}, getSelection: () => null };
  doc.defaultView = win;
  doc.documentElement = { nodeType: 1, ownerDocument: doc };
  doc.body = doc.documentElement;
  const box: any = { nodeType: 1, tagName: "DIV", nodeName: "DIV", ownerDocument: doc, ...listeners, textContent: "", firstChild: null, namespaceURI: "http://www.w3.org/1999/xhtml" };
  return { doc, win, box };
}

/**
 * Opens the app with `useIt` inside the real provider, on a made-up server. `now()` is whatever `useIt`
 * returned last.
 */
export async function open<T>(useIt: () => T, server: ReturnType<typeof madeUpServer>): Promise<{ now: () => T; close: () => Promise<void> }> {
  const { doc, win, box } = page();
  // Everything the app uses from the page. Other test files set up their own, so theirs come back afterwards.
  const standIns = {
    window: win,
    document: doc,
    setTimeout: (fn: (...a: unknown[]) => void, ms = 0, ...rest: unknown[]) => after(fn, ms, ...rest),
    clearTimeout: cancel,
    requestAnimationFrame: (fn: (time: number) => void) => after(() => fn(performance.now()), 16),
    cancelAnimationFrame: cancel,
  };
  const theirs = Object.keys(standIns).map((name) => [name, name in g, g[name]] as const);
  Object.assign(g, standIns, { fetch: server.fetch });
  const { createRoot } = await import("react-dom/client");
  const { ChatRunProvider } = await import("../ChatRunProvider");
  let latest!: T;
  const Reads = () => {
    latest = useIt();
    return null;
  };
  const root = createRoot(box);
  root.render(createElement(ChatRunProvider, null, createElement(Reads)));
  await until(() => latest !== undefined, "the first draw");
  await settle();
  return {
    now: () => latest,
    close: async () => {
      try {
        // Answers held back by the test arrive, and what they start starts, so closing the page stops it too.
        server.slow = server.busy = false;
        server.release();
        await quiet(() => ({ requests: server.requests }), "before the app closed");
        // One more event for each open reply, so it closes with a frame still to draw, as it can in use.
        for (const run of server.runs.values()) server.say(run, { type: "status", text: "Closing" });
        for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
        root.unmount();
        await quiet(() => ({ requests: server.requests, streams: server.streams, timers: timers.size }), "after the app closed");
      } finally {
        for (const [name, had, was] of theirs) {
          if (had) g[name] = was;
          else delete g[name];
        }
        g.fetch = refuse;
      }
    },
  };
}

/* ────────────────────────────── the server ────────────────────────────── */

interface Run {
  runId: string;
  conversationId: string;
  status: string;
  needsAnswer: boolean;
  events: RunEvent[];
  listeners: Set<() => void>;
  startedAt: string;
}

export interface Start {
  /** The request's body, as sent. */
  body: any;
  conversationId: string;
  runId: string | null;
}

/** A server that starts, lists, streams and stops runs as the real one does (app/api/ai/runs), all in memory. */
export function madeUpServer() {
  const runs = new Map<string, Run>();
  const chats = new Map<string, { id: string; title: string; property: string | null; messages: any[] }>();
  const starts: Start[] = [];
  const cancelled: string[] = [];
  const waiting: (() => void)[] = [];
  let made = 0;
  const server = {
    runs,
    chats,
    starts,
    cancelled,
    /** Requests that haven't been answered, and reply streams that are still open. */
    requests: 0,
    streams: 0,
    /** How many times the list of running chats was asked for. */
    lists: 0,
    /** Starts are done at once, but their answers only arrive on `release()`: a slow connection. */
    slow: false,
    /** Starts aren't even looked at until `release()`. */
    busy: false,
    /** Refuse the next starts like this. Nothing starts. */
    refuse: null as null | { status: number; error: string; message: string },
    /** The site's name in the user's account, or null for General. A chat is saved with it, whatever the page sent. */
    label: "a.example" as string | null,
    /** Starts fail before they get there. */
    down: false,
    release() {
      for (const go of waiting.splice(0)) go();
    },
    saveChat(id: string, messages: any[] = [{ id: `${id}-q`, role: "user", content: `Old question in ${id}`, createdAt: "" }, { id: `${id}-a`, role: "assistant", content: "Old answer", runStatus: "done", createdAt: "" }]) {
      chats.set(id, { id, title: `Chat ${id}`, property: server.label, messages: [...messages] });
    },
    start(conversationId: string, content: string): Run {
      const run: Run = { runId: `run_${++made}`, conversationId, status: "running", needsAnswer: false, events: [], listeners: new Set(), startedAt: new Date(Date.now() + made).toISOString() };
      runs.set(run.runId, run);
      if (!chats.has(conversationId)) server.saveChat(conversationId, []);
      chats.get(conversationId)!.messages.push(
        { id: `${run.runId}-q`, role: "user", content, createdAt: "" },
        { id: `${run.runId}-a`, role: "assistant", content: "", runId: run.runId, runStatus: "running", createdAt: "" },
      );
      server.say(run, { type: "run", status: "running", conversationId });
      return run;
    },
    say(run: Run, body: RunEventBody) {
      run.events.push({ ...body, seq: run.events.length + 1, at: "" } as RunEvent);
      for (const wake of run.listeners) wake();
    },
    /** The run stops to ask before it spends. */
    ask(run: Run) {
      run.status = "waiting";
      run.needsAnswer = true;
      server.say(run, { type: "confirm", confirm: { id: `ask_${run.runId}`, title: "Check rankings", detail: "Costs 1 credit.", spend: "dataforseo" as never, tool: "serp" } });
      server.say(run, { type: "run", status: "waiting", conversationId: run.conversationId });
    },
    finish(run: Run) {
      run.status = "done";
      run.needsAnswer = false;
      const m = chats.get(run.conversationId)!.messages.find((x) => x.runId === run.runId);
      Object.assign(m, { runStatus: "done", content: "Answer" });
      server.say(run, { type: "run", status: "done", conversationId: run.conversationId });
    },
    fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      server.requests++;
      try {
        return await server.answer(input, init);
      } finally {
        server.requests--;
      }
    },
    answer: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input), "http://app.invalid");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/ai/runs" && init?.method === "POST") {
        if (server.down) throw new TypeError("Failed to fetch");
        if (server.busy) await new Promise<void>((go) => waiting.push(go));
        const body = JSON.parse(String(init.body));
        const answer = () => {
          if (server.refuse) {
            starts.push({ body, conversationId: body.conversationId ?? "", runId: null });
            return json({ error: server.refuse.error, message: server.refuse.message }, server.refuse.status);
          }
          const conversationId = body.conversationId ?? `chat_${++made}`;
          const going = [...runs.values()].find((r) => r.conversationId === conversationId && !["done", "cancelled"].includes(r.status));
          if (going) {
            starts.push({ body, conversationId, runId: null });
            return json({ error: "run_active", message: "AI chat is already working on this conversation.", runId: going.runId, conversationId }, 409);
          }
          const run = server.start(conversationId, body.message.content);
          starts.push({ body, conversationId, runId: run.runId });
          return json({ runId: run.runId, conversationId });
        };
        const res = answer();
        if (server.slow) await new Promise<void>((go) => waiting.push(go));
        return res;
      }
      if (url.pathname === "/api/ai/runs") {
        server.lists++;
        const only = url.searchParams.get("conversationId");
        const list = [...runs.values()].filter((r) => (!only || r.conversationId === only) && !["done", "cancelled"].includes(r.status));
        return json({ runs: list.map(({ events, listeners: _, ...r }) => ({ ...r, surface: "chat", updatedAt: r.startedAt, lastSeq: events.length })) });
      }
      const follow = /^\/api\/ai\/runs\/([^/]+)\/events$/.exec(url.pathname);
      if (follow) {
        const run = runs.get(follow[1]);
        if (!run) return json({ error: "not_found" }, 404);
        let sent = Number(url.searchParams.get("after") ?? 0);
        const text = new TextEncoder();
        let over = () => {};
        const body = new ReadableStream({
          start(stream) {
            const wake = () => {
              for (; sent < run.events.length; sent++) stream.enqueue(text.encode(`data: ${JSON.stringify(run.events[sent])}\n\n`));
            };
            run.listeners.add(wake);
            server.streams++;
            over = () => {
              run.listeners.delete(wake);
              server.streams--;
              over = () => {};
            };
            init?.signal?.addEventListener("abort", () => {
              over();
              try {
                stream.error(new DOMException("Aborted", "AbortError"));
              } catch {
                /* already closed */
              }
            });
            wake();
          },
          // The page has read the reply's end, and let go of it.
          cancel: () => over(),
        });
        return new Response(body, { status: 200 });
      }
      const stop = /^\/api\/ai\/runs\/([^/]+)$/.exec(url.pathname);
      if (stop && init?.method === "DELETE") {
        cancelled.push(stop[1]);
        const run = runs.get(stop[1]);
        if (run) run.status = "cancelled";
        return json({ ok: true });
      }
      if (url.pathname === "/api/ai/chat/conversation") {
        const chat = chats.get(url.searchParams.get("id") ?? "");
        return chat ? json({ conversation: { ...chat, messages: [...chat.messages] } }) : json({ error: "not_found" }, 404);
      }
      throw new Error(`not made up: ${init?.method ?? "GET"} ${url.pathname}`);
    },
  };
  return server;
}
