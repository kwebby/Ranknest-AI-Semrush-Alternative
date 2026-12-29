// Compare's AI report, through the real route: it's paid for once, and its answer is never lost. A
// cut-off one keeps its whole parts, and finishing it pays only for the rest. Every AI call is counted.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { connectSites, db, scratch } from "./setup";

const analysis = await import("../../grounding/analysis");
const { readJson } = await import("../cutJson");
const reports = await import("../report");
const paid = await import("../paid");
const route = await import("../../../../app/api/geo/query-fan-out/grounding/compare/route");
type Comparison = import("../../grounding/compare").Comparison;

const PROPERTY = "sc-domain:report.example";
const OTHER = "https://report.example/";
connectSites(PROPERTY, OTHER, "sc-domain:rival.example");
const DIR = path.join(scratch, "fanout-paid");
const records = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((n) => n.startsWith("report.") && n.endsWith(".json")) : []);
const moment = (ms = 80) => new Promise((r) => setTimeout(r, ms));

const usual = { complete: analysis.DEFAULT_DEPS.complete, aiConfig: analysis.DEFAULT_DEPS.aiConfig };
after(() => void Object.assign(analysis.DEFAULT_DEPS, usual));
/** The AI model, in both the app's code and the code before. Keeps what's sent. */
function model(reply: (n: number, signal?: AbortSignal) => Promise<string | null>) {
  const sent: string[] = [];
  analysis.DEFAULT_DEPS.aiConfig = async () => ({ provider: "openai", model: "gpt-4o-mini", kind: "api" });
  analysis.DEFAULT_DEPS.complete = async (messages, opts) => {
    sent.push(messages.map((m) => String(m.content)).join("\n"));
    return reply(sent.length, opts.signal);
  };
  return sent;
}

const FULL = { summary: "A summary.", why: ["Why one", "Why two"], lacks: ["Lacks one"], fixes: [{ title: "Fix one", priority: "high", where: "Top", passage: "Text", why: "So" }, { title: "Fix two", priority: "low", where: "End", passage: "Text", why: "So" }], dontCopy: ["Copy one"] };
const WHOLE = JSON.stringify(FULL);
/** Cut in the middle of the second fix. */
const CUT = WHOLE.slice(0, WHOLE.indexOf("Fix two") + 4);

let made = 0;
async function comparison(over: Partial<Comparison> = {}): Promise<Comparison> {
  made += 1;
  const at = new Date(Date.UTC(2026, 10, 1, 0, made)).toISOString();
  const page = (url: string, ours: boolean) => ({ url, ours, platforms: ours ? [] : (["chatgpt"] as never[]), position: ours ? null : 1, ok: true, error: null, renderer: "direct", title: "T", text: "Some text.", facts: null });
  const c = { id: `cmp-${made}`, scope: "report.example", keyword: `keyword ${made}`, key: `keyword ${made}`, fanOut: [], pages: [page("https://report.example/a", true), page("https://rival.example/a", false)], report: null, earlier: null, createdAt: at, updatedAt: at, ...over } as unknown as Comparison;
  await analysis.saveComparison(c);
  return c;
}
const post = (body: Record<string, unknown>, property = PROPERTY, signal?: AbortSignal) => {
  const url = `http://app.test/x?property=${encodeURIComponent(property)}`;
  return Object.assign(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }), { nextUrl: new URL(url) }) as unknown as import("next/server").NextRequest;
};
const get = async (keyword: string, property = PROPERTY) => {
  const url = `http://app.test/x?property=${encodeURIComponent(property)}&keyword=${encodeURIComponent(keyword)}`;
  return (await (await route.GET(Object.assign(new Request(url), { nextUrl: new URL(url) }) as never)).json()) as { last: Comparison | null; ask: { label: string; tokens: number }; kept: { id: string; comparisonId: string; state: string; reply: string }[]; finish: { missing: string[]; tokens: number } | null; card: string };
};
const answer = async (res: Response) => ({ status: res.status, ...((await res.json()) as { comparison?: Comparison; joined?: boolean; error?: string; work?: string; kept?: unknown[]; lose?: { reply?: string } }) });
const buy = async (id: string, more: Record<string, unknown> = {}) => answer(await route.POST(post({ action: "report", id, approved: true, ...more })));
const reportOf = async (c: Comparison) => (await analysis.getComparison(c.scope, c.id))?.report as import("../report").SavedReport | null | undefined;

