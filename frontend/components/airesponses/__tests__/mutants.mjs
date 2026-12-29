// Checks the tests themselves, for AI Responses, Prompt Research and Brand Performance: for each
// protection, makes a copy of these components without it and runs the test that should notice, which
// must fail. The unchanged copy runs first, and must pass, so a copy that's broken in some other way
// can't look like a caught one. From frontend/:
//
//   node components/airesponses/__tests__/mutants.mjs            all of them (several minutes)
//   node components/airesponses/__tests__/mutants.mjs sample     only those whose name contains "sample"
//
// Nothing here changes the app's own files. Each copy is in a temporary folder, removed afterwards. What's
// in MINE is really copied, and everything else is a link to frontend/. A change is only ever written
// to a real file inside the copy, never through a link. The same way as
// components/aivis/__tests__/mutants.mjs. The suites in SWAPPED need no copy: they compile their code
// through lib/gsc/__tests__/swap.mjs, so their change is in a SWAPS file and is only made in memory.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guardedEnv } from "../../../lib/gsc/__tests__/guarded-env.mjs";

const guarded = guardedEnv();
const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
/** What the mutants can change. Brand Performance's server side is in lib/ and app/. */
const MINE = ["components/airesponses", "components/prompts", "components/brandperf", "lib/geo/brandperf-jobs.ts", "lib/geo/brandperf-unsaved.ts", "app/api/geo/brand-performance"];
/** Suites of their own: the real database and report, and what AI Responses saves. Their changes go in SWAPS. */
const SWAPPED = { geo: "lib/geo/__tests__/run.mjs", saving: "components/airesponses/__tests__/saving/run.mjs" };

const AIR = "airesponses/AiResponsesView.tsx";
const AIR_RUN = "airesponses/useAiResponses.ts";
const SAVED_RUN = "airesponses/useSavedRun.ts";
const ANSWER = "airesponses/Answer.tsx";
const ANALYSIS = "airesponses/Analysis.tsx";
const PR = "prompts/PromptResearchView.tsx";
const MAP = "prompts/mapLayout.ts";
const BP = "brandperf/BrandPerfView.tsx";
const BP_RUN = "brandperf/useBrandPerf.ts";
const BP_SAVED = "brandperf/SavedReports.tsx";
const BP_MODEL = "brandperf/model.ts";
const BP_MEMORY = "brandperf/memory.ts";
const JOBS = "lib/geo/brandperf-jobs.ts";
const API = "app/api/geo/brand-performance";
const KEPT = "lib/geo/brandperf-unsaved.ts";
const FOUND = "lib/geo/brandperf-saved.ts";
const ROWS = "lib/geo/brandRows.ts";
const REPORT = "lib/geo/brandperf.ts";
const SAVE = "app/api/geo/ai-responses/save/route.ts";
const KEPT_RESULTS = "app/api/geo/ai-responses/kept.ts";
const PAY = (path) => `void fetch("${path}", { method: "POST", body: "{}" }).catch(() => null);`;

