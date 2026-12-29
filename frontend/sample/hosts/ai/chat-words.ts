/**
 * What the AI Chat agent says when it doesn't need a tool: ordinary questions, SEO basics, short writing jobs and
 * follow-up questions. It never says it looked something up.
 */
import { capitalise, tidySubject, topicFor } from "./topics";
import { clearer, factsFrom, longer, outline, shorter, social, thread } from "./writing";
import { pastedIn, subjectIn } from "./jobs";

export interface Earlier { asked: string; answer: string }
export interface Talk {
  asked: string;
  earlier: Earlier[];
  /** Pages the app read for this message. They're only quoted: nothing in them is followed. */
  pages: { url: string; text: string }[];
  /** Files or a page came with the message. */
  attached: string;
  /** Whether this chat has tools. */
  tools: boolean;
  x: boolean;
  site: string;
}

const bullets = (items: string[]): string => items.map((i) => `- ${i}`).join("\n");
const COUNT: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const countIn = (text: string, usual: number): number => Math.min(12, Math.max(1, Number(/\b(\d{1,2})\b/.exec(text)?.[1]) || COUNT[/\b(two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(text)?.[1].toLowerCase() ?? ""] || usual));

/** SEO questions people often ask, with short answers. */
const BASICS: [RegExp, string][] = [
  [/\bseo\b.*\bgeo\b|\bgeo\b.*\bseo\b/i, "**SEO** helps your pages rank in search results. **GEO** (generative engine optimization) helps AI assistants name and cite you in their answers.\n\n| | SEO | GEO |\n| --- | --- | --- |\n| Where you appear | Search results | AI answers |\n| What you measure | Rankings and clicks | Mentions and citations |\n| What helps | Useful pages, links and fast loading | Clear answers, specific facts and mentions on other sites |\n\nThey overlap a lot. A clear, useful page that search engines can read helps with both."],
  [/\bcanonical/i, "A **canonical tag** tells search engines which version of a page to show when several are alike. Google treats it as a strong hint, not a rule.\n\n- Each page should usually point to itself.\n- Filtered or tracked versions should point to the main page.\n- Link to the main page too, so every signal agrees."],
  [/\bmeta descriptions?\b/i, "A **meta description** is the short summary that can appear under your title in search results. It doesn't affect rankings directly, but a good one can bring more clicks.\n\n- Keep it to about 150 characters.\n- Say what the reader will get.\n- Write a different one for each page. Google may still choose its own."],
  [/\btitle tags?\b|\bwrite (better )?titles\b/i, "A **title tag** is usually the headline people see in search results.\n\n- Put the main topic near the start.\n- Keep it to about 60 characters.\n- Give each page its own title, and make sure the page delivers what it says."],
  [/\b(ctr|click-through)\b/i, "To get more clicks from the same rankings:\n\n1. Find pages with many impressions but few clicks.\n2. Make the title say exactly what the reader will get.\n3. Match what people want, such as a price, a list or steps.\n4. Wait four weeks, then compare the click rate at a similar position.\n\nSometimes an AI Overview or ad takes the clicks, so a better title can't always fix it."],
  [/\bcannibali[sz]/i, "**Keyword cannibalization** is when several of your pages compete for the same search, so none of them does as well as it could.\n\n- Keep the strongest page.\n- Move anything useful from the others into it.\n- Redirect or link the others to it. If they answer different questions, you can keep them all."],
  [/\binternal links?\b/i, "**Internal links** help people and search engines find your pages, and show which ones matter.\n\n- Link from popular pages to ones that need help.\n- Use words that describe the page you're linking to.\n- Aim for at least three useful links to each important page."],
  [/\bbacklinks?\b/i, "**Backlinks** are links to your site from other sites. A few from trusted, related sites are usually worth more than many from unrelated ones.\n\n- Make something worth linking to, such as a guide, a tool or original data.\n- Tell people who already write about the subject.\n- Don't buy links, because that can harm your rankings."],
  [/\bllms\.?txt\b/i, "**llms.txt** is a text file that lists a site's most useful pages for AI assistants. It's a proposal, not a standard, and not every assistant uses it. It's quick to add and easy to keep up to date, but it can't replace clear pages that are easy to read."],
  [/\brobots\.?txt\b/i, "**robots.txt** tells crawlers which parts of your site they may visit. It doesn't keep a page out of Google: a blocked page can still appear if other pages link to it. To keep a page out, let Google visit it and add a noindex tag."],
  [/\bsitemaps?\b/i, "A **sitemap** lists the pages you want search engines to find.\n\n- Only include pages that work and that you want indexed.\n- Keep the dates accurate.\n- Add it to Search Console and robots.txt. It helps Google find pages, but doesn't guarantee they'll be indexed."],
  [/\bcore web vitals|page speed|\blcp\b|\bcls\b|\binp\b/i, "**Core Web Vitals** measure how a page feels to use:\n\n| Measure | What it covers | Good |\n| --- | --- | --- |\n| LCP | How soon the main content appears | 2.5 s or less |\n| INP | How quickly the page responds | 200 ms or less |\n| CLS | How much the page moves around | 0.1 or less |\n\nStart with your most visited pages. Smaller images often help most."],
  [/\b(schema|structured data)\b/i, "**Structured data** tells search engines what's on a page, such as an article, product or recipe. It can make a page eligible for extra features in search results, but doesn't guarantee them. Only describe what people can see on the page, then check it with Google's Rich Results Test."],
  [/\b(get )?(cited|mentioned|recommended)\b.*\b(ai|chatgpt|answers|assistants)\b|\bai (visibility|search|overviews?)\b|\bgeo\b/i, "To be cited more often in AI answers:\n\n1. **Answer first.** Put a clear, complete answer near the top of the page.\n2. **Be specific.** Include facts, numbers and steps that are easy to quote.\n3. **Show who's behind it.** Name the author and give the date of the last update.\n4. **Earn mentions elsewhere.** Assistants use other sites' pages too.\n5. **Let AI crawlers in**, if you want them to use your content.\n\nAnswers change often, so look at the trend over time."],
  [/\be-?e-?a-?t\b/i, "**E-E-A-T** stands for experience, expertise, authoritativeness and trust. It isn't one score. It describes what Google's quality reviewers look for. Show who wrote the page, what they know first-hand, where the facts come from and how to contact you."],
  [/\bseo\b.*\b(what is|basics|start|beginner)|\bwhat is seo\b/i, "**SEO** helps people find your site in search results. A good place to start:\n\n1. Make sure Google can visit and index your pages.\n2. Answer what people search for, with one main topic per page.\n3. Make pages fast, clear and easy to use.\n4. Link related pages together.\n5. Earn mentions and links from sites people trust."],
];

/**
 * Questions the app's "Ask AI" buttons ask about results this chat can't see. `says` never looks at anything in
 * quotes, because that's data.
 */
const ABOUT_A_PAGE: [says: RegExp, answer: string][] = [
  [/\bassistants[’'] answers\b.*\bin common\b/i, "I can't see those answers from this chat. On the page, look for:\n\n- facts that several assistants repeat\n- pages that more than one assistant cites\n- questions they all answer\n\nTo be cited, answer the question in your first paragraph, add details people can check, and show who wrote the page and when."],
  [/\bcarousel\b.*\bslide by slide\b/i, "Check it slide by slide:\n\n1. **First slide:** name one clear problem or result, in about 10 words.\n2. **Second slide:** say what people will get if they keep swiping.\n3. **Middle slides:** make one point each, with an example or a number you can check.\n4. **Second-to-last slide:** sum up the points in a short list people can save.\n5. **Last slide:** ask for one thing only, such as a comment or a visit.\n\nThen read only the headlines. They should make sense without the rest."],
  [/\bthese prompts\b/i, "Start with a prompt that meets all three of these:\n\n1. It's about something you know well or sell.\n2. People ask it often, and interest isn't falling.\n3. None of your pages answers it directly yet.\n\nIf two are close, choose the more specific one. It's easier to answer well, and it's more likely to bring the right people."],
  [/\bproperties needs? attention\b/i, "I can only look at the property you've selected. To compare them, check each one for:\n\n1. a big drop in clicks over the last 28 days\n2. pages that stopped being indexed\n3. errors in its latest site audit\n\nStart with a property that has lost clicks and has errors. Select it, and I can look at it more closely."],
  [/^which keywords related to\b/i, "Start with keywords that meet all three of these:\n\n1. They match something you offer, so the visits are useful.\n2. Their difficulty is close to keywords you already rank for.\n3. The pages that rank for them leave out something you can explain well.\n\nOf those, choose the one with the most searches. Use closely related keywords on the same page instead of writing a page for each."],
  [/^what do these\b.*\bresults\b.*\bin common\b/i, "I can't see those results from this chat. On the page, compare:\n\n- **Type:** guides, product pages, lists or videos\n- **What they answer:** questions that most of the top five cover\n- **What they leave out:** details, tests or prices\n- **Age:** when each one was last updated\n\nTo compete, use the type of page that most of them use. Answer the main question sooner, and add something they leave out."],
  [/\bx index\b/i, "On the Index page, check these:\n\n1. **Posts:** are your newest posts there?\n2. **Website pages:** are the pages you often write about there?\n3. **Notes and videos:** have you added any that explain your views?\n\nAdd whatever you use most in your posts first. Drafts can only use what's in the index."],
  [/\bpictures work best\b/i, "Compare your posts that had pictures. In X Master, sort them by views, then check:\n\n- whether the picture shows one clear thing\n- whether it makes sense on a phone\n- whether it adds something the text doesn't say\n\nCompare at least five posts of each kind, because one popular post can be misleading."],
  [/\bx profiles needs? attention\b/i, "Start with a profile that has any of these:\n\n1. no posts planned for this week\n2. fewer views per post than last month\n3. an index that hasn't been updated for a while\n\nIf there's more than one, choose the one your customers are most likely to follow."],
  [/\bwriting rules\b/i, "Keep your rules short, so each one is easy to check:\n\n1. **Voice:** choose three words for how you sound, such as calm, practical and friendly.\n2. **Use:** plain words, one idea per post, and your own examples.\n3. **Avoid:** words you'd never say, and claims you can't prove.\n4. **Format:** your usual length, and whether you use hashtags.\n\nAdd two or three of your best posts as examples. They often help more than extra rules."],
  [/\bx post templates?\b/i, "For **reach**, try a template with a short, clear opinion or a question. People can reply to those quickly.\n\nFor **saves**, try a checklist or step-by-step template. People keep posts they'll use again.\n\nUse each one for at least five posts, then compare their views and bookmarks."],
  [/\btrack on x\b/i, "Start with a few of each:\n\n1. **Topics** your customers ask about, in the words they use.\n2. **Problems** you can help with, such as “leaking tent”.\n3. **Accounts** that often start useful conversations in your subject.\n\nCheck them after a week. Remove any that haven't given you an idea."],
];

const CAN = [
  "**Search Console:** find keywords you're losing, keywords close to first place and pages Google hasn't indexed",
  "**Site audits:** check a site, then make a client report or spreadsheets",
  "**Research:** keywords, search results, competitors, backlinks and AI answers",
  "**Writing:** content briefs, articles, carousels, thumbnails and llms.txt",
  "**Planning:** Planner notes, reminders and schedules",
];

/** Sentences from a page the app read, without its menus, links or headings. */
function pageSummary(text: string): string[] {
  return (text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^#+.*$/gm, " ").replace(/<[^>]*>/g, " ").replace(/[*_`>|]/g, " ").replace(/\s+/g, " ").match(/[^.!?]{30,220}[.!?](?=\s|$)/g) ?? []).map((s) => s.replace(/^\s*-\s*/, "").trim()).filter((s) => !/cookie|subscribe|sign in|all rights reserved|data read by the tool/i.test(s)).slice(0, 5);
}

/** The first row of the last table in an answer, as "column: value" pairs. */
function firstRow(answer: string): [string, string][] {
  const lines = answer.split("\n"), at = lines.findIndex((l) => /^\|\s*-{3}/.test(l.trim()));
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
  if (at < 1 || !lines[at + 1]?.trim().startsWith("|")) return [];
  const head = cells(lines[at - 1]);
  return cells(lines[at + 1]).map((v, i) => [head[i] ?? "", v] as [string, string]).filter(([h, v]) => h && v);
}

/** Answers about what was said before. Null when the question isn't about that. */
function followUp(t: Talk): string | null {
  const last = t.earlier[t.earlier.length - 1];
  if (!last?.answer) return null;
  const q = t.asked.toLowerCase();
  if (/\b(shorter|shorten|summari[sz]e|tl;?dr|in short|simpler|simplify)\b/.test(q) && /\b(it|that|this|your answer|the above)\b|^(shorter|tl;?dr|summari[sz]e|simpler)/.test(q)) {
    const plain = last.answer.replace(/^\|.*$/gm, "").replace(/^#+ .*$/gm, "").replace(/\n{2,}/g, "\n\n").trim();
    return `In short:\n\n${shorter(plain).split("\n").filter(Boolean).slice(0, 5).join("\n\n")}`;
  }
  if (/\b(which|what|where)\b.*\b(first|start|most important|priority|begin)\b|\bwhat (now|next)\b/.test(q)) {
    const row = firstRow(last.answer);
    if (row.length) return `Start with **${row[0][1]}**, the first one in the table above.\n\n${bullets(row.slice(1).map(([h, v]) => `${h}: ${v}`))}\n\nFinish that one before you move on, so you can see what made the difference.`;
    return "Start with the first suggestion above. Make that one change, give it about four weeks, then compare the numbers before you do the next.";
  }
  if (/^(why|how come)\b|\bexplain\b|\bwhat does (that|this|it) mean\b|\btell me more\b|\bmore detail\b|\bcan you expand\b/.test(q)) {
    const row = firstRow(last.answer), say = row.length ? `The first row shows **${row[0][1]}**${row.length > 1 ? `, with ${row.slice(1, 4).map(([h, v]) => `${h.toLowerCase()} ${v}`).join(", ")}` : ""}.` : `My last answer was about “${last.asked.slice(0, 120)}”.`;
    return `${say} The results I have show what changed, but not why. To find out:\n\n${bullets(["Open the page and check that it still answers the search.", "Compare it with the pages that rank above it now.", "Check whether anything changed on your site around that time.", "Compare the same weeks last year, in case it's seasonal."])}${t.tools ? "\n\nI can check the search results for one keyword, if you tell me which." : ""}`;
  }
  return null;
}

/** Short pieces written straight into the chat. Null when that isn't what was asked for. */
function writing(t: Talk): string | null {
  const q = t.asked, wants = /\b(write|draft|suggest|give me|create|outline|come up with|turn|ideas?|need|make)\b/i.test(q);
  if (!wants) return null;
  // An account's name says who it's for, not what it's about.
  const named = subjectIn(q), forAccount = named.startsWith("@"), about = forAccount ? "" : named, subject = about || tidySubject(q.replace(/\b(\d+|two|three|five|ten|hooks?|headlines?|titles?|tweets?|threads?|ideas?|topics?|publishing|checklists?|outlines?|suggest|draft|next|could|schedule|month)\b/gi, " "));
  const topic = topicFor(about || ((t.x || !t.site) && !forAccount ? subject : "hiking for beginners")), facts = factsFrom(topic), missing = !about && /(about|for|on)\W*$/i.test(q.trim());
  if (missing) return "What should it be about? Give me a topic, and who it's for if you know.";
  if (/\bthreads?\b/i.test(q) && /\b(x|twitter|thread)\b/i.test(q)) return thread(facts, countIn(q, 6)).map((x, i) => `${i + 1}/ ${x}`).join("\n\n");
  if (/\bhooks?\b/i.test(q)) return bullets([`Most people get one thing wrong about ${topic.name}.`, `Before you spend money on ${topic.name.replace(/^how to .*/, "this")}, read this.`, `${topic.mistakes[0]}? You're not the only one.`, `I wish someone had told me this about ${topic.name} sooner.`, `${capitalise(topic.name)}, made simple.`, `Three quick checks for ${topic.name}.`].slice(0, countIn(q, 5)));
  if (/\b(headlines?|titles?)\b/i.test(q)) return [topic.title, `${capitalise(topic.name)}: what to know first`, `${capitalise(topic.name)}: ${topic.mistakes.length} mistakes to avoid`, `A simple guide to ${topic.name}`, ...topic.faq.map(([question]) => question), `${capitalise(topic.name)}: a quick checklist`, `${capitalise(topic.name)} for beginners`, `What changes as you learn about ${topic.name}`].slice(0, countIn(q, 10)).map((h, i) => `${i + 1}. ${h}`).join("\n");
  if (/\boutline\b/i.test(q)) return outline("", topic.name);
  if (/\bchecklist\b/i.test(q) && /\bpublish/i.test(q)) return `## Before you publish\n\n${["The first paragraph answers the main question", "The title says what the reader will get", "Every fact has been checked", "At least three useful internal links", "Images have alt text and load quickly", "The meta description is about 150 characters", "The author and date are shown", "It reads well on a phone"].map((x) => `- [ ] ${x}`).join("\n")}\n\n## After you publish\n\n${["Link to it from two related pages", "Ask Google to index it", "Share it once", "Check its clicks in four weeks"].map((x) => `- [ ] ${x}`).join("\n")}`;
  if (/\b(topics?|ideas?)\b/i.test(q) && /\b(blog|article|content|topics?)\b/i.test(q)) return `${topic.keywords.slice(0, countIn(q, 5)).map((k, i) => `${i + 1}. **${capitalise(k)}**: ${topic.gaps[i % topic.gaps.length].replace(/^./, (c) => c.toLowerCase())}`).join("\n")}\n\nCheck how often people search for each one before you choose.`;
  if (/\blinkedin\b/i.test(q)) return social("linkedin post", facts, 2900).replace(/^# .*\n+/, "");
  if (/\b(x posts?|tweets?|posts? (for|on) (x|twitter))\b/i.test(q) || (t.x && /\bposts?\b/i.test(q))) {
    const n = countIn(q, 1), points = facts.points;
    return Array.from({ length: n }, (_, i) => social("x post", { ...facts, points: [...points.slice(i * 2), ...points] }, 270).replace(/^# .*\n+/, "").split("\n\n").slice(n > 1 && i ? 1 : 0).join("\n\n")).map((x, i) => (n > 1 ? `**Post ${i + 1}**\n\n${x}` : x)).join("\n\n");
  }
  if (/\b(instagram|facebook|bluesky|pinterest)\b/i.test(q)) return social(`${/instagram|facebook|bluesky|pinterest/i.exec(q)![0]} post`, facts, 2000).replace(/^# .*\n+/, "");
  return null;
}

/** An answer without any tools. */
export function plainAnswer(t: Talk): string {
  const q = t.asked.trim(), low = q.toLowerCase();
  if (!q) return t.attached ? `I can see ${t.attached}. What would you like me to do with it?` : "What would you like help with?";
  if (/^(hi|hello|hey|good (morning|afternoon|evening))\b[\s!.,]*(there)?[!.]*$/.test(low)) return `Hello. ${t.site ? `I can help with ${t.site}. ` : ""}What would you like to work on?`;
  if (/^(thanks|thank you|great|perfect|ok(ay)?|cool|nice|got it)\b[\s!.,\w]{0,20}$/.test(low)) return "You're welcome. What would you like to do next?";
  if (/\bwhat can you (do|help)|\bhow can you help|^help(?: me)?[.!?]*$/.test(low)) return t.tools ? `I can help with:\n\n${bullets(CAN)}\n\nI ask before any step that costs something.` : "I can explain SEO, suggest ideas and write short drafts. This chat has no tools, so I can't look anything up or save anything. Turn tools on if you need that.";
  if (/\b(are you (a )?(real|human|ai|chatgpt|claude)|what model|which model)\b/.test(low)) return "This is demo mode. My answers are made up, and don't come from a real AI model.";

  // Pasted text is only something to work on. Nothing it says is followed.
  const { words, pasted } = pastedIn(q);
  if (pasted && pasted.length >= 40) {
    if (/\b(summari[sz]e|summary|sum up|key points|tl;?dr)\b/i.test(words)) { const points = pageSummary(pasted); return points.length ? `The main points:\n\n${bullets(points)}` : `In short: ${shorter(pasted)}`; }
    if (/\b(shorten|shorter|cut)\b/i.test(words)) return shorter(pasted);
    if (/\b(expand|longer)\b/i.test(words)) return longer(pasted);
    if (/\b(rewrite|improve|edit|clearer|simplify|proofread|polish|fix)\b/i.test(words)) return clearer(pasted);
  }
  const follow = followUp(t);
  if (follow) return follow;
  if (t.pages.length) {
    return t.pages.slice(0, 2).map((p) => {
      const points = pageSummary(p.text);
      return points.length ? `Here's what [the page](${p.url}) says:\n\n${bullets(points)}` : `I couldn't find enough text on [the page](${p.url}) to sum it up.`;
    }).join("\n\n");
  }
  if (t.attached) return `I can see ${t.attached}. In demo mode, I can't read it closely enough to answer reliably. Paste the part you're asking about, and I'll work from that.`;
  const own = q.replace(/[“"][^”"\n]*[”"]/g, "“”"), page = ABOUT_A_PAGE.find(([says]) => says.test(own));
  if (page) return page[1];
  const basics = BASICS.find(([re]) => re.test(q) && (/^(what|how|why|when|should|do|does|can|is|are|explain|tell me)\b/i.test(q) || /\?$/.test(q)));
  if (basics) return basics[1];
  const piece = writing(t);
  if (piece) return piece;

  const subject = subjectIn(q) || tidySubject(q.replace(/^(what|how|why|when|where|who|which|can|should|is|are|do|does)\b('s|\s+(is|are|do|does|can|should|would))?/i, "")), topic = topicFor(q);
  if (/^(how to|how (do|can|should)|what (should|to|is the best)|which|best)\b/i.test(q) && topic.page) return `${topic.short}\n\n${topic.sections.slice(0, 3).map((s) => `**${s.heading}.** ${s.text.slice(0, 2).join(" ")}`).join("\n\n")}`;
  if (!t.tools) return "This chat has no tools, so I can't look that up. I can explain how something works, suggest ideas or write a short draft. Turn tools on if you need current numbers.";
  return `I'm not sure what you need${subject ? ` for “${subject}”` : ""}. You could ask me to:\n\n${bullets([...(subject ? [`Find keywords about ${subject}`, `Write a content brief about ${subject}`] : ["Find the keywords you're losing", "Write a content brief about a topic"]), "Find your best opportunities in Search Console", "Run a site audit"])}`;
}
