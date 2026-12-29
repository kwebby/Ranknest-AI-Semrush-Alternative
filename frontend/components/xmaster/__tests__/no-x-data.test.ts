// X Master in a copy without an X data provider (lib/x/data-provider), which is how it comes: nothing
// that would need one is offered, everything else has a complete path, and what isn't known is said
// rather than shown as 0. The pages are real and the server is pretend.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readOwnPosts } from "@/lib/x/own-posts";
import { elements, HANDLE, notFree, open, profileOf, PROPERTY, refused, restore, WITHOUT_X, words, X_OFF, type Answers, type Opened } from "./harness";

const { ChatPage } = await import("../ChatPage");
const { ComposerPage } = await import("../ComposerPage");
const { studyTable } = await import("../composer/study");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { countOf, postedAt, setupStep, statWords } = await import("../logic");
const { MediaPage } = await import("../MediaPage");
const { NoXData } = await import("../NoXData");
const { OverviewPage } = await import("../OverviewPage");
const { OwnPostsField } = await import("../OwnPosts");
const { ProfilesPage } = await import("../ProfilesPage");
const { SavedPage } = await import("../SavedPage");
const { SettingsPage } = await import("../SettingsPage");
const { TemplatesPage } = await import("../TemplatesPage");
const { TrackersPage } = await import("../TrackersPage");
const { WhatWorks } = await import("../WhatWorks");
const { sectionsFor } = await import("../XShell");
const { XWizard } = await import("../XWizard");
const { Busy } = await import("../ui");

afterEach(restore);

/** Every word on the page, including those handed to another component, such as a heading's aside. */
const text = (p: Pick<Opened, "result">) => elements(p.result()).flatMap((el) => [...Object.values(el.props ?? {}).filter((v): v is string => typeof v === "string"), words(el).replace(/\s+/g, " ")]).join(" | ");
const off = (answers: Answers = {}) => ({ answers: { ...WITHOUT_X, ...answers } });
/** Types into the field with this placeholder, whether it's a plain input or one of the page's own. */
const type = async (p: Opened, placeholder: RegExp, value: string) => {
  const el = elements(p.result()).find((x) => placeholder.test(String(x.props?.placeholder ?? "")));
  if (!el) throw new Error(`no field like ${placeholder}`);
  (el.props!.onChange as (v: unknown) => void)(typeof el.type === "function" ? value : { target: { value } });
  await p.settle();
};
/** Gives posts, as the box and the file field do. */
const give = async (p: Opened, pasted: string, file: { name: string; text: string } | null = null) => {
  const field = p.child(OwnPostsField) as unknown as { onChange: (v: unknown) => void };
  field.onChange({ text: pasted, file: file && { name: file.name, read: readOwnPosts(file.text, file.name) } });
  await p.settle();
};

describe("no tab or page leads nowhere", () => {
  it("Trackers has no tab, and every other section stays", () => {
    const keys = (live: boolean) => sectionsFor(live).map((s) => s.key);
    assert.deepEqual(keys(true).filter((k) => !keys(false).includes(k)), ["trackers"]);
    assert.equal(keys(false).length, 9);
  });

  it("opened by its address, Trackers is one calm sentence and where to read more, with nothing to press", async () => {
    const p = await open(TrackersPage, { handle: HANDLE }, off());
    assert.deepEqual(p.child(NoXData), { off: X_OFF });
    const said = words(NoXData({ off: X_OFF as never }));
    assert.equal(said.replace(/\s+/g, " "), "Live X data is optional, and off in this copy. It needs an X API token of your own, which goes in Settings → API keys. What it costs, and X's rules for it, are in lib/x/providers/README.md.");
    assert.ok(!elements(p.result()).some((el) => typeof el.props?.onClick === "function"));
    assert.deepEqual(notFree(p.lines()), []);
    p.close();
  });

  it("while it isn't known yet, it says it's loading rather than either", async () => {
    let answer = (_: unknown): void => undefined;
    const p = await open(TrackersPage, { handle: HANDLE }, { answers: { "GET /api/x/provider": () => new Promise((resolve) => (answer = resolve)) } });
    p.child(Busy);
    assert.throws(() => p.child(NoXData));
    answer(X_OFF);
    await p.settle(5);
    p.child(NoXData);
    p.close();
  });

  const pages: [string, (p: { handle: string }) => unknown][] = [
    ["the overview", OverviewPage], ["ideas", IdeasPage], ["saved", SavedPage], ["templates", TemplatesPage], ["index", IndexPage], ["chat", ChatPage], ["media", MediaPage], ["settings", SettingsPage],
    ["the composer", ({ handle }) => ComposerPage({ handle, study: studyTable() })],
  ];
  for (const [name, page] of pages) {
    it(`${name} opens, asks for nothing that costs money, and offers nothing that reads X`, async () => {
      const p = await open(page, { handle: HANDLE }, off());
      await p.settle(420);
      assert.deepEqual(notFree(p.lines()), []);
      assert.doesNotMatch(text(p), /live signals?|reads up to \d|Read from X|Preview reads|search X|out of credit/i);
      p.close();
    });
  }
});

