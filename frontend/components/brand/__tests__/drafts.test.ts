// Unsaved Voice and Formats edits. They used to go when the user changed tabs, and when a save was
// refused: Voice closed its editor, and Formats said everything was saved. Formats also showed the
// defaults when the saved ones didn't load, so saving would have replaced the user's own.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import type { BrandBrain, BrandUpdate } from "@/lib/brand/types";
import { dropDraft, editDraft, fingerprint, saveDraft } from "../drafts";
import { FormatsTab } from "../FormatsTab";
import { VoiceTab } from "../VoiceTab";
import { BRAIN, FAILURES, MINE, button, elements, open, press, says, type } from "./page";

const OTHER = "https://shop.example.com/";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const p of [MINE, OTHER]) {
    dropDraft("voice", p);
    dropDraft("formats", p);
  }
});

const value = (page: unknown, label: string) => elements(page as never).find((e) => e.props["aria-label"] === label)?.props.value;
const hasField = (page: unknown, text: string) => elements(page as never).some((e) => (e.type === "input" || e.type === "textarea") && e.props.value === text);
const disabledFields = (page: unknown) => elements(page as never).find((e) => e.type === "fieldset")?.props.disabled;

describe("Voice edits", () => {
  const openVoice = (patch: (u: BrandUpdate) => Promise<string | null>, brain: BrandBrain = BRAIN, property = MINE) => mount(VoiceTab, { brain, property, patch });
  const startEditing = async (h: ReturnType<typeof openVoice>, text = "Warm and direct.") => {
    press(button(h.result, "Edit"));
    await h.settle();
    type(h.result, "Calm.", text);
    await h.settle();
  };

  it("stay when saving is refused, say why, and can be saved again", async () => {
    const sent: BrandUpdate[] = [];
    let answer: string | null = "example.com isn't connected any more, so nothing was saved.";
    const h = openVoice(async (u) => (sent.push(u), answer));
    await startEditing(h);
    press(button(h.result, "Save"));
    await h.settle();
    assert.ok(hasField(h.result, "Warm and direct."));
    assert.ok(says(h.result).includes(`${answer} Your changes are still here.`), says(h.result));
    answer = null;
    press(button(h.result, "Save"));
    await h.settle();
    assert.deepEqual(sent.map((u) => u.voice?.summary), ["Warm and direct.", "Warm and direct."]);
    assert.ok(button(h.result, "Edit"), "the editor closes once they're saved");
    h.unmount();
  });

  it("stay when saving throws", async () => {
    const h = openVoice(async () => Promise.reject(new Error("x")));
    await startEditing(h);
    press(button(h.result, "Save"));
    await h.settle();
    assert.ok(hasField(h.result, "Warm and direct."));
    assert.ok(says(h.result).includes("That didn't work. Try again."));
    h.unmount();
  });

  it("are there after changing tabs, only for their own property, until they're cancelled", async () => {
    const first = openVoice(async () => null);
    await startEditing(first);
    first.unmount();
    const other = openVoice(async () => null, { ...BRAIN, property: OTHER }, OTHER);
    assert.ok(!hasField(other.result, "Warm and direct."));
    assert.ok(button(other.result, "Edit"));
    other.unmount();
    const back = openVoice(async () => null);
    assert.ok(hasField(back.result, "Warm and direct."));
    assert.ok(says(back.result).includes("Unsaved changes"));
    press(button(back.result, "Cancel"));
    await back.settle();
    assert.ok(says(back.result).includes("Calm."));
    back.unmount();
  });

  it("can't change while they're being saved, and close even if the tab was left meanwhile", async () => {
    let finish: (error: string | null) => void = () => {};
    const h = openVoice(() => new Promise((resolve) => (finish = resolve)));
    await startEditing(h);
    press(button(h.result, "Save"));
    await h.settle();
    assert.equal(disabledFields(h.result), true);
    h.unmount();
    const back = openVoice(async () => assert.fail("a second save"));
    assert.equal(disabledFields(back.result), true);
    assert.equal(button(back.result, "Save")?.props.disabled, true);
    finish(null);
    await back.settle();
    assert.ok(button(back.result, "Edit"));
    back.unmount();
  });

  it("warn when what's saved has changed since they began, but not when only its key order has", async () => {
    const h = openVoice(async () => null);
    await startEditing(h);
    const voice = BRAIN.voice!;
    h.rerender({ brain: { ...BRAIN, voice: Object.fromEntries(Object.entries(voice).reverse()) as unknown as typeof voice }, property: MINE, patch: async () => null });
    assert.ok(!says(h.result).includes("The saved voice changed"), says(h.result));
    h.rerender({ brain: { ...BRAIN, voice: { ...voice, summary: "Rebuilt." } }, property: MINE, patch: async () => null });
    assert.ok(says(h.result).includes("The saved voice changed after you started editing. Saving replaces it with yours."));
    assert.ok(hasField(h.result, "Warm and direct."));
    h.unmount();
  });
});

