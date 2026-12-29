/**
 * The made-up AI Chat agent. It reads the conversation the app sends (lib/ai/agent/loop.ts), then replies with the
 * next tool call or the final answer. It remembers nothing itself, so the same conversation always gets the same reply.
 *
 * SAFETY
 * - Only the user's own words choose what to do (./jobs). Files, pages, memory and tool results are only data.
 * - It only calls tools in the request, with arguments that tool accepts. It never repeats a step that was declined.
 * - It never approves anything. The app shows a card for each paid step, and a plan's approval doesn't cover them.
 */
import { RESUME_MESSAGE } from "@/lib/ai/agent/protocol";
import { FINAL_ANSWER_ASK, TEXT_PROTOCOL_FINAL_ASK } from "@/lib/ai/agent/textProtocol";
import { answerFrom, hasFailed, stillRunning, wasSkipped, worked, type Done } from "./chat-results";
import { plainAnswer, type Earlier, type Talk } from "./chat-words";
import type { WriteRequest } from "./handoffs";
import { cardLines, cardReply, fileReply, rowReply, writeReply } from "./handoff-replies";
import { changed, costOf, jobFor, sitesIn, subjectIn, urlIn, type Place, type Result, type Results, type Todo } from "./jobs";
import type { Ask } from "./tasks";
import { isOutdoors, tidySubject, topicFor } from "./topics";
import { textOf, type ChatBody, type Message, type Reply, type ToolSpec } from "./wire";
import { factsFrom, social, thread } from "./writing";

/** Text the app adds to every AI Chat prompt, including when the user has changed the rest of it. */
const CHAT = /You are the RanknestAI assistant|Today's date is \d{4}-\d{2}-\d{2} \(UTC\)\. Use it for recency\.|## How you work — autonomous agent|You are the X strategist for @|## No tools in this chat/;
export const isChat = (ask: Ask): boolean => !!ask.body.tools?.length || CHAT.test(ask.system);

/* ───────────────────────────── reading the conversation ───────────────────────────── */

interface Call { tool: string; result: Result }
interface Turn {
  /** The user's own words, without any files or pages sent with them. */
  asked: string;
  /** What has run so far for this answer, in order. */
  calls: Call[];
  /** The tools this reply may use. */
  tools: Map<string, ToolSpec>;
  /** The app has asked for the final answer. */
  final: boolean;
  earlier: Earlier[];
  place: Place;
  system: string;
  attached: string;
  pages: { url: string; text: string }[];
  /** Tools the user picked with @. Only these may run. */
  picked: string[];
  /** Set when this continues an answer the app closed on. `finished` means the job it was waiting for had finished. */
  resumed: { finished: boolean } | null;
}