describe("setup without looking anything up", () => {
  const saving = (log: { profiles: Record<string, unknown>[]; accounts: unknown[]; samples: unknown[] }, over: Answers = {}): Answers => ({
    "POST /api/x/profiles": (_, body) => {
      log.profiles.push(body as Record<string, unknown>);
      return { profile: profileOf("boots") };
    },
    "POST /api/x/accounts": (_, body) => (log.accounts.push(body), { ok: true }),
    "POST /api/x/samples": (_, body) => (log.samples.push(body), { ok: true, posts: 1, indexed: 1 }),
    ...over,
  });
  const wizard = (answers: Answers, done: object[]) => open(XWizard, { onDone: (x: object) => void done.push(x), onCancel() {} }, off(answers));
  const toPosts = async (p: Opened, followers = "12,500") => {
    await type(p, /founder account/, "Boots");
    await p.press("Continue");
    await type(p, /yourhandle/, "@boots");
    if (followers) await type(p, /1200/, followers);
    await p.press("Continue");
    await type(p, /bootstrapped/, "Hiking");
    await p.press("Continue");
  };

  it("names the profile, takes its posts and creates it there and then", async () => {
    const log = { profiles: [] as Record<string, unknown>[], accounts: [] as unknown[], samples: [] as unknown[] };
    const done: object[] = [];
    const p = await wizard(saving(log), done);
    assert.deepEqual(p.lines(), ["GET /api/x/provider"], "no account is looked up");
    assert.match(text(p), /Step 1 of 7/);
    assert.match(text(p), /Nothing is looked up on X, so it learns from the posts you give it\./);
    await toPosts(p);
    assert.match(text(p), /Step 4 of 7/);
    await give(p, "One.\n\nTwo.");
    await p.press("Create profile now");
    await p.settle(20);
    assert.equal(done.length, 1);
    assert.deepEqual(log.accounts, [{ property: "x:@boots", handle: "boots", role: "owner", followers: 12_500 }]);
    assert.deepEqual(log.samples, [{ property: "x:@boots", texts: ["One.", "Two."] }]);
    const saved = Object.assign({}, ...log.profiles);
    assert.deepEqual([saved.name, saved.handle, saved.niche, saved.onboardingStep, typeof saved.onboardedAt], ["Boots", "boots", "Hiking", 9, "string"]);
    assert.ok(!p.lines().some((l) => /provider-status|preview|\/index$/.test(l)), p.lines().join());
    p.close();
  });

  it("goes through every step too, with posts from a file, and without a follower count or any posts", async () => {
    const log = { profiles: [] as Record<string, unknown>[], accounts: [] as unknown[], samples: [] as unknown[] };
    const done: object[] = [];
    const p = await wizard(saving(log), done);
    await toPosts(p, "");
    await give(p, "", { name: "posts.csv", text: "Date,Post text,Likes\n2026-10-06,Wax twice a year.,9\n" });
    for (let i = 0; i < 3; i += 1) await p.press("Continue");
    assert.match(text(p), /Step 7 of 7/);
    assert.ok(!p.has("Create profile now"), "the last step has only the one button");
    await p.press("Create profile");
    await p.settle(20);
    assert.deepEqual([done.length, log.accounts], [1, [{ property: "x:@boots", handle: "boots", role: "owner" }]]);
    const [sent] = log.samples as { texts?: string[]; posts: { text: string; at: string; likes: number; views: null }[] }[];
    assert.deepEqual([sent.texts ?? [], sent.posts.map((x) => [x.text, x.at, x.likes, x.views])], [[], [["Wax twice a year.", "2026-10-06", 9, null]]]);
    p.close();

    const none = { profiles: [] as Record<string, unknown>[], accounts: [] as unknown[], samples: [] as unknown[] };
    const again: object[] = [];
    const q = await wizard(saving(none), again);
    await toPosts(q, "");
    await q.press("Create profile now");
    await q.settle(20);
    assert.deepEqual([again.length, none.samples], [1, []]);
    q.close();
  });

  it("asks again for a follower count that isn't a number, and says what couldn't be added", async () => {
    const log = { profiles: [] as Record<string, unknown>[], accounts: [] as unknown[], samples: [] as unknown[] };
    const done: object[] = [];
    const p = await wizard(saving(log, { "POST /api/x/samples": () => refused("The disk is full.")(() => Response.json({})) }), done);
    await type(p, /founder account/, "Boots");
    await p.press("Continue");
    await type(p, /yourhandle/, "boots");
    await type(p, /1200/, "lots");
    assert.equal(p.control("Continue").disabled, true);
    assert.match(text(p), /Use a whole number, such as 1200\./);
    await type(p, /1200/, "900");
    await p.press("Continue");
    await p.press("Continue");
    await give(p, "One.");
    await p.press("Create profile now");
    await p.settle(20);
    assert.equal(done.length, 0);
    assert.match(text(p), /Your posts: The disk is full\. Press Create profile to try again\. What already worked isn't added twice\./);
    await p.press("Open the profile without the rest");
    assert.equal(done.length, 1);
    p.close();
  });

  it("a half-made profile's step is counted among the steps there are", async () => {
    // Saved after its handle (3 of 9 done): next is the niche, the 3rd of 7 without X data and the 5th with it.
    assert.deepEqual([setupStep(3, false), setupStep(4, true)], ["3/7", "5/9"]);
    assert.deepEqual([setupStep(0, false), setupStep(0, true), setupStep(9, false)], ["1/7", "1/9", "7/7"]);
    const p = await open(ProfilesPage, {}, off());
    assert.doesNotMatch(text(p), /accounts you learn from/);
    p.close();
  });
});

describe("the index", () => {
  it("has no Index button and no price, and takes the user's own posts", async () => {
    const samples: unknown[] = [];
    const p = await open(IndexPage, { handle: HANDLE }, off({ "POST /api/x/samples": (_, body) => (samples.push(body), { ok: true, posts: 2, indexed: 2, note: null }) }));
    assert.ok(!p.has("Index") && !p.has("Re-index"));
    assert.doesNotMatch(text(p), /Each run reads/);
    assert.equal(p.control(/Add posts/).disabled, true, "there's nothing to add yet");
    await give(p, "One.\n\nTwo.");
    await p.press(/Add posts/);
    assert.deepEqual(samples, [{ property: PROPERTY, texts: ["One.", "Two."] }]);
    assert.match(text(p), /2 of your posts are in the brain\./);
    assert.deepEqual((p.child(OwnPostsField) as unknown as { value: unknown }).value, { text: "", file: null }, "what was added is cleared");
    p.close();
  });

  it("keeps the posts when they couldn't be added", async () => {
    const p = await open(IndexPage, { handle: HANDLE }, off({ "POST /api/x/samples": () => refused("The disk is full.")(() => Response.json({})) }));
    await give(p, "One.");
    await p.press(/Add posts/);
    assert.match(text(p), /The disk is full\./);
    assert.equal((p.child(OwnPostsField) as unknown as { value: { text: string } }).value.text, "One.");
    p.close();
  });

  it("[control] with X data, each account has its button and the price is shown", async () => {
    const p = await open(IndexPage, { handle: HANDLE });
    assert.ok(p.has("Re-index"));
    assert.match(text(p), /Test X data, for up to \$0\.009/);
    p.child(OwnPostsField);
    p.close();
  });
});

describe("ideas", () => {
  const run = { ideas: [], generated: 3, signalsUsed: 0, usd: 0, population: "sub25k" };
  it("say what they're written from, and never count signals there couldn't be", async () => {
    const p = await open(IdeasPage, { handle: HANDLE }, off({ "POST /api/x/ideas/generate": () => run }));
    assert.match(text(p), /Written from your niche and your index, in your register\./);
    assert.match(text(p), /Each run uses your AI model\./);
    await p.press(/^Generate/);
    assert.match(text(p), /3 ideas/);
    assert.doesNotMatch(text(p), /signal/);
    p.close();
    const live = await open(IdeasPage, { handle: HANDLE }, { answers: { "POST /api/x/ideas/generate": () => run } });
    assert.match(text(live), /Each run reads up to 4 trackers through .*Test X data, 10 posts each, for up to \$0\.012, and uses your AI model\./);
    await live.press(/^Generate/);
    assert.match(text(live), /3 ideas from 0 live signals/);
    live.close();
  });
});

describe("the chat", () => {
  it("says it can search X only when it can", async () => {
    const context = (live: boolean) => ({ "GET /api/x/agent-context": () => ({ systemPrompt: "You help.", live, stats: { indexedPosts: 1, chunks: 3, drafts: 1, upcoming: 0, population: "sub25k" }, promptIdeas: [] }) });
    const p = await open(ChatPage, { handle: HANDLE }, off(context(false)));
    assert.match(text(p), /what the study measured\. Can read pages and score drafts\./);
    p.close();
    const live = await open(ChatPage, { handle: HANDLE }, { answers: context(true) });
    assert.match(text(live), /Can search X, read pages and score drafts\./);
    live.close();
  });
});

describe("settings", () => {
  it("take the follower count nothing can look up, and save it only when it's typed", async () => {
    const sent: unknown[] = [];
    const answers = { "POST /api/x/profiles": () => ({ profile: profileOf(HANDLE) }), "POST /api/x/accounts": (_: URL, body: unknown) => (sent.push(body), { ok: true }) };
    const p = await open(SettingsPage, { handle: HANDLE }, { ...off(answers), search: "section=sources" });
    await type(p, /1200/, "30,000");
    await p.press(/^Save/);
    assert.deepEqual(sent, [{ property: PROPERTY, handle: HANDLE, role: "owner", followers: 30_000 }]);
    p.close();
    const live = await open(SettingsPage, { handle: HANDLE }, { answers, search: "section=sources" });
    await assert.rejects(type(live, /1200/, "1"), /no field like/, "with X data it's read, not typed");
    live.close();
  });
});

describe("posts that came without everything", () => {
  const post = (id: string, over: object = {}) => ({ id, text: `Post ${id}`, createdAt: "2026-10-06T00:00:00.000Z", hourUtc: null, likeCount: null, retweetCount: null, replyCount: null, viewCount: null, mediaKind: "text", ...over });
  const shown = (posts: object[]) => open(WhatWorks, { posts: posts as never, hours: [], pickedPost: null, pickedHour: null, onPost() {}, onHour() {} });

  it("say which counts are missing, and never show one as 0", async () => {
    const none = await shown([post("a")]);
    assert.match(text(none), /These posts came without likes, reposts, replies or views, so there's nothing to compare yet\. The CSV X Analytics exports has them\./);
    assert.deepEqual(elements(none.result()).filter((el) => el.type === "td" && /tabular-nums/.test(String(el.props?.className))).map(words), ["—", "—", "—", "—"]);
    assert.doesNotMatch(text(none), /Median/);
    none.close();

    const some = await shown([post("a", { likeCount: 9, viewCount: 0, hourUtc: 14, createdAt: "2026-10-06T14:20:00.000Z" }), post("b", { likeCount: 4 })]);
    assert.match(text(some), /These posts came without reposts or replies, so those aren't shown\./);
    assert.match(text(some), /1 of 2 posts have a date but no time, so they aren't on this chart\./);
    const measures = elements(some.result()).find((el) => el.props?.label === "Measure")!.props!.options as { value: string }[];
    assert.deepEqual(measures.map((m) => m.value), ["likes", "views"]);
    some.close();
  });

  it("a post with only a day has no time beside it, and a count is a dash", () => {
    assert.doesNotMatch(postedAt({ createdAt: "2026-10-06T00:00:00.000Z", hourUtc: null }), /:/);
    assert.match(postedAt({ createdAt: "2026-10-06T14:20:00.000Z", hourUtc: 14 }), /\d\d:\d\d/);
    assert.deepEqual([countOf(null), countOf(undefined), countOf(0), countOf(1200)], ["—", "—", "0", (1200).toLocaleString()]);
    assert.equal(statWords({ likes: 9, reposts: null, replies: null, views: 0 } as never), "9 likes, 0 views");
  });
});
