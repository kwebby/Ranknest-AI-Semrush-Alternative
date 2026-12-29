// What X Master may spend by itself: nothing. Reading X, writing, indexing and making pictures each cost
// the user money, so each starts only from its own button. Opening a page at any address, changing the
// view, and picking something only read what this Mac already has. A browser tab reopens its address with
// one click, so an address must never start anything either.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { elements, FREE, HANDLE, notFree, open, PROPERTY, restore, draft, type Opened } from "./harness";

const { Segmented } = await import("@/components/v2/Segmented");
const { ChatPage } = await import("../ChatPage");
const { ComposerPage } = await import("../ComposerPage");
const { ImageBox } = await import("../composer/ImageBox");
const { SourceRail } = await import("../composer/SourceRail");
const { studyTable } = await import("../composer/study");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { MediaPage } = await import("../MediaPage");
const { OverviewPage } = await import("../OverviewPage");
const { OwnPostsField } = await import("../OwnPosts");
const { DayDetails } = await import("../PlannerDetails");
const { ProfilesPage } = await import("../ProfilesPage");
const { SavedPage } = await import("../SavedPage");
const { SettingsPage } = await import("../SettingsPage");
const { TemplatesPage } = await import("../TemplatesPage");
const { TrackersPage } = await import("../TrackersPage");
const { XWizard } = await import("../XWizard");

afterEach(restore);

type Page = (props: { handle: string }) => unknown;
const Composer: Page = ({ handle }) => ComposerPage({ handle, study: studyTable() });
/** Each page, the addresses it's opened at, and its toolbar's views. */
const PAGES: [name: string, page: Page, views: string[]][] = [
  ["profiles", (() => ProfilesPage()) as Page, ["board", "cards"]],
  ["overview", OverviewPage, ["works", "week"]],
  ["composer", Composer, ["score", "write"]],
  ["ideas", IdeasPage, ["board", "table", "cards"]],
  ["saved", SavedPage, ["board", "timeline"]],
  ["templates", TemplatesPage, ["trade", "patterns"]],
  ["trackers", TrackersPage, ["timeline", "list"]],
  ["index", IndexPage, ["calendar", "index"]],
  ["media", MediaPage, ["table", "sheet"]],
  ["settings", SettingsPage, []],
  ["chat", ChatPage, []],
];

/** Everything the app puts in these pages' addresses, and things it never should. */
const ADDRESSES = [
  "", "view=works", "view=board", "view=table", "view=trade", "view=timeline", "view=calendar", "kind=thread&view=board", "show=draft", "best=saves",
  "section=images", "template=t1", "idea=i1", "draft=d1", "draft=d2", "mode=thread", "mode=video&at=2026-12-03T22:00", "chat=c1",
  "generate=1&preview=k1&index=1&q=hiking&prompt=Write+a+post&url=https://example.com/&run=1",
];

/** Long enough for what a page does after a pause (its score, and its list of sources). */
const PAUSE = 420;

describe("opening a page never spends", () => {
  for (const [name, page] of PAGES) {
    it(`${name}, at every address`, async () => {
      for (const search of ADDRESSES) {
        const p = await open(page, { handle: HANDLE }, { search });
        await p.settle(search === "" || search.startsWith("draft") || search.startsWith("generate") ? PAUSE : 0);
        assert.ok(p.asked.length > 0, "it loaded something, so this is really testing it");
        assert.deepEqual(notFree(p.lines()), [], `?${search}`);
        p.close();
      }
    });
  }
});

