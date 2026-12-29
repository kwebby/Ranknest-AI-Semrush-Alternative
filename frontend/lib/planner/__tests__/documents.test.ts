// A document's title and its canvas's name (PATCH /api/planner/doc, the real route on a real PGlite).
// The canvas follows its document's title until the user gives it a name of its own. Saving the
// document must never take that name away, least of all for "Untitled document".
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-planner-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];
/** Nothing here may be asked for. A test of its own checks this, because an error in a hook doesn't fail a run. */
const strays: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  strays.push(String(input instanceof Request ? input.url : input));
  throw new Error(`the test asked for ${strays.at(-1)}`);
}) as typeof fetch;

const { pg } = await import("@/lib/db/pg");
const db = (await pg())!;
assert.ok(db, "PGlite should start in the scratch folder");
const { NextRequest } = await import("next/server");
const { PATCH } = await import("@/app/api/planner/doc/route");
const { createFlowWithNodes, getFlow } = await import("@/lib/flow/store");
const { newDocumentNode, docTitle } = await import("@/lib/planner/store");
const { embedBacklog, whenIngestIdle } = await import("@/lib/brain/ingest");
type Nodes = Parameters<typeof createFlowWithNodes>[2];

process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));

const doc = (id: string, title: string) => ({ ...newDocumentNode(title), id });
const note = { id: "n_note", type: "note", position: { x: 0, y: 0 }, data: { kind: "note", text: "words" } };

async function canvas(name: string, nodes: object[]): Promise<{ id: string; patch: (nodeId: string, patch: object, ifVer?: number) => Promise<number>; name: () => Promise<string>; title: (nodeId: string) => Promise<unknown>; rename: (name: string) => Promise<unknown> }> {
  const flow = (await createFlowWithNodes("sc-domain:example.com", name, nodes as Nodes))!;
  const now = async () => (await getFlow(flow.id))!;
  return {
    id: flow.id,
    patch: async (nodeId, patch, ifVer) => {
      const body = JSON.stringify({ flowId: flow.id, nodeId, patch, ...(ifVer === undefined ? {} : { ifVer }) });
      const req = new NextRequest("http://localhost:7171/api/planner/doc", { method: "PATCH", body, headers: { host: "localhost:7171", "content-type": "application/json", "sec-fetch-site": "same-origin" } });
      return (await PATCH(req)).status;
    },
    name: async () => (await now()).name,
    title: async (nodeId) => ((await now()).nodes.find((n) => (n as { id: string }).id === nodeId) as { data: { title: unknown } }).data.title,
    /** What AI Flow's page does when the user renames the canvas. */
    rename: (to) => db.query("UPDATE flows SET name = $2 WHERE id = $1", [flow.id, to]),
  };
}

describe("a canvas with a name of its own", () => {
  it("keeps it when its document is saved, whatever the title is", async () => {
    for (const title of ["Untitled document", "A new title", "Launch post"]) {
      const c = await canvas("Q4 campaign", [doc("n_a", "Launch post")]);
      assert.equal(await c.patch("n_a", { title, markdown: "# words" }), 200);
      assert.equal(await c.name(), "Q4 campaign", title);
      assert.equal(await c.title("n_a"), title, "the title is still saved");
    }
  });

  it("never becomes “Untitled document” when someone keeps their own version, which sends the same title again", async () => {
    const c = await canvas("Q4 campaign", [doc("n_a", "Untitled document"), note]);
    assert.equal(await c.patch("n_a", { markdown: "# mine", title: "Untitled document" }, 0), 200);
    assert.equal(await c.name(), "Q4 campaign");
  });

  it("keeps a name the user gave it later, even after the title is emptied", async () => {
    const c = await canvas("First", [doc("n_a", "First")]);
    await c.patch("n_a", { title: "" });
    await c.rename("My own name");
    await c.patch("n_a", { title: "Second" });
    assert.equal(await c.name(), "My own name");
    // Its name being an old title doesn't make it follow again.
    await c.rename("First");
    await c.patch("n_a", { title: "" });
    await c.patch("n_a", { title: "Third" });
    assert.equal(await c.name(), "First");
  });

  it("isn't named after a document that isn't its first one", async () => {
    for (const name of ["Untitled document", "Main"]) {
      const c = await canvas(name, [note, doc("n_a", name), doc("n_b", name)]);
      await c.patch("n_b", { title: "One of its parts" });
      assert.equal(await c.name(), name);
      await c.patch("n_a", { title: "The main one" });
      assert.equal(await c.name(), "The main one");
    }
  });
});

describe("a canvas that follows its document's title", () => {
  it("changes with it as it's typed, emptied and typed again", async () => {
    const title = docTitle({});
    const c = await canvas(title, [doc("n_a", title)]);
    for (const [typed, name] of [["S", "S"], ["Summer guide", "Summer guide"], ["  Summer   guide ", "Summer guide"], ["", "Summer guide"], ["   ", "Summer guide"], ["W", "W"], ["Winter guide", "Winter guide"]]) {
      assert.equal(await c.patch("n_a", { title: typed }), 200);
      assert.equal(await c.name(), name, JSON.stringify(typed));
    }
  });

  it("is still named when it has a default name, such as after its document got a title in AI Flow", async () => {
    for (const name of ["Untitled document", "Untitled flow"]) {
      const c = await canvas(name, [doc("n_a", "Titled in AI Flow")]);
      await c.patch("n_a", { title: "Titled in AI Flow, then here" });
      assert.equal(await c.name(), "Titled in AI Flow, then here");
    }
  });

  it("isn't renamed by a save with no title in it, or one that's refused", async () => {
    const c = await canvas("Guide", [doc("n_a", "Guide")]);
    assert.equal(await c.patch("n_a", { markdown: "# more" }), 200);
    assert.equal(await c.patch("n_a", { title: "Too late" }, 0), 409, "AI chat changed it first");
    assert.equal(await c.patch("n_zzz", { title: "Nothing here" }), 404);
    assert.equal(await c.name(), "Guide");
    assert.equal(await c.title("n_a"), "Guide");
  });

  it("follows a very long title too, with an emoji where its name is cut", async () => {
    const long = `${"a".repeat(199)}😀${"b".repeat(50)}`;
    const c = await canvas("Guide", [doc("n_a", "Guide")]);
    assert.equal(await c.patch("n_a", { title: long }), 200);
    assert.equal(await c.title("n_a"), long);
    assert.equal(await c.patch("n_a", { title: "Short again" }), 200);
    assert.equal(await c.name(), "Short again");
  });
});

describe("and after all that", () => {
  it("nothing was asked for", async () => {
    for (let quiet = 0; quiet < 3; quiet += embedBacklog() ? 0 : 1) {
      await whenIngestIdle();
      await new Promise((go) => setImmediate(go));
    }
    assert.deepEqual(strays, []);
  });
});

after(async () => {
  // The Brain hears about a saved document a little later.
  await new Promise((go) => setTimeout(go, 1500));
  await whenIngestIdle();
});