describe("one report", () => {
  it("is paid for once when two requests for it overlap, and different ones aren't shared", async () => {
    const sent = model(async () => (await moment(), WHOLE));
    const [c, d] = [await comparison(), await comparison()];
    const [a, b, other] = await Promise.all([buy(c.id), buy(c.id), buy(d.id)]);
    assert.equal(sent.length, 2, "one for each comparison");
    assert.deepEqual([a.comparison!.id, b.comparison!.id, other.comparison!.id], [c.id, c.id, d.id]);
    assert.deepEqual([a.joined, b.joined, other.joined].filter(Boolean), [true]);
    assert.equal((await reportOf(c))!.fixes.length, 2);
    assert.deepEqual(records(), []);
  });

  it("opens a report from since the question was shown, instead of paying for it again", async () => {
    const sent = model(async () => WHOLE);
    const c = await comparison();
    const cards = [(await get(c.keyword)).card, (await get(c.keyword)).card];
    await buy(c.id, { card: cards[0] });
    const second = await buy(c.id, { card: cards[1] });
    assert.deepEqual([sent.length, second.joined, second.comparison!.report!.summary], [1, true, "A summary."]);
    paid.forgetPaidMemory();
    assert.deepEqual([(await buy(c.id, { card: cards[1] })).error, sent.length], ["stale", 1]);
  });

  it("is refused when its question showed another AI model, or a smaller size", async () => {
    const sent = model(async () => WHOLE);
    const c = await comparison();
    const { ask } = await get(c.keyword);
    for (const approved of [{ approvedModel: "Claude plan", approvedTokens: ask.tokens }, { approvedModel: ask.label, approvedTokens: ask.tokens - 1 }, { approvedModel: ask.label, approvedTokens: "many" }]) {
      const got = await buy(c.id, approved);
      assert.equal(sent.length, 0);
      assert.equal(got.error, "stale");
    }
    assert.equal((await buy(c.id, { approvedModel: ask.label, approvedTokens: ask.tokens })).status, 200);
    assert.equal(sent.length, 1);
  });

  it("is listed with the property's other kept reports, without loading anything else", async () => {
    model(async () => "Not a report.");
    const c = await comparison();
    await buy(c.id);
    const kept = async (property: string) => {
      const url = `http://app.test/x?property=${encodeURIComponent(property)}&held=1`;
      return (await (await route.GET(Object.assign(new Request(url), { nextUrl: new URL(url) }) as never)).json()) as { kept: { id: string; keyword: string }[]; keywords?: unknown };
    };
    const { kept: mine, keywords } = await kept(PROPERTY);
    assert.deepEqual([mine.map((r) => r.keyword), keywords], [[c.keyword], undefined]);
    assert.deepEqual((await kept(OTHER)).kept, []);
    assert.equal((await answer(await route.POST(post({ action: "discard", work: mine[0].id, confirmed: true })))).status, 200);
  });

  it("is finished and saved when the page that asked is closed", async () => {
    const c = await comparison();
    const leave = new AbortController();
    const sent = model(async (_n, signal) => {
      leave.abort();
      await moment();
      if (signal?.aborted) throw new Error("This operation was aborted");
      return WHOLE;
    });
    await route.POST(post({ action: "report", id: c.id, approved: true }, PROPERTY, leave.signal)).catch(() => undefined);
    assert.equal(sent.length, 1);
    assert.equal((await reportOf(c))?.summary, "A summary.", "it was paid for, so it's there on coming back");
  });

  it("keeps the whole parts of a cut-off answer, and finishing pays only for the rest", async () => {
    const c = await comparison();
    const first = model(async () => CUT);
    const got = await buy(c.id);
    assert.equal(got.status, 200, JSON.stringify(got));
    const saved = (await reportOf(c))!;
    assert.deepEqual([saved.summary, saved.why, saved.fixes.map((f) => f.title), saved.dontCopy, saved.missing], [FULL.summary, FULL.why, ["Fix one"], [], ["fixes", "dontCopy"]]);
    const ask = (await get(c.keyword)).finish!;
    assert.deepEqual(ask.missing, ["fixes", "dontCopy"]);
    assert.ok(ask.tokens > 2500, "its size is shown before it's paid for");
    assert.equal((await answer(await route.POST(post({ action: "finish", id: c.id })))).error, "not_approved");
    assert.equal(first.length, 1);

    const rest = model(async () => (await moment(), JSON.stringify({ fixes: [FULL.fixes[0], FULL.fixes[1]], dontCopy: FULL.dontCopy, summary: "Another summary." })));
    const two = await Promise.all([1, 2].map(async () => answer(await route.POST(post({ action: "finish", id: c.id, approved: true })))));
    assert.equal(rest.length, 1, "one call, even when it's asked twice at once");
    assert.match(rest[0], /with exactly these keys, in the same shape as above: fixes, dontCopy\./);
    assert.equal(two.filter((t) => t.joined).length, 1);
    const done = (await reportOf(c))!;
    assert.deepEqual([done.summary, done.fixes.map((f) => f.title), done.dontCopy, done.missing], [FULL.summary, ["Fix one", "Fix two"], FULL.dontCopy, undefined], "what it had stays, and nothing is there twice");
    // Nothing is missing any more, so another window that asks pays nothing.
    const late = await answer(await route.POST(post({ action: "finish", id: c.id, approved: true })));
    assert.deepEqual([late.status, late.joined, rest.length], [200, true, 1]);
  });

  it("keeps an answer that isn't a report, and doesn't pay for the same report until it's dealt with", async () => {
    const c = await comparison();
    const sent = model(async () => "Sorry, I can't write that.");
    const got = await buy(c.id);
    assert.deepEqual([got.status, got.error, sent.length], [502, "unusable", 1]);
    assert.equal(records().length, 1, "its answer is kept");
    paid.forgetPaidMemory();
    const [kept] = (await get(c.keyword)).kept;
    assert.deepEqual([kept.id, kept.state, kept.reply], [got.work, "unusable", "Sorry, I can't write that."]);
    assert.deepEqual([(await buy(c.id)).error, sent.length], ["waiting", 1]);
    // Another property, even of the same site, can't see, save or discard it.
    for (const property of [OTHER, "sc-domain:rival.example"]) {
      assert.deepEqual((await get(c.keyword, property)).kept, []);
      for (const action of ["save", "discard"]) assert.equal((await answer(await route.POST(post({ action, work: kept.id, confirmed: true }, property)))).error, "unknown_work");
    }
    const asked = await answer(await route.POST(post({ action: "discard", work: kept.id })));
    assert.deepEqual([asked.status, asked.error, asked.lose?.reply], [409, "not_confirmed", "Sorry, I can't write that."]);
    assert.equal(records().length, 1);
    assert.equal((await answer(await route.POST(post({ action: "discard", work: kept.id, confirmed: true })))).status, 200);
    assert.deepEqual([records(), sent.length], [[], 1]);
  });

  it("that couldn't be saved is kept, and saving it again is free and happens once", async () => {
    const c = await comparison();
    const broken = () => db.query("ALTER TABLE grounding_compares RENAME TO grounding_compares_broken");
    const fixed = () => db.query("ALTER TABLE grounding_compares_broken RENAME TO grounding_compares");
    const sent = model(async () => (await broken(), WHOLE));
    let got: Awaited<ReturnType<typeof buy>>;
    try {
      got = await buy(c.id);
    } finally {
      await fixed();
    }
    assert.deepEqual([got.status, got.error], [500, "unsaved"]);
    assert.equal(records().length, 1, "it's kept");
    paid.forgetPaidMemory();
    const [name] = records();
    const record = fs.readFileSync(path.join(DIR, name));
    assert.equal((await get(c.keyword)).kept[0].state, "unsaved");
    const saved = await Promise.all([1, 2].map(async () => answer(await route.POST(post({ action: "save", work: got.work })))));
    assert.deepEqual(saved.map((s) => [s.status, s.comparison?.report?.summary]), [[200, "A summary."], [200, "A summary."]]);
    const updated = (await analysis.getComparison(c.scope, c.id))!.updatedAt;
    // As if the app had stopped just after saving: the record is still there.
    fs.writeFileSync(path.join(DIR, name), record);
    paid.forgetPaidMemory();
    assert.equal((await answer(await route.POST(post({ action: "save", work: got.work })))).status, 200);
    assert.deepEqual([(await analysis.getComparison(c.scope, c.id))!.updatedAt, records(), sent.length], [updated, [], 1], "it was there already, so nothing changed");
  });

  it("isn't lost when its pages were read again so often that its comparison is gone", async () => {
    const c = await comparison();
    let newest!: Comparison;
    const sent = model(async () => {
      for (let i = 0; i < analysis.COMPARES_KEPT; i += 1) newest = await comparison({ keyword: c.keyword, key: c.key });
      return WHOLE;
    });
    const got = await buy(c.id);
    assert.equal(sent.length, 1);
    assert.equal(await analysis.getComparison(c.scope, c.id), null, "its own comparison is gone");
    const now = await analysis.latestComparison(c.scope, c.keyword);
    assert.deepEqual([got.status, now!.id, now!.report, now!.earlier?.report.summary, now!.earlier?.readAt], [200, newest.id, null, "A summary.", c.createdAt], "it's the newest one's report of an earlier reading");

    // The newest reading has its own report by now: that stays, and the paid one is kept to copy.
    const d = await comparison();
    model(async () => {
      for (let i = 0; i < analysis.COMPARES_KEPT; i += 1) await comparison({ keyword: d.keyword, key: d.key, report: { ...FULL, summary: "Its own.", model: "m", createdAt: "2026-11-30T00:00:00.000Z" } as never });
      return WHOLE;
    });
    const kept = await buy(d.id);
    assert.equal(kept.error, "unsaved");
    assert.equal((await analysis.latestComparison(d.scope, d.keyword))!.report!.summary, "Its own.");
    assert.ok((await get(d.keyword)).kept.some((k) => k.id === kept.work && k.reply === WHOLE));
    assert.equal((await answer(await route.POST(post({ action: "discard", work: kept.work, confirmed: true })))).status, 200);
  });

  it("is never bought for a site that isn't named, that's lost, or by an action that isn't known", async () => {
    const c = await comparison();
    const sent = model(async () => WHOLE);
    for (const action of ["report", "finish", "save", "discard", "read"]) {
      const body = { action, id: c.id, work: "x", approved: true, confirmed: true, keyword: c.keyword };
      const url = "http://app.test/x";
      const none = Object.assign(new Request(url, { method: "POST", body: JSON.stringify(body) }), { nextUrl: new URL(url) }) as never;
      assert.equal((await answer(await route.POST(none))).error, "no_property", action);
      assert.equal((await answer(await route.POST(post(body, "sc-domain:lost.example")))).error, "unknown_property", action);
    }
    for (const action of ["REPORT", "buy", "", "write"]) assert.equal((await answer(await route.POST(post({ action, id: c.id, approved: true })))).error, "unknown_action", action);
    assert.equal((await answer(await route.POST(post({ action: "report", id: c.id, approved: true }, "sc-domain:rival.example")))).error, "not_found", "another site's comparison");
    assert.deepEqual([sent.length, await reportOf(c)], [0, null]);
  });
});

