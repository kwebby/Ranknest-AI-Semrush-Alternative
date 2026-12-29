// Checks the tests themselves: for each protection, makes a copy of these components without it and
// runs the test that should notice, which must fail. The unchanged copy runs first, and must pass, so
// a copy that's broken in some other way can't look like a caught one. From frontend/:
//
//   node components/aivis/__tests__/mutants.mjs            all of them (a few minutes)
//   node components/aivis/__tests__/mutants.mjs labs       only those whose name contains "labs"
//
// Nothing here changes the app's own files. Each copy is in a temporary folder, removed afterwards: its
// components/aivis is a real copy, and everything else in it is a link to frontend/.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guardedEnv } from "../../../lib/gsc/__tests__/guarded-env.mjs";

const guarded = guardedEnv();
const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const MINE = "components/aivis";

const KEYWORDS = "track/KeywordsPage.tsx";
const SHELL = "track/TrackShell.tsx";
const SOURCES = "track/KeywordSources.tsx";
const VIEW = "AiVisibilityView.tsx";
const START = "  // Arrow keys move between the two options";

/** [what's taken away, its file, the code, what replaces it, the test file, the test that must fail] */
const MUTANTS = [
  // Tracking runs
  ["opening Keywords starts a run", KEYWORDS, START, `  useEffect(() => { if (est) void start(); }, [est]);\n${START}`, "spend", "only reads, at every address"],
  ["a re-check link starts a run", KEYWORDS, START, `  useEffect(() => { if (est && params.get("recheck")) void start(); }, [est]);\n${START}`, "spend", "only reads, at every address"],
  ["reopening the Board starts a run", KEYWORDS, START, `  useEffect(() => { if (est && layout === "board") void start(); }, [est]);\n${START}`, "spend", "when its tab is opened again"],
  ["switching to the Board starts a run", KEYWORDS, "onView={setLayout}", "onView={(v) => { setLayout(v); void start(); }}", "spend", "has each page's views"],
  ["picking a card on the Board starts a run", KEYWORDS, "picked={picked?.key ?? null}\n                  onPick={setPicked}", "picked={picked?.key ?? null}\n                  onPick={(k) => { setPicked(k); void start(); }}", "spend", "/keywords\\?view=board: never spends"],
  ["picking a keyword in the table starts a run", KEYWORDS, "picked={picked?.key ?? null} onPick={setPicked}", "picked={picked?.key ?? null} onPick={(k) => { setPicked(k); void start(); }}", "spend", "/keywords: never spends"],
  ["the Check buttons don't ask", KEYWORDS, "onClick={() => setConfirmRun(true)}", "onClick={() => void start()}", "spend", "asks first from both Check buttons"],
  ["a run doesn't send the approved price", KEYWORDS, "approvedTotal: est.chosen.estimate.total", "approvedTotal: undefined", "spend", "asks first from both Check buttons"],
  ["Check can be pressed before the new price", KEYWORDS, "disabled={!est || estimating ||", "disabled={!est ||", "spend", "while a price is being worked out"],
  ["a refused run is sent again", KEYWORDS, "const e = err as Error & { code?: string };", `const e = err as Error & { code?: string };\n      await trackFetch("/api/geo/ai-visibility/track/runs", { method: "POST", body: JSON.stringify(body) }).catch(() => null);`, "spend", "when the price changed"],
  ["an earlier run switches Claude on", KEYWORDS, "setPlatforms(queued.length ? queued : [...DEFAULT_PLATFORMS]);", "setPlatforms(last.platforms);", "spend", "asks first from both Check buttons"],
  ["every platform can be switched off", KEYWORDS, "prev.length > 1 ? prev.filter((x) => x !== p) : prev", "prev.filter((x) => x !== p)", "spend", "one keyword on one platform"],
  ["Continue doesn't ask", SHELL, `onClick={() => setConfirm("continue")}`, `onClick={() => void act("continue")}`, "spend", "asks before it stops"],
  ["Continue doesn't send the approved price", SHELL, "{ action, approvedRemaining: remaining }", "{ action }", "spend", "asks before it stops"],
  ["Stop doesn't ask", SHELL, `onClick={() => setConfirm("stop")}`, `onClick={() => void act("stop")}`, "spend", "asks before it stops"],
  ["a paused run continues when a page opens", SHELL, "  return (\n    <section aria-label=\"Run in progress\"", "  if (!busy && run.status === \"paused\" && !error) void act(\"continue\");\n  return (\n    <section aria-label=\"Run in progress\"", "spend", "only reads, at every address"],
  // Labs
  ["counting Labs keywords doesn't ask", SOURCES, "onClick={() => setCountAsk(true)}", `onClick={() => void act("labs_count", { approvedCost: countCost })}`, "spend", "asks first, and sends the price it showed"],
  ["counting Labs keywords doesn't send the price", SOURCES, `act("labs_count", { approvedCost: countCost })`, `act("labs_count")`, "spend", "asks first, and sends the price it showed"],
  // Mentions
  ["Analyze doesn't ask", VIEW, "    setAsk({ force });\n", "    runAnalysis(force);\n", "spend", "runs a report only after its question"],
  ["a site with no report gets one when Mentions opens", VIEW, `if (found === "none") loadDemo(seed, brandFromDomain(seed));\n      if`, `if (found === "none") void run({ domain: seed, brand: seed });\n      if`, "spend", "only reads, at every address"],
  ["a link with a search runs a report", VIEW, "    void openSaved(seed);\n  }, [propertiesLoading", "    void openSaved(seed);\n    if (initialQuery) void run({ domain: seed, brand: seed }, { force: true });\n  }, [propertiesLoading", "spend", "only reads, at every address"],
  ["a saved report runs again instead of opening", VIEW, "if (cached) {\n          if (id !== runId.current) return;\n          setBundle", "if (cached && !input) {\n          if (id !== runId.current) return;\n          setBundle", "spend", "already has for free"],
  ["choosing a report's date runs one", VIEW, "void openSaved(normalizeDomain(domain), e.target.value);", "void run({ domain, brand }, { force: true });", "spend", "opens other saved reports"],
  ["switching to the Feed or Timeline spends", VIEW, "    setLayout(next);\n", `    setLayout(next);\n    void runCompare(["rival.example"]);\n`, "spend", "has each page's views"],
  ["picking a mention runs a report", VIEW, "onPick: setPicked };", "onPick: (p: PickedRow) => { setPicked(p); runAnalysis(true); } };", "spend", "/mentions\\?tab=prompts: never spends"],
  ["Get every mention doesn't ask", "mentions/EveryMentionPanel.tsx", "onClick={() => setAsking(true)}", "onClick={() => void run()}", "spend", "gets every mention only after its question"],
  ["Get every mention doesn't send the price", "mentions/EveryMentionPanel.tsx", "approved: plan.total }", "}", "spend", "gets every mention only after its question"],
  ["Compare doesn't ask", VIEW, "onCompare={(list) => setAskCompare(list)}", "onCompare={(list) => void runCompare(list)}", "spend", "compares only after its question"],
  ["searching mentions spends", VIEW, `if (q) setTab("prompts");`, `if (q) void runCompare([q]);`, "spend", "searches, changes the platform"],
  // Removing
  ["removing keywords doesn't ask", "track/KeywordTable.tsx", "  const remove = async () => {", "  useEffect(() => void remove(), []); // eslint-disable-line\n  const remove = async () => {", "spend", "keywords asks first, from the table"],
  ["removing a competitor doesn't ask", SOURCES, "onClick={() => setRemoveAsk(true)}", `onClick={() => void act("delete_set")}`, "spend", "a competitor asks first"],
  ["the next site is asked about after a competitor goes", SOURCES, "      setRemoveAsk(false);\n    }", "    }", "spend", "a competitor asks first"],
  // Icons that contact a site
  ["an answer's words fetch icons", "track/KeywordAnswers.tsx", "<SiteText untrusted>{c.facts.x}</SiteText>", "<SiteText>{c.facts.x}</SiteText>", "safe", "nor in the drawers"],
  ["fan-out searches fetch icons", "track/KeywordAnswers.tsx", `<SiteText untrusted>{c.facts.f.join(" · ")}</SiteText>`, `<SiteText>{c.facts.f.join(" · ")}</SiteText>`, "safe", "nor in the drawers"],
  ["keywords fetch icons", "track/ResultsMatrix.tsx", "<SiteText untrusted>{r.keyword}</SiteText>", "<SiteText>{r.keyword}</SiteText>", "safe", "on any page or in any view"],
  ["a mention's answer fetches icons", "mentions/MentionDrawer.tsx", "<SiteText key={i} untrusted>", "<SiteText key={i}>", "safe", "nor in the drawers"],
  ["a mention's excerpt fetches icons", "PromptsTable.tsx", "<SiteText untrusted>{p.excerpt}</SiteText>", "<SiteText>{p.excerpt}</SiteText>", "safe", "on any page or in any view"],
  ["the details panel's facts fetch icons", "mentions/parts.tsx", "<SiteText untrusted>{String(value)}</SiteText>", "<SiteText>{String(value)}</SiteText>", "safe", "on any page or in any view"],
  // Counts, the batch and the map
  ["the board counts failed checks as checked", "track/board.ts", "!(next && k.checkedOn?.[p])", "!(next && k.checkedAt)", "board", "a failed check is still to go"],
  ["the board trusts a page past the end", "track/board.ts", "later?.page === after.page ? later.rows.slice(after.skip) : []", "later ? later.rows.slice(after.skip) : []", "board", "never shows a keyword as waiting"],
  ["the board ignores changed impressions", "track/board.ts", `(c.kind !== "changed" || impressionsChanged(row)) && `, "", "board", "exactly what a run would check"],
  ["waiting leaves out the Labs keywords", "track/board.ts", "waiting: Math.max(0, toGo + notFetched - batch)", "waiting: Math.max(0, toGo - batch)", "board", "Labs hasn't sent yet"],
  ["the map leaves out the pages it doesn't name", "track/pagesMap.ts", "if (rest.length) {", "if (false) {", "pages-map", "adds up to the same total"],
  ["the map opens small enough to fit", "track/pagesMap.ts", "placed(map, box, 1);\n", "fitAll(map, box);\n", "pages-map", "opens at full size"],
  ["the Timeline drops mentions with no date", "mentions/weeks.ts", "undated += 1;", "", "weeks", "counts every mention once"],
];

