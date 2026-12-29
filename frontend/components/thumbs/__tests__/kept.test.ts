// What Thumb AI's page does about paid images: it joins what's already being made, asks before a possible
// second charge and sends exactly that request again after a yes, saves kept images for free, and shows
// images that are being made somewhere else. The server is a stand-in, and every request is counted. Its
// rules have their own tests (lib/thumbs/__tests__).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mount, type Mounted } from "@/components/dashboard/__tests__/hookRunner";
import { address, all, button, contexts, page, paid, part, press, restore, text } from "@/components/carousels/__tests__/harness";
import { emptySpec, type ThumbProject, type ThumbVariant } from "@/lib/thumbs/types";

const { Builder, clock } = await import("../ThumbBuilder");
const { ErrorPanel } = await import("../ErrorPanel");
const { VariantRow } = await import("../VariantRow");
const { SecondCharge } = await import("@/components/carousels/PaidImages");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { Steps } = await import("@/components/carousels/parts");

type View = Mounted<never, unknown>;
type Reply = { status?: number; json: object };

const variant = (idx: number): ThumbVariant => ({ id: `v${idx}`, projectId: "p1", idx, imageUrl: `/api/thumbs/file?name=${idx}.png`, prompt: "", meta: {}, createdAt: "" });
const project = (n: number, over: Partial<ThumbProject> = {}): ThumbProject => ({
  id: "p1",
  seq: 1,
  title: "MY TENT LEAKED",
  spec: { ...emptySpec(), title: "MY TENT LEAKED", templateId: "t1", variationCount: 3 },
  status: "ready",
  variants: Array.from({ length: n }, (_, i) => variant(i)),
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

let asked: string[];
/** What each paid or kept request sent, in order. */
let sent: Record<string, unknown>[];
/** What the next ones answer. */
let replies: (Reply | Promise<Reply>)[];
let saved: ThumbProject;
let now: { making: boolean; waiting: { token: string; state: string; message: string; slide: null; at: string }[] | null };
let ticks: (() => void)[];

const realWait = clock.wait;
beforeEach(() => {
  asked = page("/ai/thumbnails/p1", () => ({}));
  sent = [];
  replies = [];
  ticks = [];
  saved = project(2);
  now = { making: false, waiting: [] };
  clock.wait = () => new Promise((go) => ticks.push(go));
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const request = `${init?.method ?? "GET"} ${String(input)}`;
    asked.push(request);
    if (/^POST \/api\/thumbs\/(generate|variant|kept)$/.test(request)) {
      sent.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
      const { status = 200, json } = await (replies.shift() ?? Promise.resolve({ status: 500, json: { error: "unexpected" } }));
      return Response.json(json, { status });
    }
    if (request.startsWith("GET /api/thumbs/generate?")) return Response.json({ ...now, price: "1 image: about $0.19." });
    if (request === "GET /api/thumbs/templates") return Response.json({ templates: [] });
    if (request.includes("/api/thumbs/projects")) return Response.json({ project: saved });
    return Response.json({});
  }) as unknown as typeof fetch;
});
afterEach(() => {
  for (const go of ticks.splice(0)) go();
  clock.wait = realWait;
  restore();
});

async function open(id: string | null = "p1"): Promise<View> {
  const h = mount(Builder, { id, adopt: () => {} }, contexts()) as unknown as View;
  await h.settle();
  return h;
}
const errorOf = (h: View) => all(h.result, (e) => e.type === ErrorPanel)[0]?.props.error as Record<string, unknown> | undefined;
const question = (h: View) => all(h.result, (e) => e.type === SecondCharge)[0]?.props as { certain: boolean; message: string; onAnswer: (yes: boolean) => void } | undefined;
const rows = (h: View) => all(h.result, (e) => e.type === VariantRow).length;
/** Says yes to the price question, which every paid press asks first. */
async function approve(h: View): Promise<void> {
  await h.settle();
  const [ask] = all(h.result, (e) => e.type === ConfirmDialog);
  assert.ok(ask, "the price was asked");
  (ask.props.onConfirm as () => void)();
  await h.settle();
}
const item = (state: string) => ({ token: `t-${state}`, state, message: `A ${state} one.`, slide: null, at: "" });