/** Presses everything that only picks something: rows, dots, chips, cards, filters, and every choice in a row of them. */
async function pickEverything(p: Opened): Promise<number> {
  const handlers = ["onPost", "onHour", "onDay", "onPick", "onWeekChange"] as const;
  let picked = 0;
  for (const el of elements(p.result())) {
    const props = el.props as Record<string, ((...args: unknown[]) => unknown) | undefined> & { disabled?: boolean; "aria-pressed"?: unknown };
    if (props["aria-pressed"] !== undefined && typeof props.onClick === "function" && !props.disabled) {
      props.onClick({ stopPropagation() {}, preventDefault() {} });
      picked += 1;
    }
    for (const name of handlers) {
      if (typeof props[name] === "function") {
        props[name]!(name === "onHour" ? 17 : name === "onWeekChange" ? new Date() : name === "onDay" ? "2026-12-02" : "t1");
        picked += 1;
      }
    }
    if (el.type === Segmented) {
      const { options, onChange } = el.props as unknown as { options: { value: string }[]; onChange: (v: string) => void };
      for (const o of [...options, options[0]]) onChange(o.value);
      picked += 1;
    }
    if (typeof props.onSlot === "function") {
      props.onSlot("2026-12-03", 22);
      picked += 1;
    }
  }
  await p.settle(60);
  return picked;
}

describe("looking around never spends", () => {
  /** Saving or unsaving an idea is a button that says so, not a pick. It's free, and a press can reach it. */
  const SAVING = /^PATCH \/api\/x\/ideas$/;
  for (const [name, page, views] of PAGES) {
    it(`${name}: every view, and everything that can be picked in it`, async () => {
      const p = await open(page, { handle: HANDLE });
      let picked = await pickEverything(p);
      for (const view of [...views, ...views]) {
        await p.view(view);
        picked += await pickEverything(p);
        picked += await pickEverything(p);
      }
      await p.settle(PAUSE);
      assert.deepEqual(notFree(p.lines()).filter((a) => !SAVING.test(a)), []);
      if (views.length) assert.ok(picked > 0, "there was something to pick");
      p.close();
    });
  }

  it("the two reads that cost money aren't on the free list", () => {
    for (const paid of ["GET /api/x/preview?topic=a&limit=10", "GET /api/x/provider-status?again=1", "POST /api/x/index", "POST /api/x/assets", "POST /api/x/compose", "POST /api/x/image", "POST /api/x/ideas/generate", "POST /api/x/triage", "POST /api/ai/chat", "PATCH /api/x/chats"]) {
      assert.ok(!FREE.some((re) => re.test(paid)), paid);
    }
  });
});

const count = (p: Opened, re: RegExp): number => p.lines().filter((a) => re.test(a)).length;
/** An answer that arrives only when the test says so. */
function held(value: unknown = {}) {
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { answer: async () => { await gate; return value; }, release: () => release() };
}

describe("ideas", () => {
  it("are generated once for each press, for the kind on screen, and not again while it runs", async () => {
    const wait = held({ generated: 6, signalsUsed: 2, usd: 0.006, population: "sub25k" });
    const p = await open(IdeasPage, { handle: HANDLE }, { search: "kind=thread", answers: { "POST /api/x/ideas/generate": wait.answer } });
    await p.press("Generate threads");
    assert.equal(p.control("Generate threads").disabled, true, "off while it runs");
    await p.view("board");
    wait.release();
    await p.settle();
    const sent = p.asked.filter((a) => a.line.startsWith("POST /api/x/ideas/generate"));
    assert.deepEqual(sent.map((a) => a.body), [{ property: PROPERTY, kinds: ["thread"], count: 6 }]);
    assert.equal(p.control("Generate threads").disabled, false);
    p.close();
  });
  it("preview and score only use the free score", async () => {
    const p = await open(IdeasPage, { handle: HANDLE });
    await p.press("Preview & score");
    assert.equal(count(p, /^POST \/api\/x\/score$/), 1);
    assert.deepEqual(notFree(p.lines()), []);
    p.close();
  });
});

