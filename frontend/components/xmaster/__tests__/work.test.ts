// Nothing written or paid for in the composer is lost. Every picture and field a draft holds is still there
// after it's opened and saved, pictures stay with their own post, and changes that aren't saved survive
// leaving, reloading, a failed save, and a save that's still running. No save ever makes a second draft,
// or replaces newer work without asking. Saves and paid results end when the test says, not before.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { after, down, draft, elements, gate, HANDLE, idea, lost, notFree, open, profileOf, PROPERTY, refused, reload, restore, savedDrafts, words, type Answers, type Opened, type Storage } from "./harness";

const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { ComposerPage } = await import("../ComposerPage");
const { bodyMark, contentMark, contentOf, inMode, savedOf, withPicture, withResult } = await import("../composer/content");
const { ImageBox } = await import("../composer/ImageBox");
const { SourceRail } = await import("../composer/SourceRail");
const { studyTable } = await import("../composer/study");
const { works } = await import("../composer/work");
const { PostPicture } = await import("../pictures");
const { ProfilesPage } = await import("../ProfilesPage");
const { SavedPage } = await import("../SavedPage");
const { XPostPreview } = await import("../XPostPreview");

afterEach(restore);

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const PIC = (name: string) => `/api/thumbs/file?name=${name}.png`;
const Composer = ({ handle }: { handle: string }) => ComposerPage({ handle, study: studyTable() });
const compose = (search: string, answers: Answers, storage?: Storage) => open(Composer, { handle: HANDLE }, { search, answers, storage });

type Field = { value: string; onChange(e: object): void };
const areas = (p: Opened) => elements(p.result()).filter((el) => el.type === "textarea").map((el) => el.props as unknown as Field);
const typeIn = async (p: Opened, at: number, value: string) => {
  areas(p)[at].onChange({ target: { value } });
  await p.settle();
};
const shown = (p: Opened) => areas(p).map((a) => a.value);
const title = (p: Opened) => elements(p.result()).find((el) => el.props?.placeholder === "Untitled")!.props as unknown as Field;
const says = (p: Opened) => words(p.result()).replace(/\s+/g, " ");
/** Text inside notices, buttons and dialogs, wherever it's passed. */
const text = (p: Opened) => elements(p.result()).flatMap((el) => Object.values(el.props ?? {}).filter((v): v is string => typeof v === "string")).join(" | ") + says(p);
const unsaved = (p: Opened) => elements(p.result()).some((el) => words(el) === "Unsaved changes") || text(p).includes("Unsaved changes");
const saves = (p: Opened) => p.asked.filter((a) => a.line === "POST /api/x/drafts").map((a) => a.body as Record<string, any>);
const mode = async (p: Opened, value: string) => {
  (elements(p.result()).find((el) => el.props?.label === "Kind of post")!.props!.onChange as (v: string) => void)(value);
  await p.settle();
};
const ask = (p: Opened) => p.child(ConfirmDialog) as unknown as { title: string; detail: string; confirmLabel: string; onConfirm(): void; onCancel(): void };
type Box = { text: string; value: string | null; more: number; onStart(): () => void; onChange(url: string | null): void; onMade(url: string, job: string | undefined): void };
const boxes = (p: Opened) => elements(p.result()).filter((el) => el.type === ImageBox).map((el) => el.props as unknown as Box);
const rail = (p: Opened) => p.child(SourceRail) as unknown as { onStart(): () => void; onResult(r: object): void };

const thread = (id: string, tweets: object[], over: object = {}) => draft(id, { kind: "thread", tweets, ...over });

/* ------------------------------------------------------------------ pictures */

describe("a saved draft's pictures", () => {
  const tweets = [
    { text: "One", assetIds: [PIC("a"), PIC("b"), "https://old.example/gone.png"], altText: "Boots" },
    { text: "", assetIds: [PIC("c")] },
    { text: "Three", assetIds: ["not-a-picture"], later: { a: [1] } },
  ];

  it("are all kept when it's opened and saved, with the fields the page doesn't show", async () => {
    for (const [what, row] of [
      ["a thread", thread(A, tweets, { mediaKind: "image" })],
      ["a post", draft(A, { mediaKind: "image", tweets: [tweets[0]] })],
      ["a reply, with more than one entry", draft(A, { kind: "reply", mediaKind: "image", tweets })],
      ["a video", draft(A, { mediaKind: "video", tweets: [{ text: "Hook\n\nScript", assetIds: [PIC("v")], altText: "V", video: { mode: "showcase", hook: "Hook", script: "Script", showcase: "Shots" } }] })],
    ] as const) {
      const server = savedDrafts(row);
      const before = server.all()[A];
      const p = await compose(`draft=${A}`, server.answers);
      assert.equal(unsaved(p), false, what);
      await p.press("Save");
      const { updatedAt, ...now } = server.all()[A];
      assert.notEqual(updatedAt, before.updatedAt, `${what} was saved`);
      const { updatedAt: _, ...was } = before;
      assert.deepEqual(now, was, what);
      p.close();
      restore();
    }
  });

  it("are shown: every one that can be, and a stand-in for the rest", async () => {
    const server = savedDrafts(thread(A, tweets), draft(B, { mediaKind: "image", tweets: [tweets[0]] }));
    const p = await compose(`draft=${A}`, server.answers);
    assert.deepEqual(elements(p.result()).filter((el) => el.type === PostPicture).map((el) => el.props!.url), [...tweets[0].assetIds, PIC("c"), "not-a-picture"]);
    p.close();
    const post = await compose(`draft=${B}`, server.answers);
    const [box] = boxes(post);
    assert.deepEqual([box.value, box.more], [PIC("a"), 2]);
    assert.deepEqual((post.child(XPostPreview).images as unknown as { url: string }[]).map((x) => x.url), tweets[0].assetIds);
    // Changing or removing the one it shows leaves the others alone.
    box.onChange(PIC("new"));
    await post.settle();
    await post.press("Save");
    assert.deepEqual(server.rows.get(B)!.tweets[0].assetIds, [PIC("new"), PIC("b"), "https://old.example/gone.png"]);
    boxes(post)[0].onChange(null);
    await post.settle();
    await post.press("Save");
    assert.deepEqual(server.rows.get(B)!.tweets[0].assetIds, [PIC("b"), "https://old.example/gone.png"]);
    post.close();
  });

  it("never go to another draft that's opened on the same page", async () => {
    const server = savedDrafts(draft(A, { mediaKind: "image", tweets: [{ text: "A", assetIds: [PIC("a")] }] }), draft(B, { tweets: [{ text: "B", assetIds: [] }] }));
    const before = server.all();
    const p = await compose(`draft=${A}`, server.answers);
    await p.go(`draft=${B}`);
    assert.deepEqual([shown(p).at(-1), boxes(p)[0].value], ["B", null]);
    await p.press("Save");
    assert.deepEqual([server.all()[A], server.all()[B].tweets], [before[A], [{ text: "B", assetIds: [] }]]);
    p.close();
  });
});

