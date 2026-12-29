// When something can't be deleted or changed, it stays, the page says why, and it can be tried again. X
// Master never acts as if it worked, not even when the list can't be loaded again afterwards, and what was
// typed for the change is kept.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ANSWERS, draft, elements, gate, HANDLE, idea, open, PROPERTY, restore, words, type Answers, type Opened } from "./harness";

const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { ChatPage } = await import("../ChatPage");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { MediaPage } = await import("../MediaPage");
const { OverviewPage } = await import("../OverviewPage");
const { DayDetails } = await import("../PlannerDetails");
const { ProfilesPage } = await import("../ProfilesPage");
const { SavedPage } = await import("../SavedPage");
const { send, read, remove } = await import("../send");
const { TrackersPage } = await import("../TrackersPage");
const { Dialog, Notice } = await import("../ui");

afterEach(restore);

type Page = (props: { handle: string }) => unknown;
const text = (p: Opened) => elements(p.result()).flatMap((el) => Object.values(el.props ?? {}).filter((v): v is string => typeof v === "string")).join(" | ") + words(p.result());
const problems = (p: Opened) => elements(p.result()).filter((el) => el.type === Notice && el.props?.tone === "bad").map((el) => String(el.props!.children));
const asking = (p: Opened) => elements(p.result()).find((el) => el.type === ConfirmDialog)?.props as { busy: boolean; onConfirm(): void; onCancel(): void } | undefined;