describe("trackers", () => {
  it("read X only when Preview or Refresh is pressed, one at a time", async () => {
    const wait = held({ posts: [{ id: "9", handle: "a", text: "Hi", url: "", createdAt: "2026-11-30T10:00:00Z", likeCount: 1, retweetCount: 0, replyCount: 0, viewCount: null }] });
    const p = await open(TrackersPage, { handle: HANDLE }, { answers: { "GET /api/x/preview": wait.answer } });
    await p.press("Preview");
    assert.deepEqual(p.lines().filter((a) => a.includes("/preview")), ["GET /api/x/preview?property=x%3A%40example_outdoors&topic=topic%20k1&limit=10"]);
    assert.equal(p.control("Preview").disabled, true, "off while one loads");
    assert.equal(p.control("Refresh").disabled, true);
    wait.release();
    await p.settle();

    // Looking at it another way, and picking its posts, doesn't read it again.
    for (const view of ["timeline", "list", "timeline"]) {
      await p.view(view);
      await pickEverything(p);
    }
    assert.equal(count(p, /\/api\/x\/preview/), 1);
    await p.press("Preview to see its posts");
    assert.equal(count(p, /\/api\/x\/preview/), 2, "the other tracker, from its own button");
    await p.view("list");
    await p.press("Refresh");
    assert.equal(count(p, /\/api\/x\/preview/), 3);
    assert.deepEqual(notFree(p.lines()).filter((a) => !a.startsWith("GET /api/x/preview")), [], "and nothing was added, changed or indexed");
    p.close();
  });
  it("changing how often one refreshes keeps it switched off", async () => {
    const p = await open(TrackersPage, { handle: HANDLE });
    const select = elements(p.result()).find((el) => el.type === "select" && String(el.props?.["aria-label"]).startsWith("Refresh topic k1"));
    (select!.props!.onChange as (e: object) => void)({ target: { value: "60" } });
    await p.settle();
    const sent = p.asked.find((a) => a.line === "POST /api/x/trackers")!.body as { enabled: boolean; intervalMinutes: number };
    assert.deepEqual([sent.enabled, sent.intervalMinutes], [false, 60]);
    p.close();
  });
});

describe("the index", () => {
  it("reads X once for each press of Re-index, 50 posts unless told otherwise, and not while something else runs", async () => {
    const wait = held({ indexed: 3, usd: 0.015 });
    const p = await open(IndexPage, { handle: HANDLE }, { answers: { "POST /api/x/index": wait.answer } });
    await p.press("Re-index");
    assert.equal(p.control("Re-index").disabled, true);
    wait.release();
    await p.settle();
    assert.deepEqual(p.asked.filter((a) => a.line === "POST /api/x/index").map((a) => a.body), [{ property: PROPERTY, handle: HANDLE, limit: 50 }]);
    p.close();
  });
  it("the calendar reads the posts already stored, and Refresh asks X for nothing", async () => {
    const p = await open(IndexPage, { handle: HANDLE });
    assert.equal(count(p, /^GET \/api\/x\/posts/), 0, "not until it's opened");
    await p.view("calendar");
    assert.equal(count(p, /^GET \/api\/x\/posts/), 1);
    await p.press("Refresh");
    assert.deepEqual(notFree(p.lines()), []);
    p.close();
  });
  it("typing an address or text adds nothing", async () => {
    const p = await open(IndexPage, { handle: HANDLE });
    for (const el of elements(p.result())) {
      if (el.props?.id === "xn-url" || el.props?.id === "xn-text") (el.props.onChange as (e: object) => void)({ target: { value: "https://example.com/" } });
    }
    await p.settle(PAUSE);
    assert.deepEqual(notFree(p.lines()), []);
    p.close();
  });
});

describe("writing", () => {
  const rail = { property: PROPERTY, parts: 5, onParts() {}, onVideoMode() {}, videoMode: "script" as const, onResult() {}, onEnd() {}, place: "write w post 1", indexHref: "/" };
  it("starts only from its own buttons, once each, and they're off while one runs", async () => {
    const wait = held({ text: "Words" });
    const p = await open(SourceRail, { ...rail, mode: "post" as const }, { answers: { "POST /api/x/compose": wait.answer } });
    for (const el of elements(p.result())) {
      const { onChange, type } = el.props as { onChange?: (e: unknown) => void; type?: string };
      // The web search switch, and every field but the file one.
      if (onChange && type !== "file") onChange(typeof el.type === "function" && el.props?.on !== undefined ? false : { target: { value: "https://example.com/" } });
    }
    p.rerender({ ...rail, mode: "thread" });
    p.rerender({ ...rail, mode: "video" });
    await p.settle(PAUSE);
    assert.deepEqual(p.lines(), [], "typing, switching the search off, and changing the mode write nothing");
    await p.press("Generate from your index");
    for (const name of ["Generate from your index", "Page", "YouTube", "Write from this"]) assert.equal(p.control(name).disabled, true, name);
    wait.release();
    await p.settle();
    assert.deepEqual(p.lines(), ["POST /api/x/compose"]);
    assert.equal((p.asked[0].body as { webSearch: boolean }).webSearch, false, "and the search stays off when it's switched off");
    p.close();
  });

  it("using a template or an idea in the composer writes nothing", async () => {
    const p = await open(Composer, { handle: HANDLE }, { search: "template=t1" });
    await p.press(/One-liner/);
    await p.press(/Idea i2/);
    await p.settle(PAUSE);
    assert.deepEqual(notFree(p.lines()), []);
    p.close();
  });
});

