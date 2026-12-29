// Shows that routes.test.ts and the AI chat tests (lib/ai/agent/__tests__/site.test.ts) catch what
// they're for. They run again on the app's code with something swapped as it loads (../swap.mjs):
//
//   - with the old fallback put back, every "refuses" test fails and every "keeps" test passes, so
//     none passes or fails for some other reason
//   - with one protection at a time taken out, the tests named for it fail. Every "checks" test is
//     named for at least one
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-site-proof-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** Part of a file's code, or all of it (../swap.mjs). */
type Swap = { file: string; find: string; replace: string } | { file: string; with: string };

let runs = 0;
/** Every test's result, by name, with these swaps. */
function run(script: string, args: string[], swaps: Swap[]): Promise<Map<string, boolean>> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SWAPS;
  delete env.NODE_TEST_CONTEXT;
  if (swaps.length) {
    env.SWAPS = path.join(scratch, `${runs++}.json`);
    writeFileSync(env.SWAPS, JSON.stringify(swaps));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test-reporter=tap", script, ...args], { env });
    let out = "";
    let errors = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (errors += d));
    child.on("error", reject);
    child.on("close", () => {
      const results = new Map<string, boolean>();
      for (const m of out.matchAll(/^ +(not ok|ok) \d+ - ((?:refuses|keeps|checks) \| .*)$/gm)) {
        if (results.has(m[2])) return reject(new Error(`two tests are called ${m[2]}`));
        results.set(m[2], m[1] === "ok");
      }
      if (!results.size) return reject(new Error(`no tests ran: ${errors.slice(0, 600)}`));
      resolve(results);
    });
  });
}

const SUITES = {
  routes: (swaps: Swap[]) => run(path.join(here, "run.mjs"), ["routes"], swaps),
  chat: (swaps: Swap[]) => run(path.join(here, "chat.mjs"), [], swaps),
};

/* ───────────────────────────── the old code ───────────────────────────── */

const FIRST_SITE = '(await (await import("@/lib/gsc/service")).listProperties()).properties[0]?.siteUrl';
const OLD: Swap[] = [
  // A site the account doesn't have, or none at all, is the first one.
  {
    file: "lib/gsc/resolve.ts",
    find: "  return properties.find((p) => p.siteUrl === requested)?.siteUrl ?? null;",
    replace: "  return properties.find((p) => p.siteUrl === requested)?.siteUrl ?? properties[0]?.siteUrl ?? null;",
  },
  {
    file: "lib/gsc/resolve.ts",
    find: "  if (typeof requested !== \"string\" || !namesProperty(requested)) return null;\n",
    replace: "",
  },
  {
    file: "lib/gsc/requestSite.ts",
    find: "(namesProperty(requested) ? siteFrom(exactProperty, requested) : { property: null })",
    replace: "{ const site = await siteFrom(exactProperty, requested); return site.refusal?.error === 'no_property' ? { property: null } : site; }",
  },
  { file: "lib/kb/property.ts", find: "  if (!name || isNotSiteKb(name)) return null;", replace: `  if (!name) return ${FIRST_SITE} ?? null;\n  if (isNotSiteKb(name)) return null;` },
  // The autosave used whatever it was sent.
  { file: "app/api/flow/route.ts", find: "const [move, file] = [await siteOrNone(body.property), await siteOrNone(body.defaultProperty)];", replace: "const [move, file] = [{ property: body.property }, { property: body.defaultProperty }] as Awaited<ReturnType<typeof siteOrNone>>[];" },
  { file: "lib/brand/prompt.ts", find: '  if (!property) return "";', replace: `  property ||= ${FIRST_SITE};\n  if (!property) return "";` },
];

/** AI chat used its own code too, so that's the real old file. */
const OLD_CHAT: Swap[] = [...OLD, { file: "lib/ai/agent/context.ts", with: "lib/gsc/__tests__/routes/fakes/oldContext.ts" }];

for (const [suite, old] of [["routes", OLD], ["chat", OLD_CHAT]] as const) {
  it(`${suite}: every test passes now, and with the old fallback exactly the refusals fail`, async () => {
    const [now, before] = await Promise.all([SUITES[suite]([]), SUITES[suite](old)]);
    const names = [...now.keys()];
    const refusals = names.filter((n) => n.startsWith("refuses"));
    assert.ok(refusals.length >= (suite === "routes" ? 250 : 10), `only ${refusals.length} refusals`);
    assert.deepEqual(names.filter((n) => !now.get(n)), [], "fail now");
    assert.deepEqual([...before.keys()].sort(), [...names].sort(), "the same tests ran both times");
    assert.deepEqual(refusals.filter((n) => before.get(n)), [], "pass even with the old fallback, so they don't catch it");
    assert.deepEqual(names.filter((n) => n.startsWith("keeps") && !before.get(n)), [], "fail with the old fallback, so they're about something else");
  });
}

/* ───────────────────────────── one protection at a time ───────────────────────────── */