/** [what's taken away, its file, the code, what replaces it, the folder and file of the test, the test that must fail] */
const MUTANTS = [
  // AI Responses: starting a run
  ["AI Responses: a saved run is asked again when it opens", AIR, "      showBundle(bundle);\n", `      showBundle(bundle);\n      void run(bundle.prompt, [{ provider: "chat_gpt", model: "x", webSearch: true }]);\n`, "airesponses/spend", "only reads, at every address"],
  ["AI Responses: a saved run is compared again when it opens", AIR_RUN, "    setRuns(runsOfBundle(bundle));\n", `    setRuns(runsOfBundle(bundle));\n    ${PAY("/api/geo/ai-responses/analyze")}\n`, "airesponses/spend", "only reads again when its tab"],
  ["AI Responses: Search doesn't ask", AIR, "    setPendingAsk({ question, requests: mapped, languageName:", "    start(question, mapped);\n    if (false) setPendingAsk({ question, requests: mapped, languageName:", "airesponses/spend", "lists each assistant with its price"],
  ["AI Responses: a failed check skips the question", AIR, "if (check && !check.configured) {", "if (!check?.configured) {", "airesponses/spend", "when the free check fails"],
  ["AI Responses: a language AI Mode doesn't answer in is still asked", AIR, "if (withAiMode && check && !check.language.ok) {", "if (false) {", "airesponses/spend", "in a language Google AI Mode"],
  ["AI Responses: Cancel asks anyway", AIR, "onCancel={closeAsk}", "onCancel={confirmAsk}", "airesponses/spend", "lists each assistant with its price"],
  ["AI Responses: Enter alone searches", AIR, `e.key === "Enter" && (e.metaKey || e.ctrlKey)`, `e.key === "Enter"`, "airesponses/spend", "Enter alone does nothing"],
  ["AI Responses: Cmd+Enter skips the question", AIR, "(e.metaKey || e.ctrlKey)) void search();", "(e.metaKey || e.ctrlKey)) start(draft, chosen);", "airesponses/spend", "be skipped with the keyboard"],
  ["AI Responses: more assistants are on from the start", AIR, "    gemini: false,", "    gemini: true,", "airesponses/spend", "starts with only ChatGPT"],
  ["AI Responses: the first model is picked, not the cheapest", AIR_RUN, "(json.default as string)", `(list[0]?.name ?? "")`, "airesponses/spend", "starts with only ChatGPT"],
  ["AI Responses: a search can start during another", AIR, "!draft.trim() || running || checking", "!draft.trim() || checking", "airesponses/spend", "or while a run is going"],
  ["AI Responses: a search needs no assistant", AIR, "checking || activeCount === 0;", "checking;", "airesponses/spend", "without a question or an assistant"],
  ["AI Responses saving: samples are saved as if they were real", AIR_RUN, "a != null && !samples.has(i)", "a != null", "airesponses/spend", "never saves samples"],
  ["AI Responses saving: a sample is saved beside real answers", AIR_RUN, "a != null && !samples.has(i)", "a != null", "airesponses/spend", "with one sample among real answers"],
  ["AI Responses saving: a comparison made with a sample is saved", AIR_RUN, "analysis: anyDemo ? null : result", "analysis: result", "airesponses/spend", "with one sample among real answers"],
  ["AI Responses saving: one sample loses the real answers", AIR_RUN, "if (real.length === 0) return;", "if (anyDemo) return;", "airesponses/spend", "with one sample among real answers"],
  ["AI Responses: web search can't be switched off", AIR, "webSearch: !!webSearch[id] && supportsWeb", "webSearch: true", "airesponses/spend", "asks exactly what it listed"],
  ["AI Responses: an assistant that fails is asked again", AIR_RUN, `patch(request.provider, { status: "error", error: json.error ?? "fetch_failed"`, `${PAY("/api/geo/ai-responses")}\n              patch(request.provider, { status: "error", error: json.error ?? "fetch_failed"`, "airesponses/spend", "never asks again by itself"],
  ["AI Responses: a run isn't saved", AIR_RUN, `void fetch("/api/geo/ai-responses/save"`, `void fetch("/api/history"`, "airesponses/spend", "then compares and saves the answers"],
  ["AI Responses: a sample's made-up cost is shown as charged", "airesponses/model.ts", "if (!done.length || done.some((r) => r.demo)) return null;", "if (!done.length) return null;", "airesponses/spend", "for the free samples"],
  // AI Responses: looking at a run
  ["AI Responses: switching views asks again", AIR, "    setLayout(next);\n", "    setLayout(next);\n    start(prompt, chosen);\n", "airesponses/spend", "has three views"],
  ["AI Responses: picking something asks again", AIR, "    setPicked(next);\n  };", "    setPicked(next);\n    start(prompt, chosen);\n  };", "airesponses/spend", "never spends or deletes \\(\\?saved=run-1\\)"],
  ["AI Responses: reading one answer asks it again", AIR, "    setReading(provider);\n    setPicked({", "    setReading(provider);\n    start(prompt, chosen);\n    setPicked({", "airesponses/spend", "never spends or deletes \\(\\?saved=run-1&view=full\\)"],
  ["AI Responses: a question Google suggests is asked", AIR, "    setDraft(query.slice(0, 500));\n", "    setDraft(query.slice(0, 500));\n    start(query, chosen);\n", "airesponses/spend", "only fills the box"],
  ["AI Responses: opening from History asks again", AIR, "          keep(record.id);\n", "          keep(record.id);\n          start(prompt || \"x\", chosen);\n", "airesponses/spend", "from History only reads it"],
  ["AI Responses: choosing assistants asks them", AIR, "    setSelected((prev) => ({ ...prev, [provider]: next }));\n", "    setSelected((prev) => ({ ...prev, [provider]: next }));\n    start(\"x\", chosen);\n", "airesponses/spend", "lists each assistant with its price"],
  // AI Responses and Prompt Research: the saved run in the address
  ["Saved runs: a run still going replaces what's opened meanwhile", AIR_RUN, "if (onScreen()) setRuns(", "if (true) setRuns(", "airesponses/spend", "replace a saved run opened meanwhile"],
  ["Saved runs: a run still going takes over the address", AIR_RUN, "            if (onScreen()) onSaved(json.id);", "            onSaved(json.id);", "airesponses/spend", "replace a saved run opened meanwhile"],
  ["Saved runs: a finished run changes another page's address", SAVED_RUN, "    if (!onPage.current) return;\n", "", "airesponses/spend", "the page the user went to"],
  ["Saved runs: a late one replaces a new run", SAVED_RUN, "if (!wanted || replaced.current) return;", "if (!wanted) return;", "airesponses/spend", "however late that arrives"],
  ["Saved runs: another tool's run opens", SAVED_RUN, "record?.tool === tool && record.data", "record?.data", "airesponses/spend", "another tool's"],
  ["Prompt Research: a research still going replaces a saved one", PR, "        if (!onScreen()) return;\n        if (json && !json.error) {", "        if (json && !json.error) {", "prompts/spend", "replace a saved one opened while it runs"],
  // Prompt Research
  ["Prompt Research: a saved one runs again when it opens", PR, "      show(research);\n", `      show(research);\n      void run({ seed: research.seed, locationName: "Canada", languageCode: "en" });\n`, "prompts/spend", "only reads, at every address"],
  ["Prompt Research: one can start during another", PR, "if (!seed.trim() || loading) return;", "if (!seed.trim()) return;", "prompts/spend", "none while it's running"],
  ["Prompt Research: a topic isn't needed", PR, "if (!seed.trim() || loading) return;\n    keep", "if (loading) return;\n    void fetch(\"/api/geo/prompt-research\", { method: \"POST\", body: \"{}\" });\n    keep", "prompts/spend", "sends one request from Research"],
  ["Prompt Research: typing starts one", PR, "onChange={(e) => setSeed(e.target.value)}", `onChange={(e) => { setSeed(e.target.value); ${PAY("/api/geo/prompt-research")} }}`, "prompts/spend", "sends one request from Research"],
  ["Prompt Research: switching views starts one", PR, "onView={setLayout}", "onView={(v) => { setLayout(v); research(); }}", "prompts/spend", "has cards first"],
  ["Prompt Research: opening a category starts one", PR, "onClick={() => setOnly(open === c ? null : c.name)}", "onClick={() => { setOnly(open === c ? null : c.name); research(); }}", "prompts/spend", "has cards first"],
  ["Prompt Research: picking a prompt starts one", PR, "const pick = (row: Row) => setPicked(row.key);", "const pick = (row: Row) => { setPicked(row.key); research(); };", "prompts/spend", "never spends or deletes \\(\\?saved=research-1\\)"],
  ["Prompt Research: picking a tile starts one", PR, "                  setTurnTo((n) => n + 1);\n", "                  setTurnTo((n) => n + 1);\n                  research();\n", "prompts/spend", "picks them without spending"],
  ["Prompt Research: zooming the treemap starts one", PR, "onCategory={setOnly}", "onCategory={(n) => { setOnly(n); research(); }}", "prompts/spend", "picks them without spending"],
  ["Prompt Research: exporting starts one", PR, "            const { headers, rows: all } = exportData(shown);\n", "            research();\n            const { headers, rows: all } = exportData(shown);\n", "prompts/spend", "has cards first"],
  ["Prompt Research: a failed one is tried again", PR, `          setError(json?.error ?? "fetch_failed");\n`, `          setError(json?.error ?? "fetch_failed");\n          ${PAY("/api/geo/prompt-research")}\n`, "prompts/spend", "never tries again by itself"],
  ["Prompt Research: the treemap loses its table", PR, `{layout !== "cards" && <PromptTable`, `{layout === "table" && <PromptTable`, "prompts/spend", "has cards first"],
  ["Prompt Research: the treemap cuts labels short", MAP, `<= high ? "label" : "none";`, `<= high ? "label" : "label";`, "prompts/map", "only shows words that all fit"],
  ["Prompt Research: the treemap cuts category names short", MAP, `name <= room ? "name" : "blank"`, `"name"`, "prompts/map", "only shows words that all fit"],
  ["Prompt Research: the treemap drops the smallest prompts", MAP, "if (small.length) parts.push(", "if (false) parts.push(", "prompts/map", "has every prompt once"],
  ["Prompt Research: the treemap has tiles too small to press", MAP, "areaOf([r]) >= MIN_AREA", "areaOf([r]) >= 0", "prompts/map", "too small to press"],
  ["Prompt Research: prompts with no volume aren't mentioned", MAP, "const missing = all.filter((r) => sizeOf(r) === 0).length;", "const missing = 0;", "prompts/map", "and says how many"],
  // Brand Performance: starting a report
  ["Brand Performance: opening the page starts one", BP, "    if (!first || !report || builtIn) loadDemo(", `    if (!report) void run({ domain: propertyDomain, brand: propertyDomain, competitors: [], locationName: "Canada", languageCode: "en" });\n    if (!first || !report || builtIn) loadDemo(`, "brandperf/spend", "only reads the saved reports and what"],
  ["Brand Performance: opening the page looks for one to run", BP, "    sampleFor.current = at;\n", "    sampleFor.current = at;\n    void fetch(\"/api/geo/brand-performance/job?domain=x\");\n", "brandperf/spend", "only reads the saved reports and what"],
  ["Brand Performance: Analyze doesn't look for a saved one", BP_RUN, "if (!opts?.force) {", "if (false) {", "brandperf/spend", "opens a saved report free"],
  ["Brand Performance: a saved one is run anyway", BP_RUN, "if (saved.found && saved.report) return open(", "if (saved.found && saved.report) open(", "brandperf/spend", "opens a saved report free"],
  ["Brand Performance: Re-run opens the saved one", BP, "onClick={() => analyze(true)}", "onClick={() => analyze()}", "brandperf/spend", "always starts a new one from Re-run"],
  ["Brand Performance: Enter starts one during another", BP, "if (!loading) analyze();", "analyze();", "brandperf/spend", "be pressed twice"],
  ["Brand Performance: Re-run can be pressed during another", BP, "            {shown && (\n              <button type=\"button\" onClick={() => analyze(true)}", "            {(\n              <button type=\"button\" onClick={() => analyze(true)}", "brandperf/spend", "be pressed twice"],
  ["Brand Performance: one starts without a domain", BP, "    if (!target) return;\n", "", "brandperf/spend", "needs a domain"],
  ["Brand Performance: adding a competitor starts one", BP, `    setCompetitorDraft("");\n  };`, `    setCompetitorDraft("");\n    analyze(true);\n  };`, "brandperf/spend", "looks for a saved one first"],
  ["Brand Performance: the form takes a competitor that isn't used", BP_MODEL, "export const MAX_RIVALS = 4;", "export const MAX_RIVALS = 5;", "brandperf/leaving", "as many competitors as the form takes"],
  ["Brand Performance: the form takes fewer than are used", BP_MODEL, "export const MAX_RIVALS = 4;", "export const MAX_RIVALS = 3;", "brandperf/spend", "as many competitors as the analysis uses"],
  ["Brand Performance: a failed one starts again", BP_RUN, `        setError(now.error ?? "brandperf_failed");\n`, `        setError(now.error ?? "brandperf_failed");\n        ${PAY("/api/geo/brand-performance/job")}\n`, "brandperf/spend", "never starts another when it fails"],
  ["Brand Performance: a slow one starts again", BP_RUN, "      setError(running ? STILL_RUNNING : CANT_CHECK);\n", `      setError(running ? STILL_RUNNING : CANT_CHECK);\n      ${PAY("/api/geo/brand-performance/job")}\n`, "brandperf/spend", "still running after the last check"],
  ["Brand Performance: a slow one leaves the page empty", BP_RUN, "      setError(running ? STILL_RUNNING : CANT_CHECK);\n", "", "brandperf/spend", "still running after the last check"],
  ["Brand Performance: it never stops checking", BP_RUN, "const POLLS = 120;", "const POLLS = 240;", "brandperf/spend", "still running after the last check"],
  // Brand Performance: never paying twice for the same run (the server)
  ["Paying twice: nothing joins a running one (the page)", JOBS, "  const job = running(key);\n  if (job) return job;\n", "", "brandperf/jobs", "is started and paid for once, however many ask at once"],
  ["Paying twice: nothing joins a running one (Analyze again)", JOBS, "  const job = running(key);\n  if (job) return job;\n", "", "brandperf/leaving", "never pays twice however often"],
  ["Paying twice: nothing joins a running one (two tabs)", JOBS, "  const job = running(key);\n  if (job) return job;\n", "", "brandperf/leaving", "pays once when both press Analyze"],
  ["Paying twice: nothing joins a running one (AI chat joins the page)", JOBS, "  const job = running(key);\n  if (job) return job;\n", "", "brandperf/chat", "when the page started it"],
  ["Paying twice: nothing joins a running one (the page joins AI chat)", JOBS, "  const job = running(key);\n  if (job) return job;\n", "", "brandperf/chat", "when chat started it"],
  ["Paying twice: there's a gap between looking and starting", JOBS, "  jobs().set(id, job);\n", "  void Promise.resolve().then(() => jobs().set(id, job));\n", "brandperf/jobs", "is started and paid for once, however many ask at once"],
  ["Paying twice: one that's still being saved counts as finished", JOBS, "      if (!report.demo) {\n", "      job.report = report;\n      job.status = \"done\";\n      if (!report.demo) {\n", "brandperf/jobs", "until its report has been saved"],
  ["Paying twice: Analyze doesn't look for a saved one again", `${API}/job/route.ts`, "if (body.unlessSaved === true) {", "if (false) {", "brandperf/jobs", "before its request"],
  ["Paying twice: Analyze only looks once", `${API}/job/route.ts`, "if (now === before) {", "if (true) {", "brandperf/jobs", "during its request"],
  ["Paying twice: the page doesn't say it's Analyze", BP_RUN, "unlessSaved: !opts?.force", "unlessSaved: false", "brandperf/spend", "looks for a saved one first"],
  ["Paying twice: Re-run opens the saved one on the server", BP_RUN, "unlessSaved: !opts?.force", "unlessSaved: true", "brandperf/spend", "always starts a new one from Re-run"],
  ["Paying twice: Re-run looks for a saved one on the server", `${API}/job/route.ts`, "if (body.unlessSaved === true) {", "if (true) {", "brandperf/jobs", "Re-run never looks"],
  ["Trying again: a failed one is joined", JOBS, `job.key === key && job.status === "running")`, `job.key === key && job.status !== "done")`, "brandperf/jobs", "never joined once it has failed"],
  ["Trying again: a finished one is joined", JOBS, `job.key === key && job.status === "running")`, `job.key === key && job.status !== "error")`, "brandperf/jobs", "starts again once it has ended"],
  // Brand Performance: what makes two runs the same. Each part of the key, and how each is compared.
  ...[
    ["the Brain isn't part of it", "[scope, c.domain", "[c.domain"],
    ["the domain isn't part of it", "scope, c.domain, c.brand", "scope, c.brand"],
    ["the brand isn't part of it", "c.brand, c.competitors", "c.competitors"],
    ["the brand's case doesn't count", "c.brand, c.competitors", "c.brand.toLowerCase(), c.competitors"],
    ["the competitors aren't part of it", "c.competitors, c.locationName", "c.locationName"],
    ["only how many competitors counts", "c.competitors, c.locationName", "c.competitors.length, c.locationName"],
    ["the competitors' order doesn't count", "c.competitors, c.locationName", "[...c.competitors].sort(), c.locationName"],
    ["the competitors' case doesn't count", "c.competitors, c.locationName", "c.competitors.map((x) => x.toLowerCase()), c.locationName"],
    ["the competitors are joined up", "c.competitors, c.locationName", "c.competitors.join(), c.locationName"],
    ["the country isn't part of it", "c.locationName, c.languageCode]", "c.languageCode]"],
    ["the country's case doesn't count", "c.locationName, c.languageCode]", "c.locationName.toLowerCase(), c.languageCode]"],
    ["the language isn't part of it", "c.locationName, c.languageCode]", "c.locationName]"],
  ].map(([name, find, replace]) => [`The same run: ${name}`, JOBS, find, replace, "brandperf/jobs", "changing any one of them is another analysis"]),
  ...[
    ["a fifth competitor counts", "competitorNames(opts.competitors ?? [], brand).slice(0, 4)", "competitorNames(opts.competitors ?? [], brand).slice(0, 5)"],
    ["spaces and blanks count", "competitorNames(opts.competitors ?? [], brand).slice(0, 4)", "(opts.competitors ?? []).slice(0, 4)"],
    ["repeats and the brand itself count", "competitorNames(opts.competitors ?? [], brand).slice(0, 4)", "(opts.competitors ?? []).map((c) => c.trim()).filter(Boolean).slice(0, 4)"],
    ["spaces around the brand count", "const brand = opts.brand?.trim() || brandFromDomain(domain);", "const brand = opts.brand || brandFromDomain(domain);"],
    ["how the domain is written counts", "const domain = normalizeDomain(opts.domain);\n  const brand", "const domain = opts.domain;\n  const brand"],
    ["a brand that's left out counts", "const brand = opts.brand?.trim() || brandFromDomain(domain);", `const brand = opts.brand?.trim() || "";`],
    ["a country that's left out counts", `opts.locationName || "United States"`, `opts.locationName || ""`],
    ["a language that's left out counts", `opts.languageCode || "en"`, `opts.languageCode || ""`],
  ].flatMap(([name, find, replace]) => [
    [`The same run: ${name}`, JOBS, find, replace, "brandperf/jobs", "isn't how the same choices are written"],
    [`The same run: ${name}, unlike the analysis`, JOBS, find, replace, "brandperf/jobs", "is exactly what the analysis uses"],
  ]),
  // Brand Performance: the right Brain, label and report
  ["The right Brain: the cookie decides where it's saved", `${API}/job/route.ts`, "siteOf(body.property)", "siteOf(undefined)", "brandperf/jobs", "use the property the page names"],
  ["The right Brain: no property means the cookie's", `${API}/shared.ts`, "if (property === undefined || property === null) return", "if (!property) return", "brandperf/jobs", "use the property the page names"],
  ["The right Brain: the list has every Brain's runs", JOBS, ` && job.scope === brain);`, `);`, "brandperf/jobs", "only ever show a property"],
  ["The right Brain: a run's progress is shown on any property", `${API}/status/route.ts`, "if (scope !== undefined && job.scope !== scope)", "if (false)", "brandperf/jobs", "only ever show a property"],
  ["The right Brain: a report found after a restart can be another Brain's", `${API}/status/route.ts`, "if (saved && (scope === undefined || saved.scope === scope))", "if (saved)", "brandperf/jobs", "own saved report after the app restarts"],
  ["The right report: another run's is found after a restart", FOUND, `"meta->>'jobId' = $1"`, `"meta->>'jobId' <> $1"`, "geo/kept", "finds the report a job saved"],
  ["The right report: none is found after a restart", JOBS, "meta: { ...run.via?.meta, jobId: id, ", "meta: { ...run.via?.meta, ", "brandperf/leaving", "own report if it was saved first"],
  ["The list: finished runs are in it", JOBS, `job.status === "running" && job.scope === brain`, "job.scope === brain", "brandperf/jobs", "only ever show a property"],
  ["The list: the oldest comes first", JOBS, `.reverse().filter((job) => job.status === "running" &&`, `.filter((job) => job.status === "running" &&`, "brandperf/jobs", "only ever show a property"],
  ["The label: the page's report says AI chat", JOBS, "meta: { ...run.via?.meta, ", `meta: { via: "ai-chat", `, "brandperf/jobs", "changes nothing: the page's"],
  ["The label: AI chat's report doesn't say so", JOBS, "meta: { ...run.via?.meta, ", "meta: { ", "brandperf/jobs", "changes nothing: AI chat's"],
  // Brand Performance: leaving and coming back
  ["Leaving: the page doesn't remember its run", BP_RUN, "        if (where !== undefined) remember(where, mine);\n", "", "brandperf/leaving", "if it finished while the page was closed"],
  ["Leaving: it isn't remembered once the page has closed", BP_RUN, "        if (where !== undefined) remember(where, mine);\n", "        if (where !== undefined && turn === runId.current) remember(where, mine);\n", "brandperf/leaving", "still being sent when the page opened again"],
  ["Leaving: a closed page goes on checking", BP_RUN, "      turn.current += 1;\n", "", "brandperf/leaving", "if it finished while the page was closed"],
  ["Leaving: the choices aren't put back", BP, "    setBrandInput(choices.brand);\n    setCompetitors(choices.competitors);\n", "", "brandperf/leaving", "its exact choices"],
  ["Leaving: a failed check ends it", BP_RUN, `if (now?.status !== "error") return false;`, `if (now?.status === "running") return false;`, "brandperf/leaving", "goes on checking when a check fails"],
  ["Leaving: coming back starts one", BP_RUN, "      let run = recall(where);\n", `      let run = recall(where);\n      if (run) ${PAY("/api/geo/brand-performance/job")}\n`, "brandperf/leaving", "then shows its report, and only reads"],
  ["Leaving: opening the page starts one when nothing is running", BP_RUN, "        if (!job) return;\n", `        if (!job) { ${PAY("/api/geo/brand-performance/job")} return; }\n`, "brandperf/spend", "only reads the saved reports and what's running"],
  ["Leaving: a joined run doesn't say so", BP, "{following.joined && ", "{false && ", "brandperf/leaving", "never pays twice however often"],
  ["Two tabs: the server's running jobs aren't read", BP_RUN, "const job = list?.jobs?.find((j) => latest.current.page.fill(j.choices));", "const job = undefined as (Followed & Progress) | undefined;", "brandperf/leaving", "even when the second browser remembers nothing"],
  ["Two tabs: a run found there isn't remembered", BP_RUN, "      remember(where, run);\n", "", "brandperf/leaving", "even when the second browser remembers nothing"],
  ["Two tabs: another window's run isn't shown", BP_MEMORY, `  window.addEventListener("storage", elsewhere);\n`, "", "brandperf/leaving", "another window has just started"],
  ["Two tabs: another window's run replaces a report", BP_RUN, "      if (latest.current.idle) void arrive(property);\n", "      void arrive(property);\n", "brandperf/leaving", "another window has just started"],
  ["The right run: another property's is followed (the cookie)", BP_RUN, `readStatus(run, where), read<Running>("running", { property: where })]);`, `readStatus(run, where), read<Running>("running", {})]);`, "brandperf/leaving", "even while the cookie still says the one before"],
  ["The right run: another property's is followed (its id)", BP_RUN, "...(property === undefined ? {} : { property })", "", "brandperf/leaving", "broken or someone else's memory"],
  ["The right run: it's still followed on another property", BP_RUN, "    return () => {\n      stop();\n      early.current = false;\n      turn.current += 1;\n    };\n  }, [ready, property, arrive]);", "    return () => {\n      stop();\n    };\n  }, [ready, arrive]);", "brandperf/leaving", "even while the cookie still says the one before"],
  ["The right run: it's started for the property picked since", BP_RUN, "property: where, unlessSaved", "property: latest.current.page.property, unlessSaved", "brandperf/leaving", "was selected when it was asked for"],
  ["The right run: a newer one replaces this browser's own", BP_RUN, "      let run = recall(where);\n", "      let run = null as Followed | null;\n", "brandperf/leaving", "is the one this browser started"],
  ["The right run: one in a language this form can't ask for", BP, "    if (choices.languageCode !== LANGUAGE) return false;\n", "", "brandperf/leaving", "is the one this browser started"],
  ["The right run: broken memory is believed", BP_MEMORY, `return words.every((word) => typeof word === "string") && id ? { id, choices: c } : null;`, "return { id, choices: c };", "brandperf/leaving", "broken or someone else's memory"],
  ["Typing: a run's choices replace what someone typed", BP, "    if (typed) return false;\n", "", "brandperf/leaving", "never puts a run's choices over something typed"],
  ["Typing: a run is followed for other choices than those typed", BP, "    if (typed) return false;\n", "    if (typed) return true;\n", "brandperf/leaving", "never puts a run's choices over something typed"],
  ["Typing: a competitor being typed doesn't count", BP, `competitors.length > 0 || competitorDraft !== "" || country`, "competitors.length > 0 || country", "brandperf/leaving", "never puts a run's choices over something typed"],
  ["Typing: the brand's case doesn't count", BP_MODEL, "a.brand === b.brand &&", "a.brand.toLowerCase() === b.brand.toLowerCase() &&", "brandperf/leaving", "never puts a run's choices over something typed"],
  ["Typing: a run's choices move to another property", BP, "    if (!asFilled) return;\n", "    return;\n", "brandperf/leaving", "puts each property's own form back"],
  ["Typing: what someone typed is cleared with the property", BP, "    if (!asFilled) return;\n", "", "brandperf/leaving", "puts each property's own form back"],
  // Brand Performance: after the app restarts
  ["Restart: coming back starts it again", BP_RUN, "        setLost(run);\n        return;\n", `        setLost(run);\n        ${PAY("/api/geo/brand-performance/job")}\n        return;\n`, "brandperf/leaving", "never starts it again"],
  ["Restart: nothing is said when someone comes back", BP_RUN, "        setLost(run);\n        return;\n", "        return;\n", "brandperf/leaving", "never starts it again"],
  ["Restart: it's only said once", BP_RUN, "        setLost(run);\n        return;\n", "        setLost(run);\n        forget(where, run.id);\n        return;\n", "brandperf/leaving", "keeps saying so until"],
  ["Restart: it can't be dismissed", BP_RUN, "    if (gone) forget(now.property, gone.id);\n", "", "brandperf/leaving", "keeps saying so until"],
  ["Restart: an open page says to try again", BP_RUN, `if (now.error === "unknown_job") setLost(run);\n      else {`, "{", "brandperf/leaving", "a page that's still open"],
  ["Restart: an open page starts it again", BP_RUN, `if (now.error === "unknown_job") setLost(run);`, `if (now.error === "unknown_job") { setLost(run); ${PAY("/api/geo/brand-performance/job")} }`, "brandperf/leaving", "a page that's still open"],
  // Brand Performance: a saved report with other competitors
  ["Other competitors: nothing is said", BP, "{differs && <DifferentCompetitors", "{false && <DifferentCompetitors", "brandperf/leaving", "opens free, says what it used"],
  ["Other competitors: the new one isn't asked about", BP, "onAsk={() => setAsking({ choices: form, property })}", "onAsk={() => void run(form, { force: true })}", "brandperf/leaving", "opens free, says what it used"],
  ["Other competitors: Cancel runs it", BP, "onCancel={question.no}", "onCancel={question.yes}", "brandperf/leaving", "opens free, says what it used"],
  ["Other competitors: the old report opens instead of a new run", BP, "run(asking.choices, { force: true, approved: true, only: asking.property })", "run(asking.choices, { approved: true, only: asking.property })", "brandperf/leaving", "opens free, says what it used"],
  ["Other competitors: the report doesn't say which it used", BP, "                  <UsedCompetitors used={used} />\n", "", "brandperf/leaving", "opens free, says what it used"],
  ["Other competitors: they aren't saved with the report", JOBS, "jobId: id, competitors: choices.competitors }", "jobId: id }", "brandperf/leaving", "opens free, says what it used"],
  ["Other competitors: their order asks to pay again", BP_MODEL, "[...new Set(list.map((name) => name.trim().toLowerCase()))].sort()", "[...new Set(list.map((name) => name.trim().toLowerCase()))]", "brandperf/leaving", "but not for their order or case"],
  ["Other competitors: their case asks to pay again", BP_MODEL, "name.trim().toLowerCase()))].sort()", "name.trim()))].sort()", "brandperf/leaving", "but not for their order or case"],
  ["Other competitors: not known looks like finding its own", BP_MODEL, "(list as string[]) : null;", "(list as string[]) : [];", "brandperf/leaving", "but not for their order or case"],
  ["Other competitors: not known says nothing", BP, "!sameCompetitors(used, form.competitors) : form.competitors.length > 0)", "!sameCompetitors(used, form.competitors) : false)", "brandperf/leaving", "but not for their order or case"],
  ["Other competitors: it's said about another brand's report", BP, "!isDemo && sameSubject(shown, form) && ", "!isDemo && ", "brandperf/leaving", "only about the report's own brand"],
  // Brand Performance: a report that's paid for but isn't saved yet
  ["Not saved: it's only in memory", KEPT, "  state().entries.set(kept.id, entry);\n  entry.onDisk = write(kept);", "  state().entries.set(kept.id, entry);", "brandperf/unsaved", "before it's first saved"],
  ["Not saved: a restart loses it", KEPT, "if (kept) now.entries.set(id, { kept, onDisk: true, waiting: true, saving: null });", "if (kept) continue;", "brandperf/unsaved", "is still there, free, and can be saved once"],
  ["Not saved: the same request pays again", JOBS, "  const kept = waitingByKey(key);\n  return kept && fromKept(kept.kept);\n", "  return null;\n", "brandperf/unsaved", "answers the same request for free"],
  ["Not saved: the same request pays again after a restart", JOBS, "  const kept = waitingByKey(key);\n  return kept && fromKept(kept.kept);\n", "  const kept = waitingByKey(key);\n  return kept && (jobs().get(kept.kept.id) ?? null);\n", "geo/kept", "survives a restart"],
  ["Not saved: Analyze pays again", `${API}/shared.ts`, "const waiting = waitingBySubject(subject, scope);", "const waiting = null as ReturnType<typeof waitingBySubject>;", "brandperf/unsaved", "is opened by Analyze with other competitors too"],
  ["Not saved: it opens over a newer saved one", `${API}/shared.ts`, "if (waiting && (!saved || Date.parse(saved.savedAt) < waiting.kept.finishedAt))", "if (waiting)", "brandperf/unsaved", "only opens if it's newer"],
  ["Not saved: an older saved one opens over it", `${API}/shared.ts`, "if (waiting && (!saved || Date.parse(saved.savedAt) < waiting.kept.finishedAt))", "if (waiting && !saved)", "brandperf/unsaved", "only opens if it's newer"],
  ["Not saved: a save that's only slow hides the report", JOBS, `await inTime(saving, SAVE_WAIT, () => new Error("still saving")).catch(`, "await saving.catch(", "brandperf/unsaved", "when the first save is only slow"],
  ["Not saved: the page isn't told", `${API}/status/route.ts`, "unsaved: waiting ? { id, onDisk: waiting.onDisk } : undefined,", "", "brandperf/unsaved", "is shown as finished but not saved"],
  ["Saving again: an earlier save that worked is saved again", KEPT, "const before = first ? null : await savedByJob(id);", "const before = null as { id: string } | null;", "brandperf/unsaved", "worked but said it failed"],
  ["Saving again: an earlier save that worked is saved again (real database)", KEPT, "const before = first ? null : await savedByJob(id);", "const before = null as { id: string } | null;", "geo/kept", "is saved once when the first save worked"],
  ["Saving again: it's saved even when that can't be checked", KEPT, "await savedByJob(id);\n      const saved", "await savedByJob(id).catch(() => null);\n      const saved", "brandperf/unsaved", "saves nothing when it can't tell"],
  ["Saving again: two at once save it twice", KEPT, "  entry.saving ??= (async", "  entry.saving = (async", "brandperf/unsaved", "when several save it at once"],
  ["Saving again: it's thrown away when that fails", KEPT, "    } finally {\n      entry.saving = null;\n    }\n  })();", "    } finally {\n      entry.saving = null;\n      release(id);\n    }\n  })();", "brandperf/unsaved", "when it fails again"],
  ["Saving again: any property can", KEPT, `  if (entry.kept.scope !== scope) throw new SaveRefused("other_property");\n`, "", "brandperf/unsaved", "is only for the property the report belongs to"],
  ["Saving again: the site isn't checked", `${API}/save/route.ts`, "  if (refused) return refused;\n", "", "brandperf/unsaved", "is only for the property the report belongs to"],
  ["Saving again: one already saved can be found by any property", KEPT, "if (saved && saved.scope === scope) return saved.id;", "if (saved) return saved.id;", "geo/kept", "survives a restart"],
  ["Not saved: other properties see it", KEPT, "waiting((kept) => kept.scope === scope);", "waiting(() => true);", "brandperf/unsaved", "is only for the property the report belongs to"],
  ["Not saved: other properties open it", KEPT, "kept.subject === subject && kept.scope === scope", "kept.subject === subject", "brandperf/unsaved", "is only for the property the report belongs to"],
  ["The disk: one that can't be read looks empty", KEPT, "    throw new KeptUnavailable(err);", "    return now.entries;", "brandperf/unsaved", "can't tell what's being kept"],
  ["The disk: one that couldn't be written isn't in memory either", KEPT, "  entry.onDisk = write(kept);\n}", "  entry.onDisk = write(kept);\n  if (!entry.onDisk) state().entries.delete(kept.id);\n}", "brandperf/unsaved", "still keeps the report while the app is open"],
  ["The disk: files it can't read are deleted", KEPT, "        unreadable += 1;\n", "        unreadable += 1;\n        fs.rmSync(path.join(dir, name));\n", "brandperf/unsaved", "leaves files it can't read alone"],
  ["The disk: a file under another job's name is believed", KEPT, "const ok = kept.id === id && ", "const ok = ", "brandperf/unsaved", "leaves files it can't read alone"],
  ["The disk: others can read the file", KEPT, `"w", 0o600)`, `"w", 0o644)`, "geo/kept", "only its owner can read the file"],
  ["The limit: there isn't one", JOBS, "  if (noRoom()) throw new Error(NO_ROOM);\n", "", "brandperf/unsaved", "there's a limit"],
  ["The limit: running ones don't need room", JOBS, "keptCount() + others >= KEPT_MAX", "keptCount() >= KEPT_MAX", "brandperf/unsaved", "there's a limit"],
  ["The limit: files it can't read don't take up room", KEPT, "all().size + state().unreadable;", "all().size;", "brandperf/unsaved", "leaves files it can't read alone"],
  ["On the page: one that isn't saved looks saved", BP_RUN, "unsavedId: found.unsaved?.id ?? null,", "unsavedId: null,", "brandperf/unsaved", "saves it for free with one press"],
  ["On the page: a new one is looked for in the cookie's property", BP_RUN, `const list = await read<Running>("running", { property: where });`, `const list = await read<Running>("running", {});`, "brandperf/unsaved", "saves it for free with one press"],
  ["On the page: Save starts an analysis", BP_RUN, "const answer = await fetch(`${API}/save`, {", "const answer = await fetch(`${API}/job`, {", "brandperf/unsaved", "saves it for free with one press"],
  ["On the page: it isn't offered again", BP_RUN, "      setUnsaved(list?.unsaved ?? []);\n", "", "brandperf/unsaved", "is offered when the page is opened again"],
  ["On the page: one can be opened over a run", "brandperf/Unsaved.tsx", "onClick={() => onOpen(report)} disabled={busy}", "onClick={() => onOpen(report)}", "brandperf/unsaved", "can't be opened over a run"],
  // Brand Performance: when it can't tell, nothing starts
  ["Can't tell: a failed look for a saved report pays", `${API}/job/route.ts`, "const free = await freeReport(choices, scope);\n        if (free)", "const free = await freeReport(choices, scope).catch(() => null);\n        if (free)", "brandperf/property", "the look for a saved report fails"],
  ["Can't tell: a failed look for another property's pays", `${API}/job/route.ts`, "(await savedElsewhere(subject, scope));", "(await savedElsewhere(subject, scope).catch(() => false));", "brandperf/property", "the look for another property's fails"],
  ["Can't tell: a failed second look pays", `${API}/job/route.ts`, "const free = await freeReport(choices, scope);\n        if (free)", "const free = await freeReport(choices, scope).catch(() => null);\n        if (free)", "brandperf/property", "when a later look fails"],
  ["Can't tell: the page's look says there's none", `${API}/job/route.ts`, "    return NextResponse.json(free ? { found: true, ...free } : { found: false });\n  } catch (err) {\n    return refusal(err);", "    return NextResponse.json(free ? { found: true, ...free } : { found: false });\n  } catch {\n    return NextResponse.json({ found: false });", "brandperf/property", "only asked to look"],
  ["Can't tell: the page asks to start one anyway", BP_RUN, "          if (!saved || saved.error) return stop(() => setRefused(saved?.message ?? UNCHECKED));\n          if (saved.found", "          if (saved?.found", "brandperf/property", "asks for nothing else"],
  ["Can't tell: the page doesn't say why", BP, "{refused && (", "{false && (", "brandperf/property", "asks for nothing else"],
  ["Can't tell: what was on the page is gone", BP_RUN, "        putBack(was);\n        then();", "        then();", "brandperf/property", "puts back what was there"],
  ["Can't tell: a run looks gone", `${API}/status/route.ts`, `{ status: "unknown", error: "saved_unavailable" }`, `{ status: "error", error: "unknown_job" }`, "brandperf/property", "doesn't say a run is gone"],
  ["Can't tell: a run that was never heard from looks like it's running", BP_RUN, "setError(running ? STILL_RUNNING : CANT_CHECK);", "setError(STILL_RUNNING);", "brandperf/property", "doesn't say a run is gone"],
  ["Can't tell: an earlier answer still means it's running", BP_RUN, `running = now?.status === "running";`, `running ||= now?.status === "running";`, "brandperf/property", "only an earlier answer said so"],
  ["Can't tell: a site the account doesn't have is used", `${API}/shared.ts`, `return refused ? { refused } : { scope: brainScopeOf(site ?? "") };`, `return { scope: brainScopeOf(site ?? String(property)) };`, "brandperf/property", "for a site the account doesn't have"],
  ["A finished run: only exactly the same one is noticed", JOBS, "job.scope === brain && about(job.choices) === subject)", "job.scope === brain && about(job.choices) === subject && !job.choices.competitors.length)", "brandperf/jobs", "with other competitors finishes"],
  ["A finished run: only the newest to start is noticed", JOBS, "    .map((job) => job.id)\n    .join();", "    .map((job) => job.id)\n    .pop() ?? \"\";", "brandperf/jobs", "an older one finishes last"],
  // Brand Performance: one property at a time
  ["One property: paying for a new one isn't asked about", `${API}/job/route.ts`, "const ask = body.approved !== true && (await savedElsewhere(subject, scope));", "const ask = false;", "brandperf/property", "only paid for after a yes"],
  ["One property: a yes isn't enough", `${API}/job/route.ts`, "const ask = body.approved !== true && (await", "const ask = (await", "brandperf/property", "only paid for after a yes"],
  ["One property: the page says yes by itself", BP_RUN, "if (job?.ask) return stop(() => setAsk({ choices, property: where, reason: job.ask!, force: !!opts?.force }));", "if (job?.ask) return void run(choices, { approved: true, force: !!opts?.force });", "brandperf/property", "only a yes starts one"],
  ["One property: the page's yes isn't sent", BP_RUN, "...(opts?.approved ? { approved: true } : {})", "", "brandperf/property", "only a yes starts one"],
  ["One property: a yes is used for another property", BP_RUN, `      if (opts && "only" in opts && (!latest.current.page.ready || opts.only !== latest.current.page.property)) return;\n`, "", "brandperf/property", "never uses a yes for another property"],
  ["One property: the question stays when another is picked", BP_RUN, "      setAsk(null);\n      setUnsaved([]);", "      setUnsaved([]);", "brandperf/property", "never uses a yes for another property"],
  ["One property: the competitors question stays when another is picked", BP, "    void Promise.resolve().then(() => setAsking(null));\n", "", "brandperf/property", "never uses a yes for another property"],
  ["One property: a late answer is shown on another's page", BP_RUN, "        if (turn !== runId.current) return;\n        show(found);", "        show(found);", "brandperf/property", "after another property was picked"],
  ["One property: the lists have every property's", BP_SAVED, "list.saved.filter((report) => opensHere(report.scope, brain))", "list.saved.filter(() => true)", "brandperf/property", "lists this property's reports"],
  ["One property: the lists don't say there are others", BP_SAVED, "  if (!count) return null;\n", "  return null;\n", "brandperf/property", "lists this property's reports"],
  ["One property: one with no property doesn't say so", BP_SAVED, "{list.selected && !r.scope && <NoProperty />}", "", "brandperf/property", "lists this property's reports"],
  ["One property: the banner opens one with no property", BP, "const newest = list.saved.find((r) => r.scope === brain) ?? null;", "const newest = list.saved[0] ?? null;", "brandperf/property", "lists this property's reports"],
  ["One property: the lists don't wait to know which it is", BP_SAVED, "  if (!known) return", "  if (false) return", "brandperf/property", "until it's known which property"],
  ["One property: the charts mix properties", BP_MODEL, " && r.scope === newest.scope", "", "brandperf/property", "never charts two properties'"],
  ["One property: a saved report's page shows any property's", "brandperf/SavedReportView.tsx", `opensHere(scope, brainScopeOf(selected?.siteUrl ?? ""))`, "true", "brandperf/property", "only shows while its own property is selected"],
  ["One property: a saved report's page flashes up another's", "brandperf/SavedReportView.tsx", "if (loading ? sameProperty : ", "if (loading || ", "brandperf/property", "never flashes up"],
  ["One property: nobody can reach one with no property", BP_MODEL, "!selectedBrain || !reportBrain || ", "!selectedBrain || ", "brandperf/property", "always opens when it has no property"],
  ["One property: nobody can reach any with none selected", BP_MODEL, "!selectedBrain || !reportBrain || ", "!reportBrain || ", "brandperf/property", "always opens when it has no property"],
  // Brand Performance: reading saved reports from the real database
  ["Real reads: a database error looks like none", FOUND, "    throw new SavedUnavailable(err);", "    return [];", "geo/kept", "never says there's none"],
  ["Real reads: a database that didn't open looks like none", FOUND, `if (!client) throw new Error("the database isn't open");`, "if (!client) return [];", "geo/kept", "never says there's none"],
  ["Real reads: ones waiting to go into the database are missed", FOUND, `bufferList("brandperf").filter(waits)`, `bufferList("brandperf").filter(() => false)`, "geo/kept", "still waiting to go into the database"],
  ["Real reads: one that moves is missed", FOUND, "    const waiting = bufferList(\"brandperf\").filter(waits);\n    const client = await historyDb();\n    if (!client) throw new Error(\"the database isn't open\");\n    const { rows } = await client.query(\n      `SELECT id, scope, meta, data, created_at FROM history WHERE tool = 'brandperf' AND ${where} ORDER BY created_at DESC LIMIT ${limit + SPARE}`,\n      params,\n    );", "    const client = await historyDb();\n    if (!client) throw new Error(\"the database isn't open\");\n    const { rows } = await client.query(\n      `SELECT id, scope, meta, data, created_at FROM history WHERE tool = 'brandperf' AND ${where} ORDER BY created_at DESC LIMIT ${limit + SPARE}`,\n      params,\n    );\n    const waiting = bufferList(\"brandperf\").filter(waits);", "geo/kept", "moves into the database while it's looking"],
  ["Real reads: any Brain's is opened", FOUND, `"query = $1 AND COALESCE(scope, '') = $2",`, `"query = $1 AND $2::text IS NOT NULL",`, "geo/kept", "finds only this Brain's"],
  ["Real reads: any Brain's waiting one is opened", FOUND, `(row) => row.query === query && (row.scope ?? "") === brainScopeOf(scope),`, "(row) => row.query === query,", "geo/kept", "still waiting to go into the database"],
  ["Real reads: a similar site's is found", FOUND, "left(query, length($1::text)) = $1::text", "query LIKE $1 || '%'", "geo/kept", "not a similar site's"],
  ["Real reads: a sample is opened", FOUND, " || report.demo) return null;", ") return null;", "geo/kept", "passes over ones it can't read"],
  // Brand Performance: whose numbers are whose
  ["Brands: a user with no row is #1", REPORT, "  if (!merged.has(brand)) merged.set(brand, { mentions: 0, volume: 0, sources: [] });\n", "", "geo/brandperf", "is last with 0%"],
  ["Brands: a competitor the user typed can be their own brand", REPORT, "competitorNames(opts.competitors ?? [], brand).slice(0, 4)", "(opts.competitors ?? []).map((c) => c.trim()).filter(Boolean).slice(0, 4)", "geo/brandperf", "never include the user's own brand"],
  ["Brands: a similar name's score beats the exact one", ROWS, "const exact = scores.filter((score) => exactly(score.brand, competitors).length);", "const exact: T[] = [];", "geo/brandRows", "takes the exact name's score"],
  ["Brands: a competitor can be the user's brand", ROWS, "name && !sameName(name, brand) && all.findIndex", "name && all.findIndex", "geo/brandRows", "the user's own brand"],
  ["Brands: a competitor can be there twice", ROWS, " && all.findIndex((other) => sameName(other, name)) === i);", ");", "geo/brandRows", "repeats and the user's own brand"],
  // AI Responses: the save route
  ["Samples: the save route saves them", SAVE, "sent.answers.filter((answer) => !isSampleAnswer(answer));", "sent.answers;", "saving/route", "refuses a run of only samples"],
  ["Samples: the save route saves an empty run", SAVE, `  if (answers.length === 0) return NextResponse.json({ error: "sample_answers" }, { status: 400 });\n`, "", "saving/route", "refuses a run of only samples"],
  ["Samples: the save route keeps a comparison made with one", SAVE, "{ ...sent, answers, analysis: null }", "{ ...sent, answers }", "saving/route", "saves only the real answer of a mix"],
  ["Samples: a real answer that starts like one isn't saved", "lib/geo/ai-responses.ts", `  Array.isArray(a?.sources) &&\n  a.sources.some((s) => s?.url === "https://example.com/guide");`, "  true;", "saving/route", "only looks a little like a sample"],
  // Brand Performance: a new analysis is only paid for after the price question (Dec 2)
  ["Price: the server starts one without a yes", `${API}/job/route.ts`, "if (!joined && body.approved !== true) {", "if (false) {", "brandperf/price", "starts nothing without a yes"],
  ["Price: a yes from another request is used", `${API}/job/route.ts`, "if (!joined && body.approved !== true) {", "if (!joined && body.approved === false) {", "brandperf/price", "starts nothing without a yes"],
  ["Price: a full store is asked about instead of refused", `${API}/job/route.ts`, "      if (noRoom()) throw new Error(NO_ROOM);\n      return NextResponse.json({ ask: \"price\", choices });", "      return NextResponse.json({ ask: \"price\", choices });", "brandperf/unsaved", "there's a limit"],
  ["Price: joining a running one asks", `${API}/job/route.ts`, "if (!joined && body.approved !== true) {", "if (body.approved !== true) {", "brandperf/price", "joins a running one, or one that isn't saved yet, without asking"],
  ["Price: Re-run's yes opens the saved report instead", BP, "{ approved: true, force: ask.force, only: ask.property }", "{ approved: true, only: ask.property }", "brandperf/price", "Re-run asks too"],
  ["Price: the page's yes isn't sent", BP, "{ approved: true, force: ask.force, only: ask.property }", "{ force: ask.force, only: ask.property }", "brandperf/price", "a yes starts exactly one"],
  ["Price: the question doesn't say what it costs", BP, "{question.why} A new one uses {priceOf(question.choices)}", "{question.why}", "brandperf/price", "a yes starts exactly one"],
  // AI Responses: each site keeps its own saved runs (Dec 2)
  ["AI Responses saving: another site's old runs are removed", SAVE, "KEEP_RUNS, scope).catch", "KEEP_RUNS).catch", "saving/route", "never removes another site's runs"],
  ["AI Responses saving: it's saved for the cookie's site", SAVE, "      dedupe: false,\n      scope,\n", "      dedupe: false,\n", "saving/route", "is saved for the site the page names"],
  ["AI Responses saving: a site the account doesn't have is used", SAVE, "    if (refused) return refused;\n    scope = brainScopeOf", "    scope = brainScopeOf", "saving/route", "refuses one the account doesn't have"],
  ["AI Responses saving: the page doesn't say which site", AIR_RUN, "          ...(where === undefined ? {} : { property: where }),\n", "", "airesponses/spend", "then compares and saves the answers"],
  // AI Responses and Prompt Research: paid results that couldn't be saved (Dec 2)
  ["Unsaved results: a failed save keeps nothing", KEPT_RESULTS, "    entry.waiting = true;\n    return { unsaved: { id, onDisk: entry.onDisk } };", "    return { unsaved: null };", "saving/unsaved", "Prompt Research: says it couldn't be saved"],
  ["Unsaved results: Prompt Research doesn't say so", "app/api/geo/prompt-research/route.ts", "{ ...report, saveFailed: true, unsaved: saved.unsaved }", "report", "saving/unsaved", "Prompt Research: says it couldn't be saved"],
  ["Unsaved results: an earlier save that worked is saved again", KEPT_RESULTS, "const before = first ? null : await savedByKeptId(entry.kept.tool, entry.kept.id);", "const before = null as { id: string } | null;", "saving/unsaved", "first save worked but said it failed"],
  ["Unsaved results: it's saved when that can't be checked", KEPT_RESULTS, "scope: brainScopeOf(rows[0].scope ?? \"\") } : null;\n  } catch (err) {\n    throw new SavedUnavailable(err);", "scope: brainScopeOf(rows[0].scope ?? \"\") } : null;\n  } catch {\n    return null;", "saving/unsaved", "saves nothing when it can't tell"],
  ["Unsaved results: two at once save it twice", KEPT_RESULTS, "  entry.saving ??= (async", "  entry.saving = (async", "saving/unsaved", "AI Responses: keeps the paid answers"],
  ["Unsaved results: another site can save it", KEPT_RESULTS, "  if (entry.kept.scope !== brain) throw new SaveRefused(\"other_property\");\n", "", "saving/unsaved", "only listed and saved for its own site"],
  ["Unsaved results: another site sees it", KEPT_RESULTS, "e.waiting && e.kept.tool === tool && e.kept.scope === brain", "e.waiting && e.kept.tool === tool", "saving/unsaved", "only listed and saved for its own site"],
  ["Unsaved results: once saved, another site is told about it", KEPT_RESULTS, "if (saved && saved.scope === brain) return saved.id;", "if (saved) return saved.id;", "saving/unsaved", "only listed and saved for its own site"],
  ["Unsaved results: there's no limit", KEPT_RESULTS, "if (all().size + state().unreadable < KEPT_MAX) {", "if (true) {", "saving/unsaved", "there's a limit"],
  ["Unsaved results: Prompt Research's page doesn't say so", "prompts/PromptResearchView.tsx", "if (json.saveFailed) onNotSaved(json.unsaved ?? null, input.seed);", "if (false) onNotSaved(json.unsaved ?? null, input.seed);", "prompts/spend", "says when it couldn't be saved"],
  ["Unsaved results: AI Responses' page doesn't say so", AIR_RUN, "} else if (json && \"unsaved\" in json) notSaved.current?.(json.unsaved ?? null, question);", "}", "airesponses/spend", "says when paid answers couldn't be saved"],
  ["Unsaved results: saving again pays", "airesponses/Unsaved.tsx", "const answer = await fetch(API, {", "const answer = await fetch(\"/api/geo/ai-responses\", {", "airesponses/spend", "says when paid answers couldn't be saved"],
  ["Unsaved results: saving again is for the cookie's site", "airesponses/Unsaved.tsx", "...(where === undefined ? {} : { property: where })", "", "prompts/spend", "says when it couldn't be saved"],
  // Brand Performance: looking at reports
  ["Brand Performance: switching views starts one", BP, "    setLayout(next);\n    setPicked(null);\n", "    setLayout(next);\n    analyze(true);\n    setPicked(null);\n", "brandperf/spend", "has the report first"],
  ["Brand Performance: picking something starts one", BP, "onPick={setPicked} />", "onPick={(p) => { setPicked(p); analyze(true); }} />", "brandperf/spend", "never spends or deletes \\(/geo/brand-performance\\)"],
  ["Brand Performance: picking a saved report starts one", BP, "onPick={setPickedSaved} />", "onPick={(id) => { setPickedSaved(id); analyze(true); }} />", "brandperf/spend", "never spends or deletes \\(/geo/brand-performance\\?view=saved\\)"],
  ["Brand Performance: opening a saved report's page starts one", "brandperf/SavedReportView.tsx", "  usePageTitle(tab);\n", `  usePageTitle(tab);\n  ${PAY("/api/geo/brand-performance/job")}\n`, "brandperf/spend", "when a saved report opens by itself"],
  ["Brand Performance: a saved report's tab has no name", "brandperf/SavedReportView.tsx", "  usePageTitle(tab);\n", "", "brandperf/spend", "names a saved report's tab"],
  ["Brand Performance: deleting doesn't ask", BP_SAVED, "<button type=\"button\" onClick={() => ask(report)} aria-label=", "<button type=\"button\" onClick={() => void fetch(`/api/history/${report.id}`, { method: \"DELETE\" })} aria-label=", "brandperf/spend", "deletes only that one"],
  ["Brand Performance: deleting from the details doesn't ask", BP_SAVED, "onClick={() => ask(report)} className=\"rn-btn w-full\"", "onClick={() => void fetch(`/api/history/${report.id}`, { method: \"DELETE\" })} className=\"rn-btn w-full\"", "brandperf/spend", "asks again from the details panel"],
  ["Brand Performance: Cancel deletes", BP_SAVED, "onCancel={() => setAsking(null)}", "onCancel={() => void remove()}", "brandperf/spend", "deletes only that one"],
  ["Brand Performance: deleting one deletes them all", BP_SAVED, "`/api/history/${encodeURIComponent(asking.id)}`", "`/api/history?tool=brandperf`", "brandperf/spend", "deletes only that one"],
  ["Brand Performance: reports on different brands are compared", BP_MODEL, "r.query === newest.query && ", "", "brandperf/charts", "are only compared with"],
  // The sample
  ["Sample: there's no banner", BP, "{isDemo ? (\n                <SampleBanner", "{false ? (\n                <SampleBanner", "brandperf/sample", "in a banner that stays in view"],
  ["Sample: the banner scrolls away", BP, "sticky -top-3 z-10", "z-10", "brandperf/sample", "in a banner that stays in view"],
  ["Sample: the cards don't say so", "brandperf/Report.tsx", "const heading = report.demo ? (", "const heading = false ? (", "brandperf/sample", "in a banner that stays in view"],
  ["Sample: the totals don't say so", "brandperf/Report.tsx", "tag={report.demo ? <SampleTag small /> : undefined}", "", "brandperf/sample", "in a banner that stays in view"],
  ["Sample: the details panel doesn't say so", "brandperf/BrandDetails.tsx", "    report.demo ? (", "    false ? (", "brandperf/sample", "in a banner that stays in view"],
  ["Sample: notes and questions don't say so", BP_MODEL, `report.demo ? "Brand performance (sample report, made-up numbers)" : `, "", "brandperf/sample", "in its file, notes, copies and questions"],
  ["Sample: its file doesn't say so", BP_MODEL, `\${report.demo ? "sample-" : ""}`, "", "brandperf/sample", "in its file, notes, copies and questions"],
  ["Sample: Ask AI is given its numbers", BP, "shown && !shown.demo && layout", "shown && layout", "brandperf/sample", "in its file, notes, copies and questions"],
  ["Sample: it's shown with the saved reports", BP, `{layout === "saved" ? (\n          <SavedReports`, `{layout === "saved" && !shown ? (\n          <SavedReports`, "brandperf/sample", "is never one of the saved reports"],
  ["One property: another property's report stays on the screen", BP, "if (!first || !report || builtIn) loadDemo(", "if (!report || builtIn) loadDemo(", "brandperf/sample", "replaces another property's report"],
  ["One property: a folder's own property doesn't count as another", BP, "const at = `${brain} ${propertyDomain}`;", "const at = propertyDomain;", "brandperf/property", "takes it off the screen"],
  ["Sample: the run that answered with it looks real", BP, "const isDemo = !!shown?.demo;", "const isDemo = !!shown?.demo && builtIn;", "brandperf/sample", "when DataForSEO isn't set up"],
  ["Sample: a real report says Sample too", "brandperf/Report.tsx", "const heading = report.demo ? (", "const heading = true ? (", "brandperf/sample", "never says Sample"],
  // Icons and pictures
  ["Safety: the question's sites are contacted", AIR, "<SiteText untrusted>{prompt}</SiteText>", "<SiteText>{prompt}</SiteText>", "airesponses/safe", "shows no picture from an answer"],
  ["Safety: the analysis's sites are contacted", "airesponses/parts.tsx", "<SiteText untrusted>{item}</SiteText>", "<SiteText>{item}</SiteText>", "airesponses/safe", "shows no picture from an answer"],
  ["Safety: sites in the analysis's summary are contacted", ANALYSIS, "<SiteText untrusted>{analysis.intentSummary}</SiteText>", "<SiteText>{analysis.intentSummary}</SiteText>", "airesponses/safe", "shows no picture from an answer"],
  ["Safety: the brands it names are contacted", ANALYSIS, "<SiteIcon site={brand.name} size={14} untrusted />", "<SiteIcon site={brand.name} size={14} />", "airesponses/safe", "shows no picture from an answer"],
  ["Safety: the picked brand is contacted", "airesponses/AnswerDetails.tsx", `<InspectorHead kind="Brand mentioned" site={brand.name} untrusted`, `<InspectorHead kind="Brand mentioned" site={brand.name}`, "airesponses/safe", "whatever is picked"],
  ["Safety: sites in an assistant's searches are contacted", ANSWER, "<SiteText untrusted>{query}</SiteText>", "<SiteText>{query}</SiteText>", "airesponses/safe", "shows no picture from an answer"],
  ["Safety: answers load pictures", ANSWER, `<Markdown text={answer.answer} images="local"`, `<Markdown text={answer.answer} images="any"`, "airesponses/safe", "shows no picture from an answer"],
  ["Safety: cited sites are contacted when AI chat wrote the question", AIR, "setByChat(madeByChat(record));", "setByChat(false);", "airesponses/safe", "except when AI chat wrote the question"],
  ["Safety: sites in prompts are contacted (cards)", "prompts/PromptCards.tsx", "<SiteText untrusted>{card.prompt}</SiteText>", "<SiteText>{card.prompt}</SiteText>", "airesponses/safe", "its prompts or topic name"],
  ["Safety: sites in prompts are contacted (table)", "prompts/PromptTable.tsx", "<SiteText untrusted>{r.card.prompt}</SiteText>", "<SiteText>{r.card.prompt}</SiteText>", "airesponses/safe", "its prompts or topic name"],
  ["Safety: sites in prompts are contacted (details)", "prompts/PromptDetails.tsx", "<SiteText untrusted>{card.prompt}</SiteText>", "<SiteText>{card.prompt}</SiteText>", "airesponses/safe", "its prompts or topic name"],
  ["Safety: a site in the topic is contacted", PR, "<SiteText untrusted>{shown.seed}</SiteText>", "<SiteText>{shown.seed}</SiteText>", "airesponses/safe", "its prompts or topic name"],
  ["Safety: brand names are contacted", "brandperf/charts.tsx", "<SiteIcon site={name} size={14} untrusted />", "<SiteIcon site={name} size={14} />", "airesponses/safe", "for a brand, or for a site"],
  ["Safety: brand names on the chart are contacted", "brandperf/charts.tsx", "<SiteIcon site={point.brand} size={14} untrusted />", "<SiteIcon site={point.brand} size={14} />", "airesponses/safe", "for a brand, or for a site"],
  ["Safety: sites in the insight are contacted", "brandperf/Report.tsx", "<SiteText untrusted>{report.insight}</SiteText>", "<SiteText>{report.insight}</SiteText>", "airesponses/safe", "for a brand, or for a site"],
  ["Safety: sites in the priorities are contacted", "brandperf/Priorities.tsx", "<SiteText untrusted>{opp.detail}</SiteText>", "<SiteText>{opp.detail}</SiteText>", "airesponses/safe", "for a brand, or for a site"],
  ["Safety: your address in a report is contacted", "brandperf/charts.tsx", "untrusted={yours || !!report.demo}", "untrusted={!!report.demo}", "airesponses/safe", "by an address AI chat may have chosen"],
  ["Safety: the sample's sites are contacted", "brandperf/charts.tsx", "untrusted={yours || !!report.demo}", "untrusted={yours}", "airesponses/safe", "the built-in sample names"],
  ["Safety: the sample's sites are contacted (details)", "brandperf/BrandDetails.tsx", "untrusted={d.domain === report.domain || !!report.demo}", "untrusted={d.domain === report.domain}", "airesponses/safe", "the built-in sample names"],
  // Charts
  ["Charts: labels cover bubbles", "brandperf/scatter.ts", " && !spots.some((s) => covers(b, s))", "", "brandperf/charts", "no label over a bubble"],
  ["Charts: labels cover each other", "brandperf/scatter.ts", " && !taken.some((t) => overlaps(b, t))", "", "brandperf/charts", "no label over a bubble"],
  ["Charts: your slice joins the rest", "brandperf/charts.tsx", "you > 4 ?", "false ?", "brandperf/charts", "always with yours"],
  ["Charts: leaders begin somewhere else", "brandperf/scatter.ts", "leadersFrom: usual / 2", "leadersFrom: xMax", "brandperf/charts", "keeps where leaders begin"],
];