describe("pictures", () => {
  const box = { property: PROPERTY, models: [], value: null, onChange() {}, onMade() {}, onEnd() {}, place: "picture w p 1", defaults: { aspect: "4:5", quality: "medium", model: null, provider: "openai" as const } };
  it("are made only by Generate, once for each press, and never without words", async () => {
    const empty = await open(ImageBox, { ...box, text: "  " });
    assert.equal(empty.control("Generate image").disabled, true);
    empty.close();

    const wait = held({ url: "/api/thumbs/file?name=new.png" });
    const p = await open(ImageBox, { ...box, text: "A post" }, { answers: { "POST /api/x/image": wait.answer } });
    for (const el of elements(p.result())) {
      if (el.type === "select" || el.type === "input") (el.props!.onChange as (e: object) => void)({ target: { value: "1:1" } });
    }
    await p.settle(PAUSE);
    assert.deepEqual(p.lines(), [], "choosing its settings makes nothing");
    await p.press("Generate image");
    assert.equal(p.control("Generating…").disabled, true);
    wait.release();
    await p.settle();
    assert.deepEqual(p.lines(), ["POST /api/x/image"]);
    p.close();
  });

  it("uploading one only stores it, as it says: no AI describes it, and it isn't indexed", async () => {
    const got: string[] = [];
    const p = await open(ImageBox, { ...box, text: "", onChange: (url: string | null) => void got.push(String(url)) }, {
      answers: { "POST /api/thumbs/upload": () => ({ assets: [{ url: "/api/thumbs/file?name=assets%2Fmine.png" }], failed: [] }) },
    });
    const tab = elements(p.result()).find((el) => el.props?.label === "Image source");
    (tab!.props!.onChange as (v: string) => void)("custom");
    await p.settle();
    const input = elements(p.result()).find((el) => el.props?.type === "file");
    (input!.props!.onChange as (e: object) => void)({ target: { files: [new File(["x"], "mine.png", { type: "image/png" })] } });
    await p.settle();
    assert.deepEqual(p.lines(), ["POST /api/thumbs/upload"]);
    assert.equal((p.asked[0].body as FormData).get("purpose"), "asset", "never one of Thumb AI's templates");
    assert.deepEqual(got, ["/api/thumbs/file?name=assets%2Fmine.png"], "the address it's really stored at, so it shows");
    p.close();
  });
});

describe("the planner", () => {
  const author = { name: "A", handle: "a" };
  const day = { drafts: [draft("d1"), draft("d2")] as never, day: "2026-12-02", property: PROPERTY, author, onClose() {}, onEdit() {}, onPlan() {}, onChanged() {} };
  it("indexes a post only when it's marked published", async () => {
    const p = await open(DayDetails, day, { answers: { "POST /api/x/publish": () => ({ published: 1, indexed: 1 }) } });
    assert.deepEqual(p.lines(), []);
    await p.press("Open X");
    assert.deepEqual(p.lines(), [], "handing it to X isn't publishing it");
    await p.press("Published?");
    assert.deepEqual(p.asked.map((a) => [a.line, a.body]), [["POST /api/x/publish", { property: PROPERTY, ids: ["d1"], published: true }]]);
    p.close();
  });
});