function copy(name, change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `aivis-${name}-`));
  for (const entry of fs.readdirSync(frontend)) if (entry !== "components" && !entry.startsWith(".")) fs.symlinkSync(path.join(frontend, entry), path.join(root, entry));
  fs.mkdirSync(path.join(root, "components"));
  for (const entry of fs.readdirSync(path.join(frontend, "components"))) if (entry !== "aivis") fs.symlinkSync(path.join(frontend, "components", entry), path.join(root, "components", entry));
  fs.cpSync(path.join(frontend, MINE), path.join(root, MINE), { recursive: true });
  if (change) {
    const [file, find, replace] = change;
    const at = path.join(root, MINE, file);
    const before = fs.readFileSync(at, "utf8");
    if (!before.includes(find)) return { root, missing: true };
    fs.writeFileSync(at, before.replaceAll(find, () => replace));
  }
  return { root };
}

/** Runs some of the tests on a copy. `pattern` is which, by name. */
const test = (root, file, pattern) =>
  new Promise((resolve) => {
    let out = "";
    const child = spawn(process.execPath, [...(pattern ? [`--test-name-pattern=${pattern}`] : []), path.join(here, "run.mjs"), file], { cwd: frontend, env: { ...guarded, AIVIS_ROOT: root } });
    const stop = setTimeout(() => child.kill(), 120_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      clearTimeout(stop);
      const count = (word) => Number(new RegExp(`^# ${word} (\\d+)$`, "m").exec(out)?.[1] ?? 0);
      resolve({ code, passed: count("pass"), failed: count("fail"), reason: /error: (?:\|-\n\s*)?(.*)/.exec(out.replace(/error: '?\d+ subtests? failed'?/g, ""))?.[1] ?? "" });
    });
  });