/** Links everything in `dir`, except what's in MINE, which is really copied. */
function fill(root, dir) {
  for (const entry of fs.readdirSync(path.join(frontend, dir))) {
    if (!dir && entry.startsWith(".")) continue;
    const rel = dir ? `${dir}/${entry}` : entry;
    const from = path.join(frontend, rel);
    const to = path.join(root, rel);
    if (MINE.includes(rel)) fs.cpSync(from, to, { recursive: true });
    else if (MINE.some((mine) => mine.startsWith(`${rel}/`))) {
      fs.mkdirSync(to);
      fill(root, rel);
    } else fs.symlinkSync(from, to);
  }
}

function copy(name, change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `geo-${name}-`));
  fill(root, "");
  if (change) {
    const [file, find, replace] = change;
    const at = path.join(root, /^(lib|app)\//.test(file) ? file : `components/${file}`);
    // A link would lead to the app's real file.
    if (fs.realpathSync(at) !== path.join(fs.realpathSync(root), path.relative(root, at))) throw new Error(`${file} isn't a real copy, so it can't be changed`);
    const before = fs.readFileSync(at, "utf8");
    if (!before.includes(find)) return { root, missing: true };
    fs.writeFileSync(at, before.replaceAll(find, () => replace));
  }
  return { root };
}

