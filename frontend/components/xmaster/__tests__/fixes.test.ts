// Bugs that must not come back: the index counted files twice,
// setup gave the wrong number of blocked words, "Offer image generation" did nothing, changing a view
// loaded things again over the user's edits, publishing a day's posts jumped to another day, and the
// index calendar's details ignored the account chosen. Also, the Score view's table could lose its last rows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { draft, elements, HANDLE, open, profileOf, restore, words } from "./harness";

const { ROBOTIC_WORDS } = await import("@/lib/brand/lint");
const { DEFAULT_SETTINGS } = await import("@/lib/x/types");
const { ComposerPage } = await import("../ComposerPage");
const { ImageBox } = await import("../composer/ImageBox");
const { FeatureTable } = await import("../composer/ScoreView");
const { studyTable } = await import("../composer/study");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { OverviewPage } = await import("../OverviewPage");
const { DayDetails } = await import("../PlannerDetails");
const { LINTER_NOTE } = await import("../XWizard");
const { XShell } = await import("../XShell");

afterEach(restore);

const Composer = ({ handle }: { handle: string }) => ComposerPage({ handle, study: studyTable() });

describe("the Index page's ready count", () => {
  it("counts a file once, as the profile's card does", async () => {
    const item = (id: string, kind: string, indexed = true) => ({ id, kind, seq: 1, label: `@${id}`, detail: null, indexed, count: 1 });
    const p = await open(IndexPage, { handle: HANDLE }, {
      answers: {
        "GET /api/x/indexation": () => ({
          items: [item("account", "account"), item("sample", "sample"), item("f1", "asset"), item("f2", "asset"), item("f3", "asset", false)],
          stats: { pages: 4, chunks: 9, tokens: 1200 },
        }),
        "GET /api/x/assets": () => ({ assets: ["f1", "f2", "f3"].map((id, i) => ({ id, seq: i, kind: "text", label: id, sourceUrl: null, status: i < 2 ? "ready" : "failed", error: null, createdAt: "2026-11-30T10:00:00Z" })) }),
      },
    });
    assert.equal((p.child(XShell) as unknown as { subtitle: string }).subtitle, "4 sources ready · 9 chunks · 1,200 tokens");
    p.close();
  });
});

describe("the index calendar", () => {
  it("lists only the chosen account's posts for a day, as many as the calendar says", async () => {
    const createdAt = new Date(Date.now() - 86_400_000).toISOString();
    const post = (id: string, handle: string) => ({ id, handle, text: `Post ${id}`, url: "", createdAt, likeCount: 0, retweetCount: 0, replyCount: 0, viewCount: 0, mediaKind: "text" });
    const account = (id: string) => ({ id, kind: "account", seq: 1, label: `@${id}`, detail: null, indexed: true, count: 1 });
    const p = await open(IndexPage, { handle: HANDLE }, {
      search: "view=calendar",
      answers: {
        "GET /api/x/indexation": () => ({ items: [account(HANDLE), account("example_other")], stats: { pages: 0, chunks: 0, tokens: 0 } }),
        "GET /api/x/posts": () => ({ posts: [post("a", HANDLE), post("b", HANDLE), post("c", "example_other")] }),
      },
    });
    const listed = () => elements((p.child(XShell) as unknown as { inspector: unknown }).inspector).filter((el) => el.type === "li").map((el) => words(el).slice(0, 6));
    await p.press(/: 3 posts$/);
    assert.deepEqual(listed(), ["Post a", "Post b", "Post c"]);
    await p.press("@example_other");
    assert.ok(p.has(/: 1 post$/));
    assert.deepEqual(listed(), ["Post c"]);
    p.close();
  });
});

