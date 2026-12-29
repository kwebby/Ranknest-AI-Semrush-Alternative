// Checks the paid-work tests themselves: takes out one protection at a time, in memory
// (lib/gsc/__tests__/swap.mjs), and runs the test that should notice, which must fail. The unchanged
// code runs first, and must pass. From frontend/:
//
//   node lib/geo/fanout/__tests__/mutants.mjs           all of them (a few minutes)
//   node lib/geo/fanout/__tests__/mutants.mjs report    only those whose name contains "report"
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guardedEnv } from "../../../gsc/__tests__/guarded-env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const guarded = guardedEnv();
const swaps = path.join(guarded.TMPDIR, "fanout-mutant.json");

const PAID = "lib/geo/fanout/paid.ts";
const SERVICE = "lib/geo/fanout/service.ts";
const ANALYZE = "lib/geo/fanout/analyze.ts";
const REPORT = "lib/geo/fanout/report.ts";
const STORE = "lib/geo/fanout/store.ts";
const ANSWER = "app/api/geo/query-fan-out/answer/route.ts";
const OPPS = "app/api/geo/query-fan-out/opportunities/route.ts";
const COMPARE = "app/api/geo/query-fan-out/grounding/compare/route.ts";
const DIFFERENT = ["paidonce", "never shares with one that differs"];

/** Two identical requests, which the app can't tell are the same. */
const NEVER_SAME = (kind) => [`identityOf(["${kind}",`, `identityOf(["${kind}", Math.random(),`];

