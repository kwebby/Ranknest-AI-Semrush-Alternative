/**
 * Every AI task in the app, in one table. Each is recognised by a sentence in its system prompt, and the first
 * match answers. Anything else gets a general reply in the format asked for, at the bottom of this file.
 *
 * To add a task: copy a sentence from its system prompt that won't change, add a row here, write its reply in
 * replies-search.ts or replies-content.ts, and test it in __tests__/tasks.test.ts with the app's own reader.
 */
import { fromSchema, fromShape, general } from "./shapes";
import * as ideas from "./content-ideas";
import * as content from "./replies-content";
import { reviewReply } from "./review-replies";
import { snippet } from "./snippets";
import { xIdeas, xPost } from "./x-posts";
import * as search from "./replies-search";
import { tidySubject } from "./topics";
import { applyNotes, asked, clearer, continued, factsIn, linkDocument, longer, outline, shorter, social, written } from "./writing";
import { imagesOf, textOf, type ChatBody } from "./wire";

export interface Ask { system: string; user: string; images: string[]; body: ChatBody }
export interface Task {
  id: string;
  /** What it does, in plain words. */
  what: string;
  /** The app file that sends it. */
  from: string;
  /** A sentence from its system prompt, or two that must both be there. */
  says: string | string[];
  /** Text is sent as it is. Anything else is sent as JSON. */
  reply: (ask: Ask) => unknown;
}

const topicLine = (user: string): string => search.at(user, /^TOPIC(?: \/ TARGET KEYWORD)?: (.+)$/m);
/** The passage an editor button works on, without the hints the app adds after it. */
const passage = (user: string): string => user.replace(/\n\nCONTEXT \(keep in mind\):[\s\S]*$/, "").trim();
const editor = "You are an in-editor writing assistant.";