/** Each way it can fail, and what the page must say. */
const FAILURES: [how: string, answer: () => unknown, says: RegExp][] = [
  ["the app says why", () => Response.json({ error: "failed", message: "The disk is full." }, { status: 500 }), /^The disk is full\.$/],
  ["it fails with no words", () => new Response("<html>Server error</html>", { status: 500 }), /error 500/],
  ["nothing answers", () => { throw new TypeError("Failed to fetch"); }, /didn't answer/],
  ["the answer is cut off", () => new Response('{"ok":tr', { status: 200 }), /didn't answer/],
  ["an answer with an error in it", () => ({ error: "database unavailable" }), /database unavailable/],
];
/** An answer that says it worked, without saying anything was deleted. */
const VAGUE: (typeof FAILURES)[number] = ["it doesn't say it was deleted", () => ({}), /didn't say whether that was deleted/];

const DELETES: [what: string, page: Page, search: string, button: string, request: string, shows: RegExp][] = [
  ["a profile", (() => ProfilesPage()) as Page, "", "Delete Name of example_outdoors", "DELETE /api/x/profiles", /^Delete Name of example_outdoors$/],
  ["a source", IndexPage, "", "Remove A picture", "DELETE /api/x/assets", /^Remove A picture$/],
  ["an image", MediaPage, "", "Delete image #1", "DELETE /api/x/assets", /^Delete image #1$/],
  ["a draft", SavedPage, "show=draft", "Discard Draft d1", "DELETE /api/x/drafts", /^Discard Draft d1$/],
  ["a conversation", ChatPage, "", "Delete conversation #1", "DELETE /api/x/chats", /^Delete conversation #1$/],
  ["a tracker", TrackersPage, "", "Delete tracker topic k1", "DELETE /api/x/trackers", /^Delete tracker topic k1$/],
  ["a saved idea", SavedPage, "show=idea", "Discard Idea i1", "PATCH /api/x/ideas", /^Discard Idea i1$/],
  ["an idea", IdeasPage, "", "Dismiss idea", "PATCH /api/x/ideas", /^Dismiss idea$/],
];

describe("a delete that fails", () => {
  for (const [what, page, search, button, request, shows] of DELETES) {
    it(`keeps ${what}, says why, and can be tried again or cancelled`, async () => {
      for (const [how, answer, says] of [...FAILURES, ...(request.startsWith("DELETE") ? [VAGUE] : [])]) {
        let broken = true;
        const gets = Object.fromEntries(
          Object.keys(ANSWERS).filter((k) => /^GET \/api\/x\/(?:profiles|assets|drafts|chats|trackers|ideas)$/.test(k)).map((k) => [k, ANSWERS[k]]),
        );
        let listsDown = false;
        const answers: Answers = {
          // Once it's pressed, the lists can't be loaded again either.
          ...Object.fromEntries(Object.entries(gets).map(([k, get]) => [k, (u: URL, b: unknown) => (listsDown && !u.searchParams.has("id") ? Response.json({ error: "down" }, { status: 503 }) : get(u, b))])),
          [request]: () => (broken ? answer() : { ok: true }),
        };
        const p = await open(page, { handle: HANDLE }, { search, answers });
        const count = () => p.lines().filter((l) => l.startsWith(request)).length;
        listsDown = true;
        await p.press(button);
        asking(p)!.onConfirm();
        await p.settle();
        assert.ok(asking(p), `${how}: the question stays open`);
        assert.ok(p.has(shows), `${how}: it's still there`);
        assert.equal(problems(p).length, 1, how);
        assert.match(problems(p)[0], says, how);
        assert.deepEqual([asking(p)!.busy, count()], [false, 1], how);
        asking(p)!.onCancel();
        await p.settle();
        assert.equal(asking(p), undefined, how);
        assert.ok(p.has(shows), `${how}: and after it's cancelled`);

        await p.press(button);
        assert.deepEqual(problems(p), [], `${how}: asked again, with no old reason`);
        broken = false;
        asking(p)!.onConfirm();
        await p.settle();
        assert.equal(asking(p), undefined, `${how}: now it's gone, the question closes`);
        assert.equal(count(), 2, how);
        if (button !== "Dismiss idea") assert.equal(p.has(shows), false, `${how}: and only now is it off the list, though that can't be loaded`);
        p.close();
        restore();
      }
    });
  }

  it("isn't sent twice by quick presses, and can't be cancelled half-way", async () => {
    const wait = gate();
    let gone = false;
    const p = await open(MediaPage, { handle: HANDLE }, {
      answers: {
        "GET /api/x/assets": (u, b) => (gone ? { assets: [] } : ANSWERS["GET /api/x/assets"](u, b)),
        "DELETE /api/x/assets": async () => (await wait.promise, (gone = true), { ok: true }),
      },
    });
    await p.press("Delete image #1");
    const { onConfirm } = asking(p)!;
    onConfirm();
    onConfirm();
    await p.settle();
    asking(p)!.onConfirm();
    asking(p)!.onCancel();
    await p.settle();
    assert.equal(asking(p)?.busy, true, "it's still waiting");
    assert.ok(p.has("Delete image #1"), "and nothing goes until the app has answered");
    wait.open();
    await p.settle();
    assert.deepEqual([p.lines().filter((l) => l.startsWith("DELETE")).length, asking(p), p.has("Delete image #1")], [1, undefined, false]);
    p.close();
  });
});

describe("the planner", () => {
  const day = { drafts: [draft("d1"), draft("d2"), draft("d3", { status: "posted" })] as never, day: "2026-12-02", property: PROPERTY, author: { name: "A", handle: "a" }, onClose() {}, onEdit() {}, onPlan() {} };

  it("never says a post was marked when it wasn't, and shows what's really saved", async () => {
    for (const button of ["Published?", "Not published", /^Mark all 2 published/] as const) {
      for (const [how, answer, says] of FAILURES) {
        let checked = 0;
        const p = await open(DayDetails, { ...day, onChanged: () => void (checked += 1) }, { answers: { "POST /api/x/publish": answer } });
        await p.press(button);
        assert.match(problems(p).join(), says, how);
        assert.doesNotMatch(text(p), /Marked|Moved/, how);
        assert.deepEqual([checked, p.control(button).disabled], [1, false], `${how}: it looks again at what's saved, and can be tried again`);
        p.close();
        restore();
      }
    }
  });

  it("says how many it couldn't change", async () => {
    for (const [answer, says, bad] of [
      [{ published: 2, missed: 0, indexed: 2 }, /^Marked 2 published and indexed 2 into your brain\.$/, false],
      [{ published: 1, missed: 1, indexed: 2 }, /^Marked 1 published and indexed 2 into your brain\. 1 couldn't be changed, because it isn't there any more\.$/, true],
      [{ published: 0, missed: 2, indexed: 0 }, /^Marked 0 published\. 2 couldn't be changed, because they aren't there any more\.$/, true],
    ] as const) {
      const p = await open(DayDetails, { ...day, onChanged() {} }, { answers: { "POST /api/x/publish": () => answer } });
      await p.press(/^Mark all 2 published/);
      const [notice] = elements(p.result()).filter((el) => el.type === Notice);
      assert.match(String(notice.props!.children), says);
      assert.equal(notice.props!.tone === "bad", bad);
      p.close();
    }
  });

  it("pays to index once, however quickly it's pressed", async () => {
    const wait = gate();
    const p = await open(DayDetails, { ...day, onChanged() {} }, { answers: { "POST /api/x/publish": async () => (await wait.promise, { published: 1, indexed: 1 }) } });
    const press = p.control("Published?").onClick as () => void;
    press();
    press();
    (p.control(/^Mark all/).onClick as () => void)();
    await p.settle();
    wait.open();
    await p.settle();
    assert.equal(p.lines().length, 1);
    p.close();
  });

  it("keeps its posts on screen when they can't be loaded again", async () => {
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    let broken = false;
    const p = await open(OverviewPage, { handle: HANDLE }, {
      answers: { "GET /api/x/drafts": () => (broken ? Response.json({ error: "no" }, { status: 500 }) : { drafts: [draft("d1", { scheduledAt: soon, status: "scheduled" })] }) },
    });
    const details = () => p.child(DayDetails) as unknown as { drafts: { id: string }[]; onChanged(): void };
    assert.deepEqual(details().drafts.map((d) => d.id), ["d1"]);
    broken = true;
    details().onChanged();
    await p.settle();
    assert.deepEqual(details().drafts.map((d) => d.id), ["d1"]);
    p.close();
  });
});

describe("what was typed for a change that fails", () => {
  const field = (p: Opened, test: (props: Record<string, unknown>) => boolean) =>
    elements(p.result()).find((el) => (el.type === "input" || el.type === "textarea" || el.props?.id === "xn-url") && test(el.props!))!.props as unknown as { value: string; onChange(x: unknown): void };
  const edit = async (p: Opened, at: ReturnType<typeof field>, value: string) => {
    at.onChange({ target: { value } });
    await p.settle();
  };

  it("in a saved idea: the editor stays open with it", async () => {
    for (const [how, answer, says] of FAILURES) {
      let broken = true;
      const p = await open(SavedPage, { handle: HANDLE }, { search: "show=idea", answers: { "GET /api/x/ideas": () => ({ ideas: [idea("i1", { saved: true })] }), "PATCH /api/x/ideas": () => (broken ? answer() : { ok: true }) } });
      await p.press("Edit Idea i1");
      await edit(p, field(p, (x) => x.rows === 9), "An hour of work");
      await p.press("Save");
      assert.ok(elements(p.result()).some((el) => el.type === Dialog), how);
      assert.match(problems(p).join(), new RegExp(`^Not saved\\. .*${says.source.replace(/[\^$]/g, "")}`), how);
      assert.equal(field(p, (x) => x.rows === 9).value, "An hour of work", how);
      broken = false;
      await p.press("Save");
      assert.equal(elements(p.result()).some((el) => el.type === Dialog), false, how);
      assert.equal((p.asked.filter((a) => a.line.startsWith("PATCH")).at(-1)!.body as { body: string }).body, "An hour of work");
      p.close();
      restore();
    }
  });

  it("as a source: the text stays, and only what was added is cleared", async () => {
    for (const [how, answer] of [...FAILURES, ["it couldn't be read", () => ({ ok: false, message: "Nothing readable." }), /./] as (typeof FAILURES)[number]]) {
      let broken = true;
      const wait = gate();
      const p = await open(IndexPage, { handle: HANDLE }, { answers: { "POST /api/x/assets": async () => (broken ? answer() : (await wait.promise, { ok: true, chunks: 2 })) } });
      const area = () => field(p, (x) => x.placeholder === "Paste here…");
      await edit(p, area(), "Long notes");
      await p.press("Add text");
      assert.equal(area().value, "Long notes", how);
      assert.equal(p.control("Add text").disabled, false, how);
      broken = false;
      await p.press("Add text");
      if (how === "nothing answers") await edit(p, area(), "Something newer");
      wait.open();
      await p.settle();
      assert.equal(area().value, how === "nothing answers" ? "Something newer" : "", how);
      p.close();
      restore();
    }
  });

  it("as a tracker: the words stay, and it says why", async () => {
    for (const [how, answer, says] of FAILURES) {
      const p = await open(TrackersPage, { handle: HANDLE }, { answers: { "POST /api/x/trackers": answer } });
      const target = () => field(p, (x) => x.placeholder === "winter hiking");
      await edit(p, target(), "trail shoes");
      await p.press("Add");
      assert.equal(target().value, "trail shoes", how);
      assert.match(problems(p).join(), new RegExp(`That tracker wasn't added\\. .*${says.source.replace(/[\^$]/g, "")}`), how);
      p.close();
      restore();
    }
  });
});

describe("the app's answers", () => {
  it("are never mistaken for something they don't say, and never throw", async () => {
    const reply = (make: () => Response | Promise<Response>) => {
      globalThis.fetch = (async () => make()) as typeof fetch;
    };
    for (const [make, ok, status] of [
      [() => Response.json({ a: 1 }), true, 200], [() => Response.json({ error: "no" }), false, 200], [() => Response.json({ error: "no", message: "Why" }, { status: 409 }), false, 409],
      [() => Response.json(null), false, 200], [() => Response.json("ok"), false, 200], [() => new Response("", { status: 204 }), false, 0], [() => new Response("<html>", { status: 404 }), false, 404],
      [() => Promise.reject(new TypeError("down")), false, 0],
    ] as const) {
      reply(make);
      const r = await send("POST", "/api/x/drafts", {});
      assert.deepEqual([r.ok, r.status, r.ok || r.reason.length > 0], [ok, status, true]);
      reply(make);
      assert.equal((await read("/api/x/drafts")) !== null, ok);
      reply(make);
      assert.equal(typeof (await remove("/api/x/drafts?id=1")), "string", "none of these says it was deleted");
    }
    reply(() => Response.json({ ok: true }));
    assert.equal(await remove("/api/x/drafts?id=1"), null);
    reply(() => Response.json({ ok: true, error: "but not really" }));
    assert.equal(await remove("/api/x/drafts?id=1"), "but not really");
  });
});
