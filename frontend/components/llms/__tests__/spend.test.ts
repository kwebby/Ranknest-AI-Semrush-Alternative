// What the llms.txt generator may start. A build reads a whole website and can use the user's AI
// model, so Generate and Sync run only when they're pressed, one at a time. Opening the list or a file,
// and changing the view, the file, the options or the page that's marked, only reads what's saved.
// "Refresh daily" changes only when its own switch is pressed.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { all, button, contexts, page, paid, part, press, restore, text, type El } from "@/components/carousels/__tests__/harness";
import { Switch } from "@/components/audit/Switch";
import { demoResult } from "../llms-txt";
import type { LlmsResult } from "../types";

const { LlmsLibrary } = await import("../LlmsLibrary");
const { FileDetails, LlmsSavedCards, LlmsSections, useLlmsFiles } = await import("../LlmsSavedCards");
const { LlmsView } = await import("../LlmsView");
const { LlmsEditor } = await import("../LlmsEditor");
const { LlmsModelPicker } = await import("../LlmsModelPicker");
const { LlmsPreview } = await import("../LlmsPreview");
const { FixLink } = await import("@/components/carousels/parts");
const { PageTools } = await import("@/components/v2/PageTools");
const { SiteInput } = await import("@/components/settings/primitives");
const { SITE_REFUSED_EVENT } = await import("@/lib/siteData");

afterEach(restore);

const doc = demoResult("example.com");
const card = (id: string) => ({ id, domain: `${id}.example`, savedAt: "2026-11-30T07:30:00.000Z", pages: 16, totalUrls: 16, source: "sitemap", aiEnhanced: true, siteName: id, schedule: { daily: id === "a", lastRunAt: "" }, runs: 2 });
const saved = (r: string): unknown => (r === "GET /api/llms/saved" ? { files: [card("a"), card("b")] } : r.startsWith("GET /api/llms/saved?id=") ? { found: true, doc } : { ok: true });

describe("the list", () => {
  it("only reads the list, then each file, in either view", async () => {
    for (const path of ["/ai/llms-txt", "/ai/llms-txt?view=sections"]) {
      const asked = page(path, saved);
      const h = mount(LlmsLibrary, {}, contexts());
      await h.settle();
      for (const view of ["sections", "files"]) (part(h.result, PageTools).props.onView as (v: string) => void)(view);
      await h.settle();
      assert.deepEqual(asked, ["GET /api/llms/saved", "GET /api/llms/saved?id=a", "GET /api/llms/saved?id=b"], path);
      assert.equal(all(h.result, (e) => e.type === LlmsSections).length, path.endsWith("sections") ? 1 : 0);
      h.unmount();
    }
  });

  it("reads one file at a time, because a file can be megabytes", async () => {
    const go: ((v: unknown) => void)[] = [];
    const asked = page("/ai/llms-txt", (r) => (r.includes("?id=") ? new Promise((done) => go.push(done)) : saved(r)));
    const h = mount(useLlmsFiles, {}, contexts());
    await h.settle();
    assert.equal(asked.length, 2, "the list and one file");
    go[0]({ found: true, doc });
    await h.settle();
    assert.equal(asked.length, 3);
    h.unmount();
  });

  it("syncs only the file that's asked for, once, and locks everything else while it does", async () => {
    let finish = (_: unknown) => {};
    const asked = page("/ai/llms-txt", (r) => (r.startsWith("POST") ? new Promise((go) => (finish = go)) : saved(r)));
    const h = mount(useLlmsFiles, {}, contexts());
    const cards = () => mount(LlmsSavedCards, { files: h.result }, contexts()).result;
    await h.settle();
    assert.deepEqual(paid(asked), []);

    press(button(cards(), "Sync a.example"));
    await h.settle();
    assert.deepEqual(paid(asked), ["POST /api/llms/saved"]);
    const locked = cards();
    for (const el of all(locked, (e) => e.type === "button")) assert.equal(el.props.disabled, true, text(el.props.children));
    const details = mount(FileDetails, { file: h.result.files[1], files: h.result }, contexts());
    assert.equal(button(details.result, "Sync").props.disabled, true, "in the details panel too");

    finish({ ok: true });
    await h.settle();
    assert.equal(button(cards(), "Sync a.example").props.disabled, false);
    h.unmount();
  });

  it("changes a file's daily refresh only when its switch is pressed", async () => {
    const asked = page("/ai/llms-txt", saved);
    const h = mount(useLlmsFiles, {}, contexts());
    await h.settle();
    assert.deepEqual(asked.filter((a) => a.startsWith("POST")), []);
    const switches = all(mount(LlmsSavedCards, { files: h.result }, contexts()).result, (e) => e.type === Switch);
    assert.deepEqual(switches.map((s) => s.props.checked), [true, false]);
    (switches[1].props.onChange as (on: boolean) => void)(true);
    await h.settle();
    assert.equal(asked.filter((a) => a.startsWith("POST")).length, 1);
    assert.deepEqual(h.result.files.map((f) => f.schedule.daily), [true, true]);
    h.unmount();
  });
});