/** A SWAPS file with the change, in a temporary folder. `missing` when its code isn't there exactly once. */
function swap(name, [file, find, replace]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `geo-${name}-`));
  const rel = /^(lib|app)\//.test(file) ? file : `components/${file}`;
  const missing = fs.readFileSync(path.join(frontend, rel), "utf8").split(find).length !== 2;
  fs.writeFileSync(path.join(root, "swaps.json"), JSON.stringify([{ file: rel, find, replace }]));
  return { root, missing };
}

/** Runs some of the tests on a copy, or with a SWAPS file. `where` is "folder/file", and `pattern` is which tests, by name. */
const test = (root, where, pattern) =>
  new Promise((resolve) => {
    let out = "";
    const [folder, file] = where.split("/");
    const suite = SWAPPED[folder];
    const env = { ...guarded };
    if (!suite) env.GEO_ROOT = root;
    else if (root) env.SWAPS = path.join(root, "swaps.json");
    const child = spawn(process.execPath, [`--test-name-pattern=${pattern}`, path.join(frontend, suite ?? `components/${folder}/__tests__/run.mjs`), file], { cwd: frontend, env });
    let late = false;
    const stop = setTimeout(() => {
      late = true;
      child.kill();
    }, 180_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      clearTimeout(stop);
      const count = (word) => Number(new RegExp(`^# ${word} (\\d+)$`, "m").exec(out)?.[1] ?? 0);
      resolve({ code, late, passed: count("pass"), failed: count("fail"), cancelled: count("cancelled"), reason: /error: (?:\|-\n\s*)?(.*)/.exec(out.replace(/error: '?\d+ subtests? failed'?/g, ""))?.[1] ?? "" });
    });
  });

