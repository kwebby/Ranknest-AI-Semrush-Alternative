/**
 * X Master's videos, ideas, drafts and searches, through the app's own code. X Master only reads here: nothing signs
 * in to X or posts to it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, it } from "node:test";
import { calls, crawlerOn, missed, scratch } from "./setup";
import { ask } from "./chat";
import { found } from "../chat-results";
import { jobFor } from "../jobs";
import { sameTitle, sourcesIn, xPost } from "../x-posts";
import { isVideoId, videoId, videoTitle } from "../../dataforseo/videos";
import { POST as compose } from "@/app/api/x/compose/route";
import { resolveSource } from "@/lib/carousels/source";
import { fetchPage } from "@/lib/kb/fetch";
import { discoverThumbnails } from "@/lib/thumbs/discover";
import { generateIdeas } from "@/lib/x/ideas";
import { indexPosts } from "@/lib/x/ingest";
import { saveProfile } from "@/lib/x/profiles";

const ONE = "x:@example_one", MANY = "x:@example_many", NONE = "x:@example_none", UNLISTED = ["SMPLabcdefz", "abcdefghijz"], watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const BOOTS = "Wet boots? Pull out the insoles, loosen the laces, and fill them with newspaper. Keep them away from the heater.";
const TENT = "Seal the tent seams inside, and leave them overnight. Test the tent with a hose before you pack it away.";
/** X Master's own chat, as its page starts it. It's about an X profile instead of a website. */
const chat = (content: string, profile = ONE, answers: Parameters<typeof ask>[2] = {}) => ask(content, { property: undefined, kbProperty: profile, surface: "xmaster" }, answers);
interface Draft { title?: string; text?: string; parts?: string[]; hook?: string; script?: string; showcase?: string; error?: string; message?: string }
const composeOnce = async (body: object): Promise<Response> => compose(new Request("http://localhost:7172/api/x/compose", { method: "POST", headers: { "content-type": "application/json", host: "localhost:7172" }, body: JSON.stringify({ webSearch: false, ...body }) }) as never);
/** Writing asks the price first (409 "approve"); these tests say yes to that one request. */
const draft = async (body: object): Promise<Draft> => {
  let res = await composeOnce(body);
  if (res.status === 409) { const a = (await res.clone().json()) as { error?: string; approval?: string }; if (a.error === "approve") res = await composeOnce({ ...body, approval: a.approval }); }
  return (await res.json()) as Draft;
};
const words = (d: Draft): string => [d.title, d.text, ...(d.parts ?? []), d.hook, d.script, d.showcase].filter(Boolean).join("\n");
/** The lines the app adds when it saves a post, and labels that only say where the text came from. */
const ADDED = /Engagement:|Media:|Links:|\b(?:likes|reposts|bookmarks|views)\b|1234|1,234|89012|89,012|@example_\w+ [—,-] ?\d{4}|indexed material|source material|\?:/i;

before(async () => {
  crawlerOn();
  for (const p of [ONE, MANY, NONE]) await saveProfile(p, { name: p, handle: p.slice(3), niche: "hiking and camping gear", audience: "people who want their kit to last" });
  const post = (id: string, text: string) => ({ id, handle: "example_gear_repairs", text, createdAt: "2026-11-20T10:00:00Z", likeCount: 1234, retweetCount: 56, replyCount: 7, viewCount: 89012, bookmarkCount: 345, mediaKind: "image", extLinks: ["https://example.com/blog/x"], isRetweet: false, isReply: false, isQuote: false });
  await indexPosts(ONE, [post("1", BOOTS)] as never);
  await indexPosts(MANY, [post("11", BOOTS), post("12", TENT), post("13", "Sealer doesn't stick to dirt, so wash the tent first and let it dry. Seal the seams on a dry day.")] as never);
});

