// Opening a saved draft in the composer and saving it, on the real page, routes and database: its
// planned time, pictures, video and status stay exactly as they were unless the user changes them.
//
// "ON PURPOSE" marks what may look odd at first, and says why.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { XDraft, XDraftTweet } from "@/lib/x/types";
import { answers, asked, call, db, group, HANDLE, held, open, PROPERTY, type Opened } from "./harness";

const { ComposerPage } = await import("../../ComposerPage");
const { studyTable } = await import("../../composer/study");
const { PostPicture, postPicture } = await import("../../pictures");
const { ImageBox } = await import("../../composer/ImageBox");
const { SourceRail } = await import("../../composer/SourceRail");
const { XPostPreview } = await import("../../XPostPreview");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { addIdeas, deleteDraft, getDraft, listDrafts, saveDraft, setDraftSlot } = await import("@/lib/x/profiles");

const A = "/api/thumbs/file?name=generated%2Faaaaaaaa.png";
const B = "/api/thumbs/file?name=generated%2Fbbbbbbbb.png";
const C = "/api/thumbs/file?name=generated%2Fcccccccc.png";
const NEW = "/api/thumbs/file?name=generated%2Fnewnewnew.png";

type DraftInput = Partial<Parameters<typeof saveDraft>[0]>;

async function seed(over: DraftInput = {}): Promise<XDraft> {
  const d = await saveDraft({ property: PROPERTY, title: "A draft", kind: "single", mediaKind: "text", tweets: [{ text: "Words" }], status: "draft", ...over });
  assert.ok(d);
  return d;
}
async function saved(id: string): Promise<XDraft> {
  const d = await getDraft(id);
  assert.ok(d, "the draft is gone");
  return d;
}
const compose = (search: string) => open(ComposerPage, { handle: HANDLE, study: studyTable() }, search);
const edit = (d: XDraft) => compose(`draft=${d.id}`);

/* ---- using the page ---- */

const box = (p: Opened) => p.first((el) => el.type === "input" && el.props.type === "datetime-local");
async function setTime(p: Opened, value: string) {
  (box(p).onChange as (e: object) => void)({ target: { value } });
  await p.settle();
}
/** The text boxes of the editor, top to bottom. */
const texts = (p: Opened) => p.find((el) => el.type === "textarea").map((el) => el.props);
async function type(p: Opened, at: number, value: string) {
  (texts(p)[at].onChange as (e: object) => void)({ target: { value } });
  await p.settle();
}
/** The image button of every post in a thread, top to bottom. Each opens or closes that post's image box. */
const imageButtons = (p: Opened) =>
  p.find((el) => el.type === "button" && (el.props.title === "Add an image to this post" || el.props.title === "Hide image options"));
async function openImages(p: Opened, at: number) {
  (imageButtons(p)[at].props.onClick as () => void)();
  await p.settle();
}
const imageBoxes = (p: Opened) => p.find((el) => el.type === ImageBox).map((el) => el.props);
async function setPicture(p: Opened, at: number, url: string | null) {
  (imageBoxes(p)[at].onChange as (u: string | null) => void)(url);
  await p.settle();
}
/** The answer from the composer's left rail (what it generated). */
async function generated(p: Opened, result: object) {
  (p.first((el) => el.type === SourceRail).onResult as (r: object) => void)(result);
  await p.settle();
}
const dialog = (p: Opened) => p.find((el) => el.type === ConfirmDialog)[0]?.props;
/** The preview decides itself where each picture is loaded from (postPicture). */
const previews = (p: Opened) =>
  p.find((el) => el.type === XPostPreview).map((el) => (el.props.images as { url: string }[]).flatMap(({ url }) => (postPicture(url) ? [{ url: postPicture(url)! }] : [])));
/** Chooses post, thread or video. */
async function choose(p: Opened, mode: string) {
  (p.first((el) => el.props.label === "Kind of post").onChange as (m: string) => void)(mode);
  await p.settle();
}
/** Nothing can be written or saved: there's no editor, and no Save. */
const noEditor = (p: Opened) => texts(p).length === 0 && !p.has("Save");
/** The page's own button for saving over a newer version. Save itself never does. */
const REPLACE = "Replace the saved one with mine";

/* ------------------------------------------------------------------ times */

const homeZone = process.env.TZ;
/** Minutes ahead of UTC on 1 January and 1 July 2026. */
const ZONES: Record<string, [january: number, july: number]> = {
  "Asia/Kolkata": [330, 330],
  "Asia/Kathmandu": [345, 345],
  "America/Los_Angeles": [-480, -420],
  "Pacific/Kiritimati": [840, 840],
};
function inZone(zone: string) {
  process.env.TZ = zone;
  // Node reads TZ again when it's set. Check that it did, or every time below could pass for the
  // wrong reason. (By offset: Node gives some zones their old names, such as Asia/Calcutta.)
  const ahead = (day: string) => -new Date(`${day}T12:00:00Z`).getTimezoneOffset();
  assert.deepEqual([ahead("2026-01-01"), ahead("2026-07-01")], ZONES[zone]);
}