describe("a saved file", () => {
  it("is only read when its address is opened, in every view, and whatever is picked in it", async () => {
    for (const view of ["split", "code", "read"]) {
      const asked = page(`/ai/llms-txt/a?view=${view}`, saved);
      const h = mount(LlmsView, { savedId: "a" }, contexts());
      await h.settle();
      const preview = () => part(h.result, LlmsPreview);
      (preview().props.onPick as (url: string) => void)(doc.pages[1].url);
      (preview().props.onKind as (kind: string) => void)("full");
      for (const v of ["code", "read", "split"]) (part(h.result, PageTools).props.onView as (v: string) => void)(v);
      await h.settle();
      assert.deepEqual([preview().props.kind, preview().props.sel], ["full", doc.pages[1].url]);
      assert.equal(all(h.result, (e) => e.type === LlmsEditor).length, view === "split" ? 1 : 0);
      assert.deepEqual(asked, ["GET /api/llms/saved?id=a"], view);
      h.unmount();
    }
  });

  it("says so when it can't be opened", async () => {
    const asked = page("/ai/llms-txt/gone", () => ({ found: false }));
    const h = mount(LlmsView, { savedId: "gone" }, contexts());
    await h.settle();
    assert.equal(all(h.result, (e) => e.props.title === "This file couldn't be opened").length, 1);
    assert.deepEqual(asked, ["GET /api/llms/saved?id=gone"]);
    h.unmount();
  });
});

describe("a new file", () => {
  const domain = (h: { result: unknown }): El => all(h.result, (e) => e.type === SiteInput)[0];

  it("starts nothing until Generate is pressed, whichever options are chosen", async () => {
    const asked = page("/ai/llms-txt/new", () => ({}));
    const h = mount(LlmsView, {}, contexts());
    await h.settle();
    (domain(h).props.onChange as (e: object) => void)({ target: { value: "trailreview.example" } });
    for (const name of ["Sitemap URL", "GSC sitemaps", "Live crawl"]) {
      press(button(h.result, name));
      await h.settle();
    }
    (part(h.result, LlmsModelPicker).props.onChange as (v: object) => void)({ provider: "openai", model: "" });
    const [pages] = all(h.result, (e) => e.type === "select");
    (pages.props.onChange as (e: object) => void)({ target: { value: "50" } });
    await h.settle();
    assert.deepEqual(asked, []);
    h.unmount();
  });

  it("needs a site, sends the chosen limit once, and waits for it to finish", async () => {
    const sent: Record<string, unknown>[] = [];
    const asked = page("/ai/llms-txt/new", () => new Promise(() => {}));
    const record = globalThis.fetch;
    globalThis.fetch = ((input: string, init?: { body?: string }) => {
      if (init?.body) sent.push(JSON.parse(init.body) as Record<string, unknown>);
      return record(input, init as RequestInit);
    }) as typeof fetch;
    const h = mount(LlmsView, {}, contexts());
    await h.settle();
    const go = () => button(h.result, /^Generat/);

    (domain(h).props.onChange as (e: object) => void)({ target: { value: " " } });
    await h.settle();
    assert.equal(go().props.disabled, true);
    press(go());
    assert.deepEqual(asked, [], "even if the button could be pressed");

    (domain(h).props.onChange as (e: object) => void)({ target: { value: "https://www.trailreview.example/shoes" } });
    (all(h.result, (e) => e.type === "select")[0].props.onChange as (e: object) => void)({ target: { value: "50" } });
    await h.settle();
    press(go());
    await h.settle();
    assert.equal(go().props.disabled, true);
    assert.deepEqual(asked, ["POST /api/llms/generate"]);
    assert.deepEqual(sent, [{ source: "crawl", domain: "trailreview.example", siteUrl: null, maxPages: 50, useAi: true }]);
    h.unmount();
  });
});

