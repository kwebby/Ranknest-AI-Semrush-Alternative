// Checks the tests themselves: takes out one protection at a time, in memory
// (lib/gsc/__tests__/swap.mjs), and runs the test that should notice, which must fail. The unchanged
// code runs first, and must pass. It changes no files and makes no copies. From frontend/:
//
//   node components/fanout/__tests__/mutants.mjs            all of them (several minutes)
//   node components/fanout/__tests__/mutants.mjs lookup     only those whose name contains "lookup"
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guardedEnv } from "../../../lib/gsc/__tests__/guarded-env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MINE = "components/fanout";
const guarded = guardedEnv();
/** In this run's own temporary folder. */
const swaps = path.join(guarded.TMPDIR, "fanout-page-mutant.json");

const FRESH = "GetFanout.tsx";
const FRESH_AT = "  const blocked = quote?.lines";
const KEYWORD = "KeywordPage.tsx";
const OPPS = "OpportunitiesPage.tsx";
const OPPS_AT = "  if (!state && !error)\n    return (";
const COMPARE = "grounding/ComparePage.tsx";
const COMPARE_AT = "  if (!propertyLoading && !property) {";
const REPORT = `void groundingFetch(API + "?property=sc-domain%3Aexample.com", { method: "POST", body: JSON.stringify({ action: "report", id: "c1", approved: true }) })`;
/** Buys the comparison's report, past the question that has to be open for writeReport. */
const BUY = `void buyReport({ property, id: comparison?.id ?? "c1", finish: false, tokens: 1, model: "x" })`;
/** The same for the AI analysis, past the question that has to be open for analyze. */
const ANALYZE = `void fanoutFetch("/api/geo/query-fan-out/opportunities", { method: "POST", body: JSON.stringify({ property: "sc-domain:example.com", action: "analyze", approvedCalls: 9 }) }).catch(() => null)`;
const KEPT = "KeptAnalyses.tsx";
const KEPT_REPORTS = "grounding/KeptReports.tsx";
const ASK_ALL = "onClick={() => update({ asking: { finish: null, property: shownProperty, calls: plan.calls, queries: plan.queries, skipped: plan.skipped, tokens: plan.tokens, maxOut: plan.maxOut, ai, card: state.card } })}";
const ASK_REST = "onFinish={() => update({ asking: { finish: a, property: shownProperty, calls: a.calls, queries: a.missing.queries, skipped: 0, tokens: a.tokens, maxOut: a.maxOut, ai } })}";
const LOOKUPS = "lookups.ts";
const PAID = "PaidLookups.tsx";
const REPORTS = "grounding/reports.ts";
const EXCERPT = "grounding/excerpt.ts";
/** Compare as it was: ordinary state, which takes any reply, whatever it's about. */
const PLAIN = [
  "  const { state, update, isCurrent } = useVisit(JSON.stringify([property, keyword]), START);",
  `  const [state, setState] = useState(START);
  const update = useCallback((change: Partial<Held> | ((now: Held) => Partial<Held>)) => setState((now) => ({ ...now, ...(typeof change === "function" ? change(now) : change) })), []);
  const isCurrent = () => true;`,
];
const PLAIN_KEYWORD = [
  "  const { state, update } = useVisit(JSON.stringify([property, q]), START);",
  `  const [state, setState] = useState(START);
  const update = useCallback((change: Partial<Held> | ((now: Held) => Partial<Held>)) => setState((now) => ({ ...now, ...(typeof change === "function" ? change(now) : change) })), []);`,
];
const PLAIN_LOADS = [["now.load !== load ? {} : { loading: false, data", "false ? {} : { loading: false, data"], ["now.load !== load ? {} : { loading: false, error", "false ? {} : { loading: false, error"]];
const ANY_JOB = [`now.job?.id === next.id && now.job.status === "reading" ? { job: next } : {}`, "{ job: next }"];
const LOOKUP = `void fanoutFetch("/api/geo/query-fan-out/answer", { method: "POST", body: JSON.stringify({ property: "sc-domain:example.com", keyword: q, engines: ["claude"], approvedHigh: 1 }) })`;

