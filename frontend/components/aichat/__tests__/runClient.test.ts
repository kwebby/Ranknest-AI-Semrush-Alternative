// The browser side of runs (components/aichat/runClient): the SSE parser, following a run across
// drops with ?after=<last seq> and no duplicates, 404 and abort, and the write calls' bodies,
// headers and error words. fetch is a stub; nothing touches the network.
// `node components/aichat/__tests__/run.mjs Client`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const c = await import("../runClient");
type RunEvent = import("@/lib/ai/agent/protocol").RunEvent;

const enc = new TextEncoder();
const frame = (ev: Partial<RunEvent>) => `id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`;
const ev = (seq: number, body: Record<string, unknown>) => ({ seq, at: "2026-10-06T10:00:00Z", ...body }) as RunEvent;

/** A Response whose body arrives in the given chunks (split anywhere), then ends. */
function streamed(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(enc.encode(ch));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
}

type Call = { url: string; init?: RequestInit };
function stubFetch(responses: ((call: Call) => Response | Promise<Response>)[]) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next(call);
  }) as typeof fetch;
  return { f, calls };
}

describe("createSseParser", () => {
  it("joins frames split across chunks and skips pings and other fields", () => {
    const p = c.createSseParser();
    assert.deepEqual(p.push(": ping\n\nid: 1\nda"), []);
    assert.deepEqual(p.push('ta: {"a":1}\n'), []);
    assert.deepEqual(p.push("\nevent: x\ndata: 2\r\n\r\n"), ['{"a":1}', "2"]);
  });

  it("keeps a multi-line data field as one payload", () => {
    const p = c.createSseParser();
    assert.deepEqual(p.push("data: a\ndata: b\n\n"), ["a\nb"]);
  });

  it("reads only well-formed run events", () => {
    assert.equal(c.parseRunEvent("{"), null);
    assert.equal(c.parseRunEvent('{"type":"run"}'), null);
    assert.equal(c.parseRunEvent('{"seq":"1","type":"run"}'), null);
    assert.equal(c.parseRunEvent('{"seq":3,"type":"status","text":"x","at":"t"}')?.seq, 3);
  });
});

describe("followRun", () => {
  it("resumes after the last seq when the stream drops, without repeating or skipping", async () => {
    const { f, calls } = stubFetch([
      () => streamed([frame(ev(1, { type: "run", status: "running", conversationId: "c" })) + frame(ev(2, { type: "content", round: 0, delta: "He" })), frame(ev(3, { type: "content", round: 0, delta: "llo" }))]),
      // The server replays from the start anyway (overlap): 2 and 3 must not be applied twice.
      () => streamed([frame(ev(2, { type: "content", round: 0, delta: "He" })), frame(ev(3, { type: "content", round: 0, delta: "llo" })), frame(ev(4, { type: "run", status: "done", conversationId: "c" }))]),
    ]);
    const seen: number[] = [];
    const out = await c.followRun("r1", { after: 0, signal: new AbortController().signal, onEvent: (e) => seen.push(e.seq), fetch: f, retryMs: [1] });
    assert.deepEqual(seen, [1, 2, 3, 4]);
    assert.deepEqual(out, { kind: "ended", lastSeq: 4 });
    assert.match(calls[0].url, /\/api\/ai\/runs\/r1\/events\?after=0$/);
    assert.match(calls[1].url, /after=3$/);
  });

  it("reconnects after a failed connection and a server error", async () => {
    const { f, calls } = stubFetch([
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => new Response("nope", { status: 500 }),
      () => streamed([frame(ev(5, { type: "run", status: "cancelled", conversationId: "c" }))]),
    ]);
    const seen: number[] = [];
    const out = await c.followRun("r", { after: 4, signal: new AbortController().signal, onEvent: (e) => seen.push(e.seq), fetch: f, retryMs: [1] });
    assert.equal(out.kind, "ended");
    assert.deepEqual(seen, [5]);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((x) => x.url.endsWith("after=4")));
  });

  it("stops on 404: the run is gone, read the saved conversation", async () => {
    const { f } = stubFetch([() => new Response("{}", { status: 404 })]);
    const out = await c.followRun("r", { signal: new AbortController().signal, onEvent: () => {}, fetch: f });
    assert.deepEqual(out, { kind: "gone", lastSeq: 0 });
  });

  it("treats 204 as the end: the follower already has the run's last event", async () => {
    const { f, calls } = stubFetch([() => new Response(null, { status: 204 })]);
    const out = await c.followRun("r", { after: 9, signal: new AbortController().signal, onEvent: () => {}, fetch: f, retryMs: [1] });
    assert.deepEqual(out, { kind: "ended", lastSeq: 9 });
    assert.equal(calls.length, 1);
  });

  it("gives up after too many silent reconnects", async () => {
    const empty = () => streamed([": ping\n\n"]);
    const { f, calls } = stubFetch([empty, empty, empty, empty]);
    const out = await c.followRun("r", { signal: new AbortController().signal, onEvent: () => {}, fetch: f, retryMs: [1], maxReconnects: 2 });
    assert.equal(out.kind, "gone");
    assert.equal(calls.length, 3);
  });

  it("ends quietly when the user moves on (abort)", async () => {
    const ac = new AbortController();
    const { f } = stubFetch([
      () => {
        ac.abort();
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      },
    ]);
    const out = await c.followRun("r", { signal: ac.signal, onEvent: () => {}, fetch: f });
    assert.equal(out.kind, "aborted");
  });
});