export const TASKS: Task[] = [
  // AI Flow
  { id: "flow-request", what: "Works out the subject and format of a writing request", from: "lib/flow/generate.ts", says: "Classify a content request.", reply: (a) => content.classified(a.user) },
  { id: "flow-chat", what: "Chooses what AI Flow's side panel should do", from: "app/api/flow/agent/route.ts", says: "You are the router for an AI content studio", reply: (a) => content.flowRoute(a.user) },
  { id: "flow-research", what: "Sums up research: subtopics, terms, questions and gaps", from: "lib/flow/research.ts", says: "Synthesize research into a tight brief.", reply: (a) => content.researchBrief(a.user) },
  { id: "flow-sections", what: "Lists the sections for an outline card", from: "lib/flow/generate.ts", says: "You are an SEO content strategist. Output strictly valid JSON.", reply: (a) => content.flowOutline(a.user) },
  { id: "flow-outline", what: "Writes or changes an outline for you to approve", from: "lib/flow/generate.ts", says: "You are a senior content strategist planning a piece for this brand", reply: (a) => outline(a.user, topicLine(a.user)) },
  { id: "flow-draft", what: "Writes or changes an article or post in any format", from: "lib/flow/generate.ts", says: "You are an expert content writer. Write publication-ready content", reply: (a) => written(a.user, topicLine(a.user)) },
  { id: "flow-repurpose", what: "Turns a document into a post for each platform", from: "lib/flow/generate.ts", says: "You repurpose existing content into a new format", reply: (a) => { const [head, ...source] = a.user.split("SOURCE CONTENT:\n"); return social(search.at(head, /Repurpose the source below for ([^\n]+?)\.?\n/) || search.at(head, /Format "([^"]+)"/), factsIn(source.join("SOURCE CONTENT:\n")), Number(/≤(\d+) chars/.exec(head)?.[1]) || null); } },
  { id: "flow-edit", what: "Edits a whole document as you ask, and keeps its links", from: "lib/flow/generate.ts", says: "You edit an existing document in clean GitHub-flavored Markdown", reply: (a) => applyNotes(/<draft>\n([\s\S]*?)\n<\/draft>/.exec(a.user)?.[1] ?? /<document>\n([\s\S]*?)\n<\/document>/.exec(a.user)?.[1] ?? "", search.at(a.user, /CHANGES THE \w+ ASKED FOR \(apply them\): ([\s\S]+)$/) || search.at(a.user, /INSTRUCTION \(the user's own words\): ([\s\S]+?)\n\n/)) },
  { id: "flow-links", what: "Adds internal links without changing any words", from: "lib/flow/generate.ts", says: "You add internal links to a finished Markdown document.", reply: (a) => linkDocument(/<document>\n([\s\S]*)\n<\/document>/.exec(a.user)?.[1] ?? "", [...a.user.split("<document>")[0].matchAll(/^- (\S+) — (.+)$/gm)].map((m) => ({ url: m[1], title: m[2] }))) },
  { id: "flow-claims", what: "Finds the claims to fact-check", from: "lib/flow/factcheck.ts", says: "You extract the specific, checkable factual claims", reply: (a) => content.claims(a.user) },
  { id: "flow-verdict", what: "Checks one claim against its sources", from: "lib/flow/factcheck.ts", says: "You fact-check ONE claim against web evidence.", reply: (a) => content.verdict(a.user) },
  { id: "editor-continue", what: "Editor: continue writing", from: "app/api/flow/write/route.ts", says: [editor, "Continue the user's text naturally."], reply: (a) => continued(/Text so far:\n"""([\s\S]*)"""/.exec(a.user)?.[1] ?? a.user) },
  { id: "editor-rewrite", what: "Editor: rewrite", from: "app/api/flow/write/route.ts", says: [editor, "Rewrite the passage"], reply: (a) => clearer(passage(a.user)) },
  { id: "editor-expand", what: "Editor: expand", from: "app/api/flow/write/route.ts", says: [editor, "Expand the passage"], reply: (a) => longer(passage(a.user)) },
  { id: "editor-shorten", what: "Editor: shorten", from: "app/api/flow/write/route.ts", says: [editor, "Tighten the passage"], reply: (a) => shorter(passage(a.user)) },
  { id: "editor-ask", what: "Editor: write what you ask for", from: "app/api/flow/write/route.ts", says: editor, reply: (a) => asked(a.user) },

  // Carousels, Brand Voice and trends
  { id: "carousel", what: "Writes a carousel's slides", from: "lib/carousels/script.ts", says: "scroll-stopping carousel scripts", reply: (a) => content.carousel(a.user) },
  { id: "carousel-changes", what: "Changes a carousel's slides as you ask", from: "lib/carousels/script.ts", says: "You revise carousel scripts exactly as the client asks.", reply: (a) => content.carouselRevised(a.user) },
  { id: "carousel-template", what: "Turns your slide images into a template", from: "lib/carousels/ingest.ts", says: "cataloging an Instagram carousel into a reusable design template", reply: (a) => content.carouselTemplate(a.user, a.images) },
  { id: "brand-voice", what: "Builds a Brand Voice from a site", from: "lib/brand/voice.ts", says: "You reverse-engineer a brand's identity", reply: (a) => content.brandVoice(a.user) },
  { id: "trend-plan", what: "Turns a trend into a content plan", from: "lib/trends/analyze.ts", says: "You are a senior content strategist for brands and creators.", reply: (a) => content.trendPlan(a.user) },
  { id: "llms-summary", what: "Writes the summary in llms.txt", from: "lib/llms/ai.ts", says: "You write concise, factual llms.txt metadata.", reply: (a) => content.llmsSummary(a.user) },
  { id: "memory", what: "Finds facts worth remembering in a chat", from: "lib/ai/memory.ts", says: "You extract durable, user-specific facts", reply: (a) => content.memories(a.user) },

  // SEO
  { id: "keywords", what: "Suggests related keywords", from: "lib/keywords/expand.ts", says: "You are an expert SEO keyword researcher.", reply: (a) => search.expandKeywords(a.user) },
  { id: "serp-overview", what: "Explains a results page", from: "lib/serp/analyze.ts", says: "Be specific and grounded in the actual results.", reply: (a) => (a.user.includes('"topicIdeas"') ? search.serpTopics(a.user) : a.user.includes('"social": [') ? search.serpSocial(a.user) : search.serpOverview(a.user)) },
  { id: "backlinks", what: "Reviews a backlink profile and suggests what to do", from: "lib/backlinks/analyze.ts", says: "You are a senior SEO link-building strategist.", reply: (a) => (a.user.includes('"opportunities"') ? search.linkActions(a.user) : search.linkVerdict(a.user)) },
  { id: "autolink", what: "Chooses internal links for a paragraph", from: "lib/internal-links/autolink.ts", says: ["You are an SEO internal-linking assistant.", "candidate page"], reply: (a) => search.autolinks(a.user, a.system) },
  { id: "inlinks", what: "Finds links to a page that needs more", from: "lib/internal-links/autolink.ts", says: "The TARGET page has too few internal links", reply: (a) => search.inlinks(a.user) },
  { id: "audit-seo", what: "Sums up an audit and what to fix first", from: "lib/audit/analysis.ts", says: "You are a senior technical SEO auditor.", reply: (a) => search.auditSeo(a.user) },
  { id: "audit-geo", what: "Sums up how ready a site is for AI search", from: "lib/audit/analysis.ts", says: "specialist. Judge how ready this site is to be cited", reply: (a) => search.auditGeo(a.user) },
  { id: "audit-snippet", what: "Writes custom JavaScript for an audit", from: "lib/audit/snippet-ai.ts", says: "You write ONE JavaScript snippet for the RanknestAI site-audit crawler.", reply: (a) => snippet(a.user) },
  { id: "report", what: "Writes a client's audit report", from: "lib/reports/audit/narrative.ts", says: "You write the narrative of a client-facing website audit report", reply: (a) => content.reportStory(a.user) },
  { id: "indexation", what: "Explains why a page isn't indexed", from: "lib/gsc/indexation-ai.ts", says: "explain why a page is likely not indexed", reply: (a) => search.whyNotIndexed(a.user) },
  { id: "insights", what: "Writes the lines on the dashboard's insight cards", from: "lib/gsc/insights/narrate.ts", says: "Search Console insight cards on its dashboard.", reply: (a) => search.insightLines(a.user) },

  // AI search
  { id: "prompts", what: "Suggests what people ask AI assistants", from: "lib/geo/prompt-gen.ts", says: "You are a Generative Engine Optimization (GEO) researcher.", reply: (a) => search.promptIdeas(a.user, a.system) },
  { id: "fanout-predict", what: "Predicts Google AI Mode's searches", from: "lib/geo/fanout/answers.ts", says: "You predict query fan-out", reply: (a) => search.predictFanout(a.user) },
  { id: "fanout-plan", what: "Groups fan-out searches into content to write", from: "lib/geo/fanout/opportunities.ts", says: "Below are the fan-out queries this site does not answer well yet", reply: (a) => ideas.fanoutGroups(a.user) },
  { id: "fanout-merge", what: "Merges several lists of content ideas", from: "lib/geo/fanout/opportunities.ts", says: "Below are candidate content opportunities for one website", reply: (a) => ideas.fanoutMerged(a.user) },
  { id: "grounding", what: "Compares your page with the pages AI cites", from: "lib/geo/grounding/compare.ts", says: "You are a content strategist who gets pages cited by AI answer engines", reply: (a) => search.citedPagesReport(a.user) },
  { id: "ai-answers", what: "Compares several assistants' answers", from: "app/api/geo/ai-responses/analyze/route.ts", says: "You compare answers from multiple AI assistants", reply: (a) => search.answersCompared(a.user, a.system) },
  { id: "brand-mood", what: "Brand Performance: how AI describes the brand", from: "lib/geo/brandperf.ts", says: "You are a brand perception analyst.", reply: (a) => search.brandMood(a.user) },
  { id: "brand-rivals", what: "Brand Performance: how AI describes competitors", from: "lib/geo/brandperf.ts", says: "You are a competitive brand analyst.", reply: (a) => search.rivalMood(a.user) },
  { id: "brand-steps", what: "Brand Performance: what to do next", from: "lib/geo/brandperf.ts", says: "Turn a brand's AI-visibility + sentiment picture into", reply: (a) => search.brandSteps(a.user) },

  // X Master
  { id: "x-triage", what: "Decides whether an X Master question needs tools", from: "app/api/x/triage/route.ts", says: "Classify whether answering needs live data or app tools", reply: (a) => content.xNeedsTools(a.user) },
  { id: "x-ideas", what: "Suggests X post ideas", from: "lib/x/ideas.ts", says: "You generate post ideas for one specific X account.", reply: (a) => xIdeas(a.user) },
  { id: "x-compose", what: "Writes an X post, thread or video script", from: "app/api/x/compose/route.ts", says: ["Return STRICT JSON only, no prose, no code fence:", '{"title":"short label"'], reply: (a) => xPost(a.user, a.system) },

  // Local
  { id: "review-reply", what: "Drafts the owner's reply to a Google review", from: "lib/local/reviews/reply.ts", says: "You write the owner's public reply to one Google review of a local business.", reply: (a) => reviewReply(a.user) },

  // Pictures
  { id: "describe", what: "Describes a picture by its size and colours", from: "lib/ai/vision.ts (X Master, AI chat)", says: "You describe ", reply: (a) => content.described(a.images) },
];

export const taskFor = (system: string): Task | undefined => TASKS.find((t) => (Array.isArray(t.says) ? t.says : [t.says]).every((s) => system.includes(s)));

/** The request's system text, and everything else in the order it was said. */
export function askOf(body: ChatBody): Ask {
  const all = body.messages ?? [], isSystem = (r: string) => r === "system" || r === "developer";
  return { body, system: all.filter((m) => isSystem(m.role)).map((m) => textOf(m.content)).join("\n\n"), user: all.filter((m) => !isSystem(m.role)).map((m) => textOf(m.content)).join("\n\n"), images: all.flatMap((m) => imagesOf(m.content)) };
}

export async function answerTask(ask: Ask): Promise<string> {
  const task = taskFor(ask.system);
  if (task) { const out = await task.reply(ask); return typeof out === "string" ? out : JSON.stringify(out); }

  // No task matches: a safe, general reply in the format asked for.
  const format = ask.body.response_format, about = tidySubject(ask.user.slice(0, 300)), all = `${ask.system}\n\n${ask.user}`;
  if (format?.type === "json_schema" && format.json_schema?.schema) return JSON.stringify(fromSchema(format.json_schema.schema as object, about));
  if (format?.type === "json_object" || /\b(only|strict\w*|valid)\b[^.\n]{0,30}\bJSON\b|\bJSON\b[^.\n]{0,20}\bonly\b/i.test(all)) {
    const shaped = fromShape(all, about);
    if (shaped && (format?.type !== "json_object" || !Array.isArray(shaped))) return JSON.stringify(shaped);
    return /JSON array/i.test(all) && format?.type !== "json_object" ? JSON.stringify([general(about)]) : JSON.stringify({ answer: general(about) });
  }
  if (ask.images.length) return content.described(ask.images);
  const one = /exactly one word: ([A-Z]+)(?: or |, )/i.exec(all);
  return one ? one[1] : general(about);
}
