// Thumb AI's page and AI chat's create_thumbnail, making the same thumbnail at the same time: one set of
// paid images, whoever is first, and chat never asks for a price when it joins. The real route, the real
// tool, the real engine (../paint.ts) and a REAL PGlite. Only the provider is made up, and every paid
// call is counted.
// `node lib/thumbs/__tests__/run.mjs chat`.
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { assertWithinBudget, ctxFor, db, setToolServiceOverrides } from "../../ai/tools/__tests__/harness";
import { imageProvider } from "../../carousels/__tests__/provider";
import type { ImageModel } from "../../ai/image-models";
import type { RunArtifact, RunChoice } from "../../ai/agent/protocol";
import type { ToolResult } from "../../ai/tools/types";
import type { ThumbProject } from "../types";
import { SITE, generate, kept, project, projectCount, putBack, read, regenerate, restart, savesFail, spec, suite, waiting } from "./app";
import { header } from "./cookies";

const { runTool } = await import("../../ai/tools/registry");
const { saveProject } = await import("../projects-store");

const GPT = {
  id: "gpt-image-2",
  provider: "openai",
  name: "GPT Image 2",
  maxReferences: 16,
  maxN: 10,
  wide: true,
  pricePerImage: 0.19,
  priceUnit: "image",
  priceRaw: 0.19,
  qualities: ["auto", "low", "medium", "high"],
  resolutions: [],
} as ImageModel;

type Card = Omit<RunChoice, "id" | "tool">;

interface Chat {
  /** Every card that asked for money. */
  prices: Card[];
  cards: Card[];
  artifacts: { href?: string }[];
  result: Promise<ToolResult>;
}

/** create_thumbnail, with one variation. `onPrice` runs while its price card is open. */
function chat(title: string, opts: { onPrice?: () => Promise<unknown>; signal?: AbortSignal; siteUrl?: string | null; over?: Parameters<typeof setToolServiceOverrides>[0] } = {}): Chat {
  setToolServiceOverrides({
    listImageModels: async () => ({ models: [GPT], openaiConfigured: true, openrouterConfigured: false, stale: false }),
    listThumbTemplates: async () => [],
    listBrains: async () => [],
    ...opts.over,
  });
  const log = { prices: [] as Card[], cards: [] as Card[], artifacts: [] as { href?: string }[] };
  const report = {
    status() {},
    artifact: (a: Omit<RunArtifact, "id"> & { id?: string }) => void log.artifacts.push(a as { href?: string }),
    async confirm() {
      throw new Error("only choice cards are used here");
    },
    async choose(card: Card) {
      log.cards.push(card);
      if (card.spend) {
        log.prices.push(card);
        await opts.onPrice?.();
      }
      return Object.fromEntries(card.fields.map((f) => [f.key, f.default]));
    },
  };
  const ctx = ctxFor({ report, ...(opts.signal ? { signal: opts.signal } : {}), ...("siteUrl" in opts ? { siteUrl: opts.siteUrl } : {}) });
  return { ...log, result: runTool("create_thumbnail", { title, variations: 1 }, ctx) };
}

const noteOf = (res: ToolResult) => `${res.summary.headline}\n${res.summary.note ?? ""}`;
const pause = () => new Promise((go) => setTimeout(go, 40));