describe("writes", () => {
  it("starts a run with a JSON body and returns its ids", async () => {
    const { f, calls } = stubFetch([() => Response.json({ runId: "r1", conversationId: "c1" })]);
    const res = await c.startRun({ message: { content: "Hi" }, surface: "chat" }, f);
    assert.deepEqual(res, { runId: "r1", conversationId: "c1" });
    assert.equal(calls[0].init?.method, "POST");
    assert.equal((calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { message: { content: "Hi" }, surface: "chat" });
  });

  it("words a failed start for the user", async () => {
    const cases: [Response | Error, RegExp][] = [
      [new TypeError("Failed to fetch"), /local server didn't answer/],
      [Response.json({ error: "cross_site" }, { status: 403 }), /didn't come from the app/],
      [new Response("", { status: 409 }), /already working on this conversation/],
      [Response.json({ error: "no_ai", message: "No AI model is set up yet." }, { status: 400 }), /No AI model is set up yet/],
      [Response.json({ error: "x", message: "boom_42" }, { status: 500 }), /couldn't start working on that/],
    ];
    for (const [answer, words] of cases) {
      const { f } = stubFetch([
        () => {
          if (answer instanceof Error) throw answer;
          return answer;
        },
      ]);
      await assert.rejects(c.startRun({ message: { content: "x" }, surface: "chat" }, f), (e: Error) => {
        assert.ok(e instanceof c.RunApiError);
        assert.match(e.message, words);
        return true;
      });
    }
  });

  it("stops with a JSON DELETE (refuseCrossSite needs the type) and treats an ended run as stopped", async () => {
    const { f, calls } = stubFetch([() => new Response(null, { status: 204 }), () => new Response("", { status: 404 })]);
    await c.cancelRun("r 1", f);
    await c.cancelRun("r2", f);
    assert.equal(calls[0].url, "/api/ai/runs/r%201");
    assert.equal(calls[0].init?.method, "DELETE");
    assert.equal((calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json");
  });

  it("answers a confirm with the protocol's body", async () => {
    const { f, calls } = stubFetch([() => Response.json({ ok: true })]);
    await c.answerConfirm("r1", { confirmId: "k1", approve: true }, f);
    assert.equal(calls[0].url, "/api/ai/runs/r1/confirm");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { confirmId: "k1", approve: true });
    assert.equal((calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json");
  });

  it("answers a choice card with the protocol's body, Cancel included, and words a refusal", async () => {
    const { f, calls } = stubFetch([
      () => Response.json({ ok: true }),
      () => Response.json({ ok: true }),
      () => Response.json({ ok: false, error: "bad_values", message: "That choice isn't one of the options shown. Pick again." }, { status: 400 }),
    ]);
    await c.answerChoice("r1", { choiceId: "ch_1", values: { template: "calm", colors: "custom:#111111" } }, f);
    assert.equal(calls[0].url, "/api/ai/runs/r1/choice");
    assert.equal(calls[0].init?.method, "POST");
    assert.equal((calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { choiceId: "ch_1", values: { template: "calm", colors: "custom:#111111" } });
    // Cancel sends no picks, whatever the caller had.
    await c.answerChoice("r1", { choiceId: "ch_1", values: { template: "calm" }, cancel: true }, f);
    assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { choiceId: "ch_1", values: {}, cancel: true });
    await assert.rejects(c.answerChoice("r1", { choiceId: "ch_1", values: { template: "x" } }, f), (e: Error) => {
      assert.ok(e instanceof c.RunApiError);
      assert.equal((e as InstanceType<typeof c.RunApiError>).code, "bad_values");
      assert.match(e.message, /isn't one of the options/);
      return true;
    });
  });

  it("answers an approval card: the edited document and the notes go as typed, whole", async () => {
    const { f, calls } = stubFetch([() => Response.json({ ok: true })]);
    const edited = `# Outline\n\n${"## A section\n- a point\n".repeat(600)}`;
    await c.answerChoice("r1", { choiceId: "ch_ap", values: { edited, decision: "revise", notes: "  Shorter intro\nAdd pricing " } }, f);
    const body = JSON.parse(String(calls[0].init?.body));
    assert.equal(body.values.edited, edited, `${edited.length} characters, not cut`);
    assert.equal(body.values.notes, "  Shorter intro\nAdd pricing ");
    assert.deepEqual(Object.keys(body), ["choiceId", "values"]);
  });

  it("reads which listed run waits for the user", async () => {
    const run = { runId: "r1", conversationId: "c1", surface: "chat", status: "waiting", startedAt: "a", updatedAt: "b", lastSeq: 3, needsAnswer: true };
    const { f } = stubFetch([() => Response.json({ runs: [run] })]);
    assert.deepEqual(await c.activeRuns(null, f), [run]);
  });

  it("lists active runs from either answer shape, dropping finished ones, and survives a dead server", async () => {
    const run = { runId: "r1", conversationId: "c1", surface: "chat", status: "running", startedAt: "a", updatedAt: "b", lastSeq: 3 };
    const done = { ...run, runId: "r2", status: "done" };
    let s = stubFetch([() => Response.json([run, done])]);
    assert.deepEqual((await c.activeRuns(null, s.f)).map((r) => r.runId), ["r1"]);
    s = stubFetch([() => Response.json({ runs: [run] })]);
    assert.deepEqual((await c.activeRuns("c1", s.f)).map((r) => r.runId), ["r1"]);
    assert.match(s.calls[0].url, /active=1&conversationId=c1/);
    s = stubFetch([
      () => {
        throw new TypeError("Failed to fetch");
      },
    ]);
    assert.deepEqual(await c.activeRuns(null, s.f), []);
  });

  it("reads a saved conversation, null when it never was", async () => {
    const { f } = stubFetch([() => Response.json({ conversation: { id: "c1", messages: [] } }), () => Response.json({}, { status: 404 })]);
    assert.equal((await c.fetchConversation("c1", f))?.id, "c1");
    assert.equal(await c.fetchConversation("nope", f), null);
  });
});