describe("a possible second charge", () => {
  it("is asked about, and only a yes sends that same request again, with its token", async () => {
    const h = await open();
    replies = [{ status: 409, json: { error: "maybe_charged", message: "It may have been charged.", token: "tok" } }];
    press(button(h.result, "1 more"));
    await approve(h);
    assert.deepEqual([question(h)?.certain, question(h)?.message, errorOf(h)], [false, "It may have been charged.", undefined]);
    question(h)!.onAnswer(false);
    await h.settle();
    assert.deepEqual([question(h), sent.length], [undefined, 1], "no sends nothing");

    replies = [
      { status: 409, json: { error: "maybe_charged", message: "It may have been charged.", token: "tok" } },
      { json: { project: project(5) } },
    ];
    press(button(h.result, "3 more"));
    await approve(h);
    question(h)!.onAnswer(true);
    await h.settle();
    const [, first, again] = sent;
    assert.deepEqual([first.count, again.count, again.tryAgain, again.id], [3, 3, "tok", "p1"]);
    assert.deepEqual({ ...again, tryAgain: undefined }, { ...first, tryAgain: undefined }, "exactly the same otherwise");
    assert.deepEqual(first.approved, { images: 3, model: "gpt-image-2" }, "with the yes to its price");
    assert.deepEqual([question(h), rows(h)], [undefined, 5]);

    replies = [{ json: { project: project(6) } }];
    press(button(h.result, "1 more"));
    await approve(h);
    assert.equal(sent.at(-1)?.tryAgain, undefined, "the yes was only for that one");
    h.unmount();
  });

  it("the same for making a variation again, and it says when it's certain", async () => {
    const h = await open();
    replies = [
      { status: 409, json: { error: "image_lost", message: "It's lost.", token: "tok" } },
      { json: { project: project(2) } },
    ];
    (part(h.result, VariantRow).props.onRefine as (p: object) => void)({ direction: "Bigger text", useSelf: true });
    await h.settle();
    (part(h.result, VariantRow).props.onRegenerate as () => void)();
    await approve(h);
    assert.equal(question(h)?.certain, true);
    question(h)!.onAnswer(true);
    await h.settle();
    assert.deepEqual(sent.map((s) => [s.variantId, s.direction, (s.references as string[]).length, s.tryAgain]), [
      ["v0", "Bigger text", 1, undefined],
      ["v0", "Bigger text", 1, "tok"],
    ]);
    h.unmount();
  });

  it("isn't asked when it has only just happened: that's a failure, in the server's words", async () => {
    const h = await open();
    replies = [{ status: 502, json: { error: "maybe_charged", message: "It timed out. Nobody can tell.", token: "tok", errors: ["Variation 3: It timed out."] } }];
    now = { making: false, waiting: [item("unsure")] };
    press(button(h.result, "1 more"));
    await approve(h);
    assert.deepEqual([question(h), errorOf(h)?.note, errorOf(h)?.title], [undefined, "It timed out. Nobody can tell.", undefined]);
    assert.match(text(all(h.result, (e) => e.props["aria-label"] === "Paid images that need you")), /A unsure one\./);
    assert.equal(sent.length, 1, "and nothing is tried again");
    h.unmount();
  });

  it("when some were made, they're shown, with what stopped it", async () => {
    const h = await open();
    replies = [{ json: { project: project(3), partial: ["Variation 4: It timed out."], problem: { message: "Nobody can tell." } } }];
    press(button(h.result, "3 more"));
    await approve(h);
    assert.deepEqual([rows(h), errorOf(h)?.note], [3, "It stopped early. Nobody can tell. The images it made are below."]);
    h.unmount();
  });
});

describe("a thumbnail that's already being made", () => {
  it("when it joins one, it says nothing was charged", async () => {
    const h = await open();
    replies = [{ json: { project: project(3), joined: true } }];
    press(button(h.result, "1 more"));
    await approve(h);
    assert.match(text(h.result) + JSON.stringify(all(h.result, (e) => typeof e.props.children === "string").map((e) => e.props.children)), /already being made, so nothing new was started or charged/);
    h.unmount();
  });

  it("when it's another one, it links there, and nothing has failed", async () => {
    const h = await open();
    replies = [{ status: 409, json: { error: "already_generating", message: "It's #7.", projectId: "p7" } }];
    press(button(h.result, "1 more"));
    await approve(h);
    assert.deepEqual([errorOf(h)?.title, errorOf(h)?.note, errorOf(h)?.href], ["Nothing was started", "It's #7.", "/ai/thumbnails/p7"]);
    h.unmount();
  });

  it("shows each image as it's saved, lets nothing else start, and stops looking when it's done", async () => {
    saved = project(1, { status: "generating" });
    now.making = true;
    const h = await open();
    assert.equal(rows(h), 1);
    for (const name of ["1 more", "3 more"]) assert.equal(button(h.result, name).props.disabled, true, name);
    assert.equal(part(h.result, VariantRow).props.locked, true);
    saved = project(2, { status: "generating" });
    ticks.shift()!();
    await h.settle();
    assert.equal(rows(h), 2);

    saved = project(3);
    now.making = false;
    ticks.shift()!();
    await h.settle();
    assert.deepEqual([rows(h), button(h.result, "1 more").props.disabled, ticks.length], [3, false, 0], "with the last one");
    assert.deepEqual(paid(asked), []);
    h.unmount();
  });

  it("the same when this window only finds out by asking, and it ends when the page closes", async () => {
    const h = await open();
    replies = [{ status: 409, json: { error: "already_generating", message: "It's being made.", projectId: "p1" } }];
    press(button(h.result, "1 more"));
    await h.settle();
    now.making = true;
    await approve(h);
    assert.equal(errorOf(h)?.href, undefined, "it's this one");
    assert.equal(button(h.result, "1 more").props.disabled, true);
    h.unmount();
    const before = asked.length;
    ticks.shift()!();
    await h.settle();
    assert.equal(asked.length, before, "a closed page asks for nothing");
  });

  it("one that ended just after the page read it is read again", async () => {
    saved = project(2, { status: "generating" });
    const real = globalThis.fetch;
    let reads = 0;
    globalThis.fetch = (async (input: string, init?: object) => {
      const answer = await real(input, init);
      if (input === "/api/thumbs/projects/p1" && ++reads === 1) saved = project(3);
      return answer;
    }) as unknown as typeof fetch;
    const h = await open();
    assert.equal(rows(h), 3);
    h.unmount();
  });
});