group("a planned time", () => {
  afterEach(() => {
    if (homeZone === undefined) delete process.env.TZ;
    else process.env.TZ = homeZone;
  });

  // [time zone, the saved time, what the box shows for it, what it is]
  const CASES: [string, string, string, string][] = [
    ["Asia/Kolkata", "2026-12-04T14:30:00.000Z", "2026-12-04T20:00", "8 pm in India (+5:30)"],
    ["Asia/Kolkata", "2026-12-31T19:15:00.000Z", "2027-01-01T00:45", "just after midnight on New Year's Day in India"],
    ["Asia/Kathmandu", "2026-12-04T14:15:00.000Z", "2026-12-04T20:00", "8 pm in Nepal (+5:45)"],
    ["Asia/Kathmandu", "2026-12-04T18:20:00.000Z", "2026-12-05T00:05", "just after midnight in Nepal"],
    ["America/Los_Angeles", "2026-12-05T04:00:00.000Z", "2026-12-04T20:00", "8 pm in winter in Los Angeles (-8)"],
    ["America/Los_Angeles", "2026-07-05T03:00:00.000Z", "2026-07-04T20:00", "8 pm in summer in Los Angeles (-7)"],
    ["America/Los_Angeles", "2026-03-08T09:59:00.000Z", "2026-03-08T01:59", "the last minute before clocks go forward"],
    ["America/Los_Angeles", "2026-03-08T10:00:00.000Z", "2026-03-08T03:00", "the first minute after clocks go forward"],
    ["America/Los_Angeles", "2026-11-01T08:30:00.000Z", "2026-11-01T01:30", "the first 1:30 when clocks go back"],
    ["America/Los_Angeles", "2026-11-01T09:30:00.000Z", "2026-11-01T01:30", "the second 1:30 when clocks go back"],
    ["Pacific/Kiritimati", "2026-12-04T06:00:00.000Z", "2026-12-04T20:00", "8 pm in Kiritimati (+14)"],
    ["Pacific/Kiritimati", "2026-12-03T10:30:00.000Z", "2026-12-04T00:30", "a day ahead of UTC in Kiritimati"],
    ["Asia/Kolkata", "2026-12-04T14:30:27.483Z", "2026-12-04T20:00", "a time with seconds, which the box can't show"],
  ];
  for (const [zone, at, shown, what] of CASES) {
    it(`opens and saves unchanged: ${what}`, async () => {
      inZone(zone);
      const d = await seed({ status: "scheduled", scheduledAt: at });
      const p = await edit(d);
      const first = box(p).value;
      await p.press("Save");
      assert.equal((await saved(d.id)).scheduledAt, at, "saving moved the post");
      assert.equal(first, shown, "the box shows this computer's own time");
      // Saving again, and opening it again, keep it too.
      await p.press("Save");
      p.close();
      const again = await edit(d);
      assert.equal(box(again).value, shown);
      await again.press("Save");
      assert.equal((await saved(d.id)).scheduledAt, at);
      assert.equal((await saved(d.id)).status, "scheduled");
    });
  }

  it("stays when only the words change, and when the time is changed and put back", async () => {
    inZone("America/Los_Angeles");
    const at = "2026-11-01T09:30:00.000Z"; // the second 1:30
    const d = await seed({ status: "scheduled", scheduledAt: at });
    const p = await edit(d);
    await type(p, 0, "New words");
    await p.press("Save");
    await setTime(p, "2026-11-02T09:00");
    await setTime(p, "2026-11-01T01:30");
    await p.press("Save");
    const after = await saved(d.id);
    assert.equal(after.scheduledAt, at);
    assert.equal(after.tweets[0].text, "New words");
  });

  it("stays when the computer's time zone changes while the draft is open", async () => {
    inZone("Asia/Kolkata");
    const at = "2026-12-04T14:30:00.000Z";
    const d = await seed({ status: "scheduled", scheduledAt: at });
    const p = await edit(d);
    inZone("America/Los_Angeles");
    await p.press("Save");
    assert.equal((await saved(d.id)).scheduledAt, at);
  });

  it("that clocks skip is saved as the next real time, and the box then shows that one", async () => {
    inZone("America/Los_Angeles");
    const d = await seed();
    const p = await edit(d);
    await setTime(p, "2026-03-08T02:30");
    await p.press("Save");
    assert.equal((await saved(d.id)).scheduledAt, "2026-03-08T10:30:00.000Z");
    assert.equal(box(p).value, "2026-03-08T03:30");
  });

  it("doesn't carry over to the next draft opened on the same page", async () => {
    inZone("Asia/Kolkata");
    const planned = await seed({ status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    const unplanned = await seed({ title: "Not planned", tweets: [{ text: "Other words" }] });
    const p = await edit(planned);
    await p.go(`draft=${unplanned.id}`);
    const shown = box(p).value;
    await p.press("Save");
    assert.equal((await saved(unplanned.id)).scheduledAt, null);
    assert.equal((await saved(unplanned.id)).status, "draft");
    assert.equal(shown, "");
    assert.equal((await saved(planned.id)).scheduledAt, "2026-12-04T14:30:00.000Z");
  });

  // ON PURPOSE. A browser shows a broken time as an empty box, which can't be cleared, so refusing
  // the save would leave the user stuck. The page leaves it out of the box as well, and saves what the box says: no
  // planned time. One that's typed but isn't real still stops the save.
  it("the page can't read is never saved, and one that isn't real stops the save and says so", async () => {
    const p = await compose("at=not-a-time");
    await type(p, 0, "Words");
    assert.equal(box(p).value, "");
    await setTime(p, "nonsense");
    await p.press("Save");
    assert.match(p.text(), /Nothing was saved, because that isn't a real date and time/);
    assert.equal((await listDrafts(PROPERTY)).length, 0);
    await setTime(p, "");
    await p.press("Save");
    const [d] = await listDrafts(PROPERTY);
    assert.deepEqual([d.scheduledAt, d.status], [null, "draft"]);
  });

  // Worked before too, and must keep working.
  for (const [zone, typed, at] of [
    ["Asia/Kolkata", "2026-12-04T20:00", "2026-12-04T14:30:00.000Z"],
    ["Asia/Kathmandu", "2026-12-04T20:00", "2026-12-04T14:15:00.000Z"],
    ["America/Los_Angeles", "2026-12-04T20:00", "2026-12-05T04:00:00.000Z"],
    ["Pacific/Kiritimati", "2026-12-04T20:00", "2026-12-04T06:00:00.000Z"],
  ]) {
    it(`[control] typed by the user is saved as that time in ${zone}, and clearing it unplans the draft`, async () => {
      inZone(zone);
      const p = await compose(`at=${encodeURIComponent(typed)}`);
      await type(p, 0, "Words");
      await p.press("Save");
      const [d] = await listDrafts(PROPERTY);
      assert.equal(d.scheduledAt, at);
      assert.equal(d.status, "scheduled");
      await setTime(p, "");
      await p.press("Save");
      assert.equal((await saved(d.id)).scheduledAt, null);
      assert.equal((await saved(d.id)).status, "draft");
    });
  }
});

/* ------------------------------------------------------------------ pictures */

group("a draft's pictures", () => {
  const post = (text: string, ...pictures: string[]): XDraftTweet => ({ text, assetIds: pictures });

  it("open with a post, show in the box and the preview, and are saved again", async () => {
    const d = await seed({ mediaKind: "image", tweets: [post("Words", A)] });
    const p = await edit(d);
    const shown = [imageBoxes(p)[0].value, previews(p)[0]];
    await p.press("Save");
    const after = await saved(d.id);
    assert.deepEqual(after.tweets, d.tweets);
    assert.equal(after.mediaKind, "image");
    assert.deepEqual(shown, [A, [{ url: A }]]);
  });

  it("open and save unchanged, with everything else each post holds, including what the page can't show", async () => {
    const tweets: XDraftTweet[] = [
      { text: "One", assetIds: [A, B, C, "/api/thumbs/file?name=d.png", "/api/thumbs/file?name=e.png"], altText: "Five tents" },
      { text: "Two" },
      { text: "Three", assetIds: ["4f3c2b1a-0000-4000-8000-000000000000", "https://pictures.example/x.png", "data:image/png;base64,AA=="] },
      { text: "Four", assetIds: [] },
    ];
    const d = await seed({ kind: "thread", mediaKind: "image", tweets });
    const p = await edit(d);
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, tweets);
    // Every picture of every post is shown, with a stand-in for one that can't be.
    const pictures = p.find((el) => el.type === PostPicture).map((el) => el.props.url as string);
    assert.deepEqual(pictures, tweets.flatMap((t) => t.assetIds ?? []));
    // A picture on another site, or anything that isn't one of the app's own files, is never loaded. (One
    // that's all inside the draft loads nothing from anywhere, so the shared rule shows it.)
    const loaded = pictures.map((url) => postPicture(url)).filter(Boolean);
    assert.deepEqual(loaded, [...tweets[0].assetIds!, "data:image/png;base64,AA=="]);
    assert.ok(previews(p).flat().every((i) => i.url.startsWith("/api/thumbs/file?")));
  });

  it("stay when only the first is replaced, and when it's removed", async () => {
    const d = await seed({ mediaKind: "image", tweets: [post("Words", A, B, C)] });
    const p = await edit(d);
    await setPicture(p, 0, NEW);
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets[0].assetIds, [NEW, B, C]);
    await setPicture(p, 0, null);
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets[0].assetIds, [B, C]);
  });

  /** A new thread of three posts, written on the page, each with its own picture (or none). */
  async function write(...posts: [text: string, picture: string | null][]) {
    const p = await compose("mode=thread");
    for (let i = 2; i < posts.length; i += 1) await p.press("Add post");
    for (const [i, [text, picture]] of posts.entries()) {
      await type(p, i, text);
      if (!picture) continue;
      await openImages(p, i);
      await setPicture(p, 0, picture);
      await openImages(p, i);
    }
    return p;
  }
  /** What's saved: each post's words and pictures. */
  const kept = async () => (await listDrafts(PROPERTY))[0].tweets.map((t) => [t.text, t.assetIds ?? []]);

  it("stay with their own posts when an earlier post is empty", async () => {
    const p = await write(["", null], ["Second", B], ["Third", C]);
    await p.press("Save");
    assert.deepEqual(await kept(), [["Second", [B]], ["Third", [C]]]);
  });

  it("stay with their own posts when another post is removed", async () => {
    const p = await write(["One", A], ["Two", B], ["Three", C]);
    await p.press("Remove post 1");
    await p.press("Save");
    assert.deepEqual(await kept(), [["Two", [B]], ["Three", [C]]]);
  });

  it("stay with their own posts in an opened thread when one is removed", async () => {
    const d = await seed({ kind: "thread", mediaKind: "image", tweets: [post("One", A), post("Two", B), post("Three", C)] });
    const p = await edit(d);
    await p.press("Remove post 2");
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, [post("One", A), post("Three", C)]);
  });

  it("made for the draft that was open before don't land on the next one", async () => {
    const first = await seed({ tweets: [{ text: "First words" }] });
    const second = await seed({ tweets: [{ text: "Second words" }] });
    const p = await edit(first);
    const made = imageBoxes(p)[0].onChange as (u: string) => void;
    await p.go(`draft=${second.id}`);
    made(A);
    await p.settle();
    await p.press("Save");
    assert.deepEqual((await saved(second.id)).tweets, second.tweets);
  });

  it("made after another post is removed still land on the post they were made for", async () => {
    const p = await compose("mode=thread");
    await p.press("Add post");
    await type(p, 0, "One");
    await type(p, 1, "Two");
    await type(p, 2, "Three");
    await openImages(p, 2);
    const made = imageBoxes(p)[0].onChange as (u: string) => void; // asked for now…
    await p.press("Remove post 1");
    made(C); // …and ready after the first post has gone
    await p.settle();
    await p.press("Save");
    const [d] = await listDrafts(PROPERTY);
    assert.deepEqual(d.tweets.map((t) => [t.text, t.assetIds ?? []]), [["Two", []], ["Three", [C]]]);
  });

  it("keep their post when it has no text", async () => {
    const p = await write(["One", A], ["", B], ["Three", C]);
    await p.press("Save");
    assert.deepEqual(await kept(), [["One", [A]], ["", [B]], ["Three", [C]]]);
    p.close();
    const again = await edit((await listDrafts(PROPERTY))[0]);
    assert.deepEqual(texts(again).slice(0, 3).map((t) => t.value), ["One", "", "Three"]);
    await again.press("Save");
    assert.deepEqual(await kept(), [["One", [A]], ["", [B]], ["Three", [C]]]);
  });

  it("can be saved on their own, with no text anywhere", async () => {
    const d = await seed({ mediaKind: "image", tweets: [post("Words", A)] });
    const p = await edit(d);
    await type(p, 0, "");
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, [post("", A)]);
  });

  it("aren't lost when new words for the thread are generated", async () => {
    const p = await write(["One", A], ["Two", null], ["Three", C]);
    await generated(p, { parts: ["New one", "New two"] });
    await p.press("Save");
    assert.deepEqual(await kept(), [["New one", [A]], ["New two", []], ["", [C]]]);
  });

  it("are kept with a video, which has no picture box", async () => {
    const d = await seed({ mediaKind: "video", tweets: [{ text: "Hook\n\nScript", assetIds: [A, B] }] });
    const p = await edit(d);
    await type(p, 0, "New hook");
    await type(p, 1, "New script");
    await p.press("Save");
    const after = await saved(d.id);
    assert.equal(after.tweets[0].text, "New hook\n\nNew script");
    assert.deepEqual(after.tweets[0].assetIds, [A, B]);
    assert.equal(after.mediaKind, "video");
  });

  it("uploaded by 0.6.2, which the page couldn't load, show again and are saved as they were", async () => {
    const sha = "a".repeat(64);
    const old = `/api/thumbs/file?name=${sha}.png`;
    const d = await seed({ mediaKind: "image", tweets: [post("Words", old)] });
    const p = await edit(d);
    assert.deepEqual(previews(p)[0], [{ url: `/api/library/file?name=x%2F${sha}.png` }]);
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
  });

  it("[control] empty posts with no picture are still left out", async () => {
    const p = await compose("mode=thread");
    await p.press("Add post");
    await type(p, 0, "One");
    await type(p, 2, "Three");
    await p.press("Save");
    const [d] = await listDrafts(PROPERTY);
    assert.deepEqual(d.tweets.map((t) => t.text), ["One", "Three"]);
  });
});

