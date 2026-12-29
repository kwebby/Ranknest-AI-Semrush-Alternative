// What a page does with paid work it didn't wait for: left part-way, reloaded, or started in another window.
// It shows what's still being made, puts each result where it was asked for, once, and only then says it has
// it. Opening a page never pays. The pretend app keeps its jobs by the same rules as lib/x/paid (which
// lib/x/__tests__/paid.test.ts checks), so asking for a result at the wrong time fails a test.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { draft, elements, HANDLE, notFree, open, profileOf, PROPERTY, refused, reload, restore, savedChats, savedDrafts, tracker, words, type Answers, type Opened, type Storage } from "./harness";

const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { ChatPage } = await import("../ChatPage");
const { threads } = await import("../chatThreads");
const { ComposerPage } = await import("../ComposerPage");
const { docs, docText } = await import("../composer/docBox");
const { ImageBox } = await import("../composer/ImageBox");
const { SourceRail } = await import("../composer/SourceRail");
const { studyTable } = await import("../composer/study");
const { askPicture, askWriting, picturePlace, works, writingPlace } = await import("../composer/work");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { handleOf } = await import("../logic");
const { OverviewPage } = await import("../OverviewPage");
const { PaidWork, stoppedWords } = await import("../PaidWork");
const { DayDetails } = await import("../PlannerDetails");
const { ProfilesPage } = await import("../ProfilesPage");
const { SettingsPage } = await import("../SettingsPage");
const { TrackersPage } = await import("../TrackersPage");
const { XWizard } = await import("../XWizard");

afterEach(restore);

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const PIC = (name: string) => `/api/thumbs/file?name=${name}.png`;
const Composer = ({ handle }: { handle: string }) => ComposerPage({ handle, study: studyTable() });

type Job = {
  id: string; kind: string; label: string; place: string | null; state: "running" | "done" | "stopped"; startedAt: number; endedAt: number | null;
  ready: boolean; problem: string | null; unsure: boolean; kept: boolean; result: object;
};