describe("a paid image that isn't saved", () => {
  it("is there when the page opens, which only reads, and is saved for free", async () => {
    now.waiting = [item("kept")];
    const h = await open();
    assert.ok(asked.every((a) => a.startsWith("GET ")), asked.join(", "));
    replies = [{ json: { project: project(3) } }];
    saved = project(3);
    now.waiting = [];
    press(button(h.result, "Save it for free"));
    await h.settle();
    assert.deepEqual(sent, [{ projectId: "p1", token: "t-kept", action: "save" }]);
    assert.deepEqual([rows(h), paid(asked), all(h.result, (e) => text(e) === "Save it for free").length], [3, [], 0]);
    h.unmount();
  });

  it("is deleted only after a yes, says why if that fails, and stays while the server can't say", async () => {
    now.waiting = [item("kept")];
    const h = await open();
    press(button(h.result, "Delete"));
    await h.settle();
    const dialog = all(h.result, (e) => e.type === ConfirmDialog)[0].props;
    assert.deepEqual([dialog.title, sent.length], ["Delete this paid image?", 0]);
    now.waiting = null;
    replies = [{ status: 409, json: { error: "busy", message: "It's being saved." } }];
    (dialog.onConfirm as () => void)();
    await h.settle();
    assert.deepEqual(sent, [{ projectId: "p1", token: "t-kept", action: "delete" }]);
    assert.equal(all(h.result, (e) => e.props.role === "alert" && text(e) === "It's being saved.").length, 1);
    assert.equal(all(h.result, (e) => e.type === "button" && text(e) === "Save it for free").length, 1);
    h.unmount();
  });

  it("stops a new one from being paid for, and it says so without calling it a failure", async () => {
    const h = await open();
    replies = [{ status: 409, json: { error: "images_waiting", message: "One is waiting.", projectId: "p1" } }];
    now.waiting = [item("kept")];
    press(button(h.result, "1 more"));
    await approve(h);
    assert.deepEqual([errorOf(h)?.title, errorOf(h)?.note], ["Nothing was started", "One is waiting."]);
    assert.equal(button(h.result, "Save it for free").props.disabled, false);
    h.unmount();
  });
});

describe("a new thumbnail", () => {
  /** Opens a new one, types a headline, and goes to Preview. Its autosave hasn't run yet. */
  async function fresh(query = ""): Promise<View> {
    address.pathname = "/ai/thumbnails/new";
    address.search = query;
    const h = await open(null);
    const go = async (step: number) => {
      (part(h.result, Steps).props.onStep as (n: number) => void)(step);
      await h.settle();
    };
    await go(1);
    const [headline] = all(h.result, (e) => e.type === "input" && e.props.placeholder === "I BUILT THIS IN A DAY");
    (headline.props.onChange as (e: object) => void)({ target: { value: "NEW ONE" } });
    await h.settle();
    sent = [];
    return (await go(2), h);
  }

  it("waits for its draft to be saved, so its images go in that one and not in a second", async () => {
    saved = project(0);
    let release!: () => void;
    const held = new Promise<void>((go) => (release = go));
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: { method?: string }) => {
      if (init?.method === "POST" && input === "/api/thumbs/projects") await held;
      return real(input, init as RequestInit);
    }) as unknown as typeof fetch;
    const h = await fresh("?template=t1");
    replies = [{ json: { project: project(3) } }];
    press(button(h.result, /^Generate 3$/));
    await approve(h);
    assert.equal(sent.length, 0, "its draft is still being saved");
    release();
    await h.settle();
    assert.deepEqual(sent.map((s) => s.id), ["p1"]);
    h.unmount();
  });

  it("with no draft, goes on with the one the server made, so a possible second charge is asked about", async () => {
    saved = project(0);
    const h = await fresh();
    replies = [
      { status: 502, json: { error: "maybe_charged", message: "Nobody can tell.", token: "tok", projectId: "p1" } },
      { status: 409, json: { error: "maybe_charged", message: "It may have been charged.", token: "tok", projectId: "p1" } },
    ];
    press(button(h.result, /^Generate 3$/));
    await approve(h);
    assert.equal(question(h), undefined);
    press(button(h.result, /^Generate 3$/));
    await approve(h);
    assert.deepEqual(sent.map((s) => s.id), [null, "p1"], "the second one is for the same thumbnail");
    assert.equal(question(h)?.message, "It may have been charged.");
    h.unmount();
  });
});
