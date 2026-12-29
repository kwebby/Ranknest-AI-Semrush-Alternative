// The social guardrail (lib/ai/agent/intent.ts): reading a turn as a carousel / thumbnail / post
// request and as a request for research, and the loop leaving keyword, prompt, SERP, domain,
// backlink, AI-visibility and brief tools out of a social turn — offered again when the user asks
// for research or @-mentions one, and refused in plain words when a model calls one anyway.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatgpt, request, setScript, testToolbox } from "./setup";
import type { RunEvent, StartRunBody } from "../protocol";
import type { Toolbox } from "../toolbox";

const { explicitResearch, socialIntent, socialOnly, socialResearchTool, SOCIAL_RESEARCH_REFUSAL } = await import("../intent");
const runs = await import("../runs");
const { setToolboxForTests } = await import("../toolbox");
const runsRoute = await import("../../../../app/api/ai/runs/route");

describe("reading the user's message", () => {
  it("socialIntent: asking for a carousel, a thumbnail or a post for Instagram, LinkedIn or X", () => {
    for (const text of [
      "Make a carousel about site audits",
      "create an instagram carousel from https://kelmio.example/blog/audit",
      "I need a YouTube thumbnail for my SEO video",
      "use Thumb AI for this video",
      "write a LinkedIn post about our launch",
      "draft an X post on crawl budget",
      "a social media post for the new feature",
      "turn this into a tweet",
      "Make me a LinkedIn PDF carousel",
      "carousel titled “SERP 101”",
      "Repurpose my audit findings as a LinkedIn carousel",
      "now do the same for my next video thumbnail",
      "Could you put together 3 tweets on llms.txt?",
    ]) {
      assert.equal(socialIntent(text), true, text);
    }
    for (const text of ["what are my quick wins this week?", "audit kelmio.example", "keyword research for site audit tools", "why did clicks drop", "explain canonical tags"]) {
      assert.equal(socialIntent(text), false, text);
    }
  });

  it("socialIntent: a question ABOUT social things, or a blog post, is not a request for one", () => {
    for (const text of [
      "What keywords should I target for my Instagram bio?",
      "Which keywords should my YouTube thumbnails target?",
      "Who ranks above me for linkedin carousel tool?",
      "Look at the top Google results for 'linkedin carousel templates'",
      "How do I rank for 'youtube thumbnail maker'?",
      "How do I rank for youtube thumbnail maker?",
      "Check prompt volume for linkedin automation",
      "Is my brand mentioned by ChatGPT? I want to promote it on LinkedIn",
      "what are my top competitors on LinkedIn?",
      "Which queries drive traffic to my thumbnail page?",
      "write a blog post about keyword research",
      "Look at the top results for 'make a linkedin carousel'",
    ]) {
      assert.equal(socialIntent(text), false, text);
    }
  });

  it("explicitResearch: keyword, SERP, search volume, competitor, prompt research — not a topic that names them", () => {
    for (const text of [
      "make a carousel and do keyword research first",
      "carousel on SEO tools, based on search volume",
      "look at the SERP for 'site audit' and make a LinkedIn post",
      "thumbnail for my video — check competitors first",
      "make a carousel from prompt research on AI visibility tools",
      "find keywords to target and turn them into a carousel",
      "carousel about audits, then run keyword research on it",
    ]) {
      assert.equal(explicitResearch(text), true, text);
    }
    for (const text of [
      "Make a carousel about keyword research mistakes",
      'Make a carousel titled "SERP features 101"',
      "an Instagram carousel explaining competitor analysis",
      "Create a LinkedIn carousel on site audits",
      "thumbnail for my video about backlinks",
      "make an instagram carousel on keyword research mistakes",
      "Create thumbnails for these keywords: seo tools, rank tracker",
      "make a 6-slide carousel on how to rank for local keywords",
    ]) {
      assert.equal(explicitResearch(text), false, text);
    }
  });

  it("explicitResearch: what to target, who ranks, top results, rank for, prompt volume, mentions", () => {
    for (const text of [
      "What keywords should I target for my Instagram bio?",
      "Which keywords should my YouTube thumbnails target?",
      "Who ranks above me for linkedin carousel tool?",
      "Look at the top Google results for 'linkedin carousel templates'",
      "How do I rank for 'youtube thumbnail maker'?",
      "Check prompt volume for linkedin automation",
      "Is my brand mentioned by ChatGPT? I want to promote it on LinkedIn",
      "what ai prompts mention my brand? I want to post about it on LinkedIn",
      "analyze the competition for my instagram",
      "Find me topics people are asking about for my LinkedIn posts",
      "Create an Instagram carousel based on search volume for 'seo tools'",
      "Make a thumbnail for my video and look for keywords to put in the title",
    ]) {
      assert.equal(explicitResearch(text), true, text);
    }
  });

  it("socialOnly: the guard is on only for a social request with no research asked for", () => {
    // Research questions that mention LinkedIn, YouTube or a carousel.
    for (const text of [
      "What keywords should I target for my Instagram bio?",
      "Which keywords should my YouTube thumbnails target?",
      "Who ranks above me for linkedin carousel tool?",
      "Look at the top Google results for 'linkedin carousel templates'",
      "How do I rank for 'youtube thumbnail maker'?",
      "Check prompt volume for linkedin automation",
      "Is my brand mentioned by ChatGPT? I want to promote it on LinkedIn",
      // ten more: a social request that also asks for research
      "Make a carousel about keyword research, then check search volume for each tip",
      "Create an Instagram carousel based on search volume for 'seo tools'",
      "Write a LinkedIn post — but first find keywords people search for",
      "Which competitors rank for 'carousel maker'? Then make a carousel",
      "Make a thumbnail for my video and look for keywords to put in the title",
      "What should my next LinkedIn post be about? Look at what people search for",
      "Do keyword research for my thumbnail titles",
      "make a carousel on SEO tools, based on search volume",
      "thumbnail for my video — check competitors first",
      "Make a LinkedIn carousel of my top 10 keywords by search volume",
    ]) {
      assert.equal(socialOnly(text), false, text);
    }
    for (const text of [
      "make an instagram carousel on keyword research mistakes",
      // ten more: the subject names research, the request does not ask for any
      "Write a LinkedIn post on why backlinks still matter",
      "Create 3 YouTube thumbnails for my video on SERP features",
      "Turn this blog post into an Instagram carousel: https://kelmio.example/blog/keyword-research",
      "Draft a tweet thread covering competitor analysis basics",
      "I need a carousel for LinkedIn about search volume myths",
      "Make me a thumbnail titled 'Who ranks #1?'",
      "Repurpose my audit findings as a LinkedIn carousel",
      "a social media post for the new feature",
      "make a 6-slide carousel on how to rank for local keywords",
      "Write an X post explaining what people search for before they buy",
    ]) {
      assert.equal(socialOnly(text), true, text);
    }
  });

  it("socialOnly and the tools it leaves out", () => {
    assert.equal(socialOnly("Make a carousel about keyword research mistakes"), true);
    assert.equal(socialOnly("Make a carousel and do keyword research first"), false);
    assert.equal(socialOnly("keyword research for audits"), false);
    for (const name of ["keyword_research", "prompt_research", "serp_analyzer", "domain_overview", "domain_keyword_gap", "backlinks_overview", "backlinks_gap", "ai_visibility", "content_brief"]) {
      assert.equal(socialResearchTool(name), true, name);
    }
    for (const name of ["create_carousel", "create_thumbnail", "fetch_url", "web_search", "search_knowledge_base", "write_content", "brain_search", "x_search"]) {
      assert.equal(socialResearchTool(name), false, name);
    }
  });
});