describe("X Master: videos", () => {
  it("have ids of 11 characters that can't be real, with a title and text the app can read", async () => {
    const list = await discoverThumbnails({ keyword: "camping stoves", limit: 6 });
    assert.equal(new Set(list.map((t) => t.videoId.slice(0, 11))).size, list.length, "cutting an id short must not mix videos up");
    for (const t of list.slice(0, 3)) {
      assert.match(t.videoId, /^SMPL[0-9A-Za-z]{6}z$/);
      const page = await fetchPage(watch(t.videoId));
      assert.ok(page?.ok && page.title.includes(t.title) && page.wordCount > 80, `${t.title}: ${page?.title}, ${page?.wordCount}`);
    }
    const id = list[0].videoId, d = await draft({ property: NONE, mode: "post", source: "youtube", url: watch(id) });
    assert.ok(d.text && d.text.length > 60, JSON.stringify(d));
    assert.ok((await resolveSource({ kind: "youtube", topic: "", url: watch(id) })), "carousels can read it too");
  });
  it("still fail for an id nothing listed, and a feed's own id works", async () => {
    for (const id of UNLISTED) {
      assert.equal(videoTitle(id), undefined);
      assert.ok((await draft({ property: NONE, mode: "post", source: "youtube", url: watch(id) })).text === undefined, id);
    }
    const fromFeed = "SAMPLE-not-a-real-video-how-to-waterproof-a-tent";
    assert.ok(isVideoId(fromFeed));
    assert.ok(await resolveSource({ kind: "youtube", topic: "", url: watch(fromFeed) }));
  });
  it("keep their titles after a restart, and ignore a changed file", () => {
    const id = videoId("Winter tents in ten minutes"), other = videoId("Winter tents in ten minutes", "trends"), restart = () => { delete (globalThis as { __rnSampleVideos?: unknown }).__rnSampleVideos; };
    assert.notEqual(id, other, "a video from search and one from Trends are different");
    restart();
    assert.deepEqual([videoTitle(id), videoTitle(id, "trends"), videoTitle(other, "trends")], ["Winter tents in ten minutes", undefined, "Winter tents in ten minutes"]);
    const file = path.join(scratch, "sample-videos.json"), saved = fs.readFileSync(file, "utf8");
    try {
      fs.writeFileSync(file, JSON.stringify([[id, { title: "Something else", from: "search" }]]));
      restart();
      assert.equal(videoTitle(id), undefined);
    } finally { fs.writeFileSync(file, saved); restart(); }
  });
});

describe("X Master: ideas", () => {
  it("are all new to the app, run after run, for every kind, after a restart and with a new subject", async () => {
    const ids = new Set<string>(), titles = new Set<string>();
    for (let run = 1; run <= 8; run += 1) {
      if (run === 4) delete (globalThis as { __rnSampleIdeas?: unknown }).__rnSampleIdeas;
      if (run === 7) await saveProfile(MANY, { name: MANY, handle: "example_many", niche: "email marketing for cafes", audience: "cafe owners" });
      const r = await generateIdeas({ property: MANY, kinds: run % 3 === 0 ? ["thread"] : ["post", "thread", "video"], count: 6, liveTrackers: false });
      assert.equal(r.ideas.length, 6, `run ${run} says ${r.generated}, and shows ${r.ideas.length}`);
      for (const idea of r.ideas) { assert.ok(!ids.has(idea.id) && !titles.has(sameTitle(idea.title)), `run ${run}: ${idea.title}`); ids.add(idea.id); titles.add(sameTitle(idea.title)); assert.doesNotMatch(`${idea.title}\n${idea.body}`, ADDED); }
      if (run === 7) assert.ok(r.ideas.some((i) => /email marketing|cafe/i.test(i.title)), r.ideas.map((i) => i.title).join(" | "));
    }
    assert.equal(ids.size, 48);
  });
});