/* ------------------------------------------------------------------ videos */

group("a saved video", () => {
  const fields = (p: Opened) => texts(p).slice(0, 3).map((t) => t.value);

  it("keeps all three boxes, and which kind of video it is", async () => {
    const p = await compose("mode=video");
    (p.first((el) => el.type === SourceRail).onVideoMode as (m: string) => void)("showcase");
    await p.settle();
    await type(p, 0, "Look at this");
    await type(p, 1, "Line one\n\nLine two");
    await type(p, 2, "Shot 1: the tent\nShot 2: the rain");
    await p.press("Save");
    const [d] = await listDrafts(PROPERTY);
    assert.equal(d.tweets[0].text, "Look at this\n\nLine one\n\nLine two", "what everything else reads is the same as before");
    p.close();

    const again = await edit(d);
    assert.deepEqual(fields(again), ["Look at this", "Line one\n\nLine two", "Shot 1: the tent\nShot 2: the rain"]);
    assert.equal(again.first((el) => el.type === SourceRail).videoMode, "showcase");
    await again.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
  });

  it("isn't erased by opening it, changing one box and saving", async () => {
    const d = await seed({ mediaKind: "video", tweets: [{ text: "Hook\n\nBeat one\n\nBeat two" }] });
    const p = await edit(d);
    await type(p, 0, "Better hook");
    await p.press("Save");
    assert.equal((await saved(d.id)).tweets[0].text, "Better hook\n\nBeat one\n\nBeat two");
  });

  it("with only its on-screen notes filled in can be saved", async () => {
    const p = await compose("mode=video");
    await type(p, 2, "Just the tent");
    await p.press("Save");
    const [d] = await listDrafts(PROPERTY);
    p.close();
    assert.deepEqual(fields(await edit(d)), ["", "", "Just the tent"]);
  });

  for (const [what, text, shown] of [
    ["a hook and script", "Hook\n\nBeat one\n\nBeat two", ["Hook", "Beat one\n\nBeat two", ""]],
    ["one block of text", "Only a script", ["", "Only a script", ""]],
    ["extra blank lines", "Hook\n\n\n\nScript", ["Hook", "\n\nScript", ""]],
    ["spaces around it", "  Hook\n\nScript \n", ["  Hook", "Script \n", ""]],
  ] as const) {
    it(`from before, with ${what}, opens with its words and keeps them exactly`, async () => {
      const d = await seed({ mediaKind: "video", tweets: [{ text }] });
      const p = await edit(d);
      assert.deepEqual(fields(p), shown);
      await p.press("Save");
      assert.equal((await saved(d.id)).tweets[0].text, text);
    });
  }

  it("whose words were changed somewhere else shows the new words and keeps its notes", async () => {
    const video = { mode: "script" as const, hook: "Old hook", script: "Old script", showcase: "The tent" };
    const d = await seed({ mediaKind: "video", tweets: [{ text: "New hook\n\nNew script", video }] });
    const p = await edit(d);
    assert.deepEqual(fields(p), ["New hook", "New script", "The tent"]);
  });
});