describe("a thread's pictures", () => {
  const four = [{ text: "One", assetIds: [PIC("1")] }, { text: "Two", assetIds: [] }, { text: "Three", assetIds: [PIC("3")] }, { text: "Four", assetIds: [PIC("4")] }];

  it("stay with their own post when an empty one before them is left out of the save", async () => {
    const server = savedDrafts(thread(A, four));
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 1, "   ");
    await p.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, [four[0], four[2], four[3]]);
    p.close();
  });

  it("stay with their own post through typing, removing and adding", async () => {
    const server = savedDrafts(thread(A, four));
    const p = await compose(`draft=${A}`, server.answers);
    await p.press("Remove post 1");
    await typeIn(p, 1, "Three, edited");
    await p.press("Add post");
    await typeIn(p, 3, "Five");
    await p.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, [four[1], { text: "Three, edited", assetIds: [PIC("3")] }, four[3], { text: "Five" }]);
    p.close();
  });

  it("are saved even if their post has no words, and empty posts aren't", async () => {
    const server = savedDrafts(thread(A, four));
    const p = await compose(`draft=${A}`, server.answers);
    for (const at of [0, 1, 2, 3]) await typeIn(p, at, "");
    assert.equal(p.control("Save").disabled, false, "pictures alone can be saved");
    await p.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, [four[0], four[2], four[3]].map((t) => ({ ...t, text: "" })));
    p.close();
    const again = await compose(`draft=${A}`, server.answers);
    assert.deepEqual(shown(again), ["", "", ""], "and they open again");
    again.close();
  });

  it("that arrive late go to the post they were made for, wherever it is by then", async () => {
    const server = savedDrafts(thread(A, four));
    const p = await compose(`draft=${A}`, server.answers);
    const chips = () => elements(p.result()).filter((el) => el.props?.className === "rn-chip" && /Image/.test(words(el)));
    (chips()[1].props!.onClick as () => void)();
    await p.settle();
    const [forTwo] = boxes(p);
    assert.equal(forTwo.text, "Two");
    const arrived = forTwo.onStart();
    await p.press("Remove post 1");
    await typeIn(p, 0, "Two, edited");
    forTwo.onMade(PIC("late"), undefined);
    arrived();
    await p.settle();
    await p.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, [{ text: "Two, edited", assetIds: [PIC("late")] }, four[2], four[3]]);
    // For a post that has been removed, it goes to no other, and the page says where it is.
    const before = server.all();
    await p.press("Remove post 1");
    forTwo.onMade(PIC("later"), undefined);
    await p.settle();
    assert.match(text(p), /That post has changed.*Media/);
    await p.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, before[A].tweets.slice(1));
    p.close();
  });

  it("keep their places when the whole thread is written again, even by a shorter one", async () => {
    const server = savedDrafts(thread(A, four));
    const p = await compose(`draft=${A}`, server.answers);
    rail(p).onResult({ parts: ["New one", "New two"], materialLabel: "a page" });
    await p.settle();
    await p.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, [{ text: "New one", assetIds: [PIC("1")] }, { text: "New two", assetIds: [] }, { text: "", assetIds: [PIC("3")] }, { text: "", assetIds: [PIC("4")] }]);
    p.close();
  });

  it("a post's picture goes with it to the thread's first post and back, and never replaces another", async () => {
    const server = savedDrafts();
    const p = await compose("", server.answers);
    await typeIn(p, 0, "A post");
    boxes(p)[0].onChange(PIC("mine"));
    await p.settle();
    await mode(p, "thread");
    await typeIn(p, 0, "First");
    await p.press("Save");
    assert.deepEqual(saves(p)[0].tweets, [{ text: "First", assetIds: [PIC("mine")] }]);
    await mode(p, "post");
    assert.equal(boxes(p)[0].value, PIC("mine"));
    p.close();

    const both = contentOf(thread(A, four) as never);
    const held = { ...both, post: { ...both.post, images: [PIC("post")] } };
    for (const to of ["thread", "post", "video"] as const) assert.deepEqual([inMode(held, to).post.images, inMode(held, to).parts[0].images], [[PIC("post")], [PIC("1")]]);
    // One that was asked for before the change follows it.
    const empty = contentOf(draft(A) as never);
    assert.deepEqual(withPicture({ ...empty, mode: "thread" }, empty.post.id, PIC("x"))!.parts[0].images, [PIC("x")]);
    assert.deepEqual(withPicture({ ...empty, mode: "post" }, empty.parts[0].id, PIC("x"))!.post.images, [PIC("x")]);
    assert.equal(withPicture(empty, "nobody", PIC("x")), null);
  });
});

