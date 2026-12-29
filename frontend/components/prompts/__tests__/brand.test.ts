// Prompt Research is written in the selected property's Brand Voice. It sends the property selected when
// it starts, switching property never starts one, and the saved run it opens afterwards is its own.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { address } from "@/components/aivis/__tests__/pageRunner";
import { calls, spends } from "@/components/airesponses/__tests__/server";
import { onlyRead, open, placeholder } from "@/components/airesponses/__tests__/pages";
import { pickProperty } from "@/components/airesponses/__tests__/stubs/property";

const BASE = "/geo/prompt-research";
const sent = () => calls.filter(spends).map((c) => c.body.property);

/** Answers some requests in another way. */
async function answering<T>(answer: (path: string) => unknown, go: () => Promise<T>): Promise<T> {
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const made = answer(new URL(String(input), "http://localhost:7171").pathname);
    const real = await before(input, init);
    return made === undefined ? real : Response.json(made);
  }) as typeof fetch;
  try {
    return await go();
  } finally {
    globalThis.fetch = before;
  }
}

describe("Prompt Research's property", () => {
  it("is the one selected when it starts, and switching starts nothing", async () => {
    const page = await open(BASE);
    await page.type(placeholder(page, "e.g. generative"), "tents");
    for (const host of ["example.com", "second.example"]) {
      const before = sent().length;
      pickProperty(host);
      await page.settle();
      assert.equal(sent().length, before, "switching starts nothing");
      await page.press(page.button("Research"));
      assert.equal(sent().at(-1), `sc-domain:${host}`);
    }
    pickProperty("example.com");
    await page.settle();
    assert.equal(sent().length, 2);
  });

  it("starts nothing when it changes while a saved research is open", async () => {
    const page = await open(`${BASE}?saved=research-1`);
    const shown = page.text();
    for (const host of ["second.example", "example.com"]) {
      pickProperty(host);
      await page.settle();
    }
    onlyRead("switching property");
    assert.equal(page.text(), shown, "and it's still open");
  });

  it("opens its own saved run, not another property's newer run of the same search", async () => {
    const run = (id: string, brandSite: string) => ({ id, tool: "promptresearch", query: "tents::united states::en", createdAt: "2026-12-01T09:00:00.000Z", meta: { brandSite } });
    await answering(
      (path) => (path === "/api/history" ? { items: [run("theirs", "sc-domain:other.example"), run("ours", "sc-domain:example.com")] } : undefined),
      async () => {
        const page = await open(BASE);
        await page.type(placeholder(page, "e.g. generative"), "tents");
        await page.press(page.button("Research"));
        assert.equal(address().search, "?saved=ours");
      },
    );
  });

  it("is why, in the server's words, when it's refused", async () => {
    const message = "This Google account doesn't have that site. Nothing was read or changed.";
    await answering(
      (path) => (path === "/api/geo/prompt-research" ? { error: "unknown_property", message } : undefined),
      async () => {
        const page = await open(BASE);
        await page.type(placeholder(page, "e.g. generative"), "tents");
        await page.press(page.button("Research"));
        assert.ok(page.text().includes(message), page.text().slice(0, 400));
        assert.equal(placeholder(page, "e.g. generative").props.value, "tents");
      },
    );
  });
});