/** [what's taken away, its file, the code, what replaces it, the test file, the test that must fail] */
const MUTANTS = [
  // Paid once
  ["the same work can start twice", PAID, "if (r.kind === start.kind && r.identity === start.identity &&", "if (!r.kind && r.identity === start.identity &&", "paidonce", "when two requests for it overlap, and the second joins"],
  ["work is registered a moment after it starts", PAID, "  state().running.set(id, { kind, id, identity, property, room, done });", "  setTimeout(() => state().running.set(id, { kind, id, identity, property, room, done }), 5);", "paidonce", "from two windows and AI chat"],
  ["lookups of different keywords share one", SERVICE, "    keyword,\n    market.locationName,", "    market.locationName,", ...DIFFERENT],
  ["lookups in different countries share one", SERVICE, "    market.locationName,\n    market.languageCode,", "    market.languageCode,", ...DIFFERENT],
  ["lookups in different languages share one", SERVICE, "    market.locationName,\n    market.languageCode,", "    market.locationName,", ...DIFFERENT],
  ["lookups for different brands share one", SERVICE, "    target,\n    brand,\n    keyword,", "    target,\n    keyword,", ...DIFFERENT],
  ["lookups about different sites share one", SERVICE, "    input.scope,\n    target,\n    brand,", "    input.scope,\n    input.brand ?? \"\",", ...DIFFERENT],
  ["lookups in different Brains share one", SERVICE, "    \"lookup\",\n    input.scope,", "    \"lookup\",", ...DIFFERENT],
  ["lookups for different properties share one", PAID, "a === null || b === null || a === b;", "a === null || b === null || !!a;", ...DIFFERENT],
  ["AI chat and the page can't share one", PAID, "a === null || b === null || a === b;", "a === b;", "paidonce", "from two windows and AI chat"],
  ["an old price card pays again for a finished lookup", PAID, "  if (card === undefined) return undefined;", "  if (card !== \"-\") return undefined;", "paidonce", "opens a result from since the price card"],
  ["an old price card pays again for a finished report", PAID, "  if (card === undefined) return undefined;", "  if (card !== \"-\") return undefined;", "report", "opens a report from since the question"],
  ["a price card from before a restart is accepted", PAID, "if (boot !== s.boot || ", "if (", "paidonce", "opens a result from since the price card"],
  // When it can't be sure
  ["records that can't be listed count as none", PAID, "if ((err as NodeJS.ErrnoException).code === \"ENOENT\") return [];", "if (err) return [];", "paidonce", "can't read or write its records"],
  ["it pays without a record on disk", PAID, "    writeFile(work);\n  } catch (err) {\n    throw cannotKeep(err);\n  }\n  return { joined: false, id", "    writeFile(work);\n  } catch {\n    /* pays anyway */\n  }\n  return { joined: false, id", "paidonce", "can't read or write its records"],
  ["a record that can't be read is ignored", PAID, "      if (sameProperty(readFile(name).property, start.property)) throw waiting(id);", "      let found: PaidWork;\n      try {\n        found = readFile(name);\n      } catch {\n        continue;\n      }\n      if (sameProperty(found.property, start.property)) throw waiting(id);", "paidonce", "can't read or write its records"],
  ["there's no limit on records", PAID, "if (usedNow.works + 1 > MAX_WORKS ||", "if (", "paidonce", "refuses new paid work when there's no room"],
  ["there's no limit on their size", PAID, " || usedNow.bytes + start.room > MAX_BYTES) {", ") {", "paidonce", "refuses new paid work when there's no room"],
  ["a site's settings that can't be read count as none", "lib/geo/fanout/http.ts", "await lookUp(() => findSet(ctx.scope, ctx.ownTarget))", "await findSet(ctx.scope, ctx.ownTarget).catch(() => null)", "paidonce", "when the site's settings can't be read"],
  ["AI chat's settings that can't be read count as none", ANALYZE, "target ? await getSet(scope, target) : null;", "target ? await getSet(scope, target).catch(() => null) : null;", "paidonce", "when the site's settings can't be read"],
  // Kept, saved and discarded
  ["work with kept answers can be bought again", PAID, "if (kind !== start.kind || identity !== start.identity) continue;", "if (kind !== start.kind || identity !== \"-\") continue;", "paidonce", "are kept on disk after a restart"],
  ["a killed app's work is sent again", PAID, "if (kind !== start.kind || identity !== start.identity) continue;", "if (kind !== start.kind || identity !== \"-\") continue;", "restart", "keeps what came back"],
  ["a paid reply isn't written when it arrives", PAID, "{ state: \"kept\", data, note: undefined });\n    this.write();", "{ state: \"kept\", data, note: undefined });", "restart", "keeps what came back"],
  ["two requests to save don't share one", PAID, "  if (now?.action === action) return now.done as Promise<Result>;\n", "", "paidonce", "are kept on disk after a restart"],
  ["saving again counts the searches again", STORE, "      if (await insertAnswer(tx, answer)) {", "      await insertAnswer(tx, answer);\n      {", "paidonce", "are kept on disk after a restart"],
  ["a record is removed before everything is saved", "lib/geo/fanout/held.ts", "    if (left.length) return { saved, left };\n", "", "paidonce", "are kept on disk after a restart"],
  ["another property of the site can use them", PAID, "return work.property === null ? work.target === owner.target : work.property === owner.property;", "return !!work.target;", "paidonce", "only be seen, saved or discarded by the property"],
  ["another site can use them", PAID, "if (!owner.scope || !owner.property || work.scope !== owner.scope) return false;\n  return work.property === null ? work.target === owner.target : work.property === owner.property;", "return !!work.target;", "paidonce", "only be seen, saved or discarded by the property"],
  ["discarding a lookup doesn't ask", ANSWER, "      if (body.confirmed !== true) return", "      if (body.confirmed === 1) return", "paidonce", "only be seen, saved or discarded by the property"],
  ["an action that isn't known buys a lookup", ANSWER, "  if (action !== undefined && action !== \"save\" && action !== \"discard\") return", "  if (action === 1) return", "paidonce", "can't lead to a payment"],
  // The analysis
  ["an analysis can start twice", ANALYZE, ...NEVER_SAME("analysis"), "paidonce", "is paid for once when two requests for it overlap$"],
  ["a stopped analysis can be bought again", PAID, "if (kind !== start.kind || identity !== start.identity) continue;", "if (kind !== start.kind || identity !== \"-\") continue;", "paidonce", "keeps each part it paid for"],
  ["finishing doesn't check the price", ANALYZE, "      if (calls !== Number(input.approvedCalls)) throw", "      if (calls < 0) throw", "paidonce", "keeps each part it paid for"],
  ["a cut-off answer is thrown away", "lib/geo/fanout/opportunities.ts", "  if (!read?.cut) return null;", "  if (read) return null;", "paidonce", "keeps the whole ideas of a cut-off answer"],
  ["a cut-off answer's other queries are forgotten", "lib/geo/fanout/opportunities.ts", "items.filter((it) => !covered.has(it.query))", "items.filter((it) => !it)", "paidonce", "keeps the whole ideas of a cut-off answer"],
  ["keeping an analysis again fails", STORE, "VALUES ($1,$2,$3,$4::jsonb,$5::timestamptz) ON CONFLICT (id) DO NOTHING\", [data.id", "VALUES ($1,$2,$3,$4::jsonb,$5::timestamptz)\", [data.id", "paidonce", "can keep what it has"],
  ["an analysis that isn't saved loses its record", ANALYZE, "    console.error(\"[fanout] could not save an analysis:\"", "    keeper.close();\n    console.error(\"[fanout] could not save an analysis:\"", "paidonce", "can keep what it has"],
  ["General's data can be analyzed", ANALYZE, "if (!input.scope || !input.site) throw", "if (!input.ai) throw", "paidonce", "never made for General"],
  ["another site's coverage is used", STORE, "return coverage && isOwnCoverage(scope, coverage) ? coverage : null;", "return coverage;", "paidonce", "never made for General"],
  ["no site means the first site's Knowledge Base", ANALYZE, "  if (!property || isNotSiteKb(property)) return { property: null, pages: 0 };\n", "  if (!property) return { property: \"first\", pages: 1 };\n", "paidonce", "never made for General"],
  // Which Knowledge Base (./kbmatch.test.ts)
  ["the site's Knowledge Base under another form of its property isn't used", ANALYZE, "  if (other) return { property: other.property", "  if (other && !other) return { property: other.property", "kbmatch", "151 fan-out queries"],
  ["another website's Knowledge Base is used", "lib/geo/fanout/kb.ts", "  if (!host || siteHostOf(base) !== host) return null;\n  return brainScopeOf(base) === brainScopeOf(selected) ? 1 : null;", "  return 1;", "kbmatch", "never another website's"],
  ["a sub-folder's Knowledge Base is used for the whole site", "lib/geo/fanout/kb.ts", "  return brainScopeOf(base) === brainScopeOf(selected) ? 1 : null;", "  return 1;", "kbmatch", "never a sub-folder property's"],
  ["the exact property's Knowledge Base isn't preferred", "lib/geo/fanout/kb.ts", "  if (base === selected) return 0;\n", "", "kbmatch", "prefers the exact property"],
  // The report
  ["a report can be written twice", REPORT, ...NEVER_SAME("report"), "report", "two requests for it overlap"],
  ["a lookup can be bought twice", SERVICE, "identityOf([\n    \"lookup\",", "identityOf([\n    \"lookup\",\n    Math.random(),", "paidonce", "when two requests for it overlap, and the second joins"],
  ["a lookup's AI model can change after its price", SERVICE, "quote.aiCalls > 0 && !stillApproved(", "!quote && !stillApproved(", "paidonce", "is refused when its price question showed another AI model$"],
  ["an analysis can cost more than its price", ANALYZE, "if (!stillApproved(input.approved, input.ai.label, planTokens(plan, input.site)))", "if (!plan)", "paidonce", "another AI model, or a smaller size"],
  ["finishing can cost more than its price", ANALYZE, "if (!stillApproved(input.approved, input.ai.label, tokensLeft(work)))", "if (!work)", "paidonce", "another AI model, or a smaller size"],
  ["a report can cost more than its price", REPORT, "if (!stillApproved(input.approved, model, approxCallTokens(messages)))", "if (!model)", "report", "another AI model, or a smaller size"],
  ["a list reply that can't be read is thrown away", SERVICE, "    replies.set(line.engine, text);\n", "", "paidonce", "is kept as it came"],
  ["an engine's reply that breaks the app's code is thrown away", SERVICE, "      replies.set(line.engine, answer);\n", "", "paidonce", "breaks the app's code"],
  ["saving takes away a reply that can't be read", "lib/geo/fanout/held.ts", "    if (!unreadableIn(work).length) keeper.close();", "    keeper.close();", "paidonce", "is kept as it came"],
  ["an answer that isn't a report is thrown away", REPORT, "  if (!more) throw new ReportKept(\"unusable\"", "  if (!more) keeper.close();\n  if (!more) throw new ReportKept(\"unusable\"", "report", "keeps an answer that isn't a report"],
  ["a report that couldn't be saved is thrown away", REPORT, "  if (!saved) throw new ReportKept(\"unsaved\"", "  if (!saved) keeper.close();\n  if (!saved) throw new ReportKept(\"unsaved\"", "report", "couldn't be saved is kept"],
  ["a report isn't checked after it's saved", REPORT, "if (after && (isOurs(after.report) || isOurs(after.earlier?.report))) saved = after;", "saved = after;", "report", "isn't lost when its pages were read again"],
  ["a report whose comparison is gone is lost", REPORT, "    } else if (!now && !finishing) {", "    } else if (!now && finishing) {", "report", "isn't lost when its pages were read again"],
  ["saving a report again changes it", REPORT, "    if (now && isOurs(before)) saved = now;\n    else if (now", "    if (now", "report", "couldn't be saved is kept"],
  ["finishing a report pays for all of it", REPORT, "messagesFor(c, owner.target, input.finish ? missing : null)", "messagesFor(c, owner.target, null)", "report", "keeps the whole parts of a cut-off answer"],
  ["finishing a report that's complete pays again", REPORT, "  if (input.finish && !missing.length) return { comparison: c, joined: true };\n", "", "report", "keeps the whole parts of a cut-off answer"],
  ["a finished report repeats what it had", REPORT, "more.fixes.filter((f) => !report.fixes.some((g) => g.title === f.title))", "more.fixes", "report", "keeps the whole parts of a cut-off answer"],
  ["a report can be bought without approval", COMPARE, "      if (body.approved !== true) return", "      if (body.approved === 1) return", "report", "keeps the whole parts of a cut-off answer"],
  ["discarding a report doesn't ask", COMPARE, "      if (body.confirmed !== true) return", "      if (body.confirmed === 1) return", "report", "keeps an answer that isn't a report"],
  ["part of an item counts as a whole one", "lib/geo/fanout/cutJson.ts", "else if (open.length === 2 && open[1] === \"[\")", "else if (open.length >= 2)", "report", "keeps only whole values"],
];

