// What Brand Voice says when a route refuses or fails. It has to be the real reason: a server error
// isn't a disconnected site, and neither one is a brand voice that hasn't been built.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { WordsTab } from "../WordsTab";
import { BRAIN, FAILURES, MINE, button, buttons, elements, open, press, says } from "./page";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Reply = () => Response;
/** Answers as the routes do, except where `replies` has "METHOD /path". Records what was sent. */
function stub(replies: Record<string, Reply>): string[] {
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const at = `${init?.method ?? "GET"} ${new URL(String(input), "http://app.test").pathname}`;
    sent.push(at);
    if (replies[at]) return replies[at]();
    return Response.json({ property: MINE, brain: BRAIN });
  }) as typeof fetch;
  return sent;
}

const LOAD_SAYS: Record<keyof typeof FAILURES, RegExp> = {
  "a site that isn't connected any more": /example\.com isn't connected any more Anything saved for its brand voice is still here\. Connect the site again under Properties to see it or change it\. Open Properties/,
  "sites that can't be checked": /This brand voice didn't load RanknestAI couldn't check which sites your Google account has\. Try again, or reconnect Google under Properties\. Try again Open Properties/,
  "a server error": /This brand voice didn't load Nothing was changed\. Try again\. Try again/,
  "a 404 about something else": /This brand voice didn't load Nothing was changed\. Try again\. Try again/,
  "no connection": /This brand voice didn't load Nothing was changed\. Try again\. Try again/,
};

for (const [what, failure] of Object.entries(FAILURES)) {
  describe(`Brand Voice, with ${what}`, () => {
    it("says why it didn't load, and offers nothing that could change it", async () => {
      stub({ "GET /api/brand": failure.answer });
      const h = open();
      await h.settle();
      const text = says(h.result);
      assert.match(text, LOAD_SAYS[what as keyof typeof FAILURES]);
      assert.ok(!text.includes("No brand voice for this property yet") && !text.includes("Not built"), text);
      if (failure !== FAILURES["a site that isn't connected any more"]) assert.ok(!text.includes("isn't connected"), text);
      for (const name of ["Build brand voice", "Re-extract", "Clear", "Download .zip"]) assert.equal(button(h.result, name), undefined, name);
      h.unmount();
    });

    it("says why a build didn't start, and can try again", async () => {
      const sent = stub({ "POST /api/brand/build": failure.answer });
      const h = open();
      await h.settle();
      for (let i = 1; i <= 2; i++) {
        press(button(h.result, "Re-extract"));
        await h.settle();
        assert.ok(says(h.result).includes(failure.says("built")), says(h.result));
        assert.equal(sent.filter((s) => s === "POST /api/brand/build").length, i);
      }
      h.unmount();
    });

    it("says why a switch didn't change, and leaves it as it was", async () => {
      stub({ "POST /api/brand/update": failure.answer });
      const h = open();
      await h.settle();
      const toggle = () => elements(h.result).find((e) => e.props.label === "Write in brand voice")!;
      (toggle().props.onChange as (on: boolean) => void)(false);
      await h.settle();
      assert.equal(toggle().props.on, true);
      assert.ok(says(h.result).includes(failure.says("saved")), says(h.result));
      h.unmount();
    });

    it("says why a download didn't work, and stays on the page", async () => {
      stub({ "GET /api/brand/download": failure.answer });
      const h = open();
      await h.settle();
      assert.ok(!elements(h.result).some((e) => String(e.props.href ?? "").includes("/api/")), "no link that could replace the app with an error");
      press(button(h.result, "Download .zip"));
      await h.settle();
      assert.ok(says(h.result).includes(failure.says("downloaded")), says(h.result));
      assert.ok(button(h.result, "Download .zip"), "and the brand voice is still there");
      h.unmount();
    });

    it("says why a scan didn't work, and drops an older result", async () => {
      const replies: Record<string, Reply> = { "POST /api/brand/lint": () => Response.json({ matches: [], total: 0, wordCount: 3, density: 0 }) };
      stub(replies);
      const h = mount(WordsTab, { brain: BRAIN, property: MINE, patch: async () => null });
      const copy = elements(h.result).find((e) => e.props["aria-label"] === "Copy to test")!;
      (copy.props.onChange as (e: unknown) => void)({ target: { value: "Some new copy" } });
      await h.settle();
      press(button(h.result, "Scan"));
      await h.settle();
      assert.ok(says(h.result).includes("0 flagged"));
      replies["POST /api/brand/lint"] = failure.answer;
      press(button(h.result, "Scan"));
      await h.settle();
      assert.ok(says(h.result).includes(failure.says("checked")), says(h.result));
      assert.ok(!says(h.result).includes("flagged"), "never 0 flagged for copy that wasn't checked");
      h.unmount();
    });
  });
}