describe("a picture being made", () => {
  it("is paid for once, however quickly its button is pressed", async () => {
    const wait = gate();
    const got: unknown[] = [];
    const p = await open(ImageBox, { property: PROPERTY, text: "Words", models: [], value: null, onChange: () => void got.push("an upload"), onMade: (u: string) => void got.push(u), onEnd() {}, place: "picture w p 1", defaults: { aspect: "4:5", quality: "low", model: null, provider: "openai" as const } }, {
      answers: { "POST /api/x/image": async () => (await wait.promise, { url: PIC("one") }) },
    });
    const press = p.control("Generate image").onClick as () => void;
    press();
    press();
    await p.settle();
    press();
    wait.open();
    await p.settle();
    assert.deepEqual([p.lines(), got], [["POST /api/x/image"], [PIC("one")]]);
    p.close();
  });

  it("isn't lost if the page is left: it's there, unsaved, on coming back, in the same post", async () => {
    const server = savedDrafts(thread(A, [{ text: "One", assetIds: [] }, { text: "Two", assetIds: [] }]), draft(B));
    const p = await compose(`draft=${A}`, server.answers);
    (elements(p.result()).filter((el) => el.props?.className === "rn-chip" && /Image/.test(words(el)))[1].props!.onClick as () => void)();
    await p.settle();
    const [box] = boxes(p);
    const arrived = box.onStart();
    p.close();

    // Another draft is opened meanwhile, and then this one again, before the picture arrives.
    const other = await compose(`draft=${B}`, server.answers);
    other.close();
    const back = await compose(`draft=${A}`, server.answers);
    box.onMade(PIC("late"), undefined);
    arrived();
    await back.settle();
    assert.equal(unsaved(back), true);
    await back.press("Save");
    assert.deepEqual(server.rows.get(A)!.tweets, [{ text: "One", assetIds: [] }, { text: "Two", assetIds: [PIC("late")] }]);
    back.close();
  });

  it("isn't lost if it arrives while no composer is open, even after a reload", async () => {
    const storage: Storage = new Map();
    const server = savedDrafts(draft(A, { tweets: [{ text: "Mine", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers, storage);
    const [box] = boxes(p);
    const arrived = box.onStart();
    p.close();
    box.onMade(PIC("late"), undefined);
    arrived();
    reload();
    const back = await compose(`draft=${A}`, server.answers, storage);
    assert.equal(boxes(back)[0].value, PIC("late"));
    assert.equal(unsaved(back), true);
    back.close();
  });
});

/* ------------------------------------------------------------------ videos */

describe("a video", () => {
  it("saves and opens every field, and what kind of video it is", async () => {
    const server = savedDrafts();
    const p = await compose("mode=video", server.answers);
    (p.child(SourceRail).onVideoMode as (m: string) => void)("showcase");
    await p.settle();
    for (const [at, value] of ["The hook", "Line one.\n\nLine two.", "1. Boots\n2. Mud"].entries()) await typeIn(p, at, value);
    title(p).onChange({ target: { value: "Boot film" } });
    await p.settle();
    await p.press("Save");
    const [id] = server.rows.keys();
    assert.deepEqual(server.rows.get(id)!.tweets, [
      { text: "The hook\n\nLine one.\n\nLine two.", video: { mode: "showcase", hook: "The hook", script: "Line one.\n\nLine two.", showcase: "1. Boots\n2. Mud" } },
    ]);
    p.close();
    for (let round = 0; round < 2; round += 1) {
      const again = await compose(`draft=${id}`, server.answers);
      assert.deepEqual(shown(again), ["The hook", "Line one.\n\nLine two.", "1. Boots\n2. Mud"]);
      assert.equal(again.child(SourceRail).videoMode, "showcase");
      const before = server.all()[id];
      await again.press("Save");
      assert.deepEqual(server.all()[id].tweets, before.tweets);
      again.close();
    }
  });

  it("with only what's on screen written can still be saved", async () => {
    const server = savedDrafts();
    const p = await compose("mode=video", server.answers);
    await typeIn(p, 2, "Just the shots");
    await p.press("Save");
    assert.equal((saves(p)[0].tweets[0] as { video: { showcase: string } }).video.showcase, "Just the shots");
    p.close();
  });

  it("from before, or from AI chat, opens with its words and saves them unchanged", async () => {
    for (const [was, fields] of [
      ["A hook\n\nThe script.\n\nMore of it.", ["A hook", "The script.\n\nMore of it.", ""]],
      ["Only a script, with no gap.\nTwo lines.", ["", "Only a script, with no gap.\nTwo lines.", ""]],
      ["Hook\n\n\nA wide gap", ["Hook", "\nA wide gap", ""]],
      ["", ["", "", ""]],
    ] as const) {
      const server = savedDrafts(draft(A, { mediaKind: "video", tweets: [{ text: was }] }));
      const p = await compose(`draft=${A}`, server.answers);
      assert.deepEqual(shown(p), fields, JSON.stringify(was));
      if (was) {
        await p.press("Save");
        assert.equal(server.rows.get(A)!.tweets[0].text, was);
      } else assert.equal(p.control("Save").disabled, true, "there's nothing in it to save");
      p.close();
      restore();
    }
  });

  it("whose text was changed somewhere else shows that text, and keeps its shot list", () => {
    const c = contentOf(draft(A, { mediaKind: "video", tweets: [{ text: "New hook\n\nNew script", video: { mode: "showcase", hook: "Old", script: "Old", showcase: "Shots" } }] }) as never);
    assert.deepEqual([c.video.hook, c.video.script, c.video.showcase, c.video.mode], ["New hook", "New script", "Shots", "showcase"]);
    // Nothing that's damaged can stop it from opening.
    const odd = contentOf(draft(A, { mediaKind: "video", tweets: [{ text: "T", video: { hook: 7, script: null } }] }) as never);
    assert.deepEqual([odd.video.script, odd.video.showcase], ["T", ""]);
    assert.equal(contentOf(draft(A, { kind: "thread", tweets: [] }) as never).parts.length, 2);
  });
});

/* ------------------------------------------------------------------ opening */

describe("until a saved draft has loaded", () => {
  it("there's nothing to type in or save, so it can't be replaced", async () => {
    const wait = gate();
    const server = savedDrafts(draft(A, { tweets: [{ text: "All my words", assetIds: [] }] }));
    const before = server.all();
    const get = server.answers["GET /api/x/drafts"];
    const p = await compose(`draft=${A}`, { ...server.answers, "GET /api/x/drafts": async (u, b) => (await wait.promise, get(u, b)) });
    assert.deepEqual([areas(p).length, p.has("Save"), saves(p).length], [0, false, 0]);
    wait.open();
    await p.settle();
    assert.equal(shown(p).at(-1), "All my words");
    assert.deepEqual(server.all(), before);
    p.close();
  });

  it("and if it can't be read, that's said and it can be tried again. A deleted one is different", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Here", assetIds: [] }] }));
    for (const fail of [() => { throw new TypeError("Failed to fetch"); }, () => Response.json({ error: "database unavailable" }, { status: 503 }), () => new Response("<html>", { status: 500 }), () => ({})]) {
      let broken = true;
      const get = server.answers["GET /api/x/drafts"];
      const p = await compose(`draft=${A}`, { ...server.answers, "GET /api/x/drafts": (u, b) => (broken ? fail() : get(u, b)) });
      assert.match(text(p), /That draft didn't open/);
      assert.equal(areas(p).length, 0);
      broken = false;
      await p.press("Try again");
      assert.equal(shown(p).at(-1), "Here");
      p.close();
      restore();
    }
    const gone = await compose(`draft=${B}`, server.answers);
    assert.match(text(gone), /That draft isn't here any more/);
    assert.deepEqual([areas(gone).length, saves(gone)], [0, []]);
    gone.close();
  });

  it("an answer for one that's no longer wanted is ignored", async () => {
    const wait = gate();
    const server = savedDrafts(draft(A, { tweets: [{ text: "Slow A" }] }), draft(B, { tweets: [{ text: "Quick B" }] }));
    const get = server.answers["GET /api/x/drafts"];
    const p = await compose(`draft=${A}`, { ...server.answers, "GET /api/x/drafts": async (u, b) => (u.searchParams.get("id") === A && (await wait.promise), get(u, b)) });
    await p.go(`draft=${B}`);
    wait.open();
    await p.settle();
    assert.equal(shown(p).at(-1), "Quick B");
    await p.press("Save");
    assert.deepEqual([server.rows.get(A)!.tweets[0].text, server.rows.get(B)!.tweets[0].text], ["Slow A", "Quick B"]);
    p.close();
  });

  it("a template or idea that loads late never goes over what's been written", async () => {
    const wait = gate();
    const ideas = { "GET /api/x/ideas": async () => (await wait.promise, { ideas: [idea("i1", { title: "An idea", body: "Idea words" })] }) };
    const p = await compose("idea=i1", { ...savedDrafts().answers, ...ideas });
    await typeIn(p, 0, "My words");
    wait.open();
    await p.settle();
    assert.equal(shown(p).at(-1), "My words");
    p.close();
    restore();
    const fresh = await compose("idea=i1", { ...savedDrafts().answers, "GET /api/x/ideas": () => ({ ideas: [idea("i1", { title: "An idea", body: "Idea words" })] }) });
    assert.deepEqual([shown(fresh).at(-1), title(fresh).value, unsaved(fresh)], ["Idea words", "An idea", false], "and otherwise it's filled in");
    fresh.close();
  });
});

/* ------------------------------------------------------------------ saving */

describe("saving", () => {
  it("twice at once makes one draft", async () => {
    const wait = gate();
    const server = savedDrafts();
    server.saves.push(after(wait));
    const p = await compose("", server.answers);
    await typeIn(p, 0, "Once");
    const press = p.control("Save").onClick as () => void;
    press();
    press();
    await p.settle();
    assert.equal(p.control("Save").disabled, true);
    press();
    wait.open();
    await p.settle();
    await p.press("Save");
    assert.deepEqual([saves(p).length, server.rows.size, new Set(saves(p).map((s) => s.id)).size], [2, 1, 1]);
    p.close();
  });

  it("keeps what's written while it's still running, unsaved, and the next save has it", async () => {
    const wait = gate();
    const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }] }));
    server.saves.push(after(wait));
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 0, "First");
    await p.press("Save");
    await typeIn(p, 0, "Newer");
    wait.open();
    await p.settle();
    assert.deepEqual([shown(p).at(-1), server.rows.get(A)!.tweets[0].text, unsaved(p)], ["Newer", "First", true]);
    assert.match(text(p), /Saved as #1\. Your newer changes aren't saved yet\./);
    await p.press("Save");
    assert.deepEqual([server.rows.get(A)!.tweets[0].text, unsaved(p), server.rows.size], ["Newer", false, 1]);
    p.close();
  });

  it("finishes if the page is left, and coming back never makes a second draft", async () => {
    for (const newer of [false, true]) {
      const wait = gate();
      const storage: Storage = new Map();
      const server = savedDrafts();
      server.saves.push(after(wait));
      const p = await compose("", server.answers, storage);
      await typeIn(p, 0, "Leaving");
      await p.press("Save");
      p.close();
      const back = await compose("", server.answers, storage);
      assert.deepEqual([shown(back).at(-1), back.control("Save").disabled], ["Leaving", true], "it's still being saved");
      if (newer) await typeIn(back, 0, "Leaving, then more");
      wait.open();
      await back.settle();
      assert.equal(unsaved(back), newer);
      await back.press("Save");
      assert.deepEqual([server.rows.size, [...server.rows.values()][0].tweets[0].text], [1, newer ? "Leaving, then more" : "Leaving"]);
      back.close();
      restore();
    }
  });

  it("that's refused keeps the words, says why, and can be tried again", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }] }));
    const before = server.all();
    server.saves.push(refused("The disk is full."), () => new Response("<html>oops", { status: 502 }), down);
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 0, "Mine");
    for (const why of [/Not saved\. The disk is full\./, /Not saved\. RanknestAI couldn't do that \(error 502\)/, /RanknestAI didn't answer, so this may not be saved\. Check that it's still running, then save again\./]) {
      await p.press("Save");
      assert.match(text(p), why);
      assert.doesNotMatch(text(p), /Saved as/);
      assert.deepEqual([shown(p).at(-1), unsaved(p), server.all()], ["Mine", true, before]);
    }
    p.close();
    const back = await compose(`draft=${A}`, server.answers);
    assert.equal(shown(back).at(-1), "Mine", "even after leaving");
    await back.press("Save");
    assert.deepEqual([server.rows.get(A)!.tweets[0].text, unsaved(back)], ["Mine", false]);
    back.close();
  });

  it("whose answer is lost is carried on from: one draft, with the newest words", async () => {
    for (const how of ["straight away", "after a reload", "after a reload, unchanged"] as const) {
      const storage: Storage = new Map();
      const server = savedDrafts();
      server.saves.push(lost, lost);
      let p = await compose("", server.answers, storage);
      await typeIn(p, 0, "One");
      await p.press("Save");
      assert.equal(server.rows.size, 1, "it was saved, but the page can't know");
      assert.equal(unsaved(p), true);
      if (how !== "straight away") {
        p.close();
        reload();
        p = await compose("", server.answers, storage);
        assert.equal(shown(p).at(-1), "One");
        assert.equal(unsaved(p), false, "it finds that it was saved");
      }
      if (how !== "after a reload, unchanged") {
        await typeIn(p, 0, "Two");
        await p.press("Save"); // Lost as well.
      } else server.saves.length = 0;
      await p.press("Save");
      assert.deepEqual([server.rows.size, [...server.rows.values()][0].tweets[0].text, unsaved(p)], [1, how === "after a reload, unchanged" ? "One" : "Two", false], how);
      assert.doesNotMatch(text(p), /changed somewhere else/);
      p.close();
      restore();
    }
  });

  it("never replaces a version saved somewhere else without asking", async () => {
    for (const choice of ["Save mine as a new draft", "Replace the saved one with mine", "Discard mine"]) {
      const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }], scheduledAt: "2026-12-02T10:00:00.000Z", status: "scheduled" }));
      const p = await compose(`draft=${A}`, server.answers);
      await typeIn(p, 0, "Mine");
      server.change(A, { tweets: [{ text: "Theirs", assetIds: [PIC("theirs")] }], scheduledAt: "2026-12-09T10:00:00.000Z", status: "posted" });
      const theirs = server.all()[A];
      await p.press("Save");
      await p.press("Save");
      assert.deepEqual(server.all(), { [A]: theirs }, "pressing Save again doesn't replace it either");
      assert.match(text(p), /changed somewhere else/);
      await p.press(choice);
      if (choice === "Discard mine") {
        ask(p).onConfirm();
        await p.settle();
        assert.deepEqual([server.all(), shown(p).at(-1), unsaved(p)], [{ [A]: theirs }, "Theirs", false]);
      } else if (choice === "Save mine as a new draft") {
        const { [A]: kept, ...made } = server.all();
        assert.deepEqual([kept, Object.values(made).map((d) => d.tweets)], [theirs, [[{ text: "Mine", assetIds: [] }]]]);
      } else {
        assert.deepEqual([server.rows.size, server.rows.get(A)!.tweets[0].text, server.rows.get(A)!.status], [1, "Mine", "posted"], "still published");
      }
      p.close();
      restore();
    }
  });

  it("asks again if it changes once more before it's replaced", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 0, "Mine");
    server.change(A, { tweets: [{ text: "Theirs" }] });
    await p.press("Save");
    server.change(A, { tweets: [{ text: "Theirs again" }] });
    await p.press("Replace the saved one with mine");
    assert.equal(server.rows.get(A)!.tweets[0].text, "Theirs again");
    assert.match(text(p), /changed somewhere else/);
    p.close();
  });

  it("never brings back a deleted draft, but the words can be saved as a new one", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 0, "Mine");
    const pending = rail(p);
    const arrived = pending.onStart();
    server.rows.delete(A);
    await p.press("Save");
    await p.press("Save");
    assert.equal(server.rows.size, 0);
    assert.match(text(p), /This draft was deleted, so nothing was saved/);
    await p.press("Save mine as a new draft");
    const [made] = [...server.rows.values()];
    assert.notEqual(made.id, A);
    assert.deepEqual([server.rows.size, made.tweets[0].text, unsaved(p)], [1, "Mine", false]);
    // Something paid for the old one comes to the new one.
    pending.onResult({ text: "Paid words" });
    arrived();
    await p.settle();
    assert.equal(shown(p).at(-1), "Paid words");
    p.close();
  });

  it("as a new draft leaves nothing behind that could mix the two up, even if the old one is opened again", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 0, "Mine");
    server.change(A, { tweets: [{ text: "Theirs", assetIds: [] }] });
    await p.press("Save");
    await p.press("Save mine as a new draft");
    p.close();
    const [made] = [...server.rows.values()].filter((d) => d.id !== A);

    const again = await compose(`draft=${A}`, server.answers);
    assert.equal(shown(again).at(-1), "Theirs");
    const { onStart, onResult } = rail(again);
    const arrived = onStart();
    again.close();
    onResult({ text: "Paid for the old one" });
    arrived();
    const back = await compose(`draft=${A}`, server.answers);
    assert.equal(shown(back).at(-1), "Paid for the old one");
    await back.press("Save");
    assert.deepEqual([server.rows.get(A)!.tweets[0].text, server.rows.get(made.id)!.tweets[0].text, server.rows.size], ["Paid for the old one", "Mine", 2]);
    back.close();
  });

  it("keeps a published draft published, and its kind", async () => {
    const server = savedDrafts(draft(A, { kind: "quote", status: "posted", postedAt: "2026-12-01T09:00:00.000Z", scheduledAt: "2026-12-01T08:00:00.000Z", tweets: [{ text: "Out", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers);
    await typeIn(p, 0, "Out, with a typo fixed");
    await p.press("Save");
    const row = server.rows.get(A)!;
    assert.deepEqual(["status" in saves(p)[0], row.status, row.kind, row.tweets[0].text], [false, "posted", "quote", "Out, with a typo fixed"]);
    p.close();
  });

  it("as another kind of post asks first, because that erases what's saved", async () => {
    const server = savedDrafts(thread(A, [{ text: "One", assetIds: [] }, { text: "Two", assetIds: [] }]));
    const before = server.all();
    const p = await compose(`draft=${A}`, server.answers);
    await mode(p, "post");
    assert.equal(unsaved(p), false, "looking at another kind isn't a change");
    await typeIn(p, 0, "Only this");
    await p.press("Save");
    assert.match(ask(p).detail, /#1 is saved as a thread of 2 posts\. Saving it as a post replaces the thread, and any of its pictures that aren't in this post\./);
    ask(p).onCancel();
    await p.settle();
    assert.deepEqual([server.all(), saves(p)], [before, []]);
    await mode(p, "thread");
    assert.deepEqual(shown(p).slice(0, 2), ["One", "Two"], "the thread is still here");
    await mode(p, "post");
    await p.press("Save");
    ask(p).onConfirm();
    await p.settle();
    assert.deepEqual([server.rows.get(A)!.kind, server.rows.get(A)!.tweets], ["single", [{ text: "Only this" }]]);
    await p.press("Save");
    assert.equal(saves(p).length, 2, "and it isn't asked about again");
    p.close();
  });
});

/* ------------------------------------------------------------------ unsaved work */

describe("unsaved work", () => {
  it("is back after leaving, and after a reload, with every part of it", async () => {
    for (const how of ["leaving", "a reload"]) {
      const storage: Storage = new Map();
      const server = savedDrafts(thread(A, [{ text: "One", assetIds: [PIC("1")], altText: "Alt" }, { text: "Two", assetIds: [] }], { scheduledAt: "2026-12-02T14:30:15.123Z", status: "scheduled" }));
      const before = server.all();
      const p = await compose(`draft=${A}`, server.answers, storage);
      await typeIn(p, 1, "Two, edited");
      title(p).onChange({ target: { value: "New title" } });
      await p.settle();
      p.close();
      if (how === "a reload") reload();
      const back = await compose(`draft=${A}`, server.answers, storage);
      assert.deepEqual([shown(back).slice(0, 2), title(back).value, unsaved(back)], [["One", "Two, edited"], "New title", true], how);
      assert.match(text(back), /Your unsaved changes to #1 are back/);
      assert.deepEqual([server.all(), saves(back)], [before, []], "nothing is saved until the user saves it");
      await back.press("Save");
      const row = server.rows.get(A)!;
      assert.deepEqual([row.title, row.scheduledAt, row.tweets], ["New title", "2026-12-02T14:30:15.123Z", [{ text: "One", assetIds: [PIC("1")], altText: "Alt" }, { text: "Two, edited", assetIds: [] }]]);
      back.close();
      reload();
      assert.equal([...storage.keys()].filter((k) => k.startsWith("seofy.xmaster.unsaved.")).length, 0, "once it's saved, no copy is left");
      restore();
    }
  });

  it("of a new post comes back too, and starting another keeps it", async () => {
    const storage: Storage = new Map();
    const server = savedDrafts();
    const p = await compose("", server.answers, storage);
    await typeIn(p, 0, "First new post");
    p.close();
    reload();
    const back = await compose("", server.answers, storage);
    assert.equal(shown(back).at(-1), "First new post");
    await back.press("Start a new one");
    assert.equal(shown(back).at(-1), "");
    await typeIn(back, 0, "Second new post");
    assert.match(text(back), /You also have unsaved work/);
    await back.press("Save");
    assert.deepEqual([...server.rows.values()].map((d) => d.tweets[0].text), ["Second new post"]);
    await back.press("Open First new post");
    assert.equal(shown(back).at(-1), "First new post");
    await back.press("Save");
    assert.deepEqual([...server.rows.values()].map((d) => d.tweets[0].text), ["Second new post", "First new post"], "two drafts, and neither replaced the other");
    back.close();
  });

  it("is never replaced by a slot, template or idea that opens the composer again", async () => {
    const server = savedDrafts();
    const p = await compose("", server.answers);
    await typeIn(p, 0, "Keep me");
    p.close();
    for (const search of ["at=2026-12-05T09%3A00", "template=t1", "mode=thread"]) {
      const other = await compose(search, server.answers);
      assert.ok(!shown(other).includes("Keep me"), search);
      assert.ok(other.has("Open Keep me"), search);
      other.close();
    }
    const back = await compose("", server.answers);
    assert.equal(shown(back).at(-1), "Keep me");
    back.close();
  });

  it("of a draft that has been changed, deleted or saved since says so, and never replaces it", async () => {
    for (const since of ["changed", "deleted"] as const) {
      const storage: Storage = new Map();
      const server = savedDrafts(draft(A, { tweets: [{ text: "Old", assetIds: [] }] }));
      const p = await compose(`draft=${A}`, server.answers, storage);
      await typeIn(p, 0, "Mine");
      p.close();
      reload();
      if (since === "changed") server.change(A, { tweets: [{ text: "Theirs" }] });
      else server.rows.delete(A);
      const before = server.all();
      const back = await compose(`draft=${A}`, server.answers, storage);
      assert.equal(shown(back).at(-1), "Mine");
      assert.match(text(back), since === "changed" ? /changed somewhere else/ : /was deleted, so nothing was saved/);
      await back.press("Save");
      assert.deepEqual(server.all(), before);
      back.close();
      restore();
    }
  });

  it("is only discarded when the user says so", async () => {
    const storage: Storage = new Map();
    const server = savedDrafts(draft(A, { tweets: [{ text: "Saved", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers, storage);
    await typeIn(p, 0, "Mine");
    p.close();
    const back = await compose(`draft=${A}`, server.answers, storage);
    await back.press("Discard them");
    ask(back).onCancel();
    await back.settle();
    assert.equal(shown(back).at(-1), "Mine");
    await back.press("Discard them");
    assert.match(ask(back).detail, /#1 stays as it's saved/);
    ask(back).onConfirm();
    await back.settle();
    assert.deepEqual([shown(back).at(-1), unsaved(back), storage.size, saves(back)], ["Saved", false, 0, []]);
    back.close();
  });

  it("belongs to its own profile", async () => {
    const storage: Storage = new Map();
    const server = savedDrafts();
    const p = await compose("", server.answers, storage);
    await typeIn(p, 0, "For the first profile");
    p.rerender({ handle: "example_other" });
    await p.settle();
    assert.equal(shown(p).at(-1), "");
    assert.equal(p.has(/For the first profile/), false);
    await typeIn(p, 0, "For the other");
    await p.press("Save");
    assert.deepEqual([...server.rows.values()].map((d) => [d.property, d.tweets[0].text]), [["x:@example_other", "For the other"]]);
    p.rerender({ handle: HANDLE });
    await p.settle();
    assert.equal(shown(p).at(-1), "For the first profile");
    p.close();
  });

  it("warns before a reload only when the browser couldn't keep a copy", async () => {
    const full: Storage = new Map();
    full.set = () => { throw new DOMException("No room", "QuotaExceededError"); };
    for (const [storage, warned] of [[new Map(), false], [full, true]] as const) {
      const p = await compose("", savedDrafts().answers, storage);
      assert.equal(p.fire("beforeunload"), false, "there's nothing to lose yet");
      await typeIn(p, 0, "Words");
      assert.deepEqual([p.fire("beforeunload"), text(p).includes("can't be kept in this browser")], [warned, warned]);
      p.close();
      restore();
    }
  });

  it("goes with its draft or profile when that's deleted, and stays if it couldn't be", async () => {
    for (const how of ["draft", "profile"] as const) {
      const storage: Storage = new Map();
      const server = savedDrafts(draft(A, { tweets: [{ text: "Saved", assetIds: [] }] }));
      const profiles: Answers = { "GET /api/x/profiles": (u) => (u.searchParams.has("property") ? { profile: profileOf(HANDLE) } : { profiles: [profileOf(HANDLE)] }) };
      const copies = () => [...storage.keys()].filter((k) => k.includes("unsaved")).length;
      const p = await compose(`draft=${A}`, server.answers, storage);
      await typeIn(p, 0, "Mine");
      p.close();
      let refuse = true;
      const answers: Answers = { ...server.answers, ...profiles, "DELETE /api/x/profiles": () => (refuse ? Response.json({ error: "failed", message: "No." }, { status: 500 }) : { ok: true }) };
      server.deletes.push(refused("No."));
      const page = how === "draft" ? await open(SavedPage, { handle: HANDLE }, { answers, storage, search: "show=draft" }) : await open(ProfilesPage as (p: object) => unknown, {}, { answers, storage });
      await page.press(how === "draft" ? `Discard Draft ${A}` : `Delete Name of ${HANDLE}`);
      ask(page).onConfirm();
      await page.settle();
      const kept = () => works.all().map((w) => [w.draftId, w.content.post.text]);
      assert.deepEqual([copies(), kept()], [1, [[A, "Mine"]]], `${how}: it wasn't deleted, so nothing goes`);
      refuse = false;
      ask(page).onConfirm();
      await page.settle();
      assert.deepEqual([copies(), kept()], [0, []], how);
      page.close();
      restore();
    }
  });

  it("that's being saved when its profile is deleted can't outlive it", async () => {
    const wait = gate();
    const server = savedDrafts();
    server.saves.push(after(wait));
    const p = await compose("", server.answers);
    await typeIn(p, 0, "Leaving");
    await p.press("Save");
    p.close();
    const page = await open(ProfilesPage as (x: object) => unknown, {}, {
      answers: { ...server.answers, "GET /api/x/profiles": () => ({ profiles: [profileOf(HANDLE)] }), "DELETE /api/x/profiles": () => (server.rows.clear(), { ok: true }) },
    });
    const deletes = () => page.asked.filter((a) => a.line.startsWith("DELETE")).length;
    await page.press(`Delete Name of ${HANDLE}`);
    ask(page).onConfirm();
    await page.settle();
    assert.equal(deletes(), 0, "not until the save has ended");
    wait.open();
    await page.settle();
    assert.deepEqual([deletes(), server.rows.size, works.all().length], [1, 0, 0]);
    page.close();
  });

  it("in storage that's damaged, or from something else, never gets in the way", async () => {
    const storage: Storage = new Map([
      ["seofy.xmaster.unsaved.bad", "{not json"], ["seofy.xmaster.unsaved.null", "null"], ["seofy.xmaster.unsaved.half", JSON.stringify({ id: "half", property: PROPERTY, from: "", base: "", content: { mode: "post" }, tried: [], changedAt: 1, saved: null })],
      ["seofy.theme", "dark"],
    ]);
    const p = await compose("", savedDrafts().answers, storage);
    assert.equal(shown(p).at(-1), "");
    assert.equal(p.has(/^Open /), false);
    p.close();
  });
});

describe("words that were paid for", () => {
  it("go to the work they were asked for. If it's been left and changed, they're kept beside it", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Saved", assetIds: [] }] }));
    for (const edited of [false, true]) {
      const p = await compose(`draft=${A}`, server.answers);
      const { onStart, onResult } = rail(p);
      const arrived = onStart();
      p.close();
      const back = await compose(`draft=${A}`, server.answers);
      if (edited) await typeIn(back, 0, "Newer words");
      onResult({ text: "Paid words", materialLabel: "a page" });
      arrived();
      await back.settle();
      if (edited) {
        assert.equal(shown(back).at(-1), "Newer words");
        await back.press("Open Paid words");
      }
      assert.equal(shown(back).at(-1), "Paid words");
      assert.equal(unsaved(back), true);
      back.close();
      restore();
    }
  });

  it("are kept if nothing is on screen when they arrive, and never appear in another draft", async () => {
    const server = savedDrafts(draft(A, { tweets: [{ text: "Saved A", assetIds: [] }] }), draft(B, { tweets: [{ text: "Saved B", assetIds: [] }] }));
    const p = await compose(`draft=${A}`, server.answers);
    const { onStart, onResult } = rail(p);
    const arrived = onStart();
    await p.go(`draft=${B}`);
    onResult({ text: "Paid words" });
    arrived();
    await p.settle();
    assert.deepEqual([shown(p).at(-1), unsaved(p)], ["Saved B", false]);
    await p.go(`draft=${A}`);
    assert.deepEqual([shown(p).at(-1), unsaved(p)], ["Paid words", true]);
    p.close();
  });

  it("are asked for once, however quickly the button is pressed", async () => {
    const wait = gate();
    const got: object[] = [];
    const p = await open(SourceRail, { property: PROPERTY, mode: "post" as const, parts: 5, onParts() {}, videoMode: "script" as const, onVideoMode() {}, onResult: (r: object) => void got.push(r), onEnd() {}, place: "write w post 1", indexHref: "/" }, {
      answers: { "POST /api/x/compose": async () => (await wait.promise, { text: "Paid" }) },
    });
    const press = p.control("Generate from your index").onClick as () => void;
    press();
    press();
    await p.settle();
    wait.open();
    await p.settle();
    assert.deepEqual([notFree(p.lines()), got.length], [["POST /api/x/compose"], 1]);
    p.close();
  });

  it("for a thread go to a thread, even if another kind is on screen by then", () => {
    const c = contentOf(draft(A, { tweets: [{ text: "Post", assetIds: [] }] }) as never);
    const next = withResult(c, { parts: ["1", "2"], text: "no" }, "thread");
    assert.deepEqual([next.post.text, next.parts.map((x) => x.text)], ["Post", ["1", "2"]]);
  });
});

describe("what counts as a change", () => {
  it("is anything that would be saved, and nothing else", () => {
    const row = thread(A, [{ text: "One", assetIds: [PIC("1")] }, { text: "Two", assetIds: [] }]) as never;
    const c = contentOf(row);
    const same = [contentOf(row), inMode(c, "post"), inMode(inMode(c, "post"), "thread"), { ...c, parts: [...c.parts, { id: "new", text: "", images: [], rest: {} }] }];
    for (const [i, x] of same.entries()) assert.equal(contentMark(x), contentMark(c), `same ${i}`);
    const [one, two] = c.parts;
    const different = [
      { ...c, title: "T" }, { ...c, plan: { field: "x", iso: "2026-12-02T10:00:00.000Z" } }, { ...c, parts: [two, one] }, { ...c, parts: [one] },
      { ...c, parts: [{ ...one, images: [] }, { ...two, images: one.images }] }, { ...c, parts: [{ ...one, rest: { altText: "x" } }, two] }, { ...c, video: { ...c.video, showcase: "x" } }, { ...c, post: { ...c.post, text: "x" } },
    ];
    assert.equal(new Set([c, ...different].map(contentMark)).size, different.length + 1);
  });

  it("an answer that never came back is found by what it saved, in any order of keys", () => {
    const a = draft(A, { tweets: [{ text: "x", assetIds: [], video: { mode: "script", hook: "h" } }] }) as never as Parameters<typeof bodyMark>[0];
    const b = { ...a, tweets: [{ video: { hook: "h", mode: "script" }, assetIds: [], text: "x" }] } as never as typeof a;
    assert.equal(bodyMark(a), bodyMark(b));
    assert.notEqual(bodyMark(a), bodyMark({ ...a, scheduledAt: "2026-12-02T10:00:00.000Z" }));
    assert.equal(savedOf(a as never).mode, "post");
  });
});
