// Every image is made and paid for as it was approved: for the site on its card, and onto its own
// document, whatever is chosen or opened while it waits. Each POST to /api/flow/image is one paid image.
//
// "refuses" fails on the code before the fix (proof.test.ts). "keeps" was already so.
import assert from "node:assert/strict";
import { createElement } from "react";
import { beforeEach, describe, it } from "node:test";
import { El, fire, mountTree, type Tree } from "@/components/serp/__tests__/tree";

/* The browser, before the page is imported. */
const store = new Map<string, string>();
Object.assign(globalThis, {
  HTMLElement: El,
  Element: El,
  document: { nodeType: 9, activeElement: null, body: { nodeType: 1, appendChild() {} }, addEventListener() {}, removeEventListener() {}, createElement: () => ({}) },
  window: Object.assign(new EventTarget(), {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
    location: { href: "http://localhost:7171/flow/1", origin: "http://localhost:7171" },
    addEventListener() {},
    removeEventListener() {},
  }),
});

const { default: Link } = await import("next/link");
const { usePostImages } = await import("../../PostImage");
const { NO_BRAND } = await import("@/lib/flow/socialImages");
type ImageBrandOption = import("@/lib/flow/socialImages").ImageBrandOption;
type ImageModelCaps = import("@/lib/flow/socialImages").ImageModelCaps;
type FlowNode = import("../../types").FlowNode;

const A = "sc-domain:a.example";
const B = "sc-domain:b.example";
const brandOf = (site: string): ImageBrandOption => ({ id: `brand:${site}`, label: `Brand of ${site}`, colors: ["#14532d"], font: null, tone: [], hasLogo: false });
const MODEL: ImageModelCaps = { id: "gpt-image-2", name: "GPT Image 2", provider: "openai", wide: true, maxReferences: 0, pricePerImage: 0.05, priceUnit: "image", qualities: [] };
const post = (id: string): FlowNode =>
  ({ id, type: "node", position: { x: 0, y: 0 }, data: { kind: "social", title: `Post ${id}`, markdown: `Words for ${id}`, platform: "instagram", formatName: "Instagram post" } }) as unknown as FlowNode;

interface Sent {
  property: string | null;
  brand: string;
  flowId: string | null;
  nodeId: string;
  answer(status?: number, body?: object): void;
}

