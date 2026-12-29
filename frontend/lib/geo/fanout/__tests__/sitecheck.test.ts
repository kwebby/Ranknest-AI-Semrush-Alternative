// Which requests need a site that's been checked. Anything that saves, runs, pays or uses AI names its
// property (change: true), so it never uses the cookie's, which another tab can have changed. Only a
// pure read may say change: false, because that also answers when the account's sites can't be checked.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const routes = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../app/api/geo/query-fan-out");
const files = (fs.readdirSync(routes, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).sort();

describe("every Query Fan-Out request's site", () => {
  it("is named by the request when it changes anything, pays or uses AI", () => {
    const found: string[] = [];
    for (const file of files) {
      const [, post] = fs.readFileSync(path.join(routes, file), "utf8").split("export async function POST");
      if (!post) continue;
      const checks = [...post.matchAll(/(?:fanoutContext|trackContext)\([^\n]*/g)].map((m) => m[0]);
      assert.equal(checks.length, 1, file);
      assert.match(checks[0], /, \{ change: true \}\);$/, file);
      found.push(file);
    }
    assert.deepEqual(found, ["answer/route.ts", "grounding/compare/route.ts", "opportunities/route.ts", "route.ts"]);
  });

  it("can only go unchecked for a pure read: never one that can delete old searches", () => {
    const deletes: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(path.join(routes, file), "utf8");
      const get = source.split("export async function GET")[1]?.split("export async function POST")[0] ?? "";
      const checks = [...get.matchAll(/(?:fanoutContext|trackContext)\([^\n]*/g)].map((m) => m[0]);
      assert.equal(checks.length, 1, file);
      // tableFor deletes the oldest searches past the limit, and opportunityPlan reads the table.
      if (/\b(tableFor|opportunityPlan|queryRows|siteRows)\(/.test(get)) {
        deletes.push(file);
        assert.doesNotMatch(checks[0], /change/, file);
      } else assert.match(checks[0], /, \{ change: false \}\);$/, file);
    }
    assert.deepEqual(deletes, ["export/route.ts", "opportunities/route.ts", "route.ts"]);
  });
});