suite("the page and create_thumbnail, making the same thumbnail", () => {
  after(() => setToolServiceOverrides(null));

  it("the page first: chat joins it, says so, and never asks for a price", async () => {
    header.selected = SITE;
    const paid = imageProvider();
    const p = await project();
    const page = generate({ id: p.id, spec: p.spec, count: 2 });
    await paid.call(1, page);

    const c = chat(p.spec.title.toUpperCase());
    await paid.only(1, pause());
    paid.calls[0].finish();
    (await paid.call(2, page)).finish();
    const [answer, res] = await paid.only(2, Promise.all([page, c.result]));
    assert.equal(answer.status, 200);
    assertWithinBudget(res);
    assert.equal(c.prices.length, 0, "no price card");
    assert.equal(c.cards.length, 1, "only the setup card, which costs nothing");
    assert.match(noteOf(res), /^Joined the thumbnail already being made for “HEADLINE \d+”: 2 variations made, nothing charged here/);
    assert.match(noteOf(res), /It was already being made on its page, so this joined it\. Nothing new was started or charged here, and no price was asked\./);
    assert.deepEqual([(res.raw as { projectId: string; joined: boolean }).projectId, c.artifacts.at(-1)?.href], [p.id, `/ai/thumbnails/${p.id}`]);
    assert.deepEqual([(await read(p.id)).variants.length, await projectCount(p.spec.title)], [2, 1]);
  });

  it("chat first: the page is sent to chat's, with a new thumbnail or one it has saved already, and pays nothing", async () => {
    header.selected = SITE;
    const paid = imageProvider();
    const wanted = spec();
    const c = chat(wanted.title);
    await paid.call(1, c.result);
    assert.equal(c.prices.length, 1, "chat's own price was asked once");

    const saved = await project({ title: wanted.title });
    for (const body of [{ spec: wanted }, { id: saved.id, spec: saved.spec }]) {
      const { status, json } = await paid.only(1, generate({ ...body, count: 3 }));
      assert.deepEqual([status, json.error], [409, "already_generating"]);
      assert.match(json.message!, /^This thumbnail is already being made \(#\d+\), so a second one wasn't started or charged/);
      assert.ok(json.projectId && json.projectId !== saved.id, "it says which one to look at");
    }
    paid.calls[0].finish();
    const res = await paid.only(1, c.result);
    assert.match(noteOf(res), /^Made 1 thumbnail variation/);
    assert.equal((await read(saved.id)).variants.length, 0);
  });

  it("the page starts it while chat's price card is open: the approval isn't used, and chat joins the page's", async () => {
    header.selected = SITE;
    const paid = imageProvider();
    const p = await project();
    let page!: ReturnType<typeof generate>;
    const c = chat(p.spec.title, {
      onPrice: async () => {
        page = generate({ id: p.id, spec: p.spec, count: 1 });
        await paid.call(1, page);
      },
    });
    await paid.only(1, Promise.all([pause(), paid.call(1)]));
    paid.calls[0].finish();
    const res = await paid.only(1, c.result);
    await page;
    assert.match(noteOf(res), /Nothing new was started or charged here, and the price the user approved was not used\./);
    assert.equal((res.raw as { projectId: string }).projectId, p.id);
    assert.equal(await projectCount(p.spec.title), 1);
  });

  it("the page's ends after chat's approval but before chat starts: chat gets its result", async () => {
    header.selected = SITE;
    const paid = imageProvider();
    const p = await project();
    let page!: ReturnType<typeof generate>;
    let ready!: () => void;
    let asked!: () => void;
    const held = new Promise<void>((go) => (ready = go));
    const waitingForBrand = new Promise<void>((go) => (asked = go));
    const c = chat(p.spec.title, {
      onPrice: async () => {
        page = generate({ id: p.id, spec: p.spec, count: 1 });
        await paid.call(1, page);
      },
      over: {
        listBrains: async () => [{ property: SITE, status: "ready", name: "Kelmio", colors: { brand: [{ hex: "#112233" }] } }] as never,
        getBrain: async () => ({ property: SITE, status: "ready", colors: { brand: [{ hex: "#112233" }], neutrals: [] } }) as never,
        resolveCarouselBrand: async (brand) => {
          asked();
          await held;
          return brand as never;
        },
      },
    });
    await Promise.race([waitingForBrand, c.result]);
    const brandAsked = await Promise.race([waitingForBrand.then(() => true), pause().then(() => false)]);
    paid.calls[0].finish();
    await page;
    ready();
    const res = await paid.only(1, c.result);
    assert.equal(brandAsked, true, "chat had its yes, and was getting ready");
    assert.match(noteOf(res), /this joined it.*the price the user approved was not used/s);
  });

  it("both at exactly the same moment, in both orders: one set of images", async () => {
    header.selected = SITE;
    for (const pageFirst of [true, false]) {
      const paid = imageProvider();
      const p = await project();
      let open!: () => void;
      let reached!: () => void;
      const approve = new Promise<void>((go) => (open = go));
      const asking = new Promise<void>((go) => (reached = go));
      const c = chat(p.spec.title, { onPrice: async () => (reached(), approve) });
      await asking;
      let page: ReturnType<typeof generate>;
      if (pageFirst) {
        page = generate({ id: p.id, spec: p.spec, count: 1 });
        open();
      } else {
        open();
        page = generate({ id: p.id, spec: p.spec, count: 1 });
      }
      (await paid.call(1)).finish();
      const [answer, res] = await paid.only(1, Promise.all([page, c.result]));
      const total = await projectCount(p.spec.title);
      const { rows } = { rows: [(await read(p.id)).variants.length] };
      // Either the page made it and chat joined, or chat made it and the page was sent there.
      if (answer.status === 200) assert.deepEqual([rows[0], total, (res.raw as { joined?: boolean }).joined], [1, 1, true]);
      else assert.deepEqual([answer.json.error, rows[0], total], ["already_generating", 0, 2]);
      assert.match(noteOf(res), /Joined the thumbnail|Made 1 thumbnail variation/);
    }
  });

  it("another site's thumbnail with the same words is never joined or shown", async () => {
    const paid = imageProvider();
    header.selected = "sc-domain:another-client.example";
    const theirs = await project();
    const page = generate({ id: theirs.id, spec: theirs.spec, count: 1 });
    await paid.call(1, page);
    const c = chat(theirs.spec.title);
    await paid.call(2, c.result);
    assert.equal(c.prices.length, 1, "its own price was asked");
    for (const call of paid.calls) call.finish();
    const [, res] = await paid.only(2, Promise.all([page, c.result]));
    assert.notEqual((res.raw as { projectId: string }).projectId, theirs.id);
    assert.doesNotMatch(noteOf(res), /joined/i);
  });

  it("chat says what happened when the one it joined may have been charged for, and neither of them pays again", async () => {
    header.selected = SITE;
    const paid = imageProvider();
    const p = await project();
    const page = generate({ id: p.id, spec: p.spec, count: 2 });
    await paid.call(1, page);
    const c = chat(p.spec.title);
    await paid.only(1, pause());
    paid.calls[0].drop(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    const [answer, res] = await paid.only(1, Promise.all([page, c.result]));
    assert.equal(answer.json.error, "maybe_charged");
    assertWithinBudget(res);
    assert.equal(c.prices.length, 0);
    assert.match(noteOf(res), /ended without an image: The image request timed out\. RanknestAI can't tell whether the provider charged for it/);
    assert.match(noteOf(res), /Nothing new was started or charged here, and no price was asked\..*Do not make it again/s);
    assert.equal((await paid.only(1, generate({ id: p.id, spec: p.spec, count: 1 }))).json.error, "maybe_charged");
  });

  it("Stop in chat only stops chat's wait: the page's run goes on", async () => {
    header.selected = SITE;
    const paid = imageProvider();
    const p = await project();
    const page = generate({ id: p.id, spec: p.spec, count: 2 });
    await paid.call(1, page);
    const stop = new AbortController();
    const c = chat(p.spec.title, { signal: stop.signal });
    await pause();
    stop.abort();
    await c.result;
    paid.calls[0].finish();
    (await paid.call(2, page)).finish();
    assert.equal((await paid.only(2, page)).json.project?.variants.length, 2);
    assert.equal(c.prices.length, 0);
  });
});

/* ───────────────────────────── thumbnail_more and thumbnail_customise ───────────────────────────── */

type Tool = "thumbnail_more" | "thumbnail_customise";
const TOOLS: Tool[] = ["thumbnail_more", "thumbnail_customise"];

/** One of them on a saved thumbnail, for one image. `onPrice` runs while its price card is open. */
function change(tool: Tool, p: ThumbProject, onPrice?: () => Promise<unknown>) {
  setToolServiceOverrides({ listImageModels: async () => ({ models: [GPT], openaiConfigured: true, openrouterConfigured: false, stale: false }) });
  const prices: string[] = [];
  const report = {
    status() {},
    artifact() {},
    async confirm(card: { title: string }) {
      prices.push(card.title);
      await onPrice?.();
      return true;
    },
  };
  const args = tool === "thumbnail_more" ? { project: p.id, count: 1 } : { project: p.id, variation: 1, direction: "Bigger text" };
  return { prices, result: runTool(tool, args, ctxFor({ report })) };
}

/** A thumbnail for chat's own site, with two variations. They don't count as paid here. */
async function withTwo(): Promise<{ p: ThumbProject; paid: ReturnType<typeof imageProvider> }> {
  header.selected = SITE;
  const before = imageProvider();
  const draft = await project();
  const run = generate({ id: draft.id, spec: draft.spec, count: 2 });
  for (const n of [1, 2]) (await before.call(n, run)).finish();
  return { p: (await run).json.project!, paid: imageProvider() };
}

suite("thumbnail_more and thumbnail_customise share the page's lock and record", () => {
  after(() => setToolServiceOverrides(null));

  for (const tool of TOOLS) {
    it(`${tool}: while the page is making images, nothing more is paid and no price is asked`, async () => {
      const { p, paid } = await withTwo();
      const page = generate({ id: p.id, spec: p.spec, count: 1 });
      await paid.call(1, page);
      const c = change(tool, p);
      const res = await paid.only(1, c.result);
      assert.deepEqual(c.prices, []);
      assert.match(noteOf(res), /already being made \(#\d+\), so a second one wasn't started or charged.*no price was asked/s);
      paid.calls[0].finish();
      assert.equal((await page).status, 200);
    });

    it(`${tool}: while it's making one, the page pays for nothing`, async () => {
      const { p, paid } = await withTwo();
      const c = change(tool, p);
      await paid.call(1, c.result);
      for (const body of [generate({ id: p.id, spec: p.spec, count: 2 }), regenerate({ projectId: p.id, variantId: p.variants[1].id, spec: p.spec })]) {
        assert.equal((await paid.only(1, body)).json.error, "already_generating");
      }
      paid.calls[0].finish();
      await paid.only(1, c.result);
      assert.equal((await read(p.id)).variants.length, tool === "thumbnail_more" ? 3 : 2);
    });

    it(`${tool}: if the page starts while its price card is open, only the page's is paid for`, async () => {
      const { p, paid } = await withTwo();
      let page!: ReturnType<typeof generate>;
      const c = change(tool, p, async () => {
        page = generate({ id: p.id, spec: p.spec, count: 2 });
        await paid.call(1, page);
      });
      const res = await paid.only(1, c.result);
      assert.match(noteOf(res), /already being made/);
      paid.calls[0].finish();
      (await paid.call(2, page)).finish();
      await paid.only(2, page);
    });

    it(`${tool}: one that may have been charged for stops it, and then nothing is paid or asked for until somebody says yes on its page`, async () => {
      const { p, paid } = await withTwo();
      const first = change(tool, p);
      (await paid.call(1, first.result)).refuse(500, "broken");
      assert.match(noteOf(await paid.only(1, first.result)), /can't tell whether the provider charged for it.*Do not make it again/s);
      const again = change(tool, p);
      const res = await paid.only(1, again.result);
      assert.deepEqual(again.prices, []);
      assert.match(noteOf(res), /If you try again, you could be charged twice/);
      assert.equal((await generate({ id: p.id, spec: p.spec, count: 1 })).json.error, "maybe_charged");
      assert.equal((await read(p.id)).status, "ready", "and the thumbnail is as it was");
    });

    it(`${tool}: one that can't be saved is kept, and its page saves it for free after a restart`, async () => {
      const { p, paid } = await withTwo();
      const c = change(tool, p);
      const call = await paid.call(1, c.result);
      savesFail();
      call.finish();
      const res = await paid.only(1, c.result);
      putBack();
      restart();
      assert.match(noteOf(res), /It's been kept, so you can save it again for free/);
      const blocked = change(tool, p);
      assert.match(noteOf(await paid.only(1, blocked.result)), /waiting to be saved here, so nothing new was started or paid for/);
      assert.deepEqual(blocked.prices, []);
      assert.equal((await paid.only(1, kept(p.id, (await waiting(p.id))[0].token, "save"))).status, 200);
      assert.equal((await read(p.id)).variants.length, tool === "thumbnail_more" ? 3 : 2);
    });
  }

  it("thumbnail_more: an identical request from the page joins it", async () => {
    const { p, paid } = await withTwo();
    const c = change("thumbnail_more", p);
    await paid.call(1, c.result);
    const page = generate({ id: p.id, spec: p.spec, count: 1 });
    await paid.only(1, pause());
    paid.calls[0].finish();
    const [answer] = await paid.only(1, Promise.all([page, c.result]));
    assert.deepEqual([answer.status, answer.json.joined, answer.json.project?.variants.length], [200, true, 3]);
  });

  it("thumbnail_more: keeps settings that were changed on its page while the price card was open, and goes on to the next composition", async () => {
    const { p, paid } = await withTwo();
    const c = change("thumbnail_more", p, () => saveProject({ id: p.id, spec: { ...p.spec, title: "TYPED MEANWHILE" } }));
    const call = await paid.call(1, c.result);
    assert.match(call.prompt, /Composition C/);
    call.finish();
    await paid.only(1, c.result);
    const now = await read(p.id);
    assert.deepEqual([now.title, now.variants.length, now.status], ["TYPED MEANWHILE", 3, "ready"]);
  });

  it("thumbnail_customise: never replaces a newer image than the one that was approved", async () => {
    const { p, paid } = await withTwo();
    const c = change("thumbnail_customise", p, () => db.query("UPDATE thumb_variants SET image_url='/newer.png' WHERE id=$1", [p.variants[0].id]));
    (await paid.call(1, c.result)).finish();
    const res = await paid.only(1, c.result);
    const now = await read(p.id);
    assert.deepEqual([now.variants.length, now.variants[0].imageUrl], [3, "/newer.png"]);
    assert.match(noteOf(res), /had been given another image or removed meanwhile, so this one was added as variation 3/);
  });

  it("another site's thumbnail still can't be changed, and nothing is paid or asked for", async () => {
    const { p, paid } = await withTwo();
    await db.query("UPDATE thumb_projects SET property='sc-domain:another-client.example' WHERE id=$1", [p.id]);
    for (const tool of TOOLS) {
      const c = change(tool, p);
      assert.match(noteOf(await paid.only(0, c.result)), /No Thumb AI project .* for this property/);
      assert.deepEqual(c.prices, []);
    }
  });
});

suite("create_thumbnail by itself", () => {
  after(() => setToolServiceOverrides(null));

  it("stops at an image that may have been charged for, says exactly that, and its page asks before another one", async () => {
    const paid = imageProvider();
    const wanted = spec();
    const c = chat(wanted.title);
    (await paid.call(1, c.result)).refuse(500, "broken");
    const res = await paid.only(1, c.result);
    assertWithinBudget(res);
    assert.match(noteOf(res), /No thumbnail variation was saved: .*HTTP 500.*broken\. RanknestAI can't tell whether the provider charged for it.*you could be charged twice\./);
    assert.match(noteOf(res), /Do not make it again: they can do that on the thumbnail's page, which shows what is waiting and asks before any second charge/);
    const id = res.summary.link!.href.split("/").pop()!;
    const [{ token }] = await waiting(id);
    const refused = await paid.only(1, generate({ id, spec: wanted, count: 1 }));
    assert.deepEqual([refused.status, refused.json.error, refused.json.token], [409, "maybe_charged", token]);
  });

  it("an image it couldn't save is kept, and its page saves it for free, even after a restart", async () => {
    const paid = imageProvider();
    const c = chat(spec().title);
    const call = await paid.call(1, c.result);
    savesFail();
    call.finish();
    const res = await paid.only(1, c.result);
    putBack();
    restart();
    assert.match(noteOf(res), /It's been kept, so you can save it again for free/);
    const id = res.summary.link!.href.split("/").pop()!;
    const saved = await paid.only(1, kept(id, (await waiting(id))[0].token, "save"));
    assert.equal(saved.json.project?.variants.length, 1);
  });
});