describe("X Master: drafts", () => {
  it("only say what their sources say, in every mode, from one source or several", async () => {
    for (const mode of ["post", "thread", "video"]) {
      const one = await draft({ property: ONE, mode, source: "brain", parts: 5, reuse: true }), several = await draft({ property: MANY, mode, source: "brain", seed: "sealing tent seams", parts: 4, reuse: true });
      for (const d of [one, several]) assert.doesNotMatch(words(d), ADDED, `${mode}: ${words(d)}`);
      assert.match(words(one), /insoles|newspaper|laces/, `${mode}: ${words(one)}`);
      assert.match(words(several), /seal|seam/i, `${mode}: ${words(several)}`);
      assert.doesNotMatch(words(several), /insoles|newspaper/, "it left out the source about something else");
    }
  });
  it("use a document or a link, and let the app say when there's nothing to use", async () => {
    const doc = await draft({ property: NONE, mode: "post", source: "document", text: "Clean your tent before you seal the seams. Sealer doesn't stick to dirt." }), link = await draft({ property: NONE, mode: "thread", source: "url", url: "https://example.com/blog/waterproof-a-tent", parts: 4 });
    assert.match(words(doc), /Sealer doesn't stick to dirt/);
    for (const d of [doc, link]) assert.doesNotMatch(words(d), ADDED, words(d));
    assert.ok((link.parts ?? []).length >= 3 && !/Sealing over dirt\./.test(words(link)), words(link));
    const none = await draft({ property: NONE, mode: "post", source: "brain" });
    assert.ok(!none.text && (none.error || none.message), JSON.stringify(none));
  });
  it("read naturally after a question, and drop lines that were cut short", () => {
    const write = (label: string, material: string) => xPost(`SOURCE MATERIAL (${label}):\n${material}`, "") as Draft;
    assert.match(write("document", "# Wet boots?\n\nPull out the insoles, and fill the boots with newspaper.").text!, /^Wet boots\?\n\nPull out the insoles/);
    assert.doesNotMatch(write("document", "# Sealing a tent\n\n- Sealing over dirt.\n- Wash the fabric before you start.").text!, /Sealing over dirt/);
    const added = "Wash the tent first.\n\n@example_gear_repairs — 2026-11-20\nEngagement: 1234 likes, 56 reposts\nLinks: https://example.com/x";
    assert.deepEqual(sourcesIn(`${added}\n---\nSeal the seams.`, true), ["Wash the tent first.", "Seal the seams."]);
  });
  it("in AI chat never copy a post's numbers either", async () => {
    for (const property of [ONE, MANY, NONE]) {
      const r = await chat("Write an X post about drying wet boots", property);
      assert.deepEqual([r.status, r.confirms.length], ["done", 0], r.error);
      assert.ok(r.text.length > 60);
      assert.doesNotMatch(r.text, /Engagement:|1234|89012|indexed material/);
    }
  });
});

describe("X Master: searching X in AI chat", () => {
  it("says it can't, because the demo has no live data from X", async () => {
    for (const question of ["Search X for hiking boots", "Read @example_gear_repairs's posts"]) {
      const r = await chat(question);
      assert.deepEqual([r.tools, r.confirms], [[], []], question);
      assert.match(r.text, /^Live X data is off in this copy.*Settings → API keys/, question);
    }
  });
  it("only picks the X tools when the chat was offered them", () => {
    const place = { site: "example.com", earlier: [], made: [], today: "2026-12-01" };
    for (const [question, tool] of [["Search X for hiking boots", "x_search"], ["Read @example_gear_repairs's posts", "x_account_posts"]]) {
      const on = JSON.stringify(jobFor(question, place)), off = JSON.stringify(jobFor(question, { ...place, xOff: true }));
      assert.ok(on.includes(`"${tool}"`), on);
      assert.ok(!/x_search|x_account_posts/.test(off) && /Live X data is off/.test(off), off);
    }
    // A name in a question that isn't about their posts is still answered as before.
    assert.doesNotMatch(JSON.stringify(jobFor("Ask @sam to check my rankings", { ...place, xOff: true })), /Live X data/);
  });
  it("leaves out lines meant for the model", () => {
    assert.deepEqual(found("[1] @example_shop_team \u2014 Our boots are back\nCall x_search again for more\n- Plain line"), ["@example_shop_team \u2014 Our boots are back", "Plain line"]);
  });
  it("never signs in to X or posts to it", () => {
    for (const c of calls) assert.ok(!/(?:^|\.)(?:x|twitter)\.com$/.test(new URL(c.url).hostname), c.url);
    // The only requests with no reply are for the watch pages of the two ids nothing listed, which have to fail.
    const others = missed().filter((l) => !/ no answer for: GET www\.youtube\.com\/watch$/.test(l));
    assert.deepEqual(others, []);
    assert.ok(missed().length - others.length <= 2 * UNLISTED.length, missed().join("\n"));
  });
});