describe("setup", () => {
  it("checks the key once when it opens, then spends nothing until Create profile", async () => {
    const saved = { profile: { property: "x:@sample_new", handle: "sample_new" } };
    const p = await open(XWizard, { onDone() {}, onCancel() {} }, {
      answers: { "GET /api/x/provider-status": () => ({ configured: true, working: true, state: "ok", message: "Connected." }), "POST /api/x/profiles": () => saved },
    });
    assert.deepEqual(p.lines(), ["GET /api/x/provider", "GET /api/x/provider-status"], "whether X data is on, which is free, then its one look-up");
    const type = async (label: string, value: string) => {
      const field = elements(p.result()).find((el) => el.props?.label === label);
      const input = elements(field!.props!.children).find((el) => typeof el.props?.onChange === "function");
      const onChange = input!.props!.onChange as (v: unknown) => void;
      onChange(input!.type === "input" || input!.type === "textarea" ? { target: { value } } : value);
      await p.settle();
    };
    await p.press("Continue");
    await type("Profile name", "New");
    await p.press("Continue");
    await type("Handle", "sample_new");
    await p.press("Continue");
    await type("Account to learn from", "example_peakgear");
    await p.press("Add");
    await p.press("Continue");
    await p.press("Continue");
    (p.child(OwnPostsField) as unknown as { onChange: (v: object) => void }).onChange({ text: "One.\n\nTwo.", file: null });
    await p.settle();
    for (let i = 0; i < 3; i += 1) await p.press("Continue");
    assert.deepEqual([...new Set(p.lines().slice(2))], ["POST /api/x/profiles"], "each step only saves what was typed");
    await p.press("Create profile");
    assert.equal(count(p, /^POST \/api\/x\/accounts$/), 2, "the account, and the one to learn from");
    assert.equal(count(p, /^POST \/api\/x\/samples$/), 1);
    p.close();
  });
});

describe("the chat", () => {
  const answers = {
    "POST /api/x/triage": () => ({ mode: "tools" }),
    "POST /api/ai/chat": () => new Response('data: {"type":"content","delta":"Hello"}\n\n'),
    "POST /api/x/chats": () => ({ chat: { id: "c9", updatedAt: "2026-12-01T10:00:00.000Z" } }),
  };
  it("sends nothing when a saved chat is opened, or a new one is started", async () => {
    const p = await open(ChatPage, { handle: HANDLE }, { answers });
    await p.press(/^#1 A chat/);
    await p.press("Start a new conversation");
    await p.press("Hide history");
    await p.press("Show history");
    assert.deepEqual(notFree(p.lines()), []);
    p.close();
  });
  it("asks before each paid step, and makes a picture only from its button", async () => {
    const p = await open(ChatPage, { handle: HANDLE }, { answers: { ...answers, "POST /api/x/image": () => ({ url: "/api/thumbs/file?name=a.png" }) } });
    await p.press("What should I post today?");
    const sent = p.asked.filter((a) => a.line === "POST /api/ai/chat");
    assert.equal(sent.length, 1);
    const body = sent[0].body as { interactive: boolean; kbProperty: string };
    assert.deepEqual([body.interactive, body.kbProperty], [true, PROPERTY]);
    assert.equal(count(p, /\/api\/x\/image/), 0);
    await p.press("Image from this");
    assert.equal(count(p, /\/api\/x\/image/), 1);
    p.close();
  });
  it("stops when Stop is pressed, or when the page is left", async () => {
    for (const how of ["Stop", "leave"] as const) {
      let signal: AbortSignal | undefined;
      const p = await open(ChatPage, { handle: HANDLE }, { answers });
      const real = globalThis.fetch;
      globalThis.fetch = ((input: string, init?: { signal?: AbortSignal }) => {
        if (String(input) !== "/api/ai/chat") return real(input, init);
        signal = init?.signal;
        return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError"))));
      }) as typeof fetch;
      await p.press("What should I post today?");
      assert.equal(signal?.aborted, false);
      if (how === "Stop") await p.press("Stop");
      else p.close();
      assert.equal(signal?.aborted, true, how);
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (how === "Stop") p.close();
    }
  });
});
