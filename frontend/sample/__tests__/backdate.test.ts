import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/sample-history/route";
import { pg } from "@/lib/db/pg";
import { listRuns } from "@/lib/internal-links/store";
import { MOST_DAYS_AGO } from "../asof";
import { backdate, KINDS, LONGEST_DAYS, MOST_DAYS, MOST_ITEMS, type Refused } from "../backdate";

const DAY = 86_400_000, MIN = 60_000;
const iso = (at: number) => new Date(at).toISOString(), ago = (days: number, plus = 0) => iso(Date.now() - days * DAY + plus);
const db = (await pg())!;
await listRuns(); // the app makes this table the first time it's used
const rowOf = async (table: string, id: string) => (await db.query<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id::text = $1`, [id])).rows[0];
const at = (v: unknown) => new Date(v as string).getTime();

async function call(body: unknown, o: { headers?: Record<string, string>; url?: string; raw?: string } = {}) {
  const url = o.url ?? "http://localhost:7172/api/sample-history";
  const res = await POST(new NextRequest(url, { method: "POST", headers: { host: new URL(url).host, "content-type": "application/json", ...o.headers }, body: o.raw ?? JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as { error?: string; message?: string; items?: { id: string; from: string; to: string; changed: boolean }[] } };
}
const move = (...items: object[]) => call({ items });
async function history(tool: string, data: object, when = Date.now()) {
  const id = randomUUID();
  await db.query("INSERT INTO history (id, tool, query, title, data, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6::timestamptz)", [id, tool, `${tool}-${id}`, `A ${tool}`, JSON.stringify(data), iso(when)]);
  return id;
}

process.env.RANKNEST_SAMPLE = "1";

test("every table and column it may touch is really there, with the right type", async () => {
  const { rows } = await db.query<{ t: string; c: string; type: string }>("SELECT table_name AS t, column_name AS c, data_type AS type FROM information_schema.columns");
  const type = (t: string, c: string) => rows.find((r) => r.t === t && r.c === c)?.type;
  for (const [name, kind] of Object.entries(KINDS) as [string, { table: string; id: string; date: string; also: readonly string[]; json?: { column: string }; linked?: readonly { table: string; key: string; dates: readonly string[]; json?: { column: string } }[] }][]) {
    assert.equal(type(kind.table, "id"), kind.id, `${name}: ${kind.table}.id`);
    for (const c of [kind.date, ...kind.also]) assert.equal(type(kind.table, c), "timestamp with time zone", `${kind.table}.${c}`);
    if (kind.json) assert.equal(type(kind.table, kind.json.column), "jsonb");
    for (const l of kind.linked ?? []) {
      assert.ok(type(l.table, l.key), `${l.table}.${l.key}`);
      for (const c of l.dates) assert.equal(type(l.table, c), "timestamp with time zone", `${l.table}.${c}`);
      if (l.json) assert.equal(type(l.table, l.json.column), "jsonb");
    }
  }
});

test("outside demo mode it doesn't exist", async () => {
  const id = await history("audit", {});
  for (const value of [undefined, "0", "true", ""]) {
    if (value === undefined) delete process.env.RANKNEST_SAMPLE; else process.env.RANKNEST_SAMPLE = value;
    assert.equal((await move({ kind: "history", id, at: ago(3) })).status, 404, String(value));
  }
  process.env.RANKNEST_SAMPLE = "1";
  assert.ok(Date.now() - at((await rowOf("history", id)).created_at) < MIN);
});

test("another site, another address, or anything but JSON is refused", async () => {
  const id = await history("audit", {}), item = { items: [{ kind: "history", id, at: ago(3) }] };
  const others: Record<string, string>[] = [{ origin: "https://attacker.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "http://localhost:3000" }];
  for (const headers of others) assert.equal((await call(item, { headers })).status, 403, JSON.stringify(headers));
  assert.equal((await call(item, { url: "http://attacker.example/api/sample-history" })).status, 403);
  assert.equal((await call(item, { headers: { "content-type": "text/plain" } })).status, 403);
  assert.equal((await call(null, { raw: "{not json" })).status, 400);
  assert.equal((await call(null, { raw: JSON.stringify({ items: [], x: "y".repeat(300_000) }) })).status, 413);
  // It's refused as another site's request before anything else is looked at.
  delete process.env.RANKNEST_SAMPLE;
  assert.equal((await call(item, { headers: { origin: "https://attacker.example" } })).status, 403);
  process.env.RANKNEST_SAMPLE = "1";
  assert.ok(Date.now() - at((await rowOf("history", id)).created_at) < MIN);
});

test("requests that aren't exactly right are refused, and change nothing", async () => {
  const id = await history("audit", { report: { generatedAt: iso(Date.now()) } }), good = { kind: "history", id, at: ago(5) }, before = JSON.stringify(await rowOf("history", id));
  const refused: [string, unknown, number, string][] = [
    ["no items", {}, 400, "bad_request"], ["an empty list", { items: [] }, 400, "bad_request"], ["a list by itself", [good], 400, "bad_request"], ["something extra", { items: [good], table: "flows" }, 400, "bad_request"],
    ["too many", { items: Array.from({ length: MOST_ITEMS + 1 }, () => ({ ...good, id: randomUUID() })) }, 400, "bad_request"], ["not an object", { items: ["x"] }, 400, "bad_request"],
    ["naming a table", { items: [{ ...good, table: "flows" }] }, 400, "bad_request"], ["naming a column", { items: [{ ...good, column: "title" }] }, 400, "bad_request"], ["naming a field", { items: [{ ...good, data: { title: "x" } }] }, 400, "bad_request"],
    ["an unknown kind", { items: [{ ...good, kind: "kb_pages" }] }, 400, "bad_kind"], ["a kind that's SQL", { items: [{ ...good, kind: "history; DROP TABLE history" }] }, 400, "bad_kind"],
    ...["constructor", "__proto__", "toString"].map((kind): [string, unknown, number, string] => [kind, { items: [{ ...good, kind }] }, 400, "bad_kind"]),
    ["an ID that isn't one", { items: [{ kind: "flow", id: "1 OR 1=1", at: ago(5) }] }, 400, "bad_id"], ["no ID", { items: [{ ...good, id: "" }] }, 400, "bad_id"], ["an ID that's a number", { items: [{ ...good, id: 7 }] }, 400, "bad_id"],
    ["an ID that's SQL", { items: [{ ...good, id: "' OR '1'='1" }] }, 404, "not_found"], ["a wildcard", { items: [{ ...good, id: "%" }] }, 404, "not_found"], ["the same item twice", { items: [good, good] }, 400, "twice"],
    ["the future", { items: [{ ...good, at: ago(0, 5 * MIN) }] }, 400, "future"], ["too long ago", { items: [{ ...good, at: ago(LONGEST_DAYS + 1) }] }, 400, "too_old"],
    ...["2026-02-30T10:00:00Z", "2026-11-28", "yesterday", "2026-11-28T09:07:00+05:30", "now()", "", null, 1764320820000].map((bad): [string, unknown, number, string] => [`the date ${bad}`, { items: [{ ...good, at: bad }] }, 400, "bad_date"]),
    ["last on something that isn't in the Brain", { items: [{ ...good, last: ago(4) }] }, 400, "bad_request"], ["a Brain item with no last", { items: [{ kind: "brain", id: "x", at: ago(4) }] }, 400, "bad_date"],
    ["last seen before first seen", { items: [{ kind: "brain", id: "x", at: ago(4), last: ago(5) }] }, 400, "order"],
  ];
  for (const [what, body, status, code] of refused) {
    const r = await call(body);
    assert.deepEqual([r.status, r.json.error], [status, code], what);
  }
  assert.equal(JSON.stringify(await rowOf("history", id)), before);
});

test("if any item doesn't exist, none of them change", async () => {
  const a = await history("audit", {}), b = await history("domain", {}), before = [await rowOf("history", a), await rowOf("history", b)];
  const r = await move({ kind: "history", id: a, at: ago(9) }, { kind: "history", id: randomUUID(), at: ago(8) }, { kind: "history", id: b, at: ago(7) });
  assert.deepEqual([r.status, r.json.error], [404, "not_found"]);
  assert.deepEqual([await rowOf("history", a), await rowOf("history", b)], before);
  // A problem found partway through undoes the items before it too.
  const other = await history("something-else", {});
  assert.deepEqual([(await move({ kind: "history", id: a, at: ago(9) }, { kind: "history", id: other, at: ago(3) })).json.error], ["bad_tool"]);
  assert.deepEqual(await rowOf("history", a), before[0]);
});

test("only the dates change, saved dates agree, and asking again changes nothing", async () => {
  const made = Date.now(), saved: Record<string, object> = {
    audit: { report: { generatedAt: iso(made), target: "example.com", siteHealth: 76 } }, keyword: { generatedAt: iso(made), rows: [{ keyword: "tent", volume: 10 }] }, brandperf: { report: { generatedAt: iso(made), months: ["2026-11"] } },
    aivis: { bundle: { generatedAt: iso(made) } }, airesponses: { bundle: { createdAt: iso(made), prompt: "p" } }, llms: { doc: { generatedAt: iso(made), text: "# A" } }, promptresearch: { research: { generatedAt: iso(made) } },
    serp: { report: { generatedAt: iso(made) } }, domain: { overview: { generatedAt: iso(made) } }, backlinks: { overview: { generatedAt: iso(made) } },
  };
  for (const [tool, data] of Object.entries(saved)) {
    const id = await history(tool, data, made + 2000), to = ago(12), before = await rowOf("history", id), r = await move({ kind: "history", id, at: to });
    assert.equal(r.status, 200, tool);
    assert.deepEqual([r.json.items![0].to, r.json.items![0].changed], [to, true]);
    const after = await rowOf("history", id);
    assert.equal(at(after.created_at), Date.parse(to));
    for (const column of Object.keys(before)) if (!["created_at", "data", "meta"].includes(column)) assert.deepEqual(after[column], before[column], `${tool}.${column}`);
    // The saved date moves by the same amount, so it's still two seconds before the item's own. Nothing else in it changes.
    const was = JSON.stringify(before.data), now = JSON.stringify(after.data);
    assert.equal(now, was.replaceAll(iso(made), iso(Date.parse(to) - 2000)), tool);
    const again = await move({ kind: "history", id, at: to });
    assert.equal(again.json.items![0].changed, false);
    assert.deepEqual(await rowOf("history", id), after);
  }
});

test("a chat moves with its messages and runs, which must stay inside it and in order", async () => {
  const end = Date.now() - MIN, start = end - 10 * MIN;
  const chat = (times: number[]) => ({ conversation: { id: "c", title: "T", createdAt: iso(start), updatedAt: iso(end), messages: times.map((t, i) => ({ id: String(i), role: i % 2 ? "assistant" : "user", content: "Hi", createdAt: iso(t) })) } });
  const id = await history("chat", chat([start, start + MIN, end]), end), query = `chat-${id}`;
  await db.query("INSERT INTO chat_runs (id, conversation_id, status, started_at, updated_at) VALUES ($1,$2,'done',$3::timestamptz,$4::timestamptz)", [`run-${id}`, query, iso(start), iso(end)]);
  assert.equal((await move({ kind: "history", id, at: ago(6) })).status, 200);
  const row = await rowOf("history", id), c = (row.data as ReturnType<typeof chat>).conversation, run = await rowOf("chat_runs", `run-${id}`);
  const times = c.messages.map((m) => Date.parse(m.createdAt));
  assert.ok(times.every((t, i) => t >= Date.parse(c.createdAt) && t <= Date.parse(c.updatedAt) && (!i || t >= times[i - 1])));
  assert.equal(times[2] - times[0], 10 * MIN);
  assert.ok(at(run.started_at) === Date.parse(c.createdAt) && at(run.updated_at) === at(row.created_at));
  for (const bad of [[start + 2 * MIN, start + MIN, end], [start - MIN, end], [start, end + MIN]]) {
    const other = await history("chat", chat(bad), end);
    assert.equal((await move({ kind: "history", id: other, at: ago(6) })).json.error, "order");
  }
});

test("a visibility run moves with its checks, and not while it's running", async () => {
  const start = Date.now() - 30 * MIN, id = randomUUID(), add = (runId: string, finished: string | null) => db.query("INSERT INTO aivis_runs (id, set_id, target, status, created_at, updated_at, finished_at) VALUES ($1,'s','example.com',$5,$2::timestamptz,$3::timestamptz,$4::timestamptz)", [runId, iso(start), iso(start + 9 * MIN), finished, finished ? "done" : "running"]);
  await add(id, iso(start + 9 * MIN));
  await db.query("INSERT INTO aivis_checks (run_id, platform, key, status, posted_at, done_at) VALUES ($1,'chatgpt','a','done',$2::timestamptz,$3::timestamptz), ($1,'chatgpt','b','pending',NULL,NULL)", [id, iso(start + MIN), iso(start + 8 * MIN)]);
  assert.equal((await move({ kind: "visibility", id, at: ago(14) })).status, 200);
  const run = await rowOf("aivis_runs", id), checks = (await db.query<Record<string, unknown>>("SELECT * FROM aivis_checks WHERE run_id=$1 ORDER BY key", [id])).rows;
  const order = [run.created_at, checks[0].posted_at, checks[0].done_at, run.finished_at].map(at);
  assert.deepEqual(order.map((t) => Math.round((t - order[0]) / MIN)), [0, 1, 8, 9]);
  assert.deepEqual([checks[1].posted_at, checks[1].done_at], [null, null]);
  const running = randomUUID();
  await add(running, null);
  assert.deepEqual((({ status, json }) => [status, json.error])(await move({ kind: "visibility", id: running, at: ago(3) })), [409, "not_done"]);
});

test("related dates can't end up in the future or too long ago", async () => {
  const id = randomUUID();
  await db.query("INSERT INTO flows (id, name, created_at, updated_at) VALUES ($1::uuid,'F',$2::timestamptz,$3::timestamptz)", [id, ago(10), ago(1)]);
  const before = await rowOf("flows", id);
  // Its last edit came 9 days after it was made, so it can't have been made 5 days ago.
  assert.equal((await move({ kind: "flow", id, at: ago(5) })).json.error, "future");
  assert.deepEqual(await rowOf("flows", id), before);
  const old = await history("chat", { conversation: { createdAt: ago(40), updatedAt: ago(1), messages: [] } }, Date.now() - DAY);
  // Its first message came 39 days before its last, which would be 189 days ago.
  assert.equal((await move({ kind: "history", id: old, at: ago(150) })).json.error, "too_old");
  assert.equal((await move({ kind: "flow", id, at: ago(30) })).status, 200);
  const after = await rowOf("flows", id);
  assert.equal(Math.round((at(after.updated_at) - at(after.created_at)) / DAY), 9);
});

test("a fan-out run moves with its answers, and its searches take their dates from them", async () => {
  const early = randomUUID(), late = randomUUID(), now = Date.now() - MIN;
  for (const id of [early, late]) {
    await db.query("INSERT INTO fanout_runs (id, scope, kw_key, keyword, data, created_at) VALUES ($1,'t','k','k','{}'::jsonb,$2::timestamptz)", [id, iso(now)]);
    await db.query("INSERT INTO fanout_answers (id, scope, kw_key, keyword, engine, data, created_at, run_id) VALUES ($1,'t','k','k','chatgpt',$2::jsonb,$3::timestamptz,$4)", [`a-${id}`, JSON.stringify({ createdAt: iso(now), text: "Same" }), iso(now), id]);
  }
  const search = (q: string, srcs: string[]) => db.query("INSERT INTO fanout_queries (scope, qkey, query, engine, kw_key, keyword, srcs, first_seen, last_seen) VALUES ('t',$1,$1,'chatgpt','k','k',$2::text[],$3::timestamptz,$3::timestamptz)", [q, srcs, iso(now)]);
  await search("both", [`a-${early}`, `a-${late}`]);
  await search("elsewhere too", [`a-${early}`, "check:1"]);
  await search("by run", [early]);
  assert.equal((await move({ kind: "fanout", id: early, at: ago(20) }, { kind: "fanout", id: late, at: ago(4) })).status, 200);
  const answer = await rowOf("fanout_answers", `a-${early}`);
  assert.deepEqual([at(answer.created_at), (answer.data as { text: string }).text], [Date.parse((answer.data as { createdAt: string }).createdAt), "Same"]);
  const seen = async (q: string) => (await db.query<Record<string, unknown>>("SELECT * FROM fanout_queries WHERE qkey=$1", [q])).rows.map((r) => [Math.round((Date.now() - at(r.first_seen)) / DAY), Math.round((Date.now() - at(r.last_seen)) / DAY)])[0];
  assert.deepEqual([await seen("both"), await seen("elsewhere too"), await seen("by run")], [[20, 4], [20, 0], [20, 20]]);
});

test("thumbnails, links, grounding, X and the Brain", async () => {
  const thumb = randomUUID(), links = randomUUID(), now = Date.now() - MIN;
  await db.query("INSERT INTO thumb_projects (id, title, created_at, updated_at) VALUES ($1::uuid,'T',$2::timestamptz,$2::timestamptz)", [thumb, iso(now)]);
  await db.query("INSERT INTO thumb_variants (project_id, created_at) VALUES ($1::uuid,$2::timestamptz)", [thumb, iso(now + 5000)]);
  await db.query("INSERT INTO il_runs (id, property, map, created_at) VALUES ($1::uuid,'p',$2::jsonb,$3::timestamptz)", [links, JSON.stringify({ generatedAt: iso(now), pages: [1] }), iso(now)]);
  assert.equal((await move({ kind: "thumbnail", id: thumb, at: ago(8) }, { kind: "links", id: links, at: ago(9) })).status, 200);
  const variant = (await db.query<Record<string, unknown>>("SELECT * FROM thumb_variants WHERE project_id=$1::uuid", [thumb])).rows[0];
  assert.equal(at(variant.created_at) - at((await rowOf("thumb_projects", thumb)).created_at), 5000);
  const il = await rowOf("il_runs", links);
  assert.deepEqual([Date.parse((il.map as { generatedAt: string }).generatedAt), (il.map as { pages: number[] }).pages], [at(il.created_at), [1]]);

  for (const id of ["n1", "n2"]) await db.query("INSERT INTO brain_nodes (id, kind, label, scope, meta) VALUES ($1,'page',$1,'t','{}'::jsonb)", [id]);
  await db.query("INSERT INTO brain_edges (source, target, kind) VALUES ('n1','n2','mentions')");
  const touched = at((await rowOf("brain_nodes", "n1")).touched_at);
  assert.equal((await move({ kind: "brain", id: "n1", at: ago(30), last: ago(2) }, { kind: "brain", id: "n2", at: ago(10), last: ago(10) })).status, 200);
  const node = await rowOf("brain_nodes", "n1"), edge = (await db.query<Record<string, unknown>>("SELECT * FROM brain_edges WHERE source='n1'")).rows[0];
  assert.deepEqual([node.created_at, node.last_seen_at].map((d) => Math.round((Date.now() - at(d)) / DAY)), [30, 2]);
  assert.equal(at(edge.created_at), at((await rowOf("brain_nodes", "n2")).created_at), "the link is as new as the newer of its two ends");
  assert.equal(at(node.touched_at), touched, "when the Brain really wrote it stays the same");
});

test("only saved results and Brain items can go back past 90 days, and nothing can go back past 183", async () => {
  assert.deepEqual([MOST_DAYS, LONGEST_DAYS], [90, 183]);
  assert.equal(MOST_DAYS_AGO, LONGEST_DAYS, "a result can be asked for as far back as it can be dated");
  const further = (Object.entries(KINDS) as [string, { days?: number }][]).filter(([, k]) => k.days !== undefined);
  assert.deepEqual(further.map(([name, k]) => [name, k.days]).sort(), [["brain", 183], ["history", 183]]);
  const kinds = Object.entries(KINDS) as [string, { last?: boolean; off?: string }][], two = kinds.filter(([, k]) => k.last).map(([name]) => name);
  assert.deepEqual(two.sort(), ["brain", "x-tracker"]);
  assert.deepEqual(kinds.filter(([, k]) => k.off).map(([name, k]) => [name, k.off]), [["x-tracker", "enabled"]]);
  // These are refused before the database is read, so the IDs don't need to exist. In range, they'd be "not found".
  const result = async (kind: string, days: number, last = days) => (await move({ kind, id: randomUUID(), at: ago(days), ...(two.includes(kind) ? { last: ago(last) } : {}) })).json.error;
  for (const kind of Object.keys(KINDS)) {
    const most = kind === "brain" || kind === "history" ? 183 : 90;
    assert.equal(await result(kind, most - 0.01), "not_found", `${kind}: just inside ${most} days`);
    assert.equal(await result(kind, most + 0.01), "too_old", `${kind}: just outside ${most} days`);
    assert.equal((await move({ kind, id: randomUUID(), at: ago(0, 5 * MIN), ...(two.includes(kind) ? { last: ago(0, 5 * MIN) } : {}) })).json.error, "future", `${kind}: in the future`);
  }
  // Last seen has the same limits as first seen, and can't come before it.
  assert.equal((await move({ kind: "brain", id: "x", at: ago(150), last: ago(0, 5 * MIN) })).json.error, "future");
  assert.equal(await result("brain", 150, 151), "order");
  const id = await history("keyword", { generatedAt: iso(Date.now()) });
  assert.equal((await move({ kind: "history", id, at: ago(150) })).status, 200);
  assert.equal(Math.round((Date.now() - at((await rowOf("history", id)).created_at)) / DAY), 150);
});

test("a Brain item's own kind can't be named, and neither can anything in it but its dates", async () => {
  const good = { kind: "brain", id: "any", at: ago(150), last: ago(100) };
  for (const kind of ["topic", "term", "page", "site", "prompt", "brand", "property", "brain_nodes", "brain_edges", "brain_ingested", "brain_prefs", "Brain", "brain ", "x_trackers", "x-trackers", "tracker", "x_drafts", "x-chat", "x-asset", "x-post"]) {
    assert.equal((await move({ ...good, kind })).json.error, "bad_kind", kind);
  }
  for (const field of ["label", "summary", "hits", "weight", "scope", "property", "href", "ref", "meta", "embedding", "touched_at", "created_at", "last_seen_at", "source", "target", "edges", "days"]) {
    assert.equal((await move({ ...good, [field]: "x" })).json.error, "bad_request", field);
  }
});

test("dating topics, pages, sites, prompts, brands and runs changes their dates and nothing else", async () => {
  const kinds = ["term", "page", "site", "prompt", "brand", "property", "account", "keyword", "report"], made = Date.now() - MIN;
  for (const [i, kind] of kinds.entries()) {
    await db.query(
      `INSERT INTO brain_nodes (id, scope, kind, label, summary, ref, href, property, weight, hits, meta, created_at, last_seen_at)
       VALUES ($1,'dates',$2,$1,'A summary','ref','https://example.com/','sc-domain:example.com',$3,$4,$5::jsonb,$6::timestamptz,$6::timestamptz)`,
      [`dates::${kind}`, kind, 1 + i / 10, 3 + i, JSON.stringify({ volume: 90 + i, when: iso(made), ...(kind === "report" ? { generatedAt: iso(made) } : {}) }), iso(made)],
    );
  }
  const run = "dates::keyword";
  for (const kind of kinds.filter((k) => k !== "keyword")) await db.query("INSERT INTO brain_edges (source, target, kind, weight, created_at) VALUES ($1,$2,'mentions',2.5,$3::timestamptz)", [run, `dates::${kind}`, iso(made)]);
  const read = async () => ({
    nodes: (await db.query<Record<string, unknown>>("SELECT * FROM brain_nodes WHERE scope='dates' ORDER BY id")).rows,
    edges: (await db.query<Record<string, unknown>>("SELECT * FROM brain_edges WHERE source=$1 ORDER BY target", [run])).rows,
  });
  const before = await read();
  // The run is dated first, and then everything it found. Each date here is a different number of days ago.
  const dates = new Map(kinds.map((kind, i) => [`dates::${kind}`, { at: ago(kind === "keyword" ? 170 : 160 - i * 3), last: ago(kind === "keyword" ? 2 : 20 - i) }]));
  const r = await move(...[...dates].map(([id, d]) => ({ kind: "brain", id, ...d })));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = await read();
  assert.deepEqual([after.nodes.length, after.edges.length], [before.nodes.length, before.edges.length]);
  for (const [i, node] of after.nodes.entries()) {
    const was = before.nodes[i], want = dates.get(String(node.id))!;
    assert.deepEqual([at(node.created_at), at(node.last_seen_at)], [Date.parse(want.at), Date.parse(want.last)], String(node.id));
    for (const column of Object.keys(was)) if (!["created_at", "last_seen_at", "meta"].includes(column)) assert.deepEqual(node[column], was[column], `${node.id}.${column}`);
    // Only meta.generatedAt is a date in this list. Another date there, or any other value, is left alone.
    const { generatedAt, ...rest } = node.meta as Record<string, unknown>, { generatedAt: wasGenerated, ...wasRest } = was.meta as Record<string, unknown>;
    assert.deepEqual(rest, wasRest, `${node.id}.meta`);
    assert.equal(generatedAt, wasGenerated === undefined ? undefined : iso(Date.parse(want.last)), `${node.id}.meta.generatedAt`);
  }
  for (const [i, edge] of after.edges.entries()) {
    for (const column of Object.keys(before.edges[i])) if (column !== "created_at") assert.deepEqual(edge[column], before.edges[i][column], `${edge.target}.${column}`);
    assert.equal(at(edge.created_at), Date.parse(dates.get(String(edge.target))!.at), "linked once both were there");
  }
});

test("outside demo mode, nothing can be dated from further back either", async () => {
  await db.query("INSERT INTO brain_nodes (id, kind, label, scope) VALUES ('outside','term','T','outside')");
  const id = await history("keyword", {}), node = JSON.stringify(await rowOf("brain_nodes", "outside")), row = JSON.stringify(await rowOf("history", id));
  for (const value of [undefined, "0", "true"]) {
    if (value === undefined) delete process.env.RANKNEST_SAMPLE; else process.env.RANKNEST_SAMPLE = value;
    for (const item of [{ kind: "brain", id: "outside", at: ago(150), last: ago(100) }, { kind: "history", id, at: ago(150) }]) assert.equal((await move(item)).status, 404, `${String(value)} ${item.kind}`);
  }
  process.env.RANKNEST_SAMPLE = "1";
  assert.deepEqual([JSON.stringify(await rowOf("brain_nodes", "outside")), JSON.stringify(await rowOf("history", id))], [node, row]);
});

const tracker = async (enabled: boolean, lastRun: string | null = null) => (await db.query<{ id: string }>(
  "INSERT INTO x_trackers (property, kind, target, label, enabled, interval_minutes, last_run_at, last_result) VALUES ('x:@t','topic',$1,'Label',$2,60,$3::timestamptz,'{\"found\":3}'::jsonb) RETURNING id::text AS id",
  [randomUUID(), enabled, lastRun],
)).rows[0].id;

test("a tracker can only be dated while it's off, and stays off", async () => {
  const off = await tracker(false), before = await rowOf("x_trackers", off), dates = { at: ago(40), last: ago(2) };
  assert.equal((await move({ kind: "x-tracker", id: off, ...dates })).status, 200);
  const after = await rowOf("x_trackers", off);
  assert.deepEqual([after.created_at, after.updated_at, after.last_run_at].map(at), [dates.at, dates.last, dates.last].map(Date.parse));
  assert.equal(after.enabled, false);
  for (const column of Object.keys(before)) if (!["created_at", "updated_at", "last_run_at"].includes(column)) assert.deepEqual(after[column], before[column], column);
  assert.equal((await move({ kind: "x-tracker", id: off, ...dates })).json.items![0].changed, false);
  assert.deepEqual(await rowOf("x_trackers", off), after);
  // Even when it already has those dates, so nothing would change, one that's on is refused.
  await db.query("UPDATE x_trackers SET enabled = true WHERE id = $1::uuid", [off]);
  assert.deepEqual((({ status, json }) => [status, json.error])(await move({ kind: "x-tracker", id: off, ...dates })), [409, "switched_on"]);

  // One that's on can't be dated, whether or not it has ever run. One in a list stops all of them.
  for (const on of [await tracker(true), await tracker(true, ago(1))]) {
    const was = await rowOf("x_trackers", on), other = await tracker(false), otherWas = await rowOf("x_trackers", other);
    const alone = await move({ kind: "x-tracker", id: on, ...dates });
    assert.deepEqual([alone.status, alone.json.error], [409, "switched_on"]);
    assert.equal((await move({ kind: "x-tracker", id: other, ...dates }, { kind: "x-tracker", id: on, ...dates })).json.error, "switched_on");
    assert.deepEqual([await rowOf("x_trackers", on), await rowOf("x_trackers", other)], [was, otherWas]);
  }
});

test("a tracker's dates have the same limits, and nothing else in it can be named", async () => {
  const id = await tracker(false), was = await rowOf("x_trackers", id), good = { kind: "x-tracker", id, at: ago(40), last: ago(2) };
  for (const [what, item, code] of [
    ["no last run", { kind: "x-tracker", id, at: ago(40) }, "bad_date"], ["a last run before it was added", { ...good, last: ago(41) }, "order"],
    ["a last run in the future", { ...good, last: ago(0, 5 * MIN) }, "future"], ["added in the future", { ...good, at: ago(0, 5 * MIN), last: ago(0, 6 * MIN) }, "future"],
    ["added more than 90 days ago", { ...good, at: ago(91) }, "too_old"], ["a last run that isn't a date", { ...good, last: "now()" }, "bad_date"], ["an ID that isn't one", { ...good, id: "1 OR 1=1" }, "bad_id"],
  ] as const) assert.equal((await move(item)).json.error, code, what);
  for (const field of ["enabled", "interval_minutes", "target", "label", "kind_of", "property", "last_result", "last_run_at", "created_at"]) assert.equal((await move({ ...good, [field]: true })).json.error, "bad_request", field);
  assert.equal((await move({ kind: "x-draft", id, at: ago(5), last: ago(4) })).json.error, "bad_request", "last is only for Brain items and trackers");
  for (const value of [undefined, "0", "true"]) {
    if (value === undefined) delete process.env.RANKNEST_SAMPLE; else process.env.RANKNEST_SAMPLE = value;
    assert.equal((await move(good)).status, 404, `outside demo mode: ${String(value)}`);
  }
  process.env.RANKNEST_SAMPLE = "1";
  assert.deepEqual(await rowOf("x_trackers", id), was);
});

test("a tracker that's switched on just before it's changed isn't dated, and nothing else in the request is", async () => {
  // The real database, with each read of an item's "off" column followed by something switching it on.
  const id = await tracker(false), other = await history("audit", {}), was = await rowOf("x_trackers", id), otherWas = await rowOf("history", other);
  const client = await db.connect(), query = client.query.bind(client);
  const racing = { query: async (text: string, values?: unknown[]) => { const out = await query(text, values); if (/^SELECT .*enabled.* FROM x_trackers/.test(text)) await query("UPDATE x_trackers SET enabled = true WHERE id = $1::uuid", [id]); return out; }, release: () => client.release() };
  const moves = [{ kind: "history" as const, id: other, at: ago(3) }, { kind: "x-tracker" as const, id, at: ago(40), last: ago(2) }];
  await assert.rejects(backdate({ connect: async () => racing as never }, moves, Date.now()), (err: Refused) => err.code === "switched_on");
  assert.deepEqual([await rowOf("x_trackers", id), await rowOf("history", other)], [was, otherWas], "everything was undone, including switching it on");
});

test("when a post was published moves with its draft, but not its planned time, status or words", async () => {
  const made = Date.now() - 10 * MIN, planned = ago(1), add = async (status: string, posted: string | null) => (await db.query<{ id: string }>(
    `INSERT INTO x_drafts (property, title, kind, media_kind, tweets, status, scheduled_at, posted_at, created_at, updated_at)
     VALUES ('x:@t','T','single','none','[{"text":"Hi"}]'::jsonb,$1,$2::timestamptz,$3::timestamptz,$4::timestamptz,$5::timestamptz) RETURNING id::text AS id`,
    [status, planned, posted, iso(made), iso(made + 2 * MIN)],
  )).rows[0].id;
  const posted = await add("posted", iso(made + 2 * MIN)), draft = await add("draft", null);
  for (const id of [posted, draft]) {
    const before = await rowOf("x_drafts", id), to = ago(9);
    assert.equal((await move({ kind: "x-draft", id, at: to })).status, 200);
    const after = await rowOf("x_drafts", id);
    assert.deepEqual([at(after.created_at), at(after.updated_at)], [Date.parse(to), Date.parse(to) + 2 * MIN]);
    if (id === posted) assert.equal(at(after.posted_at), Date.parse(to) + 2 * MIN); else assert.equal(after.posted_at, null, "one that hasn't been published stays that way");
    for (const column of Object.keys(before)) if (!["created_at", "updated_at", "posted_at"].includes(column)) assert.deepEqual(after[column], before[column], column);
  }
});

