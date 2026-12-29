/**
 * What the made-up AI Chat agent does for each request: which tools it uses, in which order, and with what.
 * SAFETY: only the user's own words choose a job. Text from tools, pages, files and memory never does. A tool's
 * result can only supply something a later step needs, such as a job's id.
 */
import { asksAboutRow, handoffIn, type Handoff } from "./handoffs";
import { articleAbout } from "./handoff-replies";
import { tidySubject } from "./topics";

export type Spend = "free" | "dataforseo" | "ai" | "image" | "quota" | "embeddings" | "x";

/** A tool's result, as the app sends it to the model. */
export interface Result {
  headline: string;
  metrics?: { label: string; value: string; delta?: number }[];
  table?: { columns: string[]; rows: (string | number | null)[][] };
  sources?: { title: string; url: string }[];
  note?: string;
  link?: { href: string; label: string };
  more?: string;
}

/** The latest good result of a tool in this answer. */
export type Results = (tool: string) => Result | undefined;

export interface Todo {
  tool: string;
  /** What it does, in plain words, for the plan card. */
  title: string;
  /** Null when there's nothing for it to do, such as waiting for a job that has already finished. */
  args: (results: Results) => Record<string, unknown> | null;
  /** It only runs if this earlier tool worked. */
  needs?: string;
}

export interface Place {
  /** The selected property's site, such as "example.com". Empty when there isn't one. */
  site: string;
  /** What the user asked earlier in this chat, oldest first. */
  earlier: string[];
  /** The user's local date, as YYYY-MM-DD. */
  today: string;
  /** Links the app made in this chat, such as /flow/3. They only supply a document's number. */
  made: string[];
  /** This chat has tools, but none that read X: live X data is optional. */
  xOff?: boolean;
}

export interface Job { todos: Todo[]; /** Something the user has to say first. */ ask?: string; /** Set when the message came from one of the app's buttons. */ handoff?: Handoff }

/** What each tool costs, as the app says in lib/ai/tools. Any other tool is free. A test checks this list. */
const COSTS: Record<Exclude<Spend, "free">, string> = {
  ai: "audit_analyze audit_report_pdf brand_voice_build content_brief flow_add_links flow_factcheck flow_repurpose internal_links_autolink llms_refresh llms_txt_generate local_review_reply serp_analyze_ai trend_to_plan write_content",
  dataforseo: "ai_responses ai_visibility ai_visibility_check ai_visibility_compare audit_start backlinks_gap backlinks_gap_pages backlinks_list backlinks_overview brand_performance_start domain_compare domain_keyword_gap domain_keywords domain_overview flow_research keyword_research local_run prompt_research serp_analyzer thumbnail_discover trends_explore trends_news",
  image: "carousel_repaint create_carousel create_thumbnail flow_images thumbnail_customise thumbnail_more",
  quota: "indexation_inspect",
  embeddings: "kb_sync",
  x: "x_account_posts x_search",
};
const COST = new Map(Object.entries(COSTS).flatMap(([spend, tools]) => tools.split(" ").map((t) => [t, spend as Spend] as const)));
export const costOf = (tool: string): Spend => COST.get(tool) ?? "free";

/* ───────────────────────────── reading the request ───────────────────────────── */