/* ------------------------------------------------------------------ saving over the right draft */

group("saving a draft", () => {
  it("keeps a published post published", async () => {
    const planned = await seed({ status: "scheduled", scheduledAt: "2026-11-20T10:00:00.000Z" });
    const d = (await saveDraft({ ...planned, status: "posted" }))!; // as the calendar's "Published?" does
    assert.ok(d.postedAt);
    const p = await edit(d);
    await type(p, 0, "A typo fixed");
    await p.press("Save");
    const after = await saved(d.id);
    assert.equal(after.status, "posted");
    assert.equal(after.postedAt, d.postedAt);
    assert.equal(after.scheduledAt, d.scheduledAt);
    assert.equal(after.tweets[0].text, "A typo fixed");
  });

  it("never replaces a draft that hasn't finished opening", async () => {
    const d = await seed({ tweets: [{ text: "Saved words" }] });
    const read = held<undefined>();
    answers.set("GET /api/x/drafts", () => read.wait());
    const p = await edit(d);
    // There's no editor until it has opened.
    assert.equal(noEditor(p), true);
    assert.equal((await saved(d.id)).tweets[0].text, "Saved words");
    read.give(undefined);
    await p.settle();
    assert.equal(texts(p)[0].value, "Saved words");
    assert.equal(p.control("Save").disabled, false);
  });

  // ON PURPOSE. There's no editor for a draft it couldn't open, only "Try again", so nothing typed
  // can be taken for that draft, or saved as a second one by mistake.
  it("never replaces a draft that couldn't be opened, and says so", async () => {
    const d = await seed({ tweets: [{ text: "Saved words" }] });
    answers.set("GET /api/x/drafts", () => Response.json({ error: "failed", message: "Disk full." }, { status: 500 }));
    const p = await edit(d);
    assert.equal(noEditor(p), true);
    assert.match(p.text(), /That draft didn't open/);
    assert.match(p.text(), /Nothing has been changed, and it's still saved/);
    answers.delete("GET /api/x/drafts");
    const before = await listDrafts(PROPERTY);
    (p.first((el) => el.props.title === "That draft didn't open").action as { props: { onClick(): void } }).props.onClick();
    await p.settle();
    assert.equal(texts(p)[0].value, "Saved words");
    assert.deepEqual(await listDrafts(PROPERTY), before);
  });

  it("never replaces the draft that was open before one that couldn't be opened", async () => {
    const first = await seed({ tweets: [{ text: "First words" }], status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    const second = await seed({ tweets: [{ text: "Second words" }] });
    const p = await edit(first);
    answers.set("GET /api/x/drafts", () => { throw new TypeError("fetch failed"); });
    await p.go(`draft=${second.id}`);
    // As above: there's nothing to type into, and no first draft behind it.
    assert.equal(noEditor(p), true);
    answers.delete("GET /api/x/drafts");
    assert.deepEqual([(await saved(first.id)).tweets, (await saved(second.id)).tweets, (await listDrafts(PROPERTY)).length], [first.tweets, second.tweets, 2]);
    // Something new doesn't get the first draft's time.
    await p.go("");
    await type(p, 0, "Something else");
    await p.press("Save");
    const made = (await listDrafts(PROPERTY)).find((d) => d.tweets[0].text === "Something else");
    assert.equal(made?.scheduledAt, null, "the first draft's time was used");
  });

  it("opens a draft older than the newest 300", async () => {
    const d = await seed({ tweets: [{ text: "The oldest", assetIds: [A] }] });
    await (await db()).query("UPDATE x_drafts SET created_at = now() - interval '1 year' WHERE id=$1", [d.id]);
    await (await db()).query(
      "INSERT INTO x_drafts (property, title, tweets) SELECT $1, 'Filler ' || n, '[{\"text\":\"filler\"}]'::jsonb FROM generate_series(1, 300) AS n", [PROPERTY]);
    const p = await edit(d);
    const shown = texts(p)[0].value;
    if (!shown) await type(p, 0, "Typed into what looks like a new draft");
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
    assert.equal(shown, "The oldest");
  });

  it("that was deleted somewhere else says so, and the next save keeps the words as a new draft", async () => {
    const d = await seed();
    const p = await edit(d);
    await type(p, 0, "Newer words");
    await deleteDraft(d.id);
    await p.press("Save");
    assert.match(p.text(), /This draft was deleted, so nothing was saved\./);
    assert.equal((await listDrafts(PROPERTY)).length, 0);
    // ON PURPOSE. Saving it as a new draft has its own button, so a second press of Save can't do it.
    await p.press("Save");
    assert.equal((await listDrafts(PROPERTY)).length, 0);
    await p.press("Save mine as a new draft");
    const [kept] = await listDrafts(PROPERTY);
    assert.equal(kept.tweets[0].text, "Newer words");
    assert.notEqual(kept.id, d.id);
  });

  it("asks before a thread is replaced by a post, and cancelling keeps the thread and its pictures", async () => {
    const tweets = [{ text: "One", assetIds: [A] }, { text: "Two", assetIds: [B] }];
    const d = await seed({ kind: "thread", mediaKind: "image", tweets });
    const p = await edit(d);
    await choose(p, "post");
    await type(p, 0, "Just one post");
    await p.press("Save");
    assert.match(String(dialog(p)?.detail), /saved as a thread of 2 posts\. Saving it as a post replaces the thread, and any of its pictures that aren't in this post/);
    assert.deepEqual((await saved(d.id)).tweets, tweets);
    (dialog(p)!.onCancel as () => void)();
    await p.settle();
    assert.equal(dialog(p), undefined);
    assert.equal((await saved(d.id)).kind, "thread");

    await p.press("Save");
    (dialog(p)!.onConfirm as () => void)();
    await p.settle();
    const after = await saved(d.id);
    assert.equal(after.kind, "single");
    // ON PURPOSE. The first post's picture goes with it, as it always has, so it isn't lost.
    assert.deepEqual(after.tweets, [{ text: "Just one post", assetIds: [A] }]);
    // It's a post now, so saving it again doesn't ask.
    await p.press("Save");
    assert.equal(dialog(p), undefined);
  });

  it("that's still being saved can't become the draft opened after it", async () => {
    const first = await seed({ title: "First", tweets: [{ text: "First words" }] });
    const second = await seed({ title: "Second", tweets: [{ text: "Second words" }] });
    const p = await edit(first);
    const save = held<undefined>();
    answers.set("POST /api/x/drafts", () => save.wait());
    (p.control("Save").onClick as () => void)();
    await p.settle();
    await p.go(`draft=${second.id}`);
    save.give(undefined);
    await p.settle();
    answers.delete("POST /api/x/drafts");
    await type(p, 0, "Second words, edited");
    await p.press("Save");
    assert.equal((await saved(first.id)).tweets[0].text, "First words");
    assert.equal((await saved(second.id)).tweets[0].text, "Second words, edited");
  });

  it("that opens slowly never replaces the one opened after it", async () => {
    const first = await seed({ tweets: [{ text: "First words", assetIds: [A] }] });
    const second = await seed({ tweets: [{ text: "Second words", assetIds: [B] }] });
    const slow = held<undefined>();
    let reads = 0;
    answers.set("GET /api/x/drafts", () => (++reads === 1 ? slow.wait() : undefined));
    const p = await edit(first);
    await p.go(`draft=${second.id}`);
    slow.give(undefined);
    await p.settle();
    const shown = texts(p)[0].value;
    await p.press("Save");
    assert.deepEqual((await saved(first.id)).tweets, first.tweets);
    assert.deepEqual((await saved(second.id)).tweets, second.tweets);
    assert.equal(shown, "Second words");
  });

  it("keeps a kind the page has no mode for, and any posts after the first", async () => {
    const tweets = [{ text: "One", assetIds: [A] }, { text: "Two", assetIds: [B] }];
    for (const over of [{ kind: "quote", mediaKind: "image" }, { kind: "single", mediaKind: "video" }] as const) {
      const d = await seed({ ...over, tweets });
      const p = await edit(d);
      await p.press("Save");
      const after = await saved(d.id);
      assert.deepEqual([after.kind, after.mediaKind], [over.kind, over.mediaKind]);
      assert.deepEqual(after.tweets.map((t) => [t.text, t.assetIds]), tweets.map((t) => [t.text, t.assetIds]));
      p.close();
    }
  });

  it("ignores words generated for the draft that was open before", async () => {
    const first = await seed({ tweets: [{ text: "First words" }] });
    const second = await seed({ tweets: [{ text: "Second words" }] });
    const p = await edit(first);
    const late = p.first((el) => el.type === SourceRail).onResult as (r: object) => void;
    await p.go(`draft=${second.id}`);
    late({ text: "Generated for the first" });
    await p.settle();
    assert.equal(texts(p)[0].value, "Second words");
  });

  it("that fails after another draft was opened still says which one isn't saved", async () => {
    const first = await seed({ title: "My tent post", tweets: [{ text: "First words" }] });
    const second = await seed({ title: "Second", tweets: [{ text: "Second words" }] });
    const p = await edit(first);
    const save = held<Response>();
    answers.set("POST /api/x/drafts", () => save.wait());
    (p.control("Save").onClick as () => void)();
    await p.settle();
    await p.go(`draft=${second.id}`);
    save.give(Response.json({ error: "failed", message: "Disk full." }, { status: 500 }));
    await p.settle();
    assert.match(p.text(), /“My tent post”, which you had open before, isn't saved\. Disk full\./);
    assert.equal(texts(p)[0].value, "Second words");
  });

  it("says so when the app doesn't answer", async () => {
    const p = await compose("");
    await type(p, 0, "Words");
    answers.set("POST /api/x/drafts", () => { throw new TypeError("fetch failed"); });
    await p.press("Save");
    assert.match(p.text(), /RanknestAI didn't answer, so this may not be saved/);
    assert.equal(p.control("Save").disabled, false);
  });

  it("[control] never asks for anything that costs money", async () => {
    const d = await seed({ kind: "thread", mediaKind: "image", tweets: [{ text: "One", assetIds: [A] }, { text: "Two" }] });
    const p = await edit(d);
    await p.press("Save");
    // The page also asks what's already being made (GET /api/x/paid), which is free.
    const free = /^(?:GET \/api\/(?:x\/(?:profiles|accounts|templates|ideas|drafts|paid)|image-models)|POST \/api\/x\/(?:drafts|score))$/;
    assert.deepEqual(asked.map((a) => a.line).filter((line) => !free.test(line)), []);
  });
});

/* ------------------------------------------------------------------ starting something new */

group("starting something new with a draft open", () => {
  const idea = async () => {
    const [i] = await addIdeas(PROPERTY, [{ source: "trend", title: "Tent idea", angle: null, body: "Idea words", shape: "post", evidence: [], relevance: 1, templateId: null }]);
    return i.id;
  };
  const template = { id: "t1", seq: 1, name: "A template", skeleton: "Template words", description: "" };

  // ON PURPOSE. The Composer tab opens an empty
  // one, and keeps the words as unsaved work of the draft they're for, to open again. Neither is lost.
  it("from the Composer tab never replaces that draft, and loses nothing on the page", async () => {
    const d = await seed({ mediaKind: "image", tweets: [{ text: "Saved words", assetIds: [A] }] });
    const p = await edit(d);
    await type(p, 0, "Edited, not saved");
    await p.go("");
    assert.equal(texts(p)[0].value, "");
    assert.match(p.text(), /You also have unsaved work/);
    await p.press("Open A draft");
    assert.equal(texts(p)[0].value, "Edited, not saved");
    await p.go(`at=${encodeURIComponent("2026-12-04T20:00")}`);
    assert.equal(texts(p)[0].value, "");
    await type(p, 0, "A brand new post");
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
    assert.equal((await listDrafts(PROPERTY)).length, 2);
    // It's that new draft from here on.
    await type(p, 0, "A brand new post, edited");
    await p.press("Save");
    assert.equal((await listDrafts(PROPERTY)).length, 2);
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
  });

  it("while that draft is still being saved never replaces it later", async () => {
    const d = await seed({ tweets: [{ text: "Saved words" }] });
    const p = await edit(d);
    await type(p, 0, "Edited and saved");
    const save = held<undefined>();
    answers.set("POST /api/x/drafts", () => save.wait());
    (p.control("Save").onClick as () => void)();
    await p.settle();
    await p.go("");
    save.give(undefined);
    await p.settle();
    answers.delete("POST /api/x/drafts");
    // It did work, and the page says so. Otherwise they might save it again, as a second draft.
    const said = p.text();
    await type(p, 0, "A brand new post");
    await p.press("Save");
    assert.equal((await saved(d.id)).tweets[0].text, "Edited and saved");
    assert.match(said, /“A draft”, which you had open before, is saved as #\d+\./);
  });

  it("from an idea, while a new draft is still being saved, never replaces that one", async () => {
    const i = await idea();
    const p = await compose("");
    await type(p, 0, "Brand new words");
    const save = held<undefined>();
    answers.set("POST /api/x/drafts", () => save.wait());
    (p.control("Save").onClick as () => void)();
    await p.settle();
    await p.go(`idea=${i}`);
    save.give(undefined);
    await p.settle();
    answers.delete("POST /api/x/drafts");
    await p.press("Save");
    assert.deepEqual((await listDrafts(PROPERTY)).map((x) => x.tweets[0].text).sort(), ["Brand new words", "Idea words"]);
  });

  it("never starts, and nothing typed is lost, when the address changes but still names the same draft", async () => {
    const d = await seed({ tweets: [{ text: "Saved words" }] });
    const p = await edit(d);
    await type(p, 0, "First edit");
    const save = held<undefined>();
    answers.set("POST /api/x/drafts", () => save.wait());
    (p.control("Save").onClick as () => void)();
    await p.settle();
    await p.go(`draft=${d.id}&mode=post`);
    save.give(undefined);
    await p.settle();
    answers.delete("POST /api/x/drafts");
    assert.equal(texts(p)[0].value, "First edit");
    await type(p, 0, "Second edit");
    await p.press("Save");
    assert.equal((await saved(d.id)).tweets[0].text, "Second edit");
    assert.equal((await listDrafts(PROPERTY)).length, 1);
  });

  it("before that draft has finished opening leaves Save on, and never replaces it", async () => {
    const d = await seed({ tweets: [{ text: "Saved words" }] });
    const read = held<undefined>();
    answers.set("GET /api/x/drafts", () => read.wait());
    const p = await edit(d);
    await p.go("");
    read.give(undefined);
    await p.settle();
    await type(p, 0, "A brand new post");
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
    assert.deepEqual((await listDrafts(PROPERTY)).map((x) => x.tweets[0].text).sort(), ["A brand new post", "Saved words"]);
  });

  it("after a new draft was saved from an idea never replaces that one", async () => {
    const i = await idea();
    answers.set("GET /api/x/templates", () => ({ templates: [template] }));
    const p = await compose(`idea=${i}`);
    await p.press("Save");
    await p.go("template=t1");
    await p.press("Save");
    assert.deepEqual((await listDrafts(PROPERTY)).map((x) => [x.title, x.tweets[0].text]).sort(), [["A template", "Template words"], ["Tent idea", "Idea words"]]);
  });

  it("from an idea (with Back, say) starts a new draft with none of that one in it", async () => {
    const i = await idea();
    const d = await seed({ kind: "thread", mediaKind: "image", tweets: [{ text: "One", assetIds: [A] }, { text: "Two" }], status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    const p = await compose(`idea=${i}`);
    assert.equal(texts(p)[0].value, "Idea words");
    await p.go(`draft=${d.id}`);
    await p.go(`idea=${i}`);
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
    const made = (await listDrafts(PROPERTY)).find((x) => x.id !== d.id);
    assert.deepEqual(made?.tweets, [{ text: "Idea words" }]);
    assert.deepEqual([made?.title, made?.scheduledAt, made?.kind], ["Tent idea", null, "single"]);
  });

  it("from an idea starts without the pictures of the post that was open", async () => {
    const i = await idea();
    const d = await seed({ mediaKind: "image", tweets: [{ text: "Saved words", assetIds: [A, B], altText: "Two tents" }] });
    const p = await compose(`idea=${i}`);
    await p.go(`draft=${d.id}`);
    await p.go(`idea=${i}`);
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, d.tweets);
    const made = (await listDrafts(PROPERTY)).find((x) => x.id !== d.id);
    assert.deepEqual([made?.tweets, made?.mediaKind], [[{ text: "Idea words" }], "text"]);
  });

  it("a template or idea named beside a draft never replaces the draft's words", async () => {
    const i = await idea();
    for (const link of ["template=t1", `idea=${i}`]) {
      const d = await seed({ title: "Mine", tweets: [{ text: "Saved words" }] });
      const slow = held<object>();
      answers.set("GET /api/x/templates", () => slow.wait());
      const p = await compose(`draft=${d.id}&${link}`);
      slow.give({ templates: [template] });
      await p.settle();
      await p.press("Save");
      const after = await saved(d.id);
      assert.deepEqual([after.title, after.tweets], ["Mine", d.tweets], link);
      p.close();
    }
  });

  it("[control] from a template, an idea or a calendar slot still fills the page in", async () => {
    answers.set("GET /api/x/templates", () => ({ templates: [template] }));
    const t = await compose("template=t1");
    assert.equal(texts(t)[0].value, "Template words");
    t.close();
    const at = await compose("at=2026-12-04T20:00&mode=thread");
    assert.equal(box(at).value, "2026-12-04T20:00");
    assert.equal(texts(at).length >= 2, true);
  });
});

/* ------------------------------------------------------------------ changed somewhere else */

group("a draft changed somewhere else while it's open", () => {
  // ON PURPOSE. Saving over the newer version has its own button, so a second press of Save can't do it.
  const NEWER = /changed somewhere else, so yours isn't saved\./;

  it("and moved on the calendar isn't moved back, then keeps its new time when it's saved again", async () => {
    const d = await seed({ status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    const p = await edit(d);
    await type(p, 0, "New words");
    const moved = "2026-12-09T09:15:00.000Z";
    assert.ok(await setDraftSlot(d.id, PROPERTY, { status: "scheduled", scheduledAt: moved }, { status: d.status, scheduledAt: d.scheduledAt }));
    await p.press("Save");
    assert.deepEqual([(await saved(d.id)).scheduledAt, (await saved(d.id)).tweets[0].text], [moved, "Words"]);
    assert.match(p.text(), NEWER);
    assert.match(p.text(), /Its planned time was changed too\. Replacing it keeps the newer time/);
    await p.press("Save");
    assert.deepEqual([(await saved(d.id)).scheduledAt, (await saved(d.id)).tweets[0].text], [moved, "Words"], "Save alone never replaces it");
    await p.press(REPLACE);
    assert.deepEqual([(await saved(d.id)).scheduledAt, (await saved(d.id)).tweets[0].text], [moved, "New words"]);
  });

  it("keeps a time the user chose here when they save again", async () => {
    const d = await seed({ status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    const p = await edit(d);
    await setTime(p, "2026-12-20T10:00");
    await setDraftSlot(d.id, PROPERTY, { status: "draft", scheduledAt: null }, { status: d.status, scheduledAt: d.scheduledAt });
    await p.press("Save");
    assert.equal((await saved(d.id)).scheduledAt, null);
    await p.press(REPLACE);
    assert.equal((await saved(d.id)).scheduledAt, new Date("2026-12-20T10:00").toISOString());
  });

  it("and published stays published", async () => {
    const d = await seed({ status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    const p = await edit(d);
    await saveDraft({ ...d, status: "posted" });
    await p.press("Save");
    assert.equal((await saved(d.id)).status, "posted");
    // Only its status is newer, so there's nothing to ask about. With other words, it asks first.
    await p.press("Save");
    assert.equal((await saved(d.id)).status, "posted");
    await type(p, 0, "My newer words");
    await saveDraft({ ...(await saved(d.id)), tweets: [{ text: "Theirs" }], status: "posted" });
    await p.press("Save");
    assert.match(p.text(), NEWER);
    assert.deepEqual([(await saved(d.id)).status, (await saved(d.id)).tweets[0].text], ["posted", "Theirs"]);
    await p.press(REPLACE);
    assert.deepEqual([(await saved(d.id)).status, (await saved(d.id)).tweets[0].text], ["posted", "My newer words"]);
  });

  it("keeps its newer words and pictures, and asks first if it's now a thread", async () => {
    const d = await seed({ tweets: [{ text: "Words" }] });
    const p = await edit(d);
    await type(p, 0, "Words from this window");
    const tweets = [{ text: "One", assetIds: [A] }, { text: "Two", assetIds: [B] }];
    await saveDraft({ id: d.id, property: PROPERTY, kind: "thread", mediaKind: "image", tweets, status: "draft" });
    await p.press("Save");
    assert.deepEqual((await saved(d.id)).tweets, tweets);
    assert.match(p.text(), NEWER);
    await p.press(REPLACE);
    assert.ok(dialog(p), "it would replace a thread and its pictures without asking");
    assert.deepEqual((await saved(d.id)).tweets, tweets);
  });

  it("[control] a draft only changed here never counts as changed somewhere else, however often it's saved", async () => {
    const d = await seed();
    const p = await edit(d);
    for (let n = 1; n <= 40; n += 1) {
      await type(p, 0, `Words ${n}`);
      (p.control("Save").onClick as () => void)();
      await p.settle();
      assert.equal((await saved(d.id)).tweets[0].text, `Words ${n}`);
    }
  });
});

group("marking a draft published", () => {
  it("never puts back the words, pictures and time from before it was edited", async () => {
    const d = await seed({ mediaKind: "image", tweets: [{ text: "Old words", assetIds: [A] }], status: "scheduled", scheduledAt: "2026-12-04T14:30:00.000Z" });
    // Publishing indexes the post first, which can take a while. The key is made up and the answer is the test's.
    const indexing = held<object>();
    process.env.OPENAI_API_KEY = "made-up-key-for-an-offline-test";
    answers.set("POST https://api.openai.com/v1/embeddings", () => indexing.wait());
    let res: Response;
    try {
      const publishing = call("POST", "/api/x/publish", { property: PROPERTY, ids: [d.id] });
      for (let i = 0; i < 200 && !indexing.waiting(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(indexing.waiting(), 1, "it isn't indexing");
      const p = await edit(d);
      await type(p, 0, "New words");
      await setPicture(p, 0, NEW);
      await setTime(p, "2026-12-20T10:00");
      await p.press("Save");
      indexing.give({ data: [] });
      res = await publishing;
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
    assert.equal((await res.json()).published, 1);
    const after = await saved(d.id);
    assert.deepEqual(after.tweets, [{ text: "New words", assetIds: [NEW] }]);
    assert.equal(after.scheduledAt, new Date("2026-12-20T10:00").toISOString());
    assert.equal(after.status, "posted");
    assert.ok(after.postedAt);
  });

  it("[control] and back changes only its status", async () => {
    for (const scheduledAt of ["2026-12-04T14:30:00.000Z", null]) {
      const d = await seed({ mediaKind: "image", tweets: [{ text: "Words", assetIds: [A] }], status: scheduledAt ? "scheduled" : "draft", scheduledAt });
      const rowOf = async () => {
        const { status, postedAt, updatedAt, ...rest } = await saved(d.id);
        void updatedAt;
        return { status, posted: !!postedAt, rest };
      };
      const before = await rowOf();
      assert.equal((await (await call("POST", "/api/x/publish", { property: PROPERTY, ids: [d.id] })).json()).published, 1);
      assert.deepEqual(await rowOf(), { status: "posted", posted: true, rest: before.rest });
      assert.equal((await (await call("POST", "/api/x/publish", { property: PROPERTY, ids: [d.id], published: false })).json()).unpublished, 1);
      assert.deepEqual(await rowOf(), { status: before.status, posted: true, rest: before.rest });
    }
  });
});

/* ------------------------------------------------------------------ the rest of a draft */

group("the rest of a draft", () => {
  it("has a title that can be cleared", async () => {
    const d = await seed({ title: "My title" });
    const p = await edit(d);
    const title = p.first((el) => el.type === "input" && el.props.placeholder === "Untitled");
    (title.onChange as (e: object) => void)({ target: { value: "" } });
    await p.settle();
    await p.press("Save");
    assert.equal((await saved(d.id)).title, null);
    // Saves that don't mention the title keep it.
    const named = await seed({ title: "Kept" });
    assert.equal((await saveDraft({ id: named.id, property: PROPERTY, tweets: named.tweets }))?.title, "Kept");
  });

  it("keeps what it says it holds, unless its pictures change", async () => {
    const cases: [DraftInput["kind"], DraftInput["mediaKind"], XDraftTweet[]][] = [
      ["single", "image", [{ text: "Its picture was lost by 0.6.2" }]],
      ["single", "text", [{ text: "One" }, { text: "Two", assetIds: [A] }]],
      ["thread", "video", [{ text: "One" }, { text: "Two" }]],
    ];
    for (const [kind, mediaKind, tweets] of cases) {
      const d = await seed({ kind, mediaKind, tweets });
      const p = await edit(d);
      await p.press("Save");
      await p.press("Save");
      assert.deepEqual([(await saved(d.id)).kind, (await saved(d.id)).mediaKind], [kind, mediaKind]);
      p.close();
    }
    const d = await seed({ mediaKind: "image", tweets: [{ text: "Words", assetIds: [A] }] });
    const p = await edit(d);
    await setPicture(p, 0, null);
    await p.press("Save");
    assert.equal((await saved(d.id)).mediaKind, "text");
    await setPicture(p, 0, NEW);
    await p.press("Save");
    assert.equal((await saved(d.id)).mediaKind, "image");
  });

  it("never gets a score that arrives late for the draft that was open before", async () => {
    const first = await seed({ tweets: [{ text: "First words" }] });
    const second = await seed({ tweets: [{ text: "Second words" }], score: { reach: "kept", saves: "kept" } });
    const scoring = held<undefined>();
    answers.set("POST /api/x/score", () => scoring.wait());
    const p = await edit(first);
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(scoring.waiting(), 1);
    await p.go(`draft=${second.id}`);
    scoring.give(undefined); // the first draft's score
    await p.settle();
    await p.press("Save");
    assert.deepEqual((await saved(second.id)).score, { reach: "kept", saves: "kept" });
    p.close();
    for (let n = scoring.waiting(); n > 0; n -= 1) scoring.give(undefined);
  });

  it("never gets the score of the draft that was open before", async () => {
    const strong = "I shipped 14 tents in 3 days.\n\nHere is what broke, and what I'd do again.";
    const first = await seed({ tweets: [{ text: strong }] });
    const second = await seed({ tweets: [{ text: "Same" }], score: { reach: "kept", saves: "kept" } });
    const p = await edit(first);
    await new Promise((resolve) => setTimeout(resolve, 450));
    await p.settle(); // the first draft has been scored
    const scoring = held<undefined>();
    answers.set("POST /api/x/score", () => scoring.wait());
    await p.go(`draft=${second.id}`);
    await p.press("Save");
    assert.deepEqual((await saved(second.id)).score, { reach: "kept", saves: "kept" });
    p.close();
    for (let n = scoring.waiting(); n > 0; n -= 1) scoring.give(undefined);
  });
});

/* ------------------------------------------------------------------ the route */

group("GET /api/x/drafts with an id", () => {
  it("gives that draft only to its own profile, and null for one that isn't there", async () => {
    const d = await seed();
    const get = async (property: string, id: string) => (await call("GET", `/api/x/drafts?property=${encodeURIComponent(property)}&id=${id}`)).json();
    assert.equal((await get(PROPERTY, d.id)).draft.id, d.id);
    assert.deepEqual(await get("x:@someone_else", d.id), { draft: null });
    assert.deepEqual(await get(PROPERTY, "00000000-0000-4000-8000-000000000000"), { draft: null });
    assert.deepEqual(await get(PROPERTY, "not-an-id"), { draft: null });
  });
});