const only = process.argv.slice(2);
const chosen = MUTANTS.filter(([name]) => !only.length || only.some((o) => name.toLowerCase().includes(o.toLowerCase())));
if (!chosen.length) {
  console.error(`no mutant matches ${only.join(", ")}`);
  process.exit(1);
}
const problems = [];

// The control: the same tests, on a copy with nothing changed.
const control = copy("control");
for (const key of new Set(chosen.map((m) => `${m[4]}\n${m[5]}`))) {
  const [file, pattern] = key.split("\n");
  const run = await test(control.root, file, pattern);
  if (run.code !== 0 || !run.passed) problems.push(`the unchanged copy must pass "${pattern}" (${file}): ${run.passed} passed, ${run.failed} failed. ${run.reason}`);
}
fs.rmSync(control.root, { recursive: true, force: true });
console.log(problems.length ? "The unchanged copy failed." : "The unchanged copy passes.");

const queue = [...chosen];
const worker = async (n) => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, file, find, replace, testFile, pattern] = next;
    const { root, missing } = copy(String(n), [file, find, replace]);
    if (missing) problems.push(`"${name}": its code isn't in ${file} any more. Update the mutant.`);
    else {
      const run = await test(root, testFile, pattern);
      const caught = run.code !== 0 && run.failed > 0;
      console.log(`${caught ? "caught " : "MISSED "} ${name}${caught ? `: ${run.reason.slice(0, 110)}` : ` (exit ${run.code}, ${run.passed} passed, ${run.failed} failed)`}`);
      if (!caught) problems.push(`"${name}" wasn't noticed by "${pattern}" (${testFile})`);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
};
await Promise.all([0, 1, 2, 3].map(worker));

console.log(problems.length ? `\n${problems.join("\n")}` : `\nAll ${chosen.length} were caught.`);
process.exit(problems.length ? 1 : 0);
