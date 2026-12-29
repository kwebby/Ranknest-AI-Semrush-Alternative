// useSiteQuery: what it returns is always the selected site's, and an error is never empty or old data
// with nothing said.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { pickSite } from "@/lib/siteData";
import { FAILURES } from "./failures";
import { account } from "./property";

// pages.test.ts runs in the same process, and needs the fuller one it makes.
if (typeof window === "undefined") Object.assign(globalThis, { window: new EventTarget() });
const { useSiteQuery } = await import("../useSiteQuery");

const site = (name: string) => ({ siteUrl: `sc-domain:${name}.example`, displayName: name });
const A = site("a");
const B = site("b");

describe("useSiteQuery", () => {
  let asked: { url: string; answer(make: () => Response): void }[] = [];
  beforeEach(() => {
    asked = [];
    Object.assign(account, { properties: [A, B], selected: A, loading: false });
    globalThis.fetch = ((url: string) =>
      new Promise<Response>((resolve, reject) => {
        asked.push({
          url,
          answer(make) {
            try {
              resolve(make());
            } catch (err) {
              reject(err as Error);
            }
          },
        });
      })) as unknown as typeof fetch;
  });
  const open = (sameSite = false) =>
    mount(({ range }: { range: string }) => useSiteQuery<{ of: string }>((s) => `/x?property=${s}&range=${range}`, "It couldn't be loaded.", { sameSite }), { range: "28d" });
  const gives = (of: string) => () => Response.json({ of });

  for (const [name, failure] of Object.entries(FAILURES)) {
    it(`a first load that fails is a problem, and never empty data: ${name}`, async () => {
      const page = open();
      assert.equal(page.result.loading, true);
      asked[0].answer(failure.answer);
      await page.settle();
      const { data, problem, loading } = page.result;
      assert.deepEqual([data, loading, problem?.again], [null, false, failure.again]);
      assert.ok(problem!.text.startsWith(failure.says ?? "It couldn't be loaded."), problem!.text);
    });

    it(`a refresh that fails says so${failure.again ? ", beside this site's last data" : ", and a refused site has nothing to show"}: ${name}`, async () => {
      const page = open();
      asked[0].answer(gives("a"));
      await page.settle();
      page.result.refresh();
      await page.settle();
      assert.match(asked[1].url, /&force=1$/);
      assert.deepEqual([page.result.data, page.result.refreshing], [{ of: "a" }, true]);
      asked[1].answer(failure.answer);
      await page.settle();
      assert.deepEqual([page.result.data, page.result.refreshing], [failure.again ? { of: "a" } : null, false]);
      assert.ok(page.result.problem);
    });
  }

  it("shows nothing of one site's under another, from the first draw, and drops its late answer", async () => {
    const page = open();
    asked[0].answer(gives("a"));
    await page.settle();
    page.result.refresh();
    await page.settle();
    account.selected = B;
    page.rerender({ range: "28d" });
    assert.deepEqual([page.result.data, page.result.problem, page.result.loading, page.result.refreshing], [null, null, true, false]);
    asked[2].answer(gives("b"));
    await page.settle();
    asked[1].answer(gives("a, late"));
    await page.settle();
    assert.deepEqual(page.result.data, { of: "b" });
  });

  it("drops one site's late error too", async () => {
    const page = open();
    account.selected = B;
    page.rerender({ range: "28d" });
    asked[1].answer(gives("b"));
    await page.settle();
    asked[0].answer(FAILURES["404 unknown_property"].answer);
    await page.settle();
    assert.deepEqual([page.result.data, page.result.problem], [{ of: "b" }, null]);
  });

  it("counts only the newest answer after going from one site to another and back", async () => {
    const page = open();
    account.selected = B;
    page.rerender({ range: "28d" });
    account.selected = A;
    page.rerender({ range: "28d" });
    asked[2].answer(gives("a, newest"));
    await page.settle();
    asked[0].answer(gives("a, first"));
    await page.settle();
    assert.deepEqual(page.result.data, { of: "a, newest" });
  });

  for (const sameSite of [true, false]) {
    it(`${sameSite ? "keeps this site's last range while another loads, or if it fails (sameSite)" : "never shows one request's data for another"}`, async () => {
      const page = open(sameSite);
      asked[0].answer(gives("28 days"));
      await page.settle();
      page.rerender({ range: "3m" });
      const kept = sameSite ? { of: "28 days" } : null;
      assert.deepEqual([page.result.data, page.result.loading], [kept, true]);
      asked[1].answer(FAILURES["no connection"].answer);
      await page.settle();
      assert.deepEqual(page.result.data, kept);
      assert.ok(page.result.problem);
    });
  }

  it("starts again with Try again", async () => {
    const page = open();
    asked[0].answer(FAILURES["no connection"].answer);
    await page.settle();
    page.result.retry();
    await page.settle();
    assert.deepEqual([page.result.problem, page.result.loading], [null, true]);
    asked[1].answer(gives("a"));
    await page.settle();
    assert.deepEqual(page.result.data, { of: "a" });
  });
});

describe("the picker's site (pickSite)", () => {
  it("keeps the user's site while the account has it, and says nothing", () => {
    assert.deepEqual(pickSite([A, B], B.siteUrl, true), { site: B.siteUrl, lost: null });
  });
  it("moves to the first site when theirs is gone, and says which one was lost", () => {
    assert.deepEqual(pickSite([A], B.siteUrl, true), { site: A.siteUrl, lost: B.siteUrl });
    assert.deepEqual(pickSite([], B.siteUrl, true), { site: null, lost: B.siteUrl });
    assert.deepEqual(pickSite([A], "SC-DOMAIN:A.EXAMPLE", true), { site: A.siteUrl, lost: "SC-DOMAIN:A.EXAMPLE" });
  });
  it("loses nothing on a first visit, or while the sites aren't known", () => {
    assert.deepEqual(pickSite([A, B], null, true), { site: A.siteUrl, lost: null });
    assert.deepEqual(pickSite([], B.siteUrl, false), { site: null, lost: null });
  });
});