describe("a post image's site and document", () => {
  let paid: Sent[] = [];
  /** Loads of a card's models and brands that a test answers itself. */
  let held: { property: string | null; answer(): void }[] | null = null;
  let page: Tree;
  let images: ReturnType<typeof usePostImages>;
  const flowIdRef = { current: "flow-1" as string | null };
  const nodesRef = { current: [] as FlowNode[] };
  /** Each change to a post: the document that was open, the post, and what changed. */
  let patches: { open: string | null; id: string; data: Record<string, unknown> }[] = [];
  const patchNode = (id: string, data: object) => {
    patches.push({ open: flowIdRef.current, id, data: data as Record<string, unknown> });
    nodesRef.current = nodesRef.current.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...data } } : n));
  };

  function Canvas({ property }: { property: string | null }) {
    images = usePostImages({ property, flowIdRef, nodesRef, patchNode });
    return createElement("div", null, images.dialog, images.progress);
  }
  const choose = (property: string | null) => page.rerender(createElement(Canvas, { property }));

  const options = (property: string | null) => ({
    models: [MODEL],
    defaultModel: MODEL.id,
    openaiConfigured: true,
    openrouterConfigured: false,
    brands: [...(property ? [brandOf(property)] : []), NO_BRAND],
    defaultBrand: property ? `brand:${property}` : "none",
  });

  beforeEach(async () => {
    store.clear();
    paid = [];
    held = null;
    patches = [];
    flowIdRef.current = "flow-1";
    nodesRef.current = ["one", "two", "three"].map(post);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:7171");
      assert.equal(url.pathname, "/api/flow/image");
      if (init?.method !== "POST") {
        const property = url.searchParams.get("property");
        if (!held) return Response.json(options(property));
        return new Promise<Response>((resolve) => held!.push({ property, answer: () => resolve(Response.json(options(property))) }));
      }
      return new Promise<Response>((resolve) =>
        paid.push({ ...(JSON.parse(String(init.body)) as Omit<Sent, "answer">), answer: (status = 200, body = { image: { url: `/made-for-${paid.length}` } }) => resolve(Response.json(body, { status })) }),
      );
    }) as typeof fetch;
    page = mountTree(createElement(Canvas, { property: A }), new Map([[Link, "a"]]));
    await page.settle();
  });

  const button = (name: RegExp) => page.root.all.find((el) => el.tag === "button" && name.test(el.name));
  const createButton = () => button(/^Create (image|\d+ images)/);
  async function press(name: RegExp) {
    const el = button(name);
    assert.ok(el, `there's a button called ${name}: ${page.root.text}`);
    assert.ok(!el.props.disabled, `${name} can be pressed`);
    fire(el, "onClick");
    await page.settle();
  }
  /** Opens the card for these posts and approves it. */
  async function approve(...ids: string[]) {
    images.openFor(ids);
    await page.settle();
    await press(/^Create (image|\d+ images)/);
  }
  async function answer(at: number, status?: number, body?: object) {
    assert.equal(paid.length, at + 1, "one at a time");
    paid[at].answer(status, body);
    await page.settle();
  }
  const made = () => paid.map((p) => [p.nodeId, p.property, p.brand, p.flowId]);
  const forA = (id: string) => [id, A, `brand:${A}`, "flow-1"];

  it("keeps | each image is made for its site, and shown on its post", async () => {
    await approve("one", "two");
    await answer(0);
    await answer(1);
    assert.deepEqual(made(), [forA("one"), forA("two")]);
    for (const id of ["one", "two"]) assert.ok(nodesRef.current.find((n) => n.id === id)!.data.image, id);
  });

  it("refuses | switching site while images wait: each is still made for the site it was approved for", async () => {
    await approve("one", "two", "three");
    choose(B);
    await answer(0);
    choose(null);
    await answer(1);
    choose(B);
    await answer(2);
    assert.deepEqual(made(), ["one", "two", "three"].map(forA));
    assert.equal(paid.length, 3, "paid for");
  });

  it("refuses | approved with no site: still none when one is chosen while it waits", async () => {
    choose(null);
    await page.settle();
    await approve("one", "two");
    choose(B);
    await answer(0);
    await answer(1);
    assert.deepEqual(made(), [["one", null, "none", "flow-1"], ["two", null, "none", "flow-1"]]);
  });

  it("refuses | moving the document to another site while images wait changes none of them", async () => {
    await approve("one", "two");
    // Moving it selects the other site. The document and its posts stay open.
    choose(B);
    nodesRef.current = nodesRef.current.map((n) => ({ ...n }));
    await answer(0);
    await answer(1);
    assert.deepEqual(made(), [forA("one"), forA("two")]);
    assert.ok(nodesRef.current.find((n) => n.id === "two")!.data.image, "and it's on its post");
  });

  it("refuses | another document opened while images wait: each goes to its own, and never onto a post with the same id", async () => {
    await approve("one", "two");
    flowIdRef.current = "flow-2";
    nodesRef.current = ["one", "two"].map(post);
    choose(B);
    await answer(0);
    await answer(1);
    assert.deepEqual(made(), [forA("one"), forA("two")], "the server puts each on its own document");
    assert.deepEqual(patches.filter((p) => p.open === "flow-2"), [], "nothing changes in the open one");
    assert.ok(nodesRef.current.every((n) => !n.data.image && !n.data.imageJob));
  });

  it("refuses | Try again while others wait asks again, for the site selected now, and changes none of the others", async () => {
    await approve("one", "two", "three");
    await answer(0, 502, { message: "the image model failed" });
    assert.equal((nodesRef.current.find((n) => n.id === "one")!.data.imageJob as { status: string }).status, "error");
    choose(B);
    await page.settle();
    // Try again on the post opens its card, with a new price to approve.
    images.openFor(["one"]);
    await page.settle();
    assert.equal(paid.length, 2, "nothing more is paid for until it's approved");
    await press(/^Create image/);
    assert.equal(paid.length, 2, "it waits its turn");
    await answer(1);
    await answer(2);
    await answer(3);
    assert.deepEqual(made(), [forA("one"), forA("two"), forA("three"), ["one", B, `brand:${B}`, "flow-1"]]);
    assert.equal(paid.length, 4, "one for each approval");
  });

  it("keeps | the card never offers one site's brands for another, even if its answer comes late", async () => {
    held = [];
    images.openFor(["one"]);
    await page.settle();
    choose(B);
    await page.settle();
    assert.deepEqual(held.map((h) => h.property), [A, B]);
    held[1].answer();
    await page.settle();
    held[0].answer();
    await page.settle();
    assert.doesNotMatch(page.root.text, /Brand of sc-domain:a\.example/);
    await press(/^Create image/);
    assert.deepEqual(made(), [["one", B, `brand:${B}`, "flow-1"]]);
  });

  it("keeps | nothing can be approved until the chosen site's own brands load", async () => {
    images.openFor(["one"]);
    await page.settle();
    assert.ok(!createButton()!.props.disabled);
    held = [];
    choose(B);
    assert.equal(createButton()!.props.disabled, true);
    assert.doesNotMatch(page.root.text, /Brand of sc-domain:a\.example/);
    await page.settle();
    assert.equal(createButton()!.props.disabled, true);
    assert.equal(paid.length, 0);
  });

  it("keeps | Stop makes nothing more, whichever site is selected", async () => {
    await approve("one", "two", "three");
    choose(B);
    await press(/^Stop$/);
    await answer(0);
    assert.deepEqual(made(), [forA("one")]);
    assert.ok(["two", "three"].every((id) => !nodesRef.current.find((n) => n.id === id)!.data.imageJob));
  });
});