/** The app's paid jobs. What's asked of them is written down, in order. */
function jobs(...list: Partial<Job>[]) {
  const all = new Map<string, Job>();
  const did: string[] = [];
  let next = 0;
  const add = (j: Partial<Job>): Job => {
    const id = j.id ?? `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
    const job: Job = {
      kind: "write", label: "Post about boots", place: null, state: "done", startedAt: Date.now() - 180_000, endedAt: Date.now() - 60_000,
      ready: (j.state ?? "done") === "done", problem: null, unsure: false, kept: false, result: {}, ...j, id,
    };
    all.set(id, job);
    return job;
  };
  list.forEach(add);
  const state = { down: false, refuseTaken: false };
  const answers: Answers = {
    "GET /api/x/paid": () => {
      if (state.down) return Response.json({ error: "failed", message: "No." }, { status: 500 });
      return { jobs: [...all.values()].map(({ result: _, ...view }) => view) };
    },
    "POST /api/x/paid": (_, body) => {
      const { property, id, action } = body as { property: string; id: string; action: string };
      did.push(`${action} ${id.slice(-1)}`);
      assert.equal(property, PROPERTY);
      const job = all.get(id);
      const no = (status: number) => Response.json({ error: "no", message: "No." }, { status });
      if (action === "open") {
        if (!job || job.state !== "done" || !job.ready) return no(409);
        if (job.kind !== "preview") job.ready = false;
        return { ...job.result, paid: { id, how: "earlier", at: job.endedAt } };
      }
      if (!job || job.state === "running") return no(404);
      if (action === "taken") {
        if (state.refuseTaken) return no(500);
        if (job.state !== "done") return no(404);
        all.delete(id);
        return { ok: true };
      }
      if (action === "dismiss") {
        all.delete(id);
        return { ok: true };
      }
      if (!job.kept) return no(409);
      Object.assign(job, { state: "done", ready: false, kept: false });
      return { ...job.result, paid: { id, how: "earlier", at: Date.now() } };
    },
  };
  return { all, did, state, answers, add, left: () => [...all.values()].map((j) => j.id.slice(-1)) };
}

const text = (p: Opened) => elements(p.result()).flatMap((el) => Object.values(el.props ?? {}).filter((v): v is string => typeof v === "string")).join(" | ") + words(p.result()).replace(/\s+/g, " ");
const areas = (p: Opened) => elements(p.result()).filter((el) => el.type === "textarea").map((el) => el.props as unknown as { value: string; onChange(e: object): void });
const shown = (p: Opened) => areas(p).map((a) => a.value);
const typeIn = async (p: Opened, at: number, value: string) => {
  areas(p)[at].onChange({ target: { value } });
  await p.settle();
};
const compose = (search: string, answers: Answers, storage?: Storage) => open(Composer, { handle: HANDLE }, { search, answers, storage });
const paidWork = (p: Opened) => p.child(PaidWork) as unknown as { work: { jobs: Job[]; unknown: boolean; finish(j: Job): Promise<string | null>; dismiss(j: Job): Promise<string | null> }; jobs?: Job[] };
const listed = (p: Opened) => (paidWork(p).jobs ?? paidWork(p).work.jobs).map((j) => j.label);
/** Requests that can cost money: anything that isn't free, and isn't about a job that's already there. */
const spending = (p: Opened) => notFree(p.lines()).filter((a) => a !== "POST /api/x/paid" && !a.startsWith("POST /api/x/drafts") && !a.startsWith("POST /api/x/chats"));
/** Looks at the list now, as coming back to the window does. */
const look = async (p: Opened & { fire(event: string): boolean }) => {
  p.fire("focus");
  await p.settle();
  await p.settle(20);
};
const onWork = () => works.all()[0];

/* ------------------------------------------------------------------ every page */

describe("a page that's opened while something is being made", () => {
  const running = { state: "running", endedAt: null } as const;
  it("shows that, keeps its button off, and pays for nothing", async () => {
    const composer = jobs();
    const first = await compose("", composer.answers);
    const w = onWork();
    composer.add({ ...running, kind: "write", place: writingPlace(askWriting(w)) });
    composer.add({ ...running, kind: "picture", place: picturePlace(askPicture(w, w.content.post.id)) });
    composer.add({ ...running, kind: "read", place: "read" });
    composer.add({ ...running, kind: "write", label: "A thread for something else", place: `write ${B} thread 0000000000000000` });
    await look(first);
    const rail = first.child(SourceRail) as unknown as { writing: boolean; reading: boolean };
    const box = first.child(ImageBox) as unknown as { making: boolean };
    assert.deepEqual([rail.writing, rail.reading, box.making], [true, true, true]);
    assert.deepEqual(listed(first), ["A thread for something else"], "only what isn't shown where it belongs");
    assert.deepEqual([spending(first), composer.did], [[], []]);
    first.close();
    restore();

    const others: [string, (a: Answers) => Promise<Opened>, Partial<Job>, (p: Opened) => boolean][] = [
      ["ideas", (answers) => open(IdeasPage, { handle: HANDLE }, { answers }), { kind: "ideas", label: "Ideas for posts", place: "ideas post" }, (p) => p.control("Generate posts").disabled === true],
      ["index", (answers) => open(IndexPage, { handle: HANDLE }, { answers }), { kind: "posts", label: "@example_outdoors's latest posts", place: `posts ${HANDLE}` }, (p) => p.control("Re-index").disabled === true],
      ["chat", (answers) => open(ChatPage, { handle: HANDLE }, { answers, search: "chat=c1" }), { kind: "picture", label: "Picture", place: "chat c1" }, (p) => p.control("Image from this").disabled === true],
      ["trackers", (answers) => open(TrackersPage, { handle: HANDLE }, { answers }), { kind: "preview", label: "topic k1", place: "tracker k1" }, (p) => p.control("Preview").disabled === true && p.control("Refresh").disabled === true],
    ];
    for (const [what, page, job, off] of others) {
      const app = jobs({ ...running, ...job });
      const p = await page(app.answers);
      if (what === "chat") {
        // The address is read from the window.
        await p.press(/A chat/);
      }
      assert.equal(off(p), true, what);
      assert.deepEqual([spending(p), app.did], [[], []], what);
      p.close();
      restore();
    }
  });

  it("only shows its own kind of work", async () => {
    const app = jobs(
      { ...running, kind: "write", label: "Writing" }, { ...running, kind: "picture", label: "A chat picture", place: "chat x" }, { ...running, kind: "ideas", label: "Ideas" },
      { ...running, kind: "posts", label: "Posts" }, { ...running, kind: "source", label: "Source" }, { ...running, kind: "samples", label: "Samples" }, { ...running, kind: "account", label: "Account" },
      { ...running, kind: "preview", label: "Preview" }, { ...running, kind: "publish", label: "Publish" }, { ...running, kind: "chat", label: "Chat" },
    );
    const seen: Record<string, string[]> = {};
    for (const [what, page] of [
      ["composer", () => compose("", app.answers)], ["ideas", () => open(IdeasPage, { handle: HANDLE }, { answers: app.answers })], ["index", () => open(IndexPage, { handle: HANDLE }, { answers: app.answers })],
      ["chat", () => open(ChatPage, { handle: HANDLE }, { answers: app.answers })], ["trackers", () => open(TrackersPage, { handle: HANDLE }, { answers: app.answers })], ["overview", () => open(OverviewPage, { handle: HANDLE }, { answers: app.answers })],
    ] as [string, () => Promise<Opened>][]) {
      const p = await page();
      seen[what] = listed(p);
      p.close();
      restore();
    }
    assert.deepEqual(seen, {
      composer: ["Writing"], ideas: ["Ideas"], index: ["Posts", "Source", "Samples", "Account"], chat: ["A chat picture", "Chat"], trackers: ["Preview"], overview: ["Publish"],
    }, "and every kind has a page");
  });

  it("says so when it can't find out, and finds out later", async () => {
    const app = jobs({ ...running, kind: "ideas", label: "Ideas for posts", place: "ideas post" });
    app.state.down = true;
    const p = await open(IdeasPage, { handle: HANDLE }, { answers: app.answers });
    assert.equal(paidWork(p).work.unknown, true);
    const notice = await open(PaidWork, { work: paidWork(p).work as never });
    assert.match(text(notice), /can't check what's already being made\. It's trying again, and it won't pay for anything until it can/);
    notice.close();
    p.close();
    restore();
    app.state.down = false;
    const back = await open(IdeasPage, { handle: HANDLE }, { answers: app.answers });
    assert.deepEqual([paidWork(back).work.unknown, listed(back)], [false, ["Ideas for posts"]]);
    back.close();
  });

  it("looks again by itself until the result is there", async () => {
    const app = jobs();
    const made = app.add({ state: "running", ready: false, endedAt: null, kind: "ideas", place: "ideas post", result: { generated: 2, signalsUsed: 1, usd: 0, population: "sub25k" } });
    const p = await open(IdeasPage, { handle: HANDLE }, { answers: app.answers });
    assert.deepEqual(app.did, []);
    Object.assign(made, { state: "done", ready: true, endedAt: Date.now() });
    await p.settle(2200);
    assert.match(text(p), /2 ideas from 1 live signal .*You asked for these 3m ago\. Nothing more was paid for\./);
    assert.deepEqual([app.did, app.left(), spending(p)], [["open 1", "taken 1"], [], []]);
    p.close();
  });
});

/* ------------------------------------------------------------------ the composer */

describe("writing that was paid for, and the page left", () => {
  const result = { mode: "post", title: "Boots", text: "Paid words", parts: [] };

  it("goes back in its own work, after leaving or a reload, and is only then taken", async () => {
    for (const how of ["leaving", "a reload"] as const) {
      const storage: Storage = new Map();
      const server = savedDrafts(draft(A, { tweets: [{ text: "Mine", assetIds: [] }] }));
      const app = jobs();
      const answers = { ...server.answers, ...app.answers };
      const p = await compose(`draft=${A}`, answers, storage);
      await typeIn(p, 0, "Mine, edited");
      const job = app.add({ place: writingPlace(askWriting(onWork())), result });
      p.close();
      if (how === "a reload") reload();
      const back = await compose(`draft=${A}`, answers, storage);
      assert.equal(shown(back).at(-1), "Paid words", how);
      assert.match(text(back), /Post about boots, asked for 3m ago\. Nothing more was paid for\./);
      assert.deepEqual([app.did, app.all.has(job.id), spending(back)], [["open 1", "taken 1"], false, []], how);
      assert.ok([...storage.entries()].some(([k, v]) => k.startsWith("seofy.xmaster.unsaved.") && v.includes("Paid words")), "it was copied first");
      back.close();
      restore();
    }
  });

  it("is kept beside words written since, and never replaces them", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Mine", assetIds: [] }] }));
    const app = jobs();
    const answers = { ...server.answers, ...app.answers };
    const p = await compose(`draft=${A}`, answers);
    const place = writingPlace(askWriting(onWork()));
    await typeIn(p, 0, "Newer words");
    app.add({ place, result });
    p.close();
    const back = await compose(`draft=${A}`, answers);
    assert.equal(shown(back).at(-1), "Newer words");
    await back.press("Open Boots");
    assert.equal(shown(back).at(-1), "Paid words");
    assert.deepEqual([app.did, server.rows.size], [["open 1", "taken 1"], 1], "and nothing was saved");
    back.close();
  });

  it("is on screen when what it was for is gone and nothing else is written there, whatever kind it was", async () => {
    const app = jobs({ place: `write ${B} thread 0123456789abcdef`, label: "Thread", result: { mode: "thread", title: "T", parts: ["One", "Two"] } });
    const p = await compose("", { ...savedDrafts().answers, ...app.answers });
    assert.deepEqual([shown(p).slice(0, 2), app.did], [["One", "Two"], ["open 1", "taken 1"]]);
    p.close();
  });

  it("stays with the app if this browser can't keep a copy, until it's saved", async () => {
    const full: Storage = new Map();
    full.set = () => { throw new DOMException("No room", "QuotaExceededError"); };
    const server = savedDrafts();
    const app = jobs({ place: `write ${B} post 0123456789abcdef`, result });
    const answers = { ...server.answers, ...app.answers };
    const p = await compose("", answers, full);
    assert.deepEqual([shown(p).at(-1), app.did], ["Paid words", ["open 1"]], "a reload would lose it, so it isn't taken");
    await look(p);
    Object.assign(app.all.get("00000000-0000-4000-8000-000000000001")!, { ready: true });
    await look(p);
    assert.deepEqual(app.did, ["open 1"], "and it isn't put in twice meanwhile");
    p.close();
    const second = await compose("", answers, full);
    assert.deepEqual([shown(second).at(-1), works.all().length, app.did], ["Paid words", 1, ["open 1"]], "nor when the page is opened again");
    second.close();
    reload();
    const back = await compose("", answers, full);
    assert.deepEqual([shown(back).at(-1), app.did], ["Paid words", ["open 1", "open 1"]], "so after a reload, it's still there");
    await back.press("Save");
    assert.deepEqual([[...server.rows.values()].map((d) => d.tweets[0].text), app.did.at(-1), app.left()], [["Paid words"], "taken 1", []]);
    back.close();
  });

  it("is put in once, even if the app didn't hear that it was", async () => {
    const storage: Storage = new Map();
    const app = jobs({ place: `write ${B} post 0123456789abcdef`, result });
    app.state.refuseTaken = true;
    const answers = { ...savedDrafts().answers, ...app.answers };
    const p = await compose("", answers, storage);
    assert.equal(shown(p).at(-1), "Paid words");
    p.close();
    reload();
    Object.assign([...app.all.values()][0], { ready: true });
    app.state.refuseTaken = false;
    const back = await compose("", answers, storage);
    assert.deepEqual([works.all().filter((w) => w.content.post.text === "Paid words").length, app.did, app.left()], [1, ["open 1", "taken 1", "taken 1"], []]);
    back.close();
    reload();
    assert.equal([...storage.keys()].includes("seofy.xmaster.taken"), false, "and it's forgotten once the app knows");
  });

  it("isn't lost when its work was discarded meanwhile", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Saved", assetIds: [] }] }), draft(B, { tweets: [{ text: "Other", assetIds: [] }] }));
    const app = jobs();
    const p = await compose(`draft=${A}`, { ...server.answers, ...app.answers });
    const { place, onStart, onResult } = p.child(SourceRail) as unknown as { place: string; onStart(): () => void; onResult(r: object): void };
    const arrived = onStart();
    await p.go(`draft=${B}`);
    works.remove(place.split(" ")[1]);
    const job = app.add({ place, result });
    onResult({ ...result, paid: { id: job.id, how: "new", at: 1 } });
    arrived();
    await p.settle();
    assert.equal(shown(p).at(-1), "Other");
    assert.ok(p.has("Open Boots"));
    assert.deepEqual(app.did, ["taken 1"]);
    p.close();
  });
});

describe("a picture that was paid for, and the page left", () => {
  const thread = (texts: string[]) => draft(A, { kind: "thread", tweets: texts.map((t) => ({ text: t, assetIds: [] })) });

  it("goes back to its own post, and is only then taken", async () => {
    const storage: Storage = new Map();
    const server = savedDrafts(thread(["One", "Two"]));
    const app = jobs();
    const answers = { ...server.answers, ...app.answers };
    const p = await compose(`draft=${A}`, answers, storage);
    await typeIn(p, 1, "Two, edited");
    const w = onWork();
    app.add({ kind: "picture", place: picturePlace(askPicture(w, w.content.parts[1].id)), result: { url: PIC("two") } });
    p.close();
    reload();
    const back = await compose(`draft=${A}`, answers, storage);
    assert.deepEqual(onWork().content.parts.map((x) => x.images), [[], [PIC("two")]]);
    assert.deepEqual([app.did, spending(back)], [["open 1", "taken 1"], []]);
    await look(back);
    assert.deepEqual(onWork().content.parts.map((x) => x.images), [[], [PIC("two")]], "once");
    back.close();
  });

  it("never replaces one that was added since, and is never lost: it can be used or dismissed", async () => {
    for (const choose of ["use", "dismiss"] as const) {
      const server = savedDrafts(draft(A, { tweets: [{ text: "Mine", assetIds: [PIC("old")] }] }));
      const app = jobs();
      const answers = { ...server.answers, ...app.answers };
      const p = await compose(`draft=${A}`, answers);
      const w = onWork();
      const place = picturePlace(askPicture(w, w.content.post.id));
      (p.child(ImageBox).onChange as (u: string) => void)(PIC("uploaded"));
      await p.settle();
      app.add({ kind: "picture", place, result: { url: PIC("made") } });
      await look(p);
      assert.deepEqual([onWork().content.post.images, app.did], [[PIC("uploaded")], ["open 1"]], "the app still keeps it");
      assert.match(text(p), /A picture is ready/);
      await p.press(choose === "use" ? "Use on this post" : "Dismiss picture 1");
      assert.deepEqual([onWork().content.post.images, app.did, app.left()], [choose === "use" ? [PIC("made"), PIC("uploaded")] : [PIC("uploaded")], ["open 1", "taken 1"], []]);
      assert.equal(/A picture is ready/.test(text(p)), false);
      p.close();
      restore();
    }
  });

  it("is offered when its post is gone, even after a reload, and a video can't take it", async () => {
    const app = jobs({ kind: "picture", place: `picture ${B} ${A} 0123456789abcdef`, result: { url: PIC("lonely") } });
    const answers = { ...savedDrafts().answers, ...app.answers };
    const p = await compose("mode=video", answers);
    assert.match(text(p), /A picture is ready/);
    assert.equal(p.has("Use on this post"), false);
    p.close();
    reload();
    Object.assign([...app.all.values()][0], { ready: true });
    const back = await compose("mode=thread", answers);
    await back.press("Use on post 1");
    assert.deepEqual([onWork().content.parts[0].images, app.did], [[PIC("lonely")], ["open 1", "open 1", "taken 1"]]);
    back.close();
  });

  it("with no post to go to, as from before this was remembered, is offered too", async () => {
    const app = jobs({ kind: "picture", place: null, result: { url: PIC("old") } });
    const p = await compose("", { ...savedDrafts().answers, ...app.answers });
    assert.deepEqual([/A picture is ready/.test(text(p)), app.did], [true, ["open 1"]]);
    p.close();
  });
});

describe("text an AI was paid to read", () => {
  it("is in the document box, through leaving and reloading, and is added once", async () => {
    const storage: Storage = new Map();
    const app = jobs({ kind: "read", place: "read", label: "Reading a.png", result: { text: "Words in the picture", name: "a.png" } });
    const answers = { ...savedDrafts().answers, ...app.answers };
    docs.put({ id: PROPERTY, text: "My notes", copied: true });
    const p = await compose("", answers, storage);
    assert.deepEqual([docText(PROPERTY), app.did], ["My notes\n\nWords in the picture", ["open 1", "taken 1"]]);
    p.close();
    reload();
    const rail = { property: PROPERTY, mode: "post" as const, parts: 5, onParts() {}, videoMode: "script" as const, onVideoMode() {}, onResult() {}, onEnd() {}, place: "write w post 1", indexHref: "/" };
    const back = await compose("", answers, storage);
    const box = await open(SourceRail, rail, { storage });
    assert.equal((elements(box.result()).find((el) => el.props?.id === "xc-doc")!.props as { value: string }).value, "My notes\n\nWords in the picture");
    box.close();
    back.close();
  });

  it("is sent with its profile, so it can be given back", async () => {
    let form: FormData | null = null;
    const p = await open(SourceRail, { property: PROPERTY, mode: "post" as const, parts: 5, onParts() {}, videoMode: "script" as const, onVideoMode() {}, onResult() {}, onEnd() {}, place: "write w post 1", indexHref: "/" }, {
      answers: { "POST /api/x/extract": (_, body) => ((form = body as FormData), { text: "Read", name: "a.png" }) },
    });
    const input = elements(p.result()).find((el) => el.props?.type === "file");
    (input!.props!.onChange as (e: object) => void)({ target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await p.settle();
    assert.deepEqual([form!.get("property"), docText(PROPERTY)], [PROPERTY, "Read"]);
    p.close();
  });
});

/* ------------------------------------------------------------------ chat */

describe("a chat's picture that was paid for, and the page left", () => {
  const row = (id: string) => ({ id, seq: 1, property: PROPERTY, title: "Boots", messages: [{ role: "user", content: "Boots?" }, { role: "assistant", content: "Wax them." }], indexedAt: null, updatedAt: "2026-11-30T10:00:00.000Z" });

  it("goes in its own conversation, even one too old for the list, is saved once, and only then taken", async () => {
    const server = savedChats(row(A), row(B));
    const app = jobs({ kind: "picture", place: `chat ${A}`, result: { url: PIC("chat") } });
    const before = server.all()[B];
    const p = await open(ChatPage, { handle: HANDLE }, {
      // The list has only the newest. Looking one up by its id finds it.
      answers: { ...server.answers, ...app.answers, "GET /api/x/chats": (u) => (u.searchParams.has("id") ? { chat: server.rows.get(u.searchParams.get("id")!) ?? null } : { chats: [row(B)] }) },
    });
    await p.settle(20);
    assert.deepEqual(server.rows.get(A)!.messages.map((m) => m.content), ["Boots?", "Wax them.", `![generated image](${PIC("chat")})`]);
    assert.deepEqual([server.all()[B], app.did, spending(p)], [before, ["open 1", "taken 1"], []]);
    // Given again (the app never heard it was taken): it isn't added twice.
    app.add({ kind: "picture", place: `chat ${A}`, result: { url: PIC("chat") } });
    reload();
    await look(p);
    assert.equal(server.rows.get(A)!.messages.length, 3);
    p.close();
  });

  it("waits if its conversation can't be looked up, and is never put in another", async () => {
    const server = savedChats(row(A));
    const app = jobs({ kind: "picture", place: `chat ${A}`, result: { url: PIC("chat") } });
    let down = true;
    const p = await open(ChatPage, { handle: HANDLE }, {
      answers: { ...server.answers, ...app.answers, "GET /api/x/chats": (u) => (u.searchParams.has("id") ? (down ? Response.json({ error: "failed" }, { status: 500 }) : { chat: server.rows.get(A) }) : { chats: [] }) },
    });
    await p.settle(20);
    assert.deepEqual([server.rows.get(A)!.messages.length, app.did, /can't be found/.test(text(p))], [2, ["open 1"], false]);
    down = false;
    Object.assign([...app.all.values()][0], { ready: true });
    await look(p);
    assert.deepEqual([server.rows.get(A)!.messages.length, app.left()], [3, []]);
    p.close();
  });

  it("isn't taken when its conversation is gone, until the user has been told where it is", async () => {
    const app = jobs({ kind: "picture", place: `chat ${A}`, result: { url: PIC("chat") } });
    const p = await open(ChatPage, { handle: HANDLE }, { answers: { ...savedChats().answers, ...app.answers } });
    await p.settle(20);
    assert.match(text(p), /A picture is ready, but its conversation can't be found any more/);
    assert.deepEqual([app.did, threads.all().length], [["open 1"], 0]);
    await p.press("Dismiss");
    assert.deepEqual([app.did, app.left()], [["open 1", "taken 1"], []]);
    p.close();
  });
});

describe("a chat's words that haven't been sent", () => {
  const chats = () => savedChats({ id: A, seq: 1, property: PROPERTY, title: "Boots", messages: [{ role: "user", content: "Boots?" }], updatedAt: "2026-11-30T10:00:00.000Z" });
  it("are kept through leaving and reloading, each in its own conversation, and go once they're sent", async () => {
    for (const how of ["leaving", "a reload"] as const) {
      const storage: Storage = new Map();
      const server = chats();
      const openChat = () => open(ChatPage, { handle: HANDLE }, { answers: server.answers, storage });
      const p = await openChat();
      await typeIn(p, 0, "For a new one");
      await p.press(/Boots/);
      await typeIn(p, 0, "For the boots one");
      p.close();
      if (how === "a reload") reload();
      const back = await openChat();
      assert.equal(shown(back)[0], "For a new one", how);
      await back.press(/Boots/);
      assert.equal(shown(back)[0], "For the boots one", how);
      await typeIn(back, 0, "");
      back.close();
      reload();
      const last = await openChat();
      await last.press(/Boots/);
      assert.equal(shown(last)[0], "");
      last.close();
      restore();
    }
  });
});

/* ------------------------------------------------------------------ saved by the app already */

describe("results that are already saved", () => {
  it("are shown and taken: posts, sources and ideas", async () => {
    for (const [page, job, said] of [
      [IndexPage, { kind: "posts", label: "@boots's latest posts", place: "posts boots", result: { indexed: 9, retweetsExcluded: 1, usd: 0.0015 } }, /@boots: 9 posts indexed, 1 repost skipped\. Read from X for \$0\.0015\. You asked for this 3m ago\. Nothing more was paid for\./],
      [IndexPage, { kind: "source", label: "notes.pdf", place: "source", result: { ok: true, chunks: 2 } }, /notes\.pdf: Indexed into 2 chunks\. You asked for this 3m ago/],
      [IdeasPage, { kind: "ideas", label: "Ideas for posts", place: "ideas post", result: { generated: 1, signalsUsed: 0, usd: 0, population: "sub25k" } }, /1 ideas from 0 live signals/],
    ] as [(p: { handle: string }) => unknown, Partial<Job>, RegExp][]) {
      const app = jobs(job);
      const p = await open(page, { handle: HANDLE }, { answers: app.answers });
      await p.settle(20);
      assert.match(text(p), said);
      assert.deepEqual([app.did, spending(p)], [["open 1", "taken 1"], []], String(job.kind));
      p.close();
      restore();
    }
  });

  it("that a request got without paying say so", async () => {
    for (const [how, said] of [["joined", /already being made, so you get the same result\. Nothing more was paid for/], ["earlier", /already been made, so nothing new was paid for/]] as const) {
      const paid = { id: A, how, at: 1 };
      const ideas = await open(IdeasPage, { handle: HANDLE }, { answers: { "POST /api/x/ideas/generate": () => ({ generated: 1, signalsUsed: 0, population: "sub25k", paid }), "POST /api/x/paid": () => ({ ok: true }) } });
      await ideas.press("Generate posts");
      assert.match(text(ideas), said, `ideas ${how}`);
      ideas.close();
      restore();
      const index = await open(IndexPage, { handle: HANDLE }, { answers: { "POST /api/x/index": () => ({ indexed: 1, usd: 0, paid }), "POST /api/x/paid": () => ({ ok: true }) } });
      await index.press("Re-index");
      assert.match(text(index), said, `index ${how}`);
      index.close();
      restore();
      const server = savedDrafts();
      const p = await compose("", { ...server.answers, "POST /api/x/paid": () => ({ ok: true }) });
      (p.child(SourceRail).onResult as (r: object) => void)({ text: "Paid words", materialLabel: "notes", paid });
      await p.settle();
      assert.match(text(p), said, `composer ${how}`);
      p.close();
      restore();
    }
  });
});

describe("a tracker's preview", () => {
  const post = (id: string, words: string) => ({ id, handle: "a", text: words, url: "", createdAt: "2026-11-30T10:00:00Z", likeCount: 1, retweetCount: 0, replyCount: 0, viewCount: null });
  it("is there on every visit for free. Only Refresh pays for another, and deleting its tracker lets it go", async () => {
    const app = jobs({ kind: "preview", place: "tracker k1", result: { posts: [post("1", "From before")] } });
    const answers: Answers = { ...app.answers, "GET /api/x/preview": () => {
      const made = app.add({ kind: "preview", place: "tracker k1", endedAt: Date.now(), result: { posts: [post("2", "Newer")] } });
      return { posts: [post("2", "Newer")], paid: { id: made.id, how: "new", at: made.endedAt } };
    } };
    const previews = (p: Opened) => elements(p.result()).filter((el) => typeof el.props?.text === "string" && "counts" in el.props).map((el) => el.props!.text);
    for (let visit = 0; visit < 2; visit += 1) {
      const p = await open(TrackersPage, { handle: HANDLE }, { answers });
      await p.settle(20);
      assert.deepEqual(previews(p), ["From before"], `visit ${visit}`);
      assert.match(text(p), /Data from X, read 1m ago\. Only Refresh reads X again\./);
      await p.press("Preview");
      assert.deepEqual([spending(p), app.left()], [[], ["1"]], "Preview shows the one that's here");
      p.close();
      reload();
    }
    const p = await open(TrackersPage, { handle: HANDLE }, { answers });
    await p.settle(20);
    await p.press("Refresh");
    assert.deepEqual([previews(p), spending(p).length, app.left()], [["Newer"], 1, ["2"]]);
    assert.ok(app.did.lastIndexOf("taken 1") === app.did.length - 1 || app.did.includes("taken 1"));
    await p.press("Delete tracker topic k1");
    (p.child(ConfirmDialog).onConfirm as () => void)();
    await p.settle(20);
    assert.deepEqual([app.left(), tracker("k1").id], [[], "k1"]);
    p.close();
  });

  it("that fails to refresh keeps showing the old one", async () => {
    const app = jobs({ kind: "preview", place: "tracker k1", result: { posts: [post("1", "From before")] } });
    const p = await open(TrackersPage, { handle: HANDLE }, { answers: { ...app.answers, "GET /api/x/preview": () => refused("X didn't answer.")(() => Response.json({})) } });
    await p.settle(20);
    await p.press("Refresh");
    assert.match(text(p), /X didn't answer\..*From before|From before.*X didn't answer\./s);
    p.close();
  });
});

/* ------------------------------------------------------------------ what stopped */

describe("work that stopped part-way", () => {
  const stopped = { state: "stopped", ready: false, problem: "the disk is full" } as const;

  it("says why, and what that means for money", () => {
    const base = { problem: "It closed", unsure: false, kept: false };
    assert.equal(stoppedWords(base), "It closed.");
    assert.equal(stoppedWords({ ...base, unsure: true }), "It closed. It may already have been charged.");
    assert.equal(stoppedWords({ ...base, kept: true }), "It closed. What was already paid for is kept, and won't be paid for again.");
  });

  it("is finished for free, and its result is put in and taken. Pressed twice, it's done once", async () => {
    const app = jobs({ ...stopped, kind: "ideas", label: "Ideas for posts", kept: true, result: { generated: 4, signalsUsed: 0, usd: 0, population: "sub25k" } });
    const p = await open(IdeasPage, { handle: HANDLE }, { answers: app.answers });
    const panel = await open(PaidWork, paidWork(p) as never, { answers: app.answers });
    const press = panel.control("Finish Ideas for posts for free").onClick as () => void;
    press();
    press();
    await panel.settle(20);
    await p.settle(20);
    assert.deepEqual(app.did.filter((x) => x !== "open 1"), ["finish 1", "taken 1"]);
    assert.deepEqual(app.left(), []);
    assert.equal(spending(p).length + spending(panel).length, 0);
    panel.close();
    p.close();
  });

  it("asks before throwing away what was paid for, and doesn't ask when nothing was kept", async () => {
    for (const kept of [true, false]) {
      const app = jobs({ ...stopped, kind: "ideas", label: "Ideas for posts", kept, unsure: !kept });
      const p = await open(IdeasPage, { handle: HANDLE }, { answers: app.answers });
      const panel = await open(PaidWork, paidWork(p) as never, { answers: app.answers });
      assert.equal(panel.has("Finish Ideas for posts for free"), kept);
      await panel.press("Dismiss Ideas for posts");
      if (kept) {
        assert.deepEqual(app.did, []);
        const ask = panel.child(ConfirmDialog) as unknown as { detail: string; onCancel(): void; onConfirm(): void };
        assert.match(ask.detail, /asking for this again pays for all of it/);
        ask.onCancel();
        await panel.settle();
        assert.deepEqual([app.did, app.left()], [[], ["1"]]);
        await panel.press("Dismiss Ideas for posts");
        (panel.child(ConfirmDialog) as unknown as { onConfirm(): void }).onConfirm();
        await panel.settle(20);
      }
      assert.deepEqual([app.did, app.left()], [["dismiss 1"], []]);
      panel.close();
      p.close();
      restore();
    }
  });
});

describe("marking posts published", () => {
  const author = { name: "A", handle: "a" };
  const day = { drafts: [draft(A), draft(B)] as never, day: "2026-12-02", property: PROPERTY, author, onClose() {}, onEdit() {}, onPlan() {}, onChanged() {} };
  it("is off for a post that's already being marked, from any window", async () => {
    const p = await open(DayDetails, { ...day, publishing: [A] });
    const buttons = elements(p.result()).filter((el) => /^Published\?$/.test(words(el).trim()) && el.props?.onClick).map((el) => el.props!.disabled);
    assert.deepEqual([buttons, p.control(/^Mark all/).disabled], [[true, false], true]);
    p.close();
  });
  it("says what wasn't marked when it stopped part-way", async () => {
    const p = await open(DayDetails, day, { answers: { "POST /api/x/publish": () => ({ published: 1, missed: 1, stopped: true, message: "Marked 1 published. The rest weren't: no." }) } });
    await p.press(/^Mark all/);
    assert.match(text(p), /Marked 1 published\. The rest weren't: no\./);
    p.close();
  });
  it("shows on the overview when it has ended, though it was asked for in another window", async () => {
    const app = jobs({ kind: "publish", label: "#1 A", place: `publish ${A}`, state: "running", ready: false, endedAt: null });
    const p = await open(OverviewPage, { handle: HANDLE }, { answers: app.answers });
    const loads = () => p.lines().filter((x) => x.startsWith("GET /api/x/drafts")).length;
    const before = loads();
    app.all.clear();
    await look(p);
    assert.equal(loads(), before + 1);
    p.close();
  });
});

/* ------------------------------------------------------------------ setup and settings */

describe("setup", () => {
  const status = { configured: true, working: true, state: "ok", message: "Connected." };
  const wizard = (answers: Answers, done: object[] = []) => open(XWizard, { onDone: (x: object) => void done.push(x), onCancel() {} }, { answers: { "GET /api/x/provider-status": () => status, ...answers } });
  const type = async (p: Opened, placeholder: RegExp, value: string) => {
    const el = elements(p.result()).find((x) => placeholder.test(String(x.props?.placeholder ?? "")))!;
    (el.props!.onChange as (v: unknown) => void)(typeof el.type === "function" ? value : { target: { value } });
    await p.settle();
  };

  it("finds the handle in a link, and never takes something else for one", () => {
    for (const [from, to] of [
      ["@boots", "boots"], [" Boots_1 ", "Boots_1"], ["https://x.com/boots", "boots"], ["x.com/boots/status/123?s=20", "boots"], ["https://www.twitter.com/@boots/", "boots"], ["https://mobile.x.com/boots#top", "boots"],
      ["https://x.com/home", null], ["https://x.com/i/lists/1", null], ["https://x.com/", null], ["two words", null], ["boots.com", null], ["https://example.com/boots", null], ["", null],
    ] as const) assert.equal(handleOf(from), to, from);
  });

  it("looks the key up again only when asked", async () => {
    const p = await wizard({});
    assert.deepEqual(p.lines(), ["GET /api/x/provider", "GET /api/x/provider-status"]);
    await p.press("Check again, up to $0.00018");
    assert.deepEqual(p.lines().at(-1), "GET /api/x/provider-status?again=1");
    p.close();
  });

  it("saves the handle from a link, stops at a step that isn't saved, and says what couldn't be added", async () => {
    let fail = true;
    const saved: Record<string, unknown>[] = [];
    const accounts: Record<string, unknown>[] = [];
    const done: object[] = [];
    const p = await wizard({
      "POST /api/x/profiles": (_, body) => {
        if (fail) return refused("The disk is full.")(() => Response.json({}));
        saved.push(body as Record<string, unknown>);
        return { profile: profileOf("boots") };
      },
      "POST /api/x/accounts": (_, body) => {
        accounts.push(body as Record<string, unknown>);
        return (body as { handle: string }).handle === "gear" ? refused("X can't find that account.")(() => Response.json({})) : { ok: true };
      },
    }, done);
    const next = () => p.press("Continue");
    await next();
    await type(p, /founder account/, "Boots");
    await next();
    await type(p, /yourhandle/, "not a handle!");
    await next();
    assert.match(text(p), /That isn't an X handle\. Use @name, or a link to the profile\./);
    await type(p, /yourhandle/, "https://x.com/boots/status/1");
    await next();
    assert.match(text(p), /This step isn't saved\. The disk is full\./);
    fail = false;
    await next();
    assert.deepEqual([saved[0].handle, saved[0].profileUrl], ["boots", "https://x.com/boots"]);
    await type(p, /handle, then Enter/, "https://x.com/gear");
    await p.press("Add");
    for (let i = 0; i < 5; i += 1) await next();
    await p.press("Create profile");
    await p.settle(20);
    assert.deepEqual([accounts.map((a) => a.handle), done], [["boots", "gear"], []]);
    assert.match(text(p), /Your profile is saved, but some of it couldn't be added\. @gear: X can't find that account\. Press Create profile to try again\. What already worked isn't paid for again\./);
    await p.press("Open the profile without the rest");
    assert.equal(done.length, 1);
    p.close();
  });
});

describe("settings", () => {
  const set = async (p: Opened) => {
    const field = elements(p.result()).find((el) => el.type === "textarea" && typeof el.props?.value === "string")!;
    (field.props!.onChange as (e: object) => void)({ target: { value: `${String(field.props!.value)} More.` } });
    await p.settle();
  };
  it("that aren't saved say so, and don't say Saved", async () => {
    const p = await open(SettingsPage, { handle: HANDLE }, { answers: { "POST /api/x/profiles": () => refused("The disk is full.")(() => Response.json({})) } });
    await set(p);
    await p.press("Save settings");
    assert.match(text(p), /Your settings aren't saved\. The disk is full\./);
    assert.deepEqual([p.has("Saved"), /Unsaved changes/.test(text(p))], [false, true]);
    p.close();
  });
  it("changed while they're being saved are still there, and unsaved", async () => {
    let finish!: () => void;
    const wait = new Promise<void>((r) => (finish = r));
    const bodies: string[] = [];
    const p = await open(SettingsPage, { handle: HANDLE }, { answers: { "POST /api/x/profiles": async (_, body) => { bodies.push(JSON.stringify(body)); await wait; return { profile: profileOf(HANDLE) }; } } });
    await set(p);
    await p.press("Save settings");
    await set(p);
    const typed = () => elements(p.result()).find((el) => el.type === "textarea" && typeof el.props?.value === "string")!.props!.value;
    const before = typed();
    finish();
    await p.settle(20);
    assert.deepEqual([typed(), /Unsaved changes/.test(text(p)), bodies.length, JSON.stringify(bodies[0]).includes("More. More.")], [before, true, 1, false]);
    p.close();
  });
});

describe("a deleted profile", () => {
  it("takes its words that weren't sent, and its document box, with it", async () => {
    const storage: Storage = new Map();
    const chat = await open(ChatPage, { handle: HANDLE }, { storage });
    await typeIn(chat, 0, "Never sent");
    chat.close();
    const page = await open(Composer, { handle: HANDLE }, { storage });
    const { setDoc } = await import("../composer/docBox");
    setDoc(PROPERTY, () => "Notes");
    page.close();
    const mine = () => [...storage.keys()].filter((k) => /typed|document/.test(k)).length;
    assert.equal(mine(), 2);
    const p = await open(ProfilesPage as (x: object) => unknown, {}, { storage, answers: { "GET /api/x/profiles": () => ({ profiles: [profileOf(HANDLE)] }) } });
    await p.press(`Delete Name of ${HANDLE}`);
    (p.child(ConfirmDialog).onConfirm as () => void)();
    await p.settle(20);
    assert.equal(mine(), 0);
    p.close();
  });
});

/* ------------------------------------------------------------------ the price question */

describe("writing that costs money", () => {
  const PRICE = "One request to gpt-test on your OpenAI key, using up to about 4,000 tokens in and 2,400 out.";
  /** As the app answers: the price first, and the result only for a request with that approval. */
  function priced(result: object, o: { changeOnce?: boolean } = {}) {
    let n = 0;
    let change = !!o.changeOnce;
    const bodies: Record<string, unknown>[] = [];
    const answer = (_: URL, body: unknown) => {
      const b = body as Record<string, unknown>;
      bodies.push(b);
      const ok = typeof b.approval === "string" && b.approval === `yes-${n}`;
      if (ok && change) {
        change = false;
        n += 1;
        return Response.json({ error: "approve", message: "The price has changed since you said yes, so nothing was started.", price: `${PRICE} More now.`, approval: `yes-${n}` }, { status: 409 });
      }
      if (ok) return { ...result, paid: { id: "11111111-1111-4111-8111-111111111111", how: "new", at: 1 } };
      n += 1;
      return Response.json({ error: "approve", message: "This costs money, so it needs your yes first.", price: PRICE, approval: `yes-${n}` }, { status: 409 });
    };
    return { answer, bodies };
  }
  const dialog = (p: Opened) => elements(p.result()).find((el) => el.type === ConfirmDialog)?.props as { title: string; detail: string; confirmLabel: string; onConfirm(): void; onCancel(): void } | undefined;
  const rail = { property: PROPERTY, mode: "post" as const, parts: 5, onParts() {}, videoMode: "script" as const, onVideoMode() {}, onEnd() {}, place: "write w post 1", indexHref: "/" };

  it("in the composer asks first, with the price, and only a yes writes it, once", async () => {
    const got: object[] = [];
    const app = priced({ text: "Paid words" });
    const p = await open(SourceRail, { ...rail, onResult: (r: object) => void got.push(r) }, { answers: { "POST /api/x/compose": app.answer, "POST /api/x/paid": () => ({ ok: true }) } });
    await p.press("Generate from your index");
    const ask = dialog(p)!;
    assert.deepEqual([ask.title, ask.confirmLabel], ["Write this post?", "Write the post"]);
    assert.equal(ask.detail, `${PRICE} Your yes is for this one only.`);
    ask.onCancel();
    await p.settle();
    assert.deepEqual([dialog(p), got, app.bodies.length], [undefined, [], 1], "no means nothing is written");
    await p.press("Generate from your index");
    dialog(p)!.onConfirm();
    await p.settle();
    assert.deepEqual([app.bodies.length, got.length, (got[0] as { text: string }).text], [3, 1, "Paid words"]);
    const { approval, ...sent } = app.bodies[2];
    assert.deepEqual([approval, sent], ["yes-2", app.bodies[1]], "the very request that was priced");
    assert.equal(dialog(p), undefined);
    p.close();
  });

  it("asks again when the price has changed, and says so", async () => {
    const got: object[] = [];
    const app = priced({ text: "Paid words" }, { changeOnce: true });
    const p = await open(SourceRail, { ...rail, onResult: (r: object) => void got.push(r) }, { answers: { "POST /api/x/compose": app.answer } });
    await p.press("Generate from your index");
    dialog(p)!.onConfirm();
    await p.settle();
    assert.match(dialog(p)!.detail, /^The price has changed since you said yes, so nothing was started\. One request .* More now\. Your yes is for this one only\.$/);
    assert.equal(got.length, 0);
    dialog(p)!.onConfirm();
    await p.settle();
    assert.equal(got.length, 1);
    p.close();
  });

  it("for ideas asks first too, and doesn't ask when it joins a run already going", async () => {
    const app = priced({ generated: 2, signalsUsed: 0, usd: 0, population: "sub25k" });
    const p = await open(IdeasPage, { handle: HANDLE }, { search: "kind=thread", answers: { "POST /api/x/ideas/generate": app.answer, "POST /api/x/paid": () => ({ ok: true }) } });
    await p.press("Generate threads");
    const ask = dialog(p)!;
    assert.deepEqual([ask.title, ask.confirmLabel], ["Generate 6 threads?", "Generate"]);
    assert.match(ask.detail, /^One request to gpt-test .* The ideas are saved in Ideas\. Your yes is for this one run only\.$/);
    ask.onConfirm();
    await p.settle();
    assert.deepEqual([app.bodies.map((b) => b.approval ?? null), /2 ideas from 0 live signals/.test(text(p))], [[null, "yes-1"], true]);
    p.close();
    restore();

    const joined = await open(IdeasPage, { handle: HANDLE }, {
      answers: { "POST /api/x/ideas/generate": () => ({ generated: 2, signalsUsed: 0, usd: 0, population: "sub25k", paid: { id: A, how: "joined", at: 1 } }), "POST /api/x/paid": () => ({ ok: true }) },
    });
    await joined.press("Generate posts");
    assert.deepEqual([dialog(joined), /already being made, so you get the same result\. Nothing more was paid for/.test(text(joined))], [undefined, true]);
    joined.close();
  });
});
