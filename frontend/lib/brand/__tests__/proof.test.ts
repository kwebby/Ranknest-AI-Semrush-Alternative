// Shows that prompts.test.ts catches what it's for. It runs again with one protection at a time swapped
// out of the app's code as it loads (lib/gsc/__tests__/swap.mjs). The tests named for each have to
// fail, and every test is named for at least one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-brand-proof-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

interface Swap {
  file: string;
  find: string;
  replace: string;
}
const MUTANTS: { without: string; swaps: Swap[]; fails: RegExp }[] = [];
type Change = [file: string, find: string, replace: string];
const without = (what: string, fails: RegExp, ...swaps: Change[]) =>
  void MUTANTS.push({ without: what, fails, swaps: swaps.map(([file, find, replace]) => ({ file, find, replace })) });

/* ── the brand ── */
without("leaving the brand out when no property is named (the old code took the first site's)", /^sends no brand: POST .* (no|a blank) property$|^never mixes: |^sends only the chat's own brand: (serp_analyze_ai|keyword_research|prompt_research), none$|^reuses: .* a result with no brand in it/, [
  "lib/brand/prompt.ts",
  '  if (!property) return "";',
  '  property ||= (await (await import("@/lib/gsc/service")).listProperties()).properties[0]?.siteUrl;\n  if (!property) return "";',
]);
without("giving llms.txt's prompt no brand of its own (the old code)", /^sends no brand: llms\.txt, with no property$|^sends no brand: llms\.txt's Sync|^sends only the chat's own brand: llms_(txt_generate, another site|refresh, (a file saved with|a file for another|in a chat))/, [
  "lib/brand/prompt.ts",
  '  if (!property) return "";',
  '  property ||= (await (await import("@/lib/gsc/service")).listProperties()).properties[0]?.siteUrl;\n  if (!property) return "";',
]);
without("giving SERP analysis its property", /^sends only its own brand: POST \/api\/serp|^sends only the chat's own brand: serp_analyze_ai, (A|A_WWW|B)$|^never reuses: serp_analyze_ai/, ["lib/serp/analyze.ts", "withBrandPrompt(SYSTEM_PROMPT, brandSite)", "withBrandPrompt(SYSTEM_PROMPT)"]);
without("giving keyword ideas their property", /^sends only its own brand: POST \/api\/keywords|^sends only the chat's own brand: keyword_research, (A|A_WWW|B)$|^never reuses: keyword_research/, ["lib/keywords/expand.ts", "withBrandPrompt(SYSTEM_PROMPT, brandSite)", "withBrandPrompt(SYSTEM_PROMPT)"]);
without("giving prompt research its property", /^sends only its own brand: POST \/api\/geo|^sends only the chat's own brand: prompt_research, (A|A_WWW|B)$|^never reuses: prompt_research/, ["lib/geo/prompt-gen.ts", "        opts.brandSite,\n", ""]);
without("giving llms.txt its property", /^sends only its own brand: llms\.txt|^sends only the chat's own brand: llms_txt_generate, its own site|^sends only the chat's own brand: llms_refresh, a file (for its own|with no) property$/, ["lib/llms/ai.ts", "withBrandPrompt(SYSTEM_PROMPT, brandSite)", "withBrandPrompt(SYSTEM_PROMPT)"]);

/* ── the routes ── */
const unchecked = (file: string): [string, string, string] => [file, "await siteOrNone(body.property)", '({ property: typeof body.property === "string" && body.property.trim() ? body.property : null, refused: undefined as undefined | Response })'];
/** Each route, how it picks the Brain a run is filed in (and that line without it), and how it records the brand. */
const FILED: [name: string, file: string, scope: [string, string], brand: string][] = [
  ["serp/analyze", "app/api/serp/analyze/route.ts", ["const scope = await activeScope(property);", "const scope = undefined;"], "brandMeta(property)"],
  ["keywords/research", "app/api/keywords/research/route.ts", ["scope: l.property ?? undefined,", "scope: undefined,"], "brandMeta(l.property)"],
  ["geo/prompt-research", "app/api/geo/prompt-research/route.ts", ['const scope = property ?? (await activeScope().catch(() => ""));', 'const scope = "";'], "brandMeta(property)"],
];
for (const [name, file, scope, brand] of FILED) {
  without(`checking the property in ${name}`, new RegExp(`^spends nothing: POST /api/${name},`), unchecked(file));
  without(`filing ${name} in its property's Brain`, new RegExp(`^sends only its own brand: POST /api/${name},`), [file, ...scope]);
  without(`recording whose brand ${name} has`, new RegExp(`^sends (only its own|no) brand: POST /api/${name},|^reuses: .* what its page saved`.replace(".*", { "serp/analyze": "serp_analyze_ai,", "keywords/research": "keyword_research,", "geo/prompt-research": "prompt_research," }[name]!)), [file, brand, "{}"]);
}
without("refusing an unknown property in llms.txt", /^spends nothing: llms\.txt, for an unknown property$/, ["app/api/llms/generate/route.ts", "(source === \"gsc\" ? siteToChange : siteOrNone)(body.siteUrl)", "({ property: (body.siteUrl ?? null) as string | null, refused: undefined as undefined | Response })"]);
without("matching llms.txt's property to its domain", /^spends nothing: llms\.txt, for a property that isn't the domain's$/, ["app/api/llms/generate/route.ts", "siteUrl && domain !== llmsDomain(siteUrl)", "false"]);
without("saving llms.txt's brand with its settings", /^sends only its own brand: llms\.txt, for/, ["app/api/llms/generate/route.ts", "      brandSite: siteUrl,\n", ""]);
without("checking llms.txt's property before a Sync", /^spends nothing: llms\.txt's Sync/, ["app/api/llms/saved/route.ts", "    if (record.input.useAi) {", "    if (Date.now() < 0) {"]);
without("only using a brand that's the llms.txt's own site's", /^only uses a brand that's the file's own site's$|^sends no brand: llms\.txt's Sync|^sends only the chat's own brand: llms_refresh, a file for another site$/, ["lib/llms/site.ts", "site && llmsDomain(site) === llmsDomain(input.domain) ? site : null", "site || null"]);
without("keeping the AI out of the daily refresh", /^sends no brand: llms\.txt's daily refresh/, ["lib/llms/scheduler.ts", "{ ...input, useAi: false }", "{ ...input }"]);

/* ── AI chat's tools ── */
const byLabel = "ctx.property ? `sc-domain:${ctx.property}` : null";
without("using the chat's own site for SERP analysis, not its label", /^sends only the chat's own brand: serp_analyze_ai, (A|A_WWW|none)$/, ["lib/ai/tools/competitive.ts", "    const brandSite = ctx.siteUrl ?? null;", `    const brandSite = ${byLabel};`]);
without("using the chat's own site for keyword ideas, not its label", /^sends only the chat's own brand: keyword_research, (A|A_WWW|none)$/, ["lib/ai/tools/registry.ts", 'source === "ai" ? (ctx.siteUrl ?? null) : undefined', `source === "ai" ? (${byLabel}) : undefined`]);
without("using the chat's own site for prompt research, not its label", /^sends only the chat's own brand: prompt_research, (A|A_WWW|none)$/, ["lib/ai/tools/registry.ts", "    const brandSite = ctx.siteUrl ?? null;", `    const brandSite = ${byLabel};`]);
without("only using the chat's own site in llms_refresh", /^sends only the chat's own brand: llms_refresh, (a file saved with the other property|in a chat with no site|a file with no property)$/, [
  "lib/ai/tools/jobsx.ts",
  "{ ...input, brandSite: llmsBrandSite({ ...input, brandSite: own }) }",
  "own === \"\" ? input : { ...input }",
]);
without("using one property in llms_refresh, not the file's and the chat's", /^sends only the chat's own brand: llms_refresh, a file saved with the other property$/, ["lib/ai/tools/jobsx.ts", "ctx.siteUrl && (!input.siteUrl || input.siteUrl === ctx.siteUrl) ? ctx.siteUrl : null", "ctx.siteUrl"]);
without("using the chat's own site in llms_txt_generate", /^sends only the chat's own brand: llms_txt_generate, another site$/, ["lib/ai/tools/llms.ts", "siteUrl, brandSite: siteUrl, ...(sitemapUrl", "siteUrl, brandSite: `sc-domain:${domain}`, ...(sitemapUrl"]);

/* ── saved results ── */
// Another site's results are in another Brain, and those are never looked at. So only the same Brain's need
// the brand to match, and a test with A and B fails once both checks are gone.
const BRAND: Change = ["lib/ai/tools/saved.ts", "      (key.brandSite === undefined || canReuse(brandUsed(r.meta), key.brandSite)) &&\n", ""];
const SERP_BRAND: Change = ["lib/ai/tools/competitive.ts", " && canReuse(saved.brand, brandSite)) {", ") {"];
const BRAIN: Change = ["lib/ai/tools/saved.ts", '      (r.scope ?? "") === brain &&\n', ""];
without("matching a saved result's brand", /^never reuses: (keyword_research|prompt_research), (.* in the same Brain$|an older)|^reuses: (keyword_research|prompt_research), what its page saved/, BRAND);
without("matching a saved SERP analysis's brand", /^never reuses: serp_analyze_ai, (.* in the same Brain$|an older)|^reuses: serp_analyze_ai, what its page saved/, SERP_BRAND);
without("matching a saved result's brand or its Brain", /^never reuses: (keyword_research|prompt_research), a saved A result for B$/, BRAND, BRAIN);
without("matching a saved SERP analysis's brand or its Brain", /^never reuses: serp_analyze_ai, a saved A result for B$/, SERP_BRAND, BRAIN);
without("refusing an older result that doesn't say", /^never reuses: .* an older result|^whose|^reads back what was saved/, ["lib/brand/used.ts", "(used !== undefined && used === site)", "used === undefined || used === site"]);
without("letting a result with no brand answer for any property", /^reuses: .* a result with no brand in it|^reads back what was saved/, ["lib/brand/used.ts", "used === null || (used", "(used"]);
without("recording whose brand AI chat's results have", /^reuses: (keyword_research|prompt_research|serp_analyze_ai), its own saved result, free$/, ["lib/ai/tools/saved.ts", "...(row.brandSite === undefined ? {} : brandMeta(row.brandSite))", ""]);
without("leaving Google's keywords out of it", /^reuses: a Google keyword report/, ["lib/ai/tools/registry.ts", 'source === "ai" ? (ctx.siteUrl ?? null) : undefined', "ctx.siteUrl ?? null"]);

/** Every test's result, by name. */
let runs = 0;
function run(swaps: Swap[]): Promise<Map<string, boolean>> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SWAPS;
  delete env.NODE_TEST_CONTEXT;
  if (swaps.length) {
    env.SWAPS = path.join(scratch, `${runs++}.json`);
    writeFileSync(env.SWAPS, JSON.stringify(swaps));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test-reporter=tap", path.join(here, "run.mjs"), "prompts"], { env });
    let out = "";
    let errors = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (errors += d));
    child.on("error", reject);
    child.on("close", () => {
      const results = new Map<string, boolean>();
      for (const m of out.matchAll(/^ +(not ok|ok) \d+ - (.*)$/gm)) {
        if (results.has(m[2])) return reject(new Error(`two tests are called ${m[2]}`));
        results.set(m[2], m[1] === "ok");
      }
      if (!results.size) return reject(new Error(`no tests ran: ${errors.slice(0, 800)}`));
      resolve(results);
    });
  });
}

let names: string[] = [];
it("every test passes with nothing taken out", async () => {
  const results = await run([]);
  names = [...results.keys()];
  assert.ok(names.length >= 93, `only ${names.length} tests ran`);
  assert.deepEqual([...results].filter(([, ok]) => !ok), []);
});

for (const m of MUTANTS) {
  it(`without ${m.without}, the tests for it fail`, async () => {
    const results = await run(m.swaps);
    const named = [...results.keys()].filter((n) => m.fails.test(n));
    assert.ok(named.length, `no test matches ${m.fails}`);
    assert.deepEqual(named.filter((n) => results.get(n)), [], "pass without it");
    assert.ok([...results.values()].some((ok) => ok), "the changed code still ran");
  });
}

it("every test is named for one of them", () => {
  assert.deepEqual(names.filter((n) => !MUTANTS.some((m) => m.fails.test(n))), []);
});