describe("a refused file", () => {
  const domain = (h: { result: unknown }): El => all(h.result, (e) => e.type === SiteInput)[0];
  const type = (h: { result: unknown }, value: string) => (domain(h).props.onChange as (e: object) => void)({ target: { value } });
  const links = (node: unknown) => all(node, (e) => e.type === FixLink).map((e) => e.props.fix);

  it("asks for a connected site that matches before Search Console's sitemaps can be used", async () => {
    const sent: { source: string; domain: string; siteUrl: string | null }[] = [];
    const asked = page("/ai/llms-txt/new", () => new Promise(() => {}));
    const record = globalThis.fetch;
    globalThis.fetch = ((input: string, init?: { body?: string }) => {
      if (init?.body) sent.push(JSON.parse(init.body) as (typeof sent)[number]);
      return record(input, init as RequestInit);
    }) as typeof fetch;
    const h = mount(LlmsView, {}, contexts());
    await h.settle();
    const go = () => button(h.result, /^Generat/);
    press(button(h.result, "GSC sitemaps"));
    type(h, "https://www.other.example/shoes");
    await h.settle();
    assert.equal(go().props.disabled, true);
    assert.ok(text(h.result).includes("GSC sitemaps only work for a site you've connected, and other.example isn't one."));
    assert.deepEqual(links(h.result), ["sites"]);
    assert.ok(all(h.result, (e) => e.props.id === go().props["aria-describedby"]).length, "the button says why too");
    press(go());
    type(h, " ");
    await h.settle();
    assert.ok(text(h.result).includes("Add its domain, or choose another source."));
    press(go());
    assert.deepEqual(asked, [], "even if the button could be pressed");

    // Any other source works for any site, and what was typed is kept.
    type(h, "other.example");
    press(button(h.result, "Live crawl"));
    await h.settle();
    assert.deepEqual([go().props.disabled, domain(h).props.value, links(h.result)], [false, "other.example", []]);

    press(button(h.result, "GSC sitemaps"));
    type(h, "www.example.com");
    await h.settle();
    assert.deepEqual([go().props.disabled, links(h.result)], [false, []]);
    press(go());
    await h.settle();
    assert.deepEqual(sent.map((x) => [x.source, x.domain, x.siteUrl]), [["gsc", "example.com", "sc-domain:example.com"]]);
    h.unmount();
  });

  it("doesn't say a site isn't connected while they're still loading, or let it start", async () => {
    page("/ai/llms-txt/new", () => ({}));
    const loading = contexts();
    for (const [key, value] of loading) {
      if (value && typeof value === "object" && "properties" in value) loading.set(key, { ...value, properties: [], selected: null, loading: true });
    }
    const h = mount(LlmsView, {}, loading);
    await h.settle();
    press(button(h.result, "GSC sitemaps"));
    type(h, "example.com");
    await h.settle();
    assert.equal(button(h.result, /^Generat/).props.disabled, true);
    assert.ok(!text(h.result).includes("isn't one"));
    h.unmount();
  });

  it("says why, links to the right place, and keeps what was typed", async () => {
    for (const [reply, says, fix] of [
      [{ error: "site_mismatch", message: "a.example and b.example are different sites. Nothing was started." }, "Couldn't generate the file. a.example and b.example are different sites. Nothing was started.", []],
      [{ error: "unknown_property", message: "This Google account doesn't have that site." }, "Couldn't generate the file. This Google account doesn't have that site.", ["sites"]],
      [{ error: "no_property" }, "Couldn't generate the file. It needs one of the sites you've connected.", ["sites"]],
      [{ error: "sites_unavailable" }, "Couldn't generate the file. RanknestAI couldn't check which sites", ["sites"]],
      [{ error: "start_failed" }, "Generation failed: start_failed. Check the source/URL and try again.", []],
    ] as const) {
      page("/ai/llms-txt/new", () => reply);
      const h = mount(LlmsView, {}, contexts());
      await h.settle();
      type(h, "trailreview.example");
      await h.settle();
      press(button(h.result, "Generate"));
      await h.settle();
      const shown = text(h.result);
      assert.ok(shown.includes(says), shown);
      assert.deepEqual(links(h.result), fix);
      assert.deepEqual([domain(h).props.value, button(h.result, "Generate").props.disabled], ["trailreview.example", false]);
      h.unmount();
    }
  });

  it("tells the site picker when the account doesn't have the site it named, and only then", async () => {
    const told: unknown[] = [];
    const note = (e: Event) => void told.push((e as CustomEvent).detail);
    for (const [reply, from, site] of [
      [{ error: "unknown_property", message: "This Google account doesn't have that site." }, "example.com", "sc-domain:example.com"],
      // Nothing was named, so there's no site for the picker to look for.
      [{ error: "unknown_property" }, "trailreview.example", null],
      [{ error: "sites_unavailable" }, "example.com", null],
      [{ error: "site_mismatch" }, "example.com", null],
      [{ error: "start_failed" }, "example.com", null],
    ] as const) {
      told.length = 0;
      page("/ai/llms-txt/new", () => reply);
      const real = window.dispatchEvent;
      window.dispatchEvent = ((e: Event) => (e.type === SITE_REFUSED_EVENT ? (note(e), true) : real?.call(window, e))) as typeof window.dispatchEvent;
      const h = mount(LlmsView, {}, contexts());
      try {
        await h.settle();
        type(h, from);
        await h.settle();
        press(button(h.result, "Generate"));
        await h.settle();
      } finally {
        window.dispatchEvent = real;
        h.unmount();
      }
      assert.deepEqual(told, site ? [site] : [], `${reply.error} for ${from}`);
    }
  });

  it("says why a Sync didn't work, and leaves the files as they were", async () => {
    let reply: object = { error: "unknown_property", message: "This Google account doesn't have that site." };
    page("/ai/llms-txt", (r) => (r.startsWith("POST") ? reply : saved(r)));
    const h = mount(LlmsLibrary, {}, contexts());
    await h.settle();
    const files = () => part(h.result, LlmsSavedCards).props.files as ReturnType<typeof useLlmsFiles>;
    await files().sync(files().files[0]);
    await h.settle();
    assert.ok(text(h.result).includes("Couldn't sync a.example. This Google account doesn't have that site."));
    assert.deepEqual([links(h.result), files().files.length, files().busy], [["sites"], 2, null]);
    reply = { ok: true };
    await files().sync(files().files[0]);
    await h.settle();
    assert.ok(!text(h.result).includes("Couldn't sync"), "it goes when the next one works");
    h.unmount();
  });
});