/** Runs some tests. `pattern` is which, by name. */
const test = (file, pattern, env) =>
  new Promise((resolve) => {
    let out = "";
    const child = spawn(process.execPath, [`--test-name-pattern=${pattern}`, path.join(here, "run.mjs"), file], { env: { ...guarded, ...env } });
    const stop = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      clearTimeout(stop);
      const count = (word) => Number(new RegExp(`^# ${word} (\\d+)$`, "m").exec(out)?.[1] ?? 0);
      const at = out.search(/^ +error: /m);
      const reason = at < 0 ? out.slice(-400) : out.slice(at, at + 420);
      resolve({ code, passed: count("pass"), failed: count("fail"), reason: reason.replace(/^ +error: (\|-)?/, "").replace(/\s+/g, " ").trim() });
    });
  });

const only = process.argv.slice(2);
const chosen = MUTANTS.filter(([name]) => !only.length || only.some((o) => name.toLowerCase().includes(o.toLowerCase())));
if (!chosen.length) {
  console.error(`no mutant matches ${only.join(", ")}`);
  process.exit(1);
}
const problems = [];
for (const key of new Set(chosen.map((m) => `${m[4]}\n${m[5]}`))) {
  const [file, pattern] = key.split("\n");
  const run = await test(file, pattern, {});
  if (run.code !== 0 || !run.passed) problems.push(`the unchanged code must pass "${pattern}" (${file}): ${run.passed} passed, ${run.failed} failed. ${run.reason}`);
}
console.log(problems.length ? `The unchanged code failed.\n${problems.join("\n")}` : "The unchanged code passes.");
if (problems.length) process.exit(1);

for (const [name, file, find, replace, testFile, pattern] of chosen) {
  fs.writeFileSync(swaps, JSON.stringify([{ file, find, replace }]));
  const run = await test(testFile, pattern, { SWAPS: swaps });
  // A change that isn't there, or doesn't compile, isn't a caught one: the test itself has to have failed.
  const ran = !/this has to be in|ParseError|SyntaxError|Cannot find module|is not defined/.test(run.reason);
  const caught = run.code !== 0 && run.failed > 0 && ran;
  console.log(`${caught ? "caught " : ran ? "MISSED " : "BROKEN "} ${name}: ${run.reason.slice(0, 170)}`);
  if (!caught) problems.push(`"${name}" wasn't noticed by "${pattern}" (${testFile}): exit ${run.code}, ${run.passed} passed, ${run.failed} failed`);
}
console.log(problems.length ? `\n${problems.join("\n")}` : `\nAll ${chosen.length} were caught.`);
process.exit(problems.length ? 1 : 0);