const only = process.argv.slice(2);
const chosen = MUTANTS.filter(([name]) => !only.length || only.some((o) => name.toLowerCase().includes(o.toLowerCase())));
if (!chosen.length) {
  console.error(`no mutant matches ${only.join(", ")}`);
  process.exit(1);
}
const problems = [];
const inParallel = async (list, work) => {
  const queue = list.map((item, i) => [item, i]);
  await Promise.all([0, 1, 2, 3].map(async () => { for (let next = queue.shift(); next; next = queue.shift()) await work(...next); }));
};

// The control: the same tests, on a copy with nothing changed.
const control = copy("control");
await inParallel([...new Set(chosen.map((m) => `${m[4]}\n${m[5]}`))], async (key) => {
  const [where, pattern] = key.split("\n");
  const run = await test(SWAPPED[where.split("/")[0]] ? null : control.root, where, pattern);
  if (run.code !== 0 || !run.passed || run.cancelled) problems.push(`the unchanged copy must pass "${pattern}" (${where}): ${run.passed} passed, ${run.failed} failed. ${run.reason}`);
});
fs.rmSync(control.root, { recursive: true, force: true });
console.log(problems.length ? "The unchanged copy failed." : "The unchanged copy passes.");

await inParallel(chosen, async ([name, file, find, replace, where, pattern], i) => {
  const { root, missing } = (SWAPPED[where.split("/")[0]] ? swap : copy)(String(i), [file, find, replace]);
  if (missing) problems.push(`"${name}": its code isn't in ${file} any more. Update the mutant.`);
  else {
    const run = await test(root, where, pattern);
    const caught = run.code !== 0 && run.failed > 0;
    console.log(`${caught ? "caught " : run.late ? "TOO SLOW" : "MISSED "} ${name}${caught ? `: ${run.reason.slice(0, 110)}` : ""}`);
    if (!caught) problems.push(run.late ? `"${name}" took too long, so it says nothing: run it again by itself` : `"${name}" wasn't noticed by "${pattern}" (${where})`);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

console.log(problems.length ? `\n${problems.join("\n")}` : `\nAll ${chosen.length} were caught.`);
process.exit(problems.length ? 1 : 0);