/* ───────────────────────────── in the loop ───────────────────────────── */

const RESEARCH = ["keyword_research", "prompt_research", "serp_analyzer", "domain_overview", "backlinks_overview", "ai_visibility", "content_brief"];
const MAKERS = ["create_carousel", "fetch_url", "echo"];
const meta = (name: string) => ({ name, label: name, description: `${name} (test tool).`, group: "seo" as const, icon: "Wrench", navHref: `/test/${name}`, propertyScoped: false });

/** The test toolbox plus tools named like the catalog's research tools and create_carousel. */
const ran: string[] = [];
const socialToolbox: Toolbox = {
  specs: (names) =>
    [...RESEARCH, ...MAKERS]
      .filter((n) => !names?.length || names.includes(n))
      .map((name) => ({ type: "function" as const, function: { name, description: meta(name).description, parameters: { type: "object" as const, properties: {} } } })),
  meta: (name) => ([...RESEARCH, ...MAKERS].includes(name) ? meta(name) : testToolbox.meta(name)),
  run: async (name) => {
    ran.push(name);
    return { raw: {}, summary: { headline: `${name} ran` } };
  },
  brainToolNames: [],
};

async function turn(content: string, body: Partial<StartRunBody> = {}): Promise<{ offered: string[]; events: readonly RunEvent[]; sent: string }> {
  const before = chatgpt.calls.length;
  setToolboxForTests(socialToolbox);
  try {
    const res = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", useMemory: false, message: { content }, ...body } }));
    const json = (await res.json()) as { runId: string };
    assert.equal(res.status, 200, JSON.stringify(json));
    const run = runs.getLiveRun(json.runId)!;
    await run.finished;
    const first = chatgpt.calls[before];
    // Everything the model was sent after its first call: the tool results come back this way.
    const sent = chatgpt.calls
      .slice(before + 1)
      .flatMap((c) => c.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))))
      .join("\n");
    return { offered: (first?.tools ?? []).map((t) => t.function.name), events: run.events, sent };
  } finally {
    setToolboxForTests(testToolbox);
  }
}