interface Mutant {
  suite: keyof typeof SUITES;
  without: string;
  swaps: Swap[];
  /** Every test whose name matches has to fail, and there has to be one. */
  fails: RegExp;
}
const route = (name: string) => `app/api/${name}/route.ts`;
const unforced = (name: string): Swap => ({ file: route(name), find: "await (force ? siteToChange : siteToRead)(", replace: "await siteToRead(" });

const MUTANTS: Mutant[] = [
  { suite: "routes", without: "naming the site for force=1, in gsc/metrics", swaps: [unforced("gsc/metrics")], fails: /^refuses \| GET \/api\/gsc\/metrics\?force=1 \| (no|a blank) site/ },
  { suite: "routes", without: "naming the site for force=1, in gsc/analytics", swaps: [unforced("gsc/analytics")], fails: /^refuses \| GET \/api\/gsc\/analytics\?force=1 \| (no|a blank) site/ },
  { suite: "routes", without: "naming the site for force=1, in gsc/reports", swaps: [unforced("gsc/reports")], fails: /^refuses \| GET \/api\/gsc\/reports\?type&force=1 \| (no|a blank) site/ },
  { suite: "routes", without: "naming the site for force=1, in gsc/indexation", swaps: [unforced("gsc/indexation")], fails: /^refuses \| GET \/api\/gsc\/indexation\?force=1 \| (no|a blank) site/ },
  { suite: "routes", without: "naming the site for force=1, in overview", swaps: [unforced("overview")], fails: /^refuses \| GET \/api\/overview\?force=1 \| (no|a blank) site/ },
  { suite: "routes", without: "naming the site for force=1, in ga/report", swaps: [unforced("ga/report")], fails: /^refuses \| GET \/api\/ga\/report\?view&force=1 \| (no|a blank) site/ },
  {
    suite: "routes",
    without: "naming the site before the Brain records a report",
    swaps: [{ file: route("gsc/reports"), find: 'if (namesProperty(params.get("property"))) record', replace: "record" }],
    fails: /^keeps \| GET \/api\/gsc\/reports\?type \| reading the first site/,
  },
  {
    suite: "routes",
    without: "naming the site before the Brain records an indexation report",
    swaps: [{ file: route("gsc/indexation"), find: 'if (namesProperty(params.get("property"))) record', replace: "record" }],
    fails: /^keeps \| GET \/api\/gsc\/indexation \| reading the first site/,
  },
  {
    suite: "routes",
    without: "naming the site before the Brain records an Analytics report",
    swaps: [{ file: route("ga/report"), find: 'report.ok && namesProperty(params.get("property")) &&', replace: "report.ok &&" }],
    fails: /^keeps \| GET \/api\/ga\/report\?view \| reading the first site/,
  },
  {
    suite: "routes",
    without: "refusing an unknown site before listing documents",
    swaps: [{ file: route("flow"), find: "  if (site.refusal) return refuse(site.refusal, { flows: [] });\n", replace: "" }],
    fails: /^refuses \| GET \/api\/flow \| an unknown site, and never lists every site's/,
  },
  {
    suite: "routes",
    without: "refusing an unknown site before listing runs",
    swaps: [{ file: route("internal-links/runs"), find: "    if (site.refusal) return refuse(site.refusal, { runs: [] });\n", replace: "" }],
    fails: /^refuses \| GET \/api\/internal-links\/runs \| an unknown site, and never lists every site's/,
  },
  {
    suite: "routes",
    without: "matching a carousel's brand to its site",
    swaps: [{ file: route("carousels/job"), find: "namesProperty(brand.property) && brand.property !== property", replace: "false" }],
    fails: /^checks \| carousels \|/,
  },
  {
    suite: "routes",
    without: "matching a post image's brand to its site",
    swaps: [{ file: route("flow/image"), find: 'brand.startsWith("brand:") && brand !== `brand:${property}`', replace: "false" }],
    fails: /^checks \| post image \|/,
  },
  {
    suite: "routes",
    without: "matching an llms.txt domain to its site",
    swaps: [{ file: route("llms/generate"), find: "siteUrl && domain !== llmsDomain(siteUrl)", replace: "false" }],
    fails: /^checks \| llms\.txt from /,
  },
  {
    suite: "routes",
    without: "checking where an autosave moves a document",
    swaps: [{ file: route("flow"), find: "    property: move.property ?? null,", replace: "    property: body.property as string," }],
    fails: /^checks \| autosave \| saves the work but doesn't file it when (property is|the sites can't be checked \(property\))/,
  },
  {
    suite: "routes",
    without: "checking where an autosave files a document",
    swaps: [{ file: route("flow"), find: "move.refusal ? null : (file.property ?? null)", replace: "body.defaultProperty as string" }],
    fails: /^checks \| autosave \| (saves the work but doesn't file it when (defaultProperty is|the sites can't be checked \(defaultProperty\))|doesn't file a document under its default)/,
  },
  {
    suite: "routes",
    without: "saying that a document wasn't moved",
    swaps: [{ file: route("flow"), find: "...(notFiled ? {", replace: "...(false && notFiled ? {" }],
    fails: /^checks \| autosave \|/,
  },
  {
    suite: "routes",
    without: "needing a connected site to sync a Knowledge Base",
    swaps: [
      { file: route("kb/sync"), find: "await siteToChange(body.property)", replace: "await kbToUse(body.property)" },
      { file: route("kb/sync"), find: 'import { isNotSiteKb } from "@/lib/kb/property";', replace: 'import { isNotSiteKb, kbToUse } from "@/lib/kb/property";' },
    ],
    fails: /^refuses \| disconnected index \| a sync/,
  },
  {
    // Each check stops it without the other, so it takes both to delete another site's.
    suite: "routes",
    without: "naming the index to delete",
    swaps: [
      { file: route("kb"), find: '  if (!namesProperty(requested)) return NextResponse.json({ error: "no_property", message: "No site was named." }, { status: 400 });\n', replace: "" },
      { file: "lib/kb/property.ts", find: "  if (!name || isNotSiteKb(name)) return null;", replace: `  if (!name) return ${FIRST_SITE} ?? null;\n  if (isNotSiteKb(name)) return null;` },
    ],
    fails: /^keeps \| DELETE \/api\/kb \| refusing (no|a blank) site/,
  },
  {
    suite: "chat",
    without: "stopping when the sites can't be checked",
    swaps: [{ file: "lib/ai/agent/context.ts", find: '    throw new ChatSiteRefused("sites_unavailable"', replace: '    if (Date.now()) return [];\n    throw new ChatSiteRefused("sites_unavailable"' }],
    fails: /^checks \| chat \| .*can't be checked/,
  },
  {
    suite: "chat",
    without: "using the saved list when Google can't be reached (as it was)",
    swaps: [{ file: "lib/gsc/service.ts", find: '    if (renewalFailure(err) !== "unreachable") throw err;', replace: "    if (err) throw err;" }],
    fails: /^checks \| chat \| offline, (a new chat about a connected site|a saved chat and one with a selected|a site that isn't one of theirs)/,
  },
  {
    suite: "chat",
    without: "knowing that an empty list wasn't checked, in both places",
    swaps: [
      { file: "lib/gsc/service.ts", find: "    if (result?.unchecked) throw err;\n", replace: "" },
      { file: "lib/gsc/resolve.ts", find: "  if (unchecked) throw", replace: "  if (unchecked && Date.now() < 0) throw" },
    ],
    fails: /^checks \| chat \| offline with no saved list/,
  },
  {
    suite: "chat",
    without: "stopping when Google says the sign-in has ended",
    swaps: [{ file: "lib/gsc/service.ts", find: '    if (renewalFailure(err) !== "unreachable") throw err;\n', replace: "" }],
    fails: /^checks \| chat \| a sign-in that has ended/,
  },
  {
    suite: "chat",
    without: "taking the label from the account",
    swaps: [{ file: "lib/ai/agent/context.ts", find: "propertyLabel: site ? site.displayName || nameOf(site.siteUrl) : null,", replace: "propertyLabel: input.propertyLabel || null," }],
    fails: /^checks \| chat \| .*label/,
  },
  {
    suite: "chat",
    without: "choosing the property a saved chat was saved under",
    swaps: [{ file: "lib/ai/agent/context.ts", find: " ?? own.find((p) => !!savedLabel && p.displayName === savedLabel)", replace: "" }],
    fails: /^checks \| chat \| .*saved under/,
  },
  {
    suite: "chat",
    without: "sending the refusal's own words and status",
    swaps: [{ file: "app/api/ai/runs/route.ts", find: 'if (err instanceof ChatSiteRefused || (err as Error)?.name === "ChatSiteRefused") {', replace: "if (false as boolean) {" }],
    fails: /^refuses \| chat \| POST /,
  },
  {
    suite: "chat",
    without: "keeping other errors' words back",
    swaps: [{ file: "app/api/ai/runs/route.ts", find: 'if (err instanceof ChatSiteRefused || (err as Error)?.name === "ChatSiteRefused") {', replace: "if (err) {" }],
    fails: /^checks \| chat \| .*other error/,
  },
];

describe("one protection at a time", () => {
  for (const m of MUTANTS) {
    it(`${m.suite}: without ${m.without}, the tests for it fail`, async () => {
      const results = await SUITES[m.suite](m.swaps);
      const named = [...results.keys()].filter((n) => m.fails.test(n));
      assert.ok(named.length, `no test matches ${m.fails}`);
      assert.deepEqual(named.filter((n) => results.get(n)), [], "pass without it");
      assert.ok([...results.values()].some((ok) => ok), "the changed code still ran");
    });
  }

  it("every 'checks' test is named for one of them", async () => {
    for (const suite of ["routes", "chat"] as const) {
      const checks = [...(await SUITES[suite]([])).keys()].filter((n) => n.startsWith("checks"));
      assert.ok(checks.length);
      assert.deepEqual(checks.filter((n) => !MUTANTS.some((m) => m.suite === suite && m.fails.test(n))), []);
    }
  });
});