describe("Brand Voice", () => {
  it("loads when it's tried again", async () => {
    const replies: Record<string, Reply> = { "GET /api/brand": FAILURES["no connection"].answer };
    stub(replies);
    const h = open();
    await h.settle();
    delete replies["GET /api/brand"];
    (elements(h.result).find((e) => e.props.onRetry)!.props.onRetry as () => void)();
    await h.settle();
    assert.ok(buttons(h.result).includes("Clear"), buttons(h.result).join(", "));
    h.unmount();
  });

  it("starts one build however often it's pressed", async () => {
    const sent = stub({ "POST /api/brand/build": () => Response.json({ jobId: "job-1", property: MINE }) });
    const h = open();
    await h.settle();
    const build = button(h.result, "Re-extract");
    press(build);
    press(build);
    await h.settle();
    assert.equal(sent.filter((s) => s === "POST /api/brand/build").length, 1);
    assert.equal(button(h.result, "Building…")?.props.disabled, true, "before the first progress check too");
    h.unmount();
  });

  it("doesn't call a change saved when the brand voice has been cleared", async () => {
    stub({ "POST /api/brand/update": () => Response.json({ brain: null }) });
    const h = open();
    await h.settle();
    (elements(h.result).find((e) => e.props.label === "Block robotic words")!.props.onChange as (on: boolean) => void)(false);
    await h.settle();
    assert.ok(says(h.result).includes("That didn't work. Try again."), says(h.result));
    h.unmount();
  });

  it("downloads the .zip under the server's name for it", async () => {
    stub({ "GET /api/brand/download": () => new Response("zip", { headers: { "Content-Disposition": 'attachment; filename="example-outdoors-brand-voice.zip"' } }) });
    const link = { href: "", download: "", clicked: 0, click: () => void link.clicked++, remove() {} };
    const page = globalThis as { document?: unknown };
    const before = { document: page.document, make: URL.createObjectURL };
    const h = open();
    await h.settle();
    page.document = { createElement: () => link, body: { appendChild() {} } };
    URL.createObjectURL = () => "blob:brand";
    try {
      press(button(h.result, "Download .zip"));
      await h.settle();
    } finally {
      page.document = before.document;
      URL.createObjectURL = before.make;
    }
    assert.deepEqual({ href: link.href, download: link.download, clicked: link.clicked }, { href: "blob:brand", download: "example-outdoors-brand-voice.zip", clicked: 1 });
    h.unmount();
  });

  it("keeps the words that were typed when adding them is refused", async () => {
    let answer: string | null = "example.com isn't connected any more, so nothing was saved.";
    const h = mount(WordsTab, { brain: BRAIN, property: MINE, patch: async () => answer });
    const box = () => elements(h.result).find((e) => e.props["aria-label"] === "Add words")!;
    (box().props.onChange as (e: unknown) => void)({ target: { value: "circle back" } });
    await h.settle();
    press(button(h.result, "Add"));
    await h.settle();
    assert.equal(box().props.value, "circle back");
    assert.ok(says(h.result).includes(answer));
    answer = null;
    press(button(h.result, "Add"));
    await h.settle();
    assert.equal(box().props.value, "");
    assert.ok(!says(h.result).includes("isn't connected"));
    h.unmount();
  });
});