/** [what's taken away, its file, the code, what replaces it, the test file, the test that must fail, more changes to that file] */
const MUTANTS = [
  // Lookups
  ["opening a keyword runs a lookup", KEYWORD, "  const openFresh = () => {", `  useEffect(() => { if (q) ${LOOKUP}; }, [q]);\n  const openFresh = () => {`, "spend", "only reads, at every address"],
  ["a lookup starts from the address", KEYWORD, "  const openFresh = () => {", `  useEffect(() => { if (params.get("fresh")) ${LOOKUP}; }, [params, q]);\n  const openFresh = () => {`, "spend", "only reads, at every address"],
  ["opening a saved run's tab again looks it up", KEYWORD, "  const openFresh = () => {", `  useEffect(() => { if (runParam) ${LOOKUP}; }, [runParam, q]);\n  const openFresh = () => {`, "spend", "never buys again after a paid lookup"],
  ["reopening the Map or Board view runs a lookup", KEYWORD, "  const openFresh = () => {", `  useEffect(() => { if (layout !== "answers") ${LOOKUP}; }, []); // eslint-disable-line\n  const openFresh = () => {`, "spend", "opening it again only reads"],
  ["a lookup that isn't saved any more runs again", KEYWORD, "      update({ view: json });\n", `      update({ view: json });\n      if (json.runMissing) ${LOOKUP};\n`, "spend", "only reads, at every address"],
  ["changing keyword runs a lookup", KEYWORD, "  const openFresh = () => {", `  const first = useRef(q);\n  useEffect(() => { if (q !== first.current) ${LOOKUP}; }, [q]);\n  const openFresh = () => {`, "spend", "its address changes"],
  ["switching views runs a lookup", KEYWORD, "onView={setLayout}", `onView={(v) => { setLayout(v); ${LOOKUP}; }}`, "spend", "has each page's views"],
  ["picking something runs a lookup", KEYWORD, "checking: coverage.loading, picked, onPick: setChosen };", `checking: coverage.loading, picked, onPick: (p: RunPick) => { setChosen(p); ${LOOKUP}; } };`, "spend", "in any map, board, list or table"],
  ["a lookup runs as soon as its panel opens", FRESH, FRESH_AT, `  useEffect(() => { if (quote) void run(); else void ask(); }, [quote]); // eslint-disable-line\n${FRESH_AT}`, "spend", "only reads, at every address"],
  ["a lookup doesn't ask", FRESH, "      setQuote(json.quote);\n    } catch", `      setQuote(json.quote);\n      void fanoutFetch("/api/geo/query-fan-out/answer", { method: "POST", body: JSON.stringify({ property, keyword, engines, approvedHigh: json.quote.high }) });\n    } catch`, "spend", "asks first, and sends only what the card said"],
  ["opening the lookup panel asks for its price", FRESH, FRESH_AT, `  useEffect(() => { void ask(); }, []); // eslint-disable-line\n${FRESH_AT}`, "spend", "asks first, and sends only what the card said"],
  ["a lookup doesn't send the approved price", FRESH, "approvedHigh: quote.high", "approvedHigh: 99", "spend", "asks first, and sends only what the card said"],
  ["a lookup doesn't say the AI call was approved", FRESH, "approvedAi: quote.aiCalls > 0", "approvedAi: true || false, extra: 1", "spend", "asks first, and sends only what the card said"],
  ["a lookup uses another market than the card's", FRESH, "locationName: cardMarket?.locationName", `locationName: "Canada"`, "spend", "asks first, and sends only what the card said"],
  ["a new price is accepted by itself", FRESH, `        setCard(e.detail.card);\n`, `        setCard(e.detail.card);\n        void fanoutFetch("/api/geo/query-fan-out/answer", { method: "POST", body: JSON.stringify({ property, keyword, engines, approvedHigh: 1 }) }).catch(() => null);\n`, "spend", "shows a new price instead"],
  ["a lookup runs without its keys", FRESH, "(blocked ? setQuote(null) : void run())", "void run()", "spend", "can't run without its keys"],
  ["a lookup can be priced twice at once", FRESH, "if (pricing || running || !keyword.trim()", "if (!keyword.trim()", "spend", "priced or bought twice"],
  ["a lookup can be bought twice at once", FRESH, "          busy={running}\n", "", "spend", "priced or bought twice"],
  ["dearer engines are on by themselves", FRESH, "[...DEFAULT_FANOUT_ENGINES]", "[...ENGINES]", "spend", "starts with ChatGPT and Google"],
  ["paid answers are lost when their panel closes", FRESH, "      open.current = false;\n", "      open.current = false;\n      forgetLookups();\n", "lookups", "stay after the panel closes", [["import { buyLookup, isRunning, useLookups }", "import { buyLookup, forgetLookups, isRunning, useLookups }"]]],
  ["this window keeps no copy of unsaved answers", LOOKUPS, "    if (unsaved.length) {\n      const answers", "    if (unsaved.length > 99) {\n      const answers", "lookups", "when they can't be checked for"],
  ["unsaved answers are never asked for", PAID, "    void refreshWaiting(property, site);\n  }, [property, site]);", "  }, [property, site]);", "lookups", "are still there after a reload"],
  ["a price's yes works twice", FRESH, "if (!quote || answered.current === quote) return;", "if (!quote) return;", "spend", "buys the engines on its card"],
  ["a lookup buys other engines than its card's", FRESH, "engines: quote.lines.map((l) => l.engine),", "engines,", "spend", "buys the engines on its card"],
  ["a lookup doesn't send its card's token", FRESH, "languageCode: cardMarket?.languageCode, card }", "languageCode: cardMarket?.languageCode }", "spend", "asks first, and sends only what the card said"],
  ["a lookup doesn't send the AI model it showed", FRESH, "{ approvedModel: quote.ai.label }", "{}", "spend", "asks first, and sends only what the card said"],
  ["a lookup can be bought without a property", LOOKUPS, "  if (!order.property) throw", "  if (!order) throw", "lookups", "buys nothing without a property"],
  ["a joined lookup doesn't say it was free", LOOKUPS, "if (json.joined) change(", "if (!json) change(", "lookups", "opens the other one's result"],
  // AI analysis of what to write
  ["opening Opportunities runs the analysis", OPPS, OPPS_AT, `  useEffect(() => { if (state?.plan.calls) ${ANALYZE}; }, [!!state]); // eslint-disable-line\n${OPPS_AT}`, "spend", "only reads, at every address"],
  ["opening Opportunities searches the Knowledge Base", OPPS, OPPS_AT, `  useEffect(() => { if (state && !state.coverage) void search(); }, [!!state]); // eslint-disable-line\n${OPPS_AT}`, "spend", "only reads, at every address"],
  ["the analysis doesn't ask", OPPS, ASK_ALL, `onClick={() => ${ANALYZE}}`, "spend", "asks before its AI calls"],
  ["the analysis doesn't send the approved calls", OPPS, "approvedCalls: calls,", "approvedCalls: 99,", "spend", "asks before its AI calls"],
  ["a refused analysis goes again", OPPS, "      update(finish ? { keptError", `      if (e.code === "price_changed") ${ANALYZE};\n      update(finish ? { keptError`, "spend", "doesn't go again by itself"],
  ["the Knowledge Base search starts the analysis", OPPS, "      if (isCurrent()) await load();\n    } catch", `      if (isCurrent()) await load();\n      ${ANALYZE};\n    } catch`, "spend", "searches the Knowledge Base only when asked"],
  ["the analysis runs without an AI model", OPPS, "disabled={!coverage || !plan.calls || !ai.ready || !!analyzing || !!changing || searching}", "disabled={!coverage || !plan.calls}", "spend", "can't be analyzed without an AI model"],
  ["switching to the Board runs the analysis", OPPS, "onView={setLayout}", `onView={(v) => { setLayout(v); ${ANALYZE}; }}`, "spend", "has each page's views"],
  ["one property's price pays for another's analysis", OPPS, "useVisit(property, START)", `useVisit("any", START)`, "kept", "can never pay for another's"],
  ["a stopped analysis is finished without asking", OPPS, ASK_REST, `onFinish={() => void fanoutFetch(API, { method: "POST", body: JSON.stringify({ property: shownProperty, action: "finish", id: a.id, approvedCalls: a.calls }) })}`, "kept", "only after its price question"],
  ["finishing pays for the whole analysis", OPPS, `{ ...order, action: "finish", id: finish.id }`, `{ ...order, action: "analyze" }`, "kept", "only after its price question"],
  ["finishing doesn't send the size it showed", OPPS, "approvedTokens: tokens, ", "", "kept", "only after its price question"],
  ["an analysis's yes works twice", OPPS, "answered.current === asking || ", "", "kept", "only after its price question"],
  ["an analysis is saved twice at once", OPPS, "    if (!state?.property || sending.current === update || !isCurrent()) return;", "    if (!state?.property) return;", "kept", "saved without the rest"],
  ["a stopped analysis is discarded without asking", OPPS, "onDiscard={() => update({ discarding: a.id })}", `onDiscard={() => void settle(a.id, "discard")}`, "kept", "only discarded after saying"],
  ["a stopped analysis is hidden on an empty page", OPPS, "        {kept}\n        {said}\n        {content}", "        {said}\n        {content}", "kept", "shows whatever else"],
  ["what's missing isn't said", KEPT, "{missing && ` Missing: ${missing}.`}", "", "kept", "shows whatever else"],
  ["a call that may be charged twice isn't mentioned in the price", OPPS, "{finish.cutOff > 0 && (", "{finish.cutOff > 99 && (", "kept", "may already have been charged"],
  ["an incomplete analysis looks complete", OPPS, "{analysis.missing && <span", "{false && <span", "kept", "once it's saved"],
  // Comparisons and their report
  ["opening a comparison reads the pages", COMPARE, COMPARE_AT, `  useEffect(() => { if (data && chosen.size) void startReading(); }, [data]); // eslint-disable-line\n${COMPARE_AT}`, "spend", "only reads, at every address"],
  ["opening a comparison writes its report", COMPARE, COMPARE_AT, `  useEffect(() => { if (comparison && !comparison.report) ${BUY}; }, [comparison]); // eslint-disable-line\n${COMPARE_AT}`, "spend", "only reads, at every address"],
  ["opening a comparison's tab again writes its report", COMPARE, "    } catch (err) {\n      update((now) => (now.load !== load", `      if (j.last?.earlier) ${REPORT};\n    } catch (err) {\n      update((now) => (now.load !== load`, "spend", "a comparison's tab is opened again"],
  ["a report is approved by the address", COMPARE, COMPARE_AT, `  useEffect(() => { if (params.get("approved")) ${REPORT}; }, [params]);\n${COMPARE_AT}`, "spend", "only reads, at every address"],
  ["the report doesn't ask", COMPARE, "onAsk={() => askFor(comparison.id, false)}", `onAsk={() => ${BUY}}`, "spend", "asks before its report"],
  ["the Answer depth view writes a report", COMPARE, "onView={setLayout}", `onView={(v) => { setLayout(v); ${BUY}; }}`, "spend", "has each page's views"],
  ["picking a compared page writes a report", COMPARE, "onPick={(url) => update({ pickedUrl: url })} />\n            <ReportPanel", `onPick={(url) => { update({ pickedUrl: url }); ${BUY}; }} />\n            <ReportPanel`, "spend", "in any map, board, list or table"],
  ["a finished reading writes its report", COMPARE, "    if (finished) void loadPlan();", `    if (finished) { void loadPlan(); ${REPORT}; }`, "spend", "when it had already finished"],
  ["Stop doesn't stop the reading", COMPARE, "onClick={() => void stopReading()}", "onClick={() => update({ job: null })}", "spend", "can be stopped part-way"],
  ["a reading that had finished shows nothing", COMPARE, "    if (finished) void loadPlan();", "    if (false) void loadPlan();", "spend", "when it had already finished"],
  ["the report can be written without an AI model", COMPARE, "{ask && !ask.ready ? (", "{false ? (", "spend", "no report button without an AI model"],
  // History, Queries and Grounding
  ["opening History runs a lookup", "HistoryPage.tsx", "  const filtered = !!(search || engine);", `  if (data.rows.length && !chosen) ${LOOKUP.replace("keyword: q", "keyword: 1")};\n  const filtered = !!(search || engine);`, "spend", "only reads, at every address"],
  ["History opens a keyword, not its saved run", "HistoryPage.tsx", `r.kind === "lookup" ? r.id : null`, "null", "spend", "from History, only reads the saved run"],
  ["picking in the timeline runs a lookup", "HistoryPage.tsx", "onPick={setChosen} />}\n", `onPick={(id) => { setChosen(id); ${LOOKUP.replace("keyword: q", "keyword: id")}; }} />}\n`, "spend", "in any map, board, list or table"],
  ["checking a row tracks it", "QueriesPage.tsx", "    else next.set(r.key, r);\n    setChecked(next);", `    else next.set(r.key, r);\n    setChecked(next);\n    tools.track([r.query], "table");`, "spend", "track only what was picked"],
  ["picking a search tracks it", "QueriesPage.tsx", "    setChosen(next);\n    if (note", `    setChosen(next);\n    void track([next.key], "details");\n    if (note`, "spend", "in any map, board, list or table"],
  ["picking a search sends it to AI chat", "QueriesPage.tsx", "    setChosen(next);\n    if (note", "    setChosen(next);\n    send(next.key);\n    if (note", "spend", "in any map, board, list or table"],
  ["opening a grounding row's details writes a fix", "GroundingPage.tsx", "                setOpen(row.id);\n", `                setOpen(row.id);\n                write(row, "details");\n`, "spend", "without writing its fix"],
  // Text from elsewhere
  ["text fetches icons", "ui.tsx", "<SiteText untrusted>{children}</SiteText>", "<SiteText>{children}</SiteText>", "safe", "never fetches an icon, on any page"],
  ["an address an AI chose fetches its icon in the list", OPPS, "<SiteIcon site={o.url} size={14} untrusted />", "<SiteIcon site={o.url} size={14} />", "safe", "only shows an icon the app already has"],
  ["an address an AI chose fetches its icon on the board", "OpportunityViews.tsx", "<SiteIcon site={o.url} size={14} untrusted />", "<SiteIcon site={o.url} size={14} />", "safe", "only shows an icon the app already has"],
  ["an address an AI chose fetches its icon in the details", OPPS, `<SiteIcon site={url} size={14} untrusted className="mt-px" />`, `<SiteIcon site={url} size={14} className="mt-px" />`, "safe", "only shows an icon the app already has"],
  ["a passage is shown as HTML", COMPARE, `<p className="leading-[18px] text-ink [overflow-wrap:anywhere]">{p.facts!.passage!.text}</p>`, `<p dangerouslySetInnerHTML={{ __html: p.facts!.passage!.text }} />`, "safe", "plain text in the comparison"],
  ["a cited address can run code", "ui.tsx", "  const href = hrefOf(url, domain);\n", "  const href = url ?? null;\n", "safe", "can't make a link that runs code"],
  // The same words everywhere
  ["coverage has its own words", "ui.tsx", "{COVERAGE_LABEL[level]}", `{level === "weak" ? "Partly" : COVERAGE_LABEL[level]}`, "words", "in the same words, everywhere"],
  ["unknown coverage reads as not covered", "ui.tsx", "          Not checked\n", "          Not covered\n", "words", "never Not covered, when it isn't known"],
  ["unknown coverage counts as not covered", "maps.ts", `count("none"), unchecked`, `count("none") + list.filter((s) => !s.coverage).length, unchecked`, "maps", "never takes unknown for not covered"],
  ["a search that isn't covered joins its closest page", "maps.ts", `c.level === "none" || !c.url`, "!c.url", "maps", "only if it's covered or weak"],
  ["a predicted list has your brand in it", "keywordData.ts", "(a.predicted || (!a.text", "((!a.text", "words", "follows the app's rule"],
  ["a search two engines ran counts twice", "maps.ts", "else if (!known.engines.includes(a.engine)) known.engines.push(a.engine);", `else searches.set(key + a.engine, { ...known, engines: [a.engine] });`, "maps", "has each different search once"],
  ["an empty matrix cell always says None", "grounding/views.ts", "row.whole = all && grouped && !(more.before && i === 0) && !(more.after && i === out.length - 1);", "row.whole = true;", "views", "says None only when"],
  // Maps
  ["a map opens small enough to fit", "maps.ts", "Math.max(OPEN_AT, fitting(map, box))", "fitting(map, box)", "maps", "opens with text of at least 11 px"],
  ["a map opens at 80%", "maps.ts", "export const OPEN_AT = 0.92;", "export const OPEN_AT = 0.8;", "maps", "opens with text of at least 11 px"],
  ["Fit doesn't show all of a tall map", "maps.ts", "least: 0.05", "least: 0.3", "maps", "fits all of it when Fit is pressed"],
  ["dragging a map selects its text", "MapStage.tsx", "select-none ", "", "maps", "dragged without selecting text"],
  ["the arrow keys don't reach a map's cards", "MapStage.tsx", ` onKeyDown={moveBetweenMarks}>`, ">", "keyboard", "every card and list item"],
  ["some of a map's cards can't be focused", "MapStage.tsx", "tabIndex={c.on || (!anyOn && i === 0) ? 0 : -1}", "tabIndex={-1}", "keyboard", "every card and list item"],
  ["the arrow keys don't reach the small map's items", "LinkedLists.tsx", "              onKeyDown={moveBetweenMarks}\n", "", "keyboard", "every card and list item"],
  ["the arrow keys don't reach a board's cards", "grounding/GroundingViews.tsx", ` onKeyDown={moveBetweenMarks} className="flex min-h-0`, ` className="flex min-h-0`, "keyboard", "every card and list item"],
  ["a map can't be moved with the arrow keys", "MapStage.tsx", "if (step) shift(step[0], step[1]);", "if (step) shift(0, 0);", "keyboard", "moves and zooms with the keyboard"],
  ["Fit does nothing", "MapStage.tsx", "            setFitted(true);\n", "", "keyboard", "moves and zooms with the keyboard"],
  ["opening a grounding row from the table writes its fix", "GroundingPage.tsx", "                            setOpen(r.id);\n", `                            setOpen(r.id);\n                            write(r, "table");\n`, "spend", "without writing its fix"],
  ["the map leaves out keywords it has no room for", "maps.ts", "      cards.push(OTHER);\n", "", "maps", "joins every search to a card"],
  ["an idea's other queries are left out", "maps.ts", "if (rest) out.more.push(", "if (false) out.more.push(", "maps", "accounts for every query"],
  // Late replies about another keyword or property
  ["an older plan replaces a newer one", COMPARE, ...PLAIN, "compare", "can't replace the newer keyword's plan", PLAIN_LOADS],
  ["an earlier visit comes back (A, B, then A)", COMPARE, ...PLAIN, "compare", "can't bring back an earlier visit", PLAIN_LOADS],
  ["another property's plan replaces this one's", COMPARE, ...PLAIN, "compare", "can't replace the newer property's", PLAIN_LOADS],
  ["another keyword's error shows", COMPARE, ...PLAIN, "compare", "can't show its error", PLAIN_LOADS],
  ["the old comparison stays until the new one is there", COMPARE, ...PLAIN, "compare", "clears the old plan, choices"],
  ["a reading that started late shows under another keyword", COMPARE, ...PLAIN, "compare", "that started late"],
  ["a reading that finished late loads another keyword", COMPARE, ...PLAIN, "compare", "that finished late"],
  ["a late Stop changes a newer reading", COMPARE, ...ANY_JOB, "compare", "can't change a newer reading of the same keyword"],
  ["a late Stop takes a later visit's reading away", "useVisit.ts", "        if (was && was.number > visit.number) return was;\n", "", "compare", "by a late Stop"],
  ["state from the visit before stays for a render", "useVisit.ts", "kept?.number === visit.number ? kept.state : start", "kept?.state ?? start", "visit", "in the same render"],
  ["a visit starts from the one before", "useVisit.ts", "was?.number === visit.number ? was.state : start", "was?.state ?? start", "visit", "before the new one has any"],
  ["an earlier visit still counts as the current one", "useVisit.ts", "current.current === visit.number", "current.current > 0", "visit", "can't be changed by an earlier visit"],
  ["a late change takes a newer visit's state away", "useVisit.ts", "        if (was && was.number > visit.number) return was;\n", "", "compare", "can't replace the newer keyword's plan"],
  ["a link to another keyword leaves the old one on the page", COMPARE, "const keyword = wanted && wanted.over === inAddress ? wanted.keyword : inAddress;", "const [keyword] = useState(inAddress);", "compare", "follows the address"],
  ["a picked keyword comes back over another address", COMPARE, "  useEffect(() => setWanted(null), [inAddress]);\n", "", "compare", "follows the address"],
  ["another property's keywords are offered", COMPARE, "offered?.property === property ? offered.keywords : null", "offered?.keywords ?? null", "compare", "clears the keywords the other property offered"],
  ["a report can be bought twice while it's being written", REPORTS, "  if (was.writing) return;\n", "", "compare", "pays once, however often"],
  ["coming back doesn't know a report is being written", COMPARE, "writing={report.writing}", "writing={report.writing && asking?.id === comparison.id}", "compare", "can't be bought again after coming back"],
  ["a report that's being written shows under another keyword", REPORTS, "=> JSON.stringify([property, id]);", "=> `${property && id && 1}`;", "compare", "can't be bought again after coming back"],
  ["an older plan takes a finished report away", REPORTS, "written.updatedAt >= read.updatedAt ? written : read", "false ? written : read", "compare", "before a slow plan"],
  ["the price question stays open for another comparison", COMPARE, "{comparison && asking?.id === comparison.id && (", "{comparison && asking && (", "compare", "closes when there's another comparison"],
  ["yes pays for a comparison its question wasn't about", COMPARE, "{comparison && asking?.id === comparison.id && (", "{comparison && asking && (", "compare", "only ever pays for what it was about", [["asking.id !== comparison.id || ", ""], ["const { property: site, id, finish,", "const id = comparison.id;\n    const { property: site, finish,"]]],
  ["a report's yes works twice", COMPARE, "answered.current === asking || ", "", "kept", "asks before writing only that"],
  ["finishing a report doesn't ask", COMPARE, "onFinish={() => askFor(comparison.id, true)}", `onFinish={() => void buyReport({ property, id: comparison.id, finish: true, tokens: 1, model: "x" })}`, "kept", "asks before writing only that"],
  ["finishing a report pays for all of it", REPORTS, `finish ? "finish" : "report"`, `"report"`, "kept", "asks before writing only that"],
  ["a report's question shows one price and sends another", COMPARE, "tokens: rest ? finish!.tokens : data.ask.tokens", "tokens: data.ask.tokens", "kept", "asks before writing only that"],
  ["a kept report is discarded without asking", COMPARE, "onDiscard={() => updateKept({ discarding: r.id })}", `onDiscard={() => void settle(r.id, "discard")}`, "kept", "only discarded after a question"],
  ["a kept report is saved twice at once", COMPARE, "    if (settling.current === updateKept) return;\n", "", "kept", "saved again for free"],
  ["a kept report shows for another property", COMPARE, "useVisit(property, NONE_KEPT)", `useVisit("any", NONE_KEPT)`, "kept", "only for its own property", [["    updateKept({ check });\n", "    if (checks.current > 1) return;\n    updateKept({ check });\n"]]],
  ["a check that failed looks like no kept reports", COMPARE, "{ unchecked: true }));", "{ unchecked: false }));", "kept", "never shown as none"],
  ["an older check of kept reports replaces a newer one", COMPARE, "now.check !== check ? {} : { reports: j.kept, unchecked: false }", "{ reports: j.kept, unchecked: false }", "kept", "replaced by an older check"],
  ["what was just kept isn't looked for", COMPARE, "    void loadKept();\n    if (isCurrent()) void loadPlan(true);", "    if (isCurrent()) void loadPlan(true);", "kept", "found straight after it's bought"],
  ["a cut-off report looks complete", COMPARE, "{missing.length > 0 && (", "{missing.length > 99 && (", "kept", "says what's missing, and asks"],
  ["a cut-off report's export looks complete", KEPT_REPORTS, "return report && missing.length ?", "return report && !missing ?", "kept", "says so in its export"],
  // Paid answers that couldn't be saved
  ["a lookup can be bought twice, whatever its button says", LOOKUPS, "  if (isRunning(store, order)) return null;\n", "", "lookups", "buys one lookup, however often"],
  ["opening the panel again doesn't know its lookup is running", FRESH, "const running = isRunning(lookups, { property, key: lookupKey });", "const running = !lookups;", "lookups", "can't buy it twice"],
  ["a finished lookup opens its page, wherever the person is", FRESH, "      if (!open.current) return;\n      setQuote(null);", "      setQuote(null);", "lookups", "never opens a page by itself"],
  ["a lookup that fails after its panel closed says nothing", LOOKUPS, `else change(id, { state: "failed", error: e.message });`, "else remove(id);", "lookups", "says how it ended when it failed"],
  ["a lost connection doesn't say it may have been paid for", LOOKUPS, `if (e.code === "network") e.message`, "if (!e) e.message", "lookups", "says how it ended when it failed"],
  ["answers are saved under another property", LOOKUPS, `property: w.property, action: "save"`, `property: "sc-domain:other.example", action: "save"`, "lookups", "only ever saved under the property"],
  ["another property shows them as its own", PAID, "all.waiting.filter((w) => w.property === property && !(", "all.waiting.filter((w) => !(", "lookups", "stay after the panel closes"],
  ["a save that failed looks like it worked", LOOKUPS, "    if (json.left.length) {", "    if (json.left.length > 99) {", "lookups", "stay when they still can't be saved"],
  ["this window's copy goes when the server doesn't have it", LOOKUPS, "(!w.onServer && !ids.has(w.runId))", "!w", "lookups", "when they can't be checked for"],
  ["a check that failed looks like nothing is waiting", LOOKUPS, "set({ unchecked: [...new Set([...store.unchecked, property])] });", "set({ unchecked: [] });", "lookups", "when they can't be checked for"],
  ["an older check replaces a newer one", LOOKUPS, "    if (checks.get(property) !== check) return;\n", "", "lookups", "when an older check comes back"],
  ["a reply that can't be read is hidden", PAID, "      {w.unreadable.map((r) => (\n", "      {[].map((r: { engine: FanoutEngine; reply: string }) => (\n", "lookups", "whose reply couldn't be read"],
  ["a lost answer to a save or discard says nothing happened", LOOKUPS, `  if (code === "network") return \`\${message} It may`, `  if (code === "-") return \`\${message} It may`, "lookups", "says it may have worked"],
  ["a lost answer isn't checked", LOOKUPS, "    if (!gone) void refreshWaiting(w.property, w.site);\n", "", "lookups", "says it may have worked"],
  ["an engine that can't be asked for yet looks like it can", PAID, "w.cutOff.length === w.engines.length ?", "w.cutOff.length > 99 ?", "lookups", "says to discard it before asking again"],
  ["an engine that may have been charged isn't named", PAID, "{w.cutOff.length > 0 &&\n", "{w.cutOff.length > 99 &&\n", "lookups", "says what may have been charged"],
  ["two presses save twice", LOOKUPS, `if (!w || w.busy || w.state !== "waiting" || !w.property) return;`, `if (!w || w.state !== "waiting" || !w.property) return;`, "lookups", "stay when they still can't be saved"],
  ["saving one lookup's answers takes another's away", LOOKUPS, "      set({ waiting: store.waiting.filter((x) => x.runId !== runId) });\n      set({ lookups:", "      json.held = [];\n      set({ lookups:", "lookups", "kept apart from another lookup's"],
  ["the price card doesn't say what's already paid for", FRESH, "{waiting && <span", "{false && <span", "lookups", "kept apart from another lookup's"],
  ["answers are discarded without asking", PAID, "onDiscard={() => setAsked(w.runId)}", "onDiscard={() => void discardWaiting(w.runId)}", "lookups", "only discarded after saying"],
  ["copying takes the answers away", PAID, "text={() => waitingText(w)}", "text={() => (void discardWaiting(w.runId), waitingText(w))}", "lookups", "can be copied"],
  ["an AI's text can end its code block", LOOKUPS, "Math.max(3, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length + 1))", "3", "lookups", "can't end the code block"],
  ["reloading doesn't ask first", LOOKUPS, `if (wanted) window.addEventListener("beforeunload", warn);`, "if (!wanted) return;", "lookups", "asks first only while something would be lost"],
  ["reloading asks when nothing would be lost", LOOKUPS, " && (!w.onServer || !w.onDisk);", ";", "lookups", "asks first only while something would be lost"],
  ["the old keyword's panel stays while the new one opens", KEYWORD, ...PLAIN_KEYWORD, "lookups", "only ever about the keyword and property"],
  ["the old keyword's panel stays when the new one can't be opened", KEYWORD, ...PLAIN_KEYWORD, "lookups", "can't be used for the old keyword"],
  ["the keyword box is made again, and loses the focus", KEYWORD, "        {null}\n", "", "lookups", "keeps the keyword box"],
  ["the price card stays open for another property", KEYWORD, "const { state, update } = useVisit(JSON.stringify([property, q]), START);", "const { state, update } = useVisit(q, START);", "lookups", "only ever about the keyword and property", [["key={JSON.stringify([property, view.key])}", "key={view.key}"]]],
  // Each request's property
  ["Queries keeps the old property's rows", "QueriesPage.tsx", "useVisit(property, START)", `useVisit("any", START)`, "property", "only ever for the property they came from"],
  ["Queries adds them to whichever property is picked", "QueriesPage.tsx", "property: data.property, action:", "property, action:", "property", "only ever for the property they came from", [["useVisit(property, START)", `useVisit("any", START)`]]],
  ["a late add stops another property's list from loading", "QueriesPage.tsx", "      if (isCurrent()) void load();", "      void load();", "property", "stop its own list from loading", [["update((now) => (now.load !== id ? {} : { data: json, error: null, refreshing: false }));", "if (loads.current === id) update({ data: json, error: null, refreshing: false });"]]],
  ["the one-time copy starts without a property", "ui.tsx", "    if (!property) return;\n    let live = true;", "    let live = true;", "property", "isn't started without one"],
  ["the one-time copy doesn't name its property", "ui.tsx", `JSON.stringify({ property, action: "backfill" })`, `JSON.stringify({ action: "backfill" })`, "property", "names its property on every page"],
  ["a keyword's searches are added without naming a property", "SearchTools.ts", "JSON.stringify({ property, action:", "JSON.stringify({ action:", "property", "from a keyword's page"],
  ["History keeps the old property's rows", "HistoryPage.tsx", "useVisit(property, START)", `useVisit("any", START)`, "property", "go at once from every page"],
  ["Grounding keeps the old property's rows", "GroundingPage.tsx", "useVisit(property, START)", `useVisit("any", START)`, "property", "go at once from every page"],
  // "From the answer"
  ["the excerpt ends inside a link", EXCERPT, "const cutHere = cut && (", "const cutHere = !cut && (", "excerpt", "never ends inside a link"],
  ["the excerpt ends inside a word", EXCERPT, "if (cutEnd && !endsAtLink) plain =", "if (!cutEnd && !endsAtLink) plain =", "excerpt", "never ends inside an emoji"],
  ["the excerpt ends inside a character", EXCERPT, `  return characters(s).slice(0, -1).join("");\n}\n\nexport`, "  return s;\n}\n\nexport", "excerpt", "never ends inside an emoji"],
  ["the excerpt keeps half an emoji", EXCERPT, `.replace(HALF, "")`, "", "excerpt", "never ends inside an emoji"],
  ["the excerpt starts inside a word or a character", EXCERPT, "if (cutStart) body =", "if (!body) body =", "excerpt", "doesn't start inside"],
  ["code in the excerpt is read as Markdown", EXCERPT, "if (s[i] === \"`\") {", "if (!s) {", "excerpt", "keeps code as it's written"],
  ["the details show the excerpt as it was saved", "grounding/GroundingDrawer.tsx", "<SearchText>{excerpt}</SearchText>", "<SearchText>{runText(detail.excerpt)}</SearchText>", "safe", "plain text in the grounding details"],
  // Full screen, which AI ran each search, and the Knowledge Base on Opportunities
  ["Escape doesn't shut full screen", "FullView.tsx", 'if (e.key === "Escape" && !e.nativeEvent?.isComposing) {', 'if (e.key === "Esc") {', "fullscreen", "opens each map"],
  ["full screen doesn't give the focus back", "FullView.tsx", "      if (back?.isConnected) back.focus();\n", "", "fullscreen", "opens each map"],
  ["full screen keeps the focus outside it", "FullView.tsx", "    close.current?.focus();\n", "", "fullscreen", "opens each map"],
  ["full screen opens too small to read", "MapStage.tsx", "inFull ? openFull(map, box) : openAt(map, box)", "inFull ? fitAll(map, box) : openAt(map, box)", "fullscreen", "opens readable, as wide as the window"],
  ["full screen doesn't open as wide as the window", "maps.ts", "Math.max(OPEN_AT, (box.width - EDGE * 2) / map.width)", "OPEN_AT", "maps", "full screen opens to be read"],
  ["full screen opens in the middle of a tall map", "maps.ts", "  return { zoom, x: EDGE, y: TOP_ROOM };\n", "  return { zoom, x: EDGE, y: (box.height - map.height * zoom) / 2 };\n", "maps", "full screen opens to be read"],
  ["a list map has no full screen", "LinkedLists.tsx", '<FullScreenButton what="these lists" buttonRef={fullButton} onOpen={() => setFull(true)} />', "", "fullscreen", "opens each map"],
  ["a search card doesn't say which AI ran it", "QueryViews.tsx", "(r.engines.length ? `, searched by ${enginesText(r.engines)}` : \"\")", '""', "fullscreen", "is in every search card's name"],
  ["the Opportunities table doesn't say which AI", "OpportunitiesPage.tsx", "                          {enginesOf(r.query).map((e) => (\n", "                          {[].map((e: FanoutEngine) => (\n", "fullscreen", "is a column of the Opportunities coverage table"],
  ["an engine's price isn't offered", "GetFanout.tsx", "{priceOf(e)}</span>", "</span>", "fullscreen", "offers every AI with its price"],
  ["the Knowledge Base used isn't named", "OpportunitiesPage.tsx", "{state.kb.insteadOf && state.kb.property && (", "{false && (", "kbstate", "says which one it searched"],
  ["building the Knowledge Base opens the list of them", "OpportunitiesPage.tsx", "href={`/kb?kb=${encodeURIComponent(shownProperty)}`}", 'href="/kb"', "kbstate", "with none"],
  ["coming back doesn't look again", "OpportunitiesPage.tsx", '    window.addEventListener("focus", again);\n', "", "kbstate", "with none"],
];