describe("Formats edits", () => {
  const OWN = [{ id: "mine", name: "My own format", type: "blog", isSocial: false, sections: [] }];
  type Sent = { method: string; property: string; names?: string[] };
  /** /api/brand/formats, with each site's saved formats. `refuse` answers instead. */
  function server(refuse: { GET?: () => Response; POST?: () => Response | Promise<Response> } = {}) {
    const sent: Sent[] = [];
    const saved = new Map<string, { name: string }[]>([[MINE, OWN], [OTHER, [{ ...OWN[0], name: "The shop's format" }]]]);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET") as "GET" | "POST";
      if (method === "GET") {
        const property = new URL(String(input), "http://app.test").searchParams.get("property")!;
        sent.push({ method, property });
        return refuse.GET?.() ?? Response.json({ property, formats: saved.get(property) });
      }
      const body = JSON.parse(String(init?.body)) as { property: string; formats: { name: string }[] };
      sent.push({ method, property: body.property, names: body.formats.map((f) => f.name) });
      const no = await refuse.POST?.();
      if (no) return no;
      saved.set(body.property, body.formats);
      return Response.json({ formats: body.formats });
    }) as typeof fetch;
    return { sent, refuse };
  }
  const openFormats = async (property = MINE) => {
    const h = mount(FormatsTab, { property });
    await h.settle();
    return h;
  };

  it("are there after changing tabs, only for their own property, and save to it", async () => {
    const { sent } = server();
    const first = await openFormats();
    type(first.result, "My own format", "Renamed");
    await first.settle();
    first.unmount();

    const other = await openFormats(OTHER);
    assert.equal(value(other.result, "Format name"), "The shop's format");
    assert.equal(button(other.result, "Save")?.props.disabled, true);
    other.unmount();

    const back = await openFormats();
    assert.equal(value(back.result, "Format name"), "Renamed");
    assert.ok(says(back.result).includes("Unsaved changes"));
    press(button(back.result, "Save"));
    await back.settle();
    assert.deepEqual(sent.filter((s) => s.method === "POST"), [{ method: "POST", property: MINE, names: ["Renamed"] }]);
    assert.ok(!says(back.result).includes("Unsaved changes"));
    assert.equal(value(back.result, "Format name"), "Renamed");
    back.unmount();
  });

  for (const [what, failure] of Object.entries(FAILURES)) {
    it(`stay unsaved, and say why, when a save meets ${what}`, async () => {
      const { refuse } = server();
      const h = await openFormats();
      type(h.result, "My own format", "Renamed");
      await h.settle();
      // Loading fails from now on too: that mustn't hide the edits.
      Object.assign(refuse, { GET: failure.answer, POST: failure.answer });
      press(button(h.result, "Save"));
      await h.settle();
      assert.equal(value(h.result, "Format name"), "Renamed");
      const text = says(h.result);
      assert.ok(text.includes("Unsaved changes") && text.includes(`${failure.says("saved")} Your changes are still here.`), text);
      assert.equal(button(h.result, "Save")?.props.disabled, false);
      h.unmount();
    });

    it(`never become the defaults when loading meets ${what}`, async () => {
      const { sent, refuse } = server({ GET: failure.answer });
      editDraft("formats", MINE, [{ ...OWN[0], name: "Renamed" }], OWN);
      const h = await openFormats();
      assert.equal(elements(h.result).some((e) => e.type === "input"), false, "nothing to edit");
      assert.equal(button(h.result, "Save"), undefined);
      assert.ok(says(h.result).includes("Your unsaved changes are kept."), says(h.result));
      delete refuse.GET;
      (h.result.props as { onRetry: () => void }).onRetry();
      await h.settle();
      assert.equal(value(h.result, "Format name"), "Renamed");
      assert.deepEqual(sent.filter((s) => s.method === "POST"), []);
      h.unmount();
    });
  }

  it("are discarded only after asking", async () => {
    server();
    const h = await openFormats();
    assert.equal(button(h.result, "Discard changes"), undefined);
    type(h.result, "My own format", "Renamed");
    await h.settle();
    const ask = async () => {
      press(button(h.result, "Discard changes"));
      await h.settle();
      return elements(h.result).find((e) => e.type === ConfirmDialog);
    };
    press(await ask(), "onCancel");
    await h.settle();
    assert.equal(value(h.result, "Format name"), "Renamed");
    press(await ask(), "onConfirm");
    await h.settle();
    assert.equal(value(h.result, "Format name"), "My own format");
    assert.ok(!says(h.result).includes("Unsaved changes"));
    h.unmount();
  });

  it("show what was saved when the tab was left during a save", async () => {
    let finish: () => void = () => {};
    const { sent } = server({ POST: () => new Promise((resolve) => (finish = () => resolve(undefined as unknown as Response))) });
    const h = await openFormats();
    type(h.result, "My own format", "Renamed");
    await h.settle();
    press(button(h.result, "Save"));
    await h.settle();
    assert.equal(disabledFields(h.result), true);
    h.unmount();
    const loads = sent.length;
    const back = await openFormats();
    assert.equal(sent.length, loads, "it waits for the save before it loads");
    finish();
    await back.settle();
    assert.equal(value(back.result, "Format name"), "Renamed");
    assert.ok(!says(back.result).includes("changed after you started"));
    type(back.result, "Renamed", "Again");
    await back.settle();
    assert.ok(!says(back.result).includes("changed after you started"), says(back.result));
    back.unmount();
  });

  it("warn when the saved formats have changed since they began", async () => {
    server();
    editDraft("formats", MINE, [{ ...OWN[0], name: "Renamed" }], [{ ...OWN[0], name: "An older name" }]);
    const h = await openFormats();
    assert.ok(says(h.result).includes("The saved formats changed after you started editing. Saving replaces them with yours."));
    h.unmount();
  });
});