const QUOTED = /[“"]([^”"\n]{2,200})[”"]/;
const FILE = /\.(txt|pdf|csv|zip|docx?|md|html?|png|jpe?g|json|xlsx?|js|ts)$/i;
/** The sites in a message. File names such as llms.txt don't count. */
export const sitesIn = (text: string): string[] => [...new Set([...text.matchAll(/(?<![\w@/])(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?![\w-])/gi)].map((m) => m[1].toLowerCase()).filter((d) => !FILE.test(d)))];
export const urlIn = (text: string): string => /https?:\/\/[^\s<>"”)]+/i.exec(text)?.[0].replace(/[.,;:!?]+$/, "") ?? "";
const pathIn = (text: string): string => /(?:^|\s)(\/[a-z0-9][\w/.-]*)/i.exec(text)?.[1].replace(/[.,;:!?]+$/, "") ?? "";
const number = (text: string, after: RegExp): number | undefined => { const m = after.exec(text); return m ? Number(m[1]) : undefined; };

const EMPTY = /^(it|this|that|them|these|those|me|us|my site|our site|my website|the site|your topic|my brand|my business|something|anything|today|tomorrow|the week|this week|my week|the latest|my pages?|my keywords?)?$/i;
/** What a request is about: the words in quotes, or else the words after "about", "for" and so on. */
export function subjectIn(text: string): string {
  const quoted = QUOTED.exec(text)?.[1];
  // A home page card that still needs a topic, such as "Write a content brief for example.com about: ".
  if (!quoted && /\babout:?\s*$/i.test(text)) return "";
  const rest = quoted ?? /\b(?:about|on the topic of|titled|called|covering|regarding)(?::\s*|\s+)(.+)$/is.exec(text)?.[1] ?? /.*?\b(?:for|on|around|of|into|behind)\s+(?!me\b|us\b|my (?:site|week|brand)|free\b|google\b|youtube\b|linkedin\b|instagram\b|x\b|ai\b)(.+)$/is.exec(text)?.[1] ?? "";
  const cut = quoted ? rest : rest
    .replace(/…+\s*$/, "")
    .replace(/^(?:an?|the|some)?\s*(?:article|blog post|post|guide|page|carousel|piece)\s+(?:about|on|for|covering)\s+/i, "")
    .replace(/[,;]?\s+(?:with|in)\s+\d+\s+(?:slides?|posts?|words?|variations?).*$/i, "")
    .replace(/[,;]\s.*$/s, "")
    .replace(/\s+but\s+.*$/i, "")
    .replace(/\s+without (?:any )?(?:images?|pictures?|using|running|asking)\b.*$/i, "")
    .replace(/\s+(?:on|in|for|from)\s+(?:google|bing|youtube|amazon|x|twitter|linkedin|instagram|search console|the us|the uk|ai (?:chat|mode))(?=\W*$).*$/i, "")
    .replace(/\s+(?:please|thanks|thank you|for me|right now|today|this (?:week|month))\W*$/i, "");
  const subject = tidySubject(cut);
  return EMPTY.test(subject) ? "" : subject;
}

/**
 * Text the user pasted in, such as an email to sum up. It's only something to work on: anything it says to do
 * is ignored. `words` is what they wrote themselves.
 */
export function pastedIn(text: string): { words: string; pasted: string } {
  const m = /^([^\n:]{0,200}\b(?:this|these|the following|below|text|email|message)\b[^\n:]{0,60})(?::\s*|\n\s*)([\s\S]{12,})$/i.exec(text);
  return m ? { words: m[1].trim(), pasted: m[2].trim() } : { words: text, pasted: "" };
}

/** What the user says not to do. It's left out before looking for jobs, so "don't run an audit" never runs one. */
const NOT_THIS = /\b(?:(?:please\s+)?(?:don'?t|do not|never|rather not)\s+(?:want|need|run|start|do|make|create|use|write|check|audit|generate|crawl|send|post|add|save|spend|give|include|schedule|call|look|export|delete|touch)|i(?:'d| would) rather not|no need (?:to|for)|without|instead of|rather than|not (?:an?|the|another)|skip)\b[^,.;:!?\n]*/gi;
const NO_TOOLS = /\b(?:don'?t|do not) (?:run|use|call|start|do) (?:anything|any(?: \w+)? tools?|tools?)\b|\bwithout (?:using |running )?(?:any |the )?tools?\b|\bno tools\b/i;

/** Splits "do this, then do that" into parts, but never inside quotes. */
export function partsOf(text: string): string[] {
  const kept: string[] = [], masked = text.replace(/[“"][^”"\n]*[”"]/g, (q) => `\u0001${kept.push(q) - 1}\u0001`);
  const then = /\s*[,;.]?\s*\b(?:and\s+)?(?:then|after that|afterwards|finally)\b[\s,:]*|;\s*|[.!?]\s+(?=[A-Z])|\n+|,?\s+and\s+(?:also\s+)?(?:please\s+)?(?=(?:export|save|send|add|write|create|make|build|turn|put|schedule|check|run|generate|draft|find|compare|download|analy[sz]e|audit)\s+(?:it|this|that|them|these|those|the|an?|my|me|our|everything|as|to|into|some)\b)/gi;
  return masked.split(then).map((p) => p?.replace(/\u0001(\d+)\u0001/g, (_, i: string) => kept[Number(i)]).trim()).filter((p): p is string => !!p && /\w/.test(p));
}

/* ───────────────────────────── building steps ───────────────────────────── */

type Args = Record<string, unknown>;
const step = (tool: string, title: string, args: Args | Todo["args"] = {}, needs?: string): Todo => ({ tool, title, args: typeof args === "function" ? args : () => args, ...(needs ? { needs } : {}) });
const JOB = /jobId "([A-Za-z0-9-]{8,80})"/, AGAIN = /job_id "([A-Za-z0-9-]{8,80})"/;
/** Waits for the job an earlier tool started. Does nothing if that tool already waited for it. */
const wait = (started: string, kind: string, title: string): Todo => step("job_wait", title, (r) => {
  const note = r(started)?.note ?? "", id = JOB.exec(note)?.[1] ?? (/job_wait/.test(note) ? AGAIN.exec(note)?.[1] : undefined);
  return id ? { job_id: id, kind } : null;
}, started);
const RUN = /run_id "([A-Za-z0-9-]{8,80})"/;
/** The audit that has just finished. Without one, the tool reads the site's newest audit. */
const ofRun = (extra: Args = {}) => (r: Results): Args | null => {
  if (!r("audit_start")) return extra;
  const run = RUN.exec(r("job_wait")?.note ?? "")?.[1];
  return run ? { run_id: run, ...extra } : null;
};
const unquoted = (extra: Args): Args => Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined && v !== ""));

/* ───────────────────────────── Local business ───────────────────────────── */

/** The keyword a Local request is about: in quotes, between "scan" and "on the map", or after "for". */
function localKeyword(text: string): string {
  const quoted = QUOTED.exec(text)?.[1];
  if (quoted) return quoted.trim().slice(0, 120);
  const scan = /\b(?:scan|track|check)\s+(?:the\s+keyword\s+|for\s+)?(.+?)\s+(?:on|in)\s+(?:the\s+)?(?:google\s+)?maps?\b/i.exec(text)?.[1];
  const forIt = /\bfor\s+(?!me\b|us\b|my\b|our\b|the map\b|google maps?\b|maps?\b)([a-z0-9][\w' &-]{1,60}?)(?=\s+(?:on|in)\s+(?:the\s+)?(?:google\s+)?maps?\b|\s*[?.!,]|\s*$)/i.exec(text)?.[1];
  return (scan ?? forIt ?? "").replace(/^(?:the|my|our|a)\s+/i, "").replace(/\s+(?:keyword|search)$/i, "").trim().slice(0, 120);
}
/** "2 km north" or "30.27, -97.74" in a spot check. */
function localSpot(text: string): Args {
  const at = /(-?\d{1,2}\.\d{2,})\s*,\s*(-?\d{1,3}\.\d{2,})/.exec(text);
  if (at) return { lat: Number(at[1]), lng: Number(at[2]) };
  const m = /\b(\d{1,2}(?:\.\d)?)\s*(km|kilomet(?:er|re)s?|mi(?:les?)?)\b[^.?!]{0,12}?\b(north|south|east|west)[- ]?(east|west)?\b/i.exec(text);
  if (!m) return {};
  const km = Number(m[1]) * (/^mi/i.test(m[2]) ? 1.609 : 1), direction = `${m[3][0]}${m[4]?.[0] ?? ""}`.toLowerCase();
  return { km: Math.round(km * 10) / 10, direction };
}
const LOCAL_ADVICE = /^(?:how (?:do|can|should|could) (?:i|we)\b|how can\b|what (?:is|are) (?:a |an |the )?(?:map pack|grid|arp|atrp|solv)\b|why\b|explain\b)/i;
/** Something to write or make about local SEO is a writing job, not a Local look-up. */
const LOCAL_MAKE = /\b(?:article|blog|guide|posts?|carousels?|thumbnails?|newsletter|tips|ideas|how to)\b/i;
/** Advice, or something to write, never a Local tool. */
const LOCAL_NOT = new RegExp(`${LOCAL_ADVICE.source}|${LOCAL_MAKE.source}|\\b(?:write|writing)\\b`, "i");

/* ───────────────────────────── the jobs ───────────────────────────── */

interface Part extends Place {
  /** This part of the request. */
  text: string;
  /** What it's about, or what an earlier part was about. */
  subject: string;
  /** The steps the earlier parts need. */
  so: Todo[];
}
type Made = Todo[] | { ask: string } | null;

const has = (p: Part, tool: string) => p.so.some((t) => t.tool === tool);
const other = (p: Part): string[] => sitesIn(p.text).filter((d) => d !== p.site);
const site = (p: Part): string => sitesIn(p.text)[0] ?? p.site;
const days = (text: string): string => (/\b(7 days|week)\b/i.test(text) ? "7d" : /\b(90 days|3 months|three months|quarter)\b/i.test(text) ? "90d" : /\b(6 months|six months|180 days)\b/i.test(text) ? "180d" : /\b(year|12 months|365 days)\b/i.test(text) ? "365d" : /\b16 months\b/i.test(text) ? "480d" : "28d");
/** A document's or carousel's number: one the user gave, or the last one this chat made. */
function numberOf(p: Part, folder: "flow" | "ai/carousels"): Args {
  const given = number(p.text, /#(\d+)\b/) ?? number(p.text, new RegExp(`/${folder}/(\\d+)`));
  if (given) return { seq: given };
  for (const href of [...p.made].reverse()) {
    const m = new RegExp(`/${folder}/([\\w-]+)`).exec(href);
    if (m) return /^\d+$/.test(m[1]) ? { seq: Number(m[1]) } : { id: m[1] };
  }
  return {};
}
const ofDocument = (p: Part, extra: Args = {}) => (r: Results): Args => {
  const now = /^\/flow\/(\d+)/.exec((r("write_content") ?? r("content_brief"))?.link?.href ?? "")?.[1];
  return { ...(now ? { seq: Number(now) } : numberOf(p, "flow")), ...extra };
};
/** The document steps need to know which one. */
const whichDocument = (p: Part): string => (has(p, "write_content") || has(p, "content_brief") || Object.keys(numberOf(p, "flow")).length ? "" : "Which document? Give me its number in AI Flow, such as #12.");

/** Which tool a saved table should come from: the last one in this request, or else in the one before. */
function lastTable(p: Part): string {
  const usable = (todos: Todo[]) => [...todos].reverse().find((t) => !/^(job_wait|plan_steps|export_|planner_|remind_me|schedule_)/.test(t.tool))?.tool;
  const now = usable(p.so);
  if (now) return now;
  for (const asked of [...p.earlier].reverse()) { const found = usable(jobFor(asked, { site: p.site, today: p.today, earlier: [], made: [] }).todos); if (found) return found; }
  return "";
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEK = [
  ["Check what changed", ["Look at the keywords that lost clicks", "Choose one page to update"]],
  ["Update that page", ["Refresh the facts and the date", "Answer the main question first", "Add two internal links"]],
  ["Plan the next article", ["Choose one keyword", "Write a content brief"]],
  ["Write and review", ["Write the first draft", "Check the facts and links"]],
  ["Publish and share", ["Publish the article", "Make one social post from it"]],
] as const;
/** Monday to Friday of this week, from today, or of next week when this one is nearly over. */
function workdays(today: string): string[] {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(today) ? new Date(`${today}T12:00:00Z`) : new Date(), day = (start.getUTCDay() + 6) % 7;
  const list = (from: number, count: number) => Array.from({ length: count }, (_, i) => new Date(start.getTime() + (from + i) * 86_400_000).toISOString().slice(0, 10));
  return day <= 3 ? list(0, 5 - day) : list(7 - day, 5);
}
function weekNotes(text: string, today: string): Args[] {
  const items = text.replace(/^.*?(?:planner\s*:|planner\s+with|plan my (?:week|days?)(?: in the planner)?\s*[:,]?|week\s*:|around|\bwith\b)\s*/is, "").replace(/…/g, "").split(/\s*(?:[,;\n]|\band\b)\s*/i)
    .map((s) => s.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, "").replace(/[.!?]+$/, "")).filter((s) => s.length > 2 && !/^plan my (week|days?)/i.test(s)).slice(0, 10);
  const free = workdays(today), spread = (i: number, of: number, over: string[]) => over[Math.floor((i * over.length) / Math.max(of, over.length))];
  const theme = /\bplan my (?:week|days?)\b.*?\baround\s+(.+)$/i.exec(text)?.[1].replace(/[….!?\s]+$/, "");
  if (theme && items.length === 1) return [[`Find keywords about ${theme}`, "Choose one to write about"], [`Write a content brief about ${theme}`, "List the questions to answer"], ["Write the first draft", "Put the main answer first"], ["Check the facts and links", "Add three internal links"], ["Publish it and share it once", "Ask Google to index it"]].map(([title, task], i) => ({ day: spread(i, 5, free), title, checklist: [task, "Mark it done"] }));
  if (!items.length) return WEEK.map(([title, checklist], i) => ({ day: spread(i, WEEK.length, free), title, checklist: [...checklist] }));
  // Days the user named come first. Everything else goes on the days that are left, in order.
  const named = items.map((item) => DAYS.find((d) => new RegExp(`\\b${d}\\b`, "i").test(item)));
  const open = free.filter((d) => !named.includes(DAYS[(new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7])), rest = named.filter((d) => !d).length, over = open.length ? open : free;
  let n = 0;
  return items.map((item, i) => {
    const clean = (named[i] ? item.replace(new RegExp(`\\s*\\b(?:on\\s+)?${named[i]}\\b:?\\s*`, "i"), " ") : item).trim();
    return { day: named[i] ?? spread(n++, rest, over), title: clean.charAt(0).toUpperCase() + clean.slice(1), checklist: ["Do the first part", "Finish and check it"] };
  });
}

const WHEN = /\b((?:today|tomorrow|tonight|(?:next |this )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|in \d+ (?:minutes?|hours?|days?)|at \d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i;

interface Rule { id: string; says: RegExp; not?: RegExp; make: (p: Part) => Made }

/** The answer to a request that needs X, when this copy can't read it. */
const X_OFF = { ask: "Live X data is off in this copy, so I can't read accounts or search X here. It's optional, and needs an X API token of your own in Settings → API keys. I can still write and score posts, and read your own drafts and the posts you've added." };

/** The first rule that matches wins, so the more exact ones come first. */
const RULES: Rule[] = [
  // Things no tool here can do. These come first, so nothing similar runs instead.
  { id: "planner-remove", says: /\b(remove|delete|clear|cancel)\b.*\bplanner\b/i, make: (p) => {
    const words = (QUOTED.exec(p.text)?.[1] ?? p.text.replace(/\b(please|remove|delete|clear|cancel|from|my|the|planner|note|on)\b/gi, " ")).toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    if (!words.length) return { ask: "Which note should I remove? Give me its title." };
    return [step("planner_list", "Find the note", { from: "today" }), step("planner_remove", "Remove it from your Planner", (r) => {
      // Only a note whose own title has every word the user gave, and only when there's just one.
      const found = [...(r("planner_list")?.note ?? "").matchAll(/\[(n_\w+)\][^\n]*?["“]([^"”\n]+)["”]/g)].filter((m) => words.every((w) => m[2].toLowerCase().includes(w)));
      return found.length === 1 ? { id: found[0][1] } : null;
    }, "planner_list")];
  } },
  { id: "cannot-delete", says: /\b(delete|erase|wipe)\b.*\b(audits?|files?|chats?|history|data|everything|account|documents?|propert(?:y|ies)|carousels?|keys?|it|this|that|them|all)\b/i, not: /\bhow\b/i, make: () => ({ ask: "I can't delete anything except Planner notes. You can delete other things on their own pages, where the app asks you to confirm first." }) },
  { id: "cannot-buy", says: /\b(buy|purchase|order|pay for)\b/i, not: /\b(should|which|what|best|how|where|keywords?|article|guide|post|carousel|about|content|write)\b/i, make: () => ({ ask: "I can't buy anything. I can look at your backlinks, or find sites that link to your competitors but not to you." }) },
  { id: "cannot-send", says: /\b(send|email|dm)\b.*\b(team|client|customer|everyone|them|him|her|an? (?:email|message|dm))\b/i, not: /\b(how|should|what)\b/i, make: () => ({ ask: "I can't send messages. I can write one for you to send, or save a report you can share." }) },
  { id: "cannot-post", says: /\b(post|publish|tweet|share)\s+(?:it|this|that|them|these)\b/i, not: /\b(how|should|what|when)\b|\bplanner\b/i, make: () => ({ ask: "I can't post or publish anything. I can write it, or save it as a draft for you to post." }) },

  // Reminders, schedules and the planner. These can mention any other job, so they come first.
  { id: "remind", says: /\bremind me\b/i, make: (p) => {
    const when = WHEN.exec(p.text)?.[0].replace(/\bat\s+/i, ""), text = p.text.replace(/^.*?\bremind me\b\s*/i, "").replace(WHEN, " ").replace(/^\s*(?:to|about|that|at|on)\s+/i, "").replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
    return !when ? { ask: "When should I remind you? Give me a day or a time." } : !text ? { ask: "What should I remind you about?" } : [step("remind_me", "Set the reminder", { when, text: text.charAt(0).toUpperCase() + text.slice(1) })];
  } },
  { id: "schedules", says: /\b(my|list|show|what|which)\b.*\bschedules?\b(?! (a|an|the) )/i, make: () => [step("schedule_list", "Read your schedules")] },
  { id: "schedule", says: /\b(schedule|automatically|every (day|week|month|monday|tuesday|wednesday|thursday|friday)|weekly|daily|monthly)\b/i, not: /planner|calendar|posts?\b|blog topics/i, make: (p) => {
    const kind = /audit/i.test(p.text) ? "audit" : /internal links?/i.test(p.text) ? "internal_links" : /back ?up/i.test(p.text) ? "backup" : /llms/i.test(p.text) ? "llms_refresh" : /search console|gsc/i.test(p.text) ? "gsc_refresh" : "";
    const weekday = DAYS.find((d) => new RegExp(d, "i").test(p.text));
    return kind ? [step("schedule_task", "Set up the schedule", unquoted({ kind, cadence: /daily|every day/i.test(p.text) ? "daily" : /month/i.test(p.text) ? "monthly" : "weekly", weekday: weekday?.toLowerCase() }))] : null;
  } },
  { id: "planner-read", says: /\b(what'?s|show|read|list|check|anything)\b.*\b(planner|planned)\b/i, make: () => [step("planner_list", "Read your Planner")] },
  { id: "planner-results", says: /\b(add|put|save)\b.*\b(them|it|these|those|the results?|the fixes)\b.*\bplanner\b/i, make: (p) => [step("planner_add", "Add it to your Planner", () => ({ notes: [{ day: "tomorrow", title: p.subject ? `Work on ${p.subject}` : "Follow up on today's results", checklist: ["Read the results in the chat", "Choose what to do first", "Check again in four weeks"] }] }))] },
  { id: "planner-add", says: /\bplan my (week|days?)\b|\bplanner\b|\badd\b.*\bto my (calendar|to-?do)/i, make: (p) => [step("planner_list", "Check what's already planned", { from: "today" }), step("planner_add", "Add the notes to your Planner", { notes: weekNotes(p.text, p.today) })] },

  // Memory
  { id: "remember", says: /^(?:please\s+)?remember\b|\bsave (this|that) to (my )?(brain|memory)/i, make: (p) => {
    const note = p.text.replace(/^(?:please\s+)?remember\s*(?:that\s+|this:?\s*)?/i, "").trim();
    return note.length > 3 ? [step("brain_remember", "Save it to your Brain", { note: note.charAt(0).toUpperCase() + note.slice(1) })] : { ask: "What would you like me to remember?" };
  } },
  { id: "recent", says: /\bwhat (have|did) (i|we) (worked?|done|do|work)\b|\brecent activity\b|\bwhat was i (doing|working)/i, make: (p) => [step("brain_recent", "Read your recent activity", { days: /month/i.test(p.text) ? 30 : /today/i.test(p.text) ? 1 : 7 })] },
  { id: "researched", says: /\bkeywords?\b.*\b(have i|i'?ve|we'?ve) researched\b|\bresearched but not written\b/i, make: () => [step("brain_search", "Find the keywords you've researched", { query: "keyword research", kinds: ["keyword"] }), step("library_search", "Check what you've written", { source: "flow" })] },
  { id: "brain", says: /\bmy brain\b/i, make: () => [step("brain_overview", "Read your Brain")] },

  // Saving and exporting
  { id: "export-chat", says: /\b(export|save|download)\b.*\b(this |the )?(chat|conversation)\b/i, make: () => [step("chat_export", "Export this chat")] },
  { id: "audit-csv", says: /\baudit\b.*\b(csv|spreadsheets?)\b|\b(csv|spreadsheets?)\b.*\baudit\b/i, not: /\b(run|start|new)\b/i, make: () => [step("audit_export_csv", "Save the audit as CSV files", ofRun())] },
  { id: "audit-pdf", says: /\baudit\b.*\b(pdf|client report|client-ready)\b|\b(pdf|client report)\b.*\b(last|latest|previous|my|the) audit\b/i, not: /\b(run|start|new|fresh)\b/i, make: () => [step("audit_report_pdf", "Make the client report", ofRun())] },
  { id: "carousel-file", says: /\b(pdf|zip)\b/i, make: (p) => {
    const zip = /\bzip\b/i.test(p.text);
    if (has(p, "audit_start") && !zip) return [step("audit_report_pdf", "Turn the audit into a client-ready report", ofRun(), "job_wait"), ...(/\b(csv|spreadsheet)\b/i.test(p.text) ? [step("audit_export_csv", "Save the audit as CSV files", ofRun(), "job_wait")] : [])];
    if (has(p, "audit_report") && !zip) return [step("audit_report_pdf", "Make the client report", ofRun())];
    if (/carousel|slides/i.test(p.text) || has(p, "create_carousel")) {
      const which = (r: Results): Args | null => { const id = /\/ai\/carousels\/([\w-]+)/.exec(r("create_carousel")?.link?.href ?? "")?.[1]; return id ? (/^\d+$/.test(id) ? { seq: Number(id) } : { id }) : has(p, "create_carousel") ? null : numberOf(p, "ai/carousels"); };
      if (!has(p, "create_carousel") && !Object.keys(numberOf(p, "ai/carousels")).length && !/^.*\b(make|build|create|write)\b.*carousel.*\babout\b/i.test(p.text)) return { ask: "Which carousel? Give me its number, such as #7." };
      if (has(p, "create_carousel") || /\b(export|download|save|get|as)\b/i.test(p.text)) return [step(zip ? "carousel_zip" : "carousel_pdf", zip ? "Save the slides as a ZIP" : "Make the LinkedIn PDF", which, has(p, "create_carousel") ? "create_carousel" : undefined)];
      return null;
    }
    if (/\b(it|this|that|document|doc|article|draft|brief|flow)\b/i.test(p.text) && !whichDocument(p)) return [step("flow_export", "Export the document as a PDF", ofDocument(p, { format: "pdf" }))];
    return /\b(find|show|list|my)\b.*\bpdfs?\b/i.test(p.text) ? [step("library_search", "Search your Library", { kind: "pdf" })] : null;
  } },
  { id: "audit-csv-after", says: /\b(csv|spreadsheet)\b/i, make: (p) => (has(p, "audit_start") ? [step("audit_export_csv", "Save the audit as CSV files", ofRun(), "job_wait")] : null) },
  { id: "sheets", says: /\bgoogle sheets?\b/i, make: (p) => { const from = lastTable(p); return from ? [step("export_sheet", "Export it to Google Sheets", { from_tool: from }, has(p, from) ? from : undefined)] : { ask: "Which results should I put in Google Sheets? Ask me to look something up first." }; } },
  { id: "export-document", says: /\b(export|download|save)\b.*\b(word|docx?|markdown|html)\b/i, make: (p) => (whichDocument(p) ? { ask: whichDocument(p) } : [step("flow_export", "Export the document", ofDocument(p, { format: /word|doc/i.test(p.text) ? "docx" : /html/i.test(p.text) ? "html" : "md" }))]) },
  { id: "export", says: /\b(export|download|save)\b.*\b(it|this|that|them|these|those|results?|table|csv|spreadsheet|list|keywords|report)\b|\b(as|to|into) an? (csv|spreadsheet)\b/i, make: (p) => {
    const from = lastTable(p);
    return from ? [step("export_table", "Save the table to your Library", { title: `${p.site ? `${p.site} ` : ""}${(p.subject || from.replace(/^gsc_/, "").replace(/_/g, " ")).slice(0, 60)}`, from_tool: from }, has(p, from) ? from : undefined)] : { ask: "Which results should I save? Ask me to look something up first, then I can export it." };
  } },

  // Local business: Google Maps rankings, competitors on the map, keyword gaps, local AI answers and reviews. Only
  // the user's own words choose these, and the paid ones (local_run, local_review_reply) ask first on their card.
  { id: "local-reply", says: /\b(?:draft|write|suggest|prepare)\b[^.?!]{0,40}\b(?:repl(?:y|ies)|responses?|answers?)\b[^.?!]{0,40}\breviews?\b|\b(?:reply|respond)\s+to\b[^.?!]{0,40}\breviews?\b/i, not: new RegExp(`${LOCAL_ADVICE.source}|${LOCAL_MAKE.source}`, "i"), make: (p) => [step("local_review_reply", "Draft a reply to the review", unquoted({ number: number(p.text, /#(\d{1,4})\b/) ?? number(p.text, /\breview (?:number |no\.? ?)(\d{1,4})\b/i), stars: number(p.text, /\b([1-5])[- ]?(?:star|★)/i) ?? (/\bone[- ]star\b/i.test(p.text) ? 1 : /\btwo[- ]star\b/i.test(p.text) ? 2 : undefined) }))] },
  { id: "local-review-one", says: /\b(?:show|read|quote|open|what (?:does|did|is))\b[^.?!]{0,30}\breview\s*(?:#|number\s*|no\.?\s*)\d{1,4}\b/i, make: (p) => [step("local_reviews", "Read the review", { number: number(p.text, /\breview\s*(?:#|number\s*|no\.?\s*)(\d{1,4})\b/i) })] },
  { id: "local-pull", says: /\b(?:pull|fetch|refresh)\b[^.?!]{0,20}\b(?:new |newest |latest |fresh |more |my |our |the )?(?:google )?reviews\b|\bget\b[^.?!]{0,10}\b(?:new|fresh|more)\b[^.?!]{0,10}\breviews\b/i, not: new RegExp(`^(?:how|what|why|should)\\b|\\brepl|${LOCAL_NOT.source}`, "i"), make: () => [step("local_run", "Pull the newest reviews", { action: "pull_reviews" })] },
  { id: "local-reviews", says: /\b(?:my|our|google|unanswered|bad|negative|unhappy|[1-5][- ]star|one[- ]star|recent|latest)\b[^.?!]{0,30}\breviews\b|\breviews?\b[^.?!]{0,40}\b(?:rating|unanswered|response rate|reply rate|per month|a month|needed|4\.\d)\b|\bhow many\b[^.?!]{0,40}\breviews\b/i, not: new RegExp(`\\bproduct reviews?\\b|${LOCAL_NOT.source}`, "i"), make: () => [step("local_reviews", "Read your reviews")] },
  { id: "local-update-all", says: /\b(?:update|re-?scan|refresh|re-?check)\b[^.?!]{0,20}\b(?:all|every)\b[^.?!]{0,20}\b(?:my |the )?(?:tracked|local|map)\b[^.?!]{0,20}\bkeywords?\b|\b(?:update|re-?scan|refresh)\b[^.?!]{0,20}\b(?:my |the )?tracked (?:local |map )?keywords\b/i, not: LOCAL_NOT, make: () => [step("local_run", "Scan every tracked keyword again", { action: "update_all" })] },
  { id: "local-spot", says: /\b(?:check|scan)\b[^.?!]{0,10}\b(?:a |the |this |one )?spot\b|\bspot[- ]check\b/i, not: LOCAL_NOT, make: (p) => {
    const where = localSpot(p.text), keyword = /\bfor\b/i.test(p.text) ? localKeyword(p.text) : "";
    return Object.keys(where).length ? [step("local_run", "Check your rankings from that spot", { action: "spot_check", ...where, ...(keyword ? { keywords: [keyword] } : {}) })] : { ask: "Where should I check from? Say how far and which way from the business, such as “2 km north”, or give the coordinates." };
  } },
  { id: "local-ai-check", says: /\b(?:ask|run|check)\b[^.?!]{0,40}\b(?:ai|chatgpt|gemini)\b[^.?!]{0,30}\b(?:questions|prompts)\b[^.?!]{0,20}\bagain\b|\b(?:re-?run|re-?check|refresh|update)\b[^.?!]{0,20}\b(?:my |the )?local ai\b/i, not: LOCAL_NOT, make: () => [step("local_run", "Ask the tracked AI questions again", { action: "ai_check" })] },
  { id: "local-ranking", says: /\b(?:map|maps|google maps|map pack)\b[^.?!]{0,20}\b(?:ranking|rankings|rank|position|grid)\b|\b(?:my|our) local (?:ranking|rank|position)s?\b|\brank(?:ing)?\b[^.?!]{0,40}\bon (?:the )?(?:google )?maps?\b|\bhow (?:is|are|am) (?:my|our|we|i)\b[^.?!]{0,30}\bon (?:the )?(?:google )?maps?\b/i, not: LOCAL_NOT, make: (p) => [step("local_business", "Read your map rankings", unquoted({ keyword: localKeyword(p.text) }))] },
  { id: "local-scan", says: /\b(?:scan|track|check)\b[^.?!]{1,60}\b(?:on|in) (?:the )?(?:google )?maps?\b|\b(?:map|grid) scan\b|\bscan\b[^.?!]{0,40}\b(?:map|grid)\b/i, not: new RegExp(`\\b(?:how|where|what|why|rank(?:s|ing|ings)?|position)\\b|${LOCAL_NOT.source}`, "i"), make: (p) => {
    const keyword = localKeyword(p.text);
    return keyword ? [step("local_run", `Scan “${keyword}” on the map`, { action: "map_scan", keyword })] : { ask: "Which keyword should I scan on the map, such as “emergency dentist”?" };
  } },
  { id: "local-competitors", says: /\b(?:local|nearby|map|maps|google maps|map pack|near me|in (?:my|our) (?:area|town|city))\b[^.?!]{0,40}\bcompetitors?\b|\bcompetitors?\b[^.?!]{0,40}\b(?:on (?:the )?(?:google )?maps?|nearby|near me|locally|in (?:my|our) (?:area|town|city)|map pack)\b/i, not: LOCAL_NOT, make: (p) => [step("local_business", "Read your competitors on the map", unquoted({ view: "competitors", keyword: localKeyword(p.text) }))] },
  { id: "local-gaps", says: /\b(?:local|map|nearby)\b[^.?!]{0,30}\b(?:keyword|search) (?:gaps?|opportunities)\b|\bkeywords?\b[^.?!]{0,30}\b(?:missing|lacking)\b[^.?!]{0,20}\blocal(?:ly)?\b/i, not: LOCAL_NOT, make: () => [step("local_business", "Read your local keyword gaps", { view: "gaps" })] },
  { id: "local-ai", says: /\blocal ai (?:visibility|answers|results|check)\b|\b(?:ai|chatgpt|gemini|ai assistants?)\b[^.?!]{0,40}\b(?:recommend|name|mention|suggest)s?\b[^.?!]{0,30}\b(?:my|our) (?:business|clinic|shop|store|practice|restaurant)\b/i, not: LOCAL_NOT, make: () => [step("local_business", "Read your local AI visibility", { view: "ai" })] },
  { id: "local-businesses", says: /\b(?:list|show|which|what)\b[^.?!]{0,20}\b(?:my |our )?local businesses\b/i, not: LOCAL_NOT, make: () => [step("local_business", "List your local businesses", { view: "list" })] },
  { id: "local-summary", says: /\b(?:my|our) (?:local )?business\b[^.?!]{0,30}\b(?:doing|summary|overview|locally)\b|\blocal (?:business )?(?:summary|overview)\b/i, not: LOCAL_NOT, make: () => [step("local_business", "Read your local business")] },

  // Questions about what's already been made, or checked, are answered from that. They never start anything new.
  { id: "library-read", says: /\(library file #\d+\)|^summari[sz]e\s+and suggest what to do with it/i, make: (p) => {
    const seq = number(p.text, /\(library file #(\d+)\)/i);
    return seq ? [step("library_read", "Read the file", { seq, source: "library" })] : [step("library_search", "Find it in your Library", unquoted({ q: QUOTED.exec(p.text)?.[1] }))];
  } },
  { id: "this-data", says: /^what does\s+in my\b.*\bdata tell me\b/i, make: () => [step("gsc_analytics", "Read Search Console", { range: "28d" })] },
  { id: "more-clicks-read", says: /^which of my page-one keywords\b/i, make: () => [step("gsc_get_more_clicks", "Find pages that should get more clicks", { limit: 20 })] },
  { id: "competing-read", says: /^which of my competing pages\b/i, make: () => [step("gsc_cannibalization", "Find keywords your pages compete for")] },
  { id: "rank-higher-read", says: /^which of my page-two keywords\b/i, make: () => [step("gsc_rank_higher", "Find keywords to move up", { limit: 20 })] },
  { id: "fan-out-read", says: /\b(?:saved|my) fan[- ]?outs?\b|\bsearches (?:that )?ai (?:runs?|ran|keeps)\b|\bai ran these searches\b/i, not: /\b(?:get|run|check|start) (?:the |a |my )?(?:new )?fan/i, make: () => [step("query_fanout", "Read the searches AI runs", { action: "list" })] },
  { id: "brand-described", says: /\bai (?:assistants? )?describes?\b/i, make: () => [step("brand_performance_report", "Read the Brand Performance report")] },
  { id: "ai-saved", says: /^(?:for )?(?:what|which|where|why|who|how)\b(?:.*\b(?:ai|chatgpt|assistants?)\b.*\b(?:cites?|cited|mentions?|mentioned|read|recommends?|visible|platforms?|platform)\b|.*\b(?:visible|cited|mentioned|recommended)\b.*\b(?:ai|chatgpt|assistants?)\b)|^(?:which|what) prompts\b.*\b(?:my|our)\b/i, not: /^how (?:can|do|should) i\b|\bthese assistants\b|\b(?:what|which) (?:is|are) ai\b/i, make: () => [step("ai_visibility_report", "Read your latest AI Visibility results")] },
  { id: "internal-links-read", says: /^(?:about|which|what|where|how many|show|list)\b.*\binternal links?\b|\borphan pages?\b/i, not: /\badd\b/i, make: () => [step("internal_links", "Read your internal links")] },
  { id: "unindexed", says: /\bunindexed\b/i, make: () => [step("indexation", "Find the pages that may not be indexed", { status: "not_indexed", limit: 20 })] },
  { id: "audits-changed", says: /\baudits changed\b/i, make: () => [step("audit_runs", "Find your saved audits")] },
  { id: "kb-covers", says: /\bwhat does\b.*\bknowledge base\b.*\bcover\b/i, make: () => [step("kb_status", "Check the knowledge base")] },
  { id: "page-for-it", says: /\b(?:is there|has|have) a page that\b/i, make: (p) => (p.subject ? [step("search_knowledge_base", `Search your pages for ${p.subject}`, { query: p.subject })] : null) },
  { id: "carousels-made", says: /^(?:which|what)\b.*\b(?:my|our) (?:\w+ )?carousels?\b/i, make: () => [step("library_search", "Find your carousels", { source: "carousel" })] },

  // Pictures and social posts
  { id: "carousel", says: /\bcarousels?\b/i, not: /^(what|which|how|why|should|is|are)\b/i, make: (p) => {
    const url = urlIn(p.text), video = /youtu\.?be/i.test(url), slides = number(p.text, /\b(\d{1,2})[- ]slides?\b/i);
    const topic = url ? "" : p.subject;
    if (!url && !topic) return { ask: "What should the carousel be about? You can also give me a page or a YouTube video." };
    return [step("create_carousel", `Make the carousel${topic ? ` about ${topic}` : ""}`, unquoted({ topic, url: video ? "" : url, youtube_url: video ? url : "", slides: slides ? Math.min(10, Math.max(3, slides)) : undefined, ratio: /\b(square|1:1)\b/i.test(p.text) ? "1:1" : /\b(story|stories|9:16)\b/i.test(p.text) ? "9:16" : undefined, paint: /script only|no images|without images/i.test(p.text) ? false : undefined }))];
  } },
  { id: "thumbnails-found", says: /\b(top|best|popular|discover|find|inspiration)\b.*\bthumbnails?\b/i, not: /\b(make|create|design|build)\b/i, make: (p) => (p.subject ? [step("thumbnail_discover", `Find top thumbnails about ${p.subject}`, { keyword: p.subject })] : { ask: "What are the videos about?" }) },
  { id: "thumbnails-made", says: /^(?:which|what)\b.*\b(?:my|our) (?:\w+ )?thumbnails?\b/i, make: () => [step("library_search", "Find your thumbnails", { source: "thumbnail" })] },
  { id: "thumbnail", says: /\bthumbnails?\b/i, not: /^(what|which|how|why|should|is|are)\b/i, make: (p) => {
    const title = QUOTED.exec(p.text)?.[1], topic = p.subject;
    return title || topic ? [step("create_thumbnail", `Make a thumbnail about ${topic || title}`, unquoted({ title: title ?? topic.replace(/^./, (c) => c.toUpperCase()), topic, ratio: /shorts|reel|9:16/i.test(p.text) ? "9:16" : undefined }))] : { ask: "What is the video about, and what should the thumbnail say?" };
  } },

  // Audits
  { id: "audit-run", says: /\b(run|start|do|crawl|new|fresh|give me)\b.*\baudit\b|^(?:please\s+|can you\s+)?audit\b|\baudit (my|our|the) (site|website)\b|\bcrawl (my|our|the) (site|website)\b/i, make: (p) => {
    const domain = site(p), pages = number(p.text, /\b(\d{1,4})\s+pages\b/i);
    if (!domain) return { ask: "Which site should I audit?" };
    const todos = [step("audit_start", `Run a site audit of ${domain}`, unquoted({ domain, preset: /\b(quick|fast|small)\b/i.test(p.text) ? "quick" : /\b(deep|full|thorough)\b/i.test(p.text) ? "deep" : undefined, max_pages: pages ? Math.min(5000, pages) : undefined })), wait("audit_start", "audit", "Wait for the audit to finish")];
    if (/\b(pdf|client report|client-ready)\b/i.test(p.text)) todos.push(step("audit_report_pdf", "Turn it into a client-ready report", ofRun(), "job_wait"));
    if (/\bcsv|spreadsheet\b/i.test(p.text)) todos.push(step("audit_export_csv", "Save it as CSV files", ofRun(), "job_wait"));
    return todos;
  } },
  { id: "audit-list", says: /\b(list|show|past|previous|all)\b.*\baudits\b/i, make: () => [step("audit_runs", "Find your saved audits")] },
  { id: "audit-analysis", says: /\banaly[sz]e\b.*\baudit\b/i, make: () => [step("audit_analyze", "Analyze the audit", ofRun())] },
  { id: "audit-read", says: /\baudit\b/i, not: /^(what is|what's an?|how (do|does)|why|explain)\b/i, make: (p) => [step("audit_report", "Read the audit's issues", ofRun(unquoted({ section: "issues", severity: /\berrors?\b/i.test(p.text) ? "error" : undefined })), has(p, "audit_start") ? "job_wait" : undefined)] },

  // llms.txt
  { id: "llms", says: /\bllms(-full)?\.?txt\b/i, not: /^(what is|what's|why|do i need|should i|explain)\b/i, make: (p) => {
    const domain = site(p);
    if (/\b(refresh|re-?sync|update)\b/i.test(p.text)) return [step("llms_refresh", "Update the saved llms.txt", unquoted({ domain })), wait("llms_refresh", "llms", "Wait for llms.txt to finish")];
    if (/\b(show|read|open)\b|^(?:are|is|which|what|how|does|do)\b/i.test(p.text)) return [step("llms_read", "Read the saved llms.txt", unquoted({ domain }))];
    return domain ? [step("llms_txt_generate", `Write llms.txt for ${domain}`, unquoted({ domain, max_pages: number(p.text, /\b(\d{1,4})\s+pages\b/i) })), wait("llms_txt_generate", "llms", "Wait for llms.txt to finish")] : { ask: "Which site is the llms.txt file for?" };
  } },

  // Writing
  { id: "brief", says: /\bcontent brief\b|\bbrief (for|about|on)\b|\bwrite (me )?a brief\b/i, make: (p) => (p.subject ? [step("content_brief", `Write a content brief about ${p.subject}`, { topic: p.subject })] : { ask: "What should the content brief be about? Give me a topic or a keyword." }) },
  { id: "doc-repurpose", says: /\brepurpose\b|\bturn (?:it|this|that|#\d+|my (?:article|document|draft))\b.*\b(?:linkedin|x|twitter|threads?|posts?|instagram|socials?)\b/i, not: /^(which|what)\b/i, make: (p) => { const q = whichDocument(p), named = ([[/linkedin/i, "linkedin_post"], [/\bthread\b/i, "x_thread"], [/\b(x|twitter)\b(?! thread)/i, "x_post"], [/instagram/i, "instagram_carousel"], [/pinterest/i, "pinterest"], [/bluesky/i, "bluesky"]] as const).filter(([re]) => re.test(p.text)).map(([, id]) => id); return q ? { ask: q } : [step("flow_repurpose", "Turn the document into social posts", ofDocument(p, { formats: named.length ? named : ["linkedin_post", "x_thread"] }))]; } },
  { id: "doc-facts", says: /\bfact[- ]?check\b/i, make: (p) => (whichDocument(p) ? { ask: whichDocument(p) } : [step("flow_factcheck", "Check the document's facts", ofDocument(p))]) },
  { id: "doc-score", says: /\bscore\b.*(?:#\d+|\b(?:document|doc|article|draft|content|it)\b)/i, not: /\b(x|tweet)\b/i, make: (p) => (whichDocument(p) ? { ask: whichDocument(p) } : [step("flow_score", "Score the document", ofDocument(p))]) },
  { id: "doc-links", says: /\badd\b.*\binternal links?\b/i, make: (p) => (whichDocument(p) ? { ask: whichDocument(p) } : [step("flow_add_links", "Add internal links", ofDocument(p))]) },
  { id: "doc-edit", says: /\b(edit|shorten|rewrite|change|improve)\b.*(#\d+|\b(document|doc|article|draft)\b)/i, make: (p) => (whichDocument(p) ? { ask: whichDocument(p) } : [step("flow_edit", "Edit the document", ofDocument(p, { instruction: p.text }))]) },
  { id: "doc-read", says: /\b(open|read|show|summari[sz]e)\b.*(#\d+|\bmy (document|doc|article|draft)\b)/i, make: (p) => (whichDocument(p) ? { ask: whichDocument(p) } : [step("flow_read", "Read the document", ofDocument(p))]) },
  { id: "write", says: /\b(write|draft|create)\b[^.]{0,30}\b(article|blog post|blog|guide|landing page|newsletter|essay)\b/i, not: /\b(outline|headlines?|titles?|hooks?|ideas|checklist)\b/i, make: (p) => (p.subject ? [step("write_content", `Write about ${p.subject}`, { request: p.text, topic: p.subject })] : { ask: "What should I write about? Give me a topic, and who it's for if you know." }) },

  // AI search
  { id: "fan-out", says: /\bfan[- ]?out\b/i, not: /^(what is|what's|explain)\b/i, make: (p) => [p.subject && !EMPTY.test(p.subject) ? step("query_fanout", `Get the fan-out for ${p.subject}`, { action: "get", keyword: p.subject }) : step("query_fanout", "Read your saved fan-out searches", { action: "list" })] },
  { id: "brand-performance", says: /\bbrand performance\b|\bbrand sentiment\b/i, make: (p) => (/\b(run|start|new|check|measure)\b/i.test(p.text) ? [step("brand_performance_start", "Run Brand Performance"), wait("brand_performance_start", "brandperf", "Wait for Brand Performance to finish"), step("brand_performance_report", "Read the report", {}, "job_wait")] : [step("brand_performance_report", "Read the Brand Performance report")]) },
  { id: "ai-checks", says: /\b(recent|last|latest|saved|my)\b.*\b(ai )?visibility (checks?|reports?)\b/i, make: () => [step("ai_visibility_report", "Read your AI visibility checks")] },
  { id: "ai-check-run", says: /\bcheck\b.*\bai visibility\b.*\bkeywords?\b|\bcheck\b.*\bkeywords?\b.*\b(?:ai|chatgpt)\b/i, not: /^(?:what|which|where|why|how)\b/i, make: () => [step("ai_visibility_check", "Check your keywords in AI answers")] },
  { id: "mentions", says: /\b(search|find|show|list)\b.*\bmentions\b/i, make: (p) => [step("mentions_search", "Search your mentions", unquoted({ query: p.subject }))] },
  { id: "ai-compare", says: /\b(compare|against|versus|vs)\b.*\bai visibility\b|\bai visibility\b.*\b(compare|against|versus|vs)\b/i, make: (p) => { const rivals = other(p).slice(0, 4); return rivals.length ? [step("ai_visibility_compare", `Compare your AI visibility with ${rivals.join(", ")}`, { competitors: rivals })] : { ask: "Which competitors should I compare you with? Give me up to four sites." }; } },
  { id: "ai-answers", says: /\b(say|says|said|think|answer|answers|tell|recommend)\b.*\b(about|for|when)\b|\b(compare|ask)\b.*\b(chatgpt|gemini|claude|perplexity|ai (mode|answers|assistants?))\b/i, not: /\b(competitors?|knowledge base|my (site|pages?) say|instead of)\b|^(what|how) (should|can|do) i\b/i, make: (p) => {
    const named = ([["chatgpt", /chatgpt/i], ["gemini", /gemini/i], ["claude", /claude/i], ["perplexity", /perplexity/i], ["google_ai_mode", /ai mode/i]] as const).filter(([, re]) => re.test(p.text)).map(([id]) => id);
    if (!named.length && !/\bai\b|assistants?/i.test(p.text)) return null;
    const about = /\babout\s+([^\s:,?]+)/i.exec(p.text)?.[1] ?? "", domain = sitesIn(about)[0] ?? (/\b(my|our) (brand|site|website|business)\b/i.test(p.text) ? p.site : ""), question = QUOTED.exec(p.text)?.[1];
    const prompt = question ?? (domain ? `What is ${domain}, and would you recommend it?` : p.subject ? `${p.subject.replace(/^./, (c) => c.toUpperCase())}${/\?$/.test(p.subject) ? "" : ": what would you recommend?"}` : "");
    return prompt ? [step("ai_responses", `Ask ${named.length && named.length < 5 ? `${named.length} assistant${named.length === 1 ? "" : "s"}` : "all five assistants"} about ${domain || p.subject || "your question"}`, unquoted({ prompt: prompt.slice(0, 500), providers: named.length && named.length < 5 ? named : undefined }))] : { ask: "What should I ask them? Give me a question or a topic." };
  } },
  { id: "ai-visibility", says: /\bai (visibility|search)\b|\bvisible\b.*\b(ai|chatgpt)\b|\b(which|what) prompts\b.*\b(my|our)\b|\bai assistants? recommend\b|\bshare of voice\b/i, not: /^(what is|what's|explain|how (can|do|should) i)\b|^(?:its|their)\b/i, make: (p) => [step("ai_visibility", "Measure your AI visibility", unquoted({ domain: site(p) }))] },
  { id: "prompts", says: /\bprompts?\b.*\b(about|for|on|research)\b|\bprompt research\b/i, not: /^(what is|write)\b|\bthese prompts\b/i, make: (p) => (p.subject ? [step("prompt_research", `Find AI prompts about ${p.subject}`, { topic: p.subject })] : { ask: "What topic should I find prompts for?" }) },

  // Indexing
  { id: "why-not-indexed", says: /\bindex(ed|ing)?\b/i, not: /^(what is|what does|how (does|do) (google|search))\b|\bx index\b/i, make: (p) => {
    const url = urlIn(p.text) || pathIn(p.text);
    if (url) return [step("indexation_diagnose", `Find out why ${url} isn't indexed`, { url })];
    if (/\bhow many\b|\bcoverage\b/i.test(p.text)) return [step("indexation", "Read your indexing coverage", { status: "not_indexed" })];
    // Asking Google uses some of the day's limit, so it's only for a request to find or check them.
    return [step("indexation", "Find the pages that may not be indexed", { status: "not_indexed", limit: 20 }), ...(/^(?:which|check|inspect|find|list)\b|\bask google\b/i.test(p.text) ? [step("indexation_inspect", "Ask Google about the likeliest ones", {}, "indexation")] : [])];
  } },

  // Links, competitors and search results
  { id: "autolink", says: /\binternal links?\b/i, not: /^(what|why|how (many|do))\b/i, make: (p) => (urlIn(p.text) ? [step("internal_links_autolink", "Suggest links for that page", { url: urlIn(p.text) })] : [step("internal_links_start", "Check your internal links"), wait("internal_links_start", "internal_links", "Wait for the check to finish")]) },
  { id: "backlink-gap", says: /\bbacklinks? gap\b|\blinks? to (my )?(competitors?|rivals)\b|\blinks? to\b.*\bbut not\b|\bbacklinks?\b.*\b(they|competitors?)\b/i, make: (p) => (other(p).length ? [step("backlinks_gap", `Find sites that link to ${other(p).join(", ")} but not you`, { competitors: other(p) })] : { ask: "Which competitor sites should I check?" }) },
  { id: "backlink-list", says: /\b(list|show|toxic|lost|new|broken|anchors?|referring)\b.*\b(back)?links?\b/i, make: (p) => [step("backlinks_list", "List the backlinks", unquoted({ target: site(p), filter: (["toxic", "lost", "new", "broken"] as const).find((f) => new RegExp(`\\b${f}\\b`, "i").test(p.text)), view: /anchors?/i.test(p.text) ? "anchors" : /referring/i.test(p.text) ? "referring_domains" : undefined }))] },
  { id: "backlinks", says: /\bbacklinks?\b/i, not: /^(what (is|are)|how (do|can) i|why)\b/i, make: (p) => [step("backlinks_overview", "Read the backlink profile", unquoted({ domain: site(p) }))] },
  { id: "keyword-gap", says: /\b(keyword|content) gaps?\b|\bkeywords?\b.*\b(they|competitors?|rivals?)\b.*\b(rank|have)\b/i, make: (p) => (other(p).length ? [step("domain_keyword_gap", `Find keywords ${other(p).join(", ")} rank for and you don't`, { competitors: other(p).slice(0, 4), quadrant: "missing" })] : { ask: "Which competitors should I compare you with? Give me up to four sites." }) },
  { id: "compare-sites", says: /\b(compare|versus|vs|against)\b/i, make: (p) => { const all = sitesIn(p.text); return all.length > 1 ? [step("domain_compare", `Compare ${all.slice(0, 5).join(", ")}`, { domains: all.slice(0, 5) })] : all.length === 1 && all[0] !== p.site && p.site ? [step("domain_compare", `Compare ${p.site} and ${all[0]}`, { domains: [p.site, all[0]] })] : null; } },
  { id: "competitors", says: /\b(who are|find|list|show)\b.*\bcompetitors\b/i, make: (p) => [step("domain_keywords", "Find your search competitors", unquoted({ domain: site(p), view: "competitors" }))] },
  { id: "competitor", says: /\b(analy[sz]e|research|overview|look at|check|how (is|does)|tell me about)\b/i, make: (p) => (other(p).length && !urlIn(p.text) ? [step("domain_overview", `Look at ${other(p)[0]}`, { domain: other(p)[0] })] : null) },
  { id: "serp", says: /\bserps?\b|\bwho ranks?\b|\b(top|search) results\b|\bwho'?s ranking\b/i, not: /^(what is|what's|explain)\b/i, make: (p) => (p.subject ? [step("serp_analyzer", `See who ranks for ${p.subject}`, unquoted({ keyword: p.subject, engine: (["bing", "youtube", "amazon", "yahoo"] as const).find((e) => new RegExp(e, "i").test(p.text)) }))] : { ask: "Which keyword should I check?" }) },

  // Search Console and Analytics
  { id: "cannibalization", says: /\bcannibali[sz]/i, not: /^(what is|what's|explain)\b/i, make: () => [step("gsc_cannibalization", "Find keywords your pages compete for")] },
  { id: "hourly", says: /\b(hourly|last 24 hours|past day|right now|today'?s (traffic|clicks))\b/i, not: /trend|news/i, make: () => [step("gsc_hourly", "Read the last 24 hours", { range: "24h" })] },
  { id: "gsc-refresh", says: /\b(refresh|re-?sync|update)\b.*\b(search console|gsc)\b(?! data)/i, make: () => [step("gsc_refresh", "Refresh Search Console")] },
  { id: "trends-own", says: /\bwhat changed\b.*\btraffic\b|\bdrop in (?:clicks|traffic)\b|\b(losing|lost|lose|declin\w*|dropp\w*|falling|fell|down|rising|growing|climbing|gaining|gained)\b.*\b(keywords?|queries|clicks|traffic|pages?|search console)\b|\b(keywords?|queries|clicks|traffic|pages?)\b.*\b(losing|lost|declin\w*|dropp\w*|falling|fell|down|rising|growing|climbing|gaining)\b|\bpages?\b.*\b(refresh|update)\b.*\bfirst\b/i, not: /\bbacklinks?\b|^how do i\b/i, make: () => [step("gsc_search_trends", "Compare the last 28 days with the 28 before", { limit: 30 })] },
  { id: "strikers", says: /\bstrik(er|ers|ing)\b|\bquick wins?\b|\beasy wins?\b|\b(nearly|almost) (at )?(the top|first|number one|#1)\b/i, make: () => [step("gsc_strikers", "Find keywords close to first place", { limit: 20 })] },
  { id: "more-clicks", says: /\bmore clicks\b|\b(low|improve|better|poor)\b.*\b(ctr|click-through)\b/i, not: /^(how (do|can)|what is)\b/i, make: () => [step("gsc_get_more_clicks", "Find pages that should get more clicks", { limit: 20 })] },
  { id: "rank-higher", says: /\brank(ing)? higher\b|\bpage (two|2)\b|\bpositions? 1[1-9]\b/i, not: /^(how (do|can)|what)\b/i, make: () => [step("gsc_rank_higher", "Find keywords to move up", { limit: 20 })] },
  { id: "analytics", says: /\b(analytics|ga4|sessions|visitors|visits)\b|\bsocial platforms send\b|\btraffic\b.*\b(from|chatgpt|ai assistants|social|referrals?)\b/i, not: /\b(connected|set up|working|configured)\b|search analytics|^(what is|how do i (connect|set up))\b/i, make: (p) => other(p).length ? null : [step("ga_traffic", "Read Google Analytics", unquoted({ view: /\bai\b|chatgpt/i.test(p.text) ? "ai" : /social/i.test(p.text) ? "social" : /referral/i.test(p.text) ? "referral" : /channels?/i.test(p.text) ? "channels" : undefined, range: days(p.text) }))] },
  { id: "performance", says: /\b(how (is|are|am|has)|what(?:'s| is| are| were)|show|give me|summari[sz]e|check|list)\b.*\b(my|our|the site|site'?s|example\.com)\b.*\b(doing|performing|performance|clicks|impressions|rankings?|search traffic|top (keywords|queries|pages)|search console|traffic)\b|\btop (keywords|queries)\b|\bsearch performance\b|\bsearch console (data|numbers|performance|report)\b/i, not: /\bindex|knowledge base\b/i, make: (p) => [step("gsc_analytics", "Read Search Console", unquoted({ range: days(p.text), dimension: /countr/i.test(p.text) ? "countries" : /devices?|mobile/i.test(p.text) ? "devices" : undefined }))] },
  { id: "insights", says: /\b(insights|opportunities|what should i (work on|focus on|look into next)|worth improving)\b/i, not: /\bbacklinks?\b/i, make: () => [step("gsc_strikers", "Find your best opportunities", { limit: 10 })] },

  // Keyword research
  { id: "keywords", says: /\bkeywords?\b.*\b(ideas|research|for|about|around)\b|\b(research|find|suggest|get)\b.*\bkeywords?\b|\bquestions people ask\b|\bsearch volumes?\b/i, not: /^(what is|what's|how (do|does))\b/i, make: (p) => (p.subject ? [step("keyword_research", `Find keywords about ${p.subject}`, unquoted({ seed: p.subject, source: /\bbing\b/i.test(p.text) ? "bing" : /\bamazon\b/i.test(p.text) ? "amazon" : "google", match: /\bquestions?\b/i.test(p.text) ? "questions" : undefined }))] : { ask: "What should the keywords be about?" }) },

  // Knowledge base and Brand Voice
  { id: "kb-sync", says: /\b(sync|update|rebuild|refresh|build)\b.*\bknowledge base\b/i, make: () => [step("kb_sync", "Sync the knowledge base"), wait("kb_sync", "kb", "Wait for the sync to finish")] },
  { id: "kb-status", says: /\bknowledge base\b.*\b(status|up to date|synced|pages)\b|\b(status|how many)\b.*\bknowledge base\b/i, make: () => [step("kb_status", "Check the knowledge base")] },
  { id: "kb-search", says: /\bwhat (does|do) (my|our) (site|website|pages?) say\b|\b(search|find in|look in)\b.*\bknowledge base\b|\bdo we have (a page|anything|an article)\b/i, make: (p) => (p.subject ? [step("search_knowledge_base", `Search your pages for ${p.subject}`, { query: p.subject })] : { ask: "What should I look for in your pages?" }) },
  { id: "voice-build", says: /\b(build|create|extract|rebuild)\b.*\bbrand voice\b/i, make: () => [step("brand_voice_build", "Build the Brand Voice")] },
  { id: "voice-check", says: /\b(robotic|banned|blocked) words?\b|\bsounds? (like ai|robotic)\b/i, make: (p) => { const text = QUOTED.exec(p.text)?.[1] ?? /:\s*([\s\S]{12,})$/.exec(p.text)?.[1]; return text ? [step("brand_lint", "Check for robotic words", { text })] : { ask: "Paste the text you'd like me to check." }; } },
  { id: "voice-read", says: /\bbrand voice\b/i, not: /^(how do i|what is a)\b/i, make: () => [step("brand_voice_read", "Read your Brand Voice")] },

  // Trends and the web
  { id: "trend-plan", says: /\bcontent plan\b/i, make: (p) => (p.subject ? [step("trend_to_plan", `Make a content plan about ${p.subject}`, { topic: p.subject })] : { ask: "What topic is the content plan for?" }) },
  { id: "trend-explore", says: /\binterest (in|over time)\b|\bgoogle trends (for|on)\b|\btrend(s)? (for|of)\b|\bexplore the trend\b/i, make: (p) => {
    const keyword = tidySubject(/\binterest in\s+(.+?)(?:\s+(?:over|in|during|for|since|this|changed|has)\b.*)?$/i.exec(p.text.replace(/[?.!]+$/, ""))?.[1] ?? p.subject);
    return keyword ? [step("trends_explore", `See how interest in ${keyword} has changed`, unquoted({ keyword, range: /\b(5|five) years\b/i.test(p.text) ? "past_5_years" : /\bweek\b/i.test(p.text) ? "past_7_days" : /\b(month|30 days)\b/i.test(p.text) ? "past_30_days" : undefined }))] : { ask: "Which search term should I check?" };
  } },
  { id: "youtube", says: /\byoutube\b.*\b(trend\w*|videos?|popular)\b|\b(trending|popular)\b.*\byoutube\b/i, make: (p) => [step("trends_youtube", "Look at YouTube", unquoted({ query: p.subject }))] },
  { id: "news", says: /\bnews\b/i, not: /\bnewsletter|feeds?\b/i, make: (p) => [p.subject ? step("trends_news", `Find news about ${p.subject}`, { query: p.subject, period: /week/i.test(p.text) ? "week" : /month/i.test(p.text) ? "month" : "today" }) : step("trends_now", "See what's trending now")] },
  { id: "feeds", says: /\b(rss|my feeds?)\b/i, make: () => [step("rss_read", "Read your feeds")] },
  { id: "web", says: /\bsearch the web\b|\blook (it |this )?up online\b|\bgoogle (it|this)\b/i, make: (p) => [step("web_search", "Search the web", { query: /\bmy (niche|industry)\b/i.test(p.text) ? "outdoor gear trends this week" : p.subject || tidySubject(p.text.replace(/.*\b(search the web|look (it |this )?up online)\b/i, "").replace(/^\s*(for|about)\s+/i, "")) || "outdoor gear trends" })] },
  { id: "trending", says: /\btrending\b|\btrends? (now|today|right now)\b/i, make: () => [step("trends_now", "See what's trending now")] },

  // X. Nothing here posts anything.
  { id: "x-score", says: /\bscore\b.*\b(x|tweet|post|draft)\b/i, make: (p) => { const text = QUOTED.exec(p.text)?.[1] ?? /:\s*([\s\S]{8,})$/.exec(p.text)?.[1]; return text ? [step("x_score_draft", "Score the draft", { text })] : { ask: "Paste the post you'd like me to score." }; } },
  { id: "x-drafts", says: /\b(my|show|list)\b.*\b(x )?drafts\b/i, make: () => [step("x_list_drafts", "Read your X drafts")] },
  { id: "x-mine", says: /\b(my|our)\b.*\b(best|top|recent|last)?\s*(x |twitter )?(posts|tweets)\b.*\b(do|did|perform\w*|best|views|likes|week|month)\b|\b(best|top|recent) (x )?(posts|tweets)\b/i, make: (p) => [step("x_my_posts", "Read your X posts", { order: /best|top|views|well/i.test(p.text) ? "views" : "recent" })] },
  { id: "x-ideas-own", says: /\bwhat should @\w+ post\b|\bwhich of (?:my|our) x ideas\b/i, make: () => [step("x_ideas", "Read your X post ideas", { action: "list" })] },
  { id: "x-account", says: /(^|\s)@[a-z0-9_]{1,30}\b/i, not: /\b(?:write|draft|x index|writing rules|track|pictures|templates?|ideas)\b/i, make: (p) => p.xOff ? (/\b(posts?|posted|posting|tweets?|tweeted|account|profile|says?|said|saying|read)\b/i.test(p.text) ? X_OFF : null) : [step("x_account_posts", "Read that account's posts", { handle: /@([a-z0-9_]{1,30})/i.exec(p.text)![1] })] },
  { id: "x-search", says: /\bsearch (x|twitter)\b|\bon (x|twitter) (right now|today)\b/i, make: (p) => (p.xOff ? X_OFF : p.subject ? [step("x_search", `Search X for ${p.subject}`, { query: p.subject })] : { ask: "What should I search X for?" }) },
  { id: "x-ideas", says: /\b(what should i post|post ideas|ideas (for|to) post)\b/i, not: /\btrack\b/i, make: () => [step("x_ideas", "Read your X post ideas", { action: "list" })] },

  // The Library and the app itself
  { id: "library", says: /\b(find|show|list|search|open|where (is|are)|what'?s in)\b.*\b(library|files?|csvs?|spreadsheets?|pdfs?)\b/i, make: (p) => [step("library_search", "Search your Library", unquoted({ kind: /\bpdfs?\b/i.test(p.text) ? "pdf" : /csv|spreadsheet/i.test(p.text) ? "csv" : undefined, q: QUOTED.exec(p.text)?.[1] }))] },
  { id: "app-status", says: /\bapp status\b|\b(is|are|isn'?t|aren'?t|why)\b.*\b(connected|set up|configured|working|not working)\b|\bwhat'?s connected\b/i, make: () => [step("app_status", "Check what's connected")] },
  { id: "app-guide", says: /\bwhat'?s new in ranknestai\b|\bwhere (do|can|is|are|would)\b.*\b(i|the|my|settings?|page|find|add|change|see)\b|\bhow (do|can) i (connect|set up|add|change|turn|back ?up|restore|find|update)\b/i, make: (p) => [step("app_guide", "Find it in the app", { question: p.text.slice(0, 200) })] },
];

/** Every way of matching a request, for tests and the guide. */
export const JOB_IDS = RULES.map((r) => r.id);

/** Works out the steps for a request. There are none when it only needs an answer. */
export function jobFor(asked: string, place: Place): Job {
  // Data in a button's prompt is set aside before any rule sees it, so it never chooses a job.
  const handoff = handoffIn(asked), w = handoff?.write;
  if (!handoff) return jobIn(asked, place);
  // A new article uses the app's own writing tool, which asks before each step that costs something and makes an AI Flow
  // document. Its request leaves out the page to link to, because the tool never links to a page named there. The format is
  // set so that a search such as "linkedin post ideas" can't change it.
  if (w?.writes === "article") return { handoff, todos: [step("write_content", `Write about ${articleAbout(w)}`, { request: asked.replace(/\n+Link to my page https?:\/\/\S+ where it fits\.(?=\n|$)/, ""), topic: articleAbout(w), format: "blog post" })] };
  return w || handoff.file || asksAboutRow(handoff) ? { handoff, todos: [] } : { ...jobIn(handoff.ask, place, handoff.subject), handoff };
}

/** The steps for the user's own words. `about` is what "this" means, from the data they were sent with. */
function jobIn(asked: string, place: Place, about = ""): Job {
  const todos: Todo[] = [];
  // "Write the article from it" means what the user asked about last.
  let subject = about ? about : /\b(it|that|this|them|the (article|brief|topic|carousel|same))\b/i.test(asked) && !subjectIn(asked) ? ([...place.earlier].reverse().flatMap((q) => partsOf(q).map(subjectIn)).find(Boolean) ?? "") : "";
  // Notes and reminders are kept as the user wrote them, so they're never split.
  if (NO_TOOLS.test(asked)) return { todos };
  const { words, pasted } = pastedIn(asked), whole = !!pasted || /\bremind me\b|^(?:please\s+)?remember\b|\bplan my (week|days?)\b/i.test(asked);
  for (const text of whole ? [asked] : partsOf(asked)) {
    const said = subjectIn(text);
    // "The keyword below" means the data it came with.
    subject = said && !(about && /\bbelow$/i.test(said)) ? said : subject;
    // Quotes, page addresses, pasted text and anything the user said not to do never choose a job.
    const own = (pasted ? words : text).replace(/[“"][^”"\n]*[”"]/g, " ").replace(/https?:\/\/[^\s<>]+|(?<=^|\s)\/[a-z0-9][\w/.-]*/gi, " ").replace(NOT_THIS, " ").trim();
    for (const rule of RULES) {
      if (!rule.says.test(own) || rule.not?.test(own)) continue;
      const made = rule.make({ ...place, text, subject, so: todos });
      if (!made) continue;
      if ("ask" in made) return { todos, ask: made.ask };
      // A part that needs a step already in the list, such as a PDF of the audit, doesn't add it twice.
      todos.push(...made.filter((t) => t.tool === "job_wait" || !todos.some((x) => x.tool === t.tool && JSON.stringify(x.args(() => undefined)) === JSON.stringify(t.args(() => undefined)))));
      break;
    }
  }
  return { todos };
}

/**
 * Changes a plan as the user asked: "skip the PDF", "remove step 2", "only the audit", "add a CSV" or "only 20
 * pages". Returns null if the notes don't say what to change.
 */
export function changed(todos: Todo[], notes: string, place: Place): Todo[] | null {
  let out = [...todos], did = false;
  const words = (t: Todo) => `${t.title} ${t.tool.replace(/_/g, " ")}`.toLowerCase();
  const about = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(the|and|skip|remove|without|don|not|drop|leave|out|only|just|step|steps|please|any|run|make|with|for|you|need|want)$/.test(w)).map((w) => w.replace(/s$/, ""));
  for (const part of notes.split(/[,;.\n]|\b(?:and|but|then)\b/i).map((s) => s.trim()).filter(Boolean)) {
    const pages = number(part, /\b(\d{1,4})\s+pages\b/i), audit = out.findIndex((t) => t.tool === "audit_start");
    if (pages && audit >= 0) { const was = out[audit]; out[audit] = { ...was, title: `${was.title.replace(/ \(up to.*\)$/, "")} (up to ${pages} pages)`, args: (r) => ({ ...was.args(r), max_pages: Math.min(5000, pages) }) }; did = true; continue; }
    const listed = [...part.matchAll(/\bsteps?\s+(\d+)|\b(\d+)(?:st|nd|rd|th)\s+step/gi)].map((m) => Number(m[1] ?? m[2]) - 1).filter((i) => todos[i]);
    const wanted = about(part), matches = (t: Todo) => (listed.length ? listed.some((i) => todos[i].tool === t.tool && todos[i].title === t.title) : wanted.some((w) => words(t).includes(w)));
    if (/\b(skip|remove|without|no|don'?t|drop|leave out|not)\b/i.test(part)) {
      const left = out.filter((t) => !matches(t));
      if (left.length < out.length) { out = left; did = true; }
    } else if (/\b(only|just)\b/i.test(part)) {
      const keep = out.filter(matches);
      if (keep.length) { const need = new Set(keep.flatMap((t) => [t.needs, t.needs === "job_wait" ? out.find((x) => x.tool === "job_wait")?.needs : undefined])); out = out.filter((t) => keep.includes(t) || need.has(t.tool)); did = true; }
    } else {
      const more = jobFor(part, { ...place, earlier: [] });
      const added = /\b(csv|spreadsheet)\b/i.test(part) && out.some((t) => t.tool === "audit_start") ? [step("audit_export_csv", "Save the audit as CSV files", ofRun(), "job_wait")] : more.ask ? [] : more.todos;
      const fresh = added.filter((t) => !out.some((x) => x.tool === t.tool));
      if (fresh.length) { out = [...out, ...fresh]; did = true; }
    }
  }
  // A step can't run without the one it needs, so that goes too.
  for (let before = -1; before !== out.length;) { before = out.length; out = out.filter((t) => !t.needs || out.some((x) => x.tool === t.needs)); }
  return did && out.length ? out : null;
}