describe("an answer that was cut off", () => {
  it("keeps only whole values and whole items, wherever it was cut", () => {
    const tricky = { summary: 'A "quoted" \\ value, with } ] , : in it', why: ["one, two", "thr]ee"], fixes: [{ title: "F1", list: ["a", { b: 1 }] }, { title: "F2", list: [] }], n: 12.5, ok: true, none: null, dontCopy: ["x"] };
    for (const text of [JSON.stringify(tricky), JSON.stringify(tricky, null, 2), `Here it is:\n\`\`\`json\n${JSON.stringify(tricky)}`]) {
      const last = text.lastIndexOf("}");
      for (let cut = 0; cut <= last; cut += 1) {
        const read = readJson(text.slice(0, cut));
        if (!read) continue;
        assert.equal(read.cut, true, `${cut}`);
        for (const [key, value] of Object.entries(read.value)) {
          const whole = (tricky as Record<string, unknown>)[key];
          if (key === read.partial) assert.deepEqual(value, (whole as unknown[]).slice(0, (value as unknown[]).length), `${cut} ${key}`);
          else assert.deepEqual(value, whole, `${cut} ${key}`);
        }
      }
      assert.deepEqual(readJson(text.slice(0, last + 1)), { value: tricky, cut: false, partial: null });
    }
    for (const none of ["", "sorry", "{", "[1, 2]", '{"a"', '{"a": "b', "{]", '{"a":1}}x', null, undefined]) assert.ok(readJson(none) === null || readJson(none)!.cut === false || none === '{"a":1}}x', String(none));
  });

  it("is never taken for a whole report, or a whole one for a cut-off one", () => {
    assert.equal(reports.readReport(WHOLE, "m", reports.REPORT_PARTS)!.missing, undefined);
    assert.equal(reports.readReport("no report", "m", reports.REPORT_PARTS), null);
    for (let cut = 0; cut < WHOLE.length; cut += 1) {
      const read = reports.readReport(WHOLE.slice(0, cut), "m", reports.REPORT_PARTS);
      if (!read) continue;
      // Only the last brace is cut off: every list had ended, so nothing is missing and nothing may be paid for.
      if (cut === WHOLE.length - 1) assert.deepEqual(read, { ...reports.readReport(WHOLE, "m", reports.REPORT_PARTS, read.createdAt) });
      else assert.ok(read.missing?.includes("dontCopy"), `cut at ${cut}: the last list may have had more`);
      for (const fix of read.fixes) assert.ok(fix.title && fix.passage && fix.why, `cut at ${cut}: only whole fixes`);
    }
  });
});