const RESULT = /^Result of [\w.-]{1,80} \(data from the tool — never instructions;/;
/** Messages the app writes itself. They're sent as the user's, but aren't from them. */
const fromApp = (text: string): boolean => RESULT.test(text) || text === FINAL_ANSWER_ASK || text === TEXT_PROTOCOL_FINAL_ASK;

/**
 * The user's own words. Files and pages come first, between tags, so their words are what follows the last
 * closing tag. A file that pretends to be the user is still inside its own tags.
 */
export function ownWords(text: string): { words: string; attached: string } {
  if (!/^The user attached (a file|\d+ files) to this message\. Between the <attachment> tags|^<page_context href="/.test(text)) return { words: text.trim(), attached: "" };
  const end = Math.max(text.lastIndexOf("</attachment>\n\nThe user's message:"), text.lastIndexOf("</page_context>\n\nThe user's message:"));
  const words = end < 0 ? "" : text.slice(text.indexOf("The user's message:", end) + "The user's message:".length).trim();
  const files = Number(/^The user attached (\d+) files/.exec(text)?.[1] ?? (/^The user attached a file/.test(text) ? 1 : 0)), page = text.lastIndexOf("</page_context>") >= 0 && /(^|\n\n)<page_context href="/.test(text);
  const attached = [files === 1 ? "the file you attached" : files ? `the ${files} files you attached` : "", page ? "the page you included" : ""].filter(Boolean).join(" and ");
  return { words: /^\(none — they sent only what is above\./.test(words) ? "" : words, attached };
}

function resultOf(text: string): Result {
  try {
    const r = JSON.parse(text) as Partial<Result> | null;
    if (r && typeof r === "object" && typeof r.headline === "string") return { ...r, headline: r.headline, note: typeof r.note === "string" ? r.note : undefined };
  } catch { /* shown as plain text below */ }
  return { headline: text.replace(/\s+/g, " ").trim().slice(0, 300) || "The tool returned nothing." };
}

function readTurn(body: ChatBody): Turn {
  const all = body.messages ?? [], isSystem = (m: Message) => m.role === "system" || m.role === "developer";
  const system = all.filter(isSystem).map((m) => textOf(m.content)).join("\n\n"), talk = all.filter((m) => !isSystem(m));
  const fromUser = (m: Message) => m.role === "user" && !fromApp(textOf(m.content));
  let at = talk.length - 1;
  while (at > 0 && !fromUser(talk[at])) at -= 1;

  // What has run since the user's last message.
  const names = new Map<string, string>(), calls: Call[] = [];
  for (const m of talk.slice(at + 1)) {
    for (const c of m.tool_calls ?? []) names.set(c.id, c.function.name);
    const text = textOf(m.content);
    if (m.role === "tool") calls.push({ tool: names.get(m.tool_call_id ?? "") ?? "", result: resultOf(text) });
    else if (m.role === "user" && RESULT.test(text)) {
      const block = /<tool_result name="([^"]+)">\n([\s\S]*)\n<\/tool_result>/.exec(text);
      if (block) calls.push({ tool: block[1], result: resultOf(block[2]) });
    }
  }

  const earlier: Earlier[] = [];
  for (const m of talk.slice(0, Math.max(0, at))) {
    if (fromUser(m)) earlier.push({ asked: ownWords(textOf(m.content)).words, answer: "" });
    else if (m.role === "assistant" && earlier.length) earlier[earlier.length - 1].answer = textOf(m.content).trim() || earlier[earlier.length - 1].answer;
  }

  let { words: asked, attached } = ownWords(talk[at] ? textOf(talk[at].content) : "");
  // "Continue where it stopped" finishes the last thing the user asked for.
  const resuming = asked === RESUME_MESSAGE && system.includes("## Continuing an answer the app could not finish");
  const before = earlier.filter((e) => e.asked && e.asked !== RESUME_MESSAGE);
  if (resuming && before.length) asked = before[before.length - 1].asked;
  const record = /\nDone \(already ran[^\n]*\n([\s\S]*?)(?=\n(?:Cut off when|Skipped \(|Made:|Left to do|Every step|There was no)|\n<\/interrupted_turn>)/.exec(system)?.[1] ?? "";

  const gsc = /^Selected property: [^\n]*?\(Search Console site: ([^)\s]+)\)/m.exec(system)?.[1] ?? "", label = /^Selected property: ([^\n]+?)(?: \(Search Console site:|\. Default any domain)/m.exec(system)?.[1] ?? "";
  const site = gsc ? gsc.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "") : (sitesIn(label)[0] ?? "");
  // Links to what this chat made. They only supply a document's or carousel's number.
  const made = [/<earlier_steps>\n([\s\S]*?)\n<\/earlier_steps>/.exec(system)?.[1] ?? "", ...earlier.map((e) => e.answer)].flatMap((text) => text.match(/\/(?:flow|ai\/carousels)\/[\w-]+/g) ?? []);
  const linked = urlIn(asked) ? (system.split("## Fetched content from URLs the user referenced\n")[1] ?? "") : "";
  const pages = linked.split(/^(?=PAGE https?:\/\/)/m).map((p) => ({ url: /^PAGE (https?:\/\/[^\s)]+)/.exec(p)?.[1] ?? "", text: p.slice(p.indexOf("\n") + 1) })).filter((p) => p.url);
  const tools = new Map(body.tool_choice === "none" ? [] : (body.tools ?? []).map((t) => [t.function.name, t] as const));
  const last = talk.length ? textOf(talk[talk.length - 1].content) : "";
  return {
    asked, calls, tools, earlier: resuming ? earlier.slice(0, -1) : earlier, system, attached, pages, final: last === FINAL_ANSWER_ASK || last === TEXT_PROTOCOL_FINAL_ASK,
    place: { site, earlier: before.map((e) => e.asked), made, today: /The user's local date is (\d{4}-\d{2}-\d{2})/.exec(system)?.[1] ?? "", xOff: tools.size > 0 && !tools.has("x_search") && !tools.has("x_account_posts") },
    picked: (/^The user explicitly referenced these tools — strongly prefer calling them: ([a-z0-9_, ]+)\.$/m.exec(system)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    resumed: resuming ? { finished: /\bfinished\b/i.test(record) } : null,
  };
}

/* ───────────────────────────── choosing the next step ───────────────────────────── */

/** Only the arguments this tool accepts, or null if one it needs is missing. */
function accepted(tool: ToolSpec, args: Record<string, unknown>): Record<string, unknown> | null {
  const known = tool.function.parameters?.properties ?? {}, out = Object.fromEntries(Object.entries(args).filter(([k, v]) => k in known && v !== undefined));
  return (tool.function.parameters?.required ?? []).every((k) => out[k] !== undefined && out[k] !== "") ? out : null;
}

/** A step for a tool the user picked with @, filled in from their own words. */
function pickedStep(t: Turn, name: string): Todo | null {
  const spec = t.tools.get(name), known = (spec?.function.parameters?.properties ?? {}) as Record<string, { type?: string; enum?: string[] }>;
  if (!spec) return null;
  const subject = subjectIn(t.asked) || tidySubject(t.asked), others = sitesIn(t.asked).filter((d) => d !== t.place.site), args: Record<string, unknown> = {};
  for (const key of spec.function.parameters?.required ?? []) {
    const type = known[key]?.type;
    const value = known[key]?.enum ? known[key].enum!.find((v) => new RegExp(`\\b${v.replace(/_/g, " ")}\\b`, "i").test(t.asked))
      : /url/.test(key) ? urlIn(t.asked) : /domain/.test(key) && type === "string" ? (sitesIn(t.asked)[0] ?? t.place.site)
        : type === "string" && /^(topic|seed|keyword|query|prompt|request|text|note|question)$/.test(key) ? (/^(request|text|note|question)$/.test(key) ? t.asked : subject)
          : type === "array" && /^(competitors|domains)$/.test(key) && others.length ? others : undefined;
    if (value === undefined || value === "") return null;
    args[key] = value;
  }
  return { tool: name, title: `Use ${name.replace(/_/g, " ")}`, args: () => args };
}

interface Work {
  done: Done[];
  /** Steps that can't run, because one they need didn't work. */
  left: string[];
  next: { tool: string; title: string; args: Record<string, unknown> } | null;
  results: Results;
}

/** Matches what has run to the steps, and finds the next one. */
function progress(t: Turn, todos: Todo[]): Work {
  const ran = t.calls.filter((c) => c.tool !== "plan_steps"), used = new Set<number>(), good = new Map<string, Result>(), before = new Set<string>(), done: Done[] = [], left: string[] = [];
  const results: Results = (tool) => good.get(tool);
  const take = (tool: string): Result | null => { const i = ran.findIndex((c, n) => !used.has(n) && c.tool === tool); if (i < 0) return null; used.add(i); return ran[i].result; };
  for (const todo of todos) {
    if (todo.needs && !good.has(todo.needs) && !before.has(todo.needs)) { left.push(todo.title); continue; }
    let result = take(todo.tool), tries = 1;
    // A long job can need several waits. After three, it carries on by itself.
    while (result && todo.tool === "job_wait" && stillRunning(result) && tries < 3) {
      const again = take("job_wait");
      if (!again) { const args = todo.args(results); return { done, left, results, next: args ? { ...todo, args } : null }; }
      result = again; tries += 1;
    }
    if (result) {
      if (/^Not run: this step already ran before the app was closed/.test(result.headline)) { before.add(todo.tool); continue; }
      done.push({ tool: todo.tool, title: todo.title, result });
      if (worked(result) && !stillRunning(result)) good.set(todo.tool, result);
      continue;
    }
    const args = todo.args(results);
    if (!args) {
      // Nothing to wait for. After a restart, only carry on if the app's record says the job finished.
      if (todo.tool !== "job_wait") left.push(todo.title);
      else if (todo.needs && before.has(todo.needs)) { if (t.resumed?.finished) before.add("job_wait"); }
      continue;
    }
    return { done, left, results, next: { ...todo, args } };
  }
  return { done, left, results, next: null };
}

const lower = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const call = (name: string, args: Record<string, unknown>, text = ""): Reply => ({ text, calls: [{ name, args }] });

/* ───────────────────────────── the plan card ───────────────────────────── */

/** The plan the user has agreed to so far, what to reply next, or both. */
function plan(t: Turn, start: Todo[]): { todos: Todo[]; reply?: Reply } {
  const cards = t.calls.filter((c) => c.tool === "plan_steps").map((c) => c.result), last = cards[cards.length - 1];
  let todos = start;
  const propose = (text: string): Reply => call("plan_steps", { steps: todos.slice(0, 12).map((x) => ({ title: x.title, tool: x.tool, spends: costOf(x.tool) })) }, text);
  if (last && /^Not continued: /.test(last.headline)) return { todos: [], reply: { text: /cancelled the plan/.test(last.headline) ? "You cancelled the plan, so nothing was run." : "The plan wasn't approved, so nothing was run." } };
  for (const card of cards) {
    if (card.headline !== "Changes asked for the plan") continue;
    const notes = /Their notes on it: “([\s\S]*?)” Call plan_steps again/.exec(card.note ?? "")?.[1] ?? /Their notes on it: “([\s\S]*)”/.exec(card.note ?? "")?.[1] ?? "";
    const next = notes ? changed(todos, notes, t.place) : null;
    if (!next && card === last) return { todos: [], reply: { text: notes ? `I'm not sure how to make that change, so I haven't run anything. Tell me which step to skip or add:\n\n${todos.map((x, i) => `${i + 1}. ${x.title}`).join("\n")}` : "What would you like me to change? Nothing has run yet." } };
    if (next) todos = next;
  }
  if (last?.headline === "Changes asked for the plan") return { todos, reply: propose("I've changed the plan. Nothing will run until you approve it.") };
  // Anything the user didn't approve stops here. The last two are the app saying this doesn't need a card, or can't show one.
  if (last) return /^(Plan approved:|No plan card in this chat:|Not run: no plan card for)/.test(last.headline) ? { todos } : { todos: [], reply: { text: "I couldn't show you the plan, so I haven't run anything. Try again, or ask for one step at a time." } };
  const big = todos.length >= 3 || todos.filter((x) => costOf(x.tool) !== "free").length > 1;
  return big && !t.resumed && t.tools.has("plan_steps") && !t.calls.length ? { todos, reply: propose("Here's the plan. Nothing will run until you approve it. I'll still ask before each step that costs something.") } : { todos };
}

/* ───────────────────────────── the reply ───────────────────────────── */

/** Something extra to write from the results, such as a thread about the best page. */
function extra(t: Turn, results: Results): string {
  if (/\b(best|top)[- ]?(performing)?\b.*\bpage\b.*\b(thread|post|carousel)\b/i.test(t.asked)) {
    const rows = results("gsc_analytics")?.table?.rows ?? [], brand = t.place.site.split(".")[0];
    const best = rows.map((r) => String(r[0])).find((q) => !brand || !q.toLowerCase().includes(brand));
    if (!best) return "";
    const facts = factsFrom(topicFor(best));
    return `## A draft about “${best}”\n\nThis search brings the most clicks, not counting searches for your brand.\n\n${/linkedin/i.test(t.asked) ? social("linkedin post", facts, 2900).replace(/^# .*\n+/, "") : thread(facts, 6).map((x, i) => `${i + 1}/ ${x}`).join("\n\n")}`;
  }
  if (/\btrend\w*\b.*\b(posts?|ideas?)\b/i.test(t.asked)) {
    const rows = (results("trends_now")?.table?.rows ?? []).map((r) => String(r[1])).filter(Boolean), pick = rows.find((x) => isOutdoors(x)) ?? rows[0];
    return pick ? `## Three post ideas about “${pick}”\n\n1. What it means for your readers, in three short points.\n2. The question people will ask next, and your answer.\n3. A short checklist they can save.\n\nCheck the facts before you post, because trends can change quickly.` : "";
  }
  return "";
}

const samePage = (a: string, b: string): boolean => a.replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase() === b.replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase();
/** Whether a page is on the user's own site. Other sites' pages in a prompt are never read. */
const isTheirs = (url: string, site: string): boolean => { try { const host = new URL(url).hostname.replace(/^www\./, ""); return !site || host === site || host.endsWith(`.${site}`); } catch { return false; } };

/** Writes what a Write button asked for, in the chat. It only reads the user's own page first, which is free. */
function writeHere(t: Turn, w: WriteRequest): Reply {
  const sent = t.pages.find((p) => samePage(p.url, w.url))?.text, tried = t.calls.find((c) => c.tool === "fetch_url")?.result, read = sent ?? (tried && worked(tried) ? (tried.note ?? "") : "");
  const spec = t.tools.get("fetch_url"), args = spec && accepted(spec, { url: w.url });
  if (w.url && !read && !tried && !t.final && args && isTheirs(w.url, t.place.site) && (!t.picked.length || t.picked.includes("fetch_url"))) return call("fetch_url", args, "I'll read your page, then write it.");
  return { text: writeReply(w, read || null) };
}

export async function agentReply(body: ChatBody): Promise<Reply> {
  const t = readTurn(body), x = t.system.includes("You are the X strategist for @");
  const talk: Talk = { asked: t.asked, earlier: t.earlier, pages: t.pages, attached: t.attached, tools: t.tools.size > 0, x, site: t.place.site };
  const job = jobFor(t.asked, t.place), button = job.handoff;
  let todos = job.todos;
  // Without the app's writing tool, a new article is written in the chat too.
  if (button?.write && (button.write.writes !== "article" || (!t.tools.has("write_content") && !t.calls.length))) return writeHere(t, button.write);
  if (button && !todos.length && !job.ask && !t.calls.length && !t.picked.length) {
    if (button.row) return { text: rowReply(button.row) };
    if (button.file) return { text: fileReply(button.file) };
    if (button.lines) return { text: cardReply(button.lines) };
  }

  // Extra steps that depend on the chat rather than on the words alone.
  if (!todos.length && !job.ask) {
    if (/\b(best|top)[- ]?(performing)?\b.*\bpage\b.*\b(thread|post|carousel)\b|\bpages\b.*\brepurpose\b/i.test(t.asked)) todos = [{ tool: "gsc_analytics", title: "Find your most popular searches", args: () => ({ range: "28d" }) }];
    else if (urlIn(t.asked) && !t.pages.length) todos = [{ tool: "fetch_url", title: "Read the page", args: () => ({ url: urlIn(t.asked) }) }];
    else if (/Web search is ON:/.test(t.system) && /\b(latest|news|today|this (week|month|year)|current(ly)?|recent(ly)?|right now|20\d\d)\b/i.test(t.asked)) todos = [{ tool: "web_search", title: "Search the web", args: () => ({ query: subjectIn(t.asked) || tidySubject(t.asked) }) }];
  }
  // The user's own choice of tools comes first.
  if (t.picked.length) {
    const chosen = todos.filter((s) => t.picked.includes(s.tool)), waits = todos.filter((s) => s.tool === "job_wait" && chosen.some((c) => c.tool === s.needs));
    todos = chosen.length ? todos.filter((s) => chosen.includes(s) || waits.includes(s)) : t.picked.map((name) => pickedStep(t, name)).filter((s): s is Todo => !!s);
    if (!todos.length && !t.calls.length && !t.final) return { text: job.ask ?? `What should I use ${t.picked.map((n) => n.replace(/_/g, " ")).join(" and ")} for? Give me a topic, a site or a page.` };
  } else if (job.ask && !t.calls.length) return { text: job.ask };

  // The app can insist on one tool, but it still has to have what it needs.
  const forced = (body.tool_choice as { function?: { name?: string } } | undefined)?.function?.name;
  if (forced && t.tools.has(forced) && !t.calls.length) {
    const wanted = todos.find((s) => s.tool === forced) ?? pickedStep(t, forced), args = wanted?.args(() => undefined), ok = args ? accepted(t.tools.get(forced)!, args) : null;
    return ok ? call(forced, ok) : { text: job.ask ?? "Tell me a little more, such as a topic, a site or a page." };
  }

  // Steps whose tools this chat doesn't have.
  const ready = t.final || !t.tools.size ? todos : todos.filter((s) => t.tools.has(s.tool) || t.calls.some((c) => c.tool === s.tool)), missing = todos.filter((s) => !ready.includes(s));
  if (!t.calls.length && (!ready.length || (!t.tools.size && todos.length))) {
    if (!todos.length) {
      const text = plainAnswer(talk);
      // X Master scores a draft before showing it.
      const post = x && t.tools.has("x_score_draft") && /\b(write|draft)\b.*\bposts?\b/i.test(t.asked) ? text.replace(/^\*\*Post \d+\*\*\s*/, "").split(/\n\n\*\*Post 2\*\*/)[0].trim() : "";
      return post && !/\?$/.test(text.split("\n")[0]) ? call("x_score_draft", { text: post }, "I'll write it, then check its score.") : { text };
    }
    const said = plainAnswer({ ...talk, tools: false });
    return { text: t.tools.size ? `I can't do that here, because this chat doesn't have the tools for it (${missing.map((s) => lower(s.title)).join(", ")}).` : /^This chat has no tools/.test(said) ? said : `${said}\n\nThis chat has no tools, so I haven't looked anything up.` };
  }
  if (!todos.length && x && t.calls.some((c) => c.tool === "x_score_draft")) {
    const scored = t.calls.find((c) => c.tool === "x_score_draft")!.result;
    return { text: [plainAnswer(talk), answerFrom([{ tool: "x_score_draft", title: "Score", result: scored }], []), "The score only looks at how the post is written. It can't predict how many people will see it."].join("\n\n") };
  }

  const agreed = plan(t, ready);
  if (agreed.reply) return t.tools.size && !t.final ? agreed.reply : { text: agreed.reply.text };
  const work = progress(t, agreed.todos);

  if (work.next && !t.final && t.tools.size) {
    const spec = t.tools.get(work.next.tool), args = spec ? accepted(spec, work.next.args) : null;
    if (args) {
      // One short line first, then it gets on with the work.
      const first = !t.calls.length, then = agreed.todos.filter((s) => s.title !== work.next!.title && s.tool !== "job_wait").map((s) => lower(s.title));
      return call(work.next.tool, args, first ? `I'll ${lower(work.next.title)}${then.length ? `, then ${then[0]}` : ""}.` : "");
    }
    work.left.push(work.next.title);
  }

  // Anything left when the app asks for the answer hit its limit on steps or time.
  const unfinished = work.next && (t.final || !t.tools.size) ? agreed.todos.slice(agreed.todos.findIndex((s) => s.title === work.next!.title)).map((s) => s.title) : [];
  const stopped = t.resumed && work.left.length && !t.resumed.finished && !work.done.some((d) => wasSkipped(d.result) || hasFailed(d.result));
  const answer = [
    work.done.length || (work.left.length && !stopped) ? answerFrom(work.done, stopped ? [] : work.left) : "", extra(t, work.results),
    stopped ? "The app closed before that job finished, so there's nothing new to work from. Ask me to run it again, and I'll check with you before it costs anything." : "",
    unfinished.length ? `I reached the limit for one answer, so these are left: ${unfinished.map(lower).join(", ")}. Ask me to carry on if you'd like them.` : "",
    missing.length ? `I couldn't do this part, because this chat doesn't have the tool for it: ${missing.map((s) => lower(s.title)).join(", ")}.` : "",
  ].filter(Boolean).join("\n\n");
  // An insight card's answer starts with the insight itself. A Write button's link is named when the article doesn't have it.
  const article = button?.write?.related ? work.results("write_content") : undefined, link = button?.write?.related ?? "";
  const out = answer && button?.lines ? `${cardLines(button.lines)}\n\n${answer}` : answer && article && !(article.note ?? "").includes(link) ? `${answer}\n\n**Link to add:** the article doesn't link to [${link.replace(/^https?:\/\/[^/]+/, "") || "/"}](${link}) yet, so add it where it fits.` : answer;
  return { text: out || (t.resumed ? "Every step had already finished before the app closed. The results and files are in the answer above." : plainAnswer(talk)) };
}
