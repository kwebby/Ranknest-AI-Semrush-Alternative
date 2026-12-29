// GET /api/internal-links/saved and /runs: a crawl that can't be read must never look like a site that
// was never crawled, or the page shows the demo, or asks for a first crawl, in place of the user's own.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import type { Pg } from "@/lib/db/pg";
import type { IlBuiltMap } from "@/lib/internal-links/build";
import { saveRun } from "@/lib/internal-links/store";
import { db, empty, ours } from "./fakes/db";
import { use } from "./fakes/pg";
import { account } from "./fakes/service";
import * as runs from "../runs/route";
import * as saved from "../saved/route";

const MINE = "sc-domain:mine.example";
const EMPTY = "sc-domain:never-crawled.example";
const STRANGER = "sc-domain:stranger.example";
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const SECRET = "connection to /home/alex/pgdata failed";

const MAP = { property: MINE, generatedAt: "2026-11-30T09:00:00.000Z", pages: [], edges: [], suggestions: [], stats: { pages: 3, orphans: 1, opportunities: 2 } } as unknown as IlBuiltMap;

describe("the saved crawls' routes", () => {
  let id = "";
  let logged: string[] = [];

  before(async () => {
    await empty();
    use(async () => db);
    id = (await saveRun(MINE, "sitemap", MAP)) ?? "";
    assert.ok(id);
    mock.method(console, "error", (...args: unknown[]) => ours(logged)(...args));
  });
  after(() => mock.restoreAll());
  beforeEach(() => {
    logged = [];
    Object.assign(account, { sites: [MINE, EMPTY], unchecked: false });
    use(async () => db);
  });

  const url = (path: string, query: Record<string, string>) => new NextRequest(`http://localhost:7171/api/internal-links/${path}?${new URLSearchParams(query)}`);
  const READS = {
    "saved, by site": { call: (site = MINE) => saved.GET(url("saved", { property: site })), none: { map: null } },
    "saved, by id": { call: () => saved.GET(url("saved", { id })), none: { map: null } },
    "runs, for a site": { call: (site = MINE) => runs.GET(url("runs", { property: site })), none: { runs: [] } },
    "runs, for every site": { call: () => runs.GET(url("runs", {})), none: { runs: [] } },
  };
  const BROKEN: Record<string, () => Promise<Pg | null>> = {
    "there's no database": async () => null,
    "opening the database throws": async () => {
      throw new Error(SECRET);
    },
    "the query throws": async () =>
      ({
        query: async () => {
          throw new Error(SECRET);
        },
      }) as unknown as Pg,
  };

  async function refused(res: Response, status: number, error: string, none: object) {
    const text = await res.text();
    const json = JSON.parse(text) as Record<string, unknown>;
    assert.deepEqual([res.status, json.error], [status, error]);
    assert.match(String(json.message), /\w+ \w+/, "with words for the user");
    assert.equal(res.headers.get("cache-control"), "no-store");
    for (const [key, value] of Object.entries(none)) assert.deepEqual(json[key], value);
    assert.ok(!text.includes("pgdata"), "never the database's own words");
  }

  for (const [name, { call, none }] of Object.entries(READS)) {
    for (const [what, open] of Object.entries(BROKEN)) {
      it(`unreadable | ${name} | ${what}`, async () => {
        use(open);
        await refused(await call(), 503, "saved_unavailable", none);
        assert.equal(logged.length, 1, "it's logged once");
      });
    }
  }

  it("reads | the latest crawl of a site, and one by its id", async () => {
    for (const read of ["saved, by site", "saved, by id"] as const) {
      const res = await READS[read].call();
      assert.equal(res.status, 200);
      assert.deepEqual(((await res.json()) as { map: unknown }).map, MAP, read);
    }
  });
  it("reads | a site's crawls, and every site's", async () => {
    for (const read of ["runs, for a site", "runs, for every site"] as const) {
      const res = await READS[read].call();
      assert.equal(res.status, 200);
      const list = ((await res.json()) as { runs: { id: string; property: string }[] }).runs;
      assert.deepEqual(list.map((r) => [r.id, r.property]), [[id, MINE]], read);
    }
  });

  it("stays normal | a site with no crawls", async () => {
    for (const [read, none] of [["saved, by site", { map: null }], ["runs, for a site", { runs: [] }]] as const) {
      const res = await READS[read].call(EMPTY);
      assert.deepEqual([res.status, await res.json()], [200, none], read);
    }
  });
  it("stays normal | an id that isn't saved", async () => {
    const res = await saved.GET(url("saved", { id: UNKNOWN_ID }));
    assert.deepEqual([res.status, await res.json()], [200, { map: null }]);
  });

  it("is a bad request | an id Postgres can't compare", async () => {
    await assert.rejects(db.query("SELECT map FROM il_runs WHERE id=$1", ["crawl-5"]), /uuid/, "which is why it's checked first");
    for (const bad of ["crawl-5", `${id}x`, "' OR 1=1 --", id.replace(/-/g, "")]) {
      await refused(await saved.GET(url("saved", { id: bad })), 400, "bad_id", { map: null });
    }
    assert.deepEqual(logged, []);
  });
  it("is a bad request | the same when the database is down", async () => {
    use(BROKEN["there's no database"]);
    await refused(await saved.GET(url("saved", { id: "crawl-5" })), 400, "bad_id", { map: null });
  });

  for (const [what, open] of Object.entries({ "with the database up": async () => db, ...BROKEN })) {
    for (const read of ["saved, by site", "runs, for a site"] as const) {
      it(`checks the site first | ${read} | an unknown one, ${what === "with the database up" ? what : `when ${what}`}`, async () => {
        use(open);
        await refused(await READS[read].call(STRANGER), 404, "unknown_property", READS[read].none);
      });
      it(`checks the site first | ${read} | sites that can't be checked, ${what === "with the database up" ? what : `when ${what}`}`, async () => {
        use(open);
        account.unchecked = true;
        await refused(await READS[read].call(), 503, "sites_unavailable", READS[read].none);
      });
    }
  }
});