describe("the loop on a social turn", () => {
  it("does not offer the research tools for a carousel, and a model that calls one is told why", async () => {
    setScript({ rounds: [{ tools: [{ name: "keyword_research", args: { keyword: "site audit" } }] }, { text: "Done." }] });
    ran.length = 0;
    const { offered, events, sent } = await turn("Make a LinkedIn carousel about site audits");
    for (const name of RESEARCH) assert.ok(!offered.includes(name), `${name} is not offered`);
    for (const name of MAKERS) assert.ok(offered.includes(name), `${name} is offered`);
    assert.deepEqual(ran, [], "the research tool never ran");
    assert.ok(sent.includes(SOCIAL_RESEARCH_REFUSAL), "the model is told why, in plain words");
    assert.ok(!sent.includes('There is no tool named "keyword_research"'));
    const last = events.at(-1);
    assert.ok(last?.type === "run" && last.status === "done", "the turn still ends with an answer");
  });

  it("offers them when the user asks for research, and on any other turn", async () => {
    setScript({ rounds: [{ text: "Done." }] });
    assert.deepEqual((await turn("Make a carousel about site audits and do keyword research first")).offered.sort(), [...RESEARCH, ...MAKERS].sort());
    assert.deepEqual((await turn("what should I fix first on kelmio.example?")).offered.sort(), [...RESEARCH, ...MAKERS].sort());
    // A research question that names a social thing is not a social request.
    assert.deepEqual((await turn("Which keywords should my YouTube thumbnails target?")).offered.sort(), [...RESEARCH, ...MAKERS].sort());
    assert.deepEqual((await turn("Who ranks above me for linkedin carousel tool?")).offered.sort(), [...RESEARCH, ...MAKERS].sort());
  });

  it("an @-mentioned research tool is the user asking for it", async () => {
    setScript({ rounds: [{ text: "Done." }] });
    const { offered } = await turn("Make a carousel about site audits", { tools: ["keyword_research", "create_carousel"] });
    assert.ok(offered.includes("keyword_research"));
    assert.ok(offered.includes("create_carousel"));
  });
});