/** Runs some of the tests. `pattern` is which, by name. */
const test = (file, pattern, env) =>
  new Promise((resolve) => {
    let out = "";
    const child = spawn(process.execPath, [`--test-name-pattern=${pattern}`, path.join(here, "run.mjs"), file], { env: { ...guarded, ...env } });
    const stop = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      clearTimeout(stop);
      const count = (word) => Number(new RegExp(`^# ${word} (\\d+)$`, "m").exec(out)?.[1] ?? 0);
      const reason = /error: (?:\|-\n\s*)?([^]{0,300})/.exec(out.replace(/error: '?\d+ subtests? failed'?/g, ""))?.[1] ?? out.slice(-300);
      resolve({ code, passed: count("pass"), failed: count("fail"), reason: reason.replace(/\s+/g, " ").trim() });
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

for (const [name, file, find, replace, testFile, pattern, also = []] of chosen) {
  fs.writeFileSync(swaps, JSON.stringify([[find, replace], ...also].map(([f, r]) => ({ file: `${MINE}/${file}`, find: f, replace: r }))));
  const run = await test(testFile, pattern, { SWAPS: swaps });
  // A change that isn't there, or doesn't load, isn't a caught one: the test itself has to have run and failed.
  const ran = !/this has to be in|ParseError|SyntaxError|Cannot find module|is not defined/.test(run.reason);
  const caught = run.code !== 0 && run.failed > 0 && ran;
  console.log(`${caught ? "caught " : ran ? "MISSED " : "BROKEN "} ${name}: ${run.reason.slice(0, 150)}`);
  if (!caught) problems.push(`"${name}" wasn't noticed by "${pattern}" (${testFile}): exit ${run.code}, ${run.passed} passed, ${run.failed} failed`);
}
console.log(problems.length ? `\n${problems.join("\n")}` : `\nAll ${chosen.length} were caught.`);
process.exit(problems.length ? 1 : 0);