describe("setup's blocked words", () => {
  it("are counted from the linter's own lists", () => {
    const lint = readFileSync(new URL("../../../lib/brand/lint.ts", import.meta.url), "utf8");
    const shapes = /const STRUCTURAL_TELLS[^=]*= \[([\s\S]*?)\n\];/.exec(lint)![1].match(/\bkey: "/g)!.length;
    assert.ok(LINTER_NOTE.includes(`${ROBOTIC_WORDS.length} words and ${shapes} sentence shapes`), LINTER_NOTE);
  });
});

describe("Offer image generation", () => {
  const composer = (imagesEnabled: boolean, search: string) =>
    open(Composer, { handle: HANDLE }, {
      search,
      answers: { "GET /api/x/profiles": () => ({ profile: profileOf(HANDLE, { settings: { ...DEFAULT_SETTINGS, imagesEnabled } }) }) },
    });
  const boxes = (p: { result(): unknown }) => elements(p.result()).filter((el) => el.type === ImageBox).length;

  it("on: there's an image box for a post, and one for each post in a thread", async () => {
    const post = await composer(true, "");
    assert.equal(boxes(post), 1);
    post.close();
    const thread = await composer(true, "mode=thread");
    await thread.press("Image");
    assert.equal(boxes(thread), 1);
    thread.close();
  });
  it("off: it's hidden in the composer entirely, as Settings says", async () => {
    for (const search of ["", "mode=thread", "mode=video"]) {
      const p = await composer(false, search);
      assert.equal(boxes(p), 0, search);
      assert.equal(p.has("Image"), false, search);
      p.close();
    }
  });
  it("is on for a profile that never chose, as it always was", async () => {
    const p = await open(Composer, { handle: HANDLE });
    assert.equal(boxes(p), 1);
    p.close();
  });
});

describe("changing the view", () => {
  it("in the composer, never loads the draft, idea or template again over what's been written", async () => {
    const p = await open(Composer, { handle: HANDLE }, { search: "template=t1" });
    await p.settle();
    const box = () => elements(p.result()).find((el) => el.type === "textarea" && el.props?.placeholder === "Write your post…")!.props!;
    assert.equal(box().value, "{Thing} {did this}.");
    (box().onChange as (e: object) => void)({ target: { value: "My own words" } });
    await p.settle();
    await p.view("score");
    await p.view("write");
    assert.equal(box().value, "My own words");
    assert.equal(p.search(), "?template=t1");
    p.close();
  });

  it("in Ideas, keeps edits, and asks for its template only once", async () => {
    const p = await open(IdeasPage, { handle: HANDLE }, { search: "template=t1" });
    const edit = () => elements(p.result()).find((el) => el.type === "textarea")!.props!;
    (edit().onChange as (e: object) => void)({ target: { value: "Edited" } });
    await p.settle();
    for (const view of ["table", "cards"]) {
      await p.view(view);
      assert.equal(edit().value, "Edited", view);
    }
    assert.equal(p.lines().filter((a) => a === "GET /api/x/templates").length, 1);
    p.close();
  });

  it("is kept in the address, for its browser tab", async () => {
    const p = await open(IdeasPage, { handle: HANDLE });
    await p.view("board");
    assert.equal(p.search(), "?view=board");
    await p.view("cards");
    assert.equal(p.search(), "", "the usual view has no parameter");
    p.close();
  });
});

describe("the Score view's table", () => {
  it("has nothing around it that StickyTableHeaders would clip, so every row can be reached", async () => {
    const p = await open(Composer, { handle: HANDLE });
    await p.view("score");
    const around = elements(p.result()).filter((el) => el.type !== FeatureTable && elements(el.props?.children).some((inner) => inner.type === FeatureTable));
    assert.ok(around.length > 1);
    // It clips every box with this class around a table that fits (components/ui/StickyTableHeaders).
    for (const el of around) assert.doesNotMatch(String(el.props?.className ?? ""), /(?:^|\s)overflow-x-auto(?:\s|$)/);
    p.close();
  });
});

describe("the planner", () => {
  it("keeps the same day open after publishing, with its message and its way back", async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    let posted = false;
    const p = await open(OverviewPage, { handle: HANDLE }, {
      answers: { "GET /api/x/drafts": () => ({ drafts: [draft("d1", { scheduledAt: soon, status: posted ? "posted" : "scheduled" })] }) },
    });
    const day = () => (p.child(DayDetails) as unknown as { day: string; onChanged: () => void });
    const first = day().day;
    assert.notEqual(first, undefined);
    posted = true;
    day().onChanged();
    await p.settle();
    assert.equal(day().day, first);
    assert.equal((p.child(DayDetails) as unknown as { drafts: { status: string }[] }).drafts[0].status, "posted");
    p.close();
  });
});