describe("the editor", () => {
  const edit = (start: LlmsResult, from: string, to: string): LlmsResult => {
    page("/ai/llms-txt/a", () => ({}));
    let result = start;
    const h = mount(LlmsEditor, { result, patch: (fn: (r: LlmsResult) => LlmsResult) => void (result = fn(result)), sel: null, onPick() {} }, contexts());
    const name = all(h.result, (e) => e.props.name === from && typeof e.props.onRename === "function")[0];
    (name.props.onRename as (to: string) => void)(to);
    h.unmount();
    return result;
  };

  it("renames a section everywhere, and keeps its place", () => {
    const next = edit(doc, "Docs", "Manual");
    assert.deepEqual(next.sectionOrder, doc.sectionOrder.map((s) => (s === "Docs" ? "Manual" : s)));
    assert.equal(next.pages.filter((p) => p.section === "Manual").length, doc.pages.filter((p) => p.section === "Docs").length);
  });

  it("lists two sections given the same name once", () => {
    const next = edit(doc, "Docs", "Guides");
    assert.equal(next.sectionOrder.filter((s) => s === "Guides").length, 1);
  });

  it("changes a name when it's finished, not letter by letter", () => {
    page("/ai/llms-txt/a", () => ({}));
    const h = mount(LlmsEditor, { result: doc, patch() {}, sel: null, onPick() {} }, contexts());
    const name = all(h.result, (e) => e.props.name === "Docs")[0];
    const renamed: string[] = [];
    const box = mount(name.type as (p: object) => unknown, { ...name.props, onRename: (to: string) => renamed.push(to) }, contexts());
    const input = () => all(box.result, (e) => e.type === "input")[0];
    return (async () => {
      for (const value of ["G", "Gu", "Guide"]) {
        (input().props.onChange as (e: object) => void)({ target: { value } });
        await box.settle();
      }
      assert.deepEqual(renamed, []);
      (input().props.onBlur as () => void)();
      assert.deepEqual(renamed, ["Guide"]);
      (input().props.onChange as (e: object) => void)({ target: { value: "  " } });
      await box.settle();
      (input().props.onBlur as () => void)();
      assert.deepEqual(renamed, ["Guide"], "an empty name is never saved");
      box.unmount();
      h.unmount();
    })();
  });
});