describe("Clear", () => {
  it("drops this property's drafts, and no other's, but only once it's cleared", async () => {
    let refuse = true;
    globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
      if (init?.method === "DELETE" && refuse) return Response.json({ error: "unknown_property" }, { status: 404 });
      return Response.json({ property: MINE, brain: BRAIN });
    }) as typeof fetch;
    const voice = { ...BRAIN.voice!, summary: "Warm and direct." };
    editDraft("voice", MINE, voice, BRAIN.voice);
    editDraft("voice", OTHER, voice, BRAIN.voice);
    const kept = (property: string) => {
      const tab = mount(VoiceTab, { brain: BRAIN, property, patch: async () => null });
      const found = hasField(tab.result, "Warm and direct.");
      tab.unmount();
      return found;
    };
    const h = open();
    await h.settle();
    press(button(h.result, "Clear"));
    await h.settle();
    const confirm = async () => {
      press(elements(h.result).find((e) => e.type === ConfirmDialog), "onConfirm");
      await h.settle();
    };
    await confirm();
    assert.deepEqual([kept(MINE), kept(OTHER)], [true, true]);
    refuse = false;
    await confirm();
    assert.deepEqual([kept(MINE), kept(OTHER)], [false, true]);
    h.unmount();
  });

  it("isn't undone by a save that fails after it", async () => {
    editDraft("formats", MINE, ["a"], []);
    let finish: (error: string) => void = () => {};
    const saving = saveDraft("formats", MINE, () => new Promise<string>((resolve) => (finish = resolve)));
    dropDraft("formats", MINE);
    finish("That didn't work.");
    await saving;
    let sent = false;
    await saveDraft("formats", MINE, async () => ((sent = true), null));
    assert.equal(sent, false, "there's no draft left to send");
  });
});

describe("fingerprint", () => {
  it("ignores key order, and nothing else", () => {
    assert.equal(fingerprint({ a: 1, b: [{ c: 1, d: 2 }] }), fingerprint({ b: [{ d: 2, c: 1 }], a: 1 }));
    assert.notEqual(fingerprint({ a: [1, 2] }), fingerprint({ a: [2, 1] }));
    assert.notEqual(fingerprint({ a: "1" }), fingerprint({ a: 1 }));
    assert.notEqual(fingerprint(null), fingerprint(undefined));
  });
});
